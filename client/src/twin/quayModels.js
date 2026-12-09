import { Matrix4, Vector3 } from "three";
import { CONTAINER_COLORS, CONTAINER } from "./shipModels.js";
import { Mesher, mix, rng, shade } from "./shapes.js";
import { STUDIO } from "./studioPalette.js";

// Static scenery of the two pads, baked in WORLD space into ONE vertex-
// coloured geometry (one draw call), plus the lamps and the container slots
// that are instanced elsewhere.
//
//   quay   a water slip between two raised quays: fender pads, bollards with
//          painted rings, crane rails, edge and hatching paint, light masts,
//          a ship-to-shore gantry crane (lattice legs, boom, trolley, cables,
//          a hanging container) and stacks of containers on the far quay
//   apron  taxi / stand / restraint-line paint, hazard hatching, a ground
//          power unit with its cable, air stairs, a baggage tug with carts,
//          a cargo loader, a fuel truck, cones, chocks and light masts
//
// Both are modelled in the pad's own frame (+Z toward the sea / the plane's
// nose, +X to port), then placed with the pad's centre and heading.

export const QUAY = {
  halfChannel: 2.8, // half-width of the water between the quays
  halfLength: 8,
  top: 0.9, // height of the quay decks
  water: 0.56, // water surface (matches the ship's draught)
};

const PAL = {
  concrete: 0xc3c7cc,
  concreteDark: 0xa4a9b0,
  yellow: STUDIO.safety,
  white: 0xe9ecef,
  rubber: 0x1b1d21,
  steel: 0xa5adb8,
  dark: 0x2b3038,
  crane: 0x3d6f9a,
  craneLight: 0xdfe3e8,
  orange: 0xe0702a,
  glass: 0x16212c,
};

const V = (x, y, z) => new Vector3(x, y, z);
const lamp = (p, s, color = 0xfff4d6) => ({ p, s, color, kind: "mast" });

