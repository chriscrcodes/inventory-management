import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Group,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  RingGeometry,
  Quaternion,
  Sphere,
  Vector3,
} from "three";
import { buildGlobeVehicles } from "./globeVehicles.js";
import { createRoute } from "./routes.js";
import { GLOBE } from "./studioPalette.js";

// Cargo vehicles on the globe: planes, ships and trucks. Everything here is a
// plain three.js layer (no Vue): the engine feeds it state frames and calls
// update() once per rendered frame.
//
// Rendering: 3 InstancedMeshes (one per mode, so the shape tells the mode even
// without colour) + ONE LineSegments for the faint route lanes of all active
// shipments + one selection ring.

const CAPACITY = 24; // instances per mode
const STATUS = ["loading", "in_transit", "waiting", "berthed", "arrived"];
const MODES = ["plane", "ship", "truck"];
const SNAP_ERROR = 0.02; // |server - local| above this snaps instead of easing
const HOLD_WAITING = 0.99; // a ship waiting for a berth stops just short
const FADE_SECONDS = 0.6;
const LANE_STEP = 0.012; // rad between lane samples (dash pattern unit)
const LANE_MAX_STEPS = 420; // per shipment (a route is at most ~5 rad)
const LANE_REBUILD_MS = 1000; // lanes grow with progress, at most 1 Hz
const LANE_MIN_DELTA = 0.004; // ... and only when something moved this much
const PICK_RADIUS_PX = 14;
const HORIZON = 0.985 * 0.985; // dot(p, camera) above this: p faces the camera
const REF_DIST = 3.3; // camera distance at which vehicles have scale 1
const UP = new Vector3(0, 1, 0);
const AXIS_X = new Vector3(1, 0, 0);

// Vehicle models (globeVehicles.js): a recognisable ship, plane and truck, each
// with a near level (zoomed in) and a far level (default distance / Low tier).
// Local axes: +Z forward, +Y up (the radial direction on the globe).
const NEAR_DIST = 2.6; // camera distance below which the near level is drawn

