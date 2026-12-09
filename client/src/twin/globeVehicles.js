import { BufferGeometry, Color } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { buildPlane } from "./planeModels.js";
import { buildShip } from "./shipModels.js";
import { Mesher } from "./shapes.js";

// Silhouettes of the cargo vehicles drawn on the globe (shipments.js): the
// same procedural ship and plane as the factory pads at a low level of
// detail, plus a small truck. Every vehicle comes in two levels:
//   near  ~1.5-2.5k triangles (camera zoomed in on a region)
//   far   ~100-300 triangles (the default globe distance, and the Low tier)
// The vertex colours are lifted (so a dark hull still reads on the dark sea)
// and the light is baked into them (top faces brighter than the flanks), since
// the markers are drawn with an unlit material.
//
// Local axes: +Z forward, +Y up (the radial direction), sizes in globe radii.

const SIZE = { plane: 0.062, ship: 0.064, truck: 0.048 }; // marker length
const LIFT = 0.0016; // keeps the keel / wheels above the sea sphere

// Normalise the vertex colours: lift toward light and bake directional light
function finish(geo, scale, { lift = 0.38 } = {}) {
  geo.scale(scale, scale, scale);
  geo.translate(0, LIFT, 0);
  const nor = geo.attributes.normal;
  const col = geo.attributes.color;
  const c = new Color();
  for (let i = 0; i < col.count; i++) {
    c.fromBufferAttribute(col, i);
    c.r += (0.85 - c.r) * lift;
    c.g += (0.85 - c.g) * lift;
    c.b += (0.85 - c.b) * lift;
    // Key light from above and a little ahead, a cool sky fill from the side
    const ny = nor.getY(i);
    const nz = nor.getZ(i);
    const nx = nor.getX(i);
    const k =
      0.55 + 0.35 * Math.max(0, ny) + 0.1 * Math.max(0, nz * 0.5 + nx * 0.3);
    const bottom = ny < -0.4 ? 0.8 : 1;
    c.multiplyScalar(Math.min(1.1, k) * bottom);
    col.setXYZ(i, c.r, c.g, c.b);
  }
  geo.computeBoundingSphere();
  return geo;
}

// Merge geometries that all carry position + normal + color (uv is dropped)
function join(list) {
  const prepared = list.map((g) => {
    const x = g.index ? g.toNonIndexed() : g.clone();
    x.deleteAttribute("uv");
    return x;
  });
  const merged = mergeGeometries(prepared, false) || new BufferGeometry();
  for (const g of prepared) g.dispose();
  for (const g of list) g.dispose();
  return merged;
}

function truck(lod) {
  const M = new Mesher();
  const far = lod === "far";
  const trailer = 0xe3e6ea;
  const cab = 0x3d6f9a;
  const dark = 0x2b3038;
  // Trailer box, chassis and the cab
  M.box(trailer, 0, 1.95, -1.4, 2.5, 2.7, 8.6);
  M.box(dark, 0, 0.62, -1.0, 2.0, 0.34, 9.6);
  M.box(cab, 0, 1.65, 4.25, 2.4, 2.1, 2.2);
  M.box(0x16212c, 0, 2.2, 5.36, 2.0, 0.8, 0.04);
  M.box(0x1d2126, 0, 0.9, 5.4, 2.3, 0.4, 0.1);
  if (!far) {
    M.box(0xcfd5db, 0, 3.4, -1.4, 2.4, 0.08, 8.4); // roof
    for (let k = 0; k < 5; k++)
      M.box(0xd3d8de, 1.27, 1.95, -4.4 + k * 1.6, 0.05, 2.5, 0.12);
    for (let k = 0; k < 5; k++)
      M.box(0xd3d8de, -1.27, 1.95, -4.4 + k * 1.6, 0.05, 2.5, 0.12);
    M.box(cab, 0, 3.0, 3.7, 2.3, 0.4, 1.1); // roof deflector
    for (const s of [1, -1]) {
      M.box(0xfff1d0, s * 0.85, 0.95, 5.46, 0.4, 0.2, 0.04);
      M.box(0xff3b30, s * 1.05, 1.3, -5.74, 0.3, 0.4, 0.04);
    }
  }
  const wheels = far
    ? [
        [1, 4.2],
        [-1, 4.2],
        [1, -2.6],
        [-1, -2.6],
      ]
    : [
        [1, 4.4],
        [-1, 4.4],
        [1, -1.8],
        [-1, -1.8],
        [1, -3.2],
        [-1, -3.2],
      ];
  for (const [s, z] of wheels)
    M.cyl(
      0x1b1d21,
      s * 1.2,
      0.5,
      z,
      0.52,
      0.52,
      0.4,
      far ? 6 : 12,
      0,
      0,
      Math.PI / 2,
    );
  return finish(M.build(), SIZE.truck / 12);
}

function ship(lod) {
  const m = buildShip("container", lod === "far" ? "far" : "low");
  return finish(join([m.hull, m.deck]), SIZE.ship / 16.2);
}

function plane(lod) {
  const m = buildPlane(lod === "far" ? "far" : "low");
  m.gear?.dispose();
  // The marker flies: no gear, and a little larger than the pad model's share
  return finish(join([m.body]), SIZE.plane / 12);
}

const BUILD = { plane, ship, truck };

// geometries(): { plane: { near, far }, ship: {...}, truck: {...} }
export function buildGlobeVehicles() {
  const out = {};
  for (const mode of Object.keys(BUILD))
    out[mode] = { near: BUILD[mode]("near"), far: BUILD[mode]("far") };
  return out;
}
