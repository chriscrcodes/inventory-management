import {
  BoxGeometry,
  Color,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  Vector3,
} from "three";
import { createDockFleet } from "./dockFleet.js";
import { Mesher, rng } from "./shapes.js";
import { createPadProps } from "./padProps.js";
import {
  createFootprintDecals,
  createStudioMaterials,
  createTextureSet,
} from "./protoKit.js";
import { BEACON_GAIN, LAMP_GAIN, STUDIO } from "./studioPalette.js";

// City campus: the buildings of one city (factories, warehouses) seen from
// above, with the quay and the apron the city has. It is a SIMPLIFIED view:
// every building is a procedural volume (a sawtooth hall for a factory, a big
// shed for a warehouse) with its docks, office, roof plant and signage, baked
// into ONE vertex-coloured static mesh together with the roads, markings,
// parking, fences and lamp posts. The full interiors exist only inside the
// building scenes. Quay and apron reuse padProps.js (the same ship and plane
// as inside a factory).
//
// Same provider interface as the factory / warehouse scenes (group, bounds,
// kind, setQualityTier, applyTheme, labelNodes, pick, find, getFocus,
// highlight, hoverNode, update, dispose, stats). Everything is metres; every
// building is centred on its rect and faces +Z (docks and office on that side).

const WALL_H = 9.5; // factory hall wall height
const SHED_H = 11; // warehouse wall height
const PLINTH_H = 1.2;
const GAP_X = 22; // between two buildings of a row
const GAP_Z = 30; // service road between two rows (trailers stand in it)
const YARD_SIDE = 22; // ground around the block, west / east
const YARD_NORTH = 28;
const YARD_SOUTH = 30; // parking and the gate
const MAX_COLS = 2;
const BERTH_OFFSET = 22; // quay centre beyond the block's east edge
const APRON_OFFSET = 12; // apron centre beyond the block's north edge
const CAMPUS_PERIOD = 130; // s between visits at one dock bay (all bays)
const SLIDE_MARGIN = 26; // shadow fit allowance for the ship / plane run-in
const OUTLINE_PULSE_MS = 900;

// Campus-only colours (scenery); the state colours come from the theme bridge
const C = {
  wall: 0xd7dade,
  plinth: 0x858c96,
  roof: 0x9aa3ad,
  roofDark: 0x6f7a86,
  glass: 0x2f4a63,
  door: 0x39414b,
  asphalt: 0x8f949b,
  road: 0xa2a7ae,
  marking: 0xe9ecef,
  grass: 0x7d9b6d,
  trunk: 0x6b5238,
  leaf: 0x57804f,
  leafDark: 0x466a42,
  trailer: 0xb7bec6,
  chassis: 0x2b3038,
  fence: 0x7c8590,
  steel: STUDIO.steel,
  graphite: STUDIO.graphite,
  safety: STUDIO.safety,
  blue: STUDIO.blue,
};
const CAR_COLORS = [0xb9c0c8, 0x3c4a5c, 0x8a2f2f, 0xe3e5e8, 0x2f3a46, 0x5b7184];

const c4 = new Color();
const m4 = new Matrix4();
const q0 = new Quaternion();
const ONE = new Vector3(1, 1, 1);
const v3 = new Vector3();

// A triangle as a degenerate quad (the Mesher only has quads); `a, b, c` must
// be counter-clockwise seen from the side the normal points to
const tri = (M, color, a, b, c) => M.quad(color, a, b, c, c);
const P = (x, y, z) => new Vector3(x, y, z);

// Footprint of a building by kind and size of its content: plants differ in
// size and proportion according to their cell counts
export function buildingSize(b) {
  if (b.w && b.d) return { w: b.w, d: b.d };
  if (b.kind === "factory") {
    const cells = b.cells || 15;
    return {
      w: Math.round(36 + 1.9 * cells),
      d: Math.round(24 + 0.95 * cells),
    };
  }
  return { w: 58, d: 42 };
}

// Rows of up to MAX_COLS buildings, centred on the origin. Returns
// [{ ...building, x, z, w, d, h }] plus the block extents.
export function layoutCampus(buildings) {
  const sized = buildings.map((b) => ({
    ...b,
    ...buildingSize(b),
    h: b.kind === "factory" ? WALL_H : SHED_H,
  }));
  const cols = Math.max(1, Math.min(MAX_COLS, sized.length));
  const rows = [];
  for (let i = 0; i < sized.length; i += cols)
    rows.push(sized.slice(i, i + cols));
  const colW = Math.max(...sized.map((b) => b.w), 1);
  const rowD = rows.map((r) => Math.max(...r.map((b) => b.d)));
  const W = cols * colW + (cols - 1) * GAP_X;
  const D = rowD.reduce((s, d) => s + d, 0) + (rows.length - 1) * GAP_Z;
  let z = -D / 2;
  rows.forEach((row, r) => {
    const zc = z + rowD[r] / 2;
    // A short last row is centred under the block
    const span = row.length * colW + (row.length - 1) * GAP_X;
    row.forEach((b, j) => {
      b.x = -span / 2 + colW / 2 + j * (colW + GAP_X);
      b.z = zc;
    });
    z += rowD[r] + GAP_Z;
  });
  return { list: sized, W, D };
}

