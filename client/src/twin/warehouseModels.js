import {
  BoxGeometry,
  Color,
  CylinderGeometry,
  Euler,
  Matrix4,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  Vector3,
} from "three";
import { mergeColoured, roundedBox } from "./protoKit.js";
import { STUDIO } from "./studioPalette.js";

// Procedural models of the warehouse floor. Each builder returns ONE merged
// BufferGeometry with a per-vertex `color` attribute (use with a material that
// has vertexColors: true), built through protoKit's mergeColoured. No DOM, no
// GPU: the geometries only exist on the GPU once a prototype mesh draws them.
//
// Conventions: metres, origin on the floor. Vehicles, workers and trucks face
// local +Z (a heading `h` rotates +Z toward +X by `h`, like liveActors does).
// Racks and docks are modelled centred on their footprint.

// ---- dimensions shared with the scene ---------------------------------------------
// Rack bay: 1.1 m deep (x), 1.6 m tall, 2.4 m long (z)
export const BAY = { x: 1.1, y: 1.6, z: 2.4 };
// Dock house: 3.2 m wide, 3.4 m tall, 1.6 m deep; its floor sill is at the
// height of a trailer bed so the leveler bridges the two
export const DOCK_BOX = { x: 3.2, y: 3.4, z: 1.6, sill: 1.0 };
export const TRAILER_BED = 1.0;
// Pallet slots of a bay: [z, deck top y] (two pallets per level, two levels)
export const SLOTS = [
  [-0.58, 0.22],
  [0.58, 0.22],
  [-0.58, 0.94],
  [0.58, 0.94],
];

// ---- palettes (sRGB hex) ------------------------------------------------------------
const C = {
  graphite: STUDIO.graphite,
  dark: 0x1b1d21,
  rubber: 0x1b1d21,
  hub: 0x9aa3ad,
  steel: STUDIO.steel,
  safety: STUDIO.safety,
  wood: 0xb98d5a,
  woodDark: 0x9a7448,
  tape: 0xe9dfc9,
  label: 0xf3f4f6,
  skin: 0xd6a384,
  white: 0xf2f3f4,
};
const RACK_PAL = {
  upright: STUDIO.rackUpright,
  beam: STUDIO.rackBeam,
  deck: 0x8d97a3,
  brace: 0x56708c,
  plate: 0x6b7480,
  hole: 0x232d3a,
  tag: C.graphite,
};
// Filler racks (no SKU) are the same bay in muted greys, so they recede
const FILLER_PAL = {
  upright: 0x7f8996,
  beam: 0xb4bac2,
  deck: 0x9aa2ad,
  brace: 0x8f98a3,
  plate: 0x6b7480,
  hole: 0x5c6571,
  tag: 0x6b7480,
};

// ---- part collector ---------------------------------------------------------------------
const UNIT = new BoxGeometry(1, 1, 1);
const PLANE = new PlaneGeometry(1, 1);
const _p = new Vector3();
const _s = new Vector3();
const _q = new Quaternion();
const _e = new Euler();
const compose = (x, y, z, sx, sy, sz, rx = 0, ry = 0, rz = 0) =>
  new Matrix4().compose(
    _p.set(x, y, z),
    _q.setFromEuler(_e.set(rx, ry, rz)),
    _s.set(sx, sy, sz),
  );

// colour * k (clamped), as a hex number: small tonal variation per part
export const shade = (hex, k) => new Color(hex).multiplyScalar(k).getHex();

