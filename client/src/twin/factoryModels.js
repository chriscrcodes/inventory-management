import { Matrix4 } from "three";
import { Parts, buildBay, buildLoad, shade } from "./warehouseModels.js";
import { STUDIO } from "./studioPalette.js";

// Procedural models of the factory floor, in the style of warehouseModels.js:
// every builder returns ONE merged BufferGeometry with a per-vertex `color`
// attribute (use with a material that has vertexColors: true). Nothing here
// touches the DOM or the GPU.
//
// Conventions: metres, origin on the floor. A machine model is centred on its
// footprint (x = flow direction, z = depth), faces +Z (the side the home camera
// sees) and is built to the footprint (W x D) and body height (H) the scene
// derives from CLASS_SHAPE, so hover / outline / picking boxes match it. Parts
// may stand taller than H (chimneys, gantries, magazines); the scene reads the
// real extent from the geometry's bounding box.
//
// State is never painted on a machine: the andon tower (see TOWER) carries the
// lamps and the scene adds a base plate around machines that need attention.
// Body colours are neutral greys with a per-class accent that is NOT one of
// the six state hues.

// ---- palette (sRGB hex) --------------------------------------------------------------
const K = {
  white: 0xe6e9ed,
  light: 0xd5dae0,
  panel: 0xc2c8d0,
  mid: 0x9aa3ad,
  steel: STUDIO.steel,
  dark: 0x4a5360,
  graphite: STUDIO.graphite,
  black: 0x1b1d21,
  glass: 0x26313e, // dark window pane (opaque: no extra draw call)
  safety: STUDIO.safety,
  slate: 0x4b6584,
  teal: 0x3f7f86,
  orange: STUDIO.rackBeam,
  copper: 0xb87333,
  box: STUDIO.box,
  tape: 0xe9dfc9,
  label: 0xf3f4f6,
  wood: 0xb98d5a,
  granite: 0x3a3f46,
  pcb: 0x3b5b73,
  screen: 0x2f4358,
};

// ---- andon tower ------------------------------------------------------------------------
// Three stacked lenses (bottom = green family, middle = amber family, top = red)
// on a pole at the front-left corner of every machine. The static pole and
// separators are part of the machine geometry; the lenses are instanced and
// driven by the scene (colour by state, flash, blink).
export const TOWER = {
  lens: 0.3,
  radius: 0.22,
  pitch: 0.31,
  pole: 0.45,
  inset: 0.4,
};
// Lens centre (local to the machine centre) of segment 0..2
export const towerLensPos = (W, D, H, seg) => [
  -W / 2 + TOWER.inset,
  H + TOWER.pole + 0.02 + TOWER.lens / 2 + seg * TOWER.pitch,
  D / 2 - TOWER.inset,
];
// Off-state hue of each lens (a dim version is drawn when it is not lit)
export const TOWER_LENS_HEX = [STUDIO.active, STUDIO.amber, STUDIO.red];

function addTower(P, W, D, H, cornerY) {
  const [x, , z] = towerLensPos(W, D, H, 0);
  const top = H + TOWER.pole;
  const len = Math.max(0.1, top - cornerY);
  P.box(K.graphite, x, cornerY + 0.015, z, 0.34, 0.03, 0.34); // mount plate
  P.cyl(K.graphite, x, cornerY + len / 2, z, 0.035, 0.035, len, 8);
  for (let k = 0; k <= 3; k++) {
    // Separator discs under each lens and a cap on top
    P.cyl(
      K.graphite,
      x,
      top + 0.01 + k * TOWER.pitch,
      z,
      TOWER.radius + 0.01,
      TOWER.radius + 0.01,
      0.02,
      12,
    );
  }
  P.cyl(K.black, x, top + 0.06 + 3 * TOWER.pitch, z, 0.1, 0.17, 0.08, 12); // cap
}

// ---- small part helpers ------------------------------------------------------------------
// A window on a face: dark pane with a thin frame. dir: '+z' | '-z' | '+x' | '-x'
// (the face it is on); (x, y, z) is the centre ON that face's plane.
function win(P, x, y, z, w, h, dir = "+z", pane = K.glass) {
  const ry = { "+z": 0, "-z": Math.PI, "+x": Math.PI / 2, "-x": -Math.PI / 2 }[
    dir
  ];
  const nx = Math.sin(ry);
  const nz = Math.cos(ry);
  // Local frame: u runs along the face, n along its normal
  const ux = Math.cos(ry);
  const uz = -Math.sin(ry);
  const at = (u, v, n) => [x + ux * u + nx * n, y + v, z + uz * u + nz * n];
  P.quad(pane, ...at(0, 0, 0.006), w, h, ry);
  const t = 0.05;
  for (const sy of [-1, 1])
    P.box(
      K.graphite,
      ...at(0, (sy * (h + t)) / 2, 0.012),
      w + 2 * t,
      t,
      0.03,
      0,
      ry,
    );
  for (const sx of [-1, 1])
    P.box(K.graphite, ...at((sx * (w + t)) / 2, 0, 0.012), t, h, 0.03, 0, ry);
}
// Slats of an air vent / louvre on the +Z face
function louvres(P, x, y, z, w, h, n, col = K.dark) {
  for (let i = 0; i < n; i++)
    P.box(col, x, y - h / 2 + ((i + 0.5) * h) / n, z, w, (h / n) * 0.45, 0.03);
}
// Pull handle on a face looking +Z
function handleZ(P, x, y, z, len, vertical = true) {
  const w = vertical ? 0.035 : len;
  const h = vertical ? len : 0.035;
  P.box(K.steel, x, y, z + 0.05, w, h, 0.03);
  const o = len / 2 - 0.04;
  for (const s of [-1, 1])
    P.box(
      K.steel,
      x + (vertical ? 0 : s * o),
      y + (vertical ? s * o : 0),
      z + 0.025,
      0.03,
      0.03,
      0.05,
    );
}
// Operator panel: a screen on a bracket (facing +Z, tilted back a little)
function hmi(P, x, y, z, w = 0.42, h = 0.3) {
  P.box(K.graphite, x, y - 0.22, z - 0.05, 0.06, 0.44, 0.06);
  P.round(K.graphite, x, y, z, w, h, 0.06, 0.02);
  P.quad(K.screen, x, y, z + 0.034, w - 0.06, h - 0.06);
  P.quad(K.teal, x, y + 0.07, z + 0.036, w - 0.2, 0.05);
}
// Painted enclosure with a graphite plinth (plus 4 levelling feet)
function cabinet(P, x, z, w, d, y0, y1, col, plinth = 0.1) {
  P.round(
    col,
    x,
    y0 + plinth + (y1 - y0 - plinth) / 2,
    z,
    w,
    y1 - y0 - plinth,
    d,
    0.04,
  );
  P.box(K.graphite, x, y0 + plinth / 2, z, w - 0.14, plinth, d - 0.14);
}
// Roof lip (a thin darker slab) so a flat top reads as a lid
const lid = (P, x, y, z, w, d, col = K.mid) =>
  P.box(col, x, y, z, w + 0.03, 0.03, d + 0.03);
// A reel / drum lying along x or z (axis: 'x' | 'z') or standing ('y')
function drum(P, col, x, y, z, r, len, axis = "z", seg = 14) {
  const rot =
    axis === "x"
      ? [0, 0, Math.PI / 2]
      : axis === "z"
        ? [Math.PI / 2, 0, 0]
        : [0, 0, 0];
  P.cyl(col, x, y, z, r, r, len, seg, ...rot);
}
// Hazard band: a row of yellow blocks along x at floor level on the +Z face
function hazardRow(P, x0, x1, y, z, n = 8) {
  const step = (x1 - x0) / n;
  for (let i = 0; i < n; i += 2)
    P.box(K.safety, x0 + (i + 0.5) * step, y, z, step, 0.1, 0.012);
}
// Conveyor mouth stub on an end face (x = +/-): dark opening with a steel frame
function mouth(P, sx, W, y = 0.5, w = 0.95, h = 0.34) {
  P.box(K.black, sx * (W / 2 + 0.004), y, 0, 0.02, h, w);
  P.box(K.steel, sx * (W / 2 + 0.01), y + h / 2 + 0.02, 0, 0.03, 0.04, w + 0.1);
  P.box(K.steel, sx * (W / 2 + 0.01), y - h / 2 - 0.02, 0, 0.03, 0.04, w + 0.1);
}

