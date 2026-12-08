// One-off baker for the Digital Twin globe land mask. NOT part of the build.
//
// Output: client/public/twin/land-110m.json -> {w, h, rle} where the mask is a
// 360x180 (1 degree) equirectangular boolean grid, row-major from the north
// pole (row 0 = lat 89.5) and west edge (col 0 = lng -179.5). `rle` is a list
// of alternating run lengths starting with a WATER run (may be 0).
//
// Source: Natural Earth 1:110m land (public domain), via the npm package
//   world-atlas (ISC licence) -> land-110m.json (TopoJSON).
// Tools: topojson-client (ISC), d3-geo (ISC) for geoContains.
//
// How to re-run (deps go in a temp dir OUTSIDE the repo; nothing is added to
// client/package.json):
//   D=$(mktemp -d)
//   (cd "$D" && npm init -y && npm install world-atlas topojson-client d3-geo)
//   BAKE_DEPS="$D" node client/scripts/bake-land.mjs      # from the repo root
//
// Only this script and the generated JSON are committed.
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const deps = process.env.BAKE_DEPS;
if (!deps) {
  console.error("Set BAKE_DEPS to the temp dir where the deps are installed.");
  process.exit(1);
}
const req = createRequire(path.join(deps, "package.json"));
// Resolve then import by file URL so packages outside the repo are found.
const load = (name) => import(pathToFileURL(req.resolve(name)).href);
const { feature } = await load("topojson-client");
const { geoContains } = await load("d3-geo");
const topo = JSON.parse(
  readFileSync(req.resolve("world-atlas/land-110m.json"), "utf8"),
);
const land = feature(topo, topo.objects.land);

const W = 360;
const H = 180;
const bits = new Uint8Array(W * H);
for (let y = 0; y < H; y++) {
  const lat = 90 - (y + 0.5);
  for (let x = 0; x < W; x++) {
    const lng = -180 + (x + 0.5);
    bits[y * W + x] = geoContains(land, [lng, lat]) ? 1 : 0;
  }
}

// Run-length encode: first run counts zeros (water), then alternates.
const rle = [];
let cur = 0;
let run = 0;
for (const b of bits) {
  if (b === cur) run++;
  else {
    rle.push(run);
    cur = b;
    run = 1;
  }
}
rle.push(run);

const out = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../public/twin/land-110m.json",
);
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ w: W, h: H, rle }));
const landCells = bits.reduce((a, b) => a + b, 0);
console.log(
  `wrote ${out}: ${rle.length} runs, land ${((landCells / bits.length) * 100).toFixed(1)}%`,
);
