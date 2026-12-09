import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Euler,
  Float32BufferAttribute,
  Matrix3,
  Matrix4,
  Quaternion,
  SphereGeometry,
  Vector3,
} from "three";

// Geometry toolkit of the vehicle models (ships, planes, quay and apron
// props). One `Mesher` collects any number of primitives and lofted surfaces
// into ONE non-indexed BufferGeometry with per-vertex `color` (and optionally
// `uv`), so a whole ship hull or a lathe-turned fuselage costs one draw call.
// Colour is stored per quad for lofted surfaces: bands (antifouling, boot
// stripe, livery, window rows) stay crisp while the normals are smooth.
//
// Pure maths, no GPU and no DOM until the geometry is drawn.

export const smooth = (a, b, x) => {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
};
export const lerp = (a, b, k) => a + (b - a) * k;
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// Tiny deterministic generator: a model looks the same on every build
export const rng = (seed) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};

// colour * k, as hex
export const shade = (hex, k) => new Color(hex).multiplyScalar(k).getHex();
export const mix = (a, b, k) => new Color(a).lerp(new Color(b), k).getHex();

const UNIT_BOX = new BoxGeometry(1, 1, 1);
const _c = new Color();
const _m = new Matrix4();
const _q = new Quaternion();
const _e = new Euler();
const _n = new Matrix3();
const _v = new Vector3();
const _w = new Vector3();
const _a = new Vector3();
const _b = new Vector3();

const cylCache = new Map();
const sphereCache = new Map();
const cylinder = (seg, capped) => {
  const key = `${seg}|${capped}`;
  let g = cylCache.get(key);
  if (!g) {
    // Unit cylinder (radius 1, height 1, tapered via the matrix is not
    // possible for rt != rb: build per call in cyl())
    g = new CylinderGeometry(1, 1, 1, seg, 1, !capped);
    cylCache.set(key, g);
  }
  return g;
};
const sphere = (seg, rings) => {
  const key = `${seg}|${rings}`;
  let g = sphereCache.get(key);
  if (!g) {
    g = new SphereGeometry(1, seg, rings);
    sphereCache.set(key, g);
  }
  return g;
};

export class Mesher {
  constructor({ uv = false, uvDefault = [0.5, 0.1] } = {}) {
    this.pos = [];
    this.nor = [];
    this.col = [];
    this.tex = uv ? [] : null;
    this.uvDefault = uvDefault;
  }

  get triangles() {
    return this.pos.length / 9;
  }

  // One vertex
  push(p, n, c, u, v) {
    this.pos.push(p.x, p.y, p.z);
    this.nor.push(n.x, n.y, n.z);
    this.col.push(c.r, c.g, c.b);
    if (this.tex) this.tex.push(u ?? this.uvDefault[0], v ?? this.uvDefault[1]);
  }

  // Any three.js geometry through a matrix (normals follow the inverse-
  // transpose, so non-uniform scales stay correct)
  geo(g, color, matrix) {
    _c.set(color);
    if (matrix) _n.getNormalMatrix(matrix);
    const pos = g.attributes.position;
    const nor = g.attributes.normal;
    const idx = g.index;
    const count = idx ? idx.count : pos.count;
    const pt = new Vector3();
    const nt = new Vector3();
    for (let k = 0; k < count; k++) {
      const i = idx ? idx.getX(k) : k;
      pt.fromBufferAttribute(pos, i);
      nt.fromBufferAttribute(nor, i);
      if (matrix) {
        pt.applyMatrix4(matrix);
        nt.applyMatrix3(_n).normalize();
      }
      this.push(pt, nt, _c);
    }
    return this;
  }