export class Parts {
  constructor() {
    this.list = [];
    this.rounded = new Map();
  }
  // Centre-based box; rotations in radians (XYZ order)
  box(color, x, y, z, w, h, d, rx, ry, rz) {
    this.list.push({
      geometry: UNIT,
      color,
      matrix: compose(x, y, z, w, h, d, rx, ry, rz),
    });
    return this;
  }
  // Box with softened edges (hand-picked radius, cached by size)
  round(color, x, y, z, w, h, d, r = 0.05) {
    const key = `${w}|${h}|${d}|${r}`;
    let g = this.rounded.get(key);
    if (!g) {
      g = roundedBox(w, h, d, r, 1);
      this.rounded.set(key, g);
    }
    this.list.push({ geometry: g, color, matrix: compose(x, y, z, 1, 1, 1) });
    return this;
  }
  // Flat quad facing +Z (ry turns it toward +/-X, rx = -PI/2 lays it face up)
  quad(color, x, y, z, w, h, ry = 0, rx = 0) {
    this.list.push({
      geometry: PLANE,
      color,
      matrix: compose(x, y, z, w, h, 1, rx, ry, 0),
    });
    return this;
  }
  // Cylinder along Y (rotate to lay it down): radius top/bottom, height
  cyl(color, x, y, z, rt, rb, h, seg = 10, rx = 0, ry = 0, rz = 0) {
    this.list.push({
      geometry: new CylinderGeometry(rt, rb, h, seg, 1),
      color,
      matrix: compose(x, y, z, 1, 1, 1, rx, ry, rz),
    });
    return this;
  }
  // A wheel whose axle is along X: dark tyre + lighter hub
  wheel(x, y, z, r, w, seg = 12) {
    const side = Math.sign(x) || 1;
    this.cyl(C.rubber, x, y, z, r, r, w, seg, 0, 0, Math.PI / 2);
    this.cyl(
      C.hub,
      x + side * (w / 2 + 0.002),
      y,
      z,
      r * 0.55,
      r * 0.55,
      0.02,
      Math.max(8, seg - 4),
      0,
      0,
      Math.PI / 2,
    );
    return this;
  }
  // Upper hemisphere (domes, hard hats)
  dome(color, x, y, z, r, seg = 10, rings = 4) {
    this.list.push({
      geometry: new SphereGeometry(
        r,
        seg,
        rings,
        0,
        Math.PI * 2,
        0,
        Math.PI / 2,
      ),
      color,
      matrix: compose(x, y, z, 1, 1, 1),
    });
    return this;
  }
  ball(color, x, y, z, r, seg = 10, rings = 8) {
    this.list.push({
      geometry: new SphereGeometry(r, seg, rings),
      color,
      matrix: compose(x, y, z, 1, 1, 1),
    });
    return this;
  }
  // Any shared geometry placed with a free scale (ellipsoids, tapered limbs)
  shape(geometry, color, x, y, z, sx, sy, sz, rx = 0, ry = 0, rz = 0) {
    this.list.push({
      geometry,
      color,
      matrix: compose(x, y, z, sx, sy, sz, rx, ry, rz),
    });
    return this;
  }
  build() {
    const g = mergeColoured(this.list);
    for (const r of this.rounded.values()) r.dispose();
    this.list = [];
    this.rounded.clear();
    return g;
  }
}

// Tiny deterministic generator: models look the same on every entry
export const rng = (seed) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};

// ---- rack bay -----------------------------------------------------------------------------
// 4 uprights (C channel + punched slots), orange step beams, wire-mesh decks,
// two braced end frames, base plates with anchor bolts, yellow column guards and
// a tag holder on each end (the status lamp is a separate instance, see
// warehouseScene). ~860 triangles.
export function buildBay(muted = false) {
  const pal = muted ? FILLER_PAL : RACK_PAL;
  const P = new Parts();
  const ux = 0.5; // upright x (depth direction)
  const uz = 1.15; // upright z (length direction)
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const x = sx * ux;
      const z = sz * uz;
      // C channel: a web on the outer face and two flanges
      P.box(pal.upright, x + sx * 0.02, 0.8, z, 0.03, 1.6, 0.08);
      P.box(pal.upright, x - sx * 0.005, 0.8, z - 0.03, 0.06, 1.6, 0.02);
      P.box(pal.upright, x - sx * 0.005, 0.8, z + 0.03, 0.06, 1.6, 0.02);
      // Punched slots on the aisle face (flat dark quads, 2 triangles each)
      for (let i = 0; i < 5; i++) {
        P.quad(
          pal.hole,
          x + sx * 0.0355,
          0.3 + i * 0.28,
          z,
          0.02,
          0.05,
          sx * (Math.PI / 2),
        );
      }
      // Base plate + anchor bolt
      P.box(pal.plate, x, 0.006, z, 0.17, 0.012, 0.15);
      P.box(pal.plate, x + sx * 0.05, 0.02, z, 0.025, 0.02, 0.025);
      // Column guard: yellow wrap on the aisle side with a black band
      P.box(C.safety, x + sx * 0.055, 0.21, z, 0.03, 0.42, 0.16);
      P.box(C.safety, x + sx * 0.02, 0.21, z - sz * 0.085, 0.09, 0.42, 0.02);
      P.box(C.dark, x + sx * 0.057, 0.34, z, 0.034, 0.06, 0.162);
    }
  }
  // Beams: a box beam with a lip, front and back, under each deck + a top tie
  for (const y of [0.16, 0.88]) {
    for (const sx of [-1, 1]) {
      P.box(pal.beam, sx * ux, y, 0, 0.05, 0.1, 2.3);
      P.box(pal.beam, sx * (ux - 0.03), y + 0.055, 0, 0.04, 0.02, 2.3);
    }
  }
  for (const sx of [-1, 1]) P.box(pal.beam, sx * ux, 1.54, 0, 0.05, 0.08, 2.3);
  // Decks: a steel panel and four wire rails on top
  for (const top of [0.22, 0.94]) {
    P.box(pal.deck, 0, top - 0.012, 0, 0.9, 0.016, 2.28);
    for (let i = 0; i < 4; i++) {
      P.box(pal.deck, -0.33 + i * 0.22, top - 0.002, 0, 0.012, 0.012, 2.28);
    }
  }
  // End frames: horizontals and two diagonals between uprights
  const span = 2 * ux - 0.08;
  const rise = 0.45;
  const diag = Math.hypot(span, rise);
  const ang = Math.atan2(rise, span);
  for (const sz of [-1, 1]) {
    const z = sz * uz;
    for (const y of [0.3, 0.75, 1.2])
      P.box(pal.brace, 0, y, z, span, 0.035, 0.03);
    P.box(pal.brace, 0, 0.525, z, diag, 0.035, 0.03, 0, 0, ang);
    P.box(pal.brace, 0, 0.975, z, diag, 0.035, 0.03, 0, 0, -ang);
    // Tag holder on the end frame's top panel (the lamp sits on it)
    P.box(pal.tag, 0, 1.4, sz * (uz + 0.04), 0.34, 0.26, 0.03);
  }
  return P.build();
}

