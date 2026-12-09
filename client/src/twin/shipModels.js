import { Vector3 } from "three";
import { Mesher, clamp, lerp, mix, rng, shade, smooth } from "./shapes.js";
import { STUDIO } from "./studioPalette.js";

// Procedural ships. Local axes: +Z bow, +Y up, +X port; the keel is at y = 0
// and the loaded waterline at y = DRAFT. Two variants share one lofted hull:
// a container ship (hatch covers, deck cranes, a stacked load of instanced
// containers) and a tanker (deck pipework, round tank lids, catwalk).
//
// buildShip(variant, lod) -> { hull, deck, slots, lamps, dims }
//   hull   BufferGeometry, vertex colours + uv (paint bands + the hull texture)
//   deck   BufferGeometry, vertex colours (everything above the hull)
//   slots  [{ x, y, z, color }] container positions, stern to bow, bottom tier
//          first (the caller instances them; the low LODs bake blocks instead
//          and return no slots)
//   lamps  [{ p, s, color, kind }] navigation lights (drawn as lamps)
//
// LODs: high ~10k triangles, mid ~5k, low ~2k, far ~300 (the globe markers).

export const SHIP = { L: 15, BEAM: 3.9, D: 2.5, DRAFT: 0.5 };
const { L, BEAM, D, DRAFT } = SHIP;
const HB = BEAM / 2;
const BK = 0.2; // half-width of the flat bottom, as a fraction of the beam

export const CONTAINER = { l: 1.2, w: 0.56, h: 0.56 };
const PITCH = { l: 1.25, w: 0.6, h: 0.58 };

export const SHIP_PAL = {
  antifouling: 0x9c3a2b,
  boot: 0x56211d,
  navy: 0x1f2a37,
  white: 0xe6e9ec,
  deck: 0x66736d,
  hatch: 0x425a70,
  house: 0xe2e5e9,
  glass: 0x16212c,
  steel: 0xa5adb8,
  dark: 0x2b3038,
  rope: 0xb59d72,
  orange: 0xd9772b,
  funnel: 0x3d6f9a,
};
export const CONTAINER_COLORS = [
  0x3f6f9a, 0xc0602f, 0x2f8a82, 0xd6a21f, 0x8e3b3b, 0x5b8a3d, 0x7b8793,
  0xe3e1da, 0x294a75, 0xb7501f,
];

// ---- hull maths -----------------------------------------------------------------
const sheer = (t) =>
  0.5 * Math.pow(smooth(0.42, 1, t), 1.5) + 0.16 * (1 - smooth(0, 0.3, t));
const topAt = (t) => D + sheer(t);
const deckHalf = (t) => {
  if (t < 0.2) return HB * lerp(0.8, 1, smooth(0, 0.2, t));
  if (t < 0.62) return HB;
  const k = (t - 0.62) / 0.38;
  return Math.max(0.03, HB * (1 - Math.pow(k, 1.9)));
};
// The keel line rises toward the stem (forefoot) and the stern (run)
const keelAt = (t) =>
  t > 0.88
    ? 0.5 * Math.pow((t - 0.88) / 0.12, 2)
    : t < 0.1
      ? 0.22 * Math.pow((0.1 - t) / 0.1, 2)
      : 0;
// The stem leans forward with height
const rake = (t) => 0.8 * smooth(0.78, 1, t);
function halfAt(t, h) {
  const f = clamp(h / D, 0, 1);
  // Bilge radius: tight amidships, a V toward the bow, fuller at the stern
  const rb = Math.max(
    lerp(0.75, 2.2, smooth(0.62, 1, t)),
    lerp(0.75, 1.1, 1 - smooth(0, 0.25, t)),
  );
  const u = Math.min(1, h / rb);
  const bil = BK + (1 - BK) * Math.sqrt(Math.max(0, 1 - (1 - u) * (1 - u)));
  // Flared bow: the deck is wider than the waterline
  const flare = 0.34 * smooth(0.55, 1, t) + 0.05;
  return deckHalf(t) * bil * (1 - flare * (1 - f));
}
const zOf = (t, h) =>
  (t - 0.5) * L + rake(t) * Math.pow(clamp(h / D, 0, 1), 1.5);

// Heights of the hull rows (functions of the station): colour bands end on a
// row, so every band edge is crisp
// Below HULL_SPLIT the paint is in the hull texture (antifouling, boot-top and
// the dark topside, see vehicleTextures.hull), so the vertex colour is white
// there and the name, marks and weathering can be any colour; above it the
// bands are vertex colours and the texture only darkens.
export const HULL_SPLIT = 1.85;
const ROWS = [
  () => 0,
  () => 0.1,
  () => 0.22,
  () => 0.36,
  () => DRAFT,
  () => DRAFT + 0.08,
  () => 0.78,
  () => 1.1,
  () => 1.5,
  () => HULL_SPLIT,
  (t) => topAt(t) - 0.5,
  (t) => topAt(t) - 0.24,
  (t) => topAt(t),
];
// Colour of the quad between row j and j+1
const bandColor = (variant) => {
  const navy = variant === "tanker" ? 0x3a2523 : SHIP_PAL.navy;
  return [
    ...new Array(9).fill(0xffffff), // the textured lower hull
    navy,
    SHIP_PAL.white,
    navy,
  ];
};

export const deckHeight = (z) => topAt(clamp(z / L + 0.5, 0, 1));
export const deckHalfWidth = (z) => deckHalf(clamp(z / L + 0.5, 0, 1));

const LODS = {
  high: { stations: 33, rails: 2, windows: true, fine: true, instanced: true },
  mid: { stations: 25, rails: 1, windows: true, fine: false, instanced: true },
  low: {
    stations: 17,
    rails: 0,
    windows: false,
    fine: false,
    instanced: false,
  },
  far: {
    stations: 9,
    rails: 0,
    windows: false,
    fine: false,
    instanced: false,
    far: true,
  },
};

const V = (x, y, z) => new Vector3(x, y, z);

