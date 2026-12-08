import { Vector3 } from "three";

const DEG = Math.PI / 180;

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const easeInOutCubic = (t) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

export const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

// Convention: +Y is north, lng 0 faces +Z... derived so that lng increases
// eastward when seen from outside (matches the land mask orientation).
export function latLngToVec3(lat, lng, radius = 1, target = new Vector3()) {
  const phi = (90 - lat) * DEG; // polar angle from +Y
  const theta = (lng + 180) * DEG;
  return target.set(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta),
  );
}

// Angular distance in radians between two lat/lng points
export function greatCircleAngle(a, b) {
  const va = latLngToVec3(a.lat, a.lng);
  const vb = latLngToVec3(b.lat, b.lng);
  return va.angleTo(vb);
}

// Points along the great circle between two sites, optionally lifted off the
// surface (sin bump) so arcs rise above the globe. Used by later phases.
export function greatCirclePoints(a, b, segments = 48, lift = 0) {
  const va = latLngToVec3(a.lat, a.lng);
  const vb = latLngToVec3(b.lat, b.lng);
  const omega = va.angleTo(vb);
  const out = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    // Spherical linear interpolation; guard the degenerate identical-points case
    const p =
      omega < 1e-6
        ? va.clone()
        : va
            .clone()
            .multiplyScalar(Math.sin((1 - t) * omega) / Math.sin(omega))
            .add(
              vb.clone().multiplyScalar(Math.sin(t * omega) / Math.sin(omega)),
            );
    p.normalize().multiplyScalar(1 + lift * Math.sin(Math.PI * t));
    out.push(p);
  }
  return out;
}
