import {
  BufferGeometry,
  CapsuleGeometry,
  Color,
  DynamicDrawUsage,
  Euler,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  LatheGeometry,
  Matrix4,
  MeshDepthMaterial,
  Quaternion,
  RGBADepthPacking,
  SphereGeometry,
  Vector2,
  Vector3,
} from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

// A realistic procedural worker (1.75 m, ~7.5 heads tall) with a cheap GPU
// walk cycle. No skinning and no per-limb draw calls: every vertex carries a
// joint id (`aJoint`) and the vertex shader bends the body from ONE per-instance
// vec4 (`aAnim`: walk phase, walk amount, idle mode, seed), so one InstancedMesh
// per role still draws a person with swinging legs and arms, knees and elbows
// that bend, a torso that bobs and turns and a head that looks around.
//
// Model conventions (same as the other vehicles): metres, origin on the floor
// between the feet, the person faces local +Z, left = +X. Smooth shading comes
// from overlapping ellipsoids (limbs, torso, clothing volumes) whose normals
// are kept; round joints hide the seams between rigid segments.
//
// aJoint = joint + 16 * kind
//   joint: 0 root (pelvis, torso, shoulders), 1 / 2 left hip / knee, 3 / 4 right
//          hip / knee, 5 / 6 left shoulder / elbow, 7 / 8 right shoulder /
//          elbow, 9 head (neck, face, hat)
//   kind:  0 as painted, 1 skin (tinted per person), 2 hair (tinted per person)

export const WORKER = { height: 1.75 };

// Idle poses (aAnim.z): standing, inspecting (leaning in, looking down),
// typing at a terminal, guiding / waving
export const MODE = { stand: 0, inspect: 1, type: 2, guide: 3 };

// Skin tones as RGB and hair colours (sRGB hex); a person picks one by seed
const BASE_SKIN = 0xc99a7c;
const SKINS = [0xf1cfb4, 0xe2b48f, 0xc99a7c, 0xa8744f, 0x7a4f35, 0x573625];
const HAIRS = [0x1c1612, 0x3a2a1c, 0x6b4a2b, 0x9a7b4f, 0x2a2a2d, 0x7d7d80];
const N_TONES = SKINS.length;

// ---- geometry ---------------------------------------------------------------
const SPHERES = new Map();
const sphere = (w, h) => {
  const key = `${w}|${h}`;
  let g = SPHERES.get(key);
  if (!g) {
    g = new SphereGeometry(1, w, h).toNonIndexed();
    g.deleteAttribute("uv");
    SPHERES.set(key, g);
  }
  return g;
};
const DOME = new SphereGeometry(1, 12, 5, 0, Math.PI * 2, 0, Math.PI / 2);
DOME.deleteAttribute("uv");
const DOME_NI = DOME.toNonIndexed();

const _p = new Vector3();
const _s = new Vector3();
const _q = new Quaternion();
const _e = new Euler();
const _m = new Matrix4();
const _c = new Color();

// A tapered capsule from p0 (radius r0) to p1 (radius r1): a limb segment with
// round ends that overlap the next segment at the joint, smooth-shaded
function taperGeometry(p0, r0, p1, r1, radial, caps) {
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  const g = new CapsuleGeometry(1, 1, caps, radial);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    // CapsuleGeometry(radius 1, length 1): body y in [-0.5, 0.5], caps beyond
    if (y > 0.5) pos.setXYZ(i, x * r0, len / 2 + (y - 0.5) * r0, z * r0);
    else if (y < -0.5) pos.setXYZ(i, x * r1, -len / 2 + (y + 0.5) * r1, z * r1);
    else {
      const r = r1 + (r0 - r1) * (y + 0.5);
      pos.setXYZ(i, x * r, y * len, z * r);
    }
  }
  g.computeVertexNormals();
  // +Y of the capsule points from p1 toward p0
  const dir = new Vector3(
    p0[0] - p1[0],
    p0[1] - p1[1],
    p0[2] - p1[2],
  ).normalize();
  const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir);
  g.applyMatrix4(
    new Matrix4().compose(
      new Vector3(
        (p0[0] + p1[0]) / 2,
        (p0[1] + p1[1]) / 2,
        (p0[2] + p1[2]) / 2,
      ),
      q,
      new Vector3(1, 1, 1),
    ),
  );
  const ni = g.toNonIndexed();
  ni.deleteAttribute("uv");
  g.dispose();
  return ni;
}