// ---- hull ----------------------------------------------------------------------------
function buildHull(variant, lod) {
  const M = new Mesher({ uv: true, uvDefault: [0.25, 0.04] });
  const N = lod.stations;
  const colors = bandColor(variant);
  const rows = ROWS.length;
  const hAt = (i, j) => {
    const t = i / (N - 1);
    return Math.max(ROWS[j](t), keelAt(t));
  };
  for (const side of [1, -1]) {
    M.surface({
      nu: N,
      nv: rows,
      flip: side > 0,
      point: (i, j, out) => {
        const t = i / (N - 1);
        const h = hAt(i, j);
        return out.set(side * halfAt(t, h), h, zOf(t, h));
      },
      colorOf: (i, j) => colors[j],
      // Two halves of the hull texture: the -X side uses u 0-0.5 (stern -> bow),
      // the +X side u 0.5-1 (bow -> stern), so the name reads left to right
      // from outside on both (see vehicleTextures.hull)
      uvOf: (i, j, o) => {
        o[0] = side > 0 ? 0.5 + 0.5 * (1 - i / (N - 1)) : 0.5 * (i / (N - 1));
        o[1] = clamp(hAt(i, j) / 3.2, 0, 1);
        return o;
      },
    });
  }
  // Flat bottom
  M.surface({
    nu: N,
    nv: 2,
    point: (i, j, out) => {
      const t = i / (N - 1);
      const h = keelAt(t);
      return out.set(j === 0 ? halfAt(t, h) : -halfAt(t, h), h, zOf(t, h));
    },
    colorOf: () => 0xffffff, // the antifouling red comes from the texture
    uvOf: (i, j, o) => {
      o[0] = 0.25;
      o[1] = 0.03;
      return o;
    },
  });
  // Transom
  M.surface({
    nu: rows,
    nv: 2,
    flip: true,
    point: (i, j, out) => {
      const h = hAt(0, i);
      return out.set(j === 0 ? halfAt(0, h) : -halfAt(0, h), h, zOf(0, h));
    },
    colorOf: (i) => colors[i],
    uvOf: (i, j, o) => {
      o[0] = 0.25; // a plain stretch of the texture (mid-length), clear of the marks
      o[1] = clamp(hAt(0, i) / 3.2, 0, 1);
      return o;
    },
  });
  // Bulbous bow, mostly under the waterline
  if (!lod.far) {
    M.ell(
      0xffffff,
      0,
      0.3,
      L / 2 + 0.25,
      0.3,
      0.27,
      0.62,
      lod.stations > 20 ? 14 : 8,
      lod.stations > 20 ? 8 : 5,
    );
  }
  return M.build();
}

// ---- deck, superstructure and fittings --------------------------------------------------
// Where the mooring lines meet the quay: the ship ties up bow in (see
// padProps), shifted 0.9 m toward the sea, so a quay bollard at pad z = q is at
// ship z = 0.9 - q. [deck fitting z, quay z] pairs in the ship's frame.
const MOORING = [
  [6.3, 7.5], // bow head line to the forward bollard
  [5.0, 4.3], // forward spring
  [-4.3, -2.5], // after spring
  [-7.0, -5.7], // stern line
];

// A flat rectangle painted / stuck on a vertical wall, facing out. face is
// '+z' | '-z' (wall at z = c, spanning x from u0 to u1) or '+x' | '-x' (wall
// at x = c, spanning z). Two triangles: windows and doors cost 2 each, not 12.
function wallRect(M, color, face, c, u0, u1, y0, y1) {
  const out = face[0] === "+";
  if (face[1] === "z") {
    const [a, b] = out ? [u0, u1] : [u1, u0];
    M.quad(color, V(a, y0, c), V(b, y0, c), V(b, y1, c), V(a, y1, c));
  } else {
    const [a, b] = out ? [u1, u0] : [u0, u1];
    M.quad(color, V(c, y0, a), V(c, y0, b), V(c, y1, b), V(c, y1, a));
  }
}