// ---- pallet + cartons ------------------------------------------------------------------------
// One pallet (0.9 x 0.12 x 1.0, ~200 triangles) carrying `layers` layers of 2x2
// cartons; `onlyBack` fills only the first row of the first layer (the "few
// left" variant). ~30 triangles per carton.
export function buildLoad({
  layers = 2,
  onlyBack = false,
  carton = STUDIO.box,
  wood = C.wood,
  seed = 11,
} = {}) {
  const P = new Parts();
  const r = rng(seed);
  const dark = shade(wood, 0.85);
  // Top deck boards, bottom boards and nine blocks
  for (let i = 0; i < 5; i++)
    P.box(wood, 0, 0.11, -0.43 + i * 0.215, 0.9, 0.02, 0.14);
  for (let i = 0; i < 3; i++)
    P.box(dark, 0, 0.01, -0.43 + i * 0.43, 0.9, 0.02, 0.1);
  for (let ix = -1; ix <= 1; ix++) {
    for (let iz = -1; iz <= 1; iz++) {
      P.box(dark, ix * 0.4, 0.06, iz * 0.43, 0.1, 0.08, 0.1);
    }
  }
  // Cartons: slightly irregular offsets and tones so a stack does not look cloned
  const cy = 0.26;
  for (let layer = 0; layer < layers; layer++) {
    for (const ix of [-1, 1]) {
      for (const iz of [-1, 1]) {
        if (onlyBack && (layer > 0 || iz > 0 || (ix > 0 && r() < 0.5)))
          continue;
        const x = ix * 0.225 + (r() - 0.5) * 0.012;
        const z = iz * 0.245 + (r() - 0.5) * 0.012;
        const y = 0.12 + cy * layer + cy / 2;
        const col = shade(carton, 0.9 + r() * 0.16);
        P.box(col, x, y, z, 0.44, cy, 0.48);
        P.quad(C.tape, x, y + cy / 2 + 0.002, z, 0.06, 0.48, 0, -Math.PI / 2);
        // Shipping label on the outward face
        P.quad(C.label, x + ix * 0.2205, y, z, 0.2, 0.12, ix * (Math.PI / 2));
      }
    }
  }
  return P.build();
}

