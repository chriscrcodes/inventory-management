// One-off route checker for the Digital Twin cargo routes. NOT part of the
// build and not a test dependency.
//
// Samples every route every 0.5 degrees of arc (great circle between waypoints,
// exactly how the client draws them) and tests each sample against the land
// mask the globe uses (client/public/twin/land-110m.json):
//   - ships (kind "sea") should be on water, except within ~150 km of their
//     port (the first/last waypoint) and at the Suez, Panama and English
//     Channel passages (listed below as allowed);
//   - trucks (kind "road") should be on land, except at the Channel tunnel.
//
// Usage (from the repo root), with the routes dumped from the server:
//   cd server && uv run python -c "import json; from twin.routes import SEA, ROAD; \
//     out=[{'name':'-'.join(sorted(k))+'-'+kind,'kind':kind,'waypoints':[list(p) for p in v[1]]} \
//     for kind,d in (('sea',SEA),('road',ROAD)) for k,v in d.items()]; \
//     json.dump(out, open('/tmp/routes.json','w'))"
//   node client/scripts/check-routes.mjs /tmp/routes.json
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const MASK = resolve(here, "../public/twin/land-110m.json");
const routesPath = process.argv[2];
if (!routesPath) {
  console.error("usage: node check-routes.mjs <routes.json>");
  process.exit(2);
}

const DEG = Math.PI / 180;
const STEP_DEG = 0.5;
const PORT_KM = 150;
const EARTH_KM = 6371;

// ---- land mask (same decoding as client/src/twin/landMask.js) ----------------
const { w, h, rle } = JSON.parse(readFileSync(MASK, "utf8"));
const bits = new Uint8Array(w * h);
{
  let pos = 0;
  let val = 0;
  for (const run of rle) {
    if (val) bits.fill(1, pos, pos + run);
    pos += run;
    val ^= 1;
  }
}
const isLand = (lat, lng) => {
  const x = Math.min(w - 1, Math.max(0, Math.floor(lng + 180)));
  const y = Math.min(h - 1, Math.max(0, Math.floor(90 - lat)));
  return bits[y * w + x] === 1;
};

// ---- geometry -----------------------------------------------------------------
const toVec = (lat, lng) => {
  const la = lat * DEG;
  const lo = lng * DEG;
  return [
    Math.cos(la) * Math.cos(lo),
    Math.cos(la) * Math.sin(lo),
    Math.sin(la),
  ];
};
const toLatLng = ([x, y, z]) => [
  Math.asin(Math.max(-1, Math.min(1, z))) / DEG,
  Math.atan2(y, x) / DEG,
];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const km = (a, b) =>
  Math.acos(Math.max(-1, Math.min(1, dot(toVec(...a), toVec(...b))))) *
  EARTH_KM;

// Points every STEP_DEG along the great circle a -> b (slerp on unit vectors)
function* segmentSamples(a, b) {
  const va = toVec(...a);
  const vb = toVec(...b);
  const omega = Math.acos(Math.max(-1, Math.min(1, dot(va, vb))));
  const n = Math.max(1, Math.ceil(omega / (STEP_DEG * DEG)));
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const s = Math.sin(omega);
    const ka = s < 1e-9 ? 1 - t : Math.sin((1 - t) * omega) / s;
    const kb = s < 1e-9 ? t : Math.sin(t * omega) / s;
    yield toLatLng([
      ka * va[0] + kb * vb[0],
      ka * va[1] + kb * vb[1],
      ka * va[2] + kb * vb[2],
    ]);
  }
}

// Passages where a ship is allowed on "land" (the 1-degree mask has no canals,
// straits or narrow seas): [name, latMin, latMax, lngMin, lngMax]
const SHIP_PASSAGES = [
  ["Suez / Red Sea north", 26.5, 32.0, 31.5, 34.5],
  ["Panama", 7.0, 10.0, -81.0, -79.0],
  ["English Channel", 48.0, 52.0, -6.5, 2.5],
];
// Trucks may cross the Channel by tunnel
const TRUCK_PASSAGES = [["Channel tunnel", 50.5, 51.4, 0.9, 2.0]];
const inBox = (box, lat, lng) =>
  lat >= box[1] && lat <= box[2] && lng >= box[3] && lng <= box[4];

// ---- check ----------------------------------------------------------------------
const routes = JSON.parse(readFileSync(routesPath, "utf8"));
let violations = 0;
for (const r of routes) {
  const wps = r.waypoints;
  const ends = [wps[0], wps[wps.length - 1]];
  const wantLand = r.kind === "road";
  const passages = wantLand ? TRUCK_PASSAGES : SHIP_PASSAGES;
  const bad = [];
  const tolerated = { port: 0, passage: new Set() };
  let samples = 0;
  const check = ([lat, lng]) => {
    samples++;
    if (isLand(lat, lng) === wantLand) return;
    const box = passages.find((p) => inBox(p, lat, lng));
    if (box) {
      tolerated.passage.add(box[0]);
      return;
    }
    if (ends.some((e) => km(e, [lat, lng]) <= PORT_KM)) {
      tolerated.port++;
      return;
    }
    bad.push([lat, lng]);
  };
  for (let i = 0; i + 1 < wps.length; i++) {
    for (const p of segmentSamples(wps[i], wps[i + 1])) check(p);
  }
  check(wps[wps.length - 1]);

  const what = wantLand ? "on water" : "on land";
  const note = `${tolerated.port} near-port, passages: ${
    [...tolerated.passage].join(", ") || "none"
  }`;
  if (!bad.length) {
    console.log(`OK    ${r.name}: ${samples} samples, none ${what} (${note})`);
    continue;
  }
  violations += bad.length;
  console.log(
    `FAIL  ${r.name}: ${bad.length}/${samples} samples ${what} (${note})`,
  );
  // Compact the report: consecutive samples collapse into spans
  let spanStart = bad[0];
  let prev = bad[0];
  const flush = (a, b) =>
    console.log(
      `        ${a[0].toFixed(1)}, ${a[1].toFixed(1)}` +
        (a === b ? "" : `  ->  ${b[0].toFixed(1)}, ${b[1].toFixed(1)}`),
    );
  for (const p of bad.slice(1)) {
    if (km(prev, p) > 120) {
      flush(spanStart, prev);
      spanStart = p;
    }
    prev = p;
  }
  flush(spanStart, prev);
}
console.log(
  violations ? `\n${violations} violating samples in total` : "\nNo violations",
);
process.exit(violations ? 1 : 0);