function buildDeck(variant, lod) {
  const M = new Mesher();
  const R = new Mesher(); // the mooring lines: a separate mesh (hidden while the ship moves)
  const N = lod.stations;
  const slots = [];
  const lamps = [];
  const rand = rng(variant === "tanker" ? 9 : 4);
  const dy = (z) => deckHeight(z);
  const rail = 0xcfd5db;

  // Main deck plate with a little camber
  M.surface({
    nu: N,
    nv: 3,
    flip: true,
    point: (i, j, out) => {
      const t = i / (N - 1);
      const hb = deckHalf(t) - 0.02;
      const y = topAt(t) + (j === 1 ? 0.035 : 0);
      return out.set(j === 0 ? hb : j === 1 ? 0 : -hb, y, zOf(t, D));
    },
    colorOf: () => SHIP_PAL.deck,
  });
  // Non-slip walkway lines along the deck (flat quads on the camber)
  if (lod.fine) {
    const seg = [-4.4, -3.3, -2.2, -1.1, 0, 1.1, 2.2, 3.3, 4.4, 5.5];
    for (const x of [-1.62, 1.62])
      for (let k = 0; k + 1 < seg.length; k++) {
        const a = seg[k];
        const b = seg[k + 1];
        const hx = 0.035;
        M.quad(
          0xc9a227,
          V(x - hx, dy(a) + 0.012, a),
          V(x - hx, dy(b) + 0.012, b),
          V(x + hx, dy(b) + 0.012, b),
          V(x + hx, dy(a) + 0.012, a),
        );
      }
  }

  // ---- stern house: tiers, bridge, funnel -----------------------------------------
  const hz = -5.85;
  const hy = dy(hz);
  const tiers = lod.far ? 2 : 4;
  const th = lod.far ? 1.2 : 0.62;
  const hw = 2.7;
  const hl = 2.0;
  for (let k = 0; k < tiers; k++) {
    const w = hw - k * 0.06;
    const l = hl - k * 0.08;
    M.box(SHIP_PAL.house, 0, hy + th * (k + 0.5), hz, w, th - 0.02, l);
    // deck lines between tiers
    if (!lod.far)
      M.box(
        shade(SHIP_PAL.house, 0.78),
        0,
        hy + th * (k + 1) - 0.01,
        hz,
        w + 0.04,
        0.025,
        l + 0.02,
      );
    if (lod.windows) windowRow(M, hz, hy + th * (k + 0.55), w, l, k);
  }
  const bTop = hy + th * tiers;
  if (!lod.far) {
    // Bridge: a wider deck with wings, a windscreen band and a roof
    M.box(SHIP_PAL.house, 0, bTop + 0.3, hz + 0.05, 3.3, 0.55, 1.4);
    M.box(
      shade(SHIP_PAL.house, 0.8),
      0,
      bTop + 0.6,
      hz + 0.05,
      3.36,
      0.04,
      1.46,
    );
    // Windscreen: one glass band behind a frame, with mullions
    wallRect(
      M,
      0xaab2bb,
      "+z",
      hz + 0.757,
      -1.52,
      1.52,
      bTop + 0.2,
      bTop + 0.5,
    );
    wallRect(
      M,
      SHIP_PAL.glass,
      "+z",
      hz + 0.762,
      -1.5,
      1.5,
      bTop + 0.22,
      bTop + 0.48,
    );
    for (const s of [1, -1]) {
      wallRect(
        M,
        SHIP_PAL.glass,
        "+x",
        s * 1.652 + 0.0,
        hz - 0.5,
        hz + 0.6,
        bTop + 0.22,
        bTop + 0.48,
      );
    }
    if (lod.windows)
      for (let k = -5; k <= 5; k++)
        wallRect(
          M,
          0xaab2bb,
          "+z",
          hz + 0.766,
          k * 0.28 - 0.012,
          k * 0.28 + 0.012,
          bTop + 0.22,
          bTop + 0.48,
        );
    // Bridge wings: cantilevered decks with a bulwark and a rail, a wing
    // console behind glass
    for (const s of [1, -1]) {
      M.box(SHIP_PAL.house, s * 2.05, bTop + 0.16, hz + 0.3, 0.9, 0.05, 0.6);
      M.box(
        shade(SHIP_PAL.house, 0.85),
        s * 2.5,
        bTop + 0.26,
        hz + 0.3,
        0.04,
        0.25,
        0.6,
      );
      if (lod.fine) {
        M.box(
          shade(SHIP_PAL.house, 0.85),
          s * 2.05,
          bTop + 0.26,
          hz + 0.61,
          0.9,
          0.25,
          0.03,
        );
        M.tube(
          rail,
          V(s * 1.62, bTop + 0.42, hz),
          V(s * 2.5, bTop + 0.42, hz),
          0.008,
        );
      }
      lamps.push({
        p: [s * 2.48, bTop + 0.46, hz + 0.3],
        s: [0.07, 0.07, 0.07],
        color: s > 0 ? 0xff3b30 : 0x1fdc6a,
        kind: s > 0 ? "port" : "starboard",
      });
    }
    // Radar mast: three legs to a platform, two radar scanners, a yardarm
    const mz = hz + 0.2;
    for (let k = 0; k < (lod.windows ? 3 : 1); k++) {
      const a = (k / 3) * Math.PI * 2;
      M.tube(
        SHIP_PAL.steel,
        V(Math.cos(a) * 0.16, bTop + 0.58, mz + Math.sin(a) * 0.16),
        V(0, bTop + 1.5, mz),
        0.014,
        4,
      );
    }
    M.cyl(
      SHIP_PAL.steel,
      0,
      bTop + 1.0,
      mz,
      0.2,
      0.2,
      0.025,
      lod.windows ? 12 : 6,
    );
    if (lod.fine)
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        M.tube(
          rail,
          V(Math.cos(a) * 0.19, bTop + 1.0, mz + Math.sin(a) * 0.19),
          V(Math.cos(a) * 0.19, bTop + 1.1, mz + Math.sin(a) * 0.19),
          0.005,
          3,
        );
      }
    M.box(SHIP_PAL.steel, 0, bTop + 1.32, mz, 0.9, 0.025, 0.025);
    M.box(SHIP_PAL.dark, 0, bTop + 1.07, mz, 0.18, 0.1, 0.18);
    M.box(0xd7dbe0, 0, bTop + 1.16, mz, 0.62, 0.045, 0.06); // scanner bar
    M.cyl(SHIP_PAL.dark, 0, bTop + 1.12, mz, 0.03, 0.03, 0.06, 8);
    M.box(0xd7dbe0, 0, bTop + 1.52, mz, 0.34, 0.035, 0.05); // upper scanner
    // Satellite dome and a parabolic dish on the bridge roof
    M.ell(0xf1f3f5, -0.9, bTop + 0.77, hz - 0.15, 0.15, 0.15, 0.15, 12, 8);
    M.cyl(SHIP_PAL.dark, 0.85, bTop + 0.7, hz - 0.3, 0.03, 0.03, 0.16, 6);
    M.ell(
      0xd7dbe0,
      0.85,
      bTop + 0.86,
      hz - 0.27,
      0.16,
      0.16,
      0.05,
      12,
      4,
      -0.7,
      0,
      0,
    );
    // Whips and a signal lamp
    M.tube(
      SHIP_PAL.steel,
      V(1.2, bTop + 0.6, hz - 0.5),
      V(1.22, bTop + 1.6, hz - 0.5),
      0.008,
    );
    M.tube(
      SHIP_PAL.steel,
      V(-1.2, bTop + 0.6, hz - 0.5),
      V(-1.22, bTop + 1.45, hz - 0.5),
      0.008,
    );
    lamps.push({
      p: [0, bTop + 1.58, mz],
      s: [0.07, 0.07, 0.07],
      color: 0xfff1d0,
      kind: "mast",
    });
    // Roof rail round the bridge top
    if (lod.fine) {
      const rl = (x0, z0, x1, z1) =>
        M.tube(rail, V(x0, bTop + 0.78, z0), V(x1, bTop + 0.78, z1), 0.008, 3);
      rl(-1.65, hz - 0.65, 1.65, hz - 0.65);
      rl(-1.65, hz + 0.75, 1.65, hz + 0.75);
      rl(-1.65, hz - 0.65, -1.65, hz + 0.75);
      rl(1.65, hz - 0.65, 1.65, hz + 0.75);
    }
    // Rear of the house: a door and its stair on the aft face
    const bz = hz - hl / 2 - 0.01;
    wallRect(M, SHIP_PAL.dark, "-z", bz, -0.2, 0.2, hy, hy + 0.5);
    wallRect(M, 0xc8453f, "-z", bz - 0.003, 0.06, 0.15, hy + 0.2, hy + 0.3);
    if (lod.fine) {
      // Outside ladders up the aft face and a vent pair
      for (const x of [-0.8, 0.8]) {
        M.tube(
          SHIP_PAL.steel,
          V(x - 0.06, hy, bz - 0.04),
          V(x - 0.06, hy + 2.45, bz - 0.04),
          0.008,
          3,
        );
        M.tube(
          SHIP_PAL.steel,
          V(x + 0.06, hy, bz - 0.04),
          V(x + 0.06, hy + 2.45, bz - 0.04),
          0.008,
          3,
        );
        for (let k = 1; k < 9; k++)
          M.tube(
            SHIP_PAL.steel,
            V(x - 0.06, hy + k * 0.27, bz - 0.04),
            V(x + 0.06, hy + k * 0.27, bz - 0.04),
            0.005,
            3,
          );
      }
    }
  }
  // Funnel aft of the bridge, with a company band, a shaped cowl and exhausts
  const fy = bTop - th * 0.2;
  const fz = hz - 0.55;
  M.cyl(
    shade(SHIP_PAL.funnel, 0.95),
    0,
    fy + 0.65,
    fz,
    0.38,
    0.46,
    1.3,
    lod.far ? 8 : 18,
  );
  if (!lod.far) {
    M.cyl(SHIP_PAL.white, 0, fy + 0.62, fz, 0.392, 0.472, 0.22, 18);
    M.cyl(STUDIO.amber, 0, fy + 0.62, fz, 0.396, 0.475, 0.06, 18);
    // Cowl: a flared lip, a dark exhaust opening and a rain cap
    M.cyl(0x2a2f36, 0, fy + 1.34, fz, 0.42, 0.38, 0.1, 18);
    M.cyl(0x14171b, 0, fy + 1.401, fz, 0.35, 0.35, 0.004, 18);
    if (lod.fine) {
      M.cyl(SHIP_PAL.steel, 0, fy + 1.5, fz + 0.05, 0.04, 0.04, 0.2, 6);
      M.cyl(SHIP_PAL.steel, 0, fy + 1.62, fz + 0.05, 0.12, 0.02, 0.04, 8);
      // Wind deflector fin and a side ladder with its handrails
      M.box(
        shade(SHIP_PAL.funnel, 0.85),
        0,
        fy + 0.65,
        fz + 0.4,
        0.04,
        1.2,
        0.14,
      );
      for (const s of [1, -1]) {
        M.cyl(
          SHIP_PAL.steel,
          s * 0.22,
          fy + 0.15,
          fz - 0.4,
          0.03,
          0.03,
          0.9,
          6,
        );
        M.tube(
          SHIP_PAL.steel,
          V(s * 0.46, fy - 0.15, fz + 0.1),
          V(s * 0.4, fy + 1.1, fz + 0.1),
          0.008,
          3,
        );
      }
    } else {
      for (const s of [1, -1])
        M.cyl(
          SHIP_PAL.steel,
          s * 0.22,
          fy + 0.15,
          fz - 0.4,
          0.03,
          0.03,
          0.9,
          6,
        );
    }
  }

  if (!lod.far) {
    // Boat deck: a platform each side of the third tier, with a rail, the
    // lifeboat on davits and life rafts in their cradles
    for (const s of [1, -1]) {
      const lx = s * 1.58;
      const ly = hy + th * 2.5;
      M.ell(SHIP_PAL.orange, lx, ly, hz - 0.2, 0.16, 0.12, 0.5, 12, 8);
      M.box(SHIP_PAL.glass, lx, ly + 0.08, hz - 0.2, 0.18, 0.04, 0.5);
      M.ell(
        shade(SHIP_PAL.orange, 0.8),
        lx,
        ly - 0.04,
        hz - 0.2,
        0.15,
        0.04,
        0.48,
        10,
        4,
      );
      if (lod.fine) {
        M.box(
          SHIP_PAL.dark,
          s * 1.52,
          hy + th * 2 + 0.015,
          hz - 0.2,
          0.34,
          0.03,
          1.5,
        );
        M.tube(
          rail,
          V(s * 1.68, hy + th * 2 + 0.2, hz - 0.95),
          V(s * 1.68, hy + th * 2 + 0.2, hz + 0.55),
          0.008,
          3,
        );
        for (const dz of [-0.95, -0.2, 0.55])
          M.tube(
            rail,
            V(s * 1.68, hy + th * 2, hz + dz),
            V(s * 1.68, hy + th * 2 + 0.2, hz + dz),
            0.006,
            3,
          );
        for (const dz of [-0.35, 0.3])
          M.tube(
            SHIP_PAL.steel,
            V(s * 1.38, ly + 0.28, hz - 0.2 + dz),
            V(lx, ly + 0.14, hz - 0.2 + dz),
            0.014,
          );
        M.box(SHIP_PAL.dark, lx, ly + 0.2, hz - 0.2, 0.05, 0.02, 0.8);
        // Life rafts: canisters in cradles on the second tier
        for (const dz of [-0.6, 0, 0.6]) {
          M.cyl(
            SHIP_PAL.orange,
            s * 1.46,
            hy + th * 1.5 + 0.1,
            hz + dz,
            0.1,
            0.1,
            0.36,
            8,
            0,
            0,
            Math.PI / 2,
          );
          M.cyl(
            0xe9ecef,
            s * 1.46,
            hy + th * 1.5 + 0.1,
            hz + dz,
            0.102,
            0.102,
            0.03,
            8,
            0,
            0,
            Math.PI / 2,
          );
        }
      }
    }
  }

  // ---- stern deck: mooring winch, bitts, chocks, flag mast ---------------------------
  const sz = -7.2;
  if (!lod.far) {
    M.box(SHIP_PAL.dark, 0, dy(sz) + 0.12, sz, 0.55, 0.22, 0.3);
    for (const s of [1, -1]) {
      M.cyl(
        SHIP_PAL.steel,
        s * 0.45,
        dy(sz) + 0.14,
        sz,
        0.1,
        0.1,
        0.25,
        10,
        0,
        0,
        Math.PI / 2,
      );
      M.cyl(
        SHIP_PAL.rope,
        s * 0.45,
        dy(sz) + 0.14,
        sz,
        0.11,
        0.11,
        0.18,
        10,
        0,
        0,
        Math.PI / 2,
      );
      bitts(M, s * 1.25, dy(-7.0), -7.0, lod.windows);
      if (lod.fine) bitts(M, s * 0.9, dy(-6.5), -6.5);
    }
    M.cyl(SHIP_PAL.steel, 0, dy(-7.45) + 0.4, -7.45, 0.012, 0.015, 0.8, 6);
    // Ensign
    M.quad(
      0xc8453f,
      V(0, dy(-7.45) + 0.78, -7.45),
      V(0, dy(-7.45) + 0.78, -7.7),
      V(0, dy(-7.45) + 0.66, -7.7),
      V(0, dy(-7.45) + 0.66, -7.45),
    );
    lamps.push({
      p: [0, dy(-7.45) + 0.85, -7.45],
      s: [0.05, 0.05, 0.05],
      color: 0xfff1d0,
      kind: "stern",
    });
    // Rudder, rudder post, skeg and propeller behind the transom: the top of
    // the propeller breaks the waterline (y 0.56)
    if (lod.fine || lod.windows) {
      M.box(shade(SHIP_PAL.antifouling, 0.9), 0, 0.3, -7.98, 0.06, 0.6, 0.34);
      M.box(shade(SHIP_PAL.antifouling, 0.75), 0, 0.3, -7.78, 0.1, 0.5, 0.12);
      M.cyl(
        SHIP_PAL.dark,
        0,
        0.32,
        -7.62,
        0.05,
        0.05,
        0.3,
        8,
        Math.PI / 2,
        0,
        0,
      );
      M.ell(0xb8863a, 0, 0.32, -7.78, 0.07, 0.07, 0.11, 8, 5); // hub, bronze
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + 0.4;
        M.ell(
          0xb8863a,
          Math.cos(a) * 0.17,
          0.32 + Math.sin(a) * 0.17,
          -7.8,
          0.2,
          0.06,
          0.018,
          6,
          4,
          0,
          0,
          a,
        );
      }
    }
  }

  // ---- bow: windlass, capstans, winches, chocks, anchors, jack staff ---------------------
  if (!lod.far) {
    const bz = 6.1;
    const by = dy(bz);
    M.box(SHIP_PAL.dark, 0, by + 0.14, bz, 0.5, 0.28, 0.4);
    for (const s of [1, -1]) {
      // Windlass drum with its brake band and a stored chain
      M.cyl(
        SHIP_PAL.steel,
        s * 0.42,
        by + 0.2,
        bz,
        0.12,
        0.12,
        0.3,
        12,
        0,
        0,
        Math.PI / 2,
      );
      M.cyl(
        SHIP_PAL.dark,
        s * 0.58,
        by + 0.2,
        bz,
        0.14,
        0.14,
        0.05,
        12,
        0,
        0,
        Math.PI / 2,
      );
      // Mooring winch: drum with rope turns
      M.cyl(
        SHIP_PAL.orange,
        s * 0.5,
        by + 0.14,
        bz - 0.55,
        0.09,
        0.09,
        0.3,
        10,
        0,
        0,
        Math.PI / 2,
      );
      M.cyl(
        SHIP_PAL.rope,
        s * 0.5,
        by + 0.14,
        bz - 0.55,
        0.1,
        0.1,
        0.16,
        10,
        0,
        0,
        Math.PI / 2,
      );
      M.box(SHIP_PAL.dark, s * 0.5, by + 0.05, bz - 0.55, 0.4, 0.1, 0.22);
      bitts(M, s * 0.78, dy(6.55), 6.55, lod.windows);
      if (lod.fine) {
        // Capstan and chain pipe to the hawse hole
        M.cyl(
          SHIP_PAL.steel,
          s * 0.95,
          dy(6.8) + 0.1,
          6.8,
          0.07,
          0.09,
          0.2,
          10,
        );
        M.cyl(
          SHIP_PAL.dark,
          s * 0.95,
          dy(6.8) + 0.21,
          6.8,
          0.09,
          0.09,
          0.02,
          10,
        );
        M.tube(
          SHIP_PAL.dark,
          V(s * 0.38, by + 0.05, bz + 0.12),
          V(s * 0.6, by + 0.02, bz + 0.7),
          0.025,
        );
        // Hawse hole in the flare and the anchor stowed against it: stock,
        // shank, crown and two flukes
        const ax = s * (halfAt(0.93, 1.9) + 0.04);
        const az = zOf(0.93, 1.9);
        M.cyl(
          SHIP_PAL.steel,
          ax + s * 0.015,
          1.85,
          az,
          0.1,
          0.1,
          0.03,
          12,
          0,
          0,
          Math.PI / 2,
        );
        M.cyl(
          0x0c0e11,
          ax + s * 0.03,
          1.85,
          az,
          0.065,
          0.065,
          0.01,
          12,
          0,
          0,
          Math.PI / 2,
        );
        M.box(SHIP_PAL.dark, ax, 1.62, az, 0.05, 0.3, 0.05); // shank
        M.box(SHIP_PAL.dark, ax, 1.76, az, 0.2, 0.035, 0.035); // stock
        M.box(SHIP_PAL.dark, ax, 1.47, az, 0.04, 0.05, 0.26); // arms
        for (const d of [-1, 1])
          M.box(
            SHIP_PAL.dark,
            ax,
            1.45,
            az + d * 0.14,
            0.05,
            0.08,
            0.1,
            d * 0.5,
            0,
            0,
          ); // flukes
        // Fairleads (roller chocks) in the bulwark line
        for (const lz of [7.0, 5.4, 3.0])
          M.box(
            0x3a4048,
            s * (deckHalf(lz / L + 0.5) - 0.02),
            dy(lz) + 0.05,
            lz,
            0.07,
            0.1,
            0.22,
          );
      }
    }
    M.cyl(
      SHIP_PAL.steel,
      0,
      dy(7.2) + 0.45,
      7.2 + rake(0.96) * 0.4,
      0.014,
      0.018,
      0.9,
      6,
    );
    M.ell(
      0xc8453f,
      0,
      dy(7.2) + 0.92,
      7.2 + rake(0.96) * 0.4,
      0.04,
      0.04,
      0.04,
      6,
      4,
    );
    lamps.push({
      p: [0, dy(7.2) + 0.97, 7.2 + rake(0.96) * 0.4],
      s: [0.05, 0.05, 0.05],
      color: 0xfff1d0,
      kind: "mast",
    });
  }

  // ---- railings: top and mid rails along the sheer line, stanchions between ------------------
  if (lod.rails) addRails(M, lod);

  // ---- mooring lines to the quay bollards (the berth sits against the quay) ----------------
  if (lod.fine) {
    for (const [lz, qz] of MOORING)
      for (const s of [1, -1]) {
        const a = V(s * (deckHalf(lz / L + 0.5) - 0.05), dy(lz) + 0.12, lz);
        const b = V(s * 3.25, 0.95, qz);
        const mid = a.clone().lerp(b, 0.5);
        mid.y -= 0.08;
        R.tube(SHIP_PAL.rope, a, mid, 0.014, 5);
        R.tube(SHIP_PAL.rope, mid, b, 0.014, 5);
      }
  }

  // ---- cargo ---------------------------------------------------------------------------------
  if (variant === "tanker") tankerDeck(M, lod, dy);
  else containerDeck(M, lod, dy, slots, rand);

  // Waterline-level rub strake and a darker sheerline at the gunwale
  if (lod.fine) {
    for (const s of [1, -1])
      for (let i = 0; i < N - 1; i++) {
        const t0 = i / (N - 1);
        const t1 = (i + 1) / (N - 1);
        const a = V(s * (deckHalf(t0) + 0.006), topAt(t0) - 0.02, zOf(t0, D));
        const b = V(s * (deckHalf(t1) + 0.006), topAt(t1) - 0.02, zOf(t1, D));
        M.tube(shade(SHIP_PAL.navy, 1.4), a, b, 0.016);
      }
  }

  return { geometry: M.build(), moor: R.build(), slots, lamps };
}

