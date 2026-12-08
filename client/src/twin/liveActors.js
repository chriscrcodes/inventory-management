import {
  BoxGeometry,
  Color,
  DynamicDrawUsage,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from "three";

// Live vehicles and trucks for one warehouse floor.
//
// Everything is drawn from ONE InstancedMesh (unit box, per-instance scale and
// colour), so the whole live layer costs a single draw call. Each forklift uses
// 3 slots (body, mast, forks), each AGV 1 slot, each truck 2 slots (trailer,
// cab). Slots are fixed per entity; unused slots are scaled to zero.
//
// This module holds no Vue state: state frames arrive here directly.

const MAX_VEHICLES = 12;
const MAX_TRUCKS = 8;
const VEHICLE_SLOTS = 3;
const TRUCK_SLOTS = 2;
const CAPACITY = MAX_VEHICLES * VEHICLE_SLOTS + MAX_TRUCKS * TRUCK_SLOTS;
const TRUCK_BASE = MAX_VEHICLES * VEHICLE_SLOTS;

// Render this far behind real time so there are always two frames to blend
const RENDER_DELAY_MS = 250;
// Server frames are ~4/s; keep a few samples to bracket the render time
const MAX_SAMPLES = 5;
// A vehicle missing from the stream this long is considered gone
const VEHICLE_STALE_MS = 2500;
// Beyond this jump between two samples, snap instead of gliding
const SNAP_DISTANCE = 6;

// Server arriving/departing phases both last 4 s
const TRUCK_SLIDE_MS = 4000;
const TRUCK_SLIDE_DISTANCE = 24; // metres, starts outside the wall
const TRUCK_GAP = 0.9; // trailer rear to dock centre
const TRAILER = { w: 2.6, h: 2.9, l: 8 };
const CAB = { w: 2.4, h: 2.2, l: 2.3 };
const TRUCK_CLEARANCE = 0.45;

const DOCKED_PHASES = new Set(["docked", "loading", "unloading"]);

const m4 = new Matrix4();
const q = new Quaternion();
const pos = new Vector3();
const scl = new Vector3();
const UP = new Vector3(0, 1, 0);
const tint = new Color();

const smooth = (p) => p * p * (3 - 2 * p);
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export function createLiveActors({ docks, centreZ, bridge }) {
  const geo = new BoxGeometry(1, 1, 1);
  const mat = new MeshStandardMaterial({ roughness: 0.55 });
  const mesh = new InstancedMesh(geo, mat, CAPACITY);
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.frustumCulled = false;

  const dockById = new Map(docks.map((d) => [d.id, d]));

  // Slots start hidden: a fresh InstancedMesh would show identity boxes
  m4.makeScale(0, 0, 0);
  for (let i = 0; i < CAPACITY; i++) mesh.setMatrixAt(i, m4);
  for (let i = 0; i < CAPACITY; i++) mesh.setColorAt(i, tint.set(0x000000));

  const hide = (slot) => mesh.setMatrixAt(slot, m4.makeScale(0, 0, 0));
  let colorsDirty = true;

  // ---- vehicles ------------------------------------------------------------
  // id -> { id, agv, slot, samples:[{t,x,z,h}], lastSeen, pose:{x,z,h} }
  const vehicles = new Map();
  const vehicleSlots = new Array(MAX_VEHICLES).fill(null);

  const claimVehicleSlot = (id) => {
    const free = vehicleSlots.indexOf(null);
    if (free < 0) return -1; // more vehicles than slots: extras are not drawn
    vehicleSlots[free] = id;
    return free;
  };

  // list: [[id, x, z, heading], ...]  (frame) -- snapshot vehicles are
  // converted by the caller to the same tuple shape.
  function setVehicles(list, now) {
    for (const [id, x, z, h] of list) {
      let v = vehicles.get(id);
      if (!v) {
        const slot = claimVehicleSlot(id);
        if (slot < 0) continue;
        v = {
          id,
          agv: String(id).includes("agv"),
          slot,
          samples: [],
          lastSeen: now,
          pose: { x, z, h },
        };
        vehicles.set(id, v);
        colorsDirty = true;
      }
      v.lastSeen = now;
      v.samples.push({ t: now, x, z, h });
      if (v.samples.length > MAX_SAMPLES) v.samples.shift();
    }
  }

  function writeVehicle(v, now) {
    const s = v.samples;
    const rt = now - RENDER_DELAY_MS;
    let x;
    let z;
    let h;
    if (s.length === 1 || rt <= s[0].t) {
      // First frame or render time older than anything we have: hold earliest
      ({ x, z, h } = s[0]);
    } else if (rt >= s[s.length - 1].t) {
      ({ x, z, h } = s[s.length - 1]); // never extrapolate
    } else {
      let i = 0;
      while (i < s.length - 2 && s[i + 1].t <= rt) i++;
      const a = s[i];
      const b = s[i + 1];
      if (Math.hypot(b.x - a.x, b.z - a.z) > SNAP_DISTANCE) {
        ({ x, z, h } = rt - a.t < b.t - rt ? a : b);
      } else {
        const k = (rt - a.t) / Math.max(1, b.t - a.t);
        x = a.x + (b.x - a.x) * k;
        z = a.z + (b.z - a.z) * k;
        // Shortest-angle lerp so a +3.1 -> -3.1 turn does not spin the long way
        h = a.h + wrapAngle(b.h - a.h) * k;
      }
    }
    v.pose.x = x;
    v.pose.z = z;
    v.pose.h = h;

    const c = Math.cos(h);
    const sn = Math.sin(h);
    q.setFromAxisAngle(UP, h);
    const base = v.slot * VEHICLE_SLOTS;
    // part(): local (ox, oz) rotated by heading into world, then composed
    const part = (slot, ox, oy, oz, sx, sy, sz) => {
      pos.set(x + ox * c + oz * sn, oy, z - ox * sn + oz * c);
      scl.set(sx, sy, sz);
      mesh.setMatrixAt(slot, m4.compose(pos, q, scl));
    };
    if (v.agv) {
      // Low, flat transporter
      part(base, 0, 0.22, 0, 1.0, 0.34, 1.7);
      hide(base + 1);
      hide(base + 2);
    } else {
      // Forklift: body, mast at the front, two forks pointing forward
      part(base, 0, 0.6, -0.1, 1.15, 1.0, 1.7);
      part(base + 1, 0, 1.15, 0.95, 0.95, 2.1, 0.16);
      part(base + 2, 0, 0.1, 1.45, 0.9, 0.08, 1.0);
    }
  }

  // ---- trucks --------------------------------------------------------------
  // id -> { id, dockId, phase, since, kind, slot, absent }
  const trucks = new Map();
  const truckSlots = new Array(MAX_TRUCKS).fill(null);

  // list: [[truckId, dockId, phase], ...]; meta: optional {id: kind} from the
  // snapshot (frames only carry the dock, whose kind gives inbound/outbound)
  function setTrucks(list, now) {
    const seen = new Set();
    for (const [id, dockId, phase] of list) {
      seen.add(id);
      let tr = trucks.get(id);
      if (!tr) {
        const slot = truckSlots.indexOf(null);
        if (slot < 0) continue;
        truckSlots[slot] = id;
        tr = { id, dockId, phase: null, since: now, kind: "inbound", slot };
        trucks.set(id, tr);
        colorsDirty = true;
      }
      tr.absent = false;
      tr.dockId = dockId;
      // The slide timer starts when the phase is first seen on the client
      if (tr.phase !== phase) {
        tr.phase = phase;
        tr.since = now;
      }
      const kind = dockById.get(dockId)?.kind;
      if (kind && kind !== tr.kind) {
        tr.kind = kind;
        colorsDirty = true;
      }
    }
    for (const tr of trucks.values()) {
      if (seen.has(tr.id)) continue;
      // Gone from the server: finish the departure slide if it was leaving,
      // otherwise remove right away
      if (tr.phase === "departing") tr.absent = true;
      else removeTruck(tr);
    }
  }

  function removeTruck(tr) {
    trucks.delete(tr.id);
    truckSlots[tr.slot] = null;
    const base = TRUCK_BASE + tr.slot * TRUCK_SLOTS;
    hide(base);
    hide(base + 1);
  }

  function truckOffset(tr, now) {
    const p = Math.min(1, (now - tr.since) / TRUCK_SLIDE_MS);
    if (tr.phase === "arriving") return TRUCK_SLIDE_DISTANCE * (1 - smooth(p));
    if (tr.phase === "departing") return TRUCK_SLIDE_DISTANCE * smooth(p);
    return 0;
  }

  function writeTruck(tr, now) {
    const dock = dockById.get(tr.dockId);
    if (!dock) {
      removeTruck(tr);
      return;
    }
    if (tr.phase === "departing" && now - tr.since >= TRUCK_SLIDE_MS) {
      // Fully out of sight: drop it (the server also dropped it by now)
      if (tr.absent || now - tr.since > TRUCK_SLIDE_MS + 1500) {
        removeTruck(tr);
        return;
      }
    }
    // Trucks stand outside the building: away from the floor centre
    const out = Math.sign(dock.z - centreZ) || 1;
    const slide = truckOffset(tr, now);
    const rear = dock.z + out * (TRUCK_GAP + slide);
    q.identity();
    const base = TRUCK_BASE + tr.slot * TRUCK_SLOTS;
    pos.set(
      dock.x,
      TRUCK_CLEARANCE + TRAILER.h / 2,
      rear + out * (TRAILER.l / 2),
    );
    scl.set(TRAILER.w, TRAILER.h, TRAILER.l);
    mesh.setMatrixAt(base, m4.compose(pos, q, scl));
    pos.set(
      dock.x,
      TRUCK_CLEARANCE + CAB.h / 2,
      rear + out * (TRAILER.l + 0.12 + CAB.l / 2),
    );
    scl.set(CAB.w, CAB.h, CAB.l);
    mesh.setMatrixAt(base + 1, m4.compose(pos, q, scl));
  }

  // ---- colours -------------------------------------------------------------
  function paint() {
    const c = bridge.colors;
    for (const v of vehicles.values()) {
      const base = v.slot * VEHICLE_SLOTS;
      if (v.agv) {
        mesh.setColorAt(base, c.link);
      } else {
        mesh.setColorAt(base, c.warning);
        // Mast and forks: dark steel, pulled slightly toward the text colour
        tint.copy(c.text).lerp(c.muted, 0.4);
        mesh.setColorAt(base + 1, tint);
        mesh.setColorAt(base + 2, tint);
      }
    }
    for (const tr of trucks.values()) {
      const base = TRUCK_BASE + tr.slot * TRUCK_SLOTS;
      // Inbound trailers take the link tint, outbound the muted tint (same
      // mapping as the dock colours); cabs are the dark neutral
      mesh.setColorAt(base, tr.kind === "inbound" ? c.link : c.muted);
      tint.copy(c.text).lerp(c.bg, 0.25);
      mesh.setColorAt(base + 1, tint);
    }
    mesh.instanceColor.needsUpdate = true;
    colorsDirty = false;
  }

  function applyTheme() {
    colorsDirty = true; // repainted on the next update()
  }

  // Called every render frame by the scene
  function update(now) {
    for (const v of vehicles.values()) {
      if (now - v.lastSeen > VEHICLE_STALE_MS) {
        vehicles.delete(v.id);
        vehicleSlots[v.slot] = null;
        const base = v.slot * VEHICLE_SLOTS;
        hide(base);
        hide(base + 1);
        hide(base + 2);
        continue;
      }
      writeVehicle(v, now);
    }
    for (const tr of [...trucks.values()]) writeTruck(tr, now);
    if (colorsDirty) paint();
    mesh.instanceMatrix.needsUpdate = true;
  }

  return {
    mesh,
    setVehicles,
    setTrucks,
    update,
    applyTheme,
    // Rendered (interpolated) poses, for the DEV debug hook
    debugVehicles: () =>
      [...vehicles.values()].map((v) => ({
        id: v.id,
        x: +v.pose.x.toFixed(2),
        z: +v.pose.z.toFixed(2),
        heading: +v.pose.h.toFixed(3),
      })),
    debugTrucks(now) {
      return [...trucks.values()].map((tr) => {
        const dock = dockById.get(tr.dockId);
        const out = Math.sign((dock?.z ?? 0) - centreZ) || 1;
        return {
          id: tr.id,
          dock: tr.dockId,
          phase: tr.phase,
          x: dock?.x ?? 0,
          // Rear-of-trailer z including the slide, to observe arrival/departure
          z: +(
            (dock?.z ?? 0) +
            out * (TRUCK_GAP + truckOffset(tr, now))
          ).toFixed(2),
        };
      });
    },
    stats: () => ({
      vehicles: vehicles.size,
      trucks: trucks.size,
      docked: [...trucks.values()].filter((t) => DOCKED_PHASES.has(t.phase))
        .length,
    }),
    dispose() {
      mesh.dispose();
      geo.dispose();
      mat.dispose();
      vehicles.clear();
      trucks.clear();
    },
  };
}