export function createShipmentLayer() {
  const group = new Group();
  group.renderOrder = 3;

  const geos = buildGlobeVehicles();
  // Vertex colours carry the livery and the baked light; the instance colour
  // tints (amber for urgent shipments)
  const vehicleMat = new MeshBasicMaterial({
    color: 0xffffff,
    vertexColors: true,
  });
  // meshes[mode] = { near, far }: ONE of them is drawn per frame (3 draw
  // calls in all), chosen by the camera distance
  const meshes = {};
  // slot -> shipment id, per mode (for debugging / picking by slot)
  const slotIds = {};
  for (const mode of MODES) {
    meshes[mode] = {};
    for (const lod of ["near", "far"]) {
      const mesh = new InstancedMesh(geos[mode][lod], vehicleMat, CAPACITY);
      mesh.count = 0;
      mesh.frustumCulled = false; // instances move; the layer has its own gate
      mesh.renderOrder = 3;
      mesh.userData.mode = mode;
      mesh.userData.lod = lod;
      mesh.setColorAt(0, new Color(1, 1, 1)); // allocates instanceColor
      group.add(mesh);
      meshes[mode][lod] = mesh;
    }
    slotIds[mode] = new Array(CAPACITY).fill(null);
  }
  let lowTier = false; // Low quality: the far level only

  // Lanes: pre-allocated vertex buffer, drawRange set per rebuild
  const laneGeo = new BufferGeometry();
  const laneBuf = new Float32Array(CAPACITY * LANE_MAX_STEPS * 2 * 3);
  laneGeo.setAttribute("position", new BufferAttribute(laneBuf, 3));
  laneGeo.setDrawRange(0, 0);
  // The lane covers the whole globe: a fixed bounding sphere avoids recomputes
  laneGeo.boundingSphere = new Sphere(new Vector3(), 1.2);
  const laneMat = new LineBasicMaterial({
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
  });
  const lanes = new LineSegments(laneGeo, laneMat);
  lanes.frustumCulled = false;
  lanes.renderOrder = 2;
  group.add(lanes);

  // Selection ring, laid flat on the surface under the selected vehicle
  const ringGeo = new RingGeometry(0.04, 0.048, 32);
  const ringMat = new MeshBasicMaterial({
    side: DoubleSide,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  });
  const ring = new Mesh(ringGeo, ringMat);
  ring.visible = false;
  ring.renderOrder = 4;
  group.add(ring);

  // ---- records ---------------------------------------------------------------
  // id -> { id, mode, urgency, route, status, p0, t0, rate, offset,
  //         progress, fade, fading, seenInSh, pos, tan, shown }
  const recs = new Map();
  let selectedId = null;
  let hoveredId = null;
  let lanesDirty = true;
  let lastLaneBuild = 0;
  let laneProgress = new Map(); // id -> progress at the last lane build
  let active = true;
  let disposed = false;

  const nowSec = () => performance.now() / 1000;

  const makeRec = (s) => {
    const mode = MODES.includes(s.mode) ? s.mode : "truck";
    const status = typeof s.status === "string" ? s.status : "in_transit";
    return {
      id: s.id,
      mode,
      urgency: s.urgency || "normal",
      route: createRoute(s.route || [], mode),
      status,
      p0: s.progress || 0,
      t0: nowSec(),
      rate: s.duration > 0 ? 1 / s.duration : 0,
      offset: 0,
      progress: s.progress || 0,
      fade: 1,
      fading: false,
      // A record from `sn` is not in `sh` yet: only start treating a missing
      // `sh` entry as "arrived" once it has been seen there
      seenInSh: false,
      pos: new Vector3(),
      tan: new Vector3(0, 0, 1),
      shown: false,
    };
  };

  // Current anchored estimate of a record's progress (no easing offset)
  const estimate = (r, now) => {
    if (r.status === "in_transit")
      return Math.min(1, r.p0 + (now - r.t0) * r.rate);
    if (r.status === "waiting") return Math.min(HOLD_WAITING, r.p0);
    return r.p0; // loading / berthed / arrived: no motion
  };

  // Seed or resync: the list replaces everything (active shipments only)
  function setShipments(list) {
    const keep = new Set();
    for (const s of list || []) {
      if (!s?.id || s.status === "arrived") continue;
      keep.add(s.id);
      const old = recs.get(s.id);
      if (old) {
        syncRec(old, s.progress, s.status, true);
      } else {
        const r = makeRec(s);
        r.seenInSh = true; // snapshot entries are active by definition
        recs.set(s.id, r);
      }
    }
    for (const id of [...recs.keys()]) if (!keep.has(id)) recs.delete(id);
    lanesDirty = true;
  }

  // Re-anchor from a server value. `snap` skips the easing.
  function syncRec(r, progress, status, snap = false) {
    const now = nowSec();
    const cur = r.progress;
    r.status = status;
    r.p0 = progress;
    r.t0 = now;
    // Small disagreements ease out (offset decays in update()); big ones snap
    r.offset =
      snap || Math.abs(cur - progress) > SNAP_ERROR ? 0 : cur - progress;
    if (status === "waiting") r.offset = 0;
  }

  // State frame: sh = [[id, progress, statusCode]] for active shipments,
  // sn = full records created since the previous frame
  function applyFrame(sh, sn) {
    for (const s of sn || []) {
      if (s?.id && !recs.has(s.id) && s.status !== "arrived") {
        recs.set(s.id, makeRec(s));
        lanesDirty = true;
      }
    }
    if (!sh) return;
    const seen = new Set();
    for (const [id, progress, code] of sh) {
      const r = recs.get(id);
      if (!r || r.fading) continue;
      seen.add(id);
      r.seenInSh = true;
      const status = STATUS[code] || "in_transit";
      if ((status === "berthed") !== (r.status === "berthed"))
        lanesDirty = true;
      syncRec(r, progress, status);
    }
    // No longer reported: it arrived. Park it at the destination and fade out.
    for (const r of recs.values()) {
      if (r.fading || seen.has(r.id) || !r.seenInSh) continue;
      r.fading = true;
      r.fade = 1;
      r.progress = 1;
      r.p0 = 1;
      r.status = "arrived";
      lanesDirty = true;
    }
  }

  // ---- per-frame update ------------------------------------------------------
  const m4 = new Matrix4();
  const bx = new Vector3();
  const by = new Vector3();
  const bz = new Vector3();
  const tmpColor = new Color();
  const vehicleColor = new Color(GLOBE.vehicle);
  const urgentColor = new Color(GLOBE.urgent);
  const quat = new Quaternion();
  const rv = new Vector3();

  function update(dt, camera) {
    if (disposed || !active) return;
    const now = nowSec();
    const scale = Math.min(
      1.5,
      Math.max(0.55, camera.position.length() / REF_DIST),
    );
    const ease = Math.exp(-dt * 5);
    const counts = { plane: 0, ship: 0, truck: 0 };
    const lod =
      !lowTier && camera.position.length() < NEAR_DIST ? "near" : "far";
    const text = vehicleColor;
    const warn = urgentColor;
    let moved = false;

    for (const [id, r] of recs) {
      if (r.fading) {
        r.fade -= dt / FADE_SECONDS;
        if (r.fade <= 0) {
          recs.delete(id);
          if (selectedId === id) ring.visible = false;
          lanesDirty = true;
          continue;
        }
      } else {
        r.offset *= ease;
        if (Math.abs(r.offset) < 1e-4) r.offset = 0;
        r.progress = Math.min(1, Math.max(0, estimate(r, now) + r.offset));
      }
      r.route.sample(r.progress, r.pos, r.tan);
      // Berthed ships are hidden here (a later phase draws them as props)
      r.shown = r.status !== "berthed" && counts[r.mode] < CAPACITY;
      if (!r.shown) continue;
      const slot = counts[r.mode]++;
      const mesh = meshes[r.mode][lod];
      slotIds[r.mode][slot] = id;

      const emphasis = id === selectedId || id === hoveredId ? 1.35 : 1;
      const s = scale * emphasis * (r.fading ? r.fade : 1);
      by.copy(r.pos).normalize();
      bz.copy(r.tan);
      bx.crossVectors(by, bz).normalize();
      m4.makeBasis(
        bx.multiplyScalar(s),
        by.multiplyScalar(s),
        bz.multiplyScalar(s),
      );
      m4.setPosition(r.pos);
      mesh.setMatrixAt(slot, m4);
      mesh.setColorAt(slot, tmpColor.copy(r.urgency === "high" ? warn : text));

      if (id === selectedId) {
        ring.visible = true;
        // (by/bx/bz were scaled above: use a fresh unit radial for the ring)
        rv.copy(r.pos).normalize();
        ring.position.copy(rv).multiplyScalar(1.004);
        ring.quaternion.setFromUnitVectors(UP, rv);
        // RingGeometry faces +Z: tip it flat so its normal is the radial
        ring.quaternion.multiply(quat.setFromAxisAngle(AXIS_X, -Math.PI / 2));
        ring.scale.setScalar(scale);
      }
      const prev = laneProgress.get(id);
      if (prev === undefined || Math.abs(prev - r.progress) > LANE_MIN_DELTA)
        moved = true;
    }
    if (!selectedId || !recs.get(selectedId)?.shown) ring.visible = false;

    for (const mode of MODES) {
      for (const level of ["near", "far"]) {
        const mesh = meshes[mode][level];
        // Only the chosen level has instances (a count of 0 draws nothing)
        mesh.count = level === lod ? counts[mode] : 0;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }

    if (lanesDirty || (moved && now * 1000 - lastLaneBuild > LANE_REBUILD_MS)) {
      rebuildLanes();
    }
  }

  // Lane geometry: the route from its start up to the vehicle, drawn as
  // segments with a pattern baked into the geometry (one draw call for all
  // modes): plane = dashed, ship = solid, truck = dotted. The pattern is
  // anchored at the route start so it does not crawl as the lane grows.
  const lp = new Vector3();
  const lq = new Vector3();
  const lt = new Vector3();
  function rebuildLanes() {
    lanesDirty = false;
    lastLaneBuild = performance.now();
    laneProgress = new Map();
    let v = 0;
    const push = (p) => {
      laneBuf[v++] = p.x;
      laneBuf[v++] = p.y;
      laneBuf[v++] = p.z;
    };
    // Lanes sit a hair below the vehicle so the two never z-fight
    const lower = (p, radius) => p.multiplyScalar((radius - 0.0015) / radius);
    for (const r of recs.values()) {
      if (r.fading || r.status === "berthed" || !r.route.length) continue;
      laneProgress.set(r.id, r.progress);
      const len = r.route.length;
      const steps = Math.min(
        LANE_MAX_STEPS,
        Math.floor((r.progress * len) / LANE_STEP),
      );
      for (let i = 0; i < steps; i++) {
        let on = true;
        let a0 = i;
        let a1 = i + 1;
        if (r.mode === "plane") on = i % 5 < 3;
        else if (r.mode === "truck") {
          on = i % 3 === 0;
          a1 = i + 0.5; // short dot
        }
        if (!on || v + 6 > laneBuf.length) continue;
        let rad = r.route.sample((a0 * LANE_STEP) / len, lp, lt);
        push(lower(lp, rad));
        rad = r.route.sample((a1 * LANE_STEP) / len, lq, lt);
        push(lower(lq, rad));
      }
    }
    laneGeo.setDrawRange(0, v / 3);
    laneGeo.attributes.position.needsUpdate = true;
  }

  // ---- interaction -----------------------------------------------------------
  const pv = new Vector3();
  // Nearest shown vehicle within PICK_RADIUS_PX of the pointer that faces the
  // camera. Screen-space instead of a mesh raycast: vehicles are only ~10 px
  // wide, so exact ray hits would be too fiddly to aim at.
  function pick(clientX, clientY, camera, rect) {
    if (!active) return null;
    camera.updateMatrixWorld();
    group.updateWorldMatrix(true, false);
    let best = null;
    let bestD = PICK_RADIUS_PX;
    for (const r of recs.values()) {
      if (!r.shown || r.fading) continue;
      pv.copy(r.pos).applyMatrix4(group.matrixWorld);
      // Behind the globe (hidden by the sea sphere)? Not pickable.
      if (pv.dot(camera.position) < HORIZON) continue;
      pv.project(camera);
      const x = rect.left + (pv.x * 0.5 + 0.5) * rect.width;
      const y = rect.top + (-pv.y * 0.5 + 0.5) * rect.height;
      const d = Math.hypot(x - clientX, y - clientY);
      if (d < bestD) {
        bestD = d;
        best = r.id;
      }
    }
    return best;
  }

  function screenOf(id, camera, rect) {
    const r = recs.get(id);
    if (!r) return null;
    camera.updateMatrixWorld();
    group.updateWorldMatrix(true, false);
    pv.copy(r.pos).applyMatrix4(group.matrixWorld);
    const facing = pv.dot(camera.position) >= HORIZON;
    pv.project(camera);
    return {
      x: rect.left + (pv.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-pv.y * 0.5 + 0.5) * rect.height,
      facing,
      inView: pv.z < 1 && Math.abs(pv.x) <= 1 && Math.abs(pv.y) <= 1,
    };
  }

  // Current lat/lng (degrees) of a shipment, or null when unknown / gone.
  // Inverse of latLngToVec3 in geo.js.
  function latLngOf(id) {
    const r = recs.get(id);
    if (!r || r.fading) return null;
    const n = pv.copy(r.pos).normalize();
    const lat =
      90 - (Math.acos(Math.min(1, Math.max(-1, n.y))) * 180) / Math.PI;
    let lng = (Math.atan2(n.z, -n.x) * 180) / Math.PI - 180;
    if (lng < -180) lng += 360;
    return { lat, lng };
  }

  function applyTheme() {
    // Fixed globe palette (see studioPalette.GLOBE), not the app theme
    laneMat.color.set(GLOBE.lane);
    ringMat.color.set(GLOBE.select);
  }
  applyTheme();

  function dispose() {
    if (disposed) return;
    disposed = true;
    group.removeFromParent();
    for (const mode of MODES) {
      for (const lod of ["near", "far"]) {
        meshes[mode][lod].dispose(); // frees the instance buffers
        geos[mode][lod].dispose();
      }
    }
    vehicleMat.dispose();
    laneGeo.dispose();
    laneMat.dispose();
    ringGeo.dispose();
    ringMat.dispose();
    recs.clear();
  }

  return {
    group,
    setShipments,
    applyFrame,
    update,
    pick,
    screenOf,
    latLngOf,
    applyTheme,
    select(id) {
      selectedId = id || null;
      if (!selectedId) ring.visible = false;
    },
    hover(id) {
      hoveredId = id || null;
    },
    has: (id) => recs.has(id),
    // DEV: drop synthetic records (ids starting with `prefix`)
    debugClear(prefix) {
      for (const id of [...recs.keys()])
        if (id.startsWith(prefix)) recs.delete(id);
      lanesDirty = true;
    },
    // Quality tier: Low draws the far (simplest) level only
    setTier(tier) {
      lowTier = tier === "low";
    },
    // DEV: triangles per instance of each level, and the level in use
    debugLods: () =>
      Object.fromEntries(
        MODES.map((m) => [
          m,
          {
            near: geos[m].near.attributes.position.count / 3,
            far: geos[m].far.attributes.position.count / 3,
          },
        ]),
      ),
    setActive(on) {
      active = on;
      group.visible = on;
    },
    // DEV: what is rendered right now
    debugList() {
      return [...recs.values()].map((r) => {
        const ll = latLngOf(r.id);
        return {
          id: r.id,
          mode: r.mode,
          progress: +r.progress.toFixed(4),
          lat: ll && +ll.lat.toFixed(3),
          lng: ll && +ll.lng.toFixed(3),
          visible: r.shown && !r.fading,
          status: r.status,
        };
      });
    },
    count: () => recs.size,
    dispose,
  };
}