// ---- machine models --------------------------------------------------------------------------
// (P, W, D, H, X) -> draws into P; X.cornerY (default H) is the surface height
// at the front-left corner, where the andon tower stands.
const MODELS = {
  // Loader: low cabinet with a belt stage and a tall magazine of boards on the
  // infeed end
  board_loader(P, W, D) {
    cabinet(P, 0, 0, W, D, 0, 0.85, K.light);
    lid(P, 0, 0.865, 0, W, D);
    P.box(K.dark, 0, 0.92, 0, W - 0.1, 0.05, 1.0);
    for (const s of [-1, 1])
      P.box(K.steel, 0, 0.98, s * 0.55, W - 0.1, 0.1, 0.04);
    // Magazine: four posts and a stack of boards on shelves
    const mx = -W / 2 + 0.75;
    for (const sx of [-1, 1])
      for (const sz of [-1, 1])
        P.box(K.slate, mx + sx * 0.5, 1.4, sz * 0.4, 0.05, 1.0, 0.05);
    for (let i = 0; i < 9; i++) {
      P.box(K.mid, mx, 0.98 + i * 0.1, 0, 1.0, 0.02, 0.8);
      P.box(K.pcb, mx, 1.0 + i * 0.1, 0, 0.92, 0.015, 0.72);
    }
    P.box(K.slate, mx, 1.93, 0, 1.1, 0.05, 0.9);
    louvres(P, W / 2 - 0.7, 0.45, D / 2 - 0.05, 0.8, 0.5, 5);
    hmi(P, W / 2 - 0.45, 1.25, D / 2 - 0.2);
    hazardRow(P, -W / 2 + 0.1, W / 2 - 0.1, 0.05, D / 2 - 0.06, 10);
    mouth(P, 1, W, 0.5);
  },

  // Printer: enclosure with a wide window, set-back hood, paste cartridge
  stencil_printer(P, W, D, H) {
    cabinet(P, 0, 0, W - 0.1, D - 0.1, 0, 1.2, K.light);
    P.round(
      K.panel,
      0,
      1.2 + (H - 1.2) / 2,
      0,
      W - 0.3,
      H - 1.2,
      D - 0.5,
      0.04,
    );
    win(P, -0.25, 0.75, (D - 0.1) / 2, 1.9, 0.6);
    win(P, -0.25, 1.46, (D - 0.5) / 2, 1.5, 0.3);
    // Squeegee head seen through the window
    P.box(K.steel, -0.25, 0.8, (D - 0.1) / 2 - 0.12, 1.5, 0.08, 0.06);
    P.box(K.orange, -0.25, 0.72, (D - 0.1) / 2 - 0.12, 1.5, 0.03, 0.03);
    P.cyl(K.white, 0.9, H + 0.17, -0.2, 0.09, 0.09, 0.34, 10); // paste cartridge
    P.cyl(K.slate, 0.9, H + 0.36, -0.2, 0.06, 0.09, 0.05, 10);
    louvres(P, W / 2 - 0.6, 0.55, (D - 0.1) / 2, 0.7, 0.5, 5);
    hmi(P, W / 2 - 0.35, 1.3, D / 2 - 0.1);
    mouth(P, 1, W - 0.1, 0.5);
    mouth(P, -1, W - 0.1, 0.5);
  },

  // SPI: table with a bridge carrying the camera head
  spi(P, W, D) {
    cabinet(P, 0, 0, W, D, 0, 0.9, K.light);
    lid(P, 0, 0.915, 0, W, D);
    for (const s of [-1, 1]) {
      P.box(K.slate, 0, 1.2, s * (D / 2 - 0.2), 0.16, 0.6, 0.1);
      P.box(K.steel, 0, 1.02, s * (D / 2 - 0.2), 1.0, 0.06, 0.1, 0, 0, 0);
    }
    P.round(K.slate, 0, 1.5, 0, 0.3, 0.14, D - 0.2, 0.03); // bridge beam
    P.round(K.white, 0, 1.28, 0, 0.36, 0.3, 0.4, 0.04); // head
    P.cyl(K.black, 0, 1.06, 0, 0.1, 0.12, 0.14, 12); // lens
    P.cyl(K.glass, 0, 0.985, 0, 0.1, 0.1, 0.01, 12);
    P.box(K.dark, 0, 0.95, 0, W - 0.1, 0.04, 1.0); // belt stage
    hmi(P, W / 2 - 0.4, 1.3, D / 2 - 0.2);
    louvres(P, -W / 2 + 0.7, 0.45, D / 2 - 0.05, 0.8, 0.5, 5);
  },

  // Pick-and-place: low base with feeder banks, open XY gantry over the board
  pick_and_place(P, W, D) {
    const t = 0.1;
    cabinet(P, 0, 0, W, D, 0, 0.9, K.light);
    lid(P, 0, 0.915, 0, W, D);
    // Feeder banks along the front (tape feeders: thin boxes + reel)
    for (let i = 0; i < 12; i++) {
      const x = -W / 2 + 0.8 + i * ((W - 1.2) / 11);
      P.box(
        i % 3 === 0 ? K.slate : K.mid,
        x,
        1.02,
        D / 2 - 0.2,
        0.1,
        0.22,
        0.34,
      );
      drum(P, K.black, x, 1.18, D / 2 - 0.22, 0.13, 0.06, "x", 10);
    }
    // Gantry: four posts, two Y rails along z, an X beam with the head
    for (const sx of [-1, 1])
      for (const sz of [-1, 1])
        P.box(
          K.white,
          sx * (W / 2 - 0.15),
          1.2,
          sz * (D / 2 - 0.2),
          0.12,
          0.6,
          0.12,
        );
    for (const sx of [-1, 1]) {
      P.round(K.white, sx * (W / 2 - 0.15), 1.55, 0, t, 0.12, D - 0.3, 0.02);
      P.box(K.steel, sx * (W / 2 - 0.15), 1.63, 0, 0.04, 0.03, D - 0.3);
    }
    P.round(K.slate, 0.4, 1.55, 0, W - 0.3, 0.16, 0.2, 0.03); // X beam
    P.round(K.white, 0.4, 1.4, 0, 0.5, 0.3, 0.4, 0.04); // head
    for (let i = -1; i <= 1; i++)
      P.cyl(K.steel, 0.4 + i * 0.12, 1.2, 0.1, 0.012, 0.012, 0.14, 6);
    P.box(K.pcb, 0, 0.96, -0.1, 1.2, 0.02, 0.8); // board on the stage
    hmi(P, W / 2 - 0.1, 1.15, D / 2 + 0.05);
  },

  // Reflow oven: long tunnel in five zones with lid vents and two stacks
  reflow_oven(P, W, D) {
    const l = W - 0.1;
    const n = 5;
    const zw = l / n;
    P.box(K.graphite, 0, 0.1, 0, l, 0.2, D - 0.3);
    for (let i = 0; i < n; i++) {
      const x = -l / 2 + zw * (i + 0.5);
      P.round(
        i === 0 || i === n - 1 ? K.mid : K.panel,
        x,
        0.65,
        0,
        zw - 0.04,
        0.9,
        D - 0.1,
        0.03,
      );
      P.round(K.slate, x, 1.2, 0, zw - 0.04, 0.2, D - 0.2, 0.03); // lid
      P.box(K.dark, x, 1.32, 0.3, zw * 0.5, 0.03, 0.5); // lid vent
      P.quad(K.light, x, 0.7, D / 2 - 0.05 + 0.004, zw * 0.5, 0.14); // zone plate
      P.box(K.steel, x - zw * 0.3, 0.72, D / 2 - 0.03, 0.04, 0.2, 0.04); // latch
    }
    for (const x of [-0.4, 1.2]) {
      P.cyl(K.graphite, x, 1.62, -0.35, 0.13, 0.13, 0.6, 10); // exhaust stack
      P.cyl(K.steel, x, 1.33, -0.35, 0.2, 0.2, 0.05, 10);
      P.cyl(K.dark, x, 1.94, -0.35, 0.17, 0.13, 0.06, 10);
    }
    // Heat shimmer-less hint: dark exhaust duct joining the stacks
    P.box(K.dark, 0.4, 1.4, -0.35, 1.6, 0.06, 0.12);
    mouth(P, 1, W, 0.5, 0.95, 0.3);
    mouth(P, -1, W, 0.5, 0.95, 0.3);
    hazardRow(P, -l / 2, l / 2, 0.05, D / 2 - 0.12, 12);
    hmi(P, l / 2 - 0.35, 1.0, D / 2 + 0.02, 0.4, 0.28);
  },

  // AOI: table plus a portal arch across the flow with camera and ring light
  aoi(P, W, D) {
    cabinet(P, 0, 0, W, D, 0, 0.9, K.light);
    lid(P, 0, 0.915, 0, W, D);
    P.box(K.dark, 0, 0.95, 0, W - 0.1, 0.04, 1.0);
    // Arch: two legs and a beam, with a camera head hanging from it
    for (const s of [-1, 1]) {
      P.round(K.slate, 0, 1.4, s * (D / 2 - 0.12), 0.3, 1.0, 0.16, 0.03);
    }
    P.round(K.slate, 0, 1.95, 0, 0.34, 0.2, D - 0.04, 0.04);
    P.round(K.white, 0, 1.66, 0, 0.3, 0.36, 0.5, 0.04); // camera box
    P.cyl(K.black, 0, 1.4, 0, 0.12, 0.12, 0.14, 12); // lens
    P.cyl(K.white, 0, 1.28, 0, 0.3, 0.3, 0.05, 16); // ring light
    P.cyl(K.glass, 0, 1.255, 0, 0.22, 0.22, 0.012, 16);
    hmi(P, W / 2 - 0.35, 1.3, D / 2 - 0.15);
    louvres(P, -W / 2 + 0.6, 0.45, D / 2 - 0.05, 0.7, 0.5, 5);

    mouth(P, 1, W, 0.5);
  },

  // Dispenser: half-hooded table with a gantry head and a syringe
  dispenser(P, W, D) {
    cabinet(P, 0, 0, W, D, 0, 0.85, K.light);
    lid(P, 0, 0.865, 0, W, D);
    P.round(K.panel, -W / 2 + 0.8, 1.15, 0, 1.4, 0.6, D - 0.3, 0.04); // hood
    win(P, -W / 2 + 0.8, 1.15, (D - 0.3) / 2, 1.0, 0.36);
    P.box(K.slate, 0.5, 1.4, 0, 0.1, 0.1, D - 0.3); // y rail
    P.box(K.slate, 0.5, 1.36, 0, 1.2, 0.1, 0.1); // x rail
    P.round(K.white, 0.5, 1.2, 0, 0.2, 0.3, 0.16, 0.03); // head
    P.cyl(K.glass, 0.5, 1.15, 0.12, 0.04, 0.04, 0.3, 8); // syringe barrel
    P.cyl(K.steel, 0.5, 0.95, 0.12, 0.012, 0.012, 0.1, 6); // needle
    P.cyl(K.orange, 0.5, 1.33, 0.12, 0.045, 0.045, 0.03, 8);
    P.box(K.dark, 0.5, 0.9, 0, 1.2, 0.04, 0.9); // bed
    hmi(P, W / 2 - 0.35, 1.2, D / 2 - 0.15);
  },

  // Robot work cell: a table with a fixture plate; the arm itself is separate
  die_attach_robot(P, W, D, H) {
    cabinet(P, 0, 0, W, D, 0, H - 0.04, K.light);
    lid(P, 0, H - 0.025, 0, W, D, K.mid);
    for (const s of [-1, 1]) {
      P.box(K.steel, s * (W / 2 - 0.55), H + 0.012, -0.25, 0.5, 0.025, 0.5);
      drum(
        P,
        K.black,
        s * (W / 2 - 0.55),
        H + 0.11,
        -0.25,
        0.07,
        0.17,
        "y",
        12,
      );
    }
    // Die tray (a grid of dark chips) and a wafer disc
    P.box(K.mid, -W / 2 + 0.55, H + 0.02, 0.55, 0.6, 0.03, 0.4);
    for (let i = 0; i < 12; i++)
      P.box(
        K.black,
        -W / 2 + 0.4 + (i % 4) * 0.13,
        H + 0.045,
        0.45 + Math.floor(i / 4) * 0.1,
        0.07,
        0.02,
        0.06,
      );
    P.cyl(K.mid, W / 2 - 0.55, H + 0.02, 0.6, 0.25, 0.25, 0.03, 18);
    P.cyl(K.glass, W / 2 - 0.55, H + 0.04, 0.6, 0.2, 0.2, 0.012, 18);
    guardRail(P, W, D, H, K.orange);
  },

  calibration_station(P, W, D) {
    cabinet(P, 0, 0, W, D, 0, 0.85, K.light);
    lid(P, 0, 0.865, 0, W, D);
    P.round(K.panel, -0.5, 1.2, 0, 1.6, 0.7, D - 0.4, 0.05); // chamber
    win(P, -0.5, 1.2, (D - 0.4) / 2, 1.1, 0.45);
    P.cyl(K.steel, 0.9, 1.0, -0.4, 0.04, 0.04, 0.3, 8); // sensor probe stand
    P.cyl(K.teal, 0.9, 1.2, -0.4, 0.07, 0.07, 0.12, 10);
    P.cyl(K.steel, 0.9, 0.9, 0.35, 0.22, 0.22, 0.04, 18); // turntable
    P.cyl(K.dark, 0.9, 0.93, 0.35, 0.18, 0.18, 0.02, 18);
    hmi(P, W / 2 - 0.3, 1.25, D / 2 - 0.1);
    louvres(P, -W / 2 + 0.6, 0.45, D / 2 - 0.05, 0.7, 0.5, 5);
  },

  // Functional test: a tall instrument rack beside a fixture press
  functional_test(P, W, D, H) {
    const rx = -W / 2 + 0.55;
    cabinet(P, rx, 0, 1.0, D - 0.1, 0, H, K.slate, 0.12);
    for (let i = 0; i < 6; i++) {
      const y = 0.4 + i * 0.28;
      P.box(K.graphite, rx, y, (D - 0.1) / 2 + 0.005, 0.9, 0.22, 0.02);
      P.box(K.teal, rx - 0.3, y, (D - 0.1) / 2 + 0.02, 0.18, 0.03, 0.01);
      louvres(P, rx + 0.12, y, (D - 0.1) / 2 + 0.02, 0.4, 0.14, 3, K.black);
    }
    lid(P, rx, H + 0.015, 0, 1.0, D - 0.1, K.dark);
    // Press: base table, frame, cylinder and the head plate
    P.round(K.light, 0.5, 0.45, 0, 1.9, 0.9, D - 0.4, 0.04);
    for (const s of [-1, 1])
      P.box(K.slate, 0.5 + s * 0.7, 1.15, -0.2, 0.1, 0.5, 0.1);
    P.round(K.slate, 0.5, 1.48, -0.2, 1.5, 0.14, 0.2, 0.03);
    P.cyl(K.steel, 0.5, 1.2, -0.2, 0.05, 0.05, 0.45, 8);
    P.box(K.mid, 0.5, 0.97, -0.2, 0.6, 0.04, 0.5);
    P.box(K.pcb, 0.5, 0.94, -0.2, 0.5, 0.02, 0.4);
    P.box(K.glass, 0.5, 1.1, 0.4, 1.5, 0.6, 0.02); // light-curtain pane
    hmi(P, 0.9, 1.45, D / 2 - 0.1, 0.4, 0.3);
  },

  // Laser marker: closed enclosure with an amber safety window, laser head, duct
  laser_marker(P, W, D, H, X) {
    cabinet(P, 0, 0, W, D, 0, 1.3, K.light);
    P.round(
      K.panel,
      0.3,
      1.3 + (H - 1.3) / 2,
      0,
      W - 1.0,
      H - 1.3,
      D - 0.4,
      0.04,
    );
    win(P, -0.2, 0.8, D / 2 - 0.0, 1.4, 0.55, "+z", 0x7a4a1c);
    P.cyl(K.white, 0.3, H + 0.2, 0, 0.12, 0.12, 0.4, 12); // laser head
    P.cyl(K.slate, 0.3, H + 0.44, 0, 0.15, 0.15, 0.06, 12);
    P.cyl(K.mid, -0.6, H + 0.25, -0.5, 0.1, 0.1, 0.5, 10); // extraction duct
    P.box(K.mid, -0.6, H + 0.5, -0.2, 0.12, 0.12, 0.7);
    P.box(K.safety, W / 2 - 0.4, 0.5, D / 2 + 0.004, 0.5, 0.3, 0.01); // warning plate
    P.box(K.black, W / 2 - 0.4, 0.5, D / 2 + 0.008, 0.4, 0.04, 0.01);
    hmi(P, W / 2 - 0.4, 1.25, D / 2 - 0.1);
    handleZ(P, 0.55, 0.8, D / 2, 0.4);
    // The hood is set back from the front-left corner: the tower stands on the cabinet
    X.cornerY = 1.3;
  },

  firmware_flash(P, W, D) {
    cabinet(P, 0, 0, W, D, 0, 0.8, K.light, 0.08);
    lid(P, 0, 0.815, 0, W, D);
    // Programmer bank: four sockets units with indicator strips
    for (let i = 0; i < 4; i++) {
      const x = -W / 2 + 0.5 + i * 0.55;
      P.round(K.slate, x, 1.0, -0.2, 0.46, 0.34, 0.5, 0.03);
      P.box(K.mid, x, 1.19, -0.2, 0.3, 0.04, 0.3);
      P.box(K.black, x, 1.215, -0.2, 0.2, 0.015, 0.2);
      P.box(K.teal, x, 0.9, 0.06, 0.34, 0.03, 0.01);
    }
    for (const x of [-0.3, 0.7]) {
      P.box(K.graphite, x, 1.1, -D / 2 + 0.3, 0.05, 0.6, 0.05);
      P.round(K.graphite, x, 1.45, -D / 2 + 0.34, 0.5, 0.32, 0.05, 0.02);
      P.quad(K.screen, x, 1.45, -D / 2 + 0.37, 0.44, 0.26);
    }
  },

  // Coating booth: window, UV tunnel below the exhaust hood and duct
  conformal_coating(P, W, D, H) {
    cabinet(P, 0, 0, W, D, 0, 1.4, K.light);
    P.round(K.panel, 0, 1.4 + 0.15, 0, W - 0.3, 0.3, D - 0.3, 0.03);
    // Pyramid hood (square frustum) and duct to the roof
    P.cyl(K.mid, 0, 1.75, 0, 0.5, 1.2, 0.5, 4, 0, Math.PI / 4, 0);
    P.cyl(K.graphite, 0, 2.3, 0, 0.18, 0.18, 0.7, 10);
    win(P, -0.35, 0.85, D / 2, 2.0, 0.65);
    // Spray manifold seen through the window
    P.box(K.steel, -0.35, 1.0, D / 2 - 0.25, 1.6, 0.04, 0.04);
    for (let i = 0; i < 5; i++)
      P.cyl(K.steel, -1.0 + i * 0.32, 0.9, D / 2 - 0.25, 0.012, 0.012, 0.15, 6);
    P.box(K.teal, W / 2 - 0.5, 0.45, D / 2 + 0.005, 0.6, 0.5, 0.01);
    hmi(P, W / 2 - 0.4, 1.2, D / 2 - 0.1);
    mouth(P, 1, W, 0.5);
    mouth(P, -1, W, 0.5);
  },

  assembly_robot(P, W, D, H) {
    cabinet(P, 0, 0, W, D, 0, H - 0.04, K.panel);
    lid(P, 0, H - 0.025, 0, W, D, K.mid);
    // Fixture: a plate with two nests, a parts bin and a tool-change rack
    P.box(K.steel, W / 2 - 0.6, H + 0.015, 0.3, 0.7, 0.03, 0.6);
    for (const dz of [-0.15, 0.15])
      P.box(K.dark, W / 2 - 0.6, H + 0.05, 0.3 + dz, 0.5, 0.05, 0.2);
    P.round(K.slate, -W / 2 + 0.6, H + 0.14, 0.5, 0.6, 0.26, 0.45, 0.03);
    P.box(K.black, -W / 2 + 0.6, H + 0.27, 0.5, 0.52, 0.01, 0.37);
    for (let i = 0; i < 3; i++) {
      P.cyl(
        K.steel,
        -W / 2 + 0.55 + i * 0.2,
        H + 0.15,
        -0.6,
        0.05,
        0.05,
        0.3,
        8,
      );
      P.cyl(
        K.orange,
        -W / 2 + 0.55 + i * 0.2,
        H + 0.32,
        -0.6,
        0.06,
        0.06,
        0.04,
        8,
      );
    }
    guardRail(P, W, D, H, K.teal);
  },

  final_labeler(P, W, D) {
    cabinet(P, 0, 0, W, D, 0, 0.9, K.light);
    lid(P, 0, 0.915, 0, W, D);
    P.box(K.dark, 0, 0.96, 0.1, W - 0.1, 0.05, 0.8);
    // Label reel on a post, peel plate and applicator arm
    P.box(K.graphite, -0.5, 1.2, -0.7, 0.06, 0.6, 0.06);
    drum(P, K.white, -0.5, 1.5, -0.64, 0.3, 0.05, "z", 20);
    drum(P, K.mid, -0.5, 1.5, -0.6, 0.1, 0.06, "z", 10);
    P.round(K.slate, 0.3, 1.3, -0.2, 0.5, 0.35, 0.5, 0.04); // printer head
    P.box(K.steel, 0.3, 1.05, 0.15, 0.4, 0.03, 0.3, 0.3); // peel plate
    P.box(K.label, 0.3, 0.99, 0.3, 0.2, 0.01, 0.14);
    hmi(P, W / 2 - 0.3, 1.2, D / 2 - 0.15);
  },

  // Winder: spindle with a copper coil, a spool tree and a wire guide arm
  coil_winder(P, W, D) {
    cabinet(P, 0, 0, W, D, 0, 0.85, K.light);
    lid(P, 0, 0.865, 0, W, D);
    P.round(K.slate, -W / 2 + 0.55, 1.25, 0, 0.7, 0.8, 0.8, 0.05); // headstock
    drum(P, K.steel, -0.3, 1.25, 0, 0.07, 1.0, "x", 10); // spindle
    drum(P, K.copper, -0.1, 1.25, 0, 0.26, 0.4, "x", 18); // coil
    drum(P, K.dark, -0.1, 1.25, 0, 0.28, 0.04, "x", 18);
    drum(P, K.dark, 0.1, 1.25, 0, 0.28, 0.04, "x", 18);
    P.round(K.slate, 0.9, 1.1, 0, 0.5, 0.5, 0.6, 0.04); // tailstock
    // Spool tree: a mast with three copper spools
    P.cyl(K.graphite, W / 2 - 0.4, 1.4, -D / 2 + 0.45, 0.03, 0.03, 1.1, 8);
    for (let i = 0; i < 3; i++) {
      P.cyl(
        K.copper,
        W / 2 - 0.4,
        1.1 + i * 0.35,
        -D / 2 + 0.45,
        0.17,
        0.17,
        0.14,
        14,
      );
      P.cyl(
        K.dark,
        W / 2 - 0.4,
        1.1 + i * 0.35 + 0.075,
        -D / 2 + 0.45,
        0.2,
        0.2,
        0.02,
        14,
      );
    }
    P.box(K.steel, 0.0, 1.55, 0.3, 0.04, 0.04, 0.7); // wire guide arm
    hmi(P, W / 2 - 0.3, 1.15, D / 2 - 0.1);
    // The tall parts stay behind the tower
  },

  // Through-hole inserter: gantry with a reel carousel above the line
  component_insertion(P, W, D) {
    cabinet(P, 0, 0, W, D, 0, 1.0, K.panel);
    lid(P, 0, 1.015, 0, W, D);
    for (let i = 0; i < 9; i++) {
      const x = -W / 2 + 0.35 + i * ((W - 0.7) / 8);
      drum(P, K.black, x, 1.3, D / 2 - 0.3, 0.16, 0.08, "z", 12);
      drum(P, K.mid, x, 1.3, D / 2 - 0.25, 0.05, 0.1, "z", 8);
    }
    P.round(K.slate, 0, 1.75, -0.2, W - 0.3, 0.2, 0.6, 0.04); // gantry beam
    for (const s of [-1, 1])
      P.box(K.slate, s * (W / 2 - 0.2), 1.4, -0.2, 0.14, 0.8, 0.14);
    P.round(K.white, 0.3, 1.5, -0.2, 0.4, 0.34, 0.34, 0.04); // inserting head
    P.cyl(K.steel, 0.3, 1.25, -0.2, 0.025, 0.025, 0.16, 6);
    P.cyl(K.mid, -0.9, 2.1, -0.3, 0.45, 0.45, 0.08, 20); // carousel disc
    hmi(P, W / 2 - 0.35, 1.3, D / 2 + 0.02, 0.42, 0.3);
  },

  // Wave solder: long and low, preheat zones, a dark solder pot and a fume hood
  wave_solder(P, W, D, H) {
    const l = W - 0.1;
    P.box(K.graphite, 0, 0.08, 0, l, 0.16, D - 0.3);
    P.round(K.light, -1.0, 0.65, 0, 1.6, 0.95, D - 0.1, 0.03); // flux + preheat
    P.round(K.panel, 0.05, 0.62, 0, 1.0, 0.9, D - 0.1, 0.03);
    P.round(K.dark, 1.1, 0.5, 0, 1.4, 0.7, D - 0.1, 0.03); // solder pot
    P.box(K.steel, 1.1, 0.86, 0, 1.2, 0.04, 0.9);
    P.box(K.black, 1.1, 0.89, 0, 0.9, 0.03, 0.5);
    // Fume hood over the pot with a stack
    P.cyl(K.mid, 1.1, 1.0, 0, 0.3, 0.7, 0.35, 4, 0, Math.PI / 4, 0);
    P.cyl(K.graphite, 1.1, 1.5, 0, 0.14, 0.14, 0.7, 10);
    P.round(K.slate, -1.0, 1.2, 0, 1.5, 0.24, D - 0.3, 0.03); // preheat lid
    win(P, -1.0, 0.7, D / 2 - 0.05, 1.0, 0.4);
    P.box(K.safety, 0.05, 1.12, D / 2 - 0.05, 0.9, 0.12, 0.012);
    P.box(K.black, 0.05, 1.12, D / 2 - 0.04, 0.8, 0.02, 0.012);
    mouth(P, 1, W, 0.5);
    mouth(P, -1, W, 0.5);
    hmi(P, 0.1, 1.15, D / 2 + 0.02, 0.4, 0.28);
  },

  // Burn-in: the tallest cabinet, insulated double door and a roof fan deck
  burn_in_chamber(P, W, D, H) {
    cabinet(P, 0, 0, W, D, 0, H, K.light, 0.14);
    for (const s of [-1, 1]) {
      P.round(K.mid, s * 0.8, 1.35, D / 2 + 0.01, 1.5, 2.0, 0.05, 0.02); // door leaf
      P.box(K.graphite, s * 0.8, 1.35, D / 2 + 0.04, 1.3, 1.8, 0.01);
      handleZ(P, s * 0.1, 1.35, D / 2 + 0.03, 0.5);
    }

    louvres(P, -W / 2 + 0.3, 2.1, D / 2 + 0.02, 0.4, 0.8, 8, K.black);
    louvres(P, W / 2 - 0.3, 2.1, D / 2 + 0.02, 0.4, 0.8, 8, K.black);
    // Roof: fan deck with two fans and a vent stack
    P.round(K.slate, 0, H + 0.12, -0.2, W - 0.5, 0.24, D - 0.8, 0.04);
    for (const s of [-1, 1]) {
      P.cyl(K.black, s * 0.8, H + 0.27, -0.2, 0.4, 0.4, 0.04, 20);
      for (let k = 0; k < 4; k++)
        P.box(
          K.mid,
          s * 0.8,
          H + 0.3,
          -0.2,
          0.7,
          0.02,
          0.07,
          0,
          (k * Math.PI) / 4,
          0,
        );
    }
    P.cyl(K.graphite, 0, H + 0.55, -0.7, 0.14, 0.14, 0.6, 10);
    P.box(K.screen, W / 2 - 0.5, 2.2, D / 2 + 0.02, 0.4, 0.3, 0.02); // temp readout
    hazardRow(P, -W / 2 + 0.1, W / 2 - 0.1, 0.08, D / 2 + 0.002, 12);
  },

  // Hi-pot: bench with a clear guard cage and a hazard-banded warning lamp stand
  hipot_test(P, W, D) {
    cabinet(P, 0, 0, W, D, 0, 0.8, K.light, 0.08);
    lid(P, 0, 0.815, 0, W, D);
    // Guard cage: dark frame uprights and panes
    const cx = -0.4;
    for (const sx of [-1, 1])
      for (const sz of [-1, 1])
        P.box(
          K.slate,
          cx + sx * 0.65,
          1.15,
          sz * (D / 2 - 0.3),
          0.06,
          0.7,
          0.06,
        );
    P.box(K.slate, cx, 1.52, 0, 1.4, 0.06, D - 0.5);
    P.box(K.glass, cx, 1.15, D / 2 - 0.3, 1.25, 0.65, 0.015);
    P.box(K.glass, cx + 0.65, 1.15, 0, 0.015, 0.65, D - 0.6);
    // DUT fixture + HV probes
    P.box(K.dark, cx, 0.86, 0, 0.9, 0.08, 0.7);
    for (const s of [-1, 1])
      P.cyl(K.orange, cx + s * 0.25, 0.97, 0, 0.02, 0.02, 0.15, 6);
    // Instrument box with a hazard band
    P.round(K.slate, W / 2 - 0.45, 1.0, -0.1, 0.55, 0.4, 0.6, 0.03);
    P.box(K.safety, W / 2 - 0.45, 0.9, 0.205, 0.5, 0.08, 0.01);
    hmi(P, W / 2 - 0.45, 1.4, 0.1, 0.38, 0.26);
  },

  // Bar feeder: a long narrow trough of bar stock on a stand
  bar_feeder(P, W, D) {
    P.box(K.graphite, 0, 0.2, 0, W - 0.2, 0.08, D - 0.2);
    for (let i = 0; i < 5; i++)
      P.box(
        K.slate,
        -W / 2 + 0.3 + i * ((W - 0.6) / 4),
        0.5,
        0,
        0.1,
        0.6,
        D - 0.3,
      );
    P.round(K.panel, 0, 0.9, 0, W - 0.2, 0.18, D - 0.1, 0.03); // magazine trough
    for (let i = 0; i < 6; i++)
      drum(
        P,
        K.steel,
        0,
        1.06 + (i % 2) * 0.05,
        -0.55 + i * 0.22,
        0.07,
        W - 0.5,
        "x",
        8,
      );
    P.round(K.slate, W / 2 - 0.35, 1.0, 0, 0.5, 0.6, D - 0.1, 0.04); // feeder head
    hmi(P, -W / 2 + 0.4, 1.3, D / 2 + 0.02, 0.36, 0.26);
  },

  // Lathe: enclosure with a wide window, sliding door, chuck, pendant and tank
  cnc_lathe(P, W, D, H) {
    cabinet(P, 0, 0, W, D, 0, H, K.white, 0.14);
    P.round(K.slate, 0, H + 0.04, -0.1, W - 0.3, 0.1, D - 0.5, 0.03);
    // Sliding door on a rail with a window and a handle
    P.box(K.steel, 0, 0.45, D / 2 + 0.03, W - 0.4, 0.04, 0.05);
    P.box(K.steel, 0, 2.0, D / 2 + 0.03, W - 0.4, 0.04, 0.05);
    P.round(K.panel, -0.3, 1.22, D / 2 + 0.01, 2.1, 1.5, 0.05, 0.02);
    win(P, -0.3, 1.25, D / 2 + 0.035, 1.8, 1.0);
    handleZ(P, 0.8, 1.22, D / 2 + 0.03, 0.5);
    // Chuck + tailstock hint through the window
    drum(P, K.steel, -1.0, 1.2, D / 2 - 0.3, 0.28, 0.2, "x", 18);
    P.cyl(
      K.mid,
      -0.55,
      1.2,
      D / 2 - 0.3,
      0.04,
      0.04,
      0.8,
      8,
      0,
      0,
      Math.PI / 2,
    );
    P.box(K.orange, W / 2 - 0.45, 0.8, D / 2 + 0.01, 0.4, 0.8, 0.03); // side panel
    // Chip conveyor stub and coolant tank at the rear
    P.box(K.dark, 0, 0.2, -D / 2 - 0.15, 1.2, 0.3, 0.3);
    // Control pendant on a swing arm
    P.box(K.graphite, W / 2 - 0.15, 1.5, D / 2 - 0.15, 0.06, 0.06, 0.5);
    P.round(
      K.graphite,
      W / 2 - 0.15,
      1.45,
      D / 2 + 0.2,
      0.46,
      0.34,
      0.07,
      0.02,
    );
    P.quad(K.screen, W / 2 - 0.15, 1.45, D / 2 + 0.24, 0.4, 0.28);
  },

  // Mill: like the lathe but with a tall spindle head and a tool carousel
  cnc_mill(P, W, D, H) {
    cabinet(P, 0, 0, W, D, 0, 1.9, K.white, 0.14);
    // Column head above the enclosure at the back
    P.round(K.slate, 0, 2.15, -D / 2 + 0.5, 1.1, 0.5, 0.8, 0.05);
    P.cyl(K.mid, 0, 2.55, -D / 2 + 0.5, 0.2, 0.2, 0.3, 12);
    P.round(K.panel, 0.7, 1.95, 0, 1.6, 0.1, D - 0.3, 0.03);
    win(P, -0.2, 1.1, D / 2, 1.7, 0.95);

    handleZ(P, 0.9, 1.1, D / 2, 0.5);
    // Tool carousel on the side: a disc with tool stubs
    P.cyl(K.mid, W / 2 + 0.0, 1.5, 0.2, 0.5, 0.5, 0.1, 20, 0, 0, Math.PI / 2);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      P.cyl(
        K.steel,
        W / 2 + 0.1,
        1.5 + Math.sin(a) * 0.42,
        0.2 + Math.cos(a) * 0.42,
        0.03,
        0.03,
        0.14,
        6,
        0,
        0,
        Math.PI / 2,
      );
    }
    P.box(K.orange, -W / 2 + 0.4, 0.8, D / 2 + 0.01, 0.4, 0.7, 0.03);
    P.round(
      K.graphite,
      W / 2 - 0.35,
      1.35,
      D / 2 + 0.25,
      0.46,
      0.34,
      0.07,
      0.02,
    );
    P.quad(K.screen, W / 2 - 0.35, 1.35, D / 2 + 0.29, 0.4, 0.28);
    P.box(K.graphite, W / 2 - 0.35, 1.4, D / 2 - 0.1, 0.06, 0.06, 0.55);
    // The enclosure roof is lower than H on this model
  },

  // Deburr: open booth with two brush wheels and an extraction duct
  deburr_station(P, W, D) {
    cabinet(P, 0, 0, W, D, 0, 0.85, K.light);
    lid(P, 0, 0.865, 0, W, D);
    P.round(K.panel, 0, 1.3, -0.5, W - 0.3, 0.9, 0.8, 0.04); // back hood
    for (const s of [-1, 1]) {
      P.cyl(K.steel, s * 0.5, 1.15, 0.1, 0.03, 0.03, 0.9, 8);
      P.cyl(K.dark, s * 0.5, 1.05, 0.1, 0.22, 0.22, 0.12, 16);
      for (let k = 0; k < 8; k++)
        P.box(
          K.black,
          s * 0.5 + Math.cos((k * Math.PI) / 4) * 0.22,
          1.05,
          0.1 + Math.sin((k * Math.PI) / 4) * 0.22,
          0.03,
          0.12,
          0.03,
        );
    }
    P.cyl(K.mid, 0, 2.0, -0.6, 0.13, 0.13, 0.6, 10);
    P.box(K.mid, 0, 1.75, -0.55, 0.26, 0.15, 0.4);
    hmi(P, W / 2 - 0.3, 1.25, D / 2 - 0.1);
  },

  // CMM: granite plate and a moving bridge with a probe quill
  cmm_inspection(P, W, D) {
    cabinet(P, 0, 0, W, D, 0, 0.7, K.slate, 0.1);
    P.round(K.granite, 0, 0.82, 0, W - 0.3, 0.24, D - 0.4, 0.03);
    for (const s of [-1, 1]) {
      P.round(K.white, 0.2, 1.4, s * (D / 2 - 0.35), 0.22, 1.1, 0.2, 0.03); // bridge legs
      P.box(K.steel, 0, 0.96, s * (D / 2 - 0.2), W - 0.6, 0.03, 0.04); // rails
    }
    P.round(K.white, 0.2, 1.95, 0, 0.26, 0.24, D - 0.3, 0.04); // bridge beam
    P.round(K.slate, 0.2, 1.62, 0.1, 0.24, 0.5, 0.24, 0.03); // carriage + z ram
    P.cyl(K.steel, 0.2, 1.1, 0.1, 0.03, 0.03, 0.6, 8);
    P.ball(K.orange, 0.2, 0.78, 0.1, 0.035, 8, 6); // ruby probe
    P.box(K.mid, -0.5, 0.96, 0, 0.5, 0.18, 0.4); // part on the plate
    hmi(P, W / 2 - 0.1, 1.2, D / 2 - 0.2);
  },

  // Magnet insertion: robot table with an indexing turntable of magnet rods
  magnet_insertion_robot(P, W, D, H) {
    cabinet(P, 0, 0, W, D, 0, H - 0.04, K.light);
    lid(P, 0, H - 0.025, 0, W, D, K.mid);
    P.cyl(K.dark, W / 2 - 0.65, H + 0.04, 0.2, 0.42, 0.42, 0.06, 24); // turntable
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      P.cyl(
        K.steel,
        W / 2 - 0.65 + Math.cos(a) * 0.3,
        H + 0.12,
        0.2 + Math.sin(a) * 0.3,
        0.05,
        0.05,
        0.1,
        8,
      );
      P.cyl(
        K.slate,
        W / 2 - 0.65 + Math.cos(a) * 0.3,
        H + 0.18,
        0.2 + Math.sin(a) * 0.3,
        0.04,
        0.04,
        0.03,
        8,
      );
    }
    P.round(K.slate, -W / 2 + 0.55, H + 0.2, 0.2, 0.7, 0.34, 0.5, 0.04); // press
    P.cyl(K.steel, -W / 2 + 0.55, H + 0.45, 0.2, 0.04, 0.04, 0.2, 8);
    guardRail(P, W, D, H, K.slate);
  },

  // End-of-line: instrument rack + a scan arch over the line
  eol_test(P, W, D, H) {
    cabinet(P, -W / 2 + 0.45, 0, 0.9, D - 0.1, 0, H, K.slate, 0.12);
    for (let i = 0; i < 6; i++) {
      const y = 0.45 + i * 0.29;
      P.box(
        K.graphite,
        -W / 2 + 0.45,
        y,
        (D - 0.1) / 2 + 0.005,
        0.8,
        0.22,
        0.02,
      );
      P.box(K.teal, -W / 2 + 0.2, y, (D - 0.1) / 2 + 0.02, 0.14, 0.03, 0.01);
    }
    lid(P, -W / 2 + 0.45, H + 0.015, 0, 0.9, D - 0.1, K.dark);
    cabinet(P, 0.45, 0, 2.0, D - 0.3, 0, 0.9, K.light);
    P.box(K.dark, 0.45, 0.95, 0, 1.9, 0.04, 0.9);
    // Scan arch across the line
    for (const s of [-1, 1])
      P.round(K.white, 0.5, 1.25, s * (D / 2 - 0.25), 0.16, 0.6, 0.14, 0.03);
    P.round(K.white, 0.5, 1.6, 0, 0.2, 0.14, D - 0.3, 0.03);
    P.box(STUDIO.red, 0.5, 1.5, 0.1, 0.03, 0.02, 0.5); // laser line
    P.round(K.graphite, 0.5, 1.4, 0, 0.22, 0.12, 0.3, 0.02);
    P.round(K.graphite, 1.2, 1.45, D / 2 - 0.1, 0.5, 0.34, 0.06, 0.02);
    P.quad(K.screen, 1.2, 1.45, D / 2 - 0.065, 0.44, 0.28);
  },

  // Case packer: carton magazine, infeed lane and a pusher head
  case_packer(P, W, D, H) {
    cabinet(P, 0, 0, W, D, 0, 1.2, K.light);
    P.round(
      K.panel,
      -0.2,
      1.2 + (H - 1.2) / 2,
      -0.2,
      W - 0.8,
      H - 1.2,
      D - 0.4,
      0.04,
    );
    // Carton magazine: a slanted stack of flat cartons
    P.box(K.box, W / 2 - 0.5, 1.4, -0.3, 0.8, 0.9, 0.2, 0.35);
    P.box(K.tape, W / 2 - 0.5, 1.4, -0.2, 0.8, 0.88, 0.02, 0.35);
    // Infeed lane, pusher and a case being filled
    P.box(K.dark, -0.4, 1.23, 0.6, 2.2, 0.05, 0.6);
    P.round(K.slate, -1.0, 1.5, 0.6, 0.3, 0.3, 0.6, 0.03);
    P.cyl(K.steel, -0.8, 1.5, 0.6, 0.04, 0.04, 0.5, 8, 0, 0, Math.PI / 2);
    P.box(K.box, 0.6, 1.4, 0.6, 0.6, 0.3, 0.5);
    P.quad(K.tape, 0.6, 1.555, 0.6, 0.08, 0.5, 0, -Math.PI / 2);
    win(P, -0.7, 0.7, D / 2, 1.4, 0.5);
    hmi(P, W / 2 - 0.35, 1.3, D / 2 - 0.1);
  },

  // Palletizer: tall pedestal for the arm, pallet with stacked cartons, a
  // light-curtain post pair with a hazard band, infeed stub
  palletizer(P, W, D, H, X) {
    P.round(K.slate, 0, H / 2, 0, 1.1, H, 1.1, 0.05); // pedestal
    P.box(K.safety, 0, 0.12, 0.56, 1.1, 0.14, 0.01);
    P.box(K.black, 0, 0.12, 0.565, 1.0, 0.02, 0.01);
    P.box(K.mid, 0, H + 0.01, 0, 1.15, 0.03, 1.15);
    // Pallet (rotated: 0.8 wide in x) with 5 layers of cartons
    const px = W / 2 - 0.5;
    for (let i = 0; i < 3; i++)
      P.box(K.wood, px, 0.03, -0.45 + i * 0.45, 0.8, 0.06, 0.1);
    P.box(K.wood, px, 0.11, 0, 0.8, 0.03, 1.2);
    for (let layer = 0; layer < 5; layer++)
      for (const dz of [-0.3, 0.3])
        P.box(
          layer % 2 ? shade(K.box, 0.94) : K.box,
          px,
          0.28 + layer * 0.26,
          dz,
          0.74,
          0.25,
          0.56,
        );
    P.box(K.tape, px, 1.58, 0, 0.5, 0.01, 1.0);
    // Light-curtain posts
    for (const s of [-1, 1]) {
      P.round(K.safety, px - 0.6, 0.85, s * 0.95, 0.08, 1.7, 0.08, 0.02);
      P.box(K.black, px - 0.6, 1.6, s * 0.95, 0.09, 0.1, 0.09);
    }
    P.box(K.dark, -W / 2 + 0.35, 0.06, 0.6, 0.6, 0.12, 1.0); // tower plinth
    X.cornerY = 0.12; // the tower stands on the plinth
  },

  // Staging: floor platform with a hazard border and two pallets of cartons
  dock_staging(P, W, D, H, X) {
    P.box(K.mid, 0, 0.03, 0, W - 0.1, 0.06, D - 0.1);
    const x0 = -W / 2 + 0.05;
    const x1 = W / 2 - 0.05;
    const z1 = D / 2 - 0.05;
    for (let i = 0; i < 12; i += 2) {
      const sx = (x1 - x0) / 12;
      P.box(K.safety, x0 + (i + 0.5) * sx, 0.065, z1, sx, 0.01, 0.1);
      P.box(K.safety, x0 + (i + 0.5) * sx, 0.065, -z1, sx, 0.01, 0.1);
    }
    // Two loaded pallets (the warehouse pallet + cartons model)
    X.cornerY = 0.06; // floor-standing tower
    return {
      loads: [
        [-0.95, 0.06, 0],
        [0.95, 0.06, 0],
      ],
    };
  },
};

