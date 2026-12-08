import {
  AmbientLight,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CapsuleGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DynamicDrawUsage,
  Float32BufferAttribute,
  Group,
  HemisphereLight,
  InstancedMesh,
  LineBasicMaterial,
  LineDashedMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  RingGeometry,
  SphereGeometry,
  Vector3,
} from "three";
import { createActorTracks } from "./actorTracks.js";
import { createPadProps } from "./padProps.js";

// Cell state codes (wire format of `factory_sim`)
const RUNNING = 0;
const BLOCKED = 3;
const DOWN = 4;
const CHANGEOVER = 5;
const STATE_KEYS = [
  "stRunning",
  "stIdle",
  "stStarved",
  "stBlocked",
  "stDown",
  "stChangeover",
];
const STATE_NAMES = [
  "running",
  "idle",
  "starved",
  "blocked",
  "down",
  "changeover",
];

const WALL_H = 1.2;
const WALL_T = 0.3;
const DOCK = { x: 3.2, y: 2.6, z: 1.6 };
const GRID_STEP = 4; // m
const YARD_MARGIN = 3;
// How far a machine body is pulled toward its state colour, per state code:
// running stays close to its neutral tone, a down machine is clearly reddened
const BODY_TINT = [0.1, 0.22, 0.28, 0.32, 0.55, 0.28];
const HOVER_LIGHTEN = 0.4;
const MAX_WORKERS = 24;
const MAX_ARMS = 16;
const MAX_ITEMS = 96; // conveyor items drawn at once (one instanced mesh)
const MAX_BEACONS = 8;
const MAX_LINKS = 8; // technician -> machine dashed lines
const LINK_REACH = 3.5; // m: a standing technician this close is working there
// Conveyor items: speed along the strip (m/s), minimum gap to the previous
// item (fraction of the strip) so two never overlap
const ITEM_SPEED = 0.8;
const ITEM_GAP = 0.34;
const ITEM = { w: 0.55, h: 0.3, d: 0.55 };
const ITEM_Y = 0.3 + 0.125 + ITEM.h / 2; // on top of the conveyor strip
// Andon lamps: a state change flashes the lamp, a down lamp blinks slowly
const FLASH_MS = 600;
const BLINK_MS = 1400;
const BEACON_PULSE_MS = 1300;
const BEACON_Y = 0.13;
// Walking bob (people only): height in metres and steps per second
const BOB_H = 0.045;
const BOB_HZ = 1.7;
// Ideal cycle time per lot (s) of each equipment class: the same values as the
// server's enterprise CLASSES. Arms cycle at this pace and conveyors spawn an
// item per upstream cycle.
const CYCLE_TIME = {
  board_loader: 4,
  stencil_printer: 6,
  spi: 5,
  pick_and_place: 8,
  reflow_oven: 7,
  aoi: 5,
  dispenser: 5,
  die_attach_robot: 6,
  calibration_station: 7,
  functional_test: 6,
  laser_marker: 3,
  case_packer: 2,
  palletizer: 2.5,
  dock_staging: 1.5,
  firmware_flash: 5,
  conformal_coating: 7,
  assembly_robot: 6,
  final_labeler: 3,
  coil_winder: 6,
  component_insertion: 7,
  wave_solder: 6,
  burn_in_chamber: 8,
  hipot_test: 5,
  bar_feeder: 4,
  cnc_lathe: 8,
  cnc_mill: 9,
  deburr_station: 4,
  cmm_inspection: 6,
  magnet_insertion_robot: 6,
  eol_test: 6,
};
const DEFAULT_CT = 6;
const cycleOf = (cls) => CYCLE_TIME[cls] || DEFAULT_CT;

// Machine footprint is 4 x 3 m (the layout rect); each class scales it and
// has its own height so ovens, printers and test stations read differently.
// [height m, x fraction, z fraction]. Static cells are low furniture.
const CLASS_SHAPE = {
  board_loader: [1.4, 0.8, 0.8],
  stencil_printer: [1.8, 0.85, 0.85],
  spi: [1.5, 0.8, 0.8],
  pick_and_place: [1.9, 0.95, 0.9],
  reflow_oven: [1.6, 1.0, 0.85],
  aoi: [1.7, 0.8, 0.8],
  dispenser: [1.4, 0.75, 0.75],
  die_attach_robot: [1.0, 0.9, 0.9],
  calibration_station: [1.6, 0.8, 0.8],
  functional_test: [2.0, 0.8, 0.8],
  laser_marker: [1.8, 0.75, 0.75],
  firmware_flash: [1.3, 0.7, 0.8],
  conformal_coating: [2.1, 0.95, 0.85],
  assembly_robot: [1.0, 0.9, 0.9],
  final_labeler: [1.5, 0.7, 0.7],
  coil_winder: [1.7, 0.8, 0.8],
  component_insertion: [1.9, 0.9, 0.85],
  wave_solder: [1.5, 1.0, 0.8],
  burn_in_chamber: [2.6, 0.9, 0.9],
  hipot_test: [1.6, 0.7, 0.7],
  bar_feeder: [1.3, 1.0, 0.5],
  cnc_lathe: [2.2, 0.9, 0.85],
  cnc_mill: [2.4, 0.85, 0.9],
  deburr_station: [1.4, 0.7, 0.7],
  cmm_inspection: [2.0, 0.8, 0.85],
  magnet_insertion_robot: [1.0, 0.9, 0.9],
  eol_test: [2.1, 0.8, 0.8],
  case_packer: [2.0, 0.9, 0.85],
  palletizer: [2.6, 0.9, 0.9],
  dock_staging: [0.5, 1.0, 1.0],
  reel_rack: [1.0, 0.8, 0.5],
  agv_charger: [0.5, 0.35, 0.35],
  maintenance_bench: [0.9, 0.8, 0.5],
};
const DEFAULT_SHAPE = [1.6, 0.8, 0.8];
const shapeOf = (cls) => CLASS_SHAPE[cls] || DEFAULT_SHAPE;

// Robot arm (3 boxes + a base disc): lengths in metres. Geometry points along
// +Y from its pivot, so a pose is just two rotations about X.
const ARM = { base: 0.5, l1: 1.5, l2: 1.2, w1: 0.3, w2: 0.24 };
const REST_TILT = 0.45; // shoulder, rad
const REST_BEND = -1.0; // elbow, rad

// Focus outline: frame on the floor plus a translucent volume (as the warehouse)
const OUTLINE_PAD = 0.3;
const OUTLINE_W = 0.24;
const OUTLINE_Y = 0.1;
const OUTLINE_PULSE_MS = 900;

