import { Matrix4, Quaternion, Vector3 } from "three";
import { buildPrototypes } from "./protoKit.js";
import { STUDIO } from "./studioPalette.js";
import { TRUCK_SLIDE_DISTANCE, TRUCK_SLIDE_MS } from "./liveActors.js";
import {
  TRUCK,
  buildAgv,
  buildLeveler,
  buildLoad,
  buildTruck,
} from "./warehouseModels.js";

// Trucks, a dock shuttle (the warehouse AGV model) and pallets at the loading
// docks of a building, shared by the factory floor and the city campus.
//
// Why this exists: the trucks used to be baked into the static meshes as
// scenery (two parked trailers per building), so they never moved, had no
// cargo and nothing came to them. Here every truck is a VISIT, a timeline that
// is a pure function of the clock (no per-frame state, so pausing, resuming
// and stepping from the debug hook are exact):
//
//   arrive   drive in along the yard lane, pull past the dock, stop, REVERSE in
//            a curve until the trailer's rear meets the dock sill
//   level    the leveler plate folds down onto the floor (a ramp)
//   work     an AGV shuttles pallets between the trailer and the building:
//            outbound: staging -> ramp -> trailer, inbound: trailer -> ramp ->
//            store; each trip is travel + a 1.3 s hand-over each end
//   level    the plate stows, then the truck pulls forward out of the dock, turns
//            into the eastbound lane and leaves
//
// Speeds follow the warehouse trucks: their 24 m slide in 8 s (3 m/s average,
// TRUCK_SLIDE_MS in liveActors) is the average speed over the whole manoeuvre
// here too (fast on the straight lane, slow while reversing).
//
// Conventions as everywhere: metres, a truck faces local +Z with its origin on
// the trailer's rear centre, heading h turns +Z toward +X, the dock faces +Z.
// Every bay is declared by the scene (see `bays` below); the fleet owns the
// meshes and the schedule.

const TRUCK_AVG = TRUCK_SLIDE_DISTANCE / (TRUCK_SLIDE_MS / 1000); // 3 m/s
const V_LANE = TRUCK_AVG * 1.7; // on the straight yard lane
const V_BACK = TRUCK_AVG * 0.75; // reversing into the dock
const V_OUT = TRUCK_AVG * 1.1; // pulling out of the dock
const V_AGV = 3.0; // dock shuttle
const HAND = 1.3; // s: lifting a pallet on or off
const LEVER_DOWN = 1.6; // s: leveler fold
const SETTLE = 0.8;
const MAX_PALLETS = 56;
const MAX_TRUCKS = 8;
const MAX_AGVS = 6;
const SLOTS = 6; // pallet places in a trailer (2 wide, 3 rows)
const TRAILER_L = TRUCK.trailerL;
const BED_Y = 1.0; // deck top, same as the dock sill
const STORE_LIFE = 26; // s a delivered pallet stays at the store before the lines use it
const STORE_FADE = 1.4;
const PALLET_Y = 0.46; // pallet base above an AGV's origin (deck top)

const smooth = (p) => p * p * (3 - 2 * p);
const clamp01 = (x) => Math.min(1, Math.max(0, x));