// ---- dock house -------------------------------------------------------------------------------
// Faces local +Z (the truck side). The body carries the dock kind's colour (blue
// inbound, steel outbound: the legend meaning); the opening, roll-up door,
// frame, bumpers and bollards are neutral. ~420 triangles.
export function buildDock(bodyColor, { open: through = false } = {}) {
  const P = new Parts();
  const { x: W, y: H, z: D, sill } = DOCK_BOX;
  const open = 2.5; // opening width
  const top = 3.0; // opening top
  const pier = (W - open) / 2;
  P.box(bodyColor, 0, sill / 2, 0, W, sill, D); // sill block
  P.box(bodyColor, 0, (top + H) / 2, 0, W, H - top, D); // header
  for (const sx of [-1, 1]) {
    P.box(
      bodyColor,
      sx * (open / 2 + pier / 2),
      (sill + top) / 2,
      0,
      pier,
      top - sill,
      D,
    );
  }
  // Interior behind the opening (a dark grey wall just inside the door, so the
  // opening reads as a door and not a hole)
  // (`through`: the factory floor drives pallets through the opening, so the
  // wall stays out and the trailer's interior shows)
  if (!through)
    P.box(0x3b434e, 0, (sill + top) / 2, 0.2, open, top - sill, 0.05);
  // Door frame trim and rails
  const fz = D / 2 + 0.01;
  for (const sx of [-1, 1])
    P.box(
      C.graphite,
      sx * (open / 2 + 0.03),
      (sill + top) / 2,
      fz,
      0.07,
      top - sill,
      0.05,
    );
  P.box(C.graphite, 0, top + 0.03, fz, open + 0.14, 0.07, 0.05);
  // Roll-up door, mostly raised: four slats under the header
  for (let i = 0; i < 4; i++)
    P.box(
      0xc9ced5,
      0,
      top - 0.09 - i * 0.17,
      D / 2 - 0.3,
      open - 0.04,
      0.16,
      0.04,
    );
  // Rubber bumpers either side of the leveler, below the sill
  for (const sx of [-1, 1])
    P.box(C.rubber, sx * 1.0, 0.62, D / 2 + 0.08, 0.3, 0.5, 0.16);
  // Number plate on the header
  P.box(C.white, 0, (top + H) / 2, D / 2 + 0.012, 0.6, 0.22, 0.02);
  // Yellow bollards with a black band, either side
  for (const sx of [-1, 1]) {
    P.cyl(C.safety, sx * 1.78, 0.45, D / 2 + 0.15, 0.09, 0.09, 0.9, 8);
    P.cyl(C.dark, sx * 1.78, 0.62, D / 2 + 0.15, 0.092, 0.092, 0.14, 8);
  }
  return P.build();
}

// ---- walls --------------------------------------------------------------------------------------
// A 3 m wall panel (ribbed both faces, kick plate, coping) and a post. The
// scene instances them along the four sides.
export const WALL = { len: 3, h: 1.2, t: 0.3, postH: 1.4, postW: 0.36 };
export function buildWallPanel() {
  const P = new Parts();
  const { len, h, t } = WALL;
  P.box(0x8f98a3, 0, 0.06, 0, len, 0.12, t); // kick plate
  P.box(STUDIO.wall, 0, (0.12 + h - 0.1) / 2, 0, len, h - 0.22, t - 0.04);
  P.box(0xb9bec5, 0, h - 0.05, 0, len, 0.1, t + 0.02); // coping
  const rib = shade(STUDIO.wall, 0.94);
  for (const sz of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      P.box(
        rib,
        -len / 2 + (i + 0.5) * (len / 4),
        (0.12 + h - 0.1) / 2,
        sz * (t / 2 - 0.015),
        0.07,
        h - 0.22,
        0.02,
      );
    }
  }
  return P.build();
}
export function buildWallPost() {
  const P = new Parts();
  const { postH, postW } = WALL;
  P.box(0x6d7782, 0, postH / 2, 0, postW, postH, postW);
  P.box(0x8f98a3, 0, postH + 0.02, 0, postW + 0.06, 0.04, postW + 0.06);
  P.box(C.safety, 0, 0.35, 0, postW + 0.01, 0.12, postW + 0.01); // hazard band
  return P.build();
}