// ---- building models (local frame, centred, facing +Z) ---------------------------
function dockDoors(M, b, n, h) {
  const span = b.w * 0.78;
  for (let i = 0; i < n; i++) {
    const x = n === 1 ? 0 : -span / 2 + (span * i) / (n - 1);
    const z = b.d / 2;
    M.box(C.door, x, 2.1, z + 0.08, 3.4, 4.2, 0.2); // door leaf
    M.box(C.safety, x, 4.35, z + 0.1, 3.8, 0.2, 0.2); // frame head
    for (const s of [-1, 1]) {
      M.box(C.safety, x + s * 1.8, 2.1, z + 0.1, 0.2, 4.2, 0.2); // jambs
      M.box(C.graphite, x + s * 1.3, 1.1, z + 0.45, 0.45, 0.6, 0.5); // bumpers
    }
    M.box(C.roofDark, x, 4.9, z + 1.2, 4.6, 0.25, 2.4); // canopy
  }
  return h;
}

function car(M, x, z, color, heading = 0) {
  M.box(color, x, 0.75, z, 1.8, 0.8, 4.2, 0, heading, 0);
  M.box(C.glass, x, 1.4, z, 1.6, 0.55, 2.2, 0, heading, 0);
}

// Factory: hall with a plinth, an accent band, pilasters, a sawtooth roof (the
// glazing faces +Z, toward the camera), roof plant, two stacks, dock doors, an
// office block at the front-left corner and a sign board.
function factoryModel(M, b, docks) {
  const { w, d, h } = b;
  M.box(C.plinth, 0, PLINTH_H / 2, 0, w + 0.3, PLINTH_H, d + 0.3);
  M.box(C.wall, 0, PLINTH_H + (h - PLINTH_H) / 2, 0, w, h - PLINTH_H, d);
  M.box(C.blue, 0, 6.2, 0, w + 0.2, 0.7, d + 0.2); // accent band
  // Pilasters and a glazed ribbon on the long (south) face
  for (let x = -w / 2 + 4; x < w / 2 - 1; x += 8) {
    M.box(
      C.roof,
      x,
      PLINTH_H + (h - PLINTH_H) / 2,
      d / 2 + 0.12,
      0.6,
      h - PLINTH_H,
      0.3,
    );
    M.box(
      C.roof,
      x,
      PLINTH_H + (h - PLINTH_H) / 2,
      -d / 2 - 0.12,
      0.6,
      h - PLINTH_H,
      0.3,
    );
  }
  M.box(C.glass, 0, 7.9, d / 2 + 0.06, w - 14, 1.3, 0.12);
  M.box(C.roofDark, 0, h + 0.15, 0, w + 0.5, 0.3, d + 0.5); // roof edge
  // Sawtooth: teeth run along X, each rises toward +Z and drops through a
  // glazed riser; a flat strip at the north edge carries the plant
  const rise = 2.6;
  const flatN = 8;
  const pitch = 8;
  const z0 = -d / 2 + flatN;
  const teeth = Math.max(2, Math.floor((d - flatN) / pitch));
  const step = (d - flatN) / teeth;
  const xw = -w / 2;
  const xe = w / 2;
  for (let i = 0; i < teeth; i++) {
    const za = z0 + i * step;
    const zb = za + step;
    const y0 = h + 0.3;
    M.quad(
      C.roof,
      P(xe, y0, za),
      P(xw, y0, za),
      P(xw, y0 + rise, zb),
      P(xe, y0 + rise, zb),
    );
    M.quad(
      C.glass,
      P(xw, y0, zb),
      P(xe, y0, zb),
      P(xe, y0 + rise, zb),
      P(xw, y0 + rise, zb),
    );
    // Gable ends (west: a, b, c ccw seen from -X; east: reversed)
    tri(M, C.roofDark, P(xw, y0, za), P(xw, y0, zb), P(xw, y0 + rise, zb));
    tri(M, C.roofDark, P(xe, y0, za), P(xe, y0 + rise, zb), P(xe, y0, zb));
  }
  // Plant on the north strip: units and two stacks with a banded top
  for (let i = 0; i < 4; i++) {
    const x = -w / 2 + w * (0.15 + i * 0.22);
    M.box(C.steel, x, h + 1.4, -d / 2 + 3.5, 5, 2.2, 3.2);
    M.cyl(C.graphite, x, h + 2.7, -d / 2 + 3.5, 1.0, 1.0, 0.5, 10);
  }
  for (const s of [-1, 1]) {
    const x = s * w * 0.34 + 4;
    M.cyl(C.plinth, x, h + 7, -d / 2 + 1.6, 0.8, 1.1, 14, 10);
    M.cyl(C.safety, x, h + 12.6, -d / 2 + 1.6, 0.82, 0.8, 0.9, 10);
    M.cyl(C.graphite, x, h + 14.2, -d / 2 + 1.6, 0.9, 0.9, 0.5, 10);
  }
  dockDoors(M, b, docks, h);
  // Office block (front-left), a storey taller than the plinth band
  const ow = 14;
  const od = 9;
  const ox = -w / 2 + ow / 2 + 2;
  const oz = d / 2 + od / 2 - 0.2;
  M.box(C.wall, ox, 3, oz, ow, 6, od);
  M.box(C.glass, ox, 3.4, oz + od / 2 + 0.06, ow - 2, 2.4, 0.12);
  M.box(C.glass, ox, 5.2, oz + od / 2 + 0.06, ow - 2, 1.0, 0.12);
  M.box(C.blue, ox, 6.15, oz, ow + 0.3, 0.3, od + 0.3);
  M.box(C.roofDark, ox, 2.6, oz + od / 2 + 1.4, 4.2, 0.2, 2.8); // entrance canopy
  for (const s of [-1, 1])
    M.cyl(C.steel, ox + s * 1.9, 1.3, oz + od / 2 + 2.6, 0.08, 0.08, 2.6, 6);
  // Sign board over the docks
  M.box(C.graphite, w * 0.18, h - 1.3, d / 2 + 0.14, 11, 1.7, 0.2);
  M.box(C.safety, w * 0.18, h - 1.3, d / 2 + 0.26, 8.6, 0.28, 0.06);
  return { mast: P(w / 2 - 3.5, h, d / 2 - 2.2), tall: h + 3 };
}

