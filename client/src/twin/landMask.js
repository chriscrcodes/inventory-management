// Loads the baked 1-degree land mask (see client/scripts/bake-land.mjs) and
// turns it into a point cloud on a Fibonacci sphere.

export async function loadLandMask(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`land mask HTTP ${res.status}`);
  const { w, h, rle } = await res.json();
  const bits = new Uint8Array(w * h);
  // RLE alternates runs starting with water (value 0)
  let pos = 0;
  let val = 0;
  for (const run of rle) {
    if (val) bits.fill(1, pos, pos + run);
    pos += run;
    val ^= 1;
  }
  if (pos !== w * h) throw new Error("land mask size mismatch");
  return { w, h, bits };
}

export function isLand(mask, lat, lng) {
  const x = Math.min(mask.w - 1, Math.max(0, Math.floor(lng + 180)));
  const y = Math.min(mask.h - 1, Math.max(0, Math.floor(90 - lat)));
  return mask.bits[y * mask.w + x] === 1;
}

// Returns a Float32Array of unit-sphere xyz for roughly `target` land points.
// Points come from a Fibonacci spiral (even area coverage). Their order is
// spatially scrambled, so drawing only the first half still looks uniform;
// that is what the auto-downscale uses.
export function sampleLandPoints(mask, target = 12000) {
  let landCells = 0;
  for (let i = 0; i < mask.bits.length; i++) landCells += mask.bits[i];
  // Cell area shrinks toward the poles, so use the area-weighted land
  // fraction to size the spiral instead of the raw cell fraction.
  let weighted = 0;
  let total = 0;
  for (let y = 0; y < mask.h; y++) {
    const wgt = Math.cos(((90 - (y + 0.5)) * Math.PI) / 180);
    for (let x = 0; x < mask.w; x++) {
      total += wgt;
      if (mask.bits[y * mask.w + x]) weighted += wgt;
    }
  }
  const fraction = Math.max(
    0.05,
    weighted / total || landCells / mask.bits.length,
  );
  const n = Math.ceil(target / fraction);
  const golden = Math.PI * (3 - Math.sqrt(5));
  const out = new Float32Array(Math.ceil(target * 1.3) * 3);
  let k = 0;
  for (let i = 0; i < n && k + 3 <= out.length; i++) {
    const yy = 1 - (2 * (i + 0.5)) / n; // sin(lat)
    const r = Math.sqrt(1 - yy * yy);
    const theta = golden * i;
    const lat = (Math.asin(yy) * 180) / Math.PI;
    // Inverse of latLngToVec3 (x = -r cos(theta'), z = r sin(theta'))
    const x = -Math.cos(theta) * r;
    const z = Math.sin(theta) * r;
    let lng = (Math.atan2(z, -x) * 180) / Math.PI - 180;
    if (lng < -180) lng += 360;
    if (!isLand(mask, lat, lng)) continue;
    out[k++] = x;
    out[k++] = yy;
    out[k++] = z;
  }
  return out.slice(0, k);
}
