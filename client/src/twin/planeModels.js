import { Vector3 } from "three";
import {
  Mesher,
  clamp,
  lathe,
  lerp,
  loftAirfoil,
  shade,
  smooth,
} from "./shapes.js";

// Procedural narrow-body jet. Local axes: +Z nose, +Y up, +X port (left),
// wheels on y = 0. A turned fuselage (nose cone, cockpit glass, tapered and
// upswept tail cone), tapered swept wings with an airfoil section, dihedral,
// winglets, flap / aileron / slat panel lines, two underwing nacelles with an
// intake ring and a bladed fan, tail planes with a rudder, passenger window
// rows, doors, landing gear and navigation lights.
//
// buildPlane(lodName) -> { body, gear, lamps, dims, triangles }
//   body   vertex-coloured geometry (everything but the gear)
//   gear   nose + main gear with wheels (hidden by the caller when airborne)
//   lamps  [{ p, s, color, kind }] navigation lights, strobes and beacons
//
// LODs: high ~8k triangles, mid ~4k, low ~1.8k, far ~250 (globe markers).

export const PLANE = { L: 12, R: 0.66, FY: 1.15, span: 11.6 };
const { R, FY } = PLANE;

const PAL = {
  white: 0xbcc2ca,
  belly: 0x8f99a4,
  blue: 0x3d6f9a,
  navy: 0x29486a,
  radome: 0xaeb6bf,
  glass: 0x131c26,
  line: 0x8c95a0,
  engine: 0xb8bec6,
  lip: 0x9ea6b0,
  dark: 0x2b3038,
  steel: 0xa5adb8,
  rubber: 0x1b1d21,
  hub: 0x9aa3ad,
};

const V = (x, y, z) => new Vector3(x, y, z);
const D2R = Math.PI / 180;

const LODS = {
  high: {
    rings: 40,
    segs: 32,
    wingPts: 12,
    windows: true,
    lines: true,
    engine: 2,
    gear: 2,
    fine: true,
  },
  mid: {
    rings: 24,
    segs: 20,
    wingPts: 8,
    windows: true,
    lines: false,
    engine: 1,
    gear: 1,
    fine: false,
  },
  low: {
    rings: 16,
    segs: 16,
    wingPts: 5,
    windows: false,
    lines: false,
    engine: 0,
    gear: 1,
    fine: false,
  },
  far: {
    rings: 8,
    segs: 8,
    wingPts: 3,
    windows: false,
    lines: false,
    engine: 0,
    gear: 0,
    fine: false,
    far: true,
  },
};

// ---- fuselage profile ---------------------------------------------------------------
const fusAt = (z) => {
  let r = R;
  let y = 0;
  if (z > 3.9) {
    const k = clamp((z - 3.9) / 2.1, 0, 1);
    r = R * Math.sqrt(Math.max(0, 1 - Math.pow(k, 2.1)));
    y = -0.1 * k * k; // the nose droops a little
  } else if (z < -2.6) {
    const k = clamp((-2.6 - z) / 3.4, 0, 1);
    r = R * (1 - 0.86 * Math.pow(k, 1.7));
    y = 0.46 * Math.pow(k, 2.2); // upswept tail cone
  }
  return { r: Math.max(0.025, r), y };
};
// Point on the skin at (z, angle from the top toward +X), pushed out by `off`
const skin = (z, a, off = 0.004) => {
  const { r, y } = fusAt(z);
  const rr = r + off;
  return V(Math.sin(a) * rr, FY + y + Math.cos(a) * rr, z);
};

// ---- wing sections --------------------------------------------------------------------
const WX = [0.4, 1.2, 1.9, 2.9, 3.9, 4.9, 5.8]; // span stations
const wingAt = (x) => {
  const sweep = Math.tan(28 * D2R);
  const kink = 1.9;
  const chord =
    x < kink
      ? lerp(2.2, 1.7, (x - 0.4) / (kink - 0.4))
      : lerp(1.7, 0.52, (x - kink) / (5.8 - kink));
  const le = x < kink ? 1.0 - 0.1 * (x - 0.4) : 0.85 - sweep * (x - kink);
  return {
    chord,
    le,
    y: 0.78 + 0.1 * x,
    thick: lerp(0.13, 0.085, (x - 0.4) / 5.4),
  };
};
// A point on the upper surface at span x and chord fraction c (for panel lines)
const wingTop = (x, c, side) => {
  const w = wingAt(x);
  const t =
    0.12 *
    (0.2969 * Math.sqrt(c) -
      0.126 * c -
      0.3516 * c * c +
      0.2843 * c ** 3 -
      0.1036 * c ** 4) *
    5;
  return V(
    side * x,
    w.y + w.chord * w.thick * (t / 0.12) * 0.6 + 0.008,
    w.le - w.chord * c,
  );
};