// A pair of bitts: two posts with caps and a cross bar (one box on the low LODs)
function bitts(M, x, y, z, detailed = true) {
  if (!detailed) {
    M.box(SHIP_PAL.dark, x, y + 0.06, z, 0.1, 0.12, 0.2);
    return;
  }
  for (const dz of [-0.07, 0.07]) {
    M.cyl(SHIP_PAL.dark, x, y + 0.05, z + dz, 0.035, 0.05, 0.1, 8);
    M.cyl(SHIP_PAL.steel, x, y + 0.11, z + dz, 0.05, 0.035, 0.03, 8);
  }
  M.box(SHIP_PAL.dark, x, y + 0.02, z, 0.1, 0.04, 0.2);
}

// Window rows on a house tier k: a pale frame and a dark glass quad each, on
// the front, the back and both sides. Flat quads (4 triangles a window).
function windowRow(M, z, y, w, l, k) {
  const g = SHIP_PAL.glass;
  const frame = 0xb4bcc6;
  const h = 0.2;
  const nF = 6;
  const fw = (w - 0.3) / nF;
  for (let i = 0; i < nF; i++) {
    const x0 = -w / 2 + 0.15 + fw * i + fw * 0.19;
    const x1 = x0 + fw * 0.62;
    wallRect(
      M,
      frame,
      "+z",
      z + l / 2 + 0.003,
      x0 - 0.015,
      x1 + 0.015,
      y - 0.015,
      y + h + 0.015,
    );
    wallRect(M, g, "+z", z + l / 2 + 0.006, x0, x1, y, y + h);
    if (k > 0) {
      // the aft face carries fewer windows
      if (i % 2 === 0) {
        wallRect(
          M,
          frame,
          "-z",
          z - l / 2 - 0.003,
          x0 - 0.015,
          x1 + 0.015,
          y - 0.015,
          y + h + 0.015,
        );
        wallRect(M, g, "-z", z - l / 2 - 0.006, x0, x1, y, y + h);
      }
    }
  }
  const nS = 4;
  const sw = (l - 0.3) / nS;
  for (const s of [1, -1])
    for (let i = 0; i < nS; i++) {
      const z0 = z - l / 2 + 0.15 + sw * i + sw * 0.22;
      const z1 = z0 + sw * 0.55;
      const face = s > 0 ? "+x" : "-x";
      wallRect(
        M,
        frame,
        face,
        s * (w / 2 + 0.003),
        z0 - 0.015,
        z1 + 0.015,
        y - 0.015,
        y + h + 0.015,
      );
      wallRect(M, g, face, s * (w / 2 + 0.006), z0, z1, y, y + h);
    }
}

