import {
  AmbientLight,
  BoxGeometry,
  Color,
  DirectionalLight,
  GridHelper,
  Group,
  HemisphereLight,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
} from "three";
import { createLiveActors } from "./liveActors.js";

// Rack run: 1.1 m deep (x), 1.6 m tall, 2.4 m long (z). The bay pitch is
// 2.8 m along z, so a column of racks reads as one continuous aisle run.
const RACK = { x: 1.1, y: 1.6, z: 2.4 };
const LEVEL_PITCH = 1.8;
const RACK_BASE = 0.8;
const WALL_H = 1.2;
const WALL_T = 0.3;
const DOCK = { x: 3.2, y: 2.6, z: 1.6 };
const MARGIN_X = 4;
const MARGIN_Z = 3;
const FILLER_OPACITY = 0.55;
const HOVER_LIGHTEN = 0.4;
// A rack whose quantity/status just changed flashes toward white for this long
const FLASH_MS = 600;
const FLASH_STRENGTH = 0.85;

const WHITE = new Color(1, 1, 1);

// Focus outline: a thin frame on the floor plus a faint fill, pulsing
const OUTLINE_PAD = 0.3; // m around the node rectangle
const OUTLINE_W = 0.24; // frame thickness, m
const OUTLINE_Y = 0.05;
const OUTLINE_PULSE_MS = 900;