function wing(M, side, lod) {
  const stations = WX.map((x) => {
    const w = wingAt(x);
    return {
      le: V(side * x, w.y, w.le),
      chord: w.chord,
      thick: w.thick,
      chordDir: V(0, 0, -1),
      up: V(0, 1, 0),
    };
  });
  loftAirfoil(M, stations, {
    pts: lod.wingPts,
    flip: side < 0,
    colorOf: (i, j, upper) => (upper ? PAL.white : PAL.belly),
  });
  // Winglet: a thin canted blade at the tip
  const tip = wingAt(5.8);
  const wl = [0, 1, 2, 3].map((k) => {
    const u = k / 3;
    return {
      le: V(
        side * (5.8 + 0.05 + 0.16 * u),
        tip.y + 0.62 * u,
        tip.le - 0.05 - 0.38 * u,
      ),
      chord: lerp(0.5, 0.2, u),
      thick: 0.07,
      chordDir: V(0, 0, -1),
      up: V(side, 0, 0),
    };
  });
  loftAirfoil(M, wl, {
    pts: Math.max(3, lod.wingPts >> 1),
    flip: side > 0,
    colorOf: () => PAL.blue,
  });
}

// Dark panel lines: slats, flaps, spoilers and ailerons
function wingLines(M, side) {
  const line = (x0, x1, c0, c1 = c0) =>
    M.tube(PAL.line, wingTop(x0, c0, side), wingTop(x1, c1, side), 0.0065);
  line(0.7, 5.5, 0.12); // slat line
  line(0.9, 3.3, 0.72); // flap trailing line
  line(1.1, 3.1, 0.58); // spoiler hinge
  line(4.1, 5.5, 0.74); // aileron
  for (const [x, c0, c1] of [
    [0.9, 0.72, 0.98],
    [3.3, 0.72, 0.9],
    [4.1, 0.74, 0.94],
    [5.5, 0.74, 0.9],
  ])
    M.tube(PAL.line, wingTop(x, c0, side), wingTop(x, c1, side), 0.0065);
}