// ---- polylines -----------------------------------------------------------
// A sampled path: points + cumulative time (s) at each point
function pathFrom(points, speedAt) {
  const t = [0];
  for (let i = 1; i < points.length; i++) {
    const ds = Math.hypot(
      points[i][0] - points[i - 1][0],
      points[i][1] - points[i - 1][1],
    );
    t.push(t[i - 1] + ds / Math.max(0.05, speedAt(i, points)));
  }
  return { pts: points, t, total: t[t.length - 1] };
}
const lengthOf = (pts) => {
  let l = 0;
  for (let i = 1; i < pts.length; i++)
    l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return l;
};
function bezier(p0, p1, p2, p3, n) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const a = (1 - u) ** 3;
    const b = 3 * u * (1 - u) ** 2;
    const c = 3 * u * u * (1 - u);
    const d = u ** 3;
    out.push([
      a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
      a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
    ]);
  }
  return out;
}
const line = (a, b, step = 1) => {
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
  return Array.from({ length: n + 1 }, (_, i) => [
    a[0] + ((b[0] - a[0]) * i) / n,
    a[1] + ((b[1] - a[1]) * i) / n,
  ]);
};
// Position at path time tt (clamped) and the unit direction of travel there
function at(path, tt, out) {
  const { pts, t } = path;
  if (tt <= 0) tt = 0;
  if (tt >= path.total) tt = path.total;
  let i = 1;
  while (i < pts.length - 1 && t[i] < tt) i++;
  const a = pts[i - 1];
  const b = pts[i];
  const k = t[i] > t[i - 1] ? (tt - t[i - 1]) / (t[i] - t[i - 1]) : 0;
  out.x = a[0] + (b[0] - a[0]) * k;
  out.z = a[1] + (b[1] - a[1]) * k;
  // Direction: of this segment, or (standing still on a duplicated point) of
  // the last segment that had one
  let j = i;
  let dx = pts[j][0] - pts[j - 1][0];
  let dz = pts[j][1] - pts[j - 1][1];
  while (Math.hypot(dx, dz) < 1e-6 && j > 1) {
    j--;
    dx = pts[j][0] - pts[j - 1][0];
    dz = pts[j][1] - pts[j - 1][1];
  }
  const d = Math.hypot(dx, dz) || 1;
  out.dx = dx / d;
  out.dz = dz / d;
  return out;
}

// Truck paths in a bay's frame. Arrival: down the yard lane (heading west, cab
// leading), a pause past the dock, then a curved REVERSE that ends square on the
// dock (cab pointing away from the building). Departure: forward out of the
// dock, a curve into the eastbound lane, away. Each path stores the direction
// the BODY faces (reverse legs face against their travel).
function truckPaths(b) {
  // `s` is the side the truck comes from: +1 east (factory yard), -1 west (the
  // campus gate); everything is mirrored about the dock for the other side
  const s = Math.sign(b.entryX - b.x) || 1;
  const R = [b.x, b.rearZ];
  const P0 = [b.x - s * 14, b.laneZ];
  const E = [b.entryX, b.laneZ];
  const fwd = line(E, P0, 1.5);
  const back = bezier(P0, [P0[0] + s * 7, P0[1]], [R[0], R[1] + 9], R, 24);
  const nF = fwd.length;
  const pts = [...fwd, ...back.slice(1)];
  const backLen = lengthOf(back);
  let run = 0;
  // The reverse leg eases out over its last 5 m so the trailer settles on the
  // dock bumpers
  const arr = pathFrom(pts, (i) => {
    if (i < nF) return V_LANE;
    run += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return V_BACK * Math.min(1, Math.max(0.3, (backLen - run) / 5));
  });
  // A 1.2 s stop at P0 (a duplicated point) before the truck reverses
  arr.pts.splice(nF, 0, P0.slice());
  arr.t.splice(nF, 0, arr.t[nF - 1] + 1.2);
  for (let i = nF + 1; i < arr.t.length; i++) arr.t[i] += 1.2;
  arr.total += 1.2;
  arr.reverseFrom = arr.t[nF]; // from here the body faces against its travel

  const X1 = [b.x + s * 12, b.exitLaneZ];
  const out = bezier(R, [R[0], R[1] + 9], [X1[0] - s * 8, X1[1]], X1, 24);
  const tail = line(X1, [b.entryX, b.exitLaneZ], 1.5);
  const opts = [...out, ...tail.slice(1)];
  const nO = out.length;
  let runO = 0;
  const dep = pathFrom(opts, (i) => {
    runO += Math.hypot(
      opts[i][0] - opts[i - 1][0],
      opts[i][1] - opts[i - 1][1],
    );
    if (i >= nO) return V_LANE;
    // Pull away gently over the first 5 m
    return V_OUT * Math.min(1, Math.max(0.35, runO / 5));
  });
  return { arr, dep };
}

// Body heading of a truck from its travel direction: forward legs face the way
// they move, the reverse leg faces against it
const headingOf = (dx, dz, reverse) =>
  reverse ? Math.atan2(-dx, -dz) : Math.atan2(dx, dz);

