import {
  BoxGeometry,
  BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Quaternion,
  Vector3,
} from "three";
import { buildPlane } from "./planeModels.js";
import { CONTAINER, SHIP, buildShip } from "./shipModels.js";
import { buildPadStatics, QUAY } from "./quayModels.js";
import { createVehicleTextures } from "./vehicleTextures.js";

// Props on the factory pads: a ship in the slip at the berth and a plane on
// the apron, shown while a shipment of the factory is `loading`; plus the
// static scenery of both pads (quay, crane, container yard, apron paint and
// ground equipment).
//
// Draw calls (all pads present): water, hull, deck, containers (instanced:
// the yard + the ship's load), lamps (instanced), wake, the baked statics,
// plane body, plane gear = 9; the ship / plane ones only while a vehicle is
// there. Everything is procedural (shipModels / planeModels / quayModels):
// no files. Detail follows the quality tier (setTier): High ~10k triangles
// per ship, mid ~5k, low ~2k; the models are built the first time a vehicle
// needs them and rebuilt (old geometry disposed) when the tier changes.
//
// Local axes of a vehicle: +Z forward (bow / nose), +Y up, +X port. It faces
// away from the factory along the pad's heading axis. Time is passed in
// (performance clock, ms); no Vue state is involved.

// The server's loading time (demo seconds as ms): the approach included. Keep
// in step with LOAD_SECONDS in server/twin/shipments.py.
export const LOAD_MS = 60000;
// Slide in / out per vehicle (v6: was 3 s for both, i.e. ~12 m/s average for
// the ship and a plane rolling at up to 24 m/s). Ship: 36 m in 36 s = 1 m/s on
// average, 1.5 m/s at the peak; plane: quadratic roll, 72 m / 12 s = 6 m/s at
// the start of the roll. The server reserves the pad for the same time after
// a departure (PAD_CLEAR_SECONDS), so the next vehicle never overlaps.
const SLIDE_MS = { ship: 36000, plane: 12000 };
const BERTH_SHIFT = 0.9; // m the berthed ship sits toward the sea (its bow is clear of the closing wall)
const SLIDE_DIST = 36; // m from the pad centre a vehicle comes from / goes to
const PLANE_RISE = 7; // m a plane has climbed by the end of its take-off roll
const PLANE_PITCH = 0.28; // rad nose-up while climbing
const PAD_Y = 0.06;
const MAX_CONTAINERS = 280; // yard stacks + the ship's load
const MAX_LAMPS = 40;
const STROBE_MS = 1300;

const TIER_LOD = { high: "high", medium: "mid", low: "low" };

const smooth = (x) => {
  const k = Math.min(1, Math.max(0, x));
  return k * k * (3 - 2 * k);
};
// A stable choice per shipment: most ships carry containers, some oil
const hash = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++)
    h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  // Final avalanche: ids that differ in one character still spread over 0..1
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