// Warehouse: a long windowless shed with vertical ribs, a parapet, roof-light
// strips, roof plant, dock doors, a small office and a signage board.
function shedModel(M, b, docks) {
  const { w, d, h } = b;
  M.box(C.plinth, 0, PLINTH_H / 2, 0, w + 0.3, PLINTH_H, d + 0.3);
  M.box(C.wall, 0, PLINTH_H + (h - PLINTH_H) / 2, 0, w, h - PLINTH_H, d);
  M.box(C.blue, 0, 7.6, 0, w + 0.2, 0.8, d + 0.2);
  for (let x = -w / 2 + 3; x < w / 2; x += 4) {
    M.box(
      C.roof,
      x,
      PLINTH_H + (h - PLINTH_H) / 2,
      d / 2 + 0.1,
      0.35,
      h - PLINTH_H,
      0.2,
    );
    M.box(
      C.roof,
      x,
      PLINTH_H + (h - PLINTH_H) / 2,
      -d / 2 - 0.1,
      0.35,
      h - PLINTH_H,
      0.2,
    );
  }
  // Roof: parapet ring, flat deck, glazed roof-light strips along X, plant
  M.box(C.roofDark, 0, h + 0.2, 0, w, 0.4, d);
  const pt = 0.5;
  M.box(C.roof, 0, h + 0.7, d / 2 - pt / 2, w + 0.4, 1.0, pt);
  M.box(C.roof, 0, h + 0.7, -d / 2 + pt / 2, w + 0.4, 1.0, pt);
  M.box(C.roof, w / 2 - pt / 2, h + 0.7, 0, pt, 1.0, d);
  M.box(C.roof, -w / 2 + pt / 2, h + 0.7, 0, pt, 1.0, d);
  for (const k of [-0.28, 0, 0.28])
    M.box(C.glass, 0, h + 0.5, k * d, w * 0.7, 0.25, 3.2);
  for (let i = 0; i < 4; i++) {
    const x = -w / 2 + w * (0.14 + i * 0.24);
    M.box(C.steel, x, h + 1.7, -d * 0.3, 5.2, 2.2, 3.4);
    M.cyl(C.graphite, x, h + 3, -d * 0.3, 1.0, 1.0, 0.5, 10);
  }
  for (let i = 0; i < 6; i++) {
    M.cyl(
      C.steel,
      -w / 2 + 6 + (i * (w - 12)) / 5,
      h + 1.2,
      d * 0.12,
      0.5,
      0.5,
      1.2,
      8,
    );
  }
  dockDoors(M, b, docks, h);
  const ow = 10;
  const od = 6;
  const ox = w / 2 - ow / 2 - 2;
  const oz = d / 2 + od / 2 - 0.2;
  M.box(C.wall, ox, 2.6, oz, ow, 5.2, od);
  M.box(C.glass, ox, 3, oz + od / 2 + 0.06, ow - 2, 1.9, 0.12);
  M.box(C.blue, ox, 5.3, oz, ow + 0.3, 0.3, od + 0.3);
  M.box(C.graphite, -w * 0.2, h - 1.8, d / 2 + 0.14, 12, 1.8, 0.2);
  M.box(C.safety, -w * 0.2, h - 1.8, d / 2 + 0.26, 9.4, 0.28, 0.06);
  return { mast: P(-w / 2 + 3.5, h + 1, d / 2 - 2.2), tall: h + 3 };
}