// Cell focus: framed from ~24 m (the rig multiplies this by 1.6) so the cell
// shows together with its neighbours on the line (7.5 m pitch)
const CELL_FOCUS_SIZE = 15;

// Label level of detail: camera distance (m) to the anchor. Far = area names,
// mid = line names, near = the cell names of the focused line.
const LOD = {
  area: { dmin: 70 },
  line: { dmin: 10, dmax: 80 },
  cell: { dmin: 0, dmax: 75 },
  pad: { dmin: 0, dmax: 140 },
};

const WHITE = new Color(1, 1, 1);

// Stable 0..1 value from an id (arm phase offsets, class shading)
const hash01 = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10007) / 10007;
};

const smoothstep = (x) => {
  const k = Math.min(1, Math.max(0, x));
  return k * k * (3 - 2 * k);
};

// Arm pose as a pure function of (clock s, state, id hash, cycle time s); the
// scene calls it every frame and eases toward the result.
// - running: a pick-and-place cycle of one `ct`. Half a cycle swings from the
//   pick station to the place station (dwelling at each end, lifted while
//   travelling), the other half swings back; per-arm phase from the id hash.
// - idle / starved: a slow sway; blocked: holds still; changeover: a slow,
//   wide reposition; down: slumped, no motion.
export function armPose(clock, state, hash, ct = DEFAULT_CT, out = {}) {
  const yaw0 = hash * Math.PI * 2;
  switch (state) {
    case RUNNING: {
      const u = (((clock / ct + hash) % 1) + 1) % 1;
      const half = u * 2;
      const idx = Math.floor(half);
      const w = half - idx;
      // Swing between the two stations, dwelling 20% at each end
      const move = smoothstep((w - 0.2) / 0.6);
      const swing = idx === 0 ? -1 + 2 * move : 1 - 2 * move;
      // 0 at the stations (arm reaches down), 1 mid-travel (arm raised)
      const lift = Math.sin(
        Math.PI * Math.min(1, Math.max(0, (w - 0.08) / 0.84)),
      );
      out.yaw = yaw0 + 0.85 * swing;
      out.tilt = 0.95 - 0.65 * lift;
      out.bend = -0.7 - 0.5 * lift;
      break;
    }
    case DOWN:
      out.yaw = yaw0;
      out.tilt = 1.25;
      out.bend = -0.2;
      break;
    case CHANGEOVER:
      out.yaw = yaw0 + 1.2 * Math.sin(clock * 0.3 + hash * 6.28);
      out.tilt = 0.6;
      out.bend = -0.85;
      break;
    case BLOCKED:
      out.yaw = yaw0;
      out.tilt = REST_TILT + 0.2; // holds a part, lifted a little
      out.bend = REST_BEND;
      break;
    default: // idle, starved
      out.yaw = yaw0 + 0.18 * Math.sin(clock * 0.45 + hash * 6.28);
      out.tilt = REST_TILT + 0.05 * Math.sin(clock * 0.6 + hash * 3);
      out.bend = REST_BEND;
  }
  return out;
}