function addRails(M, lod) {
  const n = lod.stations - 1;
  const rail = 0xcfd5db;
  const step = lod.rails > 1 ? 1 : 2;
  const pts = [];
  for (let i = 0; i <= n; i += step) {
    const t = i / n;
    pts.push(t);
  }
  for (const s of [1, -1]) {
    for (let k = 0; k < pts.length - 1; k++) {
      const t0 = pts[k];
      const t1 = pts[k + 1];
      if (t0 > 0.12 && t1 < 0.2) continue; // the house stands here
      const mk = (t, h) => V(s * (deckHalf(t) - 0.04), topAt(t) + h, zOf(t, D));
      M.tube(rail, mk(t0, 0.32), mk(t1, 0.32), 0.011, 3);
      if (lod.rails > 1) M.tube(rail, mk(t0, 0.17), mk(t1, 0.17), 0.008, 3);
      if (lod.rails > 1 || k % 2 === 0)
        M.tube(rail, mk(t0, 0), mk(t0, 0.32), 0.008, 3);
    }
  }
  // Bow rail across the stem
  const t = 0.985;
  const a = V(deckHalf(t) - 0.04, topAt(t) + 0.32, zOf(t, D));
  M.tube(rail, a, V(-a.x, a.y, a.z), 0.011, 3);
}