// Torso profile: [y, x half-width]; z is TORSO_DEPTH of it. Chest wide, waist
// narrow, shoulders sloping to the neck
const TORSO = [
  [0.93, 0.15],
  [1.0, 0.138],
  [1.1, 0.133],
  [1.2, 0.15],
  [1.3, 0.172],
  [1.38, 0.176],
  [1.44, 0.16],
  [1.48, 0.115],
  [1.505, 0.06],
];
const TORSO_DEPTH = 0.62;
const widthAt = (pts, y) => {
  if (y <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (y <= pts[i][0]) {
      const k = (y - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]);
      return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k;
    }
  }
  return pts[pts.length - 1][1];
};
// A surface of revolution (elliptical: z squashed) from [y, radius] points
function lathe(points, segments) {
  const g = new LatheGeometry(
    points.map(([y, r]) => new Vector2(r, y)),
    segments,
  );
  g.scale(1, 1, TORSO_DEPTH);
  g.computeVertexNormals();
  const ni = g.toNonIndexed();
  ni.deleteAttribute("uv");
  g.dispose();
  return ni;
}

// Body colours per role. `kind` colours (skin / hair) are tinted in the shader.
const DEFAULTS = {
  shirt: 0x4a6178,
  trouser: 0x34475f,
  vest: null, // hi-vis vest colour (null: none)
  hat: 0xf2f3f4, // hard hat colour (null: none)
  cap: null, // baseball cap colour instead of a hat
  glasses: true,
  muffs: false,
  glove: 0x2c3036,
  boot: 0x2a2420,
  belt: false, // technician tool belt with pouches
  badge: true,
};