// ---- fuselage ---------------------------------------------------------------------------
function fuselage(M, lod) {
  // Quads on the skin are written for the port side; starboard ones are
  // mirrored (reversed winding keeps them facing outward)
  const quadS = (s, color, p) =>
    s > 0
      ? M.quad(color, p[0], p[1], p[2], p[3])
      : M.quad(color, p[3], p[2], p[1], p[0]);
  const n = lod.rings;
  const zs = [];
  for (let i = 0; i < n; i++) {
    const s = i / (n - 1);
    zs.push(-6 + 12 * (0.5 - 0.5 * Math.cos(Math.PI * s))); // dense at both ends
  }
  const rings = zs.map((z) => {
    const f = fusAt(z);
    return { z, r: f.r, y: FY + f.y };
  });
  const segs = lod.segs;
  lathe(M, rings, {
    segs,
    colorOf: (i, j) => {
      const z = (zs[i] + zs[i + 1]) / 2;
      const deg = ((j + 0.5) * 360) / segs;
      if (z > 5.3) return PAL.radome;
      if (z < -3.7) return PAL.blue;
      if (z < 4.2 && ((deg > 92 && deg < 103) || (deg > 257 && deg < 268)))
        return PAL.blue;
      if (deg > 103 && deg < 257) return PAL.belly;
      return PAL.white;
    },
  });
  if (lod.far) return;

  // Cockpit glass: two windscreen panes, two side windows, glass trim
  for (const s of [1, -1]) {
    const q = (zA, aA, zB, aB, zC, aC, zD, aD, c = PAL.glass) =>
      M.quad(
        c,
        skin(zA, s * aA * D2R, 0.011),
        skin(zB, s * aB * D2R, 0.011),
        skin(zC, s * aC * D2R, 0.011),
        skin(zD, s * aD * D2R, 0.011),
      );
    // Windscreen panes (slanted, narrower at the top)
    if (s > 0) {
      q(4.45, 8, 4.2, 10, 4.22, 48, 4.5, 40);
      q(4.2, 55, 3.95, 58, 3.97, 76, 4.2, 72);
    } else {
      q(4.5, 40, 4.22, 48, 4.2, 10, 4.45, 8);
      q(4.2, 72, 3.97, 76, 3.95, 58, 4.2, 55);
    }
  }
  if (lod.windows) {
    // Passenger windows: a row on each side above the livery stripe
    const nWin = lod.fine ? 33 : 17;
    const pitch = lod.fine ? 0.2 : 0.4;
    const z0 = 3.1 - ((nWin - 1) * pitch) / 2 - 0.1;
    for (const s of [1, -1])
      for (let k = 0; k < nWin; k++) {
        const zc = z0 + k * pitch;
        if (zc > 2.7 && zc < 3.55 && s > 0) continue; // the forward door
        if (zc > -2.9 && zc < -1.9 && s < 0) continue; // the cargo door
        const w = pitch * 0.22;
        const a0 = 72 * D2R * s;
        const a1 = 82 * D2R * s;
        quadS(s, PAL.glass, [
          skin(zc - w, a0, 0.011),
          skin(zc + w, a0, 0.011),
          skin(zc + w, a1, 0.011),
          skin(zc - w, a1, 0.011),
        ]);
      }
    // Doors: a passenger door (port, forward) and a cargo door (starboard, aft)
    const door = (zA, zB, a0, a1, s, c) => {
      const p = (z, a, o) => skin(z, s * a * D2R, o);
      quadS(s, PAL.line, [
        p(zA - 0.03, a0 - 3, 0.009),
        p(zB + 0.03, a0 - 3, 0.009),
        p(zB + 0.03, a1 + 3, 0.009),
        p(zA - 0.03, a1 + 3, 0.009),
      ]);
      quadS(s, c, [
        p(zA, a0 - 5, 0.013),
        p(zB, a0 - 5, 0.013),
        p(zB, a1 + 5, 0.013),
        p(zA, a1 + 5, 0.013),
      ]);
    };
    door(2.75, 3.5, 55, 84, 1, shade(PAL.white, 0.96));
    door(-2.85, -1.95, 62, 96, -1, shade(PAL.white, 0.93));
    // Nose pitot tubes, tail beacon housing, APU exhaust
    for (const s of [1, -1])
      M.tube(
        PAL.steel,
        skin(5.0, s * 0.5, 0),
        skin(5.25, s * 0.5, 0.03),
        0.006,
      );
  }
  M.cyl(PAL.dark, 0, FY + 0.6, -5.98, 0.03, 0.065, 0.14, 8, Math.PI / 2);
}

// ---- tail planes ---------------------------------------------------------------------------
function tail(M, lod) {
  // Vertical fin and rudder
  const fin = [0, 1, 2, 3, 4].map((k) => {
    const u = k / 4;
    return {
      le: V(0, 1.35 + 2.2 * u, lerp(-3.25, -4.55, u)),
      chord: lerp(2.2, 0.85, u),
      thick: lerp(0.1, 0.07, u),
      chordDir: V(0, 0, -1),
      up: V(1, 0, 0),
    };
  });
  loftAirfoil(M, fin, {
    pts: Math.max(3, lod.wingPts >> 1),
    colorOf: (i, j) => (i === 3 ? PAL.white : PAL.blue),
  });
  const rudder = (u, c) => {
    const f = fin[0];
    const le = V(0, 1.35 + 2.2 * u, lerp(-3.25, -4.55, u));
    return le
      .addScaledVector(V(0, 0, -1), lerp(2.2, 0.85, u) * c)
      .add(V(0.075, 0, 0));
  };
  if (lod.lines) {
    for (const sx of [1, -1]) {
      const off = V(sx * 0.15, 0, 0);
      M.tube(
        PAL.navy,
        rudder(0.1, 0.7)
          .add(off)
          .sub(V(0.075, 0, 0)),
        rudder(0.98, 0.7)
          .add(off)
          .sub(V(0.075, 0, 0)),
        0.007,
      );
    }
  }
  // Tail planes
  const hs = (side) =>
    [0, 1, 2].map((k) => {
      const u = k / 2;
      return {
        le: V(side * (0.3 + 2.0 * u), 1.4 + 0.2 * u, lerp(-4.1, -5.1, u)),
        chord: lerp(1.15, 0.45, u),
        thick: 0.09,
        chordDir: V(0, 0, -1),
        up: V(0, 1, 0),
      };
    });
  for (const side of [1, -1])
    loftAirfoil(M, hs(side), {
      pts: Math.max(3, lod.wingPts >> 1),
      flip: side < 0,
      colorOf: (i, j, upper) => (upper ? PAL.white : PAL.belly),
    });
}