// ---- quay ---------------------------------------------------------------------------------
function quay(M, rect, fine) {
  const lamps = [];
  const slots = []; // local { x, y, z, color }
  const H = QUAY.halfLength;
  const cw = QUAY.halfChannel;
  const T = QUAY.top;
  const rand = rng(17);

  for (const s of [1, -1]) {
    // Quay deck, a darker cap on the water edge and the yellow edge paint
    M.box(PAL.concrete, s * (cw + 1.6), T / 2, 0.3, 3.2, T, 2 * H + 1.2);
    M.box(
      PAL.concreteDark,
      s * (cw + 0.09),
      T - 0.02,
      0.3,
      0.18,
      0.05,
      2 * H + 1.2,
    );
    M.box(PAL.yellow, s * (cw + 0.3), T + 0.003, 0.3, 0.12, 0.006, 2 * H + 1.2);
    // Fender pads on the water face, with a backing plate
    const step = fine ? 1.5 : 3;
    for (let z = -H + 0.8; z <= H; z += step) {
      M.cyl(
        PAL.rubber,
        s * (cw - 0.07),
        0.38,
        z,
        0.09,
        0.09,
        0.55,
        fine ? 10 : 6,
      );
      M.box(PAL.concreteDark, s * (cw - 0.02), 0.38, z, 0.06, 0.6, 0.2);
    }
    // Bollards with a painted ring, and light masts at the corners
    for (const z of [-6.6, -3.4, 3.4, 6.6]) {
      M.cyl(PAL.yellow, s * 3.35, T + 0.004, z, 0.26, 0.26, 0.008, 14);
      M.cyl(PAL.dark, s * 3.35, T + 0.1, z, 0.1, 0.14, 0.2, 10);
      M.cyl(PAL.steel, s * 3.35, T + 0.23, z, 0.14, 0.1, 0.07, 10);
    }
    for (const z of [-7.2, 7.2]) {
      const mx = s * 5.2;
      M.cyl(PAL.steel, mx, T + 2.5, z, 0.045, 0.07, 5, 8);
      M.box(PAL.dark, mx, T + 5.05, z, 0.5, 0.1, 0.3);
      lamps.push(lamp([mx, T + 4.95, z], [0.42, 0.06, 0.22]));
    }
    // Hazard hatching across the seaward end of the quay
    for (let k = 0; k < 7; k++) {
      const x0 = s * (cw + 0.4 + k * 0.38);
      M.quad(
        PAL.yellow,
        V(x0, T + 0.004, H + 0.2),
        V(x0 + s * 0.2, T + 0.004, H + 0.2),
        V(x0 + s * 0.2 + s * 0.38, T + 0.004, H + 0.65),
        V(x0 + s * 0.38, T + 0.004, H + 0.65),
      );
    }
  }
  // Closing wall at the factory end with two bollards
  M.box(PAL.concrete, 0, T / 2, -H - 0.3, 2 * cw + 0.2, T, 0.6);
  M.box(PAL.concreteDark, 0, T - 0.02, -H - 0.3, 2 * cw + 0.2, 0.05, 0.64);
  for (const x of [-1.4, 1.4])
    M.cyl(PAL.dark, x, T + 0.1, -H - 0.3, 0.1, 0.14, 0.2, 10);

  // ---- ship-to-shore crane on the +X quay --------------------------------------------------
  const cz = 1.5;
  const legX = [3.1, 5.7];
  const topY = 8.0;
  const base = T;
  const blue = PAL.crane;
  const beam = (a, b, r = 0.03, c = blue) => M.tube(c, a, b, r, 4);
  for (const fz of [cz - 1.0, cz + 1.0]) {
    for (const lx of legX) {
      M.box(blue, lx, base + (topY - base) / 2, fz, 0.18, topY - base, 0.18);
      M.box(PAL.dark, lx, base + 0.08, fz, 0.34, 0.16, 0.34); // bogie
    }
    // Cross beams and diagonals of the frame
    M.box(
      blue,
      (legX[0] + legX[1]) / 2,
      topY,
      fz,
      legX[1] - legX[0] + 0.3,
      0.2,
      0.2,
    );
    M.box(
      blue,
      (legX[0] + legX[1]) / 2,
      base + 3.4,
      fz,
      legX[1] - legX[0],
      0.12,
      0.12,
    );
    beam(V(legX[0], base + 0.2, fz), V(legX[1], base + 3.4, fz), 0.035);
    beam(V(legX[1], base + 0.2, fz), V(legX[0], base + 3.4, fz), 0.035);
    if (fine) {
      beam(V(legX[0], base + 3.4, fz), V(legX[1], topY, fz), 0.03);
      beam(V(legX[1], base + 3.4, fz), V(legX[0], topY, fz), 0.03);
    }
  }
  // Rails and the stays between the two frames
  for (const lx of legX) {
    M.box(PAL.dark, lx, T + 0.015, cz, 0.08, 0.03, 2 * H);
    beam(V(lx, base + 3.4, cz - 1), V(lx, base + 3.4, cz + 1), 0.04);
    if (fine) beam(V(lx, topY - 0.1, cz - 1), V(lx, topY - 0.1, cz + 1), 0.04);
  }
  // Boom: two lattice girders reaching out over the water (top / bottom
  // chords with zigzag diagonals), cross bars every metre
  const x0 = 3.1;
  const x1 = -3.1;
  const yTop = topY + 0.35;
  const yBot = topY - 0.1;
  for (const gz of [cz - 1.0, cz + 1.0]) {
    beam(V(x0, yTop, gz), V(x1, yTop + 0.35, gz), 0.04);
    beam(V(x0, yBot, gz), V(x1, yBot + 0.2, gz), 0.04);
    const n = fine ? 12 : 6;
    for (let k = 0; k < n; k++) {
      const a = k / n;
      const b = (k + 1) / n;
      const ya = yBot + 0.2 * a;
      const yb = yBot + 0.2 * b;
      const ta = yTop + 0.35 * a;
      const tb = yTop + 0.35 * b;
      const xa = x0 + (x1 - x0) * a;
      const xb = x0 + (x1 - x0) * b;
      if (k % 2 === 0) beam(V(xa, ya, gz), V(xb, tb, gz), 0.015);
      else beam(V(xa, ta, gz), V(xb, yb, gz), 0.015);
    }
  }
  for (let k = 0; k <= (fine ? 12 : 6); k++) {
    const a = k / (fine ? 12 : 6);
    const x = x0 + (x1 - x0) * a;
    beam(V(x, yTop + 0.35 * a, cz - 1), V(x, yTop + 0.35 * a, cz + 1), 0.015);
  }
  // Back-reach, machinery house with a cab, and the upper stays
  M.box(PAL.craneLight, 5.9, topY + 0.55, cz, 1.7, 0.9, 2.5);
  M.box(PAL.glass, 5.05, topY + 0.65, cz + 1.26, 0.6, 0.35, 0.02);
  M.box(PAL.dark, 5.9, topY + 1.03, cz, 1.7, 0.06, 2.55);
  beam(V(2.6, yTop + 0.3, cz), V(4.9, topY + 1.8, cz), 0.02, PAL.steel);
  lamps.push({
    p: [5.9, topY + 1.15, cz],
    s: [0.08, 0.08, 0.08],
    color: 0xff3b30,
    kind: "beacon",
  });
  // Trolley with its hoist and a container hanging over the ship
  const tx = 0.7;
  M.box(PAL.craneLight, tx, yTop + 0.55, cz, 0.7, 0.3, 1.2);
  M.box(PAL.dark, tx, yTop + 0.34, cz, 0.8, 0.12, 2.2);
  const hang = 6.15;
  M.box(PAL.dark, tx, hang + 0.42, cz, 0.7, 0.07, 0.34); // spreader
  for (const dx of [-0.3, 0.3])
    for (const dz of [-0.14, 0.14])
      M.tube(
        PAL.steel,
        V(tx + dx * 0.5, yTop + 0.3, cz + dz),
        V(tx + dx, hang + 0.42, cz + dz),
        0.008,
        4,
      );
  slots.push({ x: tx, y: hang + 0.06, z: cz, color: 0xd6a21f, rot: 0 });

  // ---- container yard on the -X quay -----------------------------------------------------------
  const cols = fine ? 4 : 3;
  for (let b = 0; b < 6; b++) {
    for (let c = 0; c < cols; c++) {
      // At most two high: taller stacks hide the ship's hull from the quay side
      const tiers = 1 + Math.floor(rand() * 2);
      const color =
        CONTAINER_COLORS[Math.floor(rand() * CONTAINER_COLORS.length)];
      if (rand() < 0.12) continue;
      for (let k = 0; k < tiers; k++)
        slots.push({
          x: -3.45 - c * 0.6,
          y: T + CONTAINER.h / 2 + 0.01 + k * 0.58,
          z: -6.5 + b * 1.3,
          color: mix(color, 0xffffff, rand() * 0.16 - 0.05),
        });
    }
  }
  // Painted bays under the yard, and a few pallets of lashing gear
  for (let b = 0; b < 6; b++)
    M.box(PAL.white, -4.35, T + 0.003, -6.5 + b * 1.3 - 0.65, 2.7, 0.004, 0.04);
  if (fine) {
    M.box(PAL.dark, -5.35, T + 0.1, 3.5, 0.5, 0.2, 0.7);
    M.box(PAL.orange, -4.7, T + 0.12, 3.9, 0.3, 0.24, 0.3);
  }
  return { lamps, slots };
}