// ---- hazard / marking geometry with UVs ------------------------------------------------------------
// protoKit's hazard texture repeats every `tile` metres when the UVs are in
// metres / tile. These two keep position, normal and uv (mergeColoured would
// drop the uv), so they are merged by the scene with mergeGeometries directly.
export function hazardBox(w, h, d, tile = 1.2) {
  const g = new BoxGeometry(w, h, d).toNonIndexed();
  const pos = g.attributes.position;
  const nor = g.attributes.normal;
  const uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const ax = Math.abs(nor.getX(i));
    const ay = Math.abs(nor.getY(i));
    // Project along the dominant normal so stripes keep one scale on every face
    if (ay >= ax && ay >= Math.abs(nor.getZ(i))) {
      uv.setXY(i, pos.getX(i) / tile, pos.getZ(i) / tile);
    } else if (ax >= Math.abs(nor.getZ(i))) {
      uv.setXY(i, pos.getZ(i) / tile, pos.getY(i) / tile);
    } else {
      uv.setXY(i, pos.getX(i) / tile, pos.getY(i) / tile);
    }
  }
  return g;
}
export function hazardPlane(w, d, tile = 1.2) {
  const g = new PlaneGeometry(w, d);
  g.rotateX(-Math.PI / 2);
  const pos = g.attributes.position;
  const uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i) / tile, pos.getZ(i) / tile);
  }
  return g;
}
// A floor strip whose V runs along its length (for the dashed lane texture:
// one texture period = `period` metres)
export function laneStrip(width, length, period = 1.6) {
  const g = new PlaneGeometry(width, length);
  g.rotateX(-Math.PI / 2);
  const pos = g.attributes.position;
  const uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, uv.getX(i), pos.getZ(i) / period);
  }
  return g;
}

// ---- outline frame -------------------------------------------------------------------------------------
// The 12 edges of a box as thin bars: the hover / flash halo of a rack bay
export function buildHalo(w, h, d, t = 0.05) {
  const P = new Parts();
  const y0 = h / 2;
  for (const sy of [-1, 1]) {
    for (const sz of [-1, 1])
      P.box(0xffffff, 0, y0 + (sy * h) / 2, (sz * d) / 2, w + t, t, t);
    for (const sx of [-1, 1])
      P.box(0xffffff, (sx * w) / 2, y0 + (sy * h) / 2, 0, t, t, d + t);
  }
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1])
      P.box(0xffffff, (sx * w) / 2, y0, (sz * d) / 2, t, h, t);
  }
  return P.build();
}

// ---- vehicles --------------------------------------------------------------------------------------------
// Forklift: chassis, counterweight, overhead guard, seat, mast with carriage and
// forks, four wheels. Lamps (beacon, tail, work lights) are separate instances,
// see FORKLIFT_LAMPS. ~1000 triangles.
export function buildForklift() {
  const P = new Parts();
  const Y = C.safety;
  P.round(Y, 0, 0.42, -0.2, 1.1, 0.5, 1.9, 0.05); // chassis
  P.round(Y, 0, 0.64, -1.0, 1.1, 0.62, 0.5, 0.08); // counterweight
  P.round(Y, 0, 0.82, 0.38, 0.9, 0.3, 0.5, 0.04); // dash cover
  P.box(C.graphite, 0, 0.82, -0.45, 0.5, 0.1, 0.45); // seat
  P.box(C.graphite, 0, 1.08, -0.68, 0.5, 0.45, 0.08); // seat back
  P.box(C.graphite, 0, 1.08, 0.22, 0.05, 0.4, 0.05, 0.5); // steering column
  P.cyl(C.graphite, 0, 1.26, 0.13, 0.14, 0.14, 0.02, 10, 0.5);
  // Overhead guard: four posts, a roof and bars
  for (const x of [-0.5, 0.5]) {
    P.box(C.graphite, x, 1.45, 0.4, 0.05, 1.1, 0.05);
    P.box(C.graphite, x, 1.45, -0.85, 0.05, 1.1, 0.05);
  }
  P.box(C.graphite, 0, 2.02, -0.22, 1.1, 0.04, 1.4);
  for (let i = 0; i < 4; i++)
    P.box(C.steel, -0.4 + i * 0.267, 2.05, -0.22, 0.03, 0.03, 1.4);
  P.cyl(C.graphite, 0.35, 2.09, -0.7, 0.05, 0.06, 0.06, 8); // beacon base
  // Mast: two rails, cross members, carriage and a load backrest
  for (const x of [-0.3, 0.3]) P.box(C.graphite, x, 1.0, 0.95, 0.07, 2.0, 0.1);
  for (const y of [0.3, 1.0, 1.9])
    P.box(C.graphite, 0, y, 0.95, 0.6, 0.06, 0.08);
  P.box(C.steel, 0, 0.55, 1.03, 0.82, 0.4, 0.05); // carriage
  P.box(C.graphite, 0, 0.98, 1.06, 0.84, 0.03, 0.03); // backrest frame
  for (let i = -1; i <= 1; i++)
    P.box(C.graphite, i * 0.3, 0.8, 1.06, 0.03, 0.4, 0.03);
  for (const x of [-0.3, 0.3]) {
    P.box(C.steel, x, 0.3, 1.07, 0.11, 0.5, 0.05); // fork heel
    P.box(C.steel, x, 0.06, 1.55, 0.11, 0.05, 0.95); // tine
  }
  // Wheels: larger drive wheels in front, smaller steer wheels behind
  for (const x of [-0.55, 0.55]) P.wheel(x, 0.3, 0.35, 0.3, 0.2);
  for (const x of [-0.5, 0.5]) P.wheel(x, 0.24, -0.85, 0.24, 0.16);
  return P.build();
}
// [local x, y, z, w, h, d, rgb hex, gain, blink]
export const FORKLIFT_LAMPS = [
  [0.35, 2.16, -0.7, 0.1, 0.1, 0.1, 0xffb020, 6, true], // beacon
  [-0.4, 0.72, -1.26, 0.14, 0.08, 0.03, 0xff3b30, 3.5, false], // tail
  [0.4, 0.72, -1.26, 0.14, 0.08, 0.03, 0xff3b30, 3.5, false],
  [-0.35, 1.94, 0.47, 0.12, 0.04, 0.03, 0xfff1d0, 3.5, false], // work lights
  [0.35, 1.94, 0.47, 0.12, 0.04, 0.03, 0xfff1d0, 3.5, false],
];

