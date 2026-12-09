import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DynamicDrawUsage,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  LineBasicMaterial,
  LineDashedMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Quaternion,
  RingGeometry,
  Vector3,
} from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { createActorTracks } from "./actorTracks.js";
import { createDockFleet } from "./dockFleet.js";
import {
  ARM,
  TOWER,
  TOWER_LENS_HEX,
  buildArmParts,
  buildCarton,
  buildConveyor,
  buildMachine,
  placed,
  towerLensPos,
} from "./factoryModels.js";
import { createPadProps } from "./padProps.js";
import {
  buildPrototypes,
  createFootprintDecals,
  createStudioMaterials,
  createTextureSet,
} from "./protoKit.js";
import { BEACON_GAIN, LAMP_GAIN, STUDIO } from "./studioPalette.js";
import { buildAgv, buildDock } from "./warehouseModels.js";
import {
  MODE,
  buildWorkerGeometry,
  createWorkerRig,
  idleMode,
} from "./workerModel.js";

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
const DOCK = { x: 3.2, y: 3.4, z: 1.6 };
const TRUCK_GAP = 0.9; // trailer rear to dock centre (as the warehouse)
const LANE_OFFSET = 17; // yard lane centre beyond the docked trailer's rear
const LANE_GAP = 4.5; // eastbound lane beyond the westbound one
const LANE_MARGIN = 14; // the lanes run this far past the side walls
const DOCK_OPENING = 3; // gap cut into the south wall at each dock (m)
const INBOUND_PERIOD = 110; // s between inbound trucks (a regular delivery)
const INBOUND_PALLETS = 3;
const GRID_STEP = 4; // m
const YARD_MARGIN = 3;
const UNLIT_LENS = 0.22; // brightness of a lens that is not lit (x its own hue)
// States that raise a coloured base plate around the machine (the body itself
// is never tinted): blocked, starved, down, changeover. Running and idle are
// shown by the lamp alone.
const PLATE_STATES = new Set([2, 3, 4, 5]);
const PLATE_MARGIN = 0.7; // m the plate extends beyond the machine on each axis
const BLOB_HZ = 10; // blob shadows follow the actors at this rate (Low tier)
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
// Walk cycle: one full cycle (two steps) covers this many metres, so the legs
// keep pace with the interpolated ground speed
const STRIDE_M = 1.4;
const shadeHex = (hex, k) => new Color(hex).multiplyScalar(k).getHex();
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

// Machine footprint is 4 x 3 m (the layout rect); each class scales it.
// [body height m, x fraction, z fraction]. The height is where the body's top
// is at the front-left corner (the andon tower stands there; labels, arms and
// the focus outline use it): chimneys, gantries and magazines may stand taller,
// the models in factoryModels.js are built to exactly these numbers.
const CLASS_SHAPE = {
  board_loader: [0.87, 0.8, 0.8],
  stencil_printer: [1.7, 0.85, 0.85],
  spi: [0.92, 0.8, 0.8],
  pick_and_place: [0.93, 0.95, 0.9],
  reflow_oven: [1.3, 1.0, 0.85],
  aoi: [0.93, 0.8, 0.8],
  dispenser: [1.45, 0.75, 0.75],
  die_attach_robot: [1.0, 0.9, 0.9],
  calibration_station: [1.55, 0.8, 0.8],
  functional_test: [2.0, 0.8, 0.8],
  laser_marker: [1.8, 0.75, 0.75],
  firmware_flash: [0.82, 0.7, 0.8],
  conformal_coating: [1.7, 0.95, 0.85],
  assembly_robot: [1.0, 0.9, 0.9],
  final_labeler: [0.92, 0.7, 0.7],
  coil_winder: [0.87, 0.8, 0.8],
  component_insertion: [1.02, 0.9, 0.85],
  wave_solder: [1.3, 1.0, 0.8],
  burn_in_chamber: [2.6, 0.9, 0.9],
  hipot_test: [1.55, 0.7, 0.7],
  bar_feeder: [1.0, 1.0, 0.5],
  cnc_lathe: [2.0, 0.9, 0.85],
  cnc_mill: [1.9, 0.85, 0.9],
  deburr_station: [0.87, 0.7, 0.7],
  cmm_inspection: [0.94, 0.8, 0.85],
  magnet_insertion_robot: [1.0, 0.9, 0.9],
  eol_test: [2.1, 0.8, 0.8],
  case_packer: [2.0, 0.9, 0.85],
  palletizer: [1.2, 0.9, 0.9],
  dock_staging: [0.9, 1.0, 1.0],
  reel_rack: [1.6, 0.8, 0.5],
  agv_charger: [1.1, 0.35, 0.35],
  maintenance_bench: [2.0, 0.8, 0.5],
};
const DEFAULT_SHAPE = [1.6, 0.8, 0.8];
const shapeOf = (cls) => CLASS_SHAPE[cls] || DEFAULT_SHAPE;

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
  // Only the hovered / selected cell is labelled, so it can show from far away
  cell: { dmin: 0, dmax: 140 },
  pad: { dmin: 0, dmax: 140 },
};