// Builds the 3D factory floor for one site from its snapshot (layout + the
// live `factory` block). Primitives only. ~18 draw calls (+2 for the focus
// outline): floor, grid, walls, plates, pads, docks, machines, lamps,
// conveyors, conveyor items, 3 arm meshes, worker bodies, worker heads, AGVs,
// down-machine beacons, technician links.
//
// Live data goes through two methods: applyBlock(block) (a snapshot `factory`
// block: cell states + the initial people) and applyState(frame, now) (a
// stream `fac[siteId]` part: { c: [[cellId, state]], v: [[workerId, x, z,
// heading]] }). Colours are rewritten only for cells whose state changed;
// everything that moves (people, AGVs, arms, conveyor items, lamp blink,
// beacons, technician links) is advanced in update(now), called every render
// frame, with instanced matrix writes only. Everything allocated here is
// released by dispose().
export function createFactoryScene({ site, bridge }) {
  const layout = site?.layout || {};
  const cells = layout.cells || [];
  const lines = layout.lines || [];
  const areas = layout.areas || [];
  const conveyors = layout.conveyors || [];
  const docks = layout.docks || [];
  const berth = layout.berth || null;
  const apron = layout.apron || null;
  const floorW = layout.width || 64;
  const floorD = layout.depth || 44;

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const group = new Group();
  const ambient = new AmbientLight(0xffffff, 1.1);
  const sun = new DirectionalLight(0xffffff, 2.2);
  sun.position.set(18, 40, 14);
  const hemi = new HemisphereLight(0xffffff, 0x8899aa, 0.7);
  group.add(ambient, sun, hemi);

  const m4 = new Matrix4();
  const m5 = new Matrix4();
  const place = (mesh, i, sx, sy, sz, px, py, pz) => {
    m4.makeScale(sx, sy, sz).setPosition(px, py, pz);
    mesh.setMatrixAt(i, m4);
  };

  const disposables = [];
  const track = (...items) => {
    disposables.push(...items);
    return items[0];
  };
  const meshes = []; // everything drawn (for stats and dispose)
  const addMesh = (mesh, { cull = false } = {}) => {
    // Instance bounds are not tracked by three.js: the scene is small, so
    // skip culling instead of getting instances clipped wrongly
    mesh.frustumCulled = cull;
    group.add(mesh);
    meshes.push(mesh);
    return mesh;
  };
  const box = () => track(new BoxGeometry(1, 1, 1));

  // ---- indexes ---------------------------------------------------------------
  const cellIndex = new Map(cells.map((c, i) => [c.id, i]));
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const areaById = new Map(areas.map((a) => [a.id, a]));
  // Lamps: one per non-static cell; lampOf[cellIndex] -> lamp instance or -1
  const lampCells = cells.filter((c) => !c.static);
  const lampOf = cells.map((c) => (c.static ? -1 : lampCells.indexOf(c)));
  const states = cells.map(() => 1); // idle until the first block says otherwise
  const shapes = cells.map((c) => shapeOf(c.cls));
  const topOf = (i) => shapes[i][0];

  // ---- floor, yard, grid, walls -----------------------------------------------
  const floorGeo = track(new PlaneGeometry(floorW, floorD));
  floorGeo.rotateX(-Math.PI / 2);
  const floorMat = track(new MeshBasicMaterial());
  addMesh(new Mesh(floorGeo, floorMat));

  // 4 m grid lines drawn exactly over the floor (GridHelper would be square)
  const gridPos = [];
  for (let x = -floorW / 2; x <= floorW / 2 + 1e-6; x += GRID_STEP) {
    gridPos.push(x, 0.09, -floorD / 2, x, 0.09, floorD / 2);
  }
  for (let z = -floorD / 2; z <= floorD / 2 + 1e-6; z += GRID_STEP) {
    gridPos.push(-floorW / 2, 0.09, z, floorW / 2, 0.09, z);
  }
  const gridGeo = track(new BufferGeometry());
  gridGeo.setAttribute("position", new Float32BufferAttribute(gridPos, 3));
  const gridMat = track(
    new LineBasicMaterial({ transparent: true, opacity: 0.35 }),
  );
  addMesh(new LineSegments(gridGeo, gridMat));

  const wallMat = track(new MeshStandardMaterial({ roughness: 0.9 }));
  const walls = addMesh(new InstancedMesh(box(), wallMat, 4));
  place(walls, 0, floorW + WALL_T, WALL_H, WALL_T, 0, WALL_H / 2, -floorD / 2);
  place(walls, 1, floorW + WALL_T, WALL_H, WALL_T, 0, WALL_H / 2, floorD / 2);
  place(walls, 2, WALL_T, WALL_H, floorD, -floorW / 2, WALL_H / 2, 0);
  place(walls, 3, WALL_T, WALL_H, floorD, floorW / 2, WALL_H / 2, 0);

  // ---- plates: yard, area tints, line strips (one instanced mesh) ------------
  // The yard is the ground the building, docks, quay and apron stand on.
  let minX = -floorW / 2;
  let maxX = floorW / 2;
  let minZ = -floorD / 2;
  let maxZ = floorD / 2;
  const grow = (x, z, hx, hz) => {
    minX = Math.min(minX, x - hx);
    maxX = Math.max(maxX, x + hx);
    minZ = Math.min(minZ, z - hz);
    maxZ = Math.max(maxZ, z + hz);
  };
  for (const d of docks) grow(d.x, d.z, DOCK.x / 2, DOCK.z / 2);
  if (berth) grow(berth.x, berth.z, berth.w / 2, berth.d / 2);
  if (apron) grow(apron.x, apron.z, apron.w / 2, apron.d / 2);
  const yard = {
    x: (minX + maxX) / 2,
    z: (minZ + maxZ) / 2,
    w: maxX - minX + YARD_MARGIN * 2,
    d: maxZ - minZ + YARD_MARGIN * 2,
  };
  const plateMat = track(new MeshBasicMaterial());
  const plates = addMesh(
    new InstancedMesh(box(), plateMat, 1 + areas.length + lines.length),
  );
  // Heights of the thin boxes: yard below the floor, areas, then line strips
  place(plates, 0, yard.w, 0.02, yard.d, yard.x, -0.03, yard.z);
  areas.forEach((a, i) =>
    place(plates, 1 + i, a.rect.w, 0.04, a.rect.d, a.rect.x, 0.02, a.rect.z),
  );
  lines.forEach((l, i) =>
    place(
      plates,
      1 + areas.length + i,
      l.rect.w,
      0.07,
      l.rect.d,
      l.rect.x,
      0.035,
      l.rect.z,
    ),
  );

  // ---- quay + apron pads -----------------------------------------------------
  // The ship (at the berth) and the plane (at the apron) are drawn as props on
  // these pads while a shipment of this factory is loading (padProps.js: 2 more
  // draw calls). `heading` is the prop yaw; the pad rect is centre-based in the
  // same metres as the floor.
  const pads = [
    berth && { id: "pad:berth", kind: "berth", rect: berth },
    apron && { id: "pad:apron", kind: "apron", rect: apron },
  ].filter(Boolean);
  const padMat = track(new MeshBasicMaterial());
  let padMesh = null;
  if (pads.length) {
    padMesh = addMesh(new InstancedMesh(box(), padMat, pads.length));
    pads.forEach((p, i) =>
      place(padMesh, i, p.rect.w, 0.06, p.rect.d, p.rect.x, 0.0, p.rect.z),
    );
  }

  const padProps = pads.length
    ? createPadProps({ berth, apron, bridge, reduced })
    : null;
  if (padProps) for (const m of padProps.meshes) addMesh(m);

  // ---- docks -----------------------------------------------------------------
  const dockMat = track(new MeshStandardMaterial({ roughness: 0.7 }));
  let dockMesh = null;
  if (docks.length) {
    dockMesh = addMesh(new InstancedMesh(box(), dockMat, docks.length));
    docks.forEach((d, i) =>
      place(dockMesh, i, DOCK.x, DOCK.y, DOCK.z, d.x, DOCK.y / 2, d.z),
    );
  }

  // ---- conveyors ---------------------------------------------------------------
  const convMat = track(new MeshStandardMaterial({ roughness: 0.8 }));
  let convMesh = null;
  if (conveyors.length) {
    convMesh = addMesh(new InstancedMesh(box(), convMat, conveyors.length));
    conveyors.forEach((c, i) =>
      place(
        convMesh,
        i,
        Math.abs(c.x1 - c.x0),
        0.25,
        1.0,
        (c.x0 + c.x1) / 2,
        0.3,
        c.z,
      ),
    );
  }

  // ---- machines (ONE instanced mesh, one instance per cell) ---------------------
  const machineMat = track(new MeshStandardMaterial({ roughness: 0.6 }));
  const machines = addMesh(
    new InstancedMesh(box(), machineMat, Math.max(1, cells.length)),
  );
  machines.count = cells.length;
  cells.forEach((c, i) => {
    const [h, fx, fz] = shapes[i];
    place(
      machines,
      i,
      c.rect.w * fx,
      h,
      c.rect.d * fz,
      c.rect.x,
      h / 2,
      c.rect.z,
    );
  });

  // ---- andon tower lamps (one per non-static cell) --------------------------------
  const lampMat = track(new MeshBasicMaterial());
  const lamps = addMesh(
    new InstancedMesh(box(), lampMat, Math.max(1, lampCells.length)),
  );
  lamps.count = lampCells.length;
  lamps.instanceMatrix.setUsage(DynamicDrawUsage); // flashes re-place lamps
  // Lamp positions (x, y, z): kept so a flash can re-place a lamp bigger
  const lampPos = lampCells.map((c) => {
    const i = cellIndex.get(c.id);
    const [h, fx, fz] = shapes[i];
    // Front-left top corner: nearest to the home camera, never hidden by the
    // robot arm that sits in the middle
    return [
      c.rect.x - (c.rect.w * fx) / 2 + 0.55,
      h + 0.45,
      c.rect.z + (c.rect.d * fz) / 2 - 0.55,
    ];
  });
  const placeLamp = (li, k = 1) => {
    const [x, y, z] = lampPos[li];
    place(lamps, li, 0.7 * k, 0.9 * k, 0.7 * k, x, y, z);
  };
  lampCells.forEach((c, li) => placeLamp(li));

  // ---- robot arms (base + upper arm + forearm), cells with robot:true -------------
  const armCells = cells.filter((c) => c.robot).slice(0, MAX_ARMS);
  const armBaseGeo = track(new CylinderGeometry(0.45, 0.55, ARM.base, 12));
  const armUpGeo = track(new BoxGeometry(ARM.w1, ARM.l1, ARM.w1));
  armUpGeo.translate(0, ARM.l1 / 2, 0);
  const armForeGeo = track(new BoxGeometry(ARM.w2, ARM.l2, ARM.w2));
  armForeGeo.translate(0, ARM.l2 / 2, 0);
  const armMat = track(new MeshStandardMaterial({ roughness: 0.5 }));
  const armN = Math.max(1, armCells.length);
  const armBase = addMesh(new InstancedMesh(armBaseGeo, armMat, armN));
  const armUp = addMesh(new InstancedMesh(armUpGeo, armMat, armN));
  const armFore = addMesh(new InstancedMesh(armForeGeo, armMat, armN));
  for (const m of [armBase, armUp, armFore]) m.count = armCells.length;
  const armHash = armCells.map((c) => hash01(c.id));
  const armCt = armCells.map((c) => cycleOf(c.cls));
  // Current (eased) pose per arm: the target changes abruptly with the cell
  // state, the arm follows it smoothly
  const armCur = armCells.map(() => ({ yaw: 0, tilt: 0, bend: 0 }));
  const armGoal = { yaw: 0, tilt: 0, bend: 0 };
  const ARM_EASE = 4; // 1/s: how quickly an arm follows its target pose
  let armsSeeded = false;
  const yawM = new Matrix4();

  // Pose every arm for `clock` (seconds); `dt` is the time since the last
  // call. The first call snaps to the target, later ones ease toward it.
  function setArmPhase(clock = 0, dt = 0) {
    const k = armsSeeded ? 1 - Math.exp(-ARM_EASE * dt) : 1;
    armsSeeded = true;
    armCells.forEach((c, n) => {
      const i = cellIndex.get(c.id);
      armPose(clock, states[i], armHash[n], armCt[n], armGoal);
      const cur = armCur[n];
      cur.yaw += (armGoal.yaw - cur.yaw) * k;
      cur.tilt += (armGoal.tilt - cur.tilt) * k;
      cur.bend += (armGoal.bend - cur.bend) * k;
      const top = topOf(i);
      // Pedestal disc on the machine roof, then the two links chained from it
      m4.makeTranslation(c.rect.x, top + ARM.base / 2, c.rect.z);
      armBase.setMatrixAt(n, m4);
      yawM
        .makeRotationY(cur.yaw)
        .setPosition(c.rect.x, top + ARM.base, c.rect.z);
      m4.copy(yawM).multiply(m5.makeRotationX(cur.tilt));
      armUp.setMatrixAt(n, m4);
      m4.multiply(m5.makeTranslation(0, ARM.l1, 0)).multiply(
        m5.makeRotationX(cur.bend),
      );
      armFore.setMatrixAt(n, m4);
    });
    for (const m of [armBase, armUp, armFore])
      m.instanceMatrix.needsUpdate = true;
  }
  setArmPhase(0);

  // ---- workers (capsule + head) and AGVs (flat box) --------------------------------
  const bodyGeo = track(new CapsuleGeometry(0.22, 0.7, 3, 8));
  const headGeo = track(new SphereGeometry(0.2, 10, 8));
  const agvGeo = track(new BoxGeometry(0.9, 0.35, 1.3));
  const bodyMat = track(new MeshStandardMaterial({ roughness: 0.7 }));
  const headMat = track(new MeshStandardMaterial({ roughness: 0.7 }));
  const agvMat = track(new MeshStandardMaterial({ roughness: 0.6 }));
  const personBody = addMesh(new InstancedMesh(bodyGeo, bodyMat, MAX_WORKERS));
  const personHead = addMesh(new InstancedMesh(headGeo, headMat, MAX_WORKERS));
  const agvMesh = addMesh(new InstancedMesh(agvGeo, agvMat, MAX_WORKERS));
  for (const m of [personBody, personHead, agvMesh]) {
    m.instanceMatrix.setUsage(DynamicDrawUsage);
    m.count = 0; // grows with the highest slot in use
  }
  // Interpolated people and AGVs (poses at ~250 ms behind the stream)
  const tracks = createActorTracks();
  // actor id -> { agv, slot, kind, phase } (instance slot in its mesh)
  const meta = new Map();
  const personFree = new Array(MAX_WORKERS).fill(null);
  const agvFree = new Array(MAX_WORKERS).fill(null);
  const qUp = new Quaternion();
  const vPos = new Vector3();
  const vScl = new Vector3();
  const Y_AXIS = new Vector3(0, 1, 0);
  const hideAt = (mesh, slot) => mesh.setMatrixAt(slot, m4.makeScale(0, 0, 0));

  // Claim an instance slot for an actor the first time it is seen
  function claim(a) {
    const agv = a.kind === "agv";
    const slots = agv ? agvFree : personFree;
    const slot = slots.indexOf(null);
    if (slot < 0) return null; // more actors than slots: extras are not drawn
    slots[slot] = a.id;
    const m = { agv, slot, kind: a.kind, phase: hash01(a.id) * Math.PI * 2 };
    meta.set(a.id, m);
    if (agv) agvMesh.count = Math.max(agvMesh.count, slot + 1);
    else
      personBody.count = personHead.count = Math.max(
        personBody.count,
        slot + 1,
      );
    colourWorker(m);
    return m;
  }

  function release(a) {
    const m = meta.get(a.id);
    if (!m) return;
    meta.delete(a.id);
    (m.agv ? agvFree : personFree)[m.slot] = null;
    if (m.agv) hideAt(agvMesh, m.slot);
    else {
      hideAt(personBody, m.slot);
      hideAt(personHead, m.slot);
    }
  }

  // A person: a shoulders-wide capsule turned by the heading (so the walking
  // direction reads), bobbing while it moves; technicians are a little taller.
  // heading h faces (sin h, cos h), the same convention as the warehouse.
  function writePerson(m, pose, now) {
    const tall = m.kind === "technician" ? 1.12 : 1;
    const bob = pose.moving
      ? BOB_H * Math.abs(Math.sin((now / 1000) * Math.PI * BOB_HZ + m.phase))
      : 0;
    qUp.setFromAxisAngle(Y_AXIS, pose.h);
    vPos.set(pose.x, 0.57 * tall + bob, pose.z);
    vScl.set(1.3 * tall, tall, 0.8 * tall);
    personBody.setMatrixAt(m.slot, m4.compose(vPos, qUp, vScl));
    // The head sits a touch toward the front
    vPos.set(
      pose.x + Math.sin(pose.h) * 0.05,
      1.4 * tall + bob,
      pose.z + Math.cos(pose.h) * 0.05,
    );
    vScl.setScalar(tall);
    personHead.setMatrixAt(m.slot, m4.compose(vPos, qUp, vScl));
  }
  function writeAgv(m, pose) {
    m4.makeRotationY(pose.h).setPosition(pose.x, 0.28, pose.z);
    agvMesh.setMatrixAt(m.slot, m4);
  }

  // Seed from a snapshot's people (ids may differ from the stream's only in
  // kind, which the snapshot states explicitly). Existing tracks keep their
  // stream history.
  function setWorkers(list) {
    const now = performance.now();
    const fresh = [];
    const kinds = {};
    for (const w of list || []) {
      kinds[w.id] = w.kind;
      if (!tracks.has(w.id)) fresh.push([w.id, w.x, w.z, w.heading || 0]);
    }
    tracks.push(fresh, now, kinds);
  }

  // ---- conveyor items (one instanced mesh, cap MAX_ITEMS) ----------------------------
  // Each strip carries boxes from its upstream cell toward the downstream one.
  // They move only while the upstream cell is RUNNING (frozen when it is
  // blocked, idle, starved, in changeover or down) and are spawned one per
  // upstream cycle time, so a faster machine puts more on the belt.
  const itemGeo = track(new BoxGeometry(ITEM.w, ITEM.h, ITEM.d));
  const itemMat = track(new MeshStandardMaterial({ roughness: 0.6 }));
  const itemMesh = addMesh(new InstancedMesh(itemGeo, itemMat, MAX_ITEMS));
  itemMesh.instanceMatrix.setUsage(DynamicDrawUsage);
  itemMesh.count = 0;
  const belts = conveyors.map((c) => {
    const up = cellIndex.get(c.from_cell);
    const cycle = up === undefined ? DEFAULT_CT : cycleOf(cells[up].cls);
    return {
      x0: c.x0,
      dx: c.x1 - c.x0,
      z: c.z,
      len: Math.max(0.5, Math.abs(c.x1 - c.x0)),
      up: up === undefined ? -1 : up,
      ct: cycle,
      // Position along the strip 0..1 of each item, oldest first
      items: [],
      // Staggered start so the strips do not all spawn in the same instant
      acc: hash01(c.from_cell + c.to_cell) * cycle,
    };
  });
  let itemTotal = 0;
  let itemsSeeded = false;

  // Fill the running strips once so a freshly entered floor is not empty
  function seedItems() {
    itemsSeeded = true;
    for (const b of belts) {
      if (b.up < 0 || states[b.up] !== RUNNING) continue;
      for (const s of [0.18, 0.62]) {
        if (itemTotal >= MAX_ITEMS) break;
        b.items.push(s);
        itemTotal++;
      }
    }
  }

  function updateItems(dt) {
    for (const b of belts) {
      if (b.up < 0 || states[b.up] !== RUNNING) continue;
      b.acc += dt;
      const step = (dt * ITEM_SPEED) / b.len;
      for (let k = 0; k < b.items.length; k++) b.items[k] += step;
      // The oldest item has reached the downstream machine
      while (b.items.length && b.items[0] >= 1) {
        b.items.shift();
        itemTotal--;
      }
      const newest = b.items.length ? b.items[b.items.length - 1] : 1;
      if (b.acc >= b.ct && newest > ITEM_GAP && itemTotal < MAX_ITEMS) {
        b.items.push(0);
        itemTotal++;
        b.acc = 0;
      }
    }
    let n = 0;
    for (const b of belts) {
      for (const s of b.items) {
        m4.makeTranslation(b.x0 + s * b.dx, ITEM_Y, b.z);
        itemMesh.setMatrixAt(n++, m4);
      }
    }
    itemMesh.count = n;
    itemMesh.instanceMatrix.needsUpdate = true;
  }

  // ---- beacons: a pulsing ring on the floor around every DOWN machine ------------------
  const beaconGeo = track(new RingGeometry(0.8, 1, 40));
  beaconGeo.rotateX(-Math.PI / 2);
  const beaconMat = track(
    new MeshBasicMaterial({
      transparent: true,
      depthWrite: false,
      opacity: 0.8,
    }),
  );
  const beaconMesh = addMesh(
    new InstancedMesh(beaconGeo, beaconMat, MAX_BEACONS),
  );
  beaconMesh.instanceMatrix.setUsage(DynamicDrawUsage);
  beaconMesh.count = 0;
  const downCells = new Set(); // cell indexes currently DOWN

  function updateBeacons(now) {
    let n = 0;
    // Reduced motion: a steady ring instead of a pulse
    const p = reduced
      ? 0.5
      : 0.5 + 0.5 * Math.sin((now / BEACON_PULSE_MS) * Math.PI * 2);
    for (const i of downCells) {
      if (n >= MAX_BEACONS) break;
      const r = cells[i].rect;
      const radius = Math.max(r.w, r.d) * 0.72 * (0.94 + 0.12 * p);
      m4.makeScale(radius, 1, radius).setPosition(r.x, BEACON_Y, r.z);
      beaconMesh.setMatrixAt(n++, m4);
    }
    beaconMesh.count = n;
    beaconMesh.instanceMatrix.needsUpdate = true;
    beaconMat.opacity = reduced ? 0.8 : 0.45 + 0.5 * p;
  }

  // ---- technician links: dashed lines from a technician to the machine they serve ----
  const linkPos = new Float32Array(MAX_LINKS * 6);
  const linkGeo = track(new BufferGeometry());
  // BufferAttribute (unlike Float32BufferAttribute) keeps using linkPos itself
  linkGeo.setAttribute(
    "position",
    new BufferAttribute(linkPos, 3).setUsage(DynamicDrawUsage),
  );
  const linkMat = track(
    new LineDashedMaterial({ dashSize: 0.55, gapSize: 0.35 }),
  );
  const links = addMesh(new LineSegments(linkGeo, linkMat));
  linkGeo.setDrawRange(0, 0);
  links.visible = false;
  const techs = []; // technician poses of this frame (reused)
  let linkCount = 0;

  // Pair each down machine with a technician. Candidates are technicians that
  // are walking or already within reach of the machine (so one standing idle
  // after a finished repair is not mistaken for the dispatched one); the
  // nearest free candidate wins, else the nearest technician. The mapping is
  // derived from positions only: the frames carry no dispatch data.
  function updateLinks() {
    let n = 0;
    if (downCells.size && techs.length) {
      const free = techs.slice();
      for (const i of downCells) {
        if (n >= MAX_LINKS || !free.length) break;
        const r = cells[i].rect;
        const dist = (t) => Math.hypot(t.x - r.x, t.z - r.z);
        const active = free.filter((t) => t.moving || dist(t) < LINK_REACH);
        const pool = active.length ? active : free;
        let best = pool[0];
        for (const t of pool) if (dist(t) < dist(best)) best = t;
        free.splice(free.indexOf(best), 1);
        linkPos.set([best.x, 0.2, best.z, r.x, 0.2, r.z], n * 6);
        n++;
      }
    }
    linkCount = n;
    links.visible = n > 0;
    linkGeo.setDrawRange(0, n * 2);
    if (n) {
      linkGeo.attributes.position.needsUpdate = true;
      links.computeLineDistances(); // dashes need cumulative distances
    }
  }

  // ---- node focus outline (floor frame + translucent volume) ------------------------
  const outlineMat = track(
    new MeshBasicMaterial({ transparent: true, depthWrite: false }),
  );
  const outline = new InstancedMesh(box(), outlineMat, 4);
  const fillMat = track(
    new MeshBasicMaterial({ transparent: true, depthWrite: false }),
  );
  const fill = new Mesh(box(), fillMat);
  outline.visible = false;
  fill.visible = false;
  outline.frustumCulled = false;
  fill.frustumCulled = false;
  group.add(outline, fill);
  let outlineOn = false;
  let focusLineId = null; // the line whose cell labels are shown

  // Rect and height of a hierarchy node (area, line or cell), from the layout
  const nodeBox = (id) => {
    const i = cellIndex.get(id);
    if (i !== undefined) return { rect: cells[i].rect, h: topOf(i) + 0.2 };
    const l = lineById.get(id);
    if (l) return { rect: l.rect, h: 0.2 };
    const a = areaById.get(id);
    if (a) return { rect: a.rect, h: 0.1 };
    return null;
  };

  function placeOutline(r, h) {
    const w = r.w + OUTLINE_PAD * 2;
    const d = r.d + OUTLINE_PAD * 2;
    const t = OUTLINE_W;
    place(outline, 0, w, 0.04, t, r.x, OUTLINE_Y, r.z - d / 2);
    place(outline, 1, w, 0.04, t, r.x, OUTLINE_Y, r.z + d / 2);
    place(outline, 2, t, 0.04, d, r.x - w / 2, OUTLINE_Y, r.z);
    place(outline, 3, t, 0.04, d, r.x + w / 2, OUTLINE_Y, r.z);
    outline.instanceMatrix.needsUpdate = true;
    // Height-aware volume: as tall as the machine for a cell
    fill.scale.set(w, h, d);
    fill.position.set(r.x, h / 2, r.z);
  }

  // ---- colours (re-run on theme change) ------------------------------------------------
  const tmp = new Color();
  const floorC = new Color();
  const bodyBase = cells.map(() => new Color());
  let hoverIndex = -1;
  const stateColor = (code) => bridge.colors[STATE_KEYS[code] || "stIdle"];

  function writeBody(i) {
    tmp.copy(bodyBase[i]);
    if (!cells[i].static)
      tmp.lerp(stateColor(states[i]), BODY_TINT[states[i]] ?? 0.2);
    if (i === hoverIndex) tmp.lerp(WHITE, HOVER_LIGHTEN);
    machines.setColorAt(i, tmp);
  }
  function writeLamp(i) {
    const li = lampOf[i];
    if (li >= 0) lamps.setColorAt(li, stateColor(states[i]));
  }

  const workerColor = (kind, c) => {
    // Operators dark/neutral, packers in the accent, technicians in the
    // high-visibility warning tone, AGVs in the link tone
    if (kind === "technician") return c.warning;
    if (kind === "packer") return c.primary;
    if (kind === "agv") return c.link;
    return tmp.copy(c.text).lerp(c.surface, 0.3);
  };
  function colourWorker(m) {
    const c = bridge.colors;
    (m.agv ? agvMesh : personBody).setColorAt(m.slot, workerColor(m.kind, c));
    if (!m.agv)
      personHead.setColorAt(m.slot, tmp.copy(c.muted).lerp(c.surface, 0.5));
    for (const mesh of [personBody, personHead, agvMesh]) {
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }
  function colourWorkers() {
    for (const m of meta.values()) colourWorker(m);
  }

  function applyTheme() {
    const c = bridge.colors;
    blinkOff.clear(); // lamps are repainted lit below
    floorC.copy(c.surface).lerp(c.bg, 0.4);
    floorMat.color.copy(floorC);
    gridMat.color.copy(c.border);
    wallMat.color.copy(c.muted).lerp(c.surface, 0.45);
    outlineMat.color.copy(c.link);
    fillMat.color.copy(c.link);
    convMat.color.copy(c.muted).lerp(c.surface, 0.3);
    armMat.color.copy(c.text).lerp(c.surface, 0.45);
    machineMat.color.set(0xffffff);
    lampMat.color.set(0xffffff);
    bodyMat.color.set(0xffffff);
    headMat.color.set(0xffffff);
    agvMat.color.set(0xffffff);
    itemMat.color.copy(c.primary).lerp(c.text, 0.15);
    beaconMat.color.copy(c.stDown);
    linkMat.color.copy(c.warning);
    plateMat.color.set(0xffffff);
    padMat.color.set(0xffffff);
    padProps?.applyTheme();
    dockMat.color.set(0xffffff);

    // Plates: yard, then one tint per area kind, then line strips
    plates.setColorAt(0, tmp.copy(c.bg).lerp(c.border, 0.3));
    areas.forEach((a, i) => {
      // Production areas carry a category; packing and materials do not
      // (subtle tints; the alarm colours stay reserved for cell states)
      const tint = a.category
        ? [c.link, 0.12]
        : a.id.endsWith("/pack")
          ? [c.success, 0.08]
          : [c.muted, 0.16];
      plates.setColorAt(1 + i, tmp.copy(floorC).lerp(tint[0], tint[1]));
    });
    lines.forEach((l, i) =>
      plates.setColorAt(
        1 + areas.length + i,
        tmp.copy(floorC).lerp(c.border, 0.55),
      ),
    );
    plates.instanceColor.needsUpdate = true;

    pads.forEach((p, i) =>
      padMesh.setColorAt(
        i,
        p.kind === "berth"
          ? tmp.copy(c.bg).lerp(c.link, 0.28)
          : tmp.copy(c.bg).lerp(c.muted, 0.35),
      ),
    );
    if (padMesh) padMesh.instanceColor.needsUpdate = true;

    // Inbound = link tint, outbound = muted tint (as in the warehouse)
    docks.forEach((d, i) =>
      dockMesh.setColorAt(i, d.kind === "inbound" ? c.link : c.muted),
    );
    if (dockMesh) dockMesh.instanceColor.needsUpdate = true;

    cells.forEach((cell, i) => {
      // Class shading: a small stable lightness shift per class
      const shift = (hash01(cell.cls) - 0.5) * 0.18;
      bodyBase[i].copy(c.muted).lerp(c.surface, cell.static ? 0.55 : 0.3);
      bodyBase[i].lerp(shift > 0 ? WHITE : c.text, Math.abs(shift));
      writeBody(i);
      writeLamp(i);
    });
    machines.instanceColor.needsUpdate = true;
    lamps.instanceColor.needsUpdate = true;
    colourWorkers();
  }

  // ---- live state ------------------------------------------------------------------------
  const lampCellIndex = lampCells.map((c) => cellIndex.get(c.id));
  const flashAt = new Map(); // lamp index -> start time (ms) of its state-change flash
  const blinkOff = new Set(); // down lamps currently in the dark half of the blink
  let framesApplied = 0;
  let lastUpdate = 0;

  // Returns true when the state changed. `animate` is false for a snapshot
  // (nothing "just happened"), so a resync does not flash every lamp.
  function setCellState(id, code, now, animate) {
    const i = cellIndex.get(id);
    if (i === undefined || states[i] === code) return false;
    states[i] = code;
    writeBody(i);
    writeLamp(i);
    if (code === DOWN) downCells.add(i);
    else downCells.delete(i);
    const li = lampOf[i];
    if (li >= 0) {
      blinkOff.delete(li); // writeLamp just drew the lit colour
      if (animate && !reduced) flashAt.set(li, now);
    }
    return true;
  }

  function commitColors() {
    machines.instanceColor.needsUpdate = true;
    lamps.instanceColor.needsUpdate = true;
  }

  // A snapshot `factory` block: { cells: {id: {state}}, workers: [...] }.
  // Only cells whose state changed are rewritten.
  function applyBlock(block) {
    if (!block) return;
    const now = performance.now();
    let changed = false;
    for (const [id, st] of Object.entries(block.cells || {})) {
      if (setCellState(id, st.state, now, false)) changed = true;
    }
    if (changed) commitColors();
    if (!itemsSeeded) seedItems();
    if (block.workers) setWorkers(block.workers);
  }

  // A stream part: { c: [[cellId, state]], v: [[workerId, x, z, heading]] }.
  // `c` holds only the cells that changed since the previous frame; `v` all
  // the people. `now` is the receive time (the clock the actors interpolate on).
  function applyState(frame, now = performance.now()) {
    if (!frame) return;
    framesApplied++;
    let changed = false;
    for (const [id, state] of frame.c || []) {
      if (setCellState(id, state, now, true)) changed = true;
    }
    if (changed) commitColors();
    if (frame.v?.length) {
      tracks.push(
        frame.v.map(([id, x, z, h]) => [id, x, z, h || 0]),
        now,
      );
    }
  }

  // Lamp effects: a changed lamp flashes (colour toward white + a size pop)
  // for FLASH_MS; a down lamp blinks slowly (steady when reduced motion is on)
  function updateLamps(now) {
    let dirty = false;
    for (const [li, t0] of flashAt) {
      const p = (now - t0) / FLASH_MS;
      const i = lampCellIndex[li];
      if (p >= 1) {
        flashAt.delete(li);
        placeLamp(li);
        writeLamp(i);
      } else {
        lamps.setColorAt(
          li,
          tmp.copy(stateColor(states[i])).lerp(WHITE, 1 - p),
        );
        placeLamp(li, 1 + 0.6 * (1 - p));
      }
      dirty = true;
    }
    if (!reduced) {
      const off = now % BLINK_MS > BLINK_MS * 0.6;
      for (const i of downCells) {
        const li = lampOf[i];
        if (li < 0 || flashAt.has(li) || off === blinkOff.has(li)) continue;
        if (off) blinkOff.add(li);
        else blinkOff.delete(li);
        lamps.setColorAt(
          li,
          off
            ? tmp.copy(stateColor(DOWN)).lerp(bridge.colors.surface, 0.8)
            : stateColor(DOWN),
        );
        dirty = true;
      }
    }
    if (dirty) {
      lamps.instanceColor.needsUpdate = true;
      lamps.instanceMatrix.needsUpdate = true;
    }
  }

  // Seed from the snapshot, then colour everything
  setWorkers(site?.factory?.workers || []);
  applyTheme();
  applyBlock(site?.factory);

  // ---- labels ----------------------------------------------------------------------------
  // Anchors for the HTML labels (texts and elements belong to the Vue view).
  // LOD: area names far away, line names mid-range, cell names for the
  // focused line only (`enabled` is read every frame).
  function labelNodes() {
    const out = [];
    for (const a of areas) {
      const r = a.rect;
      // Centre of the area's north edge: clear of the walls and of the line
      // labels (those sit on the lines' north edges, further left)
      const x = r.x;
      out.push({
        id: a.id,
        kind: "area",
        anchor: new Vector3(x, 0.3, r.z - r.d / 2 + 1.2),
        prio: 1,
        ...LOD.area,
      });
    }
    for (const l of lines) {
      const r = l.rect;
      out.push({
        id: l.id,
        kind: "line",
        anchor: new Vector3(r.x - r.w / 2 + 2, 0.3, r.z - r.d / 2 - 0.4),
        prio: 2,
        ...LOD.line,
      });
    }
    cells.forEach((c, i) => {
      out.push({
        id: c.id,
        kind: "cell",
        anchor: new Vector3(c.rect.x, topOf(i) + 1.6, c.rect.z),
        prio: 2,
        enabled: () => focusLineId !== null && c.line_id === focusLineId,
        ...LOD.cell,
      });
    });
    for (const p of pads) {
      out.push({
        id: p.id,
        kind: "pad",
        anchor: new Vector3(p.rect.x, 0.3, p.rect.z),
        prio: 1,
        // The prop's own label replaces the pad name while a vehicle is there
        enabled: () => !padProps.hasProp(p.kind),
        ...LOD.pad,
      });
      // "Loading: cargo to site" above the vehicle (text owned by the view)
      out.push({
        id: `prop:${p.kind}`,
        kind: "prop",
        anchor: new Vector3(p.rect.x, p.kind === "berth" ? 6 : 5, p.rect.z),
        prio: 3,
        enabled: () => padProps.labelVisible(p.kind),
        ...LOD.pad,
      });
    }
    return out;
  }

  const find = (id) =>
    cells[cellIndex.get(id)] || lineById.get(id) || areaById.get(id) || null;

  return {
    group,
    kind: "factory",
    cells,
    applyBlock,
    applyState,
    applyTheme,
    setArmPhase,
    setWorkers,
    // Shipments loading at this factory's pads (see padProps.setLoading)
    setPadLoading: (list, animate) =>
      padProps?.setLoading(list, performance.now(), animate),
    labelNodes,
    find,
    // Nearest cell under the ray (machine body or its lamp) -> cell id
    pick(raycaster) {
      const hit = raycaster.intersectObjects([machines, lamps], false)[0];
      if (!hit) return null;
      if (hit.object === machines) return cells[hit.instanceId]?.id || null;
      return lampCells[hit.instanceId]?.id || null;
    },
    // Lighten one machine (hover / keyboard focus); null clears
    hoverNode(id) {
      const next = id ? (cellIndex.get(id) ?? -1) : -1;
      if (next === hoverIndex) return;
      const prev = hoverIndex;
      hoverIndex = next;
      if (prev >= 0) writeBody(prev);
      if (next >= 0) writeBody(next);
      machines.instanceColor.needsUpdate = true;
    },
    // Camera framing: the rig multiplies `size` by 1.6 (min 14 m), so wide
    // strips (lines, areas) are scaled down to fill the viewport instead of
    // leaving a huge margin. null for the site node (the rig uses its home).
    getFocus(id) {
      // A pad (quay / apron) can be framed too, to look at the vehicle on it
      const pad = pads.find((p) => p.id === id);
      if (pad) {
        const r = pad.rect;
        return { center: { x: r.x, z: r.z }, size: Math.max(r.w, r.d) * 1.1 };
      }
      const b = nodeBox(id);
      if (!b) return null;
      const r = b.rect;
      const size = cellIndex.has(id) ? CELL_FOCUS_SIZE : r.w * 0.8;
      return { center: { x: r.x, z: r.z }, size };
    },
    // Outline a node on the floor (null clears it); also picks the line whose
    // cell labels are shown
    highlight(id) {
      const b = id ? nodeBox(id) : null;
      outlineOn = !!b;
      outline.visible = outlineOn;
      fill.visible = outlineOn;
      const i = id ? cellIndex.get(id) : undefined;
      focusLineId =
        i !== undefined ? cells[i].line_id : lineById.has(id) ? id : null;
      if (b) {
        placeOutline(b.rect, b.h);
        this.update(performance.now());
      }
    },
    // World-space point on a machine (for tooltips and the debug hook)
    nodePosition(id, target) {
      const i = cellIndex.get(id);
      if (i === undefined) return null;
      const r = cells[i].rect;
      return target.set(r.x, topOf(i) * 0.6, r.z + r.d * 0.3);
    },
    // Called every render frame (and by highlight()): advances everything
    // that moves. Only instanced matrix / colour writes, no allocations.
    update(now = performance.now()) {
      const dt = lastUpdate
        ? Math.min(0.1, Math.max(0, (now - lastUpdate) / 1000))
        : 0;
      lastUpdate = now;
      // People and AGVs, interpolated ~250 ms behind the stream
      techs.length = 0;
      const gone = tracks.update(now, (a, pose) => {
        const m = meta.get(a.id) || claim(a);
        if (!m) return;
        if (m.agv) writeAgv(m, pose);
        else {
          writePerson(m, pose, now);
          if (m.kind === "technician") techs.push(pose);
        }
      });
      for (const a of gone) release(a);
      personBody.instanceMatrix.needsUpdate = true;
      personHead.instanceMatrix.needsUpdate = true;
      agvMesh.instanceMatrix.needsUpdate = true;
      setArmPhase(now / 1000, dt);
      updateItems(dt);
      updateLamps(now);
      updateBeacons(now);
      updateLinks();
      padProps?.update(now);
      if (!outlineOn) return;
      // Reduced motion: constant opacity instead of a pulse
      const k = reduced
        ? 0.75
        : 0.6 + 0.4 * Math.sin((now / OUTLINE_PULSE_MS) * Math.PI * 2);
      outlineMat.opacity = k;
      fillMat.opacity = 0.1 + 0.1 * k;
    },
    stats() {
      const byState = Object.fromEntries(STATE_NAMES.map((n) => [n, 0]));
      for (const c of lampCells) {
        byState[STATE_NAMES[states[cellIndex.get(c.id)]] || "idle"]++;
      }
      let workers = 0;
      let agvs = 0;
      for (const m of meta.values()) {
        if (m.agv) agvs++;
        else workers++;
      }
      return {
        cells: cells.length,
        machines: machines.count,
        lamps: lamps.count,
        arms: armCells.length,
        workers,
        agvs,
        conveyors: conveyors.length,
        docks: docks.length,
        pads: pads.length,
        lampsByState: byState,
        // The focus outline adds 2 draw calls while a node is focused
        drawCalls: meshes.filter((m) => m.visible).length + (outlineOn ? 2 : 0),
      };
    },
    // DEV: the live layer (cell state counts by wire code, down cells,
    // rendered poses of people and arms, conveyor items, beacons)
    liveStats() {
      const cellStates = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      for (const i of lampCellIndex) cellStates[states[i]]++;
      return {
        cellStates,
        down: [...downCells].map((i) => cells[i].id),
        people: tracks.debug(),
        arms: armCells.map((c, n) => ({
          id: c.id,
          state: states[cellIndex.get(c.id)],
          pose: {
            yaw: +armCur[n].yaw.toFixed(3),
            tilt: +armCur[n].tilt.toFixed(3),
            bend: +armCur[n].bend.toFixed(3),
          },
        })),
        conveyorItems: itemMesh.count,
        beacons: beaconMesh.count,
        links: linkCount,
        padProps: padProps?.debug() ?? [],
        framesApplied,
      };
    },
    // DEV: lamp colour (hex) and state per cell, to compare with the snapshot
    debugLamps() {
      return lampCells.map((c) => {
        const col = new Color();
        lamps.getColorAt(lampOf[cellIndex.get(c.id)], col);
        return {
          id: c.id,
          state: states[cellIndex.get(c.id)],
          hex: col.getHexString(),
          expected: stateColor(states[cellIndex.get(c.id)]).getHexString(),
        };
      });
    },
    dispose() {
      padProps?.dispose();
      tracks.clear();
      outline.dispose();
      for (const m of meshes) {
        if (m.isInstancedMesh) m.dispose();
      }
      for (const d of disposables) d.dispose();
      group.removeFromParent();
      group.clear();
    },
  };
}
