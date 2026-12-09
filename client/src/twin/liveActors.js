import { BoxGeometry, Color, Euler, Matrix4, Quaternion, Vector3 } from "three";
import { buildPrototypes } from "./protoKit.js";
import {
  AGV_LAMPS,
  FORKLIFT_LAMPS,
  TRUCK,
  TRUCK_LAMPS,
  buildAgv,
  buildForklift,
  buildTruck,
  buildTruckGlass,
} from "./warehouseModels.js";
import { MODE, buildWorkerGeometry, createWorkerRig } from "./workerModel.js";
import { STUDIO } from "./studioPalette.js";

// Live vehicles, trucks and dock workers for one warehouse floor.
//
// Detailed procedural models (see warehouseModels.js), one InstancedMesh per
// prototype: forklift, AGV, inbound trailer + cab, outbound trailer + cab,
// truck glass, worker, and ONE mesh of lamp boxes shared by all of them
// (headlights, tail lights, beacons, light strips; their colour is multiplied
// above 1.0 so only they bloom). Slots are fixed per entity (the same pool
// index in every mesh an entity uses); unused slots are scaled to zero and each
// mesh draws only up to its highest used slot.
//
// Tracks, interpolation and the heading convention are unchanged from the unit
// box version: a heading `h` rotates the model's local +Z toward +X.
//
// This module holds no Vue state: state frames arrive here directly.

const MAX_VEHICLES = 12;
const MAX_TRUCKS = 8;
const FORK_LAMPS = FORKLIFT_LAMPS.length;
const AGV_LAMP_N = AGV_LAMPS.length;
const TRUCK_LAMP_N = TRUCK_LAMPS.length;
const AGV_LAMP_BASE = MAX_VEHICLES * FORK_LAMPS;
const TRUCK_LAMP_BASE = AGV_LAMP_BASE + MAX_VEHICLES * AGV_LAMP_N;
const LAMP_CAPACITY = TRUCK_LAMP_BASE + MAX_TRUCKS * TRUCK_LAMP_N;

// Render this far behind real time so there are always two frames to blend
const RENDER_DELAY_MS = 250;
// Server frames are ~4/s; keep a few samples to bracket the render time
const MAX_SAMPLES = 5;
// A vehicle missing from the stream this long is considered gone
const VEHICLE_STALE_MS = 2500;
// Beyond this jump between two samples, snap instead of gliding
const SNAP_DISTANCE = 6;

// Server arriving/departing phases both last 4 s
// v6: 24 m in 8 s = 3 m/s on average (was 4 s, ~6 m/s). Keep in step with
// TRUCK_SLIDE_SECONDS in server/twin/simulator.py.
export const TRUCK_SLIDE_MS = 8000;
export const TRUCK_SLIDE_DISTANCE = 24; // metres, starts outside the wall
const TRUCK_GAP = 0.9; // trailer rear to dock centre
const TRAILER_L = TRUCK.trailerL;
const CAB_L = TRUCK.cabL;

const DOCKED_PHASES = new Set(["docked", "loading", "unloading"]);

const m4 = new Matrix4();
const q = new Quaternion();
const qs = new Quaternion();
const eul = new Euler();
const pos = new Vector3();
const lampPos = new Vector3();
const scl = new Vector3();
const ONE = new Vector3(1, 1, 1);
const UP = new Vector3(0, 1, 0);
const tint = new Color();

const smooth = (p) => p * p * (3 - 2 * p);
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const highest = (slots) => {
  for (let i = slots.length - 1; i >= 0; i--)
    if (slots[i] !== null) return i + 1;
  return 0;
};