// ---- apron -----------------------------------------------------------------------------------
const cone = (M, x, z) => {
  M.cyl(PAL.orange, x, 0.12, z, 0.012, 0.065, 0.2, 8);
  M.cyl(PAL.white, x, 0.12, z, 0.036, 0.045, 0.04, 8);
  M.box(PAL.orange, x, 0.035, z, 0.14, 0.012, 0.14);
};
const wheel = (M, x, y, z, r, w) => {
  M.cyl(PAL.rubber, x, y, z, r, r, w, 10, 0, 0, Math.PI / 2);
  M.cyl(
    0x9aa3ad,
    x + Math.sign(x || 1) * 0,
    y,
    z,
    r * 0.5,
    r * 0.5,
    w + 0.01,
    8,
    0,
    0,
    Math.PI / 2,
  );
};
const outline = (M, c, x, z, w, d, t = 0.05) => {
  const y = 0.04;
  M.box(c, x, y, z - d / 2, w, 0.004, t);
  M.box(c, x, y, z + d / 2, w, 0.004, t);
  M.box(c, x - w / 2, y, z, t, 0.004, d);
  M.box(c, x + w / 2, y, z, t, 0.004, d);
};

function apron(M, rect, fine) {
  const lamps = [];
  const hx = rect.w / 2;
  const hz = rect.d / 2;
  const y = 0.04;
  // Paint: edge line, centre line to the nose stop, stop bar, restraint lines
  outline(M, PAL.yellow, 0, 0, rect.w - 0.5, rect.d - 0.5, 0.12);
  M.box(PAL.yellow, 0, y, 0, 0.14, 0.004, rect.d - 0.8);
  M.box(PAL.yellow, 0, y, hz - 0.55, 1.6, 0.004, 0.14);
  for (const s of [1, -1]) {
    // Wing-tip clearance marks and a centre arrow head at the nose end
    M.quad(
      PAL.yellow,
      V(s * 0.0, y, hz - 0.9),
      V(s * 0.5, y, hz - 1.5),
      V(s * 0.5, y, hz - 1.3),
      V(0, y, hz - 0.7),
    );
  }
  outline(M, 0xc8453f, 0, 0, 16.4, rect.d - 1.4, 0.06); // equipment restraint area
  // Hazard hatching behind the tail (jet blast) and ahead of the nose
  for (let k = 0; k < 9; k++) {
    const x = -2.1 + k * 0.5;
    for (const z of [-hz + 0.35]) {
      M.quad(
        PAL.yellow,
        V(x, y, z - 0.25),
        V(x + 0.22, y, z - 0.25),
        V(x + 0.5, y, z + 0.25),
        V(x + 0.28, y, z + 0.25),
      );
    }
  }
  // Parking boxes for the ground equipment
  const gpuX = 1.5;
  const gpuZ = 4.5;
  outline(M, PAL.white, gpuX, gpuZ, 0.8, 1.3);
  outline(M, PAL.white, 2.1, 3.1, 1.8, 1.0);
  outline(M, PAL.white, 3.6, -4.6, 1.0, 3.2);
  outline(M, PAL.white, -2.4, -2.4, 1.5, 1.4);
  outline(M, PAL.white, -4.5, -1.2, 1.1, 2.6);

  // Ground power unit: a yellow body with a louvre, a handle, wheels and a
  // cable lying toward the nose gear
  M.box(PAL.yellow, gpuX, 0.32, gpuZ, 0.56, 0.4, 0.95);
  M.box(PAL.dark, gpuX, 0.54, gpuZ - 0.1, 0.5, 0.06, 0.6);
  for (let k = 0; k < 4; k++)
    M.box(PAL.dark, gpuX + 0.285, 0.3, gpuZ - 0.3 + k * 0.2, 0.01, 0.2, 0.1);
  M.box(PAL.steel, gpuX, 0.5, gpuZ + 0.49, 0.4, 0.1, 0.02);
  for (const s of [1, -1]) wheel(M, gpuX + s * 0.3, 0.1, gpuZ - 0.3, 0.1, 0.06);
  M.tube(
    PAL.dark,
    V(gpuX - 0.2, 0.2, gpuZ - 0.5),
    V(gpuX - 0.2, 0.34, gpuZ - 0.85),
    0.014,
    5,
  );
  if (fine) {
    const pts = [
      V(gpuX - 0.28, 0.12, gpuZ + 0.2),
      V(gpuX - 0.7, 0.035, gpuZ + 0.1),
      V(gpuX - 1.0, 0.035, gpuZ - 0.35),
      V(0.25, 0.035, 3.7),
      V(0.05, 0.4, 3.6),
    ];
    for (let k = 0; k < pts.length - 1; k++)
      M.tube(0x23262b, pts[k], pts[k + 1], 0.016, 5);
  }

  // Air stairs at the forward port door: platform, steps, rails, chassis
  const sx0 = 1.0;
  const sz = 3.12;
  M.box(PAL.white, sx0 + 0.25, 0.94, sz, 0.55, 0.05, 0.62);
  for (let i = 0; i < 8; i++)
    M.box(
      0xcfd5db,
      sx0 + 0.58 + i * 0.2,
      0.86 - i * 0.105,
      sz,
      0.2,
      0.04,
      0.55,
    );
  for (const s of [-1, 1]) {
    M.tube(
      PAL.steel,
      V(sx0 + 0.5, 0.9, sz + s * 0.29),
      V(sx0 + 2.2, 0.06, sz + s * 0.29),
      0.018,
      4,
    );
    M.tube(
      PAL.steel,
      V(sx0 + 0.0, 1.62, sz + s * 0.3),
      V(sx0 + 0.55, 1.62, sz + s * 0.3),
      0.014,
      4,
    );
    M.tube(
      PAL.steel,
      V(sx0 + 0.55, 1.62, sz + s * 0.3),
      V(sx0 + 2.2, 0.86, sz + s * 0.3),
      0.014,
      4,
    );
    if (fine) {
      for (const dx of [0.0, 0.55, 1.4])
        M.tube(
          PAL.steel,
          V(sx0 + dx, 0.95 - dx * 0.0, sz + s * 0.3),
          V(sx0 + dx, 1.62 - dx * 0.4, sz + s * 0.3),
          0.01,
          4,
        );
      M.tube(
        PAL.steel,
        V(sx0 + 0.0, 1.3, sz + s * 0.3),
        V(sx0 + 0.55, 1.3, sz + s * 0.3),
        0.01,
        4,
      );
    }
  }
  M.box(0xe3e6ea, sx0 + 0.45, 0.45, sz, 0.8, 0.8, 0.7);
  M.box(PAL.crane, sx0 + 0.45, 0.8, sz, 0.82, 0.12, 0.72);
  for (const dz of [-0.28, 0.28]) wheel(M, sx0 + 0.55, 0.1, sz + dz, 0.1, 0.06);
  M.box(PAL.glass, sx0 + 0.86, 0.5, sz, 0.01, 0.3, 0.5);

  // Baggage tug with two carts
  const tx = 3.6;
  M.box(STUDIO.amber, tx, 0.26, -3.8, 0.55, 0.28, 0.9);
  M.box(0xc98418, tx, 0.42, -4.05, 0.5, 0.12, 0.45);
  for (const [dx, dz] of [
    [-1, 1],
    [1, 1],
    [-1, -1],
    [1, -1],
  ])
    wheel(M, tx + dx * 0.3, 0.1, -3.8 + dz * 0.3, 0.1, 0.07);
  for (const dx of [-0.24, 0.24])
    M.box(PAL.dark, tx + dx, 0.6, -3.62, 0.03, 0.34, 0.03);
  M.box(PAL.dark, tx, 0.78, -3.7, 0.56, 0.03, 0.5);
  M.box(PAL.glass, tx, 0.56, -3.35, 0.4, 0.2, 0.01);
  M.box(PAL.dark, tx, 0.26, -3.3, 0.5, 0.1, 0.06);
  M.box(0x1fdc6a, tx, 0.84, -3.7, 0.04, 0.03, 0.04);
  const bagColors = [
    0x8e3b3b, 0x294a75, 0x4d4d52, 0x5b8a3d, 0xb7501f, 0x7b8793,
  ];
  for (let c = 0; c < 2; c++) {
    const cz = -5.0 - c * 1.3;
    M.box(PAL.dark, tx, 0.17, cz, 0.62, 0.05, 1.1);
    for (const [dx, dz] of [
      [-1, 1],
      [1, 1],
      [-1, -1],
      [1, -1],
    ])
      wheel(M, tx + dx * 0.32, 0.07, cz + dz * 0.42, 0.07, 0.05);
    M.tube(PAL.steel, V(tx, 0.18, cz + 0.55), V(tx, 0.2, cz + 0.85), 0.015, 4);
    for (let k = 0; k < 4; k++) {
      const b = bagColors[(c * 3 + k) % bagColors.length];
      M.box(
        b,
        tx + (k % 2 ? 0.14 : -0.14),
        0.3 + (k > 1 ? 0.2 : 0),
        cz + (k % 2 ? 0.15 : -0.2),
        0.24,
        0.2,
        0.32,
      );
    }
  }
  if (fine) {
    for (const z of [-3.2, -4.2])
      M.tube(PAL.dark, V(tx, 0.22, z - 0.2), V(tx, 0.22, z - 0.45), 0.012, 4);
  }

  // Cargo loader at the aft starboard door: chassis, scissor lift, platform
  const lx = -1.95;
  const lz = -2.4;
  M.box(0xdfe3e8, lx - 0.9, 0.36, lz, 1.0, 0.36, 1.1);
  M.box(PAL.crane, lx - 1.15, 0.7, lz + 0.35, 0.5, 0.32, 0.42);
  M.box(PAL.glass, lx - 1.15, 0.75, lz + 0.57, 0.38, 0.2, 0.01);
  for (const [dx, dz] of [
    [-0.9, 0.42],
    [-0.9, -0.42],
    [-1.35, 0.42],
    [-1.35, -0.42],
  ])
    wheel(M, lx + dx + 0.2, 0.12, lz + dz, 0.12, 0.08);
  M.tube(
    PAL.steel,
    V(lx - 0.5, 0.52, lz - 0.4),
    V(lx + 0.3, 0.92, lz - 0.4),
    0.025,
  );
  M.tube(
    PAL.steel,
    V(lx - 0.5, 0.52, lz + 0.4),
    V(lx + 0.3, 0.92, lz + 0.4),
    0.025,
  );
  M.tube(
    PAL.steel,
    V(lx + 0.3, 0.52, lz - 0.4),
    V(lx - 0.5, 0.92, lz - 0.4),
    0.02,
  );
  M.tube(
    PAL.steel,
    V(lx + 0.3, 0.52, lz + 0.4),
    V(lx - 0.5, 0.92, lz + 0.4),
    0.02,
  );
  M.box(PAL.steel, lx, 0.97, lz, 0.78, 0.06, 1.0);
  for (let k = 0; k < 6; k++)
    M.cyl(
      PAL.dark,
      lx,
      1.01,
      lz - 0.42 + k * 0.17,
      0.025,
      0.025,
      0.7,
      6,
      0,
      0,
      Math.PI / 2,
    );
  for (const s of [-1, 1])
    M.box(PAL.yellow, lx - 0.1, 1.1, lz + s * 0.5, 0.5, 0.04, 0.02);
  M.box(PAL.yellow, lx - 0.4, 1.05, lz, 0.02, 0.2, 0.98);
  M.box(PAL.dark, lx + 0.4, 0.98, lz, 0.05, 0.08, 1.0); // bumper

  // Fuel truck under the starboard wing: tank, stripes, cab, six wheels
  const fx = -4.5;
  const fzc = -1.2;
  M.box(PAL.dark, fx, 0.2, fzc, 0.55, 0.1, 2.3);
  M.cyl(
    0xe8ebef,
    fx,
    0.47,
    fzc - 0.15,
    0.27,
    0.27,
    1.5,
    fine ? 18 : 10,
    Math.PI / 2,
  );
  M.cyl(
    STUDIO.amber,
    fx,
    0.47,
    fzc - 0.15,
    0.275,
    0.275,
    0.14,
    18,
    Math.PI / 2,
  );
  M.cyl(0xc8453f, fx, 0.47, fzc + 0.2, 0.275, 0.275, 0.05, 18, Math.PI / 2);
  M.box(0x4a5360, fx, 0.45, fzc + 1.05, 0.5, 0.5, 0.45);
  M.box(PAL.glass, fx, 0.55, fzc + 1.28, 0.42, 0.2, 0.01);
  M.box(PAL.steel, fx, 0.74, fzc - 0.15, 0.2, 0.05, 1.2);
  M.box(PAL.dark, fx, 0.37, fzc - 0.95, 0.4, 0.3, 0.1);
  M.cyl(PAL.steel, fx, 0.52, fzc - 1.0, 0.1, 0.1, 0.12, 10, 0, 0, Math.PI / 2);
  for (const s of [-1, 1])
    for (const dz of [-0.75, -0.2, 0.95])
      wheel(M, fx + s * 0.3, 0.13, fzc + dz, 0.13, 0.09);
  if (fine) {
    M.tube(
      0x23262b,
      V(fx + 0.12, 0.2, fzc - 1.1),
      V(fx + 0.45, 0.04, fzc - 1.4),
      0.02,
      5,
    );
    M.tube(
      0x23262b,
      V(fx + 0.45, 0.04, fzc - 1.4),
      V(fx + 1.2, 0.04, fzc - 0.6),
      0.02,
      5,
    );
    M.tube(
      PAL.steel,
      V(fx - 0.18, 0.24, fzc + 0.7),
      V(fx - 0.18, 0.7, fzc + 0.7),
      0.01,
      4,
    );
  }
  // Chocks at the gear, cones around the equipment
  for (const [x, z] of [
    [0.28, 4.1],
    [-0.28, 4.1],
    [1.33, -0.35],
    [0.78, -0.35],
    [-0.78, -0.35],
    [-1.33, -0.35],
  ]) {
    M.box(PAL.yellow, x, 0.05, z, 0.05, 0.1, 0.16);
  }
  const cones = [
    [0.75, 5.2],
    [2.3, 5.5],
    [-0.75, 5.2],
    [3.2, 2.4],
    [0.9, 1.9],
    [-3.2, -3.4],
    [-1.4, -3.3],
    [4.5, -3.0],
    [4.5, -6.2],
    [-5.6, -0.4],
    [-5.6, -2.4],
    [2.9, 3.9],
  ];
  for (const [x, z] of cones.slice(0, fine ? cones.length : 6)) cone(M, x, z);
  // Light masts
  for (const [mx, mz] of [
    [hx - 1.1, hz - 1.0],
    [-hx + 1.1, -hz + 1.0],
  ]) {
    M.cyl(PAL.steel, mx, 2.6, mz, 0.04, 0.065, 5.2, 8);
    M.box(PAL.dark, mx, 5.25, mz, 0.5, 0.1, 0.3);
    lamps.push(lamp([mx, 5.15, mz], [0.42, 0.06, 0.22]));
  }
  return { lamps, slots: [] };
}

// ---- both pads, baked in world space --------------------------------------------------------
// pads: [{ kind: 'berth'|'apron', rect, psi }]. Returns { geometry, lamps, slots }
// with lamps / slots in world coordinates ({ p, s, color } / { m, color }).
export function buildPadStatics(pads, { fine = true, y0 = 0 } = {}) {
  const world = new Mesher();
  const lamps = [];
  const slots = [];
  for (const pad of pads) {
    const local = new Mesher();
    const out =
      pad.kind === "berth"
        ? quay(local, pad.rect, fine)
        : apron(local, pad.rect, fine);
    const m = new Matrix4()
      .makeRotationY(pad.psi)
      .setPosition(pad.rect.x, y0, pad.rect.z);
    world.append(local, m);
    for (const l of out.lamps) {
      lamps.push({
        ...l,
        p: V(...l.p)
          .applyMatrix4(m)
          .toArray(),
        rot: pad.psi,
      });
    }
    for (const s of out.slots) {
      const sm = new Matrix4()
        .makeRotationY(s.rot || 0)
        .setPosition(s.x, s.y, s.z)
        .premultiply(m);
      slots.push({ m: sm, color: s.color });
    }
  }
  return { geometry: world.build(), lamps, slots };
}

export { shade };