// Builds the 3D floor for one site from its snapshot layout. Primitives only:
// 8 draw calls (floor, grid, walls, docks, aisle markings, racks, fillers, and
// one instanced mesh for all live vehicles + trucks).
// Everything allocated here is released by dispose().
export function createWarehouseScene({ layout, bridge, nodes = [] }) {
  const group = new Group();
  const racks = layout?.racks || [];
  const docks = layout?.docks || [];
  // Instance id of the SKU mesh == index into skuRacks
  const skuRacks = racks.filter((r) => r.kind === "sku");
  const fillerRacks = racks.filter((r) => r.kind !== "sku");

  // Own lights, so nothing depends on (or leaks into) the globe's scene setup
  const ambient = new AmbientLight(0xffffff, 1.1);
  const sun = new DirectionalLight(0xffffff, 2.2);
  sun.position.set(18, 40, 14);
  const hemi = new HemisphereLight(0xffffff, 0x8899aa, 0.7);
  group.add(ambient, sun, hemi);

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

  const m4 = new Matrix4();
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
  const floorMat = track(new MeshBasicMaterial());
  const floor = new Mesh(floorGeo, floorMat);
  floor.position.set(cx, 0, cz);
  group.add(floor);

  // 2 m grid squares; GridHelper is square, so scale it to the floor
  const gridSize = 2;
  const grid = new GridHelper(
    Math.max(floorW, floorD),
    Math.round(Math.max(floorW, floorD) / gridSize),
  );
  grid.scale.set(
    floorW / Math.max(floorW, floorD),
    1,
    floorD / Math.max(floorW, floorD),
  );
  grid.position.set(cx, 0.01, cz);
  grid.material.transparent = true;
  grid.material.opacity = 0.35;
  track(grid.geometry, grid.material);
  group.add(grid);

  // ---- walls (one instanced mesh, 4 boxes) ---------------------------------
  const boxGeo = () => track(new BoxGeometry(1, 1, 1));
  const wallMat = track(new MeshStandardMaterial({ roughness: 0.9 }));
  const walls = new InstancedMesh(boxGeo(), wallMat, 4);
  place(walls, 0, floorW + WALL_T, WALL_H, WALL_T, cx, WALL_H / 2, floorMinZ);
  place(walls, 1, floorW + WALL_T, WALL_H, WALL_T, cx, WALL_H / 2, floorMaxZ);
  place(walls, 2, WALL_T, WALL_H, floorD, floorMinX, WALL_H / 2, cz);
  place(walls, 3, WALL_T, WALL_H, floorD, floorMaxX, WALL_H / 2, cz);
  walls.frustumCulled = false;
  group.add(walls);

  // ---- docks ---------------------------------------------------------------
  let dockMesh = null;
  const dockMat = track(new MeshStandardMaterial({ roughness: 0.7 }));
  if (docks.length) {
    dockMesh = new InstancedMesh(boxGeo(), dockMat, docks.length);
    docks.forEach((d, i) =>
      place(dockMesh, i, DOCK.x, DOCK.y, DOCK.z, d.x, DOCK.y / 2, d.z),
    );
    dockMesh.frustumCulled = false;
    group.add(dockMesh);
  }

  // ---- aisle markings: dashed lane centre lines between rack columns -------
  const columns = [
    ...new Set(racks.map((r) => Math.round(r.x * 10) / 10)),
  ].sort((a, b) => a - b);
  const dashes = [];
  const dashLen = 0.8;
  const dashPitch = 1.6;
  for (let i = 0; i < columns.length - 1; i++) {
    const laneX = (columns[i] + columns[i + 1]) / 2;
    for (let z = minZ + dashLen / 2; z <= maxZ; z += dashPitch) {
      dashes.push([laneX, z]);
    }
  }
  let markMesh = null;
  const markMat = track(new MeshBasicMaterial());
  if (dashes.length) {
    markMesh = new InstancedMesh(boxGeo(), markMat, dashes.length);
    dashes.forEach(([x, z], i) =>
      place(markMesh, i, 0.14, 0.02, dashLen, x, 0.02, z),
    );
    markMesh.frustumCulled = false;
    group.add(markMesh);
  }

  // ---- racks ---------------------------------------------------------------
  // SKU racks and filler racks are two instanced meshes because fillers use a
  // transparent material (per-instance alpha is not available in one mesh).
  const rackMat = track(new MeshStandardMaterial({ roughness: 0.6 }));
  const fillerMat = track(
    new MeshStandardMaterial({
      roughness: 0.8,
      transparent: true,
      opacity: FILLER_OPACITY,
    }),
  );
  const buildRackMesh = (list, material) => {
    if (!list.length) return null;
    const mesh = new InstancedMesh(boxGeo(), material, list.length);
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
    mesh.frustumCulled = false;
    group.add(mesh);
    return mesh;
  };
  const rackMesh = buildRackMesh(skuRacks, rackMat);
  const fillerMesh = buildRackMesh(fillerRacks, fillerMat);

  // ---- node focus (hierarchy `local` rects, metres, same frame as racks) ----
  const rects = new Map(
    nodes.filter((n) => n.local).map((n) => [n.id, n.local]),
  );
  const outlineGeo = track(new BoxGeometry(1, 1, 1));
  const outlineMat = track(
    new MeshBasicMaterial({ transparent: true, depthWrite: false }),
  );
  const outline = new InstancedMesh(outlineGeo, outlineMat, 4);
  const fillGeo = track(new PlaneGeometry(1, 1));
  fillGeo.rotateX(-Math.PI / 2);
  const fillMat = track(
    new MeshBasicMaterial({ transparent: true, depthWrite: false }),
  );
  const fill = new Mesh(fillGeo, fillMat);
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

  // ---- colours (re-run on theme change) ------------------------------------
  const base = skuRacks.map(() => new Color());
  const tmp = new Color();
  let hoverIndex = -1;
  // Live status per rack. Kept here (not read from the rack objects) so the
  // scene does not depend on who else mutates those objects.
  const status = skuRacks.map((r) => r.status);
  const rackIndex = new Map(skuRacks.map((r, i) => [r.id, i]));
  // rack index -> flash start (performance.now())
  const flashes = new Map();

  const statusColor = (status, c) =>
    status === "critical" ? c.danger : status === "low" ? c.warning : c.success;

  function writeRackColor(i) {
    tmp.copy(base[i]);
    if (i === hoverIndex) tmp.lerp(WHITE, HOVER_LIGHTEN);
    const f = flashes.get(i);
    if (f !== undefined) {
      // Linear fade-out of an "emissive" lift toward white
      const k = 1 - (performance.now() - f) / FLASH_MS;
      if (k > 0) tmp.lerp(WHITE, k * FLASH_STRENGTH);
    }
    rackMesh.setColorAt(i, tmp);
  }

  let applyTheme = function () {
    const c = bridge.colors;
    floorMat.color.copy(c.surface).lerp(c.bg, 0.4);
    grid.material.color.copy(c.border);
    outlineMat.color.copy(c.link);
    fillMat.color.copy(c.link);
    wallMat.color.copy(c.muted).lerp(c.surface, 0.45);
    markMat.color.copy(c.muted);
    // Inbound = link tint, outbound = muted tint; the shapes differ from racks
    // so the palette overlap in the Mission theme stays unambiguous.
    if (dockMesh) {
      docks.forEach((d, i) =>
        dockMesh.setColorAt(i, d.kind === "inbound" ? c.link : c.muted),
      );
      dockMesh.instanceColor.needsUpdate = true;
    }
    if (rackMesh) {
      skuRacks.forEach((r, i) => {
        base[i].copy(statusColor(status[i], c));
        writeRackColor(i);
      });
      rackMesh.instanceColor.needsUpdate = true;
    }
    if (fillerMesh) {
      // Dim: the muted colour pulled toward the background
      tmp.copy(c.muted).lerp(c.bg, 0.45);
      fillerRacks.forEach((r, i) => fillerMesh.setColorAt(i, tmp));
      fillerMesh.instanceColor.needsUpdate = true;
    }
  };
  // ---- live vehicles + trucks ----------------------------------------------
  const live = createLiveActors({ docks, centreZ: cz, bridge });
  group.add(live.mesh);

  const baseApplyTheme = applyTheme;
  applyTheme = () => {
    baseApplyTheme();
    live.applyTheme();
  };
  applyTheme();

  const meshes = [
    walls,
    dockMesh,
    markMesh,
    rackMesh,
    fillerMesh,
    live.mesh,
  ].filter(Boolean);

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const find = (idOrSku) =>
    skuRacks.find((r) => r.id === idOrSku || r.sku === idOrSku) || null;

  return {
    group,
    skuRacks,
    applyTheme: () => applyTheme(),
    find,
    // Nearest hit among all racks; a filler in front of a SKU rack blocks it.
    pick(raycaster) {
      const targets = [rackMesh, fillerMesh].filter(Boolean);
      if (!targets.length) return null;
      const hit = raycaster.intersectObjects(targets, false)[0];
      if (!hit || hit.object !== rackMesh) return null;
      return skuRacks[hit.instanceId] || null;
    },
    // Lighten one rack (hover / keyboard focus); pass null to clear
    hoverRack(rack) {
      if (!rackMesh) return;
      const next = rack ? skuRacks.indexOf(rack) : -1;
      if (next === hoverIndex) return;
      const prev = hoverIndex;
      hoverIndex = next;
      if (prev >= 0) writeRackColor(prev);
      if (next >= 0) writeRackColor(next);
      rackMesh.instanceColor.needsUpdate = true;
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
    // Live rack changes: list of [rackId, qty, status]. Recolours only the
    // racks that changed and starts a brief flash on each.
    applyRacks(list, now = performance.now(), flash = true) {
      if (!rackMesh || !list?.length) return;
      for (const [id, , st] of list) {
        const i = rackIndex.get(id);
        if (i === undefined) continue; // filler rack or another site
        status[i] = st;
        base[i].copy(statusColor(st, bridge.colors));
        if (flash) flashes.set(i, now);
        writeRackColor(i);
      }
      rackMesh.instanceColor.needsUpdate = true;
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
      if (outlineOn) {
        // Reduced motion: constant opacity instead of a pulse
        const k = reduced
          ? 0.75
          : 0.6 + 0.4 * Math.sin((now / OUTLINE_PULSE_MS) * Math.PI * 2);
        outlineMat.opacity = k;
        fillMat.opacity = 0.1 + 0.1 * k;
      }
      if (flashes.size && rackMesh) {
        for (const [i, start] of flashes) {
          if (now - start >= FLASH_MS) flashes.delete(i);
          writeRackColor(i); // the final write (flash gone) restores the base
        }
        rackMesh.instanceColor.needsUpdate = true;
      }
    },
    debugVehicles: () => live.debugVehicles(),
    debugTrucks: (now = performance.now()) => live.debugTrucks(now),
    stats() {
      // outline + fill are two more meshes, drawn only while a node is focused
      const byStatus = { ok: 0, low: 0, critical: 0 };
      for (const r of skuRacks)
        byStatus[r.status] = (byStatus[r.status] || 0) + 1;
      return {
        skuRacks: skuRacks.length,
        fillerRacks: fillerRacks.length,
        byStatus,
        drawCalls: 2 + meshes.length,
        live: live.stats(),
      };
    },
    // Frees geometry, materials and the per-instance matrix/colour buffers
    dispose() {
      outline.dispose();
      for (const m of meshes) m.dispose();
      live.dispose();
      for (const d of disposables) d.dispose();
      group.removeFromParent();
      group.clear();
    },
  };
}