const WHITE = new Color(1, 1, 1);
const DARK = new Color(0x20242b);
const C_STEEL = new Color(STUDIO.steel);
const C_FLOOR = new Color(STUDIO.floor);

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
// live `factory` block). Detailed procedural models (factoryModels.js and the
// warehouse set), ~35 scene meshes: floor, grid, walls, plates, pads and pad
// props, ONE merged static mesh (machines, conveyors, dock houses, parked
// trailers), state plates, andon lenses, 6 robot-arm joints, conveyor items,
// 3 worker roles, AGVs, down-machine beacons, technician links (+ the focus
// outline and hover volume while shown). Cells are picked through an invisible
// proxy box per cell.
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
  // Docks on the south wall (the floor is cut open there, trucks reverse in)
  const southDocks = docks.filter((d) => d.z > floorD / 2);

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const group = new Group();
  // Lights, background and the shadow map belong to the render pipeline; this
  // scene flags its casters / receivers and owns its materials and textures
  const mats = createStudioMaterials();
  const textures = createTextureSet();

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
  // Matte concrete: one tile of the texture covers 6 m
  const concrete = textures.concrete();
  concrete.repeat.set(floorW / 6, floorD / 6);
  const floorMat = mats.concrete({ color: STUDIO.floor, map: concrete });
  const floorMesh = addMesh(new Mesh(floorGeo, floorMat));
  floorMesh.receiveShadow = true;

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
    new LineBasicMaterial({
      color: STUDIO.steel,
      transparent: true,
      opacity: 0.22,
    }),
  );
  addMesh(new LineSegments(gridGeo, gridMat));

  const wallMat = mats.plastic({ color: STUDIO.wall, roughness: 0.85 });
  // The south wall is cut open (DOCK_OPENING m wide) where a dock stands, so the
  // dock shuttle can drive pallets through; the other three walls are whole.
  const southSegs = [];
  {
    let x0 = -floorW / 2 - WALL_T / 2;
    const x1 = floorW / 2 + WALL_T / 2;
    for (const d of [...southDocks].sort((a, b) => a.x - b.x)) {
      southSegs.push([x0, d.x - DOCK_OPENING / 2]);
      x0 = d.x + DOCK_OPENING / 2;
    }
    southSegs.push([x0, x1]);
  }
  const walls = addMesh(
    new InstancedMesh(box(), wallMat, 3 + southSegs.length),
  );
  walls.castShadow = true;
  place(walls, 0, floorW + WALL_T, WALL_H, WALL_T, 0, WALL_H / 2, -floorD / 2);
  place(walls, 1, WALL_T, WALL_H, floorD, -floorW / 2, WALL_H / 2, 0);
  place(walls, 2, WALL_T, WALL_H, floorD, floorW / 2, WALL_H / 2, 0);
  southSegs.forEach(([a, b], i) =>
    place(
      walls,
      3 + i,
      b - a,
      WALL_H,
      WALL_T,
      (a + b) / 2,
      WALL_H / 2,
      floorD / 2,
    ),
  );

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
  // Dock trucks arrive along two yard lanes south of the docks (see
  // dockFleet.js): the yard grows to carry the lanes and the trailers.
  const rearZ = (d) => d.z + TRUCK_GAP;
  const laneZ = Math.max(0, ...southDocks.map(rearZ)) + LANE_OFFSET;
  const exitLaneZ = laneZ + LANE_GAP;
  const laneX = floorW / 2 + LANE_MARGIN;
  if (southDocks.length)
    grow(0, (laneZ + exitLaneZ) / 2, laneX, LANE_GAP / 2 + 3);
  if (berth) grow(berth.x, berth.z, berth.w / 2, berth.d / 2);
  if (apron) grow(apron.x, apron.z, apron.w / 2, apron.d / 2);
  const yard = {
    x: (minX + maxX) / 2,
    z: (minZ + maxZ) / 2,
    w: maxX - minX + YARD_MARGIN * 2,
    d: maxZ - minZ + YARD_MARGIN * 2,
  };
  const plateMat = mats.concrete({ color: 0xffffff });
  const plates = addMesh(
    new InstancedMesh(box(), plateMat, 1 + areas.length + lines.length),
  );
  plates.receiveShadow = true;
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
  const padMat = mats.concrete({ color: 0xffffff });
  let padMesh = null;
  if (pads.length) {
    padMesh = addMesh(new InstancedMesh(box(), padMat, pads.length));
    padMesh.receiveShadow = true;
    pads.forEach((p, i) =>
      place(padMesh, i, p.rect.w, 0.06, p.rect.d, p.rect.x, 0.0, p.rect.z),
    );
  }

  const padProps = pads.length
    ? createPadProps({ berth, apron, reduced, materials: mats })
    : null;
  // The pad props own their meshes (a group of 9: water, statics, ship,
  // plane, instanced containers and lamps); the scene counts them for the
  // stats and the draw budget, and padProps.dispose() frees them
  if (padProps) {
    group.add(padProps.root);
    meshes.push(...padProps.meshes);
  }

  // ---- machines, conveyors, docks, parked trailers: ONE merged static mesh ----
  // Every cell model, conveyor, dock house and trailer is baked, in world
  // space, into a single vertex-coloured geometry: one draw call (and one
  // shadow caster) for all of it. Cells are picked and hovered through the
  // invisible proxy boxes below; only what moves or changes colour (lamps,
  // arms, items, people, plates) is drawn separately.
  const bodyMat = mats.paint({
    vertexColors: true,
    roughness: 0.5,
    metalness: 0.2,
  });
  const staticParts = [];
  const sources = []; // CPU-side geometries to free once merged
  const modelCache = new Map();
  const pickH = []; // height of each cell's proxy box (model extent incl. tower)
  cells.forEach((c, i) => {
    const [h, fx, fz] = shapes[i];
    const W = c.rect.w * fx;
    const D = c.rect.d * fz;
    const key = `${c.cls}|${W}|${D}|${h}|${c.static ? 1 : 0}`;
    let m = modelCache.get(key);
    if (!m) {
      m = buildMachine(c.cls, W, D, h, !!c.static);
      m.geometry.computeBoundingBox();
      modelCache.set(key, m);
      sources.push(m.geometry, ...m.extras.map((e) => e.geometry));
    }
    staticParts.push(placed(m.geometry, c.rect.x, 0, c.rect.z));
    for (const e of m.extras)
      staticParts.push(
        placed(e.geometry, c.rect.x + e.x, e.y, c.rect.z + e.z, e.ry, e.sz),
      );
    pickH.push(Math.max(h, m.geometry.boundingBox.max.y));
  });

  // Conveyors span from the downstream face of one machine to the upstream face
  // of the next (the layout strip stops at the cell rects, which leaves a gap
  // where a machine is narrower than its rect). Items ride the same span.
  const spans = conveyors.map((c) => {
    const up = cellIndex.get(c.from_cell);
    const dn = cellIndex.get(c.to_cell);
    let x0 = c.x0;
    let x1 = c.x1;
    if (up !== undefined)
      x0 = cells[up].rect.x + (cells[up].rect.w * shapes[up][1]) / 2;
    if (dn !== undefined)
      x1 = cells[dn].rect.x - (cells[dn].rect.w * shapes[dn][1]) / 2;
    // Overlapping or tiny gaps (wide machines): fall back to the layout strip
    if (x1 - x0 < 0.5) {
      x0 = c.x0;
      x1 = c.x1;
    }
    return { x0, x1, z: c.z };
  });
  const convCache = new Map();
  spans.forEach((sp) => {
    const len = Math.max(0.5, Math.abs(sp.x1 - sp.x0));
    const key = len.toFixed(2);
    let g = convCache.get(key);
    if (!g) {
      g = buildConveyor(len);
      convCache.set(key, g);
      sources.push(g);
    }
    staticParts.push(placed(g, (sp.x0 + sp.x1) / 2, 0, sp.z));
  });

  // Dock houses (blue inbound, steel outbound: the legend meaning). Their
  // opening is left through (no wall behind it) so the shuttle and the trailer
  // interior show. The trucks themselves are NOT baked in: dockFleet.js moves them.
  const dockGeo = {
    inbound: buildDock(STUDIO.blue, { open: true }),
    outbound: buildDock(STUDIO.steel, { open: true }),
  };
  sources.push(...Object.values(dockGeo));
  for (const d of docks)
    staticParts.push(placed(dockGeo[d.kind] || dockGeo.outbound, d.x, 0, d.z));

  const staticGeo = track(mergeGeometries(staticParts, false));
  for (const g of staticParts) g.dispose();
  for (const g of sources) g.dispose();
  const staticMesh = addMesh(new Mesh(staticGeo, bodyMat));
  staticMesh.castShadow = true;

  // Picking proxy: one box per cell (footprint x model extent), never drawn.
  // Raycasting ignores `visible`, rendering does not; instance id == cell index.
  const proxyMat = track(new MeshBasicMaterial());
  const machines = addMesh(
    new InstancedMesh(box(), proxyMat, Math.max(1, cells.length)),
  );
  machines.count = cells.length;
  machines.visible = false;
  cells.forEach((c, i) => {
    const [, fx, fz] = shapes[i];
    place(
      machines,
      i,
      c.rect.w * fx,
      pickH[i],
      c.rect.d * fz,
      c.rect.x,
      pickH[i] / 2,
      c.rect.z,
    );
  });

  // Hover: a faint translucent volume over the machine (the body is never tinted)
  const hoverMat = track(
    new MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
    }),
  );
  const hoverFill = new Mesh(box(), hoverMat);
  hoverFill.userData.noAO = true;
  hoverFill.frustumCulled = false;
  hoverFill.visible = false;
  hoverFill.renderOrder = 2;
  group.add(hoverFill);

  // ---- state plates: a coloured base plate around a machine in an attention
  // state (the body is never tinted). One instanced mesh, one slot per cell;
  // running / idle cells keep a zero-scale slot.
  const stateMat = mats.unlit({ color: 0xffffff });
  const statePlates = addMesh(
    new InstancedMesh(box(), stateMat, Math.max(1, cells.length)),
  );
  statePlates.count = cells.length;
  statePlates.userData.noAO = true;
  const hidden4 = new Matrix4().makeScale(0, 0, 0);
  cells.forEach((c, i) => statePlates.setMatrixAt(i, hidden4));
  function writePlate(i) {
    if (!PLATE_STATES.has(states[i]) || cells[i].static) {
      statePlates.setMatrixAt(i, hidden4);
      return;
    }
    const r = cells[i].rect;
    const [, fx, fz] = shapes[i];
    place(
      statePlates,
      i,
      r.w * fx + PLATE_MARGIN * 2,
      0.05,
      r.d * fz + PLATE_MARGIN * 2,
      r.x,
      0.095,
      r.z,
    );
    statePlates.setColorAt(i, stateColor(states[i]));
  }

  // ---- andon tower lenses (3 per non-static cell) ----------------------------------
  // The tower (pole, separators, cap) is part of the static machine geometry;
  // the three lenses are instances here: bottom (green family), middle (amber
  // family), top (red). The lit lens carries the state colour (the --state-*
  // variables via the bridge); the others show a dim version of their own hue.
  // Unlit, with the lit colour multiplied above 1.0 (LAMP_GAIN): the only things
  // that pass the bloom threshold, so only lit lenses glow.
  const lampMat = mats.lamp(1);
  const lensGeo = track(
    new CylinderGeometry(TOWER.radius, TOWER.radius, TOWER.lens, 14),
  );
  const lamps = addMesh(
    new InstancedMesh(lensGeo, lampMat, Math.max(1, lampCells.length * 3)),
  );
  lamps.count = lampCells.length * 3;
  lamps.instanceMatrix.setUsage(DynamicDrawUsage); // flashes re-place lenses
  // Lens (x, y, z) per lamp cell: kept so a flash can re-place one bigger
  const lensPos = lampCells.map((c) => {
    const i = cellIndex.get(c.id);
    const [h, fx, fz] = shapes[i];
    return [0, 1, 2].map((seg) => {
      const [lx, ly, lz] = towerLensPos(c.rect.w * fx, c.rect.d * fz, h, seg);
      return [c.rect.x + lx, ly, c.rect.z + lz];
    });
  });
  // Which lens a state lights: running / idle -> bottom; blocked, starved,
  // changeover -> middle; down -> top
  const LIT_LENS = [0, 0, 1, 1, 2, 1];
  const litLens = lampCells.map(() => 0);
  const placeLamp = (li, k = 1) => {
    for (let seg = 0; seg < 3; seg++) {
      const [x, y, z] = lensPos[li][seg];
      const sc = seg === litLens[li] ? k : 1;
      place(lamps, li * 3 + seg, sc, sc, sc, x, y, z);
    }
  };
  lampCells.forEach((c, li) => placeLamp(li));

  // ---- robot arms: 6 joints, ONE InstancedMesh each, cells with robot:true ------------
  // Chain per arm (every part is modelled with its joint at the origin):
  //   base -> turret (yaw) -> upper arm (shoulder) -> forearm (elbow)
  //   -> wrist (pitch, kept so the tool points down) -> gripper (roll)
  // armPose() still supplies yaw / tilt / bend; the elbow and wrist angles are
  // derived from them, so the animation inputs are unchanged.
  const armCells = cells.filter((c) => c.robot).slice(0, MAX_ARMS);
  const armParts = buildArmParts();
  const armMat = mats.paint({
    vertexColors: true,
    roughness: 0.4,
    metalness: 0.3,
  });
  const armN = Math.max(1, armCells.length);
  const ARM_JOINTS = ["base", "turret", "upper", "fore", "wrist", "gripper"];
  const armMesh = {};
  for (const name of ARM_JOINTS) {
    const g = track(armParts[name]);
    const m = addMesh(new InstancedMesh(g, armMat, armN));
    m.count = armCells.length;
    m.castShadow = true;
    m.instanceMatrix.setUsage(DynamicDrawUsage);
    armMesh[name] = m;
  }
  const armHash = armCells.map((c) => hash01(c.id));
  const armCt = armCells.map((c) => cycleOf(c.cls));
  // Current (eased) pose per arm: the target changes abruptly with the cell
  // state, the arm follows it smoothly
  const armCur = armCells.map(() => ({ yaw: 0, tilt: 0, bend: 0 }));
  const armGoal = { yaw: 0, tilt: 0, bend: 0 };
  const ARM_EASE = 4; // 1/s: how quickly an arm follows its target pose
  // Elbow offset: armPose's `bend` is a small number around -1 (the old
  // two-link arm); the articulated elbow opens by bend + this, which puts the
  // forearm roughly horizontal at rest and reaching down at the stations
  const ELBOW_OPEN = 2.05;
  let armsSeeded = false;
  const chain = new Matrix4();
  const link = new Matrix4();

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
      const a2 = cur.bend + ELBOW_OPEN;
      // Wrist pitch cancels the shoulder and elbow so the gripper hangs
      // straight down (pi minus the forearm's absolute angle)
      const a3 = Math.PI - (cur.tilt + a2);
      // Roll follows the swing, so the jaws turn as the arm travels
      const roll = cur.yaw * 2;
      armMesh.base.setMatrixAt(n, m4.makeTranslation(c.rect.x, top, c.rect.z));
      chain
        .makeRotationY(cur.yaw)
        .setPosition(c.rect.x, top + ARM.base, c.rect.z);
      armMesh.turret.setMatrixAt(n, chain);
      chain.multiply(link.makeTranslation(0, ARM.shoulder, 0));
      chain.multiply(link.makeRotationX(cur.tilt));
      armMesh.upper.setMatrixAt(n, chain);
      chain.multiply(link.makeTranslation(0, ARM.l1, 0));
      chain.multiply(link.makeRotationX(a2));
      armMesh.fore.setMatrixAt(n, chain);
      chain.multiply(link.makeTranslation(0, ARM.l2, 0));
      chain.multiply(link.makeRotationX(a3));
      armMesh.wrist.setMatrixAt(n, chain);
      chain.multiply(link.makeTranslation(0, ARM.wrist, 0));
      chain.multiply(link.makeRotationY(roll));
      armMesh.gripper.setMatrixAt(n, chain);
    });
    for (const name of ARM_JOINTS)
      armMesh[name].instanceMatrix.needsUpdate = true;
  }
  setArmPhase(0);

  // ---- workers and AGVs (the warehouse models) -----------------------------------------
  // A vertex-coloured worker per role (vest and hat tell operators, packers and
  // technicians apart) and the warehouse AGV: one InstancedMesh each. A person
  // keeps the same slot index in the mesh of its role; the other roles' meshes
  // keep that slot hidden.
  const agvMat = mats.paint({
    vertexColors: true,
    roughness: 0.5,
    metalness: 0.2,
  });
  // Role looks (the geometry carries the clothes; skin and hair are tinted per
  // person by the shader): operators in dark workwear with ear defenders,
  // packers in a green hi-vis vest and cap, technicians in a safety-yellow
  // coverall with gloves and a tool belt
  const ROLES = {
    operator: {
      shirt: 0x2f3846,
      trouser: 0x2b3442,
      hat: 0xe6e9ed,
      muffs: true,
      glove: 0x8a8f96,
    },
    packer: {
      shirt: 0x5b6573,
      trouser: 0x3a4655,
      vest: STUDIO.active,
      hat: null,
      cap: 0x2c5f2d,
      glasses: false,
      glove: 0xd9d4c4,
    },
    technician: {
      shirt: STUDIO.safety,
      trouser: shadeHex(STUDIO.safety, 0.82),
      hat: STUDIO.safety,
      belt: true,
      glove: 0x2c3036,
    },
  };
  // Prototype geometry per role at two detail levels (swapped on a tier change)
  const workerGeo = Object.fromEntries(
    Object.entries(ROLES).map(([k, look]) => [
      k,
      [buildWorkerGeometry(look, 1), buildWorkerGeometry(look, 0)],
    ]),
  );
  const workerRig = createWorkerRig(
    mats.plastic({ vertexColors: true, roughness: 0.85 }),
  );
  const actors = buildPrototypes([
    ...Object.keys(ROLES).map((key) => ({
      key,
      geometry: workerGeo[key][0],
      material: workerRig.material,
      count: MAX_WORKERS,
      dynamic: true,
    })),
    {
      key: "agv",
      geometry: buildAgv(),
      material: agvMat,
      count: MAX_WORKERS,
      dynamic: true,
    },
  ]);
  // One animation attribute per role mesh, shared by both detail geometries
  const animAttr = {};
  for (const key of Object.keys(ROLES))
    animAttr[key] = workerRig.attach(
      actors.meshes[key],
      MAX_WORKERS,
      workerGeo[key],
    );
  track(...workerGeo.operator, ...workerGeo.packer, ...workerGeo.technician);
  function setWorkerDetail(low) {
    for (const key of Object.keys(ROLES))
      actors.meshes[key].geometry = workerGeo[key][low ? 1 : 0];
  }
  const agvMesh = actors.meshes.agv;
  // Slots start hidden (a fresh InstancedMesh would show identity instances)
  const HIDDEN = new Matrix4().makeScale(0, 0, 0);
  for (const mesh of actors.list) {
    for (let i = 0; i < MAX_WORKERS; i++) mesh.setMatrixAt(i, HIDDEN);
    mesh.count = 0; // grows with the highest slot in use
    addMesh(mesh);
  }
  const roleMesh = (kind) => actors.meshes[kind] || actors.meshes.operator;
  // Interpolated people and AGVs (poses at ~250 ms behind the stream)
  const tracks = createActorTracks();
  // actor id -> { agv, slot, kind, phase, mesh } (instance slot in its mesh)
  const meta = new Map();
  const personFree = new Array(MAX_WORKERS).fill(null);
  const agvFree = new Array(MAX_WORKERS).fill(null);
  const qUp = new Quaternion();
  const vPos = new Vector3();
  const vScl = new Vector3(1, 1, 1);
  const Y_AXIS = new Vector3(0, 1, 0);

  // Claim an instance slot for an actor the first time it is seen
  function claim(a) {
    const agv = a.kind === "agv";
    const slots = agv ? agvFree : personFree;
    const slot = slots.indexOf(null);
    if (slot < 0) return null; // more actors than slots: extras are not drawn
    slots[slot] = a.id;
    const mesh = agv ? agvMesh : roleMesh(a.kind);
    const m = {
      agv,
      slot,
      kind: a.kind,
      seed: hash01(a.id),
      walk: 0,
      ph: hash01(a.id) * Math.PI * 2,
      mesh,
    };
    meta.set(a.id, m);
    mesh.count = Math.max(mesh.count, slot + 1);
    return m;
  }

  function release(a) {
    const m = meta.get(a.id);
    if (!m) return;
    meta.delete(a.id);
    (m.agv ? agvFree : personFree)[m.slot] = null;
    m.mesh.setMatrixAt(m.slot, HIDDEN);
  }

  // A person walks facing the heading (heading h faces (sin h, cos h), as the
  // warehouse). The legs and arms are animated in the vertex shader from
  // (phase, walk amount, idle mode, seed): the phase advances with the ground
  // speed so the feet do not skate, the walk amount eases in and out, and a
  // person standing still picks an idle pose (stand / inspect / type).
  function writePerson(m, pose, now, dt) {
    qUp.setFromAxisAngle(Y_AXIS, pose.h);
    vPos.set(pose.x, 0, pose.z);
    m.mesh.setMatrixAt(m.slot, m4.compose(vPos, qUp, vScl));
    const want = pose.moving ? Math.min(1, pose.speed / 1.0) : 0;
    m.walk += (want - m.walk) * Math.min(1, dt * 8);
    if (m.walk > 0.02)
      m.ph += (dt * Math.PI * 2 * Math.max(0.4, pose.speed)) / STRIDE_M;
    let mode = MODE.stand;
    if (m.walk < 0.5) {
      // A technician standing at a down machine works on its terminal
      let near = false;
      if (m.kind === "technician") {
        for (const i of downCells) {
          const r = cells[i].rect;
          if (Math.hypot(pose.x - r.x, pose.z - r.z) < LINK_REACH) near = true;
        }
      }
      mode = idleMode(m.kind, m.seed, now / 1000, near);
    }
    animAttr[m.kind].setXYZW(m.slot, m.ph, m.walk, mode, m.seed);
  }
  function writeAgv(m, pose) {
    m4.makeRotationY(pose.h).setPosition(pose.x, 0, pose.z);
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

  // ---- dock trucks, shuttle and pallets (dockFleet.js) ---------------------------
  // The factory stream carries no trucks, so visits are derived from data the
  // floor does have: every `production.pallet_ready` event of THIS factory puts a
  // finished pallet on the staging pad (queuePallet) and an outbound truck is
  // called for the waiting pallets; inbound trucks bring materials on a regular
  // cadence and the shuttle carries them to the store. Pallets already waiting
  // when the floor opens (the snapshot's pallets_shipped > 0) seed the pad.
  const staging = cells.find((c) => c.cls === "dock_staging");
  const stageSpots = staging
    ? [-1.1, 0, 1.1].map((dx) => ({
        x: staging.rect.x + dx,
        z:
          staging.rect.z +
          (staging.rect.d * shapeOf(staging.cls)[2]) / 2 +
          0.85,
      }))
    : [];
  const RAMP_Z0 = floorD / 2 - 1.3; // the leveler's tip, inside the south wall
  const fleetNow = performance.now();
  const fleet = southDocks.length
    ? createDockFleet({
        materials: mats,
        now: fleetNow,
        stage: stageSpots,
        bays: southDocks.map((d, i) => {
          const inbound = d.kind === "inbound";
          const base = {
            id: d.id,
            kind: d.kind,
            x: d.x,
            sillZ: d.z - DOCK.z / 2,
            rearZ: rearZ(d),
            rampZ0: RAMP_Z0,
            laneZ,
            exitLaneZ,
            entryX: laneX,
            leveler: true,
            worker: true,
          };
          if (inbound || !stageSpots.length) {
            // Store (inbound) / a floor strip (no staging cell): fixed spots
            // along the lane beside the dock, the pallet is carried in the
            // building's own aisle
            const sx = d.x + (inbound ? 1.1 : 0);
            return {
              ...base,
              mode: "periodic",
              period: INBOUND_PERIOD + (inbound ? 0 : 17 * i),
              phase: inbound ? -10 : -40 - 13 * i,
              n: INBOUND_PALLETS,
              spots: [0, 1, 2, 3].map((k) => ({
                x: sx,
                z: RAMP_Z0 - 9.5 - k * 1.25,
              })),
            };
          }
          return { ...base, mode: "queue" };
        }),
      })
    : null;
  const seededPallets = (site?.factory?.kpis?.pallets_shipped || 0) > 0 ? 2 : 0;
  for (let i = 0; i < seededPallets; i++) fleet?.queuePallet();
  if (fleet) for (const m of fleet.meshes) addMesh(m);
  // Dock workers borrow a packer slot while a truck is at their dock
  const dockSlot = new Array(southDocks.length).fill(null);
  function writeDockWorkers(now) {
    if (!fleet) return;
    fleet.workerPoses().forEach((wp, i) => {
      const mesh = actors.meshes.packer;
      if (!wp.active) {
        if (dockSlot[i] === null) return;
        mesh.setMatrixAt(dockSlot[i], HIDDEN);
        personFree[dockSlot[i]] = null;
        dockSlot[i] = null;
        return;
      }
      if (dockSlot[i] === null) {
        const slot = personFree.indexOf(null);
        if (slot < 0) return;
        personFree[slot] = `dock:${i}`;
        dockSlot[i] = slot;
        mesh.count = Math.max(mesh.count, slot + 1);
      }
      const slot = dockSlot[i];
      qUp.setFromAxisAngle(Y_AXIS, wp.h);
      vPos.set(wp.x, 0, wp.z);
      mesh.setMatrixAt(slot, m4.compose(vPos, qUp, vScl));
      animAttr.packer.setXYZW(slot, 0, 0, wp.mode, hash01(`dock${i}`));
    });
  }

  // ---- conveyor items (one instanced mesh, cap MAX_ITEMS) ----------------------------
  // Each strip carries boxes from its upstream cell toward the downstream one.
  // They move only while the upstream cell is RUNNING (frozen when it is
  // blocked, idle, starved, in changeover or down) and are spawned one per
  // upstream cycle time, so a faster machine puts more on the belt.
  const itemGeo = track(buildCarton());
  const itemMat = mats.plastic({ vertexColors: true, roughness: 0.8 });
  const itemMesh = addMesh(new InstancedMesh(itemGeo, itemMat, MAX_ITEMS));
  itemMesh.castShadow = true;
  itemMesh.instanceMatrix.setUsage(DynamicDrawUsage);
  itemMesh.count = 0;
  const belts = conveyors.map((c, k) => {
    const up = cellIndex.get(c.from_cell);
    const cycle = up === undefined ? DEFAULT_CT : cycleOf(cells[up].cls);
    return {
      // Same span as the conveyor model (machine face to machine face)
      x0: spans[k].x0,
      dx: spans[k].x1 - spans[k].x0,
      z: c.z,
      len: Math.max(0.5, Math.abs(spans[k].x1 - spans[k].x0)),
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
  beaconMesh.userData.noAO = true;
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
    new LineDashedMaterial({
      color: STUDIO.amber,
      dashSize: 0.55,
      gapSize: 0.35,
    }),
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

  // ---- fake ambient occlusion + blob shadows (Medium / Low) -----------------------------
  // GTAO only runs on High; below that a soft dark decal under every machine
  // grounds it. On Low (no shadow map) a blob follows each person / AGV.
  const aoDecals = createFootprintDecals({
    texture: textures.soft("square"),
    capacity: cells.length,
    opacity: 0.5,
    y: 0.082, // above the area / line plates (0.07 high)
  });
  cells.forEach((c, i) => {
    const [, fx, fz] = shapes[i];
    aoDecals.write(
      i,
      c.rect.x,
      c.rect.z,
      c.rect.w * fx + 1.4,
      c.rect.d * fz + 1.4,
    );
  });
  aoDecals.commit(cells.length);
  addMesh(aoDecals.mesh);
  const blobs = createFootprintDecals({
    texture: textures.soft("disc"),
    capacity: MAX_WORKERS * 2,
    opacity: 0.45,
    y: 0.086,
    order: 2,
  });
  addMesh(blobs.mesh);
  // Actor footprints of this frame (x, z, w, d, heading), filled by update()
  const foot = new Float32Array(MAX_WORKERS * 2 * 5);
  let footN = 0;
  let lastBlob = 0;
  function updateBlobs(now) {
    if (!blobs.mesh.visible || now - lastBlob < 1000 / BLOB_HZ) return;
    lastBlob = now;
    for (let i = 0; i < footN; i++) {
      const o = i * 5;
      blobs.write(
        i,
        foot[o],
        foot[o + 1],
        foot[o + 2],
        foot[o + 3],
        foot[o + 4],
      );
    }
    blobs.commit(footN);
  }

  // ---- node focus outline (floor frame + translucent volume) ------------------------
  const outlineMat = track(
    new MeshBasicMaterial({ transparent: true, depthWrite: false }),
  );
  const outline = new InstancedMesh(box(), outlineMat, 4);
  outline.userData.noAO = true;
  const fillMat = track(
    new MeshBasicMaterial({ transparent: true, depthWrite: false }),
  );
  const fill = new Mesh(box(), fillMat);
  fill.userData.noAO = true;
  outline.visible = false;
  fill.visible = false;
  outline.frustumCulled = false;
  fill.frustumCulled = false;
  group.add(outline, fill);
  let outlineOn = false;
  let focusLineId = null; // the line whose cell labels are shown
  let highlightedId = null; // the selected / focused node (a cell label shows for it)

  // Rect and height of a hierarchy node (area, line or cell), from the layout
  const nodeBox = (id) => {
    const i = cellIndex.get(id);
    if (i !== undefined) return { rect: cells[i].rect, h: pickH[i] + 0.2 };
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

  // ---- colours -------------------------------------------------------------------------
  // Studio constants, except the six cell-state colours (CSS `--state-*`, via
  // the theme bridge). Re-run on a theme change only for those.
  const tmp = new Color();
  let hoverIndex = -1;
  const stateColor = (code) => bridge.colors[STATE_KEYS[code] || "stIdle"];

  // The machine body keeps its neutral paint in every state: the state shows
  // on the lit andon lens, the base plate (attention states) and the beacon
  // ring (down). Hover adds a faint volume, it never tints the body.
  // Lights the lens of the cell's state (state colour, bloom gain) and dims the
  // other two to their own hue; also resets any flash scaling.
  function writeLamp(i) {
    const li = lampOf[i];
    if (li < 0) return;
    litLens[li] = LIT_LENS[states[i]] ?? 0;
    for (let seg = 0; seg < 3; seg++) {
      lamps.setColorAt(
        li * 3 + seg,
        seg === litLens[li]
          ? tmp.copy(stateColor(states[i])).multiplyScalar(LAMP_GAIN[states[i]])
          : tmp.set(TOWER_LENS_HEX[seg]).multiplyScalar(UNLIT_LENS),
      );
    }
    placeLamp(li);
    lamps.instanceMatrix.needsUpdate = true;
  }

  function applyTheme() {
    blinkOff.clear(); // lamps are repainted lit below
    outlineMat.color.set(STUDIO.blue);
    fillMat.color.set(STUDIO.blue);
    beaconMat.color.copy(stateColor(DOWN)).multiplyScalar(BEACON_GAIN);
    padProps?.applyTheme();

    // Plates: yard, then one tint per area kind, then line strips
    plates.setColorAt(0, tmp.copy(C_FLOOR).lerp(DARK, 0.18));
    areas.forEach((a, i) => {
      // Production areas carry a category; packing and materials do not
      // (subtle tints; the alarm colours stay reserved for cell states)
      const tint = a.category
        ? [STUDIO.blue, 0.1]
        : a.id.endsWith("/pack")
          ? [STUDIO.active, 0.07]
          : [STUDIO.steel, 0.16];
      plates.setColorAt(
        1 + i,
        tmp.copy(C_FLOOR).lerp(new Color(tint[0]), tint[1]),
      );
    });
    lines.forEach((l, i) =>
      plates.setColorAt(
        1 + areas.length + i,
        tmp.copy(C_FLOOR).lerp(DARK, 0.12),
      ),
    );
    plates.instanceColor.needsUpdate = true;

    pads.forEach((p, i) =>
      padMesh.setColorAt(
        i,
        p.kind === "berth"
          ? tmp.copy(C_FLOOR).lerp(new Color(STUDIO.blue), 0.28)
          : tmp.copy(C_FLOOR).lerp(C_STEEL, 0.5),
      ),
    );
    if (padMesh) padMesh.instanceColor.needsUpdate = true;

    // Docks, machines and trailers carry their colours in the geometry
    cells.forEach((cell, i) => {
      writeLamp(i);
      writePlate(i);
    });
    lamps.instanceColor.needsUpdate = true;
    if (statePlates.instanceColor) statePlates.instanceColor.needsUpdate = true;
    statePlates.instanceMatrix.needsUpdate = true;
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
    writeLamp(i);
    writePlate(i);
    statePlates.instanceMatrix.needsUpdate = true;
    if (statePlates.instanceColor) statePlates.instanceColor.needsUpdate = true;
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
        writeLamp(i); // also puts the lens back to its normal size
      } else {
        lamps.setColorAt(
          li * 3 + litLens[li],
          tmp
            .copy(stateColor(states[i]))
            .lerp(WHITE, 1 - p)
            .multiplyScalar(LAMP_GAIN[states[i]]),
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
          li * 3 + litLens[li],
          // Dark half of the blink: the lens dims to a faint glow
          off
            ? tmp.copy(stateColor(DOWN)).multiplyScalar(0.9)
            : tmp.copy(stateColor(DOWN)).multiplyScalar(LAMP_GAIN[DOWN]),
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
        // Cell names only for the hovered cell and the selected / focused one
        // (line headers carry the overview): at most two at a time. The
        // hovered one outranks the line headers when the cap is reached.
        prio: () => (hoverIndex === cellIndex.get(c.id) ? 6 : 2),
        enabled: () =>
          hoverIndex === cellIndex.get(c.id) || highlightedId === c.id,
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
        anchor: new Vector3(p.rect.x, p.kind === "berth" ? 9 : 5, p.rect.z),
        prio: 3,
        enabled: () => padProps.labelVisible(p.kind),
        ...LOD.pad,
      });
    }
    return out;
  }

  const find = (id) =>
    cells[cellIndex.get(id)] || lineById.get(id) || areaById.get(id) || null;

  // The studio light fits its one shadow map to the yard (floor + pads + docks)
  const bounds = {
    minX: yard.x - yard.w / 2,
    maxX: yard.x + yard.w / 2,
    minZ: yard.z - yard.d / 2,
    maxZ: yard.z + yard.d / 2,
    maxY: 7,
  };

  return {
    group,
    bounds,
    kind: "factory",
    // Called by the render pipeline: 'high' (GTAO + shadow map), 'medium'
    // (shadow map + AO decals), 'low' (AO decals + blob shadows), null on exit
    setQualityTier(tier) {
      aoDecals.mesh.visible = tier === "medium" || tier === "low";
      blobs.mesh.visible = tier === "low";
      lastBlob = 0;
      setWorkerDetail(tier === "low"); // fewer segments, no fingers on Low
      // Vehicles and the quay / apron scenery follow the tier (LOD)
      if (tier) padProps?.setTier(tier);
    },
    cells,
    applyBlock,
    applyState,
    applyTheme,
    setArmPhase,
    setWorkers,
    // A finished pallet is ready for an outbound truck (a live
    // `production.pallet_ready` event of this factory)
    queuePallet: () => fleet?.queuePallet() ?? false,
    // DEV: dock fleet timeline / force a visit ("inbound" | "outbound" | bay id)
    dockDebug: (now = performance.now()) => fleet?.debug(now) ?? null,
    dockCall: (what, now = performance.now()) => fleet?.debugCall(what, now),
    dockSeek: (id, s, now = performance.now()) => fleet?.debugSeek(id, s, now),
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
      // Three lenses per lamp cell
      return lampCells[Math.floor(hit.instanceId / 3)]?.id || null;
    },
    // Highlight one machine with a faint volume (hover / keyboard focus); null clears
    hoverNode(id) {
      const next = id ? (cellIndex.get(id) ?? -1) : -1;
      if (next === hoverIndex) return;
      hoverIndex = next;
      hoverFill.visible = next >= 0;
      if (next < 0) return;
      const r = cells[next].rect;
      const [, fx, fz] = shapes[next];
      hoverFill.scale.set(r.w * fx + 0.1, pickH[next] + 0.05, r.d * fz + 0.1);
      hoverFill.position.set(r.x, (pickH[next] + 0.05) / 2, r.z);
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
      highlightedId = id || null;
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
      footN = 0;
      const gone = tracks.update(now, (a, pose) => {
        const m = meta.get(a.id) || claim(a);
        if (!m) return;
        if (footN < MAX_WORKERS * 2) {
          const o = footN++ * 5;
          foot[o] = pose.x;
          foot[o + 1] = pose.z;
          foot[o + 2] = m.agv ? 1.6 : 0.9;
          foot[o + 3] = m.agv ? 2.2 : 0.9;
          foot[o + 4] = pose.h;
        }
        if (m.agv) writeAgv(m, pose);
        else {
          writePerson(m, pose, now, dt);
          if (m.kind === "technician") techs.push(pose);
        }
      });
      for (const a of gone) release(a);
      if (fleet) {
        fleet.update(now);
        writeDockWorkers(now);
        // Truck footprints join the blob shadows (Low tier)
        const f = fleet.footprints();
        for (let i = 0; i + 4 < f.length && footN < MAX_WORKERS * 2; i += 5) {
          const o = footN++ * 5;
          for (let k = 0; k < 5; k++) foot[o + k] = f[i + k];
        }
      }
      for (const mesh of actors.list) mesh.instanceMatrix.needsUpdate = true;
      for (const a of Object.values(animAttr)) a.needsUpdate = true;
      workerRig.setTime(now / 1000);
      setArmPhase(now / 1000, dt);
      updateItems(dt);
      updateLamps(now);
      updateBlobs(now);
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
        lamps: lampCells.length,
        arms: armCells.length,
        workers,
        agvs,
        conveyors: conveyors.length,
        docks: docks.length,
        pads: pads.length,
        lampsByState: byState,
        // The focus outline adds 2 draw calls while a node is focused, the
        // hover volume 1
        drawCalls:
          meshes.filter((m) => m.visible).length +
          (outlineOn ? 2 : 0) +
          (hoverFill.visible ? 1 : 0),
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
        const li = lampOf[cellIndex.get(c.id)];
        lamps.getColorAt(li * 3 + litLens[li], col); // the lit lens
        // Undo the bloom gain to compare with the plain state colour (a lamp
        // caught in the flash / blink animation reads off, as before)
        col.multiplyScalar(1 / LAMP_GAIN[states[cellIndex.get(c.id)]]);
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
      fleet?.dispose();
      actors.dispose();
      workerRig.dispose();
      aoDecals.dispose();
      blobs.dispose();
      mats.dispose();
      textures.dispose();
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