// Guard rails for robot tables: yellow bar between short posts on three sides
// (the front-left corner stays open for the andon tower)
function guardRail(P, W, D, H, accent) {
  const hy = H + 0.35;
  const x = W / 2 - 0.12;
  const z = D / 2 - 0.12;
  P.box(accent, -W / 2 + 0.7, hy, -z, W - 1.4 + 0.0, 0.04, 0.04);
  P.box(accent, x, hy, 0, 0.04, 0.04, 2 * z);
  for (const [px, pz] of [
    [-x + 0.7, -z],
    [x, -z],
    [x, z],
    [x, 0],
  ])
    P.box(K.graphite, px, H + 0.17, pz, 0.05, 0.34, 0.05);
}

// ---- static cells (no tower, no state) --------------------------------------------------------------
const STATIC = {
  // Reel store: the warehouse rack bay turned along x, loaded with reels
  reel_rack(P, W, D, H) {
    // The bay itself is added by the scene (same geometry as the warehouse);
    // the reels sit on its decks
    for (const deck of [0.22, 0.94]) {
      for (let i = 0; i < 6; i++) {
        const x = -W / 2 + 0.35 + i * ((W - 0.7) / 5);
        const z = i % 2 ? 0.15 : -0.1;
        drum(
          P,
          i % 3 === 0 ? K.mid : K.black,
          x,
          deck + 0.2,
          z,
          0.2,
          0.1,
          "z",
          16,
        );
        drum(P, K.steel, x, deck + 0.2, z, 0.05, 0.12, "z", 8);
      }
    }
    return { bay: true };
  },
  // Charger: floor pad with contact strips and a wall-style charge post
  agv_charger(P, W, D) {
    P.box(K.mid, 0, 0.02, 0, W, 0.04, D);
    for (let i = 0; i < 4; i++)
      P.box(
        K.safety,
        -W / 2 + 0.2 + i * 0.28,
        0.045,
        D / 2 - 0.15,
        0.14,
        0.01,
        0.2,
      );
    for (const s of [-1, 1]) P.box(K.copper, s * 0.25, 0.05, 0, 0.1, 0.02, 0.5);
    P.round(K.slate, 0, 0.55, -D / 2 + 0.2, 0.5, 1.1, 0.3, 0.04);
    P.box(K.screen, 0, 0.8, -D / 2 + 0.36, 0.34, 0.22, 0.01);
    P.box(K.teal, 0, 0.55, -D / 2 + 0.36, 0.2, 0.05, 0.01);
    P.round(K.graphite, 0, 0.25, -D / 2 + 0.38, 0.3, 0.2, 0.1, 0.03);
  },
  // Maintenance bench: worktop with a vise, toolbox, drawers and a pegboard
  maintenance_bench(P, W, D) {
    const top = 0.9;
    P.round(K.wood, 0, top, 0.1, W, 0.07, D - 0.3, 0.02);
    for (const sx of [-1, 1])
      for (const sz of [-1, 1])
        P.box(
          K.graphite,
          sx * (W / 2 - 0.15),
          top / 2,
          0.1 + sz * (D / 2 - 0.3),
          0.07,
          top,
          0.07,
        );
    P.box(K.steel, 0, 0.25, 0.1, W - 0.3, 0.04, D - 0.5); // lower shelf
    // Drawer unit under the worktop
    P.round(K.slate, W / 2 - 0.55, 0.45, 0.1, 0.9, 0.8, D - 0.5, 0.03);
    for (let i = 0; i < 4; i++) {
      P.box(
        K.dark,
        W / 2 - 0.55,
        0.15 + i * 0.2,
        (D - 0.5) / 2 + 0.1 + 0.005,
        0.8,
        0.012,
        0.01,
      );
      P.box(
        K.steel,
        W / 2 - 0.55,
        0.22 + i * 0.2,
        (D - 0.5) / 2 + 0.1 + 0.02,
        0.3,
        0.03,
        0.03,
      );
    }
    // Pegboard with tools, vise and a red toolbox
    P.box(K.panel, 0, 1.55, -D / 2 + 0.12, W - 0.2, 0.9, 0.04);
    for (let i = 0; i < 8; i++) {
      const x = -W / 2 + 0.3 + i * ((W - 0.6) / 7);
      P.box(
        i % 2 ? K.orange : K.steel,
        x,
        1.55 + ((i * 7) % 3) * 0.12 - 0.1,
        -D / 2 + 0.17,
        0.05,
        0.3,
        0.03,
      );
    }
    P.box(K.steel, -W / 2 + 0.4, top + 0.12, 0.3, 0.16, 0.16, 0.2); // vise
    P.box(K.graphite, -W / 2 + 0.4, top + 0.22, 0.3, 0.1, 0.03, 0.26);
    P.round(0xb23a32, -0.3, top + 0.15, 0.1, 0.5, 0.22, 0.28, 0.03); // toolbox
    P.box(K.steel, -0.3, top + 0.28, 0.1, 0.3, 0.03, 0.04);
  },
};