// detail 1 = full (High / Medium), 0 = Low (fewer segments, no fingers, eyes,
// ears, nose, cuffs, pouches)
export function buildWorkerGeometry(look = {}, detail = 1) {
  const o = { ...DEFAULTS, ...look };
  const hi = detail > 0;
  const list = [];
  const SEG = hi
    ? { big: [9, 6], mid: [8, 5], small: [6, 4], tiny: [5, 3] }
    : { big: [6, 4], mid: [6, 4], small: [5, 3], tiny: [4, 2] };
  // One ellipsoid: centre, radii, optional rotation, joint id and colour kind
  const add = (size, color, joint, kind, c, r, rot = [0, 0, 0]) => {
    const g = sphere(...SEG[size]).clone();
    g.applyMatrix4(
      _m.compose(
        _p.set(c[0], c[1], c[2]),
        _q.setFromEuler(_e.set(rot[0], rot[1], rot[2])),
        _s.set(r[0], r[1], r[2]),
      ),
    );
    paint(g, color, joint + 16 * kind);
    list.push(g);
  };
  // The hard hat dome (upper hemisphere)
  const dome = (color, c, r) => {
    const g = DOME_NI.clone();
    g.applyMatrix4(_m.compose(_p.set(...c), _q.identity(), _s.set(...r)));
    paint(g, color, 9);
    list.push(g);
  };
  // A real (flat-shaded) box: pockets, badge, buckle, zip, glasses
  const cube = (color, joint, c, r, rot = [0, 0, 0]) => {
    const g = CUBE.clone();
    g.applyMatrix4(
      _m.compose(
        _p.set(...c),
        _q.setFromEuler(_e.set(...rot)),
        _s.set(r[0] * 2, r[1] * 2, r[2] * 2),
      ),
    );
    paint(g, color, joint);
    list.push(g);
  };

  // A tapered limb segment (see taperGeometry) and a lathe body shell
  const limb = (color, joint, kind, p0, r0, p1, r1) => {
    const g = taperGeometry(p0, r0, p1, r1, hi ? 8 : 6, 2);
    paint(g, color, joint + 16 * kind);
    list.push(g);
  };
  const shell = (color, points) => {
    const g = lathe(points, hi ? 14 : 8);
    paint(g, color, 0);
    list.push(g);
  };

  // --- legs (+ boots) ---
  for (const s of [1, -1]) {
    const hip = s > 0 ? 1 : 3;
    const knee = s > 0 ? 2 : 4;
    const x = s * 0.095;
    limb(o.trouser, hip, 0, [x, 0.9, 0.0], 0.088, [x, 0.5, 0.012], 0.062); // thigh
    limb(o.trouser, knee, 0, [x, 0.49, 0.012], 0.06, [x, 0.12, -0.004], 0.042); // shin
    // Boots: shaft, body with a toe, dark sole
    add("mid", o.boot, knee, 0, [x, 0.105, 0.0], [0.062, 0.052, 0.066]);
    add("mid", o.boot, knee, 0, [x, 0.058, 0.06], [0.052, 0.054, 0.135]);
    add("small", 0x121316, knee, 0, [x, 0.012, 0.06], [0.056, 0.014, 0.14]);
    // Thigh cargo pocket on the outside
    if (hi)
      cube(
        shade(o.trouser, 0.82),
        hip,
        [s * 0.176, 0.7, 0.02],
        [0.012, 0.06, 0.05],
      );
    if (hi && o.belt)
      cube(0x5a4330, hip, [s * 0.17, 0.94, 0.04], [0.025, 0.05, 0.035]); // pouch
  }

  // --- pelvis, belt, torso, clothing ---
  add("big", o.trouser, 0, 0, [0, 0.93, 0], [0.165, 0.11, 0.105]);
  add("small", 0x1a1a1c, 0, 0, [0, 1.025, 0], [0.152, 0.022, 0.098]);
  if (hi) cube(0xb8bcc2, 0, [0, 1.025, 0.1], [0.022, 0.014, 0.006]); // buckle
  shell(o.shirt, TORSO); // waist, chest and sloping shoulders in one surface
  // Surface depth of the torso (or the vest over it) at height y, a little to
  // the side x: where flat details sit
  const vestPts = TORSO.filter(([y]) => y >= 1.0 && y <= 1.45).map(([y, r]) => [
    y,
    r + 0.012,
  ]);
  const frontZ = (pts, x, y) => {
    const r = widthAt(pts, y);
    return TORSO_DEPTH * r * Math.sqrt(Math.max(0.05, 1 - (x / r) ** 2));
  };
  const hasVest = o.vest != null;
  const skin = hasVest ? vestPts : TORSO;
  if (hasVest) {
    // Hi-vis vest: an open shell a little proud of the shirt, two reflective
    // bands (thin shells above it) and a zip down the front
    shell(o.vest, vestPts);
    for (const y of hi ? [1.1, 1.28] : [1.2]) {
      shell(
        0xeceff1,
        [y - 0.024, y + 0.024].map((yy) => [yy, widthAt(vestPts, yy) + 0.006]),
      );
    }
  }
  if (hi) {
    // Zip: small flat pieces that follow the surface
    for (const y of [1.4, 1.32, 1.24, 1.16, 1.08])
      cube(
        shade(hasVest ? o.shirt : o.shirt, 0.65),
        0,
        [0, y, frontZ(skin, 0, y) + 0.001],
        [0.006, 0.045, 0.004],
      );
  }
  if (o.badge && hi) {
    // ID badge on the wearer's left chest, flat on the surface
    const bz = frontZ(skin, 0.085, 1.27) + 0.004;
    cube(0xf4f4f4, 0, [0.085, 1.27, bz], [0.028, 0.038, 0.004]);
    cube(0x2f6db3, 0, [0.085, 1.295, bz + 0.002], [0.028, 0.01, 0.002]);
  }

  // --- arms and hands ---
  for (const s of [1, -1]) {
    const sh = s > 0 ? 5 : 7;
    const el = s > 0 ? 6 : 8;
    const x = s * 0.192;
    add("mid", o.shirt, sh, 0, [s * 0.185, 1.435, 0], [0.054, 0.058, 0.058]); // deltoid
    limb(o.shirt, sh, 0, [s * 0.188, 1.42, 0], 0.052, [x, 1.14, 0], 0.04); // upper arm
    limb(o.shirt, el, 0, [x, 1.14, 0], 0.039, [x + s * 0.002, 0.89, 0], 0.03); // forearm
    if (hi)
      add(
        "small",
        shade(o.shirt, 0.8),
        el,
        0,
        [x + s * 0.004, 0.875, 0],
        [0.037, 0.016, 0.039],
      ); // cuff
    // Glove (or bare hand): palm, curled fingers, thumb
    const hk = o.glove == null ? 1 : 0;
    const hc = o.glove == null ? BASE_SKIN : o.glove;
    add("mid", hc, el, hk, [x + s * 0.004, 0.815, 0.005], [0.034, 0.047, 0.02]);
    if (hi) {
      for (const f of [-1, 0, 1]) {
        add(
          "tiny",
          hc,
          el,
          hk,
          [x + s * 0.004 + f * 0.0105, 0.755, 0.018],
          [0.0085, 0.036, 0.0105],
          [-0.22, 0, 0],
        );
      }
      add(
        "tiny",
        hc,
        el,
        hk,
        [x + s * 0.004 - s * 0.03, 0.805, 0.022],
        [0.011, 0.03, 0.012],
        [0, 0, s * 0.35],
      );
    } else {
      add(
        "small",
        hc,
        el,
        hk,
        [x + s * 0.004, 0.755, 0.014],
        [0.03, 0.04, 0.016],
        [-0.2, 0, 0],
      );
    }
  }

  // --- head: neck, face, hair, hat, glasses ---
  add("mid", BASE_SKIN, 9, 1, [0, 1.535, 0], [0.052, 0.062, 0.056]); // neck
  add("big", BASE_SKIN, 9, 1, [0, 1.64, 0.008], [0.078, 0.112, 0.092]); // head
  add("mid", 0xffffff, 9, 2, [0, 1.655, -0.022], [0.082, 0.098, 0.088]); // hair
  if (hi) {
    add("tiny", BASE_SKIN, 9, 1, [0, 1.622, 0.098], [0.014, 0.022, 0.02]); // nose
    for (const s of [1, -1]) {
      add(
        "tiny",
        BASE_SKIN,
        9,
        1,
        [s * 0.079, 1.635, 0.0],
        [0.012, 0.028, 0.02],
      ); // ear
      add(
        "tiny",
        0x1b1a1a,
        9,
        0,
        [s * 0.033, 1.65, 0.087],
        [0.01, 0.007, 0.006],
      ); // eye
      add(
        "tiny",
        0xffffff,
        9,
        2,
        [s * 0.033, 1.672, 0.088],
        [0.019, 0.005, 0.007],
      ); // brow
    }
  }
  if (o.hat != null) {
    dome(o.hat, [0, 1.683, 0.0], [0.1, 0.092, 0.115]);
    add(
      "small",
      shade(o.hat, 0.96),
      9,
      0,
      [0, 1.686, 0.0],
      [0.122, 0.009, 0.133],
    ); // brim
    add(
      "small",
      shade(o.hat, 0.96),
      9,
      0,
      [0, 1.685, 0.115],
      [0.072, 0.008, 0.05],
      [0.15, 0, 0],
    ); // peak
    if (hi) cube(shade(o.hat, 0.88), 9, [0, 1.772, 0.0], [0.01, 0.008, 0.095]); // ridge
  } else if (o.cap != null) {
    dome(o.cap, [0, 1.688, 0.0], [0.092, 0.072, 0.1]);
    add(
      "small",
      shade(o.cap, 0.9),
      9,
      0,
      [0, 1.683, 0.1],
      [0.07, 0.006, 0.055],
      [0.22, 0, 0],
    ); // visor
  }
  if (o.muffs && hi) {
    for (const s of [1, -1])
      add(
        "small",
        0x3b4350,
        9,
        0,
        [s * 0.092, 1.64, 0.0],
        [0.03, 0.042, 0.034],
      );
    cube(0x3b4350, 9, [0, 1.74, 0.0], [0.092, 0.006, 0.006]);
  }
  if (o.glasses) {
    cube(0xa9c4d8, 9, [0, 1.652, 0.092], [0.067, 0.014, 0.006]);
    if (hi) {
      for (const s of [1, -1])
        cube(0x8b9aa8, 9, [s * 0.074, 1.652, 0.046], [0.003, 0.004, 0.046]);
    }
  }

  const merged = mergeGeometries(list, false);
  for (const g of list) g.dispose();
  return merged;
}