// ---- the fleet -------------------------------------------------------------
// bays: [{ id, kind: 'inbound' | 'outbound', x, sillZ, rearZ, rampZ0, laneZ,
//   exitLaneZ, entryX, mode: 'periodic' | 'queue', period, phase, n, spots,
//   hideZ, leveler, worker }]
//   x, rearZ     dock centre and the trailer rear (z) when docked
//   sillZ        building-side face of the dock house (the hinge of the leveler)
//   rampZ0       where the leveler's tip meets the floor
//   laneZ, exitLaneZ, entryX   yard lanes (z) and the lane's far end (x)
//   mode         periodic: visit i starts at phase + i * period (seconds);
//                queue: visits are started by queuePallet() (outbound floor)
//   spots        [{x, z}] pallet places on the building side: the store of an
//                inbound dock, the staging pad of a queue dock (shared)
//   hideZ        the AGV and its pallet are hidden while z is below this (the
//                campus: the building wall stands there)
// opts.stage      shared staging spots for queue bays [{x, z}]
// opts.now        the scene clock (ms) the periodic phases are relative to
export function createDockFleet({ materials, bays, stage = [], now: now0 }) {
  const paint = materials.paint({
    vertexColors: true,
    roughness: 0.5,
    metalness: 0.2,
  });
  const proto = buildPrototypes([
    {
      key: "truckIn",
      geometry: buildTruck(STUDIO.blue, { open: true }),
      material: paint,
      count: MAX_TRUCKS,
      dynamic: true,
    },
    {
      key: "truckOut",
      geometry: buildTruck(STUDIO.steel, { open: true }),
      material: paint,
      count: MAX_TRUCKS,
      dynamic: true,
    },
    {
      key: "dockAgv",
      geometry: buildAgv(),
      material: paint,
      count: MAX_AGVS,
      dynamic: true,
    },
    {
      key: "dockPallet",
      geometry: buildLoad({ layers: 2, seed: 7 }),
      material: materials.plastic({ vertexColors: true, roughness: 0.8 }),
      count: MAX_PALLETS,
      dynamic: true,
    },
    {
      key: "leveler",
      geometry: buildLeveler(),
      material: paint,
      count: Math.max(1, bays.length),
      castShadow: false,
      dynamic: true,
    },
  ]);
  const { truckIn, truckOut, dockAgv, dockPallet, leveler } = proto.meshes;
  const ZERO = new Matrix4().makeScale(0, 0, 0);
  for (const mesh of proto.list) {
    for (let i = 0; i < mesh.instanceMatrix.count; i++)
      mesh.setMatrixAt(i, ZERO);
    mesh.count = 0;
  }
  leveler.count = bays.length;

  // Per-bay constants
  const bayState = bays.map((b, i) => {
    const paths = truckPaths(b);
    return {
      ...b,
      index: i,
      paths,
      phaseMs: now0 + (b.phase || 0) * 1000,
      periodMs: (b.period || 90) * 1000,
      freeAt: -Infinity, // queue bays: earliest the next truck may be called
      workerPose: { active: false, x: 0, z: 0, h: 0, mode: 1 },
    };
  });
  const bayById = new Map(bayState.map((b) => [b.id, b]));

  // ---- visits ----------------------------------------------------------------
  const visits = []; // active + recently finished (store pallets outlive them)
  const periodicSeen = new Set(); // "bayId:index" already created
  let queueSeq = 0;
  // Pallets waiting at the staging pad: [{ slot, since }]
  const waiting = [];
  let lastQueueStart = -Infinity;

  const slotX = (k) => (k % 2 === 0 ? -0.6 : 0.6);
  const slotZ = (k) => TRAILER_L - 0.8 - Math.floor(k / 2) * 1.2;
  const rampY = (b, z) =>
    z <= b.rampZ0
      ? 0
      : z >= b.sillZ
        ? BED_Y
        : (BED_Y * (z - b.rampZ0)) / (b.sillZ - b.rampZ0);

  // The AGV's building-side points for pallet k: from the ramp base to the spot
  function innerPts(b, spot) {
    const pts = [];
    if (Math.abs(spot.x - b.x) > 0.05) pts.push([spot.x, b.rampZ0]);
    pts.push([spot.x, spot.z]);
    return pts;
  }
  // ... and the trailer side: up the ramp and into slot k
  function outerPts(b, k) {
    const x = b.x + slotX(k);
    return [
      [x, b.sillZ],
      [x, b.rearZ + slotZ(k)],
    ];
  }
  const rev = (pts) => pts.slice().reverse();

  function buildVisit(b, t0, assigned) {
    const n = assigned ? assigned.length : b.n;
    const outbound = b.kind === "outbound";
    const base = [b.x, b.rampZ0];
    const spotOf = (k) => (assigned ? stage[assigned[k]] : b.spots[k]);
    const ptsS = (k) => (outbound ? innerPts(b, spotOf(k)) : outerPts(b, k));
    const ptsD = (k) => (outbound ? outerPts(b, k) : innerPts(b, spotOf(k)));
    const cycles = [];
    let cursor = 0; // seconds from the start of the work
    for (let k = 0; k < n; k++) {
      const a = [...(k ? rev(ptsD(k - 1)) : []), base, ...ptsS(k)];
      const c = [...rev(ptsS(k)), base, ...ptsD(k)];
      const pa = pathFrom(a, () => V_AGV);
      const pc = pathFrom(c, () => V_AGV);
      const cy = {
        a,
        c,
        pa,
        pc,
        tA0: cursor,
        tS0: cursor + pa.total, // arrive at the source, start lifting
        tS1: cursor + pa.total + HAND, // pallet is on the AGV
        tD0: cursor + pa.total + HAND + pc.total, // arrive at the destination
        tD1: cursor + pa.total + HAND + pc.total + HAND,
      };
      cursor = cy.tD1;
      cycles.push(cy);
    }
    // After the last pallet the AGV returns to the ramp base
    const ret = pathFrom([...rev(ptsD(n - 1)), base], () => V_AGV);
    const work = cursor + ret.total;
    const T_arr = b.paths.arr.total;
    const tLev0 = T_arr + SETTLE;
    const tWork0 = tLev0 + LEVER_DOWN + 0.4;
    const tLev1 = tWork0 + work + 0.3;
    const tDep0 = tLev1 + LEVER_DOWN + 0.6;
    const tEnd = tDep0 + b.paths.dep.total;
    return {
      id: `${b.id}#${queueSeq++}`,
      bay: b,
      outbound,
      n,
      t0,
      assigned,
      cycles,
      ret,
      base,
      T_arr,
      tLev0,
      tWork0,
      tLev1,
      tDep0,
      tEnd,
      workEnd: work,
      // Where a delivered inbound pallet sits and when the lines use it up
      storeLife: Array.from({ length: n }, (_, k) => STORE_LIFE + k * 7),
    };
  }

  // Periodic visits are created lazily from the clock; queue visits from the
  // waiting pallets. Called every frame (cheap: a few comparisons).
  function schedule(now) {
    for (const b of bayState) {
      if (b.mode !== "periodic") continue;
      const i = Math.floor((now - b.phaseMs) / b.periodMs);
      for (const idx of [i - 1, i]) {
        if (idx < 0) continue;
        const key = `${b.id}:${idx}`;
        if (periodicSeen.has(key)) continue;
        periodicSeen.add(key);
        visits.push(buildVisit(b, b.phaseMs + idx * b.periodMs, null));
      }
    }
    // Queue bays: start a truck when pallets are waiting, a bay is free and a
    // minimum gap since the previous truck has passed
    if (waiting.length && now - lastQueueStart > 6000) {
      const free = bayState.find((b) => b.mode === "queue" && now >= b.freeAt);
      if (free) {
        const assigned = waiting.splice(0, SLOTS).map((w) => w.slot);
        const v = buildVisit(free, now, assigned);
        visits.push(v);
        // The bay takes the next truck once this one starts to pull out
        free.freeAt = now + (v.tDep0 + 1) * 1000;
        lastQueueStart = now;
      }
    }
  }

  // ---- per frame ---------------------------------------------------------------
  const m4 = new Matrix4();
  const q = new Quaternion();
  const p3 = new Vector3();
  const s3 = new Vector3(1, 1, 1);
  const sUnit = new Vector3(1, 1, 1);
  const UP = new Vector3(0, 1, 0);
  const X_AXIS = new Vector3(1, 0, 0);
  const tmp = { x: 0, z: 0, dx: 0, dz: 0 };
  const tmp2 = { x: 0, z: 0, dx: 0, dz: 0 };
  let nTin = 0;
  let nTout = 0;
  let nA = 0;
  let nP = 0;
  let foot = [];

  let hideZ = -Infinity; // pallets behind the building wall are not drawn
  const putPallet = (x, y, z, yaw, scale = 1) => {
    if (nP >= MAX_PALLETS || z < hideZ) return;
    q.setFromAxisAngle(UP, yaw);
    m4.compose(p3.set(x, y, z), q, s3.setScalar(scale));
    dockPallet.setMatrixAt(nP++, m4);
  };
  const stageSpot = (slot) => stage[slot];

  // AGV pose over the work timeline (tw: seconds since the work started).
  // Before the first trip and after the last it waits at the ramp base.
  const agv = { x: 0, z: 0, y: 0, h: 0, carrying: -1, show: false, scale: 1 };
  function agvAt(v, tw) {
    const b = v.bay;
    agv.carrying = -1;
    let path = null;
    let tl = 0;
    if (tw < 0) {
      path = v.cycles[0].pa;
      tl = 0;
    } else {
      for (let k = 0; k < v.n && !path; k++) {
        const cy = v.cycles[k];
        if (tw < cy.tS0) [path, tl] = [cy.pa, tw - cy.tA0];
        else if (tw < cy.tS1) [path, tl] = [cy.pa, cy.pa.total];
        else if (tw < cy.tD0) {
          [path, tl] = [cy.pc, tw - cy.tS1];
          agv.carrying = k;
        } else if (tw < cy.tD1) [path, tl] = [cy.pc, cy.pc.total];
      }
      if (!path) {
        path = v.ret;
        tl = tw - v.cycles[v.n - 1].tD1;
      }
    }
    at(path, tl, tmp);
    // Heading: smooth the corners by looking a little ahead
    at(path, tl + 0.18, tmp2);
    const dx = tmp2.x - tmp.x;
    const dz = tmp2.z - tmp.z;
    agv.h =
      Math.hypot(dx, dz) > 1e-4
        ? Math.atan2(dx, dz)
        : Math.atan2(tmp.dx, tmp.dz);
    agv.x = tmp.x;
    agv.z = tmp.z;
    agv.y = rampY(b, tmp.z);
    // Grows in as the leveler comes down and shrinks away when work is over
    agv.scale = clamp01((tw + 1.2) / 1.2) * clamp01((v.workEnd - tw) / 1.0 + 1);
    agv.show = !(b.hideZ != null && tmp.z < b.hideZ);
    return agv;
  }

  function writeVisit(v, now) {
    const b = v.bay;
    hideZ = b.hideZ ?? -Infinity;
    const ts = (now - v.t0) / 1000;
    if (ts < 0 || ts > v.tEnd + 0.05) return;
    // ---- truck pose ----
    let x = b.x;
    let z = b.rearZ;
    let h = 0;
    if (ts < v.T_arr) {
      at(b.paths.arr, ts, tmp);
      x = tmp.x;
      z = tmp.z;
      const back = ts > b.paths.arr.reverseFrom;
      h = headingOf(tmp.dx, tmp.dz, back);
    } else if (ts >= v.tDep0) {
      at(b.paths.dep, ts - v.tDep0, tmp);
      x = tmp.x;
      z = tmp.z;
      h = headingOf(tmp.dx, tmp.dz, false);
    }
    q.setFromAxisAngle(UP, h);
    m4.compose(p3.set(x, 0, z), q, sUnit);
    const mesh = v.outbound ? truckOut : truckIn;
    const slot = v.outbound ? nTout++ : nTin++;
    if (slot >= MAX_TRUCKS) return;
    mesh.setMatrixAt(slot, m4);
    foot.push(x + Math.sin(h) * 5.2, z + Math.cos(h) * 5.2, 3.4, 12, h);
    // Local (sx, zl) -> world for cargo inside the trailer
    const sinH = Math.sin(h);
    const cosH = Math.cos(h);
    const inTruck = (k, scale = 1) =>
      putPallet(
        x + slotX(k) * cosH + slotZ(k) * sinH,
        BED_Y,
        z - slotX(k) * sinH + slotZ(k) * cosH,
        h,
        scale,
      );

    // ---- work: AGV, pallets ----
    const tw = ts - v.tWork0;
    const a = tw >= -1.2 && tw <= v.workEnd + 1 ? agvAt(v, tw) : null;
    for (let k = 0; k < v.n; k++) {
      const cy = v.cycles[k];
      if (v.outbound) {
        // staging pad -> AGV -> trailer
        if (tw < cy.tS1) {
          const sp = v.assigned ? stageSpot(v.assigned[k]) : b.spots[k];
          putPallet(sp.x, 0, sp.z, 0);
        } else if (tw < cy.tD0) {
          if (a?.show)
            putPallet(a.x, a.y + PALLET_Y * a.scale, a.z, a.h, a.scale);
        } else {
          inTruck(k);
        }
      } else if (tw < cy.tS1) {
        inTruck(k); // trailer -> AGV -> store
      } else if (tw < cy.tD0) {
        if (a?.show)
          putPallet(a.x, a.y + PALLET_Y * a.scale, a.z, a.h, a.scale);
      }
      // (a delivered inbound pallet at the store is drawn below, it outlives the visit)
    }
    if (a?.show && a.scale > 0.02 && nA < MAX_AGVS) {
      q.setFromAxisAngle(UP, a.h);
      m4.compose(p3.set(a.x, a.y, a.z), q, s3.setScalar(a.scale));
      dockAgv.setMatrixAt(nA++, m4);
    }
    // ---- leveler plate ----
    const down = clamp01((ts - v.tLev0) / LEVER_DOWN);
    const up = clamp01((ts - v.tLev1) / LEVER_DOWN);
    v.lever = down * (1 - up);
    // ---- dock worker ----
    const wp = b.workerPose;
    if (b.worker && ts > v.T_arr * 0.5 && ts < v.tDep0 + 2) {
      wp.active = true;
      wp.x = b.x + 2.1;
      wp.z = b.rampZ0 - 0.4;
      wp.h = 0;
      // Guiding the truck in while it reverses, then checking the load
      wp.mode = ts < v.T_arr ? 3 : 1;
    }
  }

  // Delivered inbound pallets at the store (they outlive the truck)
  function writeStore(v, now) {
    if (v.outbound) return;
    hideZ = v.bay.hideZ ?? -Infinity;
    const ts = (now - v.t0) / 1000;
    const tw = ts - v.tWork0;
    for (let k = 0; k < v.n; k++) {
      const cy = v.cycles[k];
      if (tw < cy.tD0) continue;
      const sp = v.bay.spots[k];
      const age = tw - cy.tD0;
      const life = v.storeLife[k];
      if (age > life + STORE_FADE) continue;
      const fade = age > life ? 1 - (age - life) / STORE_FADE : 1;
      putPallet(sp.x, 0, sp.z, 0, Math.max(0.01, smooth(fade)));
    }
  }

  const levelerQ = new Quaternion();
  function writeLevelers(now) {
    for (const b of bayState) {
      if (!b.leveler) continue;
      let lever = 0;
      for (const v of visits) {
        if (v.bay === b && v.lever !== undefined && now >= v.t0) {
          const ts = (now - v.t0) / 1000;
          if (ts <= v.tEnd) lever = Math.max(lever, v.lever);
        }
      }
      // Stowed: standing up against the door; deployed: down onto the floor
      const stowed = 1.45;
      const deployed = -Math.atan2(BED_Y, b.sillZ - b.rampZ0);
      const ang = stowed + (deployed - stowed) * smooth(lever);
      levelerQ.setFromAxisAngle(X_AXIS, ang);
      m4.compose(p3.set(b.x, BED_Y, b.sillZ), levelerQ, sUnit);
      leveler.setMatrixAt(b.index, m4);
    }
    leveler.instanceMatrix.needsUpdate = true;
  }

  function update(now) {
    schedule(now);
    nTin = nTout = nA = nP = 0;
    foot = [];
    for (const b of bayState) b.workerPose.active = false;
    for (const v of visits) {
      v.lever = 0;
      writeVisit(v, now);
    }
    for (const v of visits) writeStore(v, now);
    // Waiting pallets on the staging pad
    hideZ = -Infinity;
    for (const w of waiting) {
      const sp = stageSpot(w.slot);
      putPallet(sp.x, 0, sp.z, 0);
    }
    // Drop visits (and their store pallets) that are over
    for (let i = visits.length - 1; i >= 0; i--) {
      const v = visits[i];
      const dead =
        (now - v.t0) / 1000 >
        v.tEnd +
          (v.outbound ? 1 : v.storeLife[v.n - 1] + STORE_FADE + v.tWork0);
      if (dead) visits.splice(i, 1);
    }
    writeLevelers(now);
    truckIn.count = Math.min(nTin, MAX_TRUCKS);
    truckOut.count = Math.min(nTout, MAX_TRUCKS);
    dockAgv.count = nA;
    dockPallet.count = nP;
    for (const m of [truckIn, truckOut, dockAgv, dockPallet])
      m.instanceMatrix.needsUpdate = true;
  }

  // ---- the outbound queue ------------------------------------------------------
  // A finished pallet is ready at the staging pad (a real `production.pallet_ready`
  // event of this factory, or the pallets already waiting when the floor opens).
  function queuePallet() {
    const used = new Set(waiting.map((w) => w.slot));
    for (const v of visits)
      if (v.assigned) v.assigned.forEach((s) => used.add(s));
    const slot = stage.findIndex((_, i) => !used.has(i));
    if (slot < 0) return false; // the pad is full: the shipment still exists, the pallet just is not drawn
    waiting.push({ slot });
    return true;
  }

  return {
    meshes: proto.list,
    update,
    queuePallet,
    // Footprints of the trucks for the Low-tier blob shadows: [x, z, w, d, h]*
    footprints: () => foot,
    workerPoses: () => bayState.map((b) => b.workerPose),
    // DEV: force a visit now on a bay ("in" / "out" kind or a bay id)
    debugCall(idOrKind, now) {
      const b =
        bayById.get(idOrKind) ||
        bayState.find((x) => x.kind === idOrKind && x.mode !== undefined);
      if (!b) return null;
      if (b.mode === "queue") {
        queuePallet();
        queuePallet();
        lastQueueStart = -Infinity;
        b.freeAt = -Infinity;
        return b.id;
      }
      const v = buildVisit(b, now, null);
      visits.push(v);
      return b.id;
    },
    // DEV: jump the newest visit of a bay to `seconds` into its timeline
    debugSeek(bayId, seconds, now) {
      const v = [...visits].reverse().find((x) => x.bay.id === bayId);
      if (!v) return null;
      v.t0 = now - seconds * 1000;
      return v.id;
    },
    debug(now) {
      return {
        visits: visits.map((v) => ({
          id: v.id,
          bay: v.bay.id,
          kind: v.bay.kind,
          t: +((now - v.t0) / 1000).toFixed(1),
          arrive: +v.T_arr.toFixed(1),
          work0: +v.tWork0.toFixed(1),
          depart: +v.tDep0.toFixed(1),
          end: +v.tEnd.toFixed(1),
          n: v.n,
        })),
        bays: bayState.map((b) => ({
          id: b.id,
          kind: b.kind,
          x: +b.x.toFixed(1),
          rearZ: +b.rearZ.toFixed(1),
        })),
        waiting: waiting.length,
        trucks: nTin + nTout,
        agvs: nA,
        pallets: nP,
      };
    },
    dispose() {
      proto.dispose();
      visits.length = 0;
      waiting.length = 0;
    },
  };
}
