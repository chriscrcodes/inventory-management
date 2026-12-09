import {
  BoxGeometry,
  Color,
  GridHelper,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Quaternion,
  Vector3,
} from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { createLiveActors } from "./liveActors.js";
import {
  buildPrototypes,
  createFootprintDecals,
  createStudioMaterials,
  createTextureSet,
  mergeColoured,
} from "./protoKit.js";
import { STATE_HEX, STUDIO } from "./studioPalette.js";
import {
  BAY,
  DOCK_BOX,
  SLOTS,
  WALL,
  buildBay,
  buildDock,
  buildHalo,
  buildLoad,
  buildWallPanel,
  buildWallPost,
  hazardBox,
  hazardPlane,
  laneStrip,
} from "./warehouseModels.js";

// Rack bay: 1.1 m deep (x), 1.6 m tall, 2.4 m long (z). The bay pitch is
// 2.8 m along z, so a column of racks reads as one continuous aisle run.
// (The detailed bay model fills exactly this box; picking uses it too.)
const RACK = BAY;
const LEVEL_PITCH = 1.8;
const RACK_BASE = 0.8;
const DOCK = DOCK_BOX;
const MARGIN_X = 4;
const MARGIN_Z = 3;
// A rack whose quantity/status just changed flashes for this long
const FLASH_MS = 600;

// Stock status is shown by the load on the bay and by a lamp on its tag, never
// by tinting the rack. Lamp colour x gain: only low / critical pass the bloom
// threshold (gain > ~1), a healthy lamp is lit but does not glow.
const RACK_OK = new Color(STATE_HEX.running);
const RACK_AMBER = new Color(STUDIO.amber);
const RACK_RED = new Color(STUDIO.red);
const TAG_GAIN = { ok: 1.0, low: 4, critical: 6.5 };
const HOVER = new Color(STUDIO.blue);

// Focus outline: a thin frame on the floor plus a faint fill, pulsing
const OUTLINE_PAD = 0.3; // m around the node rectangle
const OUTLINE_W = 0.24; // frame thickness, m
const OUTLINE_Y = 0.05;
const OUTLINE_PULSE_MS = 900;

// Fake-AO decal and blob-shadow sizes (m)
const RACK_DECAL = { x: RACK.x + 0.9, z: RACK.z + 0.9 };
const BLOB_HZ = 10; // blob shadows follow the actors at this rate (Low tier)

const m4 = new Matrix4();
const qy = new Quaternion();
const v3 = new Vector3();
const ONE = new Vector3(1, 1, 1);
const UP = new Vector3(0, 1, 0);
const ZERO = new Matrix4().makeScale(0, 0, 0);