// Fallback for a class without its own model
const GENERIC = (P, W, D, H) => {
  cabinet(P, 0, 0, W, D, 0, H, K.light);
  lid(P, 0, H + 0.015, 0, W, D);
  hmi(P, W / 2 - 0.35, H * 0.7, D / 2 - 0.1);
};

// Build the geometry of one machine class. Returns { geometry, extras }:
// `extras` lists prebuilt warehouse sub-models the scene merges in at the same
// origin (cartons on the staging pallets, the rack bay under the reel store).
export function buildMachine(cls, W, D, H, isStatic = false) {
  const P = new Parts();
  // cornerY: surface height at the front-left corner, where the tower stands
  const X = { cornerY: H };
  const model = (isStatic ? STATIC[cls] : MODELS[cls]) || GENERIC;
  const out = model(P, W, D, H, X) || {};
  if (!isStatic) addTower(P, W, D, H, X.cornerY);
  const extras = [];
  for (const [x, y, z] of out.loads || [])
    extras.push({
      geometry: buildLoad({ layers: 3, seed: 5 + Math.round(x * 3) }),
      x,
      y,
      z,
    });
  if (out.bay)
    // The warehouse bay runs along z: turn it to run along x, stretched to the footprint
    extras.push({
      geometry: buildBay(true),
      x: 0,
      y: 0,
      z: 0,
      ry: Math.PI / 2,
      sz: (W - 0.2) / 2.4,
    });
  return { geometry: P.build(), extras };
}