  // Copy another Mesher's triangles through a matrix (positions and normals)
  append(other, matrix) {
    _n.getNormalMatrix(matrix);
    const p = new Vector3();
    const n = new Vector3();
    for (let i = 0; i < other.pos.length; i += 3) {
      p.set(other.pos[i], other.pos[i + 1], other.pos[i + 2]).applyMatrix4(
        matrix,
      );
      n.set(other.nor[i], other.nor[i + 1], other.nor[i + 2])
        .applyMatrix3(_n)
        .normalize();
      this.pos.push(p.x, p.y, p.z);
      this.nor.push(n.x, n.y, n.z);
    }
    this.col.push(...other.col);
    return this;
  }

  matrix(x, y, z, sx, sy, sz, rx = 0, ry = 0, rz = 0) {
    return new Matrix4().compose(
      new Vector3(x, y, z),
      new Quaternion().setFromEuler(_e.set(rx, ry, rz)),
      new Vector3(sx, sy, sz),
    );
  }

  // Centre-based box; rotations in radians (XYZ order)
  box(color, x, y, z, w, h, d, rx, ry, rz) {
    return this.geo(UNIT_BOX, color, this.matrix(x, y, z, w, h, d, rx, ry, rz));
  }

  // Cylinder along Y with its own top / bottom radius
  cyl(
    color,
    x,
    y,
    z,
    rt,
    rb,
    h,
    seg = 10,
    rx = 0,
    ry = 0,
    rz = 0,
    caps = true,
  ) {
    const g = new CylinderGeometry(rt, rb, h, seg, 1, !caps);
    this.geo(g, color, this.matrix(x, y, z, 1, 1, 1, rx, ry, rz));
    g.dispose();
    return this;
  }

  // Ellipsoid (radii rx, ry, rz), optionally turned
  ell(color, x, y, z, ax, ay, az, seg = 10, rings = 6, rx = 0, ry = 0, rz = 0) {
    return this.geo(
      sphere(seg, rings),
      color,
      this.matrix(x, y, z, ax, ay, az, rx, ry, rz),
    );
  }

  // A prism between two points (4 sides by default, no caps): thin bars,
  // rails, cables, lattice members. ~8 triangles.
  tube(color, p0, p1, r = 0.02, sides = 4, caps = false) {
    _a.copy(p1).sub(p0);
    const len = _a.length();
    if (len < 1e-6) return this;
    _q.setFromUnitVectors(_b.set(0, 1, 0), _a.normalize());
    _m.compose(_v.copy(p0).add(p1).multiplyScalar(0.5), _q, _w.set(1, 1, 1));
    const g = new CylinderGeometry(r, r, len, sides, 1, !caps);
    this.geo(g, color, _m.clone());
    g.dispose();
    return this;
  }

  // One flat quad from four corners (counter-clockwise seen from the normal)
  quad(color, p0, p1, p2, p3) {
    _c.set(color);
    _a.copy(p1).sub(p0);
    _b.copy(p3).sub(p0);
    const n = new Vector3().crossVectors(_a, _b).normalize();
    for (const p of [p0, p1, p2, p0, p2, p3]) this.push(p, n, _c);
    return this;
  }