export function createLiveActors({ docks, centreZ, materials }) {
  // Painted / metal models share one vertex-coloured material; people and
  // cartons-like soft parts use a matte one; windows are alpha glass; lamps
  // are unlit (all created by, and freed with, the scene's material set)
  const body = materials.paint({
    vertexColors: true,
    roughness: 0.5,
    metalness: 0.2,
  });
  // Dock workers: the articulated worker (see workerModel.js), hi-vis lime vest
  const workerRig = createWorkerRig(
    materials.plastic({ vertexColors: true, roughness: 0.85 }),
  );
  const WORKER_LOOK = { vest: 0xd7e83a, shirt: 0x4a6178, glove: 0x8a8f96 };
  const workerGeo = [
    buildWorkerGeometry(WORKER_LOOK, 1),
    buildWorkerGeometry(WORKER_LOOK, 0),
  ];
  const glass = materials.glass({ color: 0x9db4c8 });
  const lampMat = materials.unlit({ color: 0xffffff });

  const proto = buildPrototypes([
    {
      key: "forklift",
      geometry: buildForklift(),
      material: body,
      count: MAX_VEHICLES,
      dynamic: true,
    },
    {
      key: "agv",
      geometry: buildAgv(),
      material: body,
      count: MAX_VEHICLES,
      dynamic: true,
    },
    // Trailer colour by dock kind (as the docks): blue inbound, steel outbound
    {
      key: "truckIn",
      geometry: buildTruck(STUDIO.blue),
      material: body,
      count: MAX_TRUCKS,
      dynamic: true,
    },
    {
      key: "truckOut",
      geometry: buildTruck(STUDIO.steel),
      material: body,
      count: MAX_TRUCKS,
      dynamic: true,
    },
    {
      key: "truckGlass",
      geometry: buildTruckGlass(),
      material: glass,
      count: MAX_TRUCKS,
      castShadow: false,
      dynamic: true,
    },
    {
      key: "worker",
      geometry: workerGeo[0],
      material: workerRig.material,
      count: MAX_TRUCKS,
      dynamic: true,
    },
    {
      key: "lamps",
      geometry: new BoxGeometry(1, 1, 1),
      material: lampMat,
      count: LAMP_CAPACITY,
      castShadow: false,
      dynamic: true,
    },
  ]);
  const { forklift, agv, truckIn, truckOut, truckGlass, worker, lamps } =
    proto.meshes;
  const workerAnim = workerRig.attach(worker, MAX_TRUCKS, workerGeo);
  // Alpha glass and lamp boxes stay out of the ambient-occlusion gbuffer
  truckGlass.userData.noAO = true;
  truckGlass.renderOrder = 3;
  lamps.userData.noAO = true;
  // Lamps are always drawn in full: unused slots are scaled to zero
  lamps.count = LAMP_CAPACITY;

  const dockById = new Map(docks.map((d) => [d.id, d]));

  // Slots start hidden: a fresh InstancedMesh would show identity boxes
  const ZERO = new Matrix4().makeScale(0, 0, 0);
  const hide = (mesh, slot) => mesh.setMatrixAt(slot, ZERO);
  for (const mesh of proto.list) {
    for (let i = 0; i < mesh.instanceMatrix.count; i++) hide(mesh, i);
    mesh.count = mesh === lamps ? LAMP_CAPACITY : 0;
  }
  for (let i = 0; i < LAMP_CAPACITY; i++)
    lamps.setColorAt(i, tint.set(0x000000));

  // One lamp of a model: local offset rotated by the model's quaternion (q) and
  // added to its origin (pos). `blink` pulses (forklift beacon).
  const writeLamps = (list, base, now, phase) => {
    for (let i = 0; i < list.length; i++) {
      const [lx, ly, lz, w, h, d, hex, gain, blink] = list[i];
      lampPos.set(lx, ly, lz).applyQuaternion(q).add(pos);
      lamps.setMatrixAt(base + i, m4.compose(lampPos, q, scl.set(w, h, d)));
      const k = blink
        ? 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(now / 160 + phase))
        : 1;
      lamps.setColorAt(base + i, tint.set(hex).multiplyScalar(gain * k));
    }
  };
  const hideLamps = (base, n) => {
    for (let i = 0; i < n; i++) hide(lamps, base + i);
  };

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

    // The model's origin is its floor centre; heading turns +Z toward +X
    q.setFromAxisAngle(UP, h);
    pos.set(x, 0, z);
    const mesh = v.agv ? agv : forklift;
    mesh.setMatrixAt(v.slot, m4.compose(pos, q, ONE));
    if (v.agv) {
      writeLamps(AGV_LAMPS, AGV_LAMP_BASE + v.slot * AGV_LAMP_N, now, v.slot);
    } else {
      writeLamps(FORKLIFT_LAMPS, v.slot * FORK_LAMPS, now, v.slot * 1.3);
    }
  }

  function removeVehicle(v) {
    vehicles.delete(v.id);
    vehicleSlots[v.slot] = null;
    if (v.agv) {
      hide(agv, v.slot);
      hideLamps(AGV_LAMP_BASE + v.slot * AGV_LAMP_N, AGV_LAMP_N);
    } else {
      hide(forklift, v.slot);
      hideLamps(v.slot * FORK_LAMPS, FORK_LAMPS);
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
      }
      tr.absent = false;
      tr.dockId = dockId;
      // The slide timer starts when the phase is first seen on the client
      if (tr.phase !== phase) {
        tr.phase = phase;
        tr.since = now;
      }
      const kind = dockById.get(dockId)?.kind;
      if (kind && kind !== tr.kind) tr.kind = kind;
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
    for (const mesh of [truckIn, truckOut, truckGlass, worker])
      hide(mesh, tr.slot);
    hideLamps(TRUCK_LAMP_BASE + tr.slot * TRUCK_LAMP_N, TRUCK_LAMP_N);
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
    // Trucks stand outside the building: away from the floor centre. The model
    // extends along +Z from its rear, so a truck on the -Z side turns by PI.
    const out = Math.sign(dock.z - centreZ) || 1;
    const slide = truckOffset(tr, now);
    const rear = dock.z + out * (TRUCK_GAP + slide);
    const yaw = out > 0 ? 0 : Math.PI;
    q.setFromAxisAngle(UP, yaw);
    pos.set(dock.x, 0, rear);
    m4.compose(pos, q, ONE);
    // The trailer colour follows the dock kind; the other pool's slot stays hidden
    const inbound = tr.kind === "inbound";
    (inbound ? truckIn : truckOut).setMatrixAt(tr.slot, m4);
    hide(inbound ? truckOut : truckIn, tr.slot);
    truckGlass.setMatrixAt(tr.slot, m4);
    writeLamps(TRUCK_LAMPS, TRUCK_LAMP_BASE + tr.slot * TRUCK_LAMP_N, now, 0);

    // A worker stands by the dock door while the truck is docked: guiding it
    // in while it is still arriving, then checking the load (clipboard pose),
    // now and then just standing
    if (DOCKED_PHASES.has(tr.phase) || tr.phase === "arriving") {
      const t = now / 1000 + tr.slot * 1.7;
      const guide = tr.phase === "arriving";
      const mode = guide
        ? MODE.guide
        : Math.sin(t * 0.07) > -0.3
          ? MODE.inspect
          : MODE.stand;
      workerAnim.setXYZW(tr.slot, 0, 0, mode, (tr.slot * 0.37) % 1);
      // Facing out toward the truck (same yaw as the truck), a little aside
      q.setFromAxisAngle(UP, yaw);
      pos.set(dock.x + 2.1, 0, dock.z - out * 1.5);
      worker.setMatrixAt(tr.slot, m4.compose(pos, q, ONE));
    } else {
      hide(worker, tr.slot);
    }
  }

  function applyTheme() {
    // Studio colours are theme independent: nothing to repaint
  }

  // Called every render frame by the scene
  function update(now) {
    for (const v of [...vehicles.values()]) {
      if (now - v.lastSeen > VEHICLE_STALE_MS) {
        removeVehicle(v);
        continue;
      }
      writeVehicle(v, now);
    }
    for (const tr of [...trucks.values()]) writeTruck(tr, now);
    // Each mesh draws up to its highest used slot only
    let nf = 0;
    let na = 0;
    for (const v of vehicles.values()) {
      if (v.agv) na = Math.max(na, v.slot + 1);
      else nf = Math.max(nf, v.slot + 1);
    }
    forklift.count = nf;
    agv.count = na;
    const nt = highest(truckSlots);
    for (const mesh of [truckIn, truckOut, truckGlass, worker]) mesh.count = nt;
    for (const mesh of proto.list) mesh.instanceMatrix.needsUpdate = true;
    lamps.instanceColor.needsUpdate = true;
    workerAnim.needsUpdate = true;
    workerRig.setTime(now / 1000);
  }

  // Ground footprints for the Low-tier blob shadows: cb(x, z, width, depth,
  // heading) per vehicle, per truck (trailer + cab as one slab) and per docked
  // worker
  function footprints(cb) {
    for (const v of vehicles.values()) {
      cb(v.pose.x, v.pose.z, v.agv ? 1.4 : 1.7, v.agv ? 2.2 : 3.3, v.pose.h);
    }
    const now = performance.now();
    for (const tr of trucks.values()) {
      const dock = dockById.get(tr.dockId);
      if (!dock) continue;
      const out = Math.sign(dock.z - centreZ) || 1;
      const rear = dock.z + out * (TRUCK_GAP + truckOffset(tr, now));
      cb(dock.x, rear + out * ((TRAILER_L + CAB_L) / 2), 3.4, 12, 0);
      if (DOCKED_PHASES.has(tr.phase)) {
        cb(dock.x + 2.1, dock.z - out * 1.5, 0.8, 0.8, 0);
      }
    }
  }

  // Low tier: the simplified worker geometry
  function setDetail(low) {
    worker.geometry = workerGeo[low ? 1 : 0];
  }

  return {
    meshes: proto.list,
    setDetail,
    footprints,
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
      meshes: proto.list.length,
    }),
    dispose() {
      proto.dispose();
      workerGeo[1].dispose();
      workerRig.dispose();
      vehicles.clear();
      trucks.clear();
    },
  };
}
