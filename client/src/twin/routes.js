import { Vector3 } from "three";
import { greatCircleAngle, greatCirclePoints } from "./geo.js";

// Route sampler for cargo shipments. A route is a list of [lat, lng]
// waypoints; between waypoints the path follows the great circle (slerp on
// unit vectors), so it is safe across the antimeridian (no lng wrap logic).
// The dense polyline is stored once with cumulative arc lengths, so sample(t)
// is uniform in distance, not in waypoint index.

const SURFACE = 1.006; // ride height of ships and trucks (globe radius 1)
const PLANE_LIFT = 0.12; // extra height at mid-flight
const SEGMENT_STEP = 0.02; // rad (~1.1 deg) between dense points

export const routeRadius = (mode, t) =>
  mode === "plane" ? SURFACE + PLANE_LIFT * Math.sin(Math.PI * t) : SURFACE;

export function createRoute(waypoints, mode) {
  // Dense unit vectors: every segment subdivided by its angular length
  const pts = [];
  for (let i = 0; i + 1 < waypoints.length; i++) {
    const a = { lat: waypoints[i][0], lng: waypoints[i][1] };
    const b = { lat: waypoints[i + 1][0], lng: waypoints[i + 1][1] };
    const omega = greatCircleAngle(a, b);
    const n = Math.max(2, Math.ceil(omega / SEGMENT_STEP));
    const seg = greatCirclePoints(a, b, n, 0);
    // The first point of every segment but the first duplicates the last
    // point of the previous one
    for (let k = i === 0 ? 0 : 1; k < seg.length; k++) pts.push(seg[k]);
  }
  const count = pts.length;
  const cum = new Float32Array(count); // cumulative arc length (radians)
  for (let i = 1; i < count; i++) {
    cum[i] = cum[i - 1] + pts[i - 1].angleTo(pts[i]);
  }
  const length = count > 1 ? cum[count - 1] : 0;

  const a = new Vector3();
  const b = new Vector3();

  // Index i such that cum[i] <= u < cum[i+1]
  const locate = (u) => {
    let lo = 0;
    let hi = count - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cum[mid] <= u) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  // Position (with lift) and unit tangent at fraction t of the route length.
  // Writes into `pos` and `tan` and returns the sampled radius.
  function sample(t, pos, tan) {
    if (count < 2) {
      pos.copy(pts[0] || a.set(0, 0, 1)).multiplyScalar(SURFACE);
      tan.set(0, 0, 1);
      return SURFACE;
    }
    const tt = Math.min(1, Math.max(0, t));
    const u = tt * length;
    const i = locate(u);
    const span = cum[i + 1] - cum[i];
    const f = span > 1e-9 ? (u - cum[i]) / span : 0;
    a.copy(pts[i]);
    b.copy(pts[i + 1]);
    pos.copy(a).lerp(b, f).normalize();
    // Tangent: the segment direction, made perpendicular to the radial
    tan.copy(b).sub(a);
    tan.addScaledVector(pos, -tan.dot(pos));
    if (tan.lengthSq() < 1e-14) tan.set(0, 0, 1);
    tan.normalize();
    const r = routeRadius(mode, tt);
    pos.multiplyScalar(r);
    return r;
  }

  return { length, count, sample, mode };
}