// ---- conveyor --------------------------------------------------------------------------------------------
// Roller conveyor along x, centred, 1.0 m wide, strip top at y = 0.425 (where
// the scene's items ride): side rails with a lip, rollers, legs with cross
// braces and a yellow guard rail on posts.
export function buildConveyor(len) {
  const P = new Parts();
  const w = 1.0;
  for (const s of [-1, 1]) {
    P.box(K.steel, 0, 0.3, s * (w / 2), len, 0.2, 0.05); // side rail
    P.box(K.light, 0, 0.405, s * (w / 2), len, 0.02, 0.1); // lip
    // Guard: posts + a yellow rail
    P.box(K.safety, 0, 0.64, s * (w / 2 + 0.07), len, 0.03, 0.03);
    const posts = Math.max(2, Math.round(len / 1.1) + 1);
    for (let i = 0; i < posts; i++) {
      const x = -len / 2 + 0.1 + (i * (len - 0.2)) / (posts - 1);
      P.box(K.graphite, x, 0.5, s * (w / 2 + 0.07), 0.04, 0.3, 0.04);
    }
  }
  // Rollers (axis along z)
  const n = Math.max(2, Math.floor(len / 0.14));
  for (let i = 0; i < n; i++) {
    const x = -len / 2 + 0.07 + (i * (len - 0.14)) / (n - 1);
    P.cyl(K.mid, x, 0.385, 0, 0.04, 0.04, w - 0.06, 6, Math.PI / 2, 0, 0);
  }
  // Legs and braces
  const legs = Math.max(2, Math.round(len / 1.6) + 1);
  for (let i = 0; i < legs; i++) {
    const x = -len / 2 + 0.25 + (i * (len - 0.5)) / (legs - 1);
    for (const s of [-1, 1]) {
      P.box(K.graphite, x, 0.1, s * 0.42, 0.06, 0.2, 0.06);
      P.box(K.dark, x, 0.01, s * 0.42, 0.14, 0.02, 0.14);
    }
    P.box(K.graphite, x, 0.18, 0, 0.05, 0.04, 0.84);
  }
  // Drive motor under one end
  P.round(K.slate, len / 2 - 0.3, 0.15, 0.0, 0.3, 0.2, 0.3, 0.03);
  return P.build();
}