// ---- container variant ------------------------------------------------------------------
function containerDeck(M, lod, dy, slots, rand) {
  // Bay centres; a gap at mid-length holds the two deck cranes
  const bays = [-3.5, -2.25, -1.0, 1.15, 2.4, 3.65];
  const gapZ = 0.08;
  const pal = CONTAINER_COLORS;
  const blocks = !lod.instanced; // low LODs bake one block per stack column
  for (let b = 0; b < bays.length; b++) {
    const z = bays[b];
    // Hatch cover under each bay pair
    const front = z + PITCH.l / 2;
    const back = z - PITCH.l / 2;
    const hb = Math.min(deckHalf(front / L + 0.5), deckHalf(back / L + 0.5));
    const y0 = dy(z) + 0.02;
    if (!lod.far) {
      M.box(
        SHIP_PAL.hatch,
        0,
        y0 + 0.05,
        z,
        Math.min(3.7, 2 * hb - 0.3),
        0.1,
        PITCH.l - 0.05,
      );
      if (lod.fine) {
        // Coaming: a raised steel frame round the cover (long sides and
        // ends), panel seams across the cover and hinge pins on the seams
        const cw = Math.min(3.7, 2 * hb - 0.3);
        const coam = shade(SHIP_PAL.hatch, 0.8);
        for (const s of [1, -1])
          M.box(coam, s * (cw / 2), y0 + 0.1, z, 0.05, 0.16, PITCH.l - 0.05);
        for (const d of [1, -1])
          M.box(
            coam,
            0,
            y0 + 0.1,
            z + d * (PITCH.l / 2 - 0.03),
            cw,
            0.16,
            0.04,
          );
        for (const dz of [-0.3, 0.3])
          M.quad(
            shade(SHIP_PAL.hatch, 0.6),
            V(-cw / 2, y0 + 0.103, z + dz - 0.008),
            V(-cw / 2, y0 + 0.103, z + dz + 0.008),
            V(cw / 2, y0 + 0.103, z + dz + 0.008),
            V(cw / 2, y0 + 0.103, z + dz - 0.008),
          );
      }
    }
    // Columns that fit the hull at the front edge of the bay
    const cols = [];
    for (let c = 0; c < 6; c++) {
      const x = (c - 2.5) * PITCH.w;
      if (Math.abs(x) + CONTAINER.w / 2 < hb - 0.18) cols.push(x);
    }
    // The tallest stacks sit amidships, lower toward the bow and the house
    const maxTier = b < 5 ? 4 : 3;
    const stackColor =
      pal[(b * 3 + Math.floor(rand() * pal.length)) % pal.length];
    for (let ci = 0; ci < cols.length; ci++) {
      const x = cols[ci];
      const tiers = Math.max(2, maxTier - (rand() < 0.35 ? 1 : 0));
      const colColor =
        rand() < 0.55 ? stackColor : pal[Math.floor(rand() * pal.length)];
      if (blocks) {
        if (lod.far && ci % 2 === 1) continue;
        const h = tiers * PITCH.h;
        M.box(
          colColor,
          x,
          y0 + 0.1 + h / 2,
          z,
          lod.far ? PITCH.w * 2 : PITCH.w - 0.02,
          h,
          PITCH.l - 0.05,
        );
      } else {
        for (let k = 0; k < tiers; k++) {
          const c =
            rand() < 0.3 ? pal[Math.floor(rand() * pal.length)] : colColor;
          slots.push({
            x,
            y: y0 + 0.1 + CONTAINER.h / 2 + k * PITCH.h,
            z,
            color: mix(c, 0xffffff, rand() * 0.14 - 0.04),
          });
        }
      }
    }
  }
  if (lod.far) return;
  if (lod.fine) {
    // Cell-guide posts at the ends of the two container blocks, and lashing
    // bridges (posts, two cross beams and a walkway) between bay pairs
    const half = (z) => deckHalf(z / L + 0.5) - 0.14;
    for (const z of [-4.15, -0.375, 0.525, 4.3])
      for (const s of [1, -1])
        M.tube(
          SHIP_PAL.steel,
          V(s * half(z), dy(z) + 0.1, z),
          V(s * half(z), dy(z) + 2.35, z),
          0.018,
          4,
        );
    for (const z of [-2.875, 1.775, 3.025]) {
      const x = half(z);
      for (const s of [1, -1])
        M.tube(
          SHIP_PAL.steel,
          V(s * x, dy(z) + 0.1, z),
          V(s * x, dy(z) + 1.75, z),
          0.02,
          4,
        );
      for (const h of [1.26, 1.75])
        M.tube(
          SHIP_PAL.steel,
          V(-x, dy(z) + h, z),
          V(x, dy(z) + h, z),
          0.014,
          4,
        );
      M.box(0xc9a227, 0, dy(z) + 0.14, z, 2 * x, 0.025, 0.14); // walkway
    }
  }
  // Deck cranes in the gap: pedestal, house with a cab, a luffing boom, cables
  for (const s of [1, -1]) {
    const cx = s * 1.35;
    const cy = dy(gapZ);
    M.cyl(SHIP_PAL.steel, cx, cy + 0.3, gapZ, 0.1, 0.13, 0.6, 12);
    M.box(0xe3a32a, cx, cy + 0.75, gapZ, 0.34, 0.3, 0.4);
    M.box(SHIP_PAL.glass, cx, cy + 0.8, gapZ + 0.201, 0.2, 0.12, 0.01);
    M.box(SHIP_PAL.dark, cx, cy + 0.93, gapZ - 0.1, 0.3, 0.06, 0.2);
    const tip = V(cx - s * 0.2, cy + 2.55, gapZ + 1.0);
    const root = V(cx, cy + 0.95, gapZ + 0.05);
    for (const dx of [-0.045, 0.045])
      M.tube(
        0xe3a32a,
        root.clone().add(V(dx, 0, 0)),
        tip.clone().add(V(dx, 0, 0)),
        0.02,
        4,
      );
    if (lod.fine) {
      // Boom lattice: cross bars
      for (let k = 1; k < 8; k++) {
        const a = root.clone().lerp(tip, k / 8);
        M.tube(
          0xe3a32a,
          a.clone().add(V(-0.045, 0, 0)),
          a.clone().add(V(0.045, 0, 0)),
          0.01,
        );
      }
      M.tube(
        SHIP_PAL.steel,
        V(cx, cy + 1.0, gapZ - 0.15),
        tip.clone().add(V(0, 0.05, 0)),
        0.008,
      );
      // Hook cable and block
      M.tube(SHIP_PAL.dark, tip, V(tip.x, cy + 1.7, tip.z), 0.008);
      M.box(SHIP_PAL.dark, tip.x, cy + 1.66, tip.z, 0.06, 0.08, 0.06);
    }
  }
}