const CUBE = buildCube();

function buildCube() {
  const pos = [];
  const nor = [];
  const faces = [
    [
      [1, 0, 0],
      [
        [0.5, -0.5, -0.5],
        [0.5, 0.5, -0.5],
        [0.5, 0.5, 0.5],
        [0.5, -0.5, 0.5],
      ],
    ],
    [
      [-1, 0, 0],
      [
        [-0.5, -0.5, 0.5],
        [-0.5, 0.5, 0.5],
        [-0.5, 0.5, -0.5],
        [-0.5, -0.5, -0.5],
      ],
    ],
    [
      [0, 1, 0],
      [
        [-0.5, 0.5, 0.5],
        [0.5, 0.5, 0.5],
        [0.5, 0.5, -0.5],
        [-0.5, 0.5, -0.5],
      ],
    ],
    [
      [0, -1, 0],
      [
        [-0.5, -0.5, -0.5],
        [0.5, -0.5, -0.5],
        [0.5, -0.5, 0.5],
        [-0.5, -0.5, 0.5],
      ],
    ],
    [
      [0, 0, 1],
      [
        [-0.5, -0.5, 0.5],
        [0.5, -0.5, 0.5],
        [0.5, 0.5, 0.5],
        [-0.5, 0.5, 0.5],
      ],
    ],
    [
      [0, 0, -1],
      [
        [0.5, -0.5, -0.5],
        [-0.5, -0.5, -0.5],
        [-0.5, 0.5, -0.5],
        [0.5, 0.5, -0.5],
      ],
    ],
  ];
  for (const [n, q] of faces) {
    for (const i of [0, 1, 2, 0, 2, 3]) {
      pos.push(...q[i]);
      nor.push(...n);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new Float32BufferAttribute(nor, 3));
  return g;
}

function paint(g, color, joint) {
  const n = g.attributes.position.count;
  _c.set(color);
  const rgb = new Float32Array(n * 3);
  const jt = new Float32Array(n).fill(joint);
  for (let i = 0; i < n; i++) _c.toArray(rgb, i * 3);
  g.setAttribute("color", new Float32BufferAttribute(rgb, 3));
  g.setAttribute("aJoint", new Float32BufferAttribute(jt, 1));
  // Everything merged must share one attribute set
  for (const name of Object.keys(g.attributes)) {
    if (!["position", "normal", "color", "aJoint"].includes(name))
      g.deleteAttribute(name);
  }
}

const shade = (hex, k) => new Color(hex).multiplyScalar(k).getHex();

// ---- the animation shader -------------------------------------------------------
const GLSL_DECL = /* glsl */ `
attribute float aJoint;
attribute vec4 aAnim; // x walk phase (rad), y walk amount 0..1, z idle mode, w seed 0..1
uniform float uTime;
uniform vec3 uSkin[${N_TONES}];
uniform vec3 uHair[${N_TONES}];

mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
mat3 rotY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }
mat3 rotZ(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0); }

// Turn a point (and its normal) about a pivot
void bend(inout vec3 p, inout vec3 n, mat3 r, vec3 pivot) {
  p = r * (p - pivot) + pivot;
  n = r * n;
}

// Joint angles: negative X rotation swings a hanging limb forward
void poseWorker(inout vec3 p, inout vec3 n) {
  float walk = aAnim.y;
  float ph = aAnim.x;
  float mode = aAnim.z;
  float sd = aAnim.w;
  float t = uTime + sd * 41.0;
  float jf = mod(aJoint, 16.0);
  int j = int(jf + 0.5);
  float HALF_TURN = 3.14159265;

  // Idle pose per mode: lean, head pitch / yaw, per-arm shoulder and elbow
  float lean = 0.012 * sin(t * 1.3);
  float hPitch = 0.0;
  float hYaw = 0.35 * sin(t * 0.31 + sd * 6.0) * (0.5 + 0.5 * sin(t * 0.13 + sd * 3.0));
  float shL = 0.0, shR = 0.0, elL = -0.22, elR = -0.22, abd = 0.07;
  float sway = 0.012 * sin(t * 0.55 + sd * 5.0); // weight shift
  if (mode > 0.5 && mode < 1.5) { // inspect: lean in, look down, hold a part
    lean = 0.17 + 0.02 * sin(t * 0.8); hPitch = 0.32 + 0.05 * sin(t * 0.6);
    shL = -0.95; elL = -1.5 + 0.08 * sin(t * 1.1); shR = -0.45; elR = -0.9; abd = 0.04;
    hYaw *= 0.4;
  } else if (mode > 1.5 && mode < 2.5) { // type: forearms level, fingers tapping
    lean = 0.05; hPitch = 0.2;
    shL = -0.7; shR = -0.7; elL = -1.5 + 0.05 * sin(t * 13.0); elR = -1.5 + 0.05 * sin(t * 11.0 + 1.5); abd = 0.03;
    hYaw *= 0.3;
  } else if (mode > 2.5) { // guide: right arm up, waving the truck in
    shR = -2.75; elR = -0.35 + 0.55 * sin(t * 5.0); abd = 0.05;
    hYaw = 0.5 * sin(t * 0.7);
  }

  // Walk: legs swing in opposition, arms against the legs
  float phL = ph;
  float phR = ph + HALF_TURN;
  float hipL = mix(sway, -0.55 * sin(phL), walk);
  float hipR = mix(-sway, -0.55 * sin(phR), walk);
  float kneeL = walk * (0.1 + 0.95 * max(0.0, cos(phL)));
  float kneeR = walk * (0.1 + 0.95 * max(0.0, cos(phR)));
  float armL = 0.5 * sin(phL);   // left arm leads with the right leg
  float armR = -0.5 * sin(phL);
  shL = mix(shL, armL, walk);
  shR = mix(shR, armR, walk);
  elL = mix(elL, -(0.35 + 0.45 * max(0.0, -armL / 0.5)) - 0.1, walk);
  elR = mix(elR, -(0.35 + 0.45 * max(0.0, -armR / 0.5)) - 0.1, walk);
  lean = mix(lean, 0.06, walk);
  float twist = 0.13 * walk * sin(phL) + 0.02 * sin(t * 0.4);
  float bob = 0.024 * walk * cos(2.0 * ph) + 0.002 * sin(t * 1.3);

  vec3 hipPivot = vec3(0.0, 0.95, 0.0);
  bool upper = false;
  if (j == 1 || j == 2) {
    if (j == 2) bend(p, n, rotX(kneeL), vec3(0.095, 0.49, 0.01));
    bend(p, n, rotX(hipL), vec3(0.095, 0.93, 0.0));
  } else if (j == 3 || j == 4) {
    if (j == 4) bend(p, n, rotX(kneeR), vec3(-0.095, 0.49, 0.01));
    bend(p, n, rotX(hipR), vec3(-0.095, 0.93, 0.0));
  } else if (j >= 5 && j <= 8) {
    float s = (j <= 6) ? 1.0 : -1.0;
    float sh = (j <= 6) ? shL : shR;
    float el = (j <= 6) ? elL : elR;
    if (j == 6 || j == 8) bend(p, n, rotX(el), vec3(s * 0.192, 1.14, 0.0));
    bend(p, n, rotZ(s * abd) * rotX(sh), vec3(s * 0.185, 1.435, 0.0));
    upper = true;
  } else if (j == 9) {
    bend(p, n, rotY(hYaw) * rotX(hPitch), vec3(0.0, 1.5, 0.0));
    upper = true;
  } else {
    upper = true;
  }
  if (upper) bend(p, n, rotY(twist) * rotX(lean), hipPivot);
  p.y += bob;
}

// Per-person skin and hair tone from the seed (kind 1 skin, 2 hair)
vec3 tintFor(float seed) {
  int kind = int(floor(aJoint / 16.0 + 0.001));
  int idx = int(floor(fract(seed * 7.31) * ${N_TONES}.0));
  vec3 c = vec3(1.0);
  if (kind == 1) { for (int i = 0; i < ${N_TONES}; i++) if (i == idx) c = uSkin[i]; }
  if (kind == 2) { for (int i = 0; i < ${N_TONES}; i++) if (i == idx) c = uHair[i]; }
  return c;
}
`;

// Patch a MeshStandardMaterial / MeshDepthMaterial vertex shader in place
function patch(material, uniforms, depth) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${GLSL_DECL}`)
      .replace(
        "vec3 transformed = vec3( position );",
        depth
          ? "vec3 wN = vec3(0.0, 1.0, 0.0); vec3 transformed = vec3(position); poseWorker(transformed, wN);"
          : "vec3 transformed = wPos;",
      );
    if (!depth) {
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <beginnormal_vertex>",
          "#include <beginnormal_vertex>\nvec3 wPos = position;\nposeWorker(wPos, objectNormal);",
        )
        .replace(
          "#include <color_vertex>",
          "#include <color_vertex>\nvColor.rgb *= tintFor(aAnim.w);",
        );
    }
  };
  material.customProgramCacheKey = () => (depth ? "worker-depth" : "worker");
}

// The material pair (colour + shadow depth) and the shared clock. `base` is a
// vertex-coloured MeshStandardMaterial from the scene's material set (freed with
// it); the depth material is freed by dispose().
export function createWorkerRig(base) {
  const tone = (hex, ref) => {
    // Linear ratio tone / reference, so the tinted vertex colour lands on tone
    const a = new Color(hex);
    const b = new Color(ref);
    return new Vector3(a.r / b.r, a.g / b.g, a.b / b.b);
  };
  const uniforms = {
    uTime: { value: 0 },
    uSkin: { value: SKINS.map((h) => tone(h, BASE_SKIN)) },
    // Hair vertices are painted white: the multiplier IS the colour
    uHair: { value: HAIRS.map((h) => tone(h, 0xffffff)) },
  };
  patch(base, uniforms, false);
  const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
  patch(depth, uniforms, true);
  return {
    material: base,
    depthMaterial: depth,
    setTime(seconds) {
      uniforms.uTime.value = seconds;
    },
    // Attach per-instance animation data to a worker mesh: one attribute
    // (capacity x vec4) shared by every geometry the mesh may swap between
    // (detail levels). Returns it; write [phase, walk, mode, seed] per slot.
    attach(mesh, capacity, geometries = [mesh.geometry]) {
      const attr = new InstancedBufferAttribute(
        new Float32Array(capacity * 4),
        4,
      );
      attr.setUsage(DynamicDrawUsage);
      for (const g of geometries) g.setAttribute("aAnim", attr);
      mesh.customDepthMaterial = depth;
      // The animated pose is not in the AO gbuffer pass (a rest pose there
      // would darken the wrong places)
      mesh.userData.noAO = true;
      return attr;
    },
    dispose() {
      depth.dispose();
    },
  };
}

// Pick the idle mode of a person: hash + clock slices so people do not all do
// the same thing. `role` is the factory kind; `busy` = standing at a machine.
export function idleMode(role, hash, seconds, near) {
  const slice = Math.floor(seconds / 14 + hash * 9);
  const r = (Math.sin(slice * 12.9898 + hash * 78.233) * 43758.5453) % 1;
  const u = Math.abs(r);
  if (role === "technician")
    return near ? MODE.type : u < 0.5 ? MODE.inspect : MODE.stand;
  if (role === "packer") return u < 0.35 ? MODE.inspect : MODE.stand;
  return u < 0.55 ? MODE.inspect : MODE.stand;
}