// Parcel on a conveyor: carton with tape and a shipping label (0.55 x 0.3 x 0.55)
export function buildCarton() {
  const P = new Parts();
  P.box(K.box, 0, 0, 0, 0.55, 0.3, 0.55);
  P.quad(K.tape, 0, 0.1505, 0, 0.07, 0.55, 0, -Math.PI / 2);
  P.quad(K.label, 0, 0.02, 0.2755, 0.22, 0.12);
  P.quad(K.label, 0.2755, 0.02, 0.0, 0.22, 0.12, Math.PI / 2);
  return P.build();
}

// ---- robot arm ------------------------------------------------------------------------------------------------
// Six parts, one InstancedMesh each, chained by the scene (see armPose):
//   base (fixed)  ->  turret (J1 yaw)  ->  upper arm (J2, shoulder pitch)
//   -> forearm (J3, elbow)  ->  wrist (J4 pitch)  ->  gripper (J5/J6 roll)
// Every part is modelled in its own frame with the joint at the origin and the
// limb running along +Y, so the scene only needs translations and rotations.
export const ARM = {
  base: 0.5, // pedestal height
  shoulder: 0.42, // shoulder axis above the turret plate
  l1: 1.5,
  l2: 1.2,
  wrist: 0.26, // wrist housing length (flange at its end)
};
const ARM_C = {
  link: 0xe9ecef,
  joint: 0x2b3038,
  accent: STUDIO.rackBeam,
  steel: STUDIO.steel,
};
export function buildArmParts() {
  const mk = (fn) => {
    const P = new Parts();
    fn(P);
    return P.build();
  };
  const { link, joint, accent, steel } = ARM_C;
  return {
    base: mk((P) => {
      P.cyl(joint, 0, 0.03, 0, 0.55, 0.6, 0.06, 20); // floor plate
      P.cyl(link, 0, 0.26, 0, 0.36, 0.44, 0.44, 20); // column
      P.cyl(accent, 0, 0.35, 0, 0.375, 0.375, 0.05, 20);
      P.cyl(joint, 0, 0.49, 0, 0.4, 0.4, 0.04, 20); // slewing ring
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        P.cyl(
          steel,
          Math.cos(a) * 0.5,
          0.075,
          Math.sin(a) * 0.5,
          0.03,
          0.03,
          0.03,
          6,
        );
      }
    }),
    turret: mk((P) => {
      P.cyl(joint, 0, 0.03, 0, 0.36, 0.36, 0.06, 20);
      P.round(link, 0, 0.26, -0.04, 0.5, 0.42, 0.5, 0.08); // shoulder housing
      P.cyl(joint, 0, 0.42, 0, 0.22, 0.22, 0.54, 16, 0, 0, Math.PI / 2); // shoulder axis cap
      P.cyl(accent, 0.28, 0.42, 0, 0.12, 0.12, 0.03, 12, 0, 0, Math.PI / 2);
      P.cyl(accent, -0.28, 0.42, 0, 0.12, 0.12, 0.03, 12, 0, 0, Math.PI / 2);
    }),
    upper: mk((P) => {
      // Tapered link, thicker at the shoulder, with the elbow housing on top
      P.round(link, 0, 0.55, 0, 0.3, 1.0, 0.28, 0.07);
      P.round(link, 0, 1.15, 0, 0.24, 0.5, 0.24, 0.06);
      P.cyl(joint, 0, 1.5, 0, 0.17, 0.17, 0.34, 14, 0, 0, Math.PI / 2); // elbow
      P.cyl(accent, 0.18, 1.5, 0, 0.09, 0.09, 0.03, 12, 0, 0, Math.PI / 2);
      P.cyl(joint, 0, 0.02, 0, 0.18, 0.18, 0.3, 14, 0, 0, Math.PI / 2); // shoulder hub
      P.box(joint, 0.1, 0.9, 0.15, 0.02, 0.5, 0.02); // cable run
    }),
    fore: mk((P) => {
      P.round(link, 0, 0.5, 0, 0.24, 0.62, 0.24, 0.06);
      P.round(link, 0, 0.95, 0, 0.19, 0.5, 0.19, 0.05);
      P.cyl(joint, 0, 0.0, 0, 0.15, 0.15, 0.3, 14, 0, 0, Math.PI / 2); // elbow hub
      P.cyl(joint, 0, 1.2, 0, 0.12, 0.12, 0.26, 12, 0, 0, Math.PI / 2); // wrist axis
      P.box(joint, -0.1, 0.8, 0.12, 0.02, 0.5, 0.02);
    }),
    wrist: mk((P) => {
      P.cyl(joint, 0, 0.0, 0, 0.1, 0.1, 0.22, 12, 0, 0, Math.PI / 2);
      P.round(link, 0, 0.13, 0, 0.17, 0.24, 0.17, 0.04);
      P.cyl(accent, 0, 0.26, 0, 0.1, 0.1, 0.04, 12);
    }),
    gripper: mk((P) => {
      P.cyl(joint, 0, 0.02, 0, 0.1, 0.1, 0.04, 12); // flange
      P.round(steel, 0, 0.12, 0, 0.2, 0.16, 0.12, 0.03);
      // Two jaws and fingertips (a parallel gripper), slightly open
      for (const s of [-1, 1]) {
        P.box(joint, s * 0.09, 0.28, 0, 0.04, 0.22, 0.1);
        P.box(accent, s * 0.075, 0.42, 0, 0.025, 0.1, 0.1);
      }
      P.box(joint, 0, 0.2, 0, 0.22, 0.03, 0.04);
    }),
  };
}

// ---- helpers re-exported for the scene --------------------------------------------------------------------
// Apply a translation (and optional y rotation / z stretch) to a clone of g
const _m = new Matrix4();
const _r = new Matrix4();
const _s = new Matrix4();
export function placed(g, x, y, z, ry = 0, sz = 1) {
  const c = g.clone();
  _m.makeTranslation(x, y, z);
  if (ry) _m.multiply(_r.makeRotationY(ry));
  if (sz !== 1) _m.multiply(_s.makeScale(1, 1, sz));
  return c.applyMatrix4(_m);
}