// ---- engines ----------------------------------------------------------------------------------
function nacelle(M, side, lod) {
  const x = side * 1.95;
  const y = 0.64;
  const z0 = 0.35; // centre offset along Z
  // Pylon to the wing
  M.box(PAL.white, x, y + 0.3, z0 - 0.1, 0.12, 0.34, 1.2);
  const prof = [
    [-0.5, 0.14],
    [-0.35, 0.22],
    [-0.1, 0.31],
    [0.25, 0.37],
    [0.8, 0.395],
    [1.3, 0.39],
    [1.55, 0.37],
    [1.66, 0.33],
  ];
  const segs = lod.engine > 1 ? 24 : 14;
  const rings = prof.map(([z, r]) => ({ z: z + z0, r }));
  const sub = new Mesher();
  lathe(sub, rings, {
    segs,
    colorOf: (i) =>
      i === 3 || i === 4
        ? shade(PAL.white, 0.97)
        : i >= 6
          ? PAL.lip
          : PAL.engine,
  });
  // Blue stripe around the cowl
  lathe(
    sub,
    [
      { z: 0.62 + z0, r: 0.3955 },
      { z: 0.78 + z0, r: 0.3955 },
    ],
    { segs, colorOf: () => PAL.blue },
  );
  // Inner intake wall
  lathe(
    sub,
    [
      { z: 1.66 + z0, r: 0.3 },
      { z: 1.4 + z0, r: 0.295 },
      { z: 1.12 + z0, r: 0.29 },
    ],
    { segs, colorOf: () => PAL.dark },
  );
  merge(M, sub, x, y, 0);
  // Fan disc, spinner and blades
  const fz = 1.12 + z0;
  M.cyl(PAL.dark, x, y, fz, 0.29, 0.29, 0.012, segs, Math.PI / 2);
  M.cyl(PAL.steel, x, y, fz + 0.08, 0.0, 0.075, 0.17, 10, Math.PI / 2);
  const blades = lod.engine > 1 ? 16 : 10;
  for (let k = 0; k < blades; k++) {
    const a = (k / blades) * Math.PI * 2;
    const a2 = a + (Math.PI / blades) * 0.8;
    const p = (rr, aa) =>
      V(x + Math.cos(aa) * rr, y + Math.sin(aa) * rr, fz + 0.012);
    M.quad(
      k % 2 ? 0x59616b : 0x3a4048,
      p(0.07, a),
      p(0.285, a - 0.05),
      p(0.285, a2),
      p(0.07, a2 - 0.02),
    );
  }
  // Exhaust plug
  M.cyl(PAL.dark, x, y, z0 - 0.62, 0.06, 0.13, 0.2, 10, Math.PI / 2);
}
// Copy a Mesher's vertices (offset in x / y) into another
function merge(M, sub, dx, dy, dz) {
  for (let i = 0; i < sub.pos.length; i += 3) {
    M.pos.push(sub.pos[i] + dx, sub.pos[i + 1] + dy, sub.pos[i + 2] + dz);
  }
  M.nor.push(...sub.nor);
  M.col.push(...sub.col);
}