export function createPadProps({
  berth,
  apron,
  reduced = false,
  materials,
  tier = "high",
}) {
  // Which way is out: along the pad's heading axis, away from the floor centre
  const outward = (rect) => {
    let psi = rect.heading || 0;
    if (rect.x * Math.sin(psi) + rect.z * Math.cos(psi) < 0) psi += Math.PI;
    return psi;
  };
  const pads = [
    berth && { kind: "berth", mode: "ship", rect: berth },
    apron && { kind: "apron", mode: "plane", rect: apron },
  ]
    .filter(Boolean)
    .map((p) => ({
      ...p,
      psi: outward(p.rect),
      // prop: { id, phase: 'in'|'idle'|'out', t0, endAt, fill, off, lift,
      //         variant, sig }
      prop: null,
      // the shipment that should be there: { id, endAt } or null
      desired: null,
    }));
  const berthPad = pads.find((p) => p.kind === "berth") || null;
  const apronPad = pads.find((p) => p.kind === "apron") || null;

  const root = new Group();
  const textures = createVehicleTextures();

  // ---- materials ---------------------------------------------------------------------------
  // One hull material per variant: the paint bands live in the hull texture
  const hullMats = new Map();
  const hullMatFor = (variant) => {
    // The big (4096 px) texture only on High; one material per variant and size
    const wide = curTier === "high";
    const key = `${variant}:${wide}`;
    let m = hullMats.get(key);
    if (!m) {
      m = materials.paint({
        vertexColors: true,
        map: textures.hull(variant, wide),
        roughness: 0.55,
        metalness: 0.15,
      });
      hullMats.set(key, m);
    }
    return m;
  };
  let curTier = null; // (declared here: the hull material depends on it)
  const hullMat = materials.paint({
    vertexColors: true,
    roughness: 0.55,
    metalness: 0.15,
  });
  const deckMat = materials.paint({
    vertexColors: true,
    roughness: 0.6,
    metalness: 0.2,
  });
  const staticMat = materials.paint({
    vertexColors: true,
    roughness: 0.75,
    metalness: 0.1,
  });
  const planeMat = materials.paint({
    vertexColors: true,
    roughness: 0.55,
    metalness: 0.05,
  });
  const boxMat = materials.paint({
    map: textures.container(),
    roughness: 0.55,
    metalness: 0.12,
  });
  const lampMat = materials.lamp(3.5);
  const waterMat = new MeshBasicMaterial({
    map: textures.water(),
    transparent: true,
    depthWrite: false,
  });
  const foamMat = new MeshBasicMaterial({
    map: textures.foam(),
    transparent: true,
    depthWrite: false,
    vertexColors: true,
    opacity: 0,
    side: DoubleSide,
  });

  // ---- meshes --------------------------------------------------------------------------------
  const empty = () => new BufferGeometry();
  const mk = (geo, mat, { cast = true, receive = false, order = 0 } = {}) => {
    const m = new Mesh(geo, mat);
    m.castShadow = cast;
    m.receiveShadow = receive;
    m.frustumCulled = false;
    m.renderOrder = order;
    m.visible = false;
    root.add(m);
    return m;
  };
  const statics = mk(empty(), staticMat, { receive: true });
  const hull = mk(empty(), hullMat);
  const deck = mk(empty(), deckMat);
  // Mooring lines: their own mesh, drawn only while the ship lies at the quay
  // (a moving ship has nothing to be tied to)
  const moor = mk(empty(), deckMat, { cast: false });
  const planeBody = mk(empty(), planeMat);
  const planeGear = mk(empty(), planeMat);

  // Water: one quad along the slip, uv.v from the quay end to the open sea
  const waterGeo = new BufferGeometry();
  {
    const hw = QUAY.halfChannel;
    const z0 = -QUAY.halfLength;
    const z1 = QUAY.halfLength + SLIDE_DIST + 6;
    waterGeo.setAttribute(
      "position",
      new Float32BufferAttribute(
        [-hw, 0, z0, hw, 0, z0, hw, 0, z1, -hw, 0, z1],
        3,
      ),
    );
    waterGeo.setAttribute(
      "normal",
      new Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3),
    );
    waterGeo.setAttribute(
      "uv",
      new Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2),
    );
    waterGeo.setIndex([0, 2, 1, 0, 3, 2]);
  }
  const water = mk(waterGeo, waterMat, { cast: false, order: 1 });
  water.userData.noAO = true;
  water.visible = !!berthPad;
  if (berthPad) {
    water.position.set(berthPad.rect.x, QUAY.water, berthPad.rect.z);
    water.rotation.y = berthPad.psi;
  }

  // Wake: bow wave, two arms and a stern trail of soft foam quads, alpha
  // fading along their length (4-component vertex colours)
  let bowIndices = 0;
  const wakeGeo = (() => {
    const pos = [];
    const uv = [];
    const col = [];
    const idx = [];
    const strip = (pts, w0, w1, a0, a1, rep) => {
      // pts: [[x,z], ...] centreline, width grows w0 -> w1, alpha a0 -> a1
      const base = pos.length / 3;
      for (let i = 0; i < pts.length; i++) {
        const k = i / (pts.length - 1);
        const [x, z] = pts[i];
        const [nx, nz] = (() => {
          const a = pts[Math.max(0, i - 1)];
          const b = pts[Math.min(pts.length - 1, i + 1)];
          const dx = b[0] - a[0];
          const dz = b[1] - a[1];
          const l = Math.hypot(dx, dz) || 1;
          return [-dz / l, dx / l];
        })();
        const w = (w0 + (w1 - w0) * k) / 2;
        const a = a0 + (a1 - a0) * k;
        for (const s of [-1, 1]) {
          pos.push(x + nx * w * s, 0, z + nz * w * s);
          uv.push(s < 0 ? 0 : 1, k * rep);
          col.push(1, 1, 1, a);
        }
        if (i < pts.length - 1) {
          const b = base + i * 2;
          idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
        }
      }
    };
    const arm = (s) => {
      const pts = [];
      for (let k = 0; k <= 6; k++) {
        const u = k / 6;
        pts.push([s * (1.15 + u * 2.4), 6.0 - u * 11]);
      }
      return pts;
    };
    // Bow wave curling back from the stem
    for (const s of [1, -1])
      strip(
        [
          [s * 0.15, 7.7],
          [s * 0.7, 6.7],
          [s * 1.2, 5.6],
        ],
        0.45,
        0.6,
        1,
        0.4,
        1.5,
      );
    // Everything above is the bow wave: a ship backing out draws from here on
    bowIndices = idx.length;
    strip(arm(1), 0.3, 0.9, 0.85, 0, 5);
    strip(arm(-1), 0.3, 0.9, 0.85, 0, 5);
    // Foam trail behind the stern
    const trail = [];
    for (let k = 0; k <= 8; k++) trail.push([0, -7.4 - k * 2.2]);
    strip(trail, 1.8, 3.6, 0.9, 0, 9);
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(pos, 3));
    g.setAttribute("uv", new Float32BufferAttribute(uv, 2));
    g.setAttribute("color", new Float32BufferAttribute(col, 4));
    g.setIndex(idx);
    return g;
  })();
  const wake = mk(wakeGeo, foamMat, { cast: false, order: 2 });
  wake.userData.noAO = true;

  // Containers: one instanced box (corrugation texture x instance colour);
  // slots [0, yardN) are the quay yard, the rest the ship's load
  const boxGeo = new BoxGeometry(CONTAINER.w, CONTAINER.h, CONTAINER.l);
  // Point each face at its region of the container atlas: sides (+-X, the long
  // faces) u 0-0.5, door ends (+-Z) 0.5-0.75, roof and floor 0.75-1.
  {
    const uv = boxGeo.attributes.uv;
    const regions = [
      [0, 0.5], // +X
      [0, 0.5], // -X
      [0.75, 1], // +Y
      [0.75, 1], // -Y
      [0.5, 0.75], // +Z
      [0.5, 0.75], // -Z
    ];
    for (let f = 0; f < 6; f++)
      for (let k = 0; k < 4; k++) {
        const i = f * 4 + k;
        uv.setX(
          i,
          regions[f][0] + uv.getX(i) * (regions[f][1] - regions[f][0]),
        );
      }
    uv.needsUpdate = true;
  }
  const boxes = new InstancedMesh(boxGeo, boxMat, MAX_CONTAINERS);
  boxes.instanceMatrix.setUsage(DynamicDrawUsage);
  boxes.count = 0;
  boxes.castShadow = true;
  boxes.receiveShadow = true;
  boxes.frustumCulled = false;
  boxes.setColorAt(0, new Color(1, 1, 1));
  boxes.visible = false;
  root.add(boxes);

  // Lamps: instanced unit boxes (navigation lights, strobes, light masts)
  const lampGeo = new BoxGeometry(1, 1, 1);
  const lamps = new InstancedMesh(lampGeo, lampMat, MAX_LAMPS);
  lamps.instanceMatrix.setUsage(DynamicDrawUsage);
  lamps.count = 0;
  lamps.frustumCulled = false;
  lamps.castShadow = false;
  lamps.userData.noAO = true;
  lamps.setColorAt(0, new Color(1, 1, 1));
  lamps.visible = false;
  root.add(lamps);

  const meshes = [
    water,
    statics,
    hull,
    deck,
    moor,
    boxes,
    lamps,
    wake,
    planeBody,
    planeGear,
  ];

  // ---- models (built for the current tier, on demand) ---------------------------------------------
  let staticLamps = [];
  let yardN = 0;
  const shipCache = new Map(); // variant -> { hull, deck, slots, lamps }
  let planeModel = null;

  function freeModels() {
    for (const m of shipCache.values()) {
      m.hull.dispose();
      m.deck.dispose();
      m.moor.dispose();
    }
    shipCache.clear();
    if (planeModel) {
      planeModel.body.dispose();
      planeModel.gear?.dispose();
      planeModel = null;
    }
  }
  const shipModel = (variant) => {
    let m = shipCache.get(variant);
    if (!m) {
      m = buildShip(variant, TIER_LOD[curTier] || "high");
      shipCache.set(variant, m);
    }
    return m;
  };
  const getPlane = () =>
    (planeModel ||= buildPlane(TIER_LOD[curTier] || "high"));

  const _c = new Color();
  const _m = new Matrix4();
  const _p = new Vector3();
  const _s = new Vector3();
  const _q = new Quaternion();
  const _qy = new Quaternion();
  const AXIS_Y = new Vector3(0, 1, 0);
  const AXIS_X = new Vector3(1, 0, 0);
  const ZERO = new Matrix4().makeScale(0, 0, 0);

  // The static scenery of both pads: rebuilt when the tier changes
  function setTier(next) {
    const t = TIER_LOD[next] ? next : "high";
    if (t === curTier || !pads.length) return;
    curTier = t;
    statics.geometry.dispose();
    const built = buildPadStatics(pads, { fine: t === "high", y0: 0 });
    statics.geometry = built.geometry;
    statics.visible = true;
    staticLamps = built.lamps;
    yardN = Math.min(built.slots.length, MAX_CONTAINERS - 190);
    for (let i = 0; i < yardN; i++) {
      boxes.setMatrixAt(i, _m.copy(built.slots[i].m).scale(_s.set(1, 1, 1)));
      boxes.setColorAt(i, _c.set(built.slots[i].color));
    }
    boxes.instanceColor.needsUpdate = true;
    boxes.visible = true;
    // The vehicles' models follow the tier
    freeModels();
    for (const p of pads) if (p.prop) p.prop.sig = null;
    wroteLamps = false;
    writeLamps(performance.now());
    anyChange = true;
  }

  // ---- pose ----------------------------------------------------------------------------------------
  const readyMat = (p) => {
    const { prop } = p;
    const r = p.rect;
    // Plane: pivots to face outward at the end of its roll in
    let psi = p.psi;
    if (p.mode === "plane" && prop.phase === "in" && !reduced) {
      const k = Math.min(1, (prop.now - prop.t0) / SLIDE_MS.plane);
      psi += Math.PI * (1 - smooth((k - 0.6) / 0.4));
    }
    if (p.mode === "ship") {
      // The ship ties up bow in (toward the factory end of the slip). It
      // arrives bow first and backs out stern first, as a ship does from a
      // dead-end slip (there is no room to turn in it).
      psi += Math.PI;
    }
    const along = prop.off + (p.mode === "ship" ? BERTH_SHIFT : 0);
    _p.set(
      r.x + Math.sin(p.psi) * along,
      PAD_Y + prop.lift,
      r.z + Math.cos(p.psi) * along,
    );
    _q.setFromAxisAngle(AXIS_Y, psi);
    if (prop.lift > 0) {
      _q.multiply(
        _qy.setFromAxisAngle(
          AXIS_X,
          -PLANE_PITCH * Math.min(1, prop.lift / PLANE_RISE),
        ),
      );
    }
    return _m.compose(_p, _q, _s.set(1, 1, 1));
  };

  // Slide offset along the heading axis (m, 0 at rest) and the plane's height
  function pose(p, now) {
    const { prop } = p;
    let off = 0;
    let lift = 0;
    prop.now = now;
    prop.speed = 0;
    if (prop.phase !== "idle") {
      const k = Math.min(1, (now - prop.t0) / SLIDE_MS[p.mode]);
      prop.speed = 4 * k * (1 - k); // 0 at rest, 1 at mid-slide
      if (p.mode === "ship") {
        off = SLIDE_DIST * (prop.phase === "in" ? 1 - smooth(k) : smooth(k));
      } else {
        // Plane: lands / takes off. Quadratic roll, climbing past mid-roll
        const u = prop.phase === "in" ? 1 - k : k;
        off = SLIDE_DIST * u * u;
        lift = PLANE_RISE * smooth((u - 0.45) / 0.55);
      }
    }
    prop.off = off;
    prop.lift = lift;
  }

  const slotM = new Matrix4();
  const slotPos = new Vector3();
  function writeShip(p) {
    const { prop } = p;
    const variant = prop.variant;
    const model = shipModel(variant);
    if (prop.sig !== variant) {
      hull.geometry = model.hull;
      hull.material = hullMatFor(variant);
      deck.geometry = model.deck;
      moor.geometry = model.moor;
      prop.sig = variant;
      prop.written = -1;
    }
    const mat = readyMat(p);
    moor.visible = prop.phase === "idle";
    for (const m of [hull, deck, moor]) {
      m.position.set(mat.elements[12], mat.elements[13], mat.elements[14]);
      m.quaternion.setFromRotationMatrix(mat);
      m.visible = true;
    }
    wake.position.copy(hull.position);
    wake.quaternion.copy(hull.quaternion);
    wake.position.y = QUAY.water + 0.012;
    // The wake is modelled behind the stern in the hull's own frame, so it is
    // never mirrored: arriving it trails the stern with the bow wave in front;
    // backing out of the slip only the prop wash (the bow wave is the first
    // part of the index buffer and is skipped).
    const reversing = prop.phase === "out" && !reduced;
    wake.geometry.setDrawRange(reversing ? bowIndices : 0, Infinity);
    wake.scale.set(1, 1, 1);
    foamMat.opacity = prop.speed * (reversing ? 0.45 : 0.9);
    wake.visible = prop.speed > 0.02;

    const n = Math.min(
      model.slots.length,
      MAX_CONTAINERS - yardN,
      Math.round(prop.fill * model.slots.length),
    );
    // Rewrite the containers only when the ship moved or the load grew
    if (prop.phase !== "idle" || prop.written !== n) {
      for (let i = 0; i < n; i++) {
        const s = model.slots[i];
        slotM.makeTranslation(s.x, s.y, s.z);
        boxes.setMatrixAt(yardN + i, slotM.premultiply(mat));
        if (prop.written !== n || prop.phase === "idle")
          boxes.setColorAt(yardN + i, _c.set(s.color));
      }
      prop.written = n;
      boxes.instanceColor.needsUpdate = true;
    }
    prop.n = n;
    shipBoxes = n;
    prop.model = model;
    prop.mat = mat.clone();
  }

  function writePlane(p) {
    const { prop } = p;
    const model = getPlane();
    if (prop.sig !== "plane") {
      planeBody.geometry = model.body;
      if (model.gear) planeGear.geometry = model.gear;
      prop.sig = "plane";
    }
    const mat = readyMat(p);
    for (const m of [planeBody, planeGear]) {
      m.position.set(mat.elements[12], mat.elements[13], mat.elements[14]);
      m.quaternion.setFromRotationMatrix(mat);
    }
    planeBody.visible = true;
    // Gear down on the ground, retracted once airborne
    planeGear.visible = !!model.gear && prop.lift < 1.2;
    prop.model = model;
    prop.mat = mat.clone();
  }

  let shipBoxes = 0;
  let anyActive = false;
  let anyChange = true;
  let wroteLamps = false;

  // Lamps: the static masts, plus the lights of each present vehicle
  function writeLamps(now) {
    let i = 0;
    const put = (m4, color) => {
      lamps.setMatrixAt(i, m4);
      lamps.setColorAt(i, _c.set(color));
      i++;
    };
    for (const l of staticLamps) {
      put(_m.makeScale(...l.s).setPosition(...l.p), l.color);
    }
    const phase = (now % STROBE_MS) / STROBE_MS;
    const strobeOn = phase < 0.07 || (phase > 0.16 && phase < 0.23);
    const beaconOn = now % 1700 < 400;
    for (const p of pads) {
      const prop = p.prop;
      if (!prop || !prop.model || !prop.mat) continue;
      for (const l of prop.model.lamps) {
        const on =
          l.kind === "strobe"
            ? strobeOn
            : l.kind === "beacon"
              ? beaconOn
              : true;
        if (!on) {
          put(ZERO, 0xffffff);
          continue;
        }
        slotM
          .makeScale(...l.s)
          .setPosition(...l.p)
          .premultiply(prop.mat);
        put(slotM, l.color);
      }
    }
    lamps.count = i;
    lamps.instanceMatrix.needsUpdate = true;
    lamps.instanceColor.needsUpdate = true;
    lamps.visible = i > 0;
    wroteLamps = true;
  }

  // The loading shipments of this factory: [{ id, mode, endAt }] (endAt is the
  // clock time loading ends). `animate: false` (just entered) shows props that
  // are already loading in place instead of sliding them in.
  const newProp = (id, endAt, phase, now) => ({
    id,
    phase,
    t0: now,
    endAt,
    fill: 0,
    off: 0,
    lift: 0,
    speed: 0,
    now,
    sig: null,
    written: -1,
    variant: hash(id) < 0.7 ? "container" : "tanker",
    model: null,
    mat: null,
    n: 0,
  });
  function setLoading(list, now = performance.now(), animate = true) {
    for (const p of pads) {
      const want = (list || []).find((x) => x.mode === p.mode) || null;
      p.desired = want && { id: want.id, endAt: want.endAt };
      if (!animate && want && !p.prop) {
        p.prop = newProp(want.id, want.endAt, "idle", now);
      }
    }
  }

  function hideKind(mode) {
    if (mode === "ship") {
      hull.visible = deck.visible = moor.visible = wake.visible = false;
      shipBoxes = 0;
    } else {
      planeBody.visible = planeGear.visible = false;
    }
  }

  // Per frame: advance the state machine of each pad and rewrite its parts
  function update(now = performance.now()) {
    if (!pads.length) return;
    if (curTier === null) setTier(tier);
    let active = false;
    for (const p of pads) {
      // Retire or start a prop according to the wanted shipment
      if (p.prop && (!p.desired || p.desired.id !== p.prop.id)) {
        if (reduced) {
          p.prop = null;
          hideKind(p.mode);
          anyChange = true;
        } else if (p.prop.phase !== "out") {
          p.prop.phase = "out";
          p.prop.t0 = now;
        }
      }
      if (!p.prop && p.desired) {
        // Reduced motion: no slide, the vehicle just appears
        p.prop = newProp(
          p.desired.id,
          p.desired.endAt,
          reduced ? "idle" : "in",
          now,
        );
      }
      const prop = p.prop;
      if (!prop) continue;
      if (p.desired?.id === prop.id) prop.endAt = p.desired.endAt;
      if (prop.phase !== "idle" && now - prop.t0 >= SLIDE_MS[p.mode]) {
        if (prop.phase === "out") {
          p.prop = null;
          hideKind(p.mode);
          anyChange = true;
          continue;
        }
        prop.phase = "idle";
      }
      active = true;
      // Containers fill over the loading time (full at the moment it leaves)
      prop.fill = Math.min(1, Math.max(0, 1 - (prop.endAt - now) / LOAD_MS));
      pose(p, now);
      if (p.mode === "ship") writeShip(p);
      else writePlane(p);
      anyChange = true;
    }
    anyActive = active;
    boxes.count = yardN + (berthPad?.prop ? shipBoxes : 0);
    boxes.instanceMatrix.needsUpdate = true;
    // Lamps flash: rewrite while anything is present or the set changed
    if (active || anyChange || !wroteLamps) writeLamps(now);
    anyChange = false;
  }

  // Studio colours are baked into the geometry (theme independent); kept as
  // a function because the scene calls it with the other re-tints
  function applyTheme() {}

  const padOf = (kind) => pads.find((p) => p.kind === kind) || null;

  return {
    root,
    meshes,
    pads,
    setLoading,
    setTier,
    update,
    applyTheme,
    // Label above the vehicle: shown while it is in or at rest
    hasProp: (kind) => !!padOf(kind)?.prop,
    labelVisible: (kind) => {
      const prop = padOf(kind)?.prop;
      return !!prop && prop.phase !== "out";
    },
    drawCalls: () => meshes.filter((m) => m.visible).length,
    // DEV: phase, fill and pose per pad
    debug: () =>
      pads.map((p) => ({
        kind: p.kind,
        shipment: p.prop?.id ?? null,
        phase: p.prop?.phase ?? null,
        fill: p.prop ? +p.prop.fill.toFixed(2) : 0,
        offset: p.prop ? +p.prop.off.toFixed(2) : 0,
        lift: p.prop ? +p.prop.lift.toFixed(2) : 0,
        wanted: p.desired?.id ?? null,
        containers: p.mode === "ship" && p.prop ? p.prop.n : 0,
        variant: p.mode === "ship" ? (p.prop?.variant ?? null) : null,
        triangles: p.prop?.model?.triangles ?? 0,
        tier: curTier,
        statics:
          Math.round(statics.geometry.attributes.position?.count / 3) || 0,
      })),
    // DEV: triangle count of the static scenery
    staticTriangles: () => statics.geometry.attributes.position?.count / 3 || 0,
    dispose() {
      freeModels();
      statics.geometry.dispose();
      waterGeo.dispose();
      wakeGeo.dispose();
      boxGeo.dispose();
      lampGeo.dispose();
      boxes.dispose();
      lamps.dispose();
      for (const m of [hull, deck, moor, planeBody, planeGear])
        m.geometry.dispose();
      waterMat.dispose();
      foamMat.dispose();
      textures.dispose();
      root.removeFromParent();
    },
  };
}

export { SHIP };