// Deterministic 0..1 noise from two integers (props look the same on every entry)
const hash = (a, b) => {
  let h = Math.imul(a + 1, 374761393) ^ Math.imul(b + 7, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

// Builds the 3D floor for one site from its snapshot layout. Detailed procedural
// models (warehouseModels.js: rack bays with pallet loads, dock houses with
// levelers, wall panels, vehicles, trucks, workers), one InstancedMesh per
// prototype, plus a few merged static meshes for the floor markings. ~30 draw
// calls. The studio lights, background and shadow map belong to the render
// pipeline; this scene only flags casters (every model) and receivers (floor
// plates only). Everything allocated here is released by dispose().
export function createWarehouseScene({ layout, nodes = [] }) {
  const group = new Group();
  const racks = layout?.racks || [];
  const docks = layout?.docks || [];
  // Instance id of the SKU mesh == index into skuRacks (the picking proxy
  // below keeps that mapping)
  const skuRacks = racks.filter((r) => r.kind === "sku");
  const fillerRacks = racks.filter((r) => r.kind !== "sku");

  const mats = createStudioMaterials();
  const textures = createTextureSet();

  // ---- extents -----------------------------------------------------------
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const grow = (x, z, hx, hz) => {
    minX = Math.min(minX, x - hx);
    maxX = Math.max(maxX, x + hx);
    minZ = Math.min(minZ, z - hz);
    maxZ = Math.max(maxZ, z + hz);
  };
  for (const r of racks) grow(r.x, r.z, RACK.x / 2, RACK.z / 2);
  // Rack-only z extent (the pedestrian lanes run just outside the racks)
  const rackMinZ = Number.isFinite(minZ) ? minZ : -4;
  const rackMaxZ = Number.isFinite(maxZ) ? maxZ : 4;
  for (const d of docks) grow(d.x, d.z, DOCK.x / 2, DOCK.z / 2);
  if (!Number.isFinite(minX)) {
    minX = -10;
    maxX = 10;
    minZ = -6;
    maxZ = 6;
  }
  const floorMinX = minX - MARGIN_X;
  const floorMaxX = maxX + MARGIN_X;
  const floorMinZ = minZ - MARGIN_Z;
  const floorMaxZ = maxZ + MARGIN_Z;
  const floorW = floorMaxX - floorMinX;
  const floorD = floorMaxZ - floorMinZ;
  const cx = (floorMinX + floorMaxX) / 2;
  const cz = (floorMinZ + floorMaxZ) / 2;

  // Compose a placement matrix: position, yaw, uniform or per-axis scale
  const put = (mesh, i, x, y, z, yaw = 0, sx = 1, sy = 1, sz = 1) => {
    qy.setFromAxisAngle(UP, yaw);
    mesh.setMatrixAt(i, m4.compose(v3.set(x, y, z), qy, ONE.set(sx, sy, sz)));
    ONE.set(1, 1, 1);
  };
  const place = (mesh, i, sx, sy, sz, px, py, pz) => {
    m4.makeScale(sx, sy, sz).setPosition(px, py, pz);
    mesh.setMatrixAt(i, m4);
  };

  const disposables = [];
  const track = (...items) => {
    disposables.push(...items);
    return items[0];
  };

  // ---- floor + grid ------------------------------------------------------
  const floorGeo = track(new PlaneGeometry(floorW, floorD));
  floorGeo.rotateX(-Math.PI / 2);
  // Matte concrete: one tile of the texture covers 6 m
  const concrete = textures.concrete();
  concrete.repeat.set(floorW / 6, floorD / 6);
  const floorMat = mats.concrete({ color: STUDIO.floor, map: concrete });
  const floor = new Mesh(floorGeo, floorMat);
  floor.position.set(cx, 0, cz);
  floor.receiveShadow = true;
  group.add(floor);

  // 2 m grid squares; GridHelper is square, so scale it to the floor
  const gridSize = 2;
  // One colour for centre and grid lines (the defaults are near-black)
  const grid = new GridHelper(
    Math.max(floorW, floorD),
    Math.round(Math.max(floorW, floorD) / gridSize),
    STUDIO.steel,
    STUDIO.steel,
  );
  grid.scale.set(
    floorW / Math.max(floorW, floorD),
    1,
    floorD / Math.max(floorW, floorD),
  );
  grid.position.set(cx, 0.01, cz);
  grid.material.transparent = true;
  grid.material.opacity = 0.22;
  track(grid.geometry, grid.material);
  group.add(grid);

  // ---- floor markings (merged static meshes, all flat on the floor) -----------
  // Aisle lanes: between two neighbouring rack columns
  const columns = [
    ...new Set(racks.map((r) => Math.round(r.x * 10) / 10)),
  ].sort((a, b) => a - b);
  const laneXs = [];
  for (let i = 0; i < columns.length - 1; i++) {
    laneXs.push((columns[i] + columns[i + 1]) / 2);
  }
  const aisleZ0 = minZ + 0.4;
  const aisleZ1 = maxZ;
  const aisleLen = Math.max(1, aisleZ1 - aisleZ0);
  const aisleZc = (aisleZ0 + aisleZ1) / 2;

  // Polygon offset keeps the decals out of z-fighting with the floor and grid
  const flat = {
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  };

  // (1) Dashed yellow centre lines (alpha-tested lane texture, one period = 1.6 m)
  const placeGeo = (g, x, y, z, yaw = 0) => {
    g.applyMatrix4(
      m4.compose(
        v3.set(x, y, z),
        qy.setFromAxisAngle(UP, yaw),
        ONE.set(1, 1, 1),
      ),
    );
    return g;
  };
  let laneMesh = null;
  if (laneXs.length) {
    const geos = laneXs.map((x) =>
      placeGeo(laneStrip(0.56, aisleLen), x, 0, aisleZc),
    );
    const merged = track(mergeGeometries(geos.map((g) => g.toNonIndexed())));
    for (const g of geos) g.dispose();
    laneMesh = new Mesh(
      merged,
      mats.concrete({
        map: textures.lane(),
        alphaTest: 0.5,
        roughness: 0.7,
        ...flat,
      }),
    );
    laneMesh.position.y = 0.024;
    laneMesh.receiveShadow = true;
    laneMesh.userData.noAO = true;
    group.add(laneMesh);
  }

  // (2) Painted lines in vertex colours: aisle edge lines, pedestrian lanes
  // (green with white edges) and a stop line in front of every dock
  const quad = new PlaneGeometry(1, 1);
  quad.rotateX(-Math.PI / 2);
  track(quad);
  const paintParts = [];
  const strip = (color, x, z, w, d) =>
    paintParts.push({
      geometry: quad,
      color,
      matrix: new Matrix4().makeScale(w, 1, d).setPosition(x, 0, z),
    });
  const LINE = 0xe9ecef;
  for (const x of laneXs) {
    for (const s of [-1, 1])
      strip(LINE, x + s * 2.15, aisleZc, 0.1, aisleLen + 1);
  }
  const pedX0 = floorMinX + 2;
  const pedX1 = floorMaxX - 2;
  for (const z of [rackMinZ - 1.8, rackMaxZ + 1.8]) {
    strip(0x3f8a45, (pedX0 + pedX1) / 2, z, pedX1 - pedX0, 0.9);
    for (const s of [-1, 1])
      strip(LINE, (pedX0 + pedX1) / 2, z + s * 0.5, pedX1 - pedX0, 0.07);
  }
  const outOf = (d) => Math.sign(d.z - cz) || 1;
  for (const d of docks) {
    strip(LINE, d.x, d.z - outOf(d) * (DOCK.z / 2 + 2.6), 3.8, 0.1);
  }
  let paintMesh = null;
  if (paintParts.length) {
    paintMesh = new Mesh(
      track(mergeColoured(paintParts)),
      mats.concrete({ vertexColors: true, roughness: 0.75, ...flat }),
    );
    paintMesh.position.y = 0.022;
    paintMesh.receiveShadow = true;
    paintMesh.userData.noAO = true;
    group.add(paintMesh);
  }

  // (3) Hazard stripes (protoKit's hazard texture): a U-shaped zone on the floor
  // in front of every dock and the dock leveler plate itself, all in ONE mesh
  const hazardGeos = [];
  for (const d of docks) {
    const out = outOf(d);
    const yaw = out > 0 ? 0 : Math.PI;
    const zIn = d.z - out * (DOCK.z / 2); // dock face on the floor side
    const put2 = (g, x, z) =>
      hazardGeos.push(placeGeo(g.toNonIndexed(), x, 0, z));
    put2(hazardPlane(3.7, 0.32), d.x, zIn - out * 0.5);
    for (const s of [-1, 1])
      put2(hazardPlane(0.32, 1.9), d.x + s * 1.69, zIn - out * 1.45);
    // Leveler: a striped plate on the sill, sticking out past the dock face
    const lev = hazardBox(2.3, 0.08, 0.95);
    lev.translate(0, DOCK.sill - 0.035, 0.925);
    hazardGeos.push(placeGeo(lev, d.x, 0, d.z, yaw));
  }
  let hazardMesh = null;
  if (hazardGeos.length) {
    const merged = track(mergeGeometries(hazardGeos));
    for (const g of hazardGeos) g.dispose();
    hazardMesh = new Mesh(
      merged,
      mats.concrete({ map: textures.hazard(), roughness: 0.6, ...flat }),
    );
    hazardMesh.position.y = 0.026;
    // Flat plates: no shadow casting (a coplanar caster would self-shadow)
    hazardMesh.castShadow = false;
    hazardMesh.receiveShadow = true;
    hazardMesh.userData.noAO = true;
    group.add(hazardMesh);
  }

  // (4) Subtle floor wear: soft dark tracks along the aisles, scuffs in front of
  // the docks and a few random patches (one instanced mesh of soft quads)
  const wearList = [];
  for (const x of laneXs) {
    for (const s of [-1, 1])
      wearList.push([x + s * 0.9, aisleZc, 0.8, aisleLen + 3]);
  }
  for (const d of docks) wearList.push([d.x, d.z - outOf(d) * 2.4, 4.2, 3.2]);
  for (let i = 0; i < 16; i++) {
    wearList.push([
      floorMinX + 3 + hash(i, 1) * (floorW - 6),
      floorMinZ + 3 + hash(i, 2) * (floorD - 6),
      2 + hash(i, 3) * 3,
      1.5 + hash(i, 4) * 3,
    ]);
  }
  const wear = createFootprintDecals({
    texture: textures.soft("square"),
    capacity: wearList.length,
    opacity: 0.045,
    y: 0.012,
    order: 0,
  });
  wearList.forEach(([x, z, w, d], i) => wear.write(i, x, z, w, d, 0));
  wear.commit(wearList.length);
  wear.mesh.visible = true;
  group.add(wear.mesh);

  // ---- walls (instanced panels + posts) -----------------------------------------
  // The four sides are cut open where a dock sits close to them, so trucks do
  // not slide through a wall
  const wallPanelsAt = [];
  const wallPostsAt = [];
  const postSeen = new Set();
  const addPost = (x, z) => {
    const key = `${x.toFixed(2)}|${z.toFixed(2)}`;
    if (postSeen.has(key)) return;
    postSeen.add(key);
    wallPostsAt.push([x, z]);
  };
  const GAP = 2.2; // half-width of the opening for a truck
  const side = (from, to, fixed, alongX) => {
    const len = to - from;
    const n = Math.max(1, Math.round(len / WALL.len));
    const pitch = len / n;
    const gaps = docks
      .filter((d) => alongX && Math.abs(d.z - fixed) < 6)
      .map((d) => d.x);
    for (let i = 0; i < n; i++) {
      const c = from + (i + 0.5) * pitch;
      if (gaps.some((g) => Math.abs(c - g) < GAP + pitch / 2 - 0.05)) continue;
      wallPanelsAt.push(
        alongX
          ? [c, fixed, 0, pitch / WALL.len]
          : [fixed, c, Math.PI / 2, pitch / WALL.len],
      );
    }
    for (let i = 0; i <= n; i++) {
      const c = from + i * pitch;
      if (gaps.some((g) => Math.abs(c - g) < GAP - 0.05)) continue;
      if (alongX) addPost(c, fixed);
      else addPost(fixed, c);
    }
  };
  side(floorMinX, floorMaxX, floorMinZ, true);
  side(floorMinX, floorMaxX, floorMaxZ, true);
  side(floorMinZ, floorMaxZ, floorMinX, false);
  side(floorMinZ, floorMaxZ, floorMaxX, false);

  // ---- instanced prototypes ---------------------------------------------------------
  // Painted / metal parts share one vertex-coloured material, soft parts (walls,
  // pallets, cartons) a matte one, lamps are unlit (bloom picks up gain > 1)
  const body = mats.paint({
    vertexColors: true,
    roughness: 0.5,
    metalness: 0.2,
  });
  const matte = mats.plastic({ vertexColors: true, roughness: 0.85 });
  const lampMat = mats.unlit({ color: 0xffffff });
  const haloMat = mats.unlit({ color: 0xffffff });

  const inboundDocks = docks.filter((d) => d.kind === "inbound");
  const outboundDocks = docks.filter((d) => d.kind !== "inbound");
  const nSku = skuRacks.length;
  const nFill = fillerRacks.length;
  const defs = [
    {
      key: "wallPanel",
      geometry: buildWallPanel(),
      material: matte,
      count: wallPanelsAt.length,
    },
    {
      key: "wallPost",
      geometry: buildWallPost(),
      material: body,
      count: wallPostsAt.length,
    },
    // Dock houses: the body carries the kind colour (blue inbound, steel outbound)
    {
      key: "dockIn",
      geometry: buildDock(STUDIO.blue),
      material: body,
      count: inboundDocks.length,
    },
    {
      key: "dockOut",
      geometry: buildDock(STUDIO.steel),
      material: body,
      count: outboundDocks.length,
    },
    { key: "bay", geometry: buildBay(false), material: body, count: nSku },
    {
      key: "bayFiller",
      geometry: buildBay(true),
      material: body,
      count: nFill,
    },
    // Pallet loads: three slices of stock (full / half / nearly empty) + muted
    // loads for the filler racks
    {
      key: "loadFull",
      geometry: buildLoad({ layers: 2, seed: 11 }),
      material: matte,
      count: nSku * SLOTS.length,
    },
    {
      key: "loadHalf",
      geometry: buildLoad({ layers: 1, seed: 23 }),
      material: matte,
      count: nSku,
    },
    {
      key: "loadFew",
      geometry: buildLoad({ layers: 1, onlyBack: true, seed: 37 }),
      material: matte,
      count: nSku,
    },
    {
      key: "loadFiller",
      geometry: buildLoad({
        layers: 2,
        carton: 0xa8a39b,
        wood: 0x8d8a84,
        seed: 51,
      }),
      material: matte,
      count: nFill * SLOTS.length,
    },
    // Status lamps on the bay tags (two per SKU bay, one at each end)
    {
      key: "tag",
      geometry: new BoxGeometry(0.26, 0.18, 0.03),
      material: lampMat,
      count: nSku * 2,
      castShadow: false,
    },
    // Hover / flash outline of a bay
    {
      key: "halo",
      geometry: buildHalo(BAY.x + 0.16, BAY.y + 0.08, BAY.z + 0.16, 0.06),
      material: haloMat,
      count: nSku,
      castShadow: false,
    },
  ].filter((d) => d.count > 0);
  const proto = buildPrototypes(defs);
  const P = proto.meshes;
  for (const mesh of proto.list) group.add(mesh);
  // Instanced meshes start with all slots hidden
  for (const mesh of proto.list) {
    for (let i = 0; i < mesh.instanceMatrix.count; i++)
      mesh.setMatrixAt(i, ZERO);
  }
  if (P.tag) P.tag.userData.noAO = true;
  if (P.halo) {
    P.halo.userData.noAO = true;
    P.halo.visible = false;
    for (let i = 0; i < nSku; i++) P.halo.setColorAt(i, HOVER);
  }

  // Walls
  wallPanelsAt.forEach(([x, z, yaw, k], i) =>
    put(P.wallPanel, i, x, 0, z, yaw, k, 1, 1),
  );
  wallPostsAt.forEach(([x, z], i) => put(P.wallPost, i, x, 0, z));
  // Docks: the model faces +Z (toward the truck); docks on the -Z side turn by PI
  let nIn = 0;
  let nOut = 0;
  for (const d of docks) {
    const yaw = outOf(d) > 0 ? 0 : Math.PI;
    if (d.kind === "inbound") put(P.dockIn, nIn++, d.x, 0, d.z, yaw);
    else put(P.dockOut, nOut++, d.x, 0, d.z, yaw);
  }
  // Racks
  skuRacks.forEach((r, i) => put(P.bay, i, r.x, r.level * LEVEL_PITCH, r.z));
  fillerRacks.forEach((r, i) =>
    put(P.bayFiller, i, r.x, r.level * LEVEL_PITCH, r.z),
  );
  // Static filler loads: a deterministic ~75% of the pallet slots hold a pallet
  if (P.loadFiller) {
    let n = 0;
    fillerRacks.forEach((r, i) => {
      SLOTS.forEach(([sz, top], s) => {
        if (hash(i, s + 90) < 0.25) return;
        put(
          P.loadFiller,
          n++,
          r.x,
          r.level * LEVEL_PITCH + top,
          r.z + sz,
          (hash(i, s) - 0.5) * 0.08,
        );
      });
    });
    P.loadFiller.count = n;
  }

  // Picking proxy: a box per bay (the same box the old unit-box rack was),
  // never drawn. The detailed bay is open shelving with gaps, so rays are cast
  // against these boxes: instance ids stay the index into skuRacks and a filler
  // in front of a SKU rack still blocks it.
  const proxyGeo = track(new BoxGeometry(1, 1, 1));
  const proxyMat = track(new MeshBasicMaterial());
  const buildProxy = (list) => {
    if (!list.length) return null;
    const mesh = new InstancedMesh(proxyGeo, proxyMat, list.length);
    list.forEach((r, i) =>
      place(
        mesh,
        i,
        RACK.x,
        RACK.y,
        RACK.z,
        r.x,
        r.level * LEVEL_PITCH + RACK_BASE,
        r.z,
      ),
    );
    mesh.visible = false; // raycasting ignores visibility, rendering does not
    mesh.frustumCulled = false;
    group.add(mesh);
    return mesh;
  };
  const skuProxy = buildProxy(skuRacks);
  const fillerProxy = buildProxy(fillerRacks);

  // ---- node focus (hierarchy `local` rects, metres, same frame as racks) ----
  const rects = new Map(
    nodes.filter((n) => n.local).map((n) => [n.id, n.local]),
  );
  const outlineGeo = track(new BoxGeometry(1, 1, 1));
  const outlineMat = track(
    new MeshBasicMaterial({ transparent: true, depthWrite: false }),
  );
  const outline = new InstancedMesh(outlineGeo, outlineMat, 4);
  outline.userData.noAO = true;
  const fillGeo = track(new PlaneGeometry(1, 1));
  fillGeo.rotateX(-Math.PI / 2);
  const fillMat = track(
    new MeshBasicMaterial({ transparent: true, depthWrite: false }),
  );
  const fill = new Mesh(fillGeo, fillMat);
  fill.userData.noAO = true;
  fill.position.y = OUTLINE_Y - 0.01;
  outline.visible = false;
  fill.visible = false;
  outline.frustumCulled = false;
  group.add(outline, fill);
  let outlineOn = false;

  // Frame the rect with 4 thin boxes (WebGL lines are always 1 px wide)
  function placeOutline(r) {
    const w = r.w + OUTLINE_PAD * 2;
    const d = r.d + OUTLINE_PAD * 2;
    const t = OUTLINE_W;
    const h = 0.04;
    place(outline, 0, w, h, t, r.x, OUTLINE_Y, r.z - d / 2);
    place(outline, 1, w, h, t, r.x, OUTLINE_Y, r.z + d / 2);
    place(outline, 2, t, h, d, r.x - w / 2, OUTLINE_Y, r.z);
    place(outline, 3, t, h, d, r.x + w / 2, OUTLINE_Y, r.z);
    outline.instanceMatrix.needsUpdate = true;
    fill.scale.set(w, 1, d);
    fill.position.x = r.x;
    fill.position.z = r.z;
  }

  // ---- stock: loads, tag lamps, hover and flash ------------------------------------
  let hoverIndex = -1;
  // Live status per rack. Kept here (not read from the rack objects) so the
  // scene does not depend on who else mutates those objects.
  const status = skuRacks.map((r) => r.status);
  const rackIndex = new Map(skuRacks.map((r, i) => [r.id, i]));
  // rack index -> flash start (performance.now())
  const flashes = new Map();
  const haloActive = new Set();
  const tint = new Color();

  const statusColor = (s) =>
    s === "critical" ? RACK_RED : s === "low" ? RACK_AMBER : RACK_OK;

  // Which pallet slots (0..3) of a bay hold what, by status. The slots fill from
  // the bottom level up, so a falling stock empties the top shelf first.
  //   ok: four full pallets; low: two full + one half; critical: one nearly empty
  const SLOT_PLAN = {
    ok: ["loadFull", "loadFull", "loadFull", "loadFull"],
    low: ["loadFull", "loadFull", "loadHalf", null],
    critical: ["loadFew", null, null, null],
  };
  function rebuildLoads() {
    const used = { loadFull: 0, loadHalf: 0, loadFew: 0 };
    skuRacks.forEach((r, i) => {
      const plan = SLOT_PLAN[status[i]] || SLOT_PLAN.ok;
      SLOTS.forEach(([sz, top], s) => {
        const key = plan[s];
        if (!key) return;
        // A touch of yaw / offset so pallets do not look cloned
        put(
          P[key],
          used[key]++,
          r.x + (hash(i, s + 3) - 0.5) * 0.04,
          r.level * LEVEL_PITCH + top,
          r.z + sz,
          (hash(i, s) - 0.5) * 0.07,
        );
      });
    });
    for (const key of Object.keys(used)) {
      if (!P[key]) continue;
      P[key].count = used[key];
      P[key].instanceMatrix.needsUpdate = true;
    }
  }

  function writeTag(i, boost = 0) {
    if (!P.tag) return;
    const gain = TAG_GAIN[status[i]] ?? 1;
    tint.copy(statusColor(status[i])).multiplyScalar(gain + boost * 6);
    P.tag.setColorAt(i * 2, tint);
    P.tag.setColorAt(i * 2 + 1, tint);
  }
  function placeTags() {
    if (!P.tag) return;
    skuRacks.forEach((r, i) => {
      const y = r.level * LEVEL_PITCH + 1.4;
      // The plate on each end frame sits at z = +/-1.19; the lamp is just proud of it
      put(P.tag, i * 2, r.x, y, r.z - 1.22);
      put(P.tag, i * 2 + 1, r.x, y, r.z + 1.22);
      writeTag(i);
    });
    P.tag.instanceMatrix.needsUpdate = true;
    P.tag.instanceColor.needsUpdate = true;
  }

  // Highlight = an outline frame around the bay (hover: blue; flash: status
  // colour, growing a little and fading out by shrinking back), not a tint
  function writeHalo(i, now) {
    if (!P.halo) return;
    const r = skuRacks[i];
    const f = flashes.get(i);
    const k = f !== undefined ? Math.max(0, 1 - (now - f) / FLASH_MS) : 0;
    if (i === hoverIndex || k > 0) {
      const hovered = i === hoverIndex;
      P.halo.setColorAt(i, hovered ? HOVER : statusColor(status[i]));
      const s = hovered ? 1 : 1 + 0.08 * k;
      put(P.halo, i, r.x, r.level * LEVEL_PITCH - 0.04, r.z, 0, s, 1, s);
      haloActive.add(i);
    } else {
      P.halo.setMatrixAt(i, ZERO);
      haloActive.delete(i);
    }
    P.halo.instanceMatrix.needsUpdate = true;
    P.halo.instanceColor.needsUpdate = true;
    P.halo.visible = haloActive.size > 0;
  }

  // Colours are studio constants (theme independent), painted once; the
  // function stays because the engine calls it on a theme change
  let applyTheme = function () {
    outlineMat.color.set(STUDIO.blue);
    fillMat.color.set(STUDIO.blue);
  };

  rebuildLoads();
  placeTags();

  // ---- live vehicles + trucks + dock workers -----------------------------------------
  const live = createLiveActors({ docks, centreZ: cz, materials: mats });
  for (const mesh of live.meshes) group.add(mesh);

  // ---- fake ambient occlusion + blob shadows (Medium / Low) --------------------------
  // GTAO only runs on High; below that a soft dark decal under every floor-level
  // rack grounds the racks. On Low (no shadow map) a blob follows each actor.
  const groundRacks = [];
  const seenXZ = new Set();
  for (const r of racks) {
    const k = `${r.x}|${r.z}`;
    if (r.level === 0 && !seenXZ.has(k)) {
      seenXZ.add(k);
      groundRacks.push(r);
    }
  }
  const aoDecals = createFootprintDecals({
    texture: textures.soft("square"),
    capacity: groundRacks.length,
    opacity: 0.5,
    y: 0.015,
  });
  groundRacks.forEach((r, i) =>
    aoDecals.write(i, r.x, r.z, RACK_DECAL.x, RACK_DECAL.z),
  );
  aoDecals.commit(groundRacks.length);
  const blobs = createFootprintDecals({
    texture: textures.soft("disc"),
    capacity: 64,
    opacity: 0.45,
    y: 0.02,
    order: 2,
  });
  group.add(aoDecals.mesh, blobs.mesh);
  let lastBlob = 0;
  function updateBlobs(now) {
    if (!blobs.mesh.visible || now - lastBlob < 1000 / BLOB_HZ) return;
    lastBlob = now;
    let n = 0;
    live.footprints((x, z, w, d, h) => {
      if (n < blobs.capacity) blobs.write(n++, x, z, w, d, h);
    });
    blobs.commit(n);
  }

  const baseApplyTheme = applyTheme;
  applyTheme = () => {
    baseApplyTheme();
    live.applyTheme();
  };
  applyTheme();

  // The studio light needs the site box to fit its one shadow map
  const bounds = {
    minX: floorMinX,
    maxX: floorMaxX,
    minZ: floorMinZ,
    maxZ: floorMaxZ,
    maxY: 5,
  };

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const find = (idOrSku) =>
    skuRacks.find((r) => r.id === idOrSku || r.sku === idOrSku) || null;

  return {
    group,
    bounds,
    skuRacks,
    applyTheme: () => applyTheme(),
    // Called by the render pipeline: 'high' (GTAO + shadow map), 'medium'
    // (shadow map + AO decals), 'low' (AO decals + blob shadows), null on exit
    setQualityTier(tier) {
      aoDecals.mesh.visible = tier === "medium" || tier === "low";
      blobs.mesh.visible = tier === "low";
      lastBlob = 0;
      live.setDetail(tier === "low");
    },
    find,
    // Nearest hit among all racks (their proxy boxes); a filler in front of a
    // SKU rack blocks it. instanceId == index into skuRacks.
    pick(raycaster) {
      const targets = [skuProxy, fillerProxy].filter(Boolean);
      if (!targets.length) return null;
      const hit = raycaster.intersectObjects(targets, false)[0];
      if (!hit || hit.object !== skuProxy) return null;
      return skuRacks[hit.instanceId] || null;
    },
    // Outline one rack (hover / keyboard focus); pass null to clear
    hoverRack(rack) {
      if (!P.halo) return;
      const next = rack ? skuRacks.indexOf(rack) : -1;
      if (next === hoverIndex) return;
      const prev = hoverIndex;
      hoverIndex = next;
      const now = performance.now();
      if (prev >= 0) writeHalo(prev, now);
      if (next >= 0) writeHalo(next, now);
    },
    // Camera framing for a hierarchy node: centre on the floor and the larger
    // side of its rectangle; null when the node has no rectangle here
    getFocus(nodeId) {
      const r = rects.get(nodeId);
      return r
        ? { center: { x: r.x, z: r.z }, size: Math.max(r.w, r.d) }
        : null;
    },
    // Outline a hierarchy node on the floor (null clears it)
    highlight(nodeId) {
      const r = nodeId ? rects.get(nodeId) : null;
      outlineOn = !!r;
      outline.visible = outlineOn;
      fill.visible = outlineOn;
      if (r) {
        placeOutline(r);
        this.update(performance.now()); // set the opacity right away
      }
    },
    // World-space centre of a rack (for tooltip anchoring)
    rackPosition(rack, target) {
      return target.set(rack.x, rack.level * LEVEL_PITCH + RACK_BASE, rack.z);
    },
    // Live rack changes: list of [rackId, qty, status]. Re-stocks the pallets
    // and the tag lamp of the racks that changed and starts a brief flash.
    applyRacks(list, now = performance.now(), flash = true) {
      if (!skuRacks.length || !list?.length) return;
      for (const [id, , st] of list) {
        const i = rackIndex.get(id);
        if (i === undefined) continue; // filler rack or another site
        status[i] = st;
        if (flash) flashes.set(i, now);
        writeTag(i, flash ? 1 : 0);
        writeHalo(i, now);
      }
      rebuildLoads();
      if (P.tag) P.tag.instanceColor.needsUpdate = true;
    },
    // Live state for this site: v = vehicles, k = trucks, r = changed racks
    applyState(siteState, now = performance.now()) {
      if (!siteState) return;
      if (siteState.v) live.setVehicles(siteState.v, now);
      if (siteState.k) live.setTrucks(siteState.k, now);
      if (siteState.r) this.applyRacks(siteState.r, now);
    },
    // Per render frame: interpolation, truck slides, flash fade-out
    update(now = performance.now()) {
      live.update(now);
      updateBlobs(now);
      if (outlineOn) {
        // Reduced motion: constant opacity instead of a pulse
        const k = reduced
          ? 0.75
          : 0.6 + 0.4 * Math.sin((now / OUTLINE_PULSE_MS) * Math.PI * 2);
        outlineMat.opacity = k;
        fillMat.opacity = 0.1 + 0.1 * k;
      }
      if (flashes.size) {
        for (const [i, start] of flashes) {
          const k = Math.max(0, 1 - (now - start) / FLASH_MS);
          if (k === 0) flashes.delete(i);
          writeTag(i, k); // the final write (k = 0) restores the base lamp
          writeHalo(i, now);
        }
        if (P.tag) P.tag.instanceColor.needsUpdate = true;
      }
    },
    debugVehicles: () => live.debugVehicles(),
    debugTrucks: (now = performance.now()) => live.debugTrucks(now),
    stats() {
      const byStatus = { ok: 0, low: 0, critical: 0 };
      // Live status (the rack objects keep the snapshot value)
      for (const st of status) byStatus[st] = (byStatus[st] || 0) + 1;
      // Scene meshes that issue a draw right now (outline + fill only while a
      // node is focused, the halo only while a rack is hovered / flashing)
      let drawCalls = 0;
      group.traverse((o) => {
        if (o.isMesh && o.visible && (!o.isInstancedMesh || o.count > 0)) {
          drawCalls++;
        }
      });
      return {
        skuRacks: skuRacks.length,
        fillerRacks: fillerRacks.length,
        byStatus,
        drawCalls,
        live: live.stats(),
        liveMeshes: live.meshes.length,
        // Pallet slices on the bays right now (for the stock-level check)
        loads: {
          full: P.loadFull?.count ?? 0,
          half: P.loadHalf?.count ?? 0,
          few: P.loadFew?.count ?? 0,
        },
        // Live status per SKU rack
        statuses: skuRacks.map((r, i) => [r.id, status[i]]),
      };
    },
    // Frees geometry, materials and the per-instance matrix/colour buffers
    dispose() {
      outline.dispose();
      skuProxy?.dispose();
      fillerProxy?.dispose();
      proto.dispose();
      live.dispose();
      wear.dispose();
      aoDecals.dispose();
      blobs.dispose();
      mats.dispose();
      textures.dispose();
      for (const d of disposables) d.dispose();
      group.removeFromParent();
      group.clear();
    },
  };
}
