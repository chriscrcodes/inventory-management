import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  OctahedronGeometry,
  Points,
  Quaternion,
  RingGeometry,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { latLngToVec3 } from "./geo.js";
import { GLOBE } from "./studioPalette.js";

const SEA_RADIUS = 0.985; // just under the dots so they never z-fight with the sea
const DOT_WORLD_SIZE = 0.016; // dot diameter in globe radii
const PULSE_PERIOD = 2.2; // seconds
const PULSE_BOOST_SECONDS = 1.2; // event pulse decay
const ALERT_SECONDS = 6; // an alert event keeps the marker ring red this long

const LAND_VERT = /* glsl */ `
  uniform float uSize;
  uniform float uScale;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    // Perspective-correct round sprite: constant world size, min 1.5 px
    gl_PointSize = max(uSize * uScale / -mv.z, 1.5);
    gl_Position = projectionMatrix * mv;
  }
`;

const LAND_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    float a = smoothstep(0.5, 0.32, d) * uOpacity;
    gl_FragColor = vec4(uColor, a);
    // Same tone mapping + encoding as the composer's OutputPass, so the
    // direct (Low) path and the composer path give the same pixels
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const SEA_VERT = /* glsl */ `
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

// Fresnel: surface colour in the middle, rim colour toward the silhouette
const SEA_FRAG = /* glsl */ `
  uniform vec3 uSea;
  uniform vec3 uRim;
  uniform float uRimStrength;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    float f = pow(1.0 - max(dot(normalize(vN), normalize(vV)), 0.0), 2.6);
    gl_FragColor = vec4(mix(uSea, uRim, f * uRimStrength), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// Atmosphere: a slightly larger sphere seen from inside (BackSide), additive.
// On its visible back faces the view-space normal points away from the camera
// (dot < 0): 0 at the halo's own silhouette, -CUTOFF where it meets the globe's
// silhouette. The glow is strongest next to the globe and fades outward.
const HALO_RADIUS = 1.12;
const HALO_CUTOFF = Math.sqrt(1 - 1 / (HALO_RADIUS * HALO_RADIUS));
const HALO_VERT = /* glsl */ `
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;
const HALO_FRAG = /* glsl */ `
  uniform vec3 uHalo;
  uniform float uCutoff;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    float g = clamp(-dot(normalize(vN), vV) / uCutoff, 0.0, 1.0);
    float a = pow(g, 3.0) * 0.55;
    gl_FragColor = vec4(uHalo, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const UP = new Vector3(0, 1, 0);
const FORWARD = new Vector3(0, 0, 1);

export function createGlobe({
  camera,
  domElement,
  bridge,
  landPositions,
  reducedMotion,
}) {
  const group = new Group();

  // Sea
  const seaMat = new ShaderMaterial({
    vertexShader: SEA_VERT,
    fragmentShader: SEA_FRAG,
    uniforms: {
      uSea: { value: new Color() },
      uRim: { value: new Color() },
      uRimStrength: { value: 0.6 },
    },
  });
  const sea = new Mesh(new SphereGeometry(SEA_RADIUS, 64, 48), seaMat);
  sea.renderOrder = 0;
  group.add(sea);

  // Atmosphere halo (one more draw call, behind everything else)
  const haloMat = new ShaderMaterial({
    vertexShader: HALO_VERT,
    fragmentShader: HALO_FRAG,
    uniforms: {
      uHalo: { value: new Color(GLOBE.halo) },
      uCutoff: { value: HALO_CUTOFF },
    },
    side: BackSide,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const halo = new Mesh(new SphereGeometry(HALO_RADIUS, 48, 32), haloMat);
  halo.renderOrder = -1;
  halo.userData.noAO = true;
  group.add(halo);

  // Land dots
  const landGeo = new BufferGeometry();
  landGeo.setAttribute("position", new BufferAttribute(landPositions, 3));
  const landCount = landPositions.length / 3;
  const landMat = new ShaderMaterial({
    vertexShader: LAND_VERT,
    fragmentShader: LAND_FRAG,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uColor: { value: new Color() },
      uOpacity: { value: 0.9 },
      uSize: { value: DOT_WORLD_SIZE },
      uScale: { value: 600 },
    },
  });
  const land = new Points(landGeo, landMat);
  land.renderOrder = 1;
  group.add(land);

  // Markers (rebuilt by setSites). hitTargets are invisible spheres that make
  // the small markers easy to click.
  const markerRoot = new Group();
  markerRoot.renderOrder = 2;
  group.add(markerRoot);
  const markers = [];
  const hitTargets = [];
  const anchors = new Map(); // siteId -> Vector3 label anchor (outside the surface)
  const coneMat = new MeshBasicMaterial();
  // Factories: a small octahedron in the theme link colour (not a status
  // colour, so it never reads as healthy/low stock)
  const factoryMat = new MeshBasicMaterial();
  const factoryGeo = new OctahedronGeometry(0.019);
  const ringMat = new MeshBasicMaterial({
    transparent: true,
    side: DoubleSide,
    depthWrite: false,
  });
  const hitMat = new MeshBasicMaterial({ visible: false });
  const coneGeo = new ConeGeometry(0.014, 0.05, 14);
  coneGeo.rotateX(Math.PI); // tip pointing down toward the surface
  const ringGeo = new RingGeometry(0.03, 0.038, 40);
  const hitGeo = new SphereGeometry(0.07, 12, 8);

  function setSites(sites) {
    markerRoot.clear();
    markers.length = 0;
    hitTargets.length = 0;
    anchors.clear();
    for (const [i, site] of sites.entries()) {
      const normal = latLngToVec3(site.lat, site.lng, 1);
      const m = new Group();
      m.userData.siteId = site.id;
      m.position.copy(normal);
      m.quaternion.copy(new Quaternion().setFromUnitVectors(UP, normal));

      const factory = site.kind === "factory";
      const cone = new Mesh(
        factory ? factoryGeo : coneGeo,
        factory ? factoryMat : coneMat,
      );
      cone.position.y = factory ? 0.03 : 0.028;
      cone.userData.siteId = site.id;
      m.add(cone);

      const ring = new Mesh(ringGeo, ringMat.clone());
      // Ring faces +Z by default; lay it flat on the surface (normal = +Y)
      ring.quaternion.setFromUnitVectors(FORWARD, UP);
      ring.position.y = 0.004;
      ring.userData.siteId = site.id;
      m.add(ring);

      const hit = new Mesh(hitGeo, hitMat);
      hit.position.y = 0.03;
      hit.userData.siteId = site.id;
      m.add(hit);
      hitTargets.push(hit);

      markerRoot.add(m);
      markers.push({
        siteId: site.id,
        factory,
        ring,
        phase: i / Math.max(1, sites.length),
        boost: 0, // 0..1, set by pulse() and decays in update()
        alert: 0, // seconds left of the red alert ring (cell.down events)
      });
      anchors.set(site.id, normal.clone().multiplyScalar(1.1));
    }
    applyTheme();
  }

  // Controls: damping, zoom clamp, no pan; auto-rotate pauses while the user
  // interacts and resumes a few seconds after they let go.
  const controls = new OrbitControls(camera, domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = 1.6;
  controls.maxDistance = 4.5;
  controls.rotateSpeed = 0.6;
  controls.zoomSpeed = 0.7;
  // The camera rig turns auto-rotate off while flying or inside a warehouse,
  // so the "resume after interaction" timer must respect this flag.
  let rotateAllowed = !reducedMotion;
  // The HUD's pause control freezes the auto-rotation as well (dragging stays on)
  let motionPaused = false;
  controls.autoRotate = rotateAllowed;
  controls.autoRotateSpeed = 0.7;
  let resumeTimer = 0;
  const onStart = () => {
    clearTimeout(resumeTimer);
    controls.autoRotate = false;
  };
  const onEnd = () => {
    clearTimeout(resumeTimer);
    if (!rotateAllowed) return;
    resumeTimer = setTimeout(() => {
      if (rotateAllowed && !motionPaused) controls.autoRotate = true;
    }, 3000);
  };
  function setAutoRotate(allowed) {
    clearTimeout(resumeTimer);
    rotateAllowed = allowed && !reducedMotion;
    controls.autoRotate = rotateAllowed && !motionPaused;
  }
  function setMotionPaused(on) {
    motionPaused = on;
    clearTimeout(resumeTimer);
    controls.autoRotate = rotateAllowed && !on;
  }
  controls.addEventListener("start", onStart);
  controls.addEventListener("end", onEnd);

  // The globe has its own palette (studioPalette.GLOBE): it looks the same in
  // every app theme. Called again on a theme change only to reset the rings.
  function applyTheme() {
    seaMat.uniforms.uSea.value.set(GLOBE.sea);
    seaMat.uniforms.uRim.value.set(GLOBE.rim);
    landMat.uniforms.uColor.value.set(GLOBE.land);
    landMat.uniforms.uOpacity.value = 0.9;
    coneMat.color.set(GLOBE.warehouse);
    factoryMat.color.set(GLOBE.factory);
    ringMat.color.set(GLOBE.warehouse);
    for (const m of markers) {
      m.ring.material.color.set(m.factory ? GLOBE.factory : GLOBE.warehouse);
      m.alertShown = false;
    }
  }

  function update(dt, time) {
    controls.update(dt);
    for (const m of markers) {
      m.boost = Math.max(0, m.boost - dt / PULSE_BOOST_SECONDS);
      // Alert: the ring turns danger-red for a while (a colour change only, so
      // it also works with reduced motion); the colour is restored afterwards
      m.alert = Math.max(0, m.alert - dt);
      const showAlert = m.alert > 0;
      if (showAlert !== !!m.alertShown) {
        m.alertShown = showAlert;
        m.ring.material.color.set(
          showAlert ? GLOBE.alert : m.factory ? GLOBE.factory : GLOBE.warehouse,
        );
      }
      if (reducedMotion) {
        // Static ring instead of a pulse
        m.ring.scale.setScalar(1.4);
        m.ring.material.opacity = 0.6;
        continue;
      }
      const p = (time / PULSE_PERIOD + m.phase) % 1;
      // boost: an event just arrived, so the ring swells and brightens briefly
      m.ring.scale.setScalar(1 + p * 1.8 + m.boost * 1.4);
      m.ring.material.opacity = Math.min(1, (1 - p) * 0.9 + m.boost * 0.6);
    }
  }

  function pulse(siteId, alert = false) {
    const m = markers.find((x) => x.siteId === siteId);
    if (!m) return;
    if (alert) m.alert = ALERT_SECONDS;
    // Reduced motion: no swelling animation at all
    if (reducedMotion) return;
    m.boost = alert ? 2.5 : 1; // an alert swells longer (decays over ~3 s)
  }

  // Pixel scale for dot sizing: drawing-buffer height / (2 tan(fov/2))
  function setPixelScale(bufferHeight) {
    const fov = (camera.fov * Math.PI) / 180;
    landMat.uniforms.uScale.value = bufferHeight / (2 * Math.tan(fov / 2));
  }

  // Draw only the first fraction of points (order is spatially scrambled)
  // and enlarge the dots a little so the globe keeps its look.
  function setDensity(fraction) {
    land.geometry.setDrawRange(0, Math.floor(landCount * fraction));
    landMat.uniforms.uSize.value = DOT_WORLD_SIZE * (fraction < 1 ? 1.3 : 1);
  }

  function dispose() {
    clearTimeout(resumeTimer);
    controls.removeEventListener("start", onStart);
    controls.removeEventListener("end", onEnd);
    controls.dispose();
    // The engine's scene traversal covers anything attached to the scene; the
    // shared marker resources may not be attached (no sites yet), so free them
    // explicitly (dispose is idempotent).
    for (const r of [
      coneGeo,
      factoryGeo,
      ringGeo,
      hitGeo,
      coneMat,
      factoryMat,
      ringMat,
      hitMat,
    ]) {
      r.dispose();
    }
  }

  applyTheme();

  return {
    group,
    sea,
    controls,
    hitTargets,
    anchors,
    landCount,
    setSites,
    pulse,
    applyTheme,
    update,
    setPixelScale,
    setDensity,
    setAutoRotate,
    setMotionPaused,
    dispose,
  };
}
