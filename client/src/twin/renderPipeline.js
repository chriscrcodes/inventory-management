import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  Group,
  HalfFloatType,
  HemisphereLight,
  Matrix4,
  Mesh,
  PCFShadowMap,
  PlaneGeometry,
  PMREMGenerator,
  ShaderMaterial,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderTarget,
} from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import {
  ENV_INTENSITY,
  EXPOSURE,
  FILL_INTENSITY,
  KEY_INTENSITY,
  RIM_INTENSITY,
  SITE_BG,
  SPACE_BG,
  displayCss,
} from "./studioPalette.js";

// The "studio" render pipeline, independent of the app theme.
//
//   Scene -> [RenderPass -> GTAO (High) -> Bloom -> OutputPass]   (composer)
//   Scene -> renderer.render()                                   (Low)
//
// Both paths apply the same ACES tone mapping and sRGB encoding, so a tier
// switch changes quality, not colour: the composer renders linear HDR into a
// half-float target and OutputPass tone-maps once; the direct path lets
// three.js tone-map in the material shaders (the globe's ShaderMaterials
// include the tonemapping/colorspace chunks for that). The post-processing
// modules are loaded with import() the first time a tier needs them, so Low
// never downloads them.

export const TIER_ORDER = ["low", "medium", "high"];

// What each tier costs and buys
const TIERS = {
  high: {
    dpr: 2,
    composer: true,
    samples: 4,
    gtao: true,
    shadow: 2048,
    shadowHz: 20,
    density: 1,
  },
  medium: {
    dpr: 1.5,
    composer: true,
    samples: 2,
    gtao: false,
    shadow: 1024,
    shadowHz: 10,
    density: 0.5,
  },
  low: {
    dpr: 1,
    composer: false,
    samples: 0,
    gtao: false,
    shadow: 0,
    shadowHz: 0,
    density: 0.5,
  },
};
export const tierConfig = (tier) => TIERS[tier] || TIERS.low;

// Automatic starting tier (and the ceiling the governor may climb back to)
export function detectTier(renderer, reducedMotion) {
  let tier = "high";
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const name = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))
      : "";
    // Software rasterisers cannot afford post-processing or shadows
    if (/swiftshader|llvmpipe|software/i.test(name)) return "low";
  } catch {
    // Unknown renderer: judge by the device hints below
  }
  const nav = navigator;
  if (
    (nav.hardwareConcurrency && nav.hardwareConcurrency <= 4) ||
    (nav.deviceMemory && nav.deviceMemory <= 4) ||
    nav.connection?.saveData
  ) {
    tier = "medium";
  }
  // Reduced motion lowers the ceiling to Medium (no GTAO shimmer, no 2k maps)
  if (reducedMotion && tier === "high") tier = "medium";
  return tier;
}

// Frame-time governor. Down: 30 consecutive frames slower than 50 ms. Up: 5 s
// of frames faster than 20 ms, at least 30 s after the previous change, and
// never above `cap`. It is inert unless `active` (auto mode): a manual choice
// is never overridden.
export function createGovernor({ onChange }) {
  let slow = 0;
  let fastSince = 0;
  let lastChange = -Infinity;
  return {
    reset(now = 0) {
      slow = 0;
      fastSince = 0;
      lastChange = now;
    },
    // Returns the new tier index delta (-1, 0, +1) and calls onChange
    sample(frameMs, now, tier, cap, active) {
      if (!active) return 0;
      const i = TIER_ORDER.indexOf(tier);
      if (frameMs > 50) {
        slow++;
        fastSince = 0;
      } else {
        slow = 0;
        if (frameMs < 20) fastSince ||= now;
        else fastSince = 0;
      }
      if (slow >= 30 && i > 0) {
        slow = 0;
        lastChange = now;
        onChange(TIER_ORDER[i - 1], -1);
        return -1;
      }
      const capIndex = TIER_ORDER.indexOf(cap);
      if (
        fastSince &&
        now - fastSince >= 5000 &&
        now - lastChange >= 30000 &&
        i < capIndex
      ) {
        fastSince = 0;
        lastChange = now;
        onChange(TIER_ORDER[i + 1], 1);
        return 1;
      }
      return 0;
    },
  };
}