// ---- tanker variant -------------------------------------------------------------------------
function tankerDeck(M, lod, dy) {
  if (lod.far) {
    M.box(SHIP_PAL.hatch, 0, dy(0) + 0.1, 0.5, 1.2, 0.2, 9);
    return;
  }
  const pipe = 0xcfd5db;
  // Longitudinal pipelines on supports, and a cross manifold amidships
  for (const x of [-0.3, 0.3]) {
    for (let z = -4.2; z < 5.2; z += 0.9) {
      const y = dy(z);
      if (lod.fine) M.box(SHIP_PAL.dark, x, y + 0.08, z, 0.08, 0.16, 0.08);
    }
    M.tube(
      pipe,
      V(x, dy(-4.2) + 0.2, -4.2),
      V(x, dy(5.2) + 0.2, 5.2),
      0.07,
      lod.fine ? 10 : 6,
    );
  }
  for (const z of [-0.2, 0.6]) {
    M.tube(pipe, V(-1.5, dy(z) + 0.2, z), V(1.5, dy(z) + 0.2, z), 0.06, 8);
    for (const s of [1, -1]) {
      M.cyl(
        SHIP_PAL.steel,
        s * 1.5,
        dy(z) + 0.2,
        z,
        0.085,
        0.085,
        0.05,
        10,
        0,
        0,
        Math.PI / 2,
      );
      M.cyl(
        0xc8453f,
        s * 1.45,
        dy(z) + 0.2,
        z,
        0.075,
        0.075,
        0.04,
        10,
        0,
        0,
        Math.PI / 2,
      );
    }
  }
  // Round tank hatches in two rows with ring coamings
  for (let k = 0; k < 6; k++) {
    const z = -3.4 + k * 1.55;
    for (const x of [-0.95, 0.95]) {
      M.cyl(
        SHIP_PAL.hatch,
        x,
        dy(z) + 0.05,
        z,
        0.24,
        0.26,
        0.1,
        lod.fine ? 10 : 6,
      );
      // (the raised centre disc only where it can be seen)
      if (lod.windows)
        M.cyl(
          shade(SHIP_PAL.hatch, 1.3),
          x,
          dy(z) + 0.105,
          z,
          0.17,
          0.17,
          0.02,
          lod.fine ? 10 : 6,
        );
    }
  }
  // Raised catwalk with rails
  const cw = STUDIO.safety;
  M.box(cw, 0, dy(0.5) + 0.5, 0.5, 0.34, 0.03, 9.6);
  for (let z = -4.2; z <= 5.2; z += 1.6) {
    M.box(SHIP_PAL.steel, 0, dy(z) + 0.25, z, 0.04, 0.5, 0.04);
    if (lod.fine)
      M.tube(
        SHIP_PAL.steel,
        V(-0.17, dy(z) + 0.7, z),
        V(0.17, dy(z) + 0.7, z),
        0.008,
      );
  }
  if (lod.fine)
    for (const x of [-0.17, 0.17])
      M.tube(
        SHIP_PAL.steel,
        V(x, dy(-4.2) + 0.7, -4.2),
        V(x, dy(5.2) + 0.7, 5.2),
        0.009,
      );
  // Hose derrick and vent masts
  const dz = 0.2;
  M.cyl(SHIP_PAL.steel, 0, dy(dz) + 0.55, dz, 0.045, 0.06, 1.1, 8);
  M.tube(0xe3a32a, V(0, dy(dz) + 1.05, dz), V(1.15, dy(dz) + 0.55, dz), 0.025);
  M.tube(
    SHIP_PAL.dark,
    V(1.15, dy(dz) + 0.55, dz),
    V(1.15, dy(dz) + 0.2, dz),
    0.008,
  );
  for (const z of lod.windows ? [-3.9, -1.9, 1.9, 3.9] : [])
    for (const s of [1, -1]) {
      M.cyl(SHIP_PAL.steel, s * 1.5, dy(z) + 0.4, z, 0.03, 0.03, 0.8, 6);
      M.cyl(0xc8453f, s * 1.5, dy(z) + 0.82, z, 0.05, 0.03, 0.06, 6);
    }
}

// ---- public ------------------------------------------------------------------------------------
export function buildShip(variant = "container", lodName = "high") {
  const lod = LODS[lodName] || LODS.high;
  const hull = buildHull(variant, lod);
  const { geometry: deck, moor, slots, lamps } = buildDeck(variant, lod);
  return {
    hull,
    deck,
    moor,
    slots,
    lamps,
    dims: SHIP,
    triangles:
      hull.attributes.position.count / 3 +
      deck.attributes.position.count / 3 +
      moor.attributes.position.count / 3,
  };
}

// Draught marks, wake and freeboard helpers for the pad logic
export const SHIP_BOUNDS = { halfBeam: HB, halfLength: L / 2 + 0.9 };