export function createCampusScene({
  city,
  buildings,
  berthOk,
  apronOk,
  bridge,
}) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const group = new Group();
  const mats = createStudioMaterials();
  const textures = createTextureSet();
  const disposables = [];
  const track = (x) => {
    disposables.push(x);
    return x;
  };
  const meshes = [];
  const add = (mesh) => {
    meshes.push(mesh);
    group.add(mesh);
    return mesh;
  };

  const { list, W, D } = layoutCampus(buildings);
  const byId = new Map(list.map((b) => [b.id, b]));
  const rand = rng(
    city?.id ? [...city.id].reduce((s, ch) => s + ch.charCodeAt(0), 7) : 7,
  );

  // ---- pads (shared quay and apron) ----------------------------------------------
  const caps = city?.caps || {};
  const berth =
    (berthOk ?? caps.port)
      ? { x: W / 2 + BERTH_OFFSET, z: 0, w: 16, d: 6, heading: 1.571 }
      : null;
  const apron =
    (apronOk ?? caps.airfield)
      ? { x: 0, z: -(D / 2 + APRON_OFFSET), w: 22, d: 14, heading: 0 }
      : null;
  const pads = [
    berth && { id: "pad:berth", kind: "berth", rect: berth },
    apron && { id: "pad:apron", kind: "apron", rect: apron },
  ].filter(Boolean);
  const padProps = pads.length
    ? createPadProps({ berth, apron, reduced, materials: mats })
    : null;
  if (padProps) {
    group.add(padProps.root);
    meshes.push(...padProps.meshes);
  }

  // ---- ground -----------------------------------------------------------------------
  // The yard grows to carry the quay (east) and the apron (north)
  const yard = {
    minX: -W / 2 - YARD_SIDE,
    maxX: Math.max(W / 2 + YARD_SIDE, berth ? berth.x + 12 : 0),
    minZ: Math.min(-D / 2 - YARD_NORTH, apron ? apron.z - 14 : 0),
    maxZ: D / 2 + YARD_SOUTH,
  };
  const yw = yard.maxX - yard.minX;
  const yd = yard.maxZ - yard.minZ;
  const yardGeo = track(new PlaneGeometry(yw, yd));
  yardGeo.rotateX(-Math.PI / 2);
  const tile = textures.concrete();
  tile.repeat.set(yw / 12, yd / 12);
  const yardMat = mats.concrete({ color: C.asphalt, map: tile });
  const yardMesh = add(new Mesh(yardGeo, yardMat));
  yardMesh.position.set(
    (yard.minX + yard.maxX) / 2,
    -0.03,
    (yard.minZ + yard.maxZ) / 2,
  );
  yardMesh.receiveShadow = true;

  // ---- statics: buildings, roads, markings, parking, fences, posts -------------------
  // Roads: the service road between rows (and the front road) with dashes
  const rowsZ = [...new Set(list.map((b) => b.z))].sort((a, c) => a - c);
  const roadZs = rowsZ.slice(0, -1).map((z, i) => {
    const hi = Math.max(...list.filter((b) => b.z === z).map((b) => b.d));
    return z + hi / 2 + GAP_Z / 2;
  });
  roadZs.push(D / 2 + 20); // front road, south of the last row
  // ---- dock bays: trucks that actually drive in (dockFleet.js) -------------------------
  // Every building gets two bays: the second dock (inbound, blue) and the last
  // (outbound, steel); the first is behind the office block. A truck comes in
  // from the gate along the service road in front of the building, pulls past
  // its dock and reverses in; the shuttle moves pallets between the trailer and
  // the door (it disappears into the building's wall); then the truck pulls out
  // and leaves toward the gate. Schedules are periodic and deterministic.
  const gateEntryX = -W / 2 - 11; // the spine road
  const fleetBays = [];
  const bayCorridors = []; // [x0, x1, z0, z1]: kept free of parked cars
  list.forEach((b) => {
    const docks = b.docks ?? (b.kind === "factory" ? 3 : 5);
    const span = b.w * 0.78;
    const dxOf = (k) =>
      docks === 1 ? 0 : -span / 2 + (span * k) / (docks - 1);
    const zf = b.z + b.d / 2; // the facade
    // The first service / front road south of this building
    const rz = roadZs.find((z) => z > zf + 6) ?? zf + 20;
    // (the office hides the first dock of a factory: bays start at the second)
    const ks = docks >= 3 ? [1, docks - 1] : [0];
    ks.forEach((k, j) => {
      const inbound = j === 0;
      const x = b.x + dxOf(k);
      fleetBays.push({
        id: `${b.id}-d${k}`,
        kind: inbound ? "inbound" : "outbound",
        x,
        sillZ: zf + 2.35,
        rearZ: zf + 2.4,
        rampZ0: zf,
        laneZ: rz + 0.6,
        exitLaneZ: rz + 4.2,
        entryX: gateEntryX,
        hideZ: zf - 0.15,
        leveler: true,
        mode: "periodic",
        period: CAMPUS_PERIOD,
        phase: 0, // spread below
        n: 2,
        spots: [0, 1].map(() => ({ x, z: zf - 3 })),
      });
      bayCorridors.push([x - 17, x + 17, zf + 2, rz + 8]);
    });
  });

  // One period for every bay, phases spread evenly: the trucks of a campus are in
  // different stages (some mid-visit when the campus opens) and two never reach
  // the same lane at once, so they do not drive through each other
  fleetBays.forEach((b, i) => {
    b.phase = -((i + 0.35) / fleetBays.length) * CAMPUS_PERIOD;
  });
  const M = new Mesher();
  const mast = [];
  const lampHeads = [];
  list.forEach((b) => {
    const local = new Mesher();
    const docks = b.docks ?? (b.kind === "factory" ? 3 : 5);
    const out =
      b.kind === "factory"
        ? factoryModel(local, b, docks)
        : shedModel(local, b, docks);
    M.append(local, m4.makeTranslation(b.x, 0, b.z));
    mast.push(
      v3
        .copy(out.mast)
        .add(P(b.x, 0, b.z))
        .clone(),
    );
    b.tall = out.tall;
    // Mast pole of the status beacon
    M.cyl(
      C.graphite,
      b.x + out.mast.x,
      out.mast.y + 1.7,
      b.z + out.mast.z,
      0.12,
      0.12,
      3.4,
      6,
    );
    // Parking: two rows of bays with a few cars, near the office side
    const px = b.x + (b.kind === "factory" ? -b.w / 2 + 3 : b.w / 2 - 14);
    const pz = b.z + b.d / 2 + 14;
    // Parking stays out of the lanes the dock trucks drive and reverse through
    const free = (x) => !bayCorridors.some(([x0, x1]) => x > x0 && x < x1);
    for (let k = 0; k < 9; k++) {
      const draw = rand() < 0.6;
      const color = CAR_COLORS[Math.floor(rand() * CAR_COLORS.length)];
      if (!free(px + k * 3.2 + 1.6)) continue;
      M.box(C.marking, px + k * 3.2, 0.03, pz, 0.12, 0.02, 5);
      if (draw) car(M, px + k * 3.2 + 1.6, pz + 0.2, color);
    }
    if (free(px + 14)) {
      M.box(C.marking, px + 14.4, 0.03, pz - 2.5, 28.8, 0.02, 0.12);
      // Landscaping strip along the front of the office
      M.box(C.grass, px + 14, 0.04, pz + 5.2, 28, 0.06, 1.6);
    }
  });
  const roadX0 = yard.minX + 3;
  const roadX1 = yard.maxX - 3;
  for (const z of roadZs) {
    M.box(C.road, (roadX0 + roadX1) / 2, 0.025, z, roadX1 - roadX0, 0.03, 8);
    for (let x = roadX0 + 4; x < roadX1 - 4; x += 9)
      M.box(C.marking, x, 0.05, z, 4, 0.02, 0.2);
  }
  // Spine road west of the block, linking the service roads to the gate
  M.box(
    C.road,
    -W / 2 - 11,
    0.025,
    (roadZs[0] + roadZs[roadZs.length - 1]) / 2,
    8,
    0.03,
    roadZs[roadZs.length - 1] - roadZs[0] + 8,
  );
  // Fence: rails on the four sides (gap at the gate) and posts every 8 m
  const fx0 = yard.minX + 1.5;
  const fx1 = yard.maxX - 1.5;
  const fz0 = yard.minZ + 1.5;
  const fz1 = yard.maxZ - 1.5;
  const gateX = (-W / 2 - 11) | 0;
  const rail = (x0, z0, x1, z1) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const ang = Math.atan2(x1 - x0, z1 - z0);
    M.box(
      C.fence,
      (x0 + x1) / 2,
      1.5,
      (z0 + z1) / 2,
      0.06,
      0.08,
      len,
      0,
      ang,
      0,
    );
    M.box(
      C.fence,
      (x0 + x1) / 2,
      0.6,
      (z0 + z1) / 2,
      0.06,
      0.06,
      len,
      0,
      ang,
      0,
    );
    const n = Math.max(1, Math.round(len / 8));
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      M.box(
        C.fence,
        x0 + (x1 - x0) * t,
        0.9,
        z0 + (z1 - z0) * t,
        0.12,
        1.8,
        0.12,
      );
    }
  };
  rail(fx0, fz0, fx1, fz0);
  rail(fx0, fz0, fx0, fz1);
  rail(fx1, fz0, fx1, fz1);
  rail(fx0, fz1, gateX - 6, fz1);
  rail(gateX + 6, fz1, fx1, fz1);
  // Gatehouse and barrier at the gate
  M.box(C.wall, gateX + 7.5, 1.6, fz1 - 1, 3.2, 3.2, 3);
  M.box(C.blue, gateX + 7.5, 3.3, fz1 - 1, 3.5, 0.25, 3.3);
  M.box(C.safety, gateX + 3, 1.0, fz1 - 1, 5, 0.12, 0.12);
  // Lamp posts along the roads (heads are instanced lamps)
  for (const z of roadZs) {
    for (let x = roadX0 + 14; x < roadX1 - 8; x += 28) {
      const lz = z - 5;
      M.cyl(C.graphite, x, 3.2, lz, 0.07, 0.11, 6.4, 6);
      M.box(C.graphite, x, 6.45, lz + 0.3, 0.3, 0.1, 1.0);
      lampHeads.push([x, 6.3, lz + 0.7]);
    }
  }
  // Pad statics are drawn by padProps; here only the ground around the quay
  const statics = add(
    new Mesh(
      track(M.build()),
      mats.paint({ vertexColors: true, roughness: 0.6, metalness: 0.12 }),
    ),
  );
  statics.castShadow = true;
  statics.receiveShadow = true;
  statics.frustumCulled = false;

  // ---- dock trucks (dockFleet.js): instanced, shared with the factory floor --------
  const fleet = fleetBays.length
    ? createDockFleet({
        materials: mats,
        bays: fleetBays,
        now: performance.now(),
      })
    : null;
  if (fleet) for (const m of fleet.meshes) add(m);

  // ---- trees (instanced, one merged prototype) ----------------------------------------
  const treeM = new Mesher();
  treeM.cyl(C.trunk, 0, 1.2, 0, 0.18, 0.26, 2.4, 6);
  treeM.ell(C.leaf, 0, 3.6, 0, 1.7, 1.6, 1.7, 7, 5);
  treeM.ell(C.leafDark, 0.3, 4.9, 0.1, 1.2, 1.1, 1.2, 7, 5);
  const treeGeo = track(treeM.build());
  const treePts = [];
  const free = (x, z) =>
    !list.some(
      (b) =>
        Math.abs(x - b.x) < b.w / 2 + 6 && Math.abs(z - b.z) < b.d / 2 + 16,
    ) &&
    !pads.some(
      (p) =>
        Math.abs(x - p.rect.x) < 18 + (p.kind === "berth" ? 14 : 0) &&
        Math.abs(z - p.rect.z) < 18 + (p.kind === "berth" ? 14 : 0),
    ) &&
    !roadZs.some((rz) => Math.abs(z - rz) < 7) &&
    Math.abs(x - (-W / 2 - 11)) > 7;
  for (let tries = 0; tries < 400 && treePts.length < 36; tries++) {
    // Ring of trees just inside the fence, plus a few between buildings
    const edge = rand() < 0.75;
    let x = yard.minX + 6 + rand() * (yw - 12);
    let z = yard.minZ + 6 + rand() * (yd - 12);
    if (edge) {
      if (rand() < 0.5) x = rand() < 0.5 ? yard.minX + 5 : yard.maxX - 5;
      else z = rand() < 0.5 ? yard.minZ + 5 : yard.maxZ - 5;
    }
    if (free(x, z)) treePts.push([x, z, 0.8 + rand() * 0.6, rand() * 6.28]);
  }
  const trees = add(
    new InstancedMesh(
      treeGeo,
      mats.plastic({ vertexColors: true, roughness: 0.9 }),
      Math.max(1, treePts.length),
    ),
  );
  trees.count = treePts.length;
  trees.castShadow = true;
  trees.frustumCulled = false;
  treePts.forEach(([x, z, s, r], i) => {
    m4.compose(v3.set(x, 0, z), q0.setFromAxisAngle(P(0, 1, 0), r), P(s, s, s));
    trees.setMatrixAt(i, m4);
  });

  // ---- lamp heads (instanced, bloom) and status beacons -------------------------------
  const lampGeo = track(new BoxGeometry(0.5, 0.12, 0.9));
  const lampMat = mats.unlit();
  const lampMesh = add(
    new InstancedMesh(lampGeo, lampMat, Math.max(1, lampHeads.length)),
  );
  lampMesh.count = lampHeads.length;
  lampMesh.frustumCulled = false;
  lampMesh.userData.noAO = true;
  lampHeads.forEach(([x, y, z], i) => {
    lampMesh.setMatrixAt(i, m4.makeTranslation(x, y, z));
    lampMesh.setColorAt(i, c4.set(0xfff4d6).multiplyScalar(3));
  });

  const beaconGeo = track(new SphereGeometry(1, 12, 8));
  const beaconMat = mats.unlit();
  const beacons = add(new InstancedMesh(beaconGeo, beaconMat, list.length));
  beacons.frustumCulled = false;
  beacons.userData.noAO = true;
  beacons.instanceMatrix.setUsage(DynamicDrawUsage);
  const status = new Map(); // site id -> { down, live } from the view
  const writeBeacons = (now) => {
    list.forEach((b, i) => {
      const s = status.get(b.id);
      const down = s?.down > 0;
      // Pulse only while something is down (reduced motion: steady)
      const pulse = down && !reduced ? 1 + 0.18 * Math.sin(now / 260) : 1;
      const r = (down ? 1.15 : 0.9) * pulse;
      m4.compose(
        v3.set(mast[i].x, mast[i].y + 3.6, mast[i].z),
        q0.identity(),
        P(r, r, r),
      );
      beacons.setMatrixAt(i, m4);
    });
    beacons.instanceMatrix.needsUpdate = true;
  };
  const writeBeaconColors = () => {
    list.forEach((b, i) => {
      const s = status.get(b.id);
      const key = !s ? "stIdle" : s.down > 0 ? "stDown" : "stRunning";
      const gain = !s ? 1.2 : s.down > 0 ? BEACON_GAIN : LAMP_GAIN[0] * 0.8;
      beacons.setColorAt(i, c4.copy(bridge.colors[key]).multiplyScalar(gain));
    });
    if (beacons.instanceColor) beacons.instanceColor.needsUpdate = true;
  };

  // ---- pick proxies (invisible, one box per building) ----------------------------------
  const proxyGeo = track(new BoxGeometry(1, 1, 1));
  const proxyMat = track(new MeshBasicMaterial({ visible: false }));
  const proxy = add(new InstancedMesh(proxyGeo, proxyMat, list.length));
  proxy.frustumCulled = false;
  list.forEach((b, i) => {
    // Hall + office + stacks: a box a little taller than the walls
    m4.compose(
      v3.set(b.x, (b.tall + 1) / 2, b.z + 2),
      q0.identity(),
      P(b.w + 2, b.tall + 1, b.d + 8),
    );
    proxy.setMatrixAt(i, m4);
  });
  proxy.instanceMatrix.needsUpdate = true;

  // ---- AO decals (Medium / Low, where GTAO is off) ----------------------------------------
  const aoDecals = createFootprintDecals({
    texture: textures.soft("square"),
    capacity: list.length,
    opacity: 0.45,
    y: 0.04,
  });
  list.forEach((b, i) =>
    aoDecals.write(i, b.x, b.z + 1, b.w * 1.18, b.d * 1.3),
  );
  aoDecals.commit(list.length);
  group.add(aoDecals.mesh);
  meshes.push(aoDecals.mesh);

  // ---- outlines: selected and hovered building --------------------------------------------
  // Two instanced rings (floor frame + roof edge), never a tint of the body
  const mkRing = () => {
    const mat = track(
      new MeshBasicMaterial({ transparent: true, depthWrite: false }),
    );
    const mesh = add(new InstancedMesh(proxyGeo, mat, 8));
    mesh.userData.noAO = true;
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = 3;
    return { mesh, mat };
  };
  const sel = mkRing();
  const hov = mkRing();
  function placeRing(ring, b) {
    const pad = 2.2;
    const gw = b.w + pad * 2;
    const gd = b.d + pad * 2;
    const t = 0.7;
    const put = (i, w, h, d, x, y, z) =>
      ring.mesh.setMatrixAt(i, m4.compose(v3.set(x, y, z), q0, P(w, h, d)));
    put(0, gw, 0.05, t, b.x, 0.07, b.z - gd / 2);
    put(1, gw, 0.05, t, b.x, 0.07, b.z + gd / 2 + 8);
    put(2, t, 0.05, gd + 8, b.x - gw / 2, 0.07, b.z + 4);
    put(3, t, 0.05, gd + 8, b.x + gw / 2, 0.07, b.z + 4);
    const rt = 0.6;
    const y = b.h + 0.55;
    put(4, b.w + 0.6, 0.35, rt, b.x, y, b.z - b.d / 2);
    put(5, b.w + 0.6, 0.35, rt, b.x, y, b.z + b.d / 2);
    put(6, rt, 0.35, b.d, b.x - b.w / 2, y, b.z);
    put(7, rt, 0.35, b.d, b.x + b.w / 2, y, b.z);
    ring.mesh.instanceMatrix.needsUpdate = true;
  }
  let selectedId = null;
  let hoverId = null;

  // ---- colours -----------------------------------------------------------------------------
  function applyTheme() {
    sel.mat.color.set(STUDIO.blue);
    hov.mat.color.set(0x9cc2e8);
    hov.mat.opacity = 0.55;
    writeBeaconColors();
    padProps?.applyTheme();
  }
  applyTheme();

  // ---- bounds (shadow fit) -------------------------------------------------------------------
  const bounds = {
    minX: yard.minX,
    maxX: yard.maxX + (berth ? SLIDE_MARGIN : 0),
    minZ: yard.minZ - (apron ? SLIDE_MARGIN : 0),
    maxZ: yard.maxZ,
    maxY: 20,
  };

  // ---- labels ----------------------------------------------------------------------------------
  // Anchors only: the elements (name + short kind) belong to the view. At most
  // one per building plus the quay and the apron (<= 8 for the biggest city).
  function labelNodes() {
    const out = list.map((b) => ({
      id: b.id,
      kind: "building",
      anchor: new Vector3(b.x, b.tall + 6, b.z + b.d * 0.18),
      prio: 3,
    }));
    for (const p of pads) {
      out.push({
        id: p.id,
        kind: "pad",
        anchor: new Vector3(p.rect.x, 3, p.rect.z),
        prio: 1,
      });
    }
    return out;
  }

  const homeCentre = {
    x: (yard.minX + yard.maxX) / 2,
    z: (yard.minZ + yard.maxZ) / 2,
  };

  return {
    group,
    bounds,
    kind: "campus",
    buildings: list,
    setQualityTier(tier) {
      // GTAO exists only on High: Medium and Low get the AO decals
      aoDecals.mesh.visible = tier === "medium" || tier === "low";
      if (tier) padProps?.setTier(tier);
      trees.castShadow = tier === "high";
    },
    applyTheme,
    // Per-building live status from the view: { siteId: { down } }
    setStatus(map) {
      status.clear();
      for (const [id, s] of Object.entries(map || {})) status.set(id, s);
      writeBeaconColors();
      writeBeacons(performance.now());
    },
    // Shipments loading at the city's plants: the ship / plane on the pads
    setPadLoading: (loading, animate) =>
      padProps?.setLoading(loading, performance.now(), animate),
    labelNodes,
    find: (id) => byId.get(id) || null,
    // Nearest building under the ray -> its site id
    pick(raycaster) {
      const hit = raycaster.intersectObject(proxy, false)[0];
      return hit ? list[hit.instanceId]?.id || null : null;
    },
    // Camera framing: the whole campus ('campus') or one building
    getFocus(id) {
      if (id === "campus") {
        return {
          center: homeCentre,
          // The yard (buildings, quay, apron); the ship's run-in beyond it is
          // not part of the framing
          w: yard.maxX - yard.minX,
          d: yard.maxZ - yard.minZ,
          size: Math.max(yard.maxX - yard.minX, yard.maxZ - yard.minZ),
        };
      }
      const b = byId.get(id);
      return b
        ? { center: { x: b.x, z: b.z }, size: Math.max(b.w, b.d) }
        : null;
    },
    // Selected building (null clears)
    highlight(id) {
      selectedId = byId.has(id) ? id : null;
      sel.mesh.visible = !!selectedId;
      if (selectedId) placeRing(sel, byId.get(selectedId));
      this.update(performance.now());
    },
    hoverNode(id) {
      hoverId = byId.has(id) && id !== selectedId ? id : null;
      hov.mesh.visible = !!hoverId;
      if (hoverId) placeRing(hov, byId.get(hoverId));
    },
    update(now = performance.now()) {
      padProps?.update(now);
      fleet?.update(now);
      if (selectedId) {
        sel.mat.opacity = reduced
          ? 0.85
          : 0.65 + 0.35 * Math.sin((now / OUTLINE_PULSE_MS) * Math.PI * 2);
      }
      if (status.size) writeBeacons(now);
    },
    // Screen anchor of a building (DEV: a real mouse can hit it)
    nodePosition(id, target) {
      const b = byId.get(id);
      return b ? target.set(b.x, b.h * 0.6, b.z + b.d / 2) : null;
    },
    stats() {
      let drawCalls = 0;
      group.traverse((o) => {
        if (o.isMesh && o.visible && o.material?.visible !== false) {
          if (!o.isInstancedMesh || o.count > 0) drawCalls++;
        }
      });
      return {
        buildings: list.length,
        drawCalls,
        staticTriangles: statics.geometry.attributes.position.count / 3,
        trees: treePts.length,
        pads: pads.map((p) => p.kind),
        padDebug: padProps?.debug() || [],
      };
    },
    padDebug: () => padProps?.debug() || [],
    // DEV: dock fleet timeline / force a visit now (bay id or "inbound" | "outbound")
    dockDebug: (now = performance.now()) => fleet?.debug(now) ?? null,
    dockCall: (what, now = performance.now()) => fleet?.debugCall(what, now),
    dockSeek: (id, s, now = performance.now()) => fleet?.debugSeek(id, s, now),
    dispose() {
      padProps?.dispose();
      fleet?.dispose();
      aoDecals.dispose();
      mats.dispose();
      textures.dispose();
      for (const d of disposables) d.dispose();
      for (const m of [trees, lampMesh, beacons, proxy, sel.mesh, hov.mesh])
        m.dispose();
      group.removeFromParent();
      group.clear();
    },
  };
}