// Full-screen gradient drawn inside the scene (the canvas is opaque). It is
// a ShaderMaterial that goes through the same tone mapping as everything
// else, so the background looks the same on both render paths. `radial`
// selects a radial (space) rather than vertical (studio) gradient.
const BG_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    // Clip-space quad pinned to the far plane: it ignores the camera
    gl_Position = vec4(position.xy, 1.0, 1.0);
  }
`;
const BG_FRAG = /* glsl */ `
  uniform vec3 uA;
  uniform vec3 uB;
  uniform float uRadial;
  varying vec2 vUv;
  void main() {
    float t = mix(
      smoothstep(0.15, 1.0, vUv.y),
      smoothstep(0.0, 0.85, length(vUv - 0.5) * 1.6),
      uRadial
    );
    gl_FragColor = vec4(mix(uA, uB, t), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function createRenderPipeline({
  renderer,
  scene,
  camera,
  reducedMotion = false,
  onFallback, // (reason) => void : the composer could not be used
}) {
  // ---- renderer state shared by every tier -----------------------------------
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = EXPOSURE;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.setClearColor(0x000000, 1); // opaque: the background is in the scene
  renderer.shadowMap.enabled = true;
  // PCFSoftShadowMap no longer exists in three 0.187 (it warns and falls back
  // to this); PCF is already filtered. Static update: see requestShadowUpdate.
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  // The composer makes several render() calls per frame: count them all
  renderer.info.autoReset = false;

  let tier = "low";
  let disposed = false;
  let token = 0; // latest setTier wins
  const size = { w: 1, h: 1 };

  // ---- backgrounds -----------------------------------------------------------------
  const bgGeo = new PlaneGeometry(2, 2);
  const makeBg = (a, b, radial) => {
    const mat = new ShaderMaterial({
      vertexShader: BG_VERT,
      fragmentShader: BG_FRAG,
      uniforms: {
        uA: { value: new Color(a) },
        uB: { value: new Color(b) },
        uRadial: { value: radial ? 1 : 0 },
      },
      depthTest: false,
      depthWrite: false,
    });
    const mesh = new Mesh(bgGeo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = -1000;
    // Not part of the ambient-occlusion gbuffer, not a shadow caster
    mesh.userData.noAO = true;
    return mesh;
  };
  const bgSite = makeBg(SITE_BG.horizon, SITE_BG.top, false);
  const bgSpace = makeBg(SPACE_BG.centre, SPACE_BG.edge, true);
  bgSite.visible = false;
  scene.add(bgSite, bgSpace);

  // CSS colour of each background centre, as displayed (for the DOM fade)
  const fadeColors = {
    site: displayCss(new Color(SITE_BG.horizon)),
    globe: displayCss(new Color(SPACE_BG.centre)),
  };

  // ---- image based light -----------------------------------------------------------
  let envTarget = null;
  const ensureEnvironment = () => {
    if (envTarget) return;
    const pmrem = new PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    envTarget = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();
    scene.environment = envTarget.texture;
    scene.environmentIntensity = ENV_INTENSITY;
  };

  // ---- light rig (sites only) ---------------------------------------------------------
  const rig = new Group();
  // Key: warm, ~55 degrees up, the only shadow caster
  const key = new DirectionalLight(0xfff0dc, KEY_INTENSITY);
  // Fill replaces the old ambient light: sky / ground bounce
  const fill = new HemisphereLight(0xe3ebf7, 0x8d9199, FILL_INTENSITY);
  // Rim: cool back light from the opposite side, no shadow
  const rim = new DirectionalLight(0xcfe0ff, RIM_INTENSITY);
  key.shadow.bias = -0.0005;
  key.shadow.normalBias = 0.02;
  key.castShadow = false;
  rig.add(key, key.target, fill, rim, rim.target);
  let rigAdded = false;
  const KEY_DIR = (() => {
    const el = (55 * Math.PI) / 180;
    const az = (35 * Math.PI) / 180;
    return new Vector3(
      Math.cos(el) * Math.sin(az),
      Math.sin(el),
      Math.cos(el) * Math.cos(az),
    );
  })();

  const corner = new Vector3();
  const view = new Matrix4();
  // One shadow map fitted to the site: the light-space bounds of the site box
  function fitShadow(b) {
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const centre = new Vector3(cx, b.maxY / 2, cz);
    const radius = Math.hypot(b.maxX - b.minX, b.maxZ - b.minZ, b.maxY) / 2;
    key.target.position.copy(centre);
    key.position.copy(centre).addScaledVector(KEY_DIR, radius + 20);
    rim.target.position.copy(centre);
    rim.position
      .copy(centre)
      .add(new Vector3(-KEY_DIR.x * 40, 22, -KEY_DIR.z * 40));
    rig.updateMatrixWorld(true);
    const sc = key.shadow.camera;
    sc.position.copy(key.position);
    sc.lookAt(centre);
    sc.updateMatrixWorld(true);
    view.copy(sc.matrixWorld).invert();
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (const x of [b.minX, b.maxX]) {
      for (const y of [0, b.maxY]) {
        for (const z of [b.minZ, b.maxZ]) {
          corner.set(x, y, z).applyMatrix4(view);
          x0 = Math.min(x0, corner.x);
          x1 = Math.max(x1, corner.x);
          y0 = Math.min(y0, corner.y);
          y1 = Math.max(y1, corner.y);
          z0 = Math.min(z0, corner.z);
          z1 = Math.max(z1, corner.z);
        }
      }
    }
    const pad = 1;
    sc.left = x0 - pad;
    sc.right = x1 + pad;
    sc.bottom = y0 - pad;
    sc.top = y1 + pad;
    // View space looks down -Z: nearer points have the larger (less negative) z
    sc.near = Math.max(0.1, -z1 - pad);
    sc.far = -z0 + pad;
    sc.updateProjectionMatrix();
  }

  let site = null; // the entered site scene
  let forceShadow = false;
  let lastShadow = 0;

  // The shadow map is allocated lazily by three.js at the size set here;
  // changing the size means dropping the old target
  function applyShadowConfig() {
    const cfg = tierConfig(tier);
    const on = cfg.shadow > 0 && !!site;
    if (key.castShadow !== on) key.castShadow = on;
    if (on && key.shadow.mapSize.x !== cfg.shadow) {
      key.shadow.map?.dispose();
      key.shadow.map = null;
      key.shadow.mapSize.set(cfg.shadow, cfg.shadow);
    }
    if (!on && key.shadow.map) {
      key.shadow.map.dispose();
      key.shadow.map = null;
    }
    forceShadow = true;
  }

  // ---- composer (loaded on demand) ------------------------------------------------------
  let post = null; // the dynamically imported modules
  let composer = null;
  let bloomPass = null;
  let gtaoPass = null;
  let passNames = [];

  const loadPost = async () => {
    if (post) return post;
    const [composerMod, renderMod, bloomMod, outputMod, gtaoMod] =
      await Promise.all([
        import("three/addons/postprocessing/EffectComposer.js"),
        import("three/addons/postprocessing/RenderPass.js"),
        import("three/addons/postprocessing/UnrealBloomPass.js"),
        import("three/addons/postprocessing/OutputPass.js"),
        import("three/addons/postprocessing/GTAOPass.js"),
      ]);
    post = {
      EffectComposer: composerMod.EffectComposer,
      RenderPass: renderMod.RenderPass,
      UnrealBloomPass: bloomMod.UnrealBloomPass,
      OutputPass: outputMod.OutputPass,
      GTAOPass: gtaoMod.GTAOPass,
    };
    return post;
  };

  const dpr = () => renderer.getPixelRatio();

  // Composer targets are multisampled by `samples`; the count can only change
  // by recreating the GL target, so drop it and let three.js rebuild it
  function setSamples(n) {
    for (const rt of [composer.renderTarget1, composer.renderTarget2]) {
      if (rt.samples === n) continue;
      rt.dispose();
      rt.samples = n;
    }
  }

  const refreshPassNames = () => {
    passNames = composer ? composer.passes.map((p) => p.constructor.name) : [];
  };

  // The GTAO gbuffer pass draws the whole scene with a normal material:
  // hide what must not take part (backgrounds, flat overlays) meanwhile
  function wrapGtaoRender(pass) {
    const base = pass.render.bind(pass);
    const hidden = [];
    pass.render = (...args) => {
      scene.traverse((o) => {
        if (o.userData.noAO && o.visible) {
          o.visible = false;
          hidden.push(o);
        }
      });
      try {
        base(...args);
      } finally {
        for (const o of hidden) o.visible = true;
        hidden.length = 0;
      }
    };
  }

  function addGtao() {
    if (gtaoPass) return;
    const { GTAOPass } = post;
    gtaoPass = new GTAOPass(
      scene,
      camera,
      Math.max(1, Math.floor((size.w * dpr()) / 2)),
      Math.max(1, Math.floor((size.h * dpr()) / 2)),
    );
    // Metre-scale scene: a half-metre radius reads as contact shadowing
    gtaoPass.updateGtaoMaterial({
      radius: 0.6,
      distanceExponent: 1,
      thickness: 1.5,
    });
    gtaoPass.blendIntensity = 1;
    wrapGtaoRender(gtaoPass);
    composer.insertPass(gtaoPass, 1); // right after the RenderPass
    gtaoPass.enabled = !!site; // sites only: the globe has no use for it
  }

  function removeGtao() {
    if (!gtaoPass) return;
    composer.removePass(gtaoPass);
    gtaoPass.dispose();
    gtaoPass = null;
  }

  async function ensureComposer(cfg) {
    const mods = await loadPost();
    if (disposed) return;
    if (!composer) {
      const rt = new WebGLRenderTarget(
        Math.max(1, size.w * dpr()),
        Math.max(1, size.h * dpr()),
        { type: HalfFloatType, samples: cfg.samples },
      );
      composer = new mods.EffectComposer(renderer, rt);
      composer.addPass(new mods.RenderPass(scene, camera));
      // Half-resolution by construction (the pass works on a mip chain of its
      // input); only emissive lamps and beacons exceed the threshold
      bloomPass = new mods.UnrealBloomPass(
        new Vector2(size.w, size.h),
        0.35,
        0.4,
        0.92,
      );
      composer.addPass(bloomPass);
      composer.addPass(new mods.OutputPass());
    } else {
      setSamples(cfg.samples);
    }
    composer.setPixelRatio(dpr());
    composer.setSize(size.w, size.h);
    if (cfg.gtao) addGtao();
    else removeGtao();
    if (gtaoPass) {
      gtaoPass.setSize(
        Math.max(1, Math.floor((size.w * dpr()) / 2)),
        Math.max(1, Math.floor((size.h * dpr()) / 2)),
      );
    }
    refreshPassNames();
  }

  function disposeComposer() {
    if (!composer) return;
    removeGtao();
    for (const p of composer.passes) p.dispose?.();
    composer.dispose();
    composer = null;
    bloomPass = null;
    passNames = [];
  }

  // ---- public API --------------------------------------------------------------------------
  const api = {
    get tier() {
      return tier;
    },
    get passes() {
      return passNames;
    },
    fadeColor: (kind) => fadeColors[kind] || fadeColors.globe,

    // CSS-pixel size of the viewport (the renderer pixel ratio is read here)
    setSize(w, h) {
      size.w = w;
      size.h = h;
      if (!composer) return;
      composer.setPixelRatio(dpr());
      composer.setSize(w, h);
      gtaoPass?.setSize(
        Math.max(1, Math.floor((w * dpr()) / 2)),
        Math.max(1, Math.floor((h * dpr()) / 2)),
      );
    },

    // Switch tier. Resolves with the tier actually in force: it is "low" when
    // the composer could not be created. A newer call supersedes an older one.
    async setTier(next) {
      const mine = ++token;
      let target = TIERS[next] ? next : "low";
      const cfg = tierConfig(target);
      if (cfg.composer) {
        try {
          await ensureComposer(cfg);
        } catch (err) {
          console.warn("Digital Twin: post-processing unavailable", err);
          disposeComposer();
          target = "low";
          onFallback?.(err);
        }
      }
      if (disposed || mine !== token) return tier;
      if (!tierConfig(target).composer) disposeComposer();
      tier = target;
      applyShadowConfig();
      site?.setQualityTier?.(tier);
      return tier;
    },

    enterGlobe() {
      if (site) {
        site.setQualityTier?.(null);
        if (rigAdded) scene.remove(rig);
        rigAdded = false;
        site = null;
        applyShadowConfig();
      }
      bgSite.visible = false;
      bgSpace.visible = true;
      if (gtaoPass) gtaoPass.enabled = false;
    },

    enterSite(siteScene) {
      ensureEnvironment();
      site = siteScene;
      fitShadow(siteScene.bounds);
      if (!rigAdded) scene.add(rig);
      rigAdded = true;
      bgSite.visible = true;
      bgSpace.visible = false;
      if (gtaoPass) gtaoPass.enabled = true;
      applyShadowConfig();
      siteScene.setQualityTier?.(tier);
    },

    // A change a static map would not show (new prop, stock...) asks for one
    requestShadowUpdate() {
      forceShadow = true;
    },

    // One frame. Shadows: refreshed at 20 Hz (High) / 10 Hz (Medium) while the
    // scene moves, never while paused; forced after a site change.
    render(dt, now, paused) {
      renderer.info.reset();
      const cfg = tierConfig(tier);
      if (key.castShadow) {
        const period = 1000 / cfg.shadowHz;
        if (forceShadow || (!paused && now - lastShadow >= period)) {
          renderer.shadowMap.needsUpdate = true;
          lastShadow = now;
          forceShadow = false;
        }
      }
      if (composer) {
        try {
          composer.render(dt);
          return;
        } catch (err) {
          // A driver that cannot run the composer: go to Low for good
          console.warn("Digital Twin: composer failed, using Low", err);
          disposeComposer();
          tier = "low";
          applyShadowConfig();
          site?.setQualityTier?.(tier);
          onFallback?.(err);
        }
      }
      renderer.render(scene, camera);
    },

    // Runs `fn` with the backgrounds hidden over a black clear, so a test can
    // tell scene pixels (any channel > 0) from empty ones exactly
    withoutBackground(fn) {
      const a = bgSite.visible;
      const b = bgSpace.visible;
      bgSite.visible = bgSpace.visible = false;
      try {
        return fn();
      } finally {
        bgSite.visible = a;
        bgSpace.visible = b;
      }
    },

    info: () => ({
      tier,
      composer: !!composer,
      passes: passNames,
      shadowMap: key.castShadow ? key.shadow.mapSize.x : 0,
      samples: composer ? composer.renderTarget1.samples : 0,
      bloom: bloomPass
        ? { strength: bloomPass.strength, threshold: bloomPass.threshold }
        : null,
      gtao: !!gtaoPass,
      environment: !!envTarget,
    }),

    dispose() {
      if (disposed) return;
      disposed = true;
      token++;
      disposeComposer();
      key.shadow.map?.dispose();
      key.shadow.dispose();
      rim.shadow.dispose();
      if (rigAdded) scene.remove(rig);
      scene.remove(bgSite, bgSpace);
      bgSite.material.dispose();
      bgSpace.material.dispose();
      bgGeo.dispose();
      envTarget?.dispose();
      scene.environment = null;
      envTarget = null;
    },
  };
  return api;
}