  // Lofted surface: nu x nv points (point(i, j, out)), smooth normals, one
  // colour per quad (colorOf(i, j) for the quad starting at i, j), optional
  // uv per point. `flip` reverses the winding.
  surface({ nu, nv, point, colorOf, uvOf, flip = false, wrapV = false }) {
    const P = new Array(nu * nv);
    const N = new Array(nu * nv);
    for (let i = 0; i < nu; i++)
      for (let j = 0; j < nv; j++) {
        P[i * nv + j] = point(i, j, new Vector3());
        N[i * nv + j] = new Vector3();
      }
    const jn = wrapV ? nv : nv - 1;
    const at = (i, j) => i * nv + (j % nv);
    const tri = (a, b, c) => {
      _a.copy(P[b]).sub(P[a]);
      _b.copy(P[c]).sub(P[a]);
      const n = new Vector3().crossVectors(_a, _b);
      if (flip) n.negate();
      N[a].add(n);
      N[b].add(n);
      N[c].add(n);
    };
    for (let i = 0; i < nu - 1; i++)
      for (let j = 0; j < jn; j++) {
        const a = at(i, j);
        const b = at(i + 1, j);
        const c = at(i + 1, j + 1);
        const d = at(i, j + 1);
        tri(a, b, c);
        tri(a, c, d);
      }
    for (const n of N) n.normalize();
    const uvp = [0, 0];
    for (let i = 0; i < nu - 1; i++)
      for (let j = 0; j < jn; j++) {
        _c.set(colorOf(i, j));
        const ids = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
        const jj = [j, j, j + 1, j + 1];
        const ii = [i, i + 1, i + 1, i];
        const order = flip ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3];
        for (const k of order) {
          const u = uvOf ? uvOf(ii[k], jj[k], uvp) : null;
          this.push(
            P[ids[k]],
            flip ? N[ids[k]] : N[ids[k]],
            _c,
            u ? u[0] : undefined,
            u ? u[1] : undefined,
          );
        }
      }
    return this;
  }

  build() {
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new Float32BufferAttribute(this.nor, 3));
    g.setAttribute("color", new Float32BufferAttribute(this.col, 3));
    if (this.tex) g.setAttribute("uv", new Float32BufferAttribute(this.tex, 2));
    g.computeBoundingSphere();
    return g;
  }
}

// Wing-like loft. `stations`: [{ le: Vector3 leading edge, chord, thick (as a
// fraction of the chord), chordDir: Vector3 (unit, toward the trailing edge),
// up: Vector3 (unit, the thickness direction), camber? }]. The section is a
// symmetric NACA-style thickness distribution, closed at the trailing edge:
// `pts` points per surface. `colorOf(i, j, upper)` colours a quad.
export function loftAirfoil(
  mesher,
  stations,
  { pts = 8, colorOf, flip = false } = {},
) {
  const n = pts * 2;
  const thick = (x) =>
    5 *
    (0.2969 * Math.sqrt(x) -
      0.126 * x -
      0.3516 * x * x +
      0.2843 * x * x * x -
      0.1036 * x * x * x * x);
  // Ring: trailing edge -> upper surface -> leading edge -> lower -> trailing
  const xs = [];
  for (let k = 0; k <= pts; k++) xs.push(Math.pow(k / pts, 1.6)); // dense at the LE
  const ring = [];
  for (let k = pts; k >= 0; k--) ring.push({ x: xs[k], s: 1 });
  for (let k = 1; k <= pts; k++) ring.push({ x: xs[k], s: -1 });
  mesher.surface({
    nu: stations.length,
    nv: ring.length,
    flip,
    point: (i, j, out) => {
      const st = stations[i];
      const r = ring[j];
      const y =
        st.thick * thick(r.x) * r.s + (st.camber || 0) * r.x * (1 - r.x);
      return out
        .copy(st.le)
        .addScaledVector(st.chordDir, st.chord * r.x)
        .addScaledVector(st.up, st.chord * y);
    },
    colorOf: (i, j) => colorOf(i, j, j < n / 2),
  });
}

// Lathe of a profile: rings [{ z, r, y?, color? }] around the Z axis (nose at
// +Z). `segs` radial segments; colorOf(ring, seg) per quad. `ovalY` squashes
// the section vertically. Returns the sampled ring list for patch placement.
export function lathe(
  mesher,
  rings,
  { segs = 20, colorOf, ovalY = 1, flip = false } = {},
) {
  mesher.surface({
    nu: rings.length,
    nv: segs,
    wrapV: true,
    flip,
    point: (i, j, out) => {
      const r = rings[i];
      // seg 0 at the top, going toward +X (the port side)
      const a = (j / segs) * Math.PI * 2;
      return out.set(
        Math.sin(a) * r.r,
        (r.y || 0) + Math.cos(a) * r.r * ovalY,
        r.z,
      );
    },
    colorOf,
  });
}

export { Vector3, Matrix4, Color };