// ---- landing gear ------------------------------------------------------------------------------
function gear(lod) {
  const M = new Mesher();
  const wheel = (x, y, z, r, w) => {
    const seg = lod.gear > 1 ? 16 : 10;
    M.cyl(PAL.rubber, x, y, z, r, r, w, seg, 0, 0, Math.PI / 2);
    M.cyl(
      PAL.hub,
      x + Math.sign(x) * (w / 2 + 0.002),
      y,
      z,
      r * 0.55,
      r * 0.55,
      0.012,
      seg,
      0,
      0,
      Math.PI / 2,
    );
  };
  // Nose gear: leg, a fork, two wheels, torque link, a small door
  const nz = 4.1;
  M.cyl(PAL.steel, 0, 0.42, nz, 0.026, 0.032, 0.5, 8);
  M.cyl(PAL.dark, 0, 0.3, nz, 0.036, 0.036, 0.14, 8);
  M.box(PAL.steel, 0, 0.2, nz, 0.2, 0.03, 0.05);
  wheel(-0.1, 0.16, nz, 0.16, 0.085);
  wheel(0.1, 0.16, nz, 0.16, 0.085);
  M.tube(PAL.steel, V(0, 0.45, nz - 0.03), V(0, 0.32, nz - 0.09), 0.012);
  M.box(PAL.belly, 0.2, 0.62, nz, 0.012, 0.3, 0.32);
  M.box(PAL.belly, -0.2, 0.62, nz, 0.012, 0.3, 0.32);
  // Main gear: a leg, a bogie beam and four wheels each side
  for (const s of [1, -1]) {
    const gx = s * 1.05;
    const gz = -0.55;
    M.cyl(PAL.steel, gx, 0.6, gz, 0.04, 0.05, 0.5, 8);
    M.cyl(PAL.dark, gx, 0.45, gz, 0.055, 0.055, 0.12, 8);
    M.box(PAL.steel, gx, 0.36, gz, 0.1, 0.045, 0.6);
    for (const dz of [-0.22, 0.22])
      for (const dx of [-0.13, 0.13]) wheel(gx + dx, 0.17, gz + dz, 0.17, 0.1);
    M.tube(
      PAL.steel,
      V(gx, 0.7, gz - 0.02),
      V(gx + s * 0.4, 0.82, gz - 0.2),
      0.016,
    );
    M.tube(
      PAL.steel,
      V(gx, 0.7, gz + 0.02),
      V(gx - s * 0.1, 0.5, gz + 0.3),
      0.012,
    );
    M.box(PAL.belly, s * 1.18, 0.62, gz, 0.014, 0.4, 0.55);
  }
  return M.build();
}

// ---- lamps -----------------------------------------------------------------------------------------
function lamps() {
  const w = wingAt(5.8);
  const tip = { y: w.y, z: w.le - w.chord * 0.5 };
  return [
    {
      p: [5.85, tip.y + 0.04, tip.z + 0.1],
      s: [0.06, 0.06, 0.09],
      color: 0xff3b30,
      kind: "port",
    },
    {
      p: [-5.85, tip.y + 0.04, tip.z + 0.1],
      s: [0.06, 0.06, 0.09],
      color: 0x1fdc6a,
      kind: "starboard",
    },
    { p: [0, 1.5, -5.9], s: [0.07, 0.07, 0.09], color: 0xfff1d0, kind: "tail" },
    // Anti-collision strobes at the wing tips and a beacon on the fuselage
    {
      p: [5.9, w.y + 0.62, tip.z - 0.2],
      s: [0.06, 0.06, 0.06],
      color: 0xffffff,
      kind: "strobe",
    },
    {
      p: [-5.9, w.y + 0.62, tip.z - 0.2],
      s: [0.06, 0.06, 0.06],
      color: 0xffffff,
      kind: "strobe",
    },
    {
      p: [0, FY + R + 0.03, 0.2],
      s: [0.09, 0.05, 0.09],
      color: 0xff3b30,
      kind: "beacon",
    },
    {
      p: [0, FY - R - 0.02, 0.2],
      s: [0.09, 0.05, 0.09],
      color: 0xff3b30,
      kind: "beacon",
    },
  ];
}

export function buildPlane(lodName = "high") {
  const lod = LODS[lodName] || LODS.high;
  const M = new Mesher();
  fuselage(M, lod);
  for (const side of [1, -1]) {
    wing(M, side, lod);
    if (lod.lines) wingLines(M, side);
    if (lod.engine) nacelle(M, side, lod);
  }
  tail(M, lod);
  // Belly fairing where the wing meets the body
  if (!lod.far) M.ell(PAL.belly, 0, 0.7, 0.15, 0.6, 0.25, 1.7, 12, 6);
  if (lod.far) {
    // Compact engines for the markers
    for (const s of [1, -1])
      M.cyl(PAL.engine, s * 1.95, 0.64, 0.5, 0.36, 0.36, 1.7, 6, Math.PI / 2);
  } else if (!lod.engine) {
    for (const s of [1, -1]) {
      M.cyl(PAL.engine, s * 1.95, 0.64, 0.5, 0.37, 0.37, 1.9, 8, Math.PI / 2);
    }
  }
  const body = M.build();
  const g = lod.gear ? gear(lod) : null;
  return {
    body,
    gear: g,
    lamps: lamps(),
    dims: PLANE,
    triangles:
      body.attributes.position.count / 3 +
      (g ? g.attributes.position.count / 3 : 0),
  };
}

export { smooth };