// AGV: blue body, deck with a lift pad, bumpers, lidar dome, wheels. Light
// strips are lamp instances, see AGV_LAMPS. ~650 triangles.
export function buildAgv() {
  const P = new Parts();
  P.round(STUDIO.blue, 0, 0.27, 0, 0.95, 0.3, 1.6, 0.06);
  P.box(C.graphite, 0, 0.1, 0, 0.9, 0.05, 1.5); // skirt
  P.box(C.steel, 0, 0.43, 0, 1.0, 0.03, 1.5); // deck
  P.cyl(C.graphite, 0, 0.452, -0.2, 0.28, 0.28, 0.025, 16); // lift pad
  P.round(C.graphite, 0, 0.2, 0.86, 0.95, 0.09, 0.1, 0.03); // bumpers
  P.round(C.graphite, 0, 0.2, -0.86, 0.95, 0.09, 0.1, 0.03);
  // Lidar: post, housing and dome
  P.box(C.graphite, 0.3, 0.52, 0.7, 0.1, 0.18, 0.1);
  P.cyl(C.graphite, 0.3, 0.63, 0.7, 0.07, 0.07, 0.05, 10);
  P.dome(0x7d8794, 0.3, 0.655, 0.7, 0.06, 10, 3);
  for (const x of [-0.44, 0.44])
    for (const z of [-0.5, 0.5]) P.wheel(x, 0.09, z, 0.09, 0.08, 8);
  return P.build();
}
export const AGV_LAMPS = [
  [-0.485, 0.27, 0, 0.03, 0.04, 1.1, 0x66d4ff, 3, false], // side strips
  [0.485, 0.27, 0, 0.03, 0.04, 1.1, 0x66d4ff, 3, false],
  [-0.3, 0.22, 0.915, 0.12, 0.05, 0.02, 0xfff1d0, 3.5, false], // headlights
  [0.3, 0.22, 0.915, 0.12, 0.05, 0.02, 0xfff1d0, 3.5, false],
];

// Truck dimensions (a tractor + a box trailer; local origin = trailer rear
// centre on the floor, the truck extends toward +Z)
export const TRUCK = {
  w: 2.6,
  trailerL: 8,
  cabL: 2.3,
  gap: 0.12,
  trailerTop: 3.4,
};
export const TRUCK_LENGTH = TRUCK.trailerL + TRUCK.gap + TRUCK.cabL;

// Truck: box trailer (ribbed sides, rear doors, chassis, landing gear, ICC bar),
// cab with grille, bumper, mirrors, exhausts, and 6 wheels. The windows are a
// separate glass geometry, lamps are instances (see TRUCK_LAMPS). `body` is the
// trailer colour: blue for an inbound dock, steel for an outbound one.
// ~1900 triangles.
export function buildTruck(body, { open = false } = {}) {
  const P = new Parts();
  const light = shade(body, 1.08);
  const bed = TRAILER_BED - 0.05;
  const h = TRUCK.trailerTop - bed;
  const L = TRUCK.trailerL;
  if (open) {
    // Cutaway trailer (the factory and campus trucks carry visible cargo):
    // a floor deck, 1 m side boards with ribs, a full-height headboard and no
    // roof or rear doors, so the pallets in it read from above
    const sideH = 1.0;
    P.box(shade(body, 0.8), 0, bed, L / 2, TRUCK.w, 0.1, L); // deck, top at 1.0 m
    P.box(body, 0, bed + h / 2, L - 0.05, TRUCK.w, h, 0.1); // headboard
    P.box(
      light,
      0,
      TRUCK.trailerTop + 0.02,
      L - 0.05,
      TRUCK.w - 0.1,
      0.05,
      0.14,
    );
    for (const sx of [-1, 1]) {
      P.box(
        body,
        sx * (TRUCK.w / 2 - 0.04),
        bed + 0.05 + sideH / 2,
        L / 2,
        0.08,
        sideH,
        L,
      ); // board
      P.box(
        light,
        sx * (TRUCK.w / 2 - 0.04),
        bed + 0.05 + sideH + 0.03,
        L / 2,
        0.12,
        0.06,
        L,
      ); // top rail
      for (let i = 0; i < 9; i++)
        P.box(
          light,
          sx * (TRUCK.w / 2 + 0.01),
          bed + 0.05 + sideH / 2,
          0.35 + i * 0.85,
          0.04,
          sideH - 0.1,
          0.1,
        );
      // Rear gate hinged open: a short board folded back along the side
      P.box(
        shade(body, 0.94),
        sx * (TRUCK.w / 2 - 0.04),
        bed + 0.05 + sideH / 2,
        -0.02,
        0.08,
        sideH,
        0.05,
      );
    }
  } else {
    P.box(body, 0, bed + h / 2, L / 2, TRUCK.w, h, L); // box
    P.box(
      light,
      0,
      TRUCK.trailerTop + 0.02,
      L / 2,
      TRUCK.w - 0.1,
      0.05,
      L - 0.1,
    ); // roof
    for (const sx of [-1, 1]) {
      for (let i = 0; i < 9; i++)
        P.box(
          light,
          sx * (TRUCK.w / 2 + 0.015),
          bed + h / 2,
          0.7 + i * 0.8,
          0.04,
          h - 0.2,
          0.1,
        );
    }
    // Rear doors with locking bars and hinges
    for (const sx of [-1, 1]) {
      P.box(
        shade(body, 0.94),
        sx * 0.64,
        bed + h / 2,
        -0.02,
        1.24,
        h - 0.1,
        0.04,
      );
      P.cyl(C.steel, sx * 0.36, bed + h / 2, -0.06, 0.018, 0.018, h - 0.2, 6);
      P.box(C.graphite, sx * 1.26, bed + h / 2, -0.02, 0.05, h - 0.1, 0.05);
    }
  }
  // Chassis: rails, cross members, ICC bumper, landing gear
  for (const sx of [-1, 1])
    P.box(C.graphite, sx * 0.8, 0.78, 5.2, 0.12, 0.3, 10.2);
  for (const z of [1.0, 2.3, 4.0, 6.0])
    P.box(C.graphite, 0, 0.78, z, 1.7, 0.1, 0.1);
  P.box(C.steel, 0, 0.5, -0.12, 2.3, 0.14, 0.1);
  for (const sx of [-1, 1]) {
    P.box(C.graphite, sx * 0.9, 0.4, 6.3, 0.08, 0.6, 0.08);
    P.box(C.graphite, sx * 0.9, 0.08, 6.3, 0.2, 0.03, 0.2);
    // Mudguards over the tandem (the cutaway trailer's deck sits flush)
    if (!open) P.box(C.graphite, sx * 1.1, 1.06, 2.25, 0.34, 0.04, 2.1);
  }
  // Cab (tractor): body, deflector, bumper, grille, mirrors, exhausts, steps
  const cz = L + TRUCK.gap + TRUCK.cabL / 2;
  const cabC = 0x3a4350;
  P.round(cabC, 0, 1.85, cz, 2.4, 2.0, TRUCK.cabL, 0.12);
  P.box(cabC, 0, 3.0, cz - 0.7, 2.3, 0.35, 0.9, 0.25);
  P.round(C.steel, 0, 0.72, cz + TRUCK.cabL / 2 + 0.06, 2.4, 0.22, 0.16, 0.04);
  P.box(C.dark, 0, 1.3, cz + TRUCK.cabL / 2 + 0.005, 1.5, 0.5, 0.03);
  for (let i = 0; i < 3; i++)
    P.box(
      C.steel,
      0,
      1.17 + i * 0.13,
      cz + TRUCK.cabL / 2 + 0.025,
      1.46,
      0.025,
      0.012,
    );
  for (const sx of [-1, 1]) {
    P.box(C.dark, sx * 1.34, 2.15, cz + 0.8, 0.1, 0.36, 0.1); // mirror
    P.box(C.dark, sx * 1.27, 2.0, cz + 0.8, 0.16, 0.03, 0.03);
    P.cyl(C.steel, sx * 1.1, 2.7, L + 0.2, 0.07, 0.07, 1.4, 8); // exhaust
    P.box(C.steel, sx * 1.27, 0.55, cz + 0.4, 0.2, 0.04, 0.4); // step
    P.box(C.dark, sx * 1.201, 1.6, cz + 0.4, 0.01, 1.2, 0.01); // door seams
    P.box(C.dark, sx * 1.201, 1.6, cz - 0.5, 0.01, 1.2, 0.01);
  }
  // Dark window surrounds (the glass is drawn over them)
  P.box(C.dark, 0, 2.3, cz + TRUCK.cabL / 2 + 0.003, 2.12, 0.86, 0.02);
  for (const sx of [-1, 1])
    P.box(C.dark, sx * 1.203, 2.3, cz + 0.3, 0.012, 0.8, 1.0);
  // Six wheels: tandem under the trailer, one axle under the cab
  for (const sx of [-1, 1]) {
    P.wheel(sx * 1.1, 0.5, 1.6, 0.5, 0.3, 14);
    P.wheel(sx * 1.1, 0.5, 2.9, 0.5, 0.3, 14);
    P.wheel(sx * 1.1, 0.5, cz + 0.1, 0.5, 0.3, 14);
  }
  return P.build();
}
// Windscreen and cab side windows (alpha glass; same shape for both colours)
export function buildTruckGlass() {
  const P = new Parts();
  const cz = TRUCK.trailerL + TRUCK.gap + TRUCK.cabL / 2;
  P.box(0xffffff, 0, 2.3, cz + TRUCK.cabL / 2 + 0.014, 2.0, 0.74, 0.012);
  for (const sx of [-1, 1])
    P.box(0xffffff, sx * 1.212, 2.3, cz + 0.3, 0.012, 0.7, 0.9);
  return P.build();
}
export const TRUCK_LAMPS = (() => {
  const zf = TRUCK_LENGTH + 0.01;
  return [
    [-0.85, 0.85, zf, 0.3, 0.14, 0.03, 0xfff1d0, 3.5, false], // headlights
    [0.85, 0.85, zf, 0.3, 0.14, 0.03, 0xfff1d0, 3.5, false],
    [-1.12, 1.2, -0.05, 0.14, 0.4, 0.03, 0xff3b30, 3, false], // tail lights
    [1.12, 1.2, -0.05, 0.14, 0.4, 0.03, 0xff3b30, 3, false],
    [-0.5, 3.22, TRUCK.trailerL + 0.6, 0.12, 0.06, 0.04, 0xffb020, 3, false], // markers
    [0, 3.22, TRUCK.trailerL + 0.6, 0.12, 0.06, 0.04, 0xffb020, 3, false],
    [0.5, 3.22, TRUCK.trailerL + 0.6, 0.12, 0.06, 0.04, 0xffb020, 3, false],
  ];
})();

// Dock leveler plate (instanced, one per dock): hinged at its +Z edge (the
// dock sill), the plate extends toward -Z (into the building). The scene pitches
// it about X: deployed (about -21 degrees) it reaches the floor like a ramp,
// stowed (about +80 degrees) it stands up against the door. 2.3 m wide.
export const LEVELER = { w: 2.3, len: 2.6, t: 0.1 };
export function buildLeveler() {
  const P = new Parts();
  const { w, len, t } = LEVELER;
  P.box(0x4a525c, 0, -t / 2, -len / 2, w, t, len); // plate
  // Hazard chevrons: yellow stripes across the plate, a yellow lip and edges
  for (let i = 0; i < 6; i++)
    P.box(C.safety, 0, 0.002, -0.2 - i * 0.4, w - 0.2, 0.006, 0.18);
  for (const sx of [-1, 1])
    P.box(C.safety, sx * (w / 2 - 0.05), 0.004, -len / 2, 0.1, 0.01, len);
  P.box(C.graphite, 0, -t / 2, 0.06, w, t + 0.02, 0.14); // hinge beam
  return P.build();
}

// The worker moved to workerModel.js (articulated, GPU walk cycle).
