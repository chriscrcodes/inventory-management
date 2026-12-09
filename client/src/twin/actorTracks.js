// Smooth motion for the people and AGVs of a factory floor.
//
// State frames carry the position of every actor ~4x per second. This keeps
// the last few samples per actor and answers "where is it now" for a render
// time ~250 ms in the past, so there are always two samples to blend (the same
// approach as liveActors.js, which is specific to the warehouse's multi-part
// vehicles). It holds no Vue state and no three.js objects.

// Render this far behind real time so there are always two frames to blend
const RENDER_DELAY_MS = 250;
// Frames arrive up to ~8/s (coalesced bursts); keep enough to bracket the render time
const MAX_SAMPLES = 6;
// An actor missing from the stream this long is considered gone
const STALE_MS = 2500;
// Beyond this jump between two samples, snap instead of gliding
const SNAP_DISTANCE = 6;
// Faster than this (m/s, between the two bracketing samples) counts as walking
const MOVING_SPEED = 0.15;

const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// Kind from the wire id: 'sz-op1' operator, 'sz-pk4' packer, 'sz-tech1'
// technician, 'sz-agv2' AGV. Unknown ids are treated as operators.
const KINDS = { op: "operator", pk: "packer", tech: "technician", agv: "agv" };
export function kindOfId(id) {
  const m = /-(op|pk|tech|agv)\d+$/.exec(String(id));
  return m ? KINDS[m[1]] : "operator";
}

export function createActorTracks() {
  // id -> { id, kind, samples:[{t,x,z,h}], lastSeen, pose:{x,z,h,moving} }
  const tracks = new Map();

  // list: [[id, x, z, heading], ...]; kinds: optional {id: kind} (snapshot)
  function push(list, now, kinds) {
    for (const [id, x, z, h] of list) {
      let a = tracks.get(id);
      if (!a) {
        a = {
          id,
          kind: kinds?.[id] || kindOfId(id),
          samples: [],
          lastSeen: now,
          pose: { x, z, h, moving: false, speed: 0 },
        };
        tracks.set(id, a);
      }
      a.lastSeen = now;
      a.samples.push({ t: now, x, z, h });
      if (a.samples.length > MAX_SAMPLES) a.samples.shift();
    }
  }

  // Interpolated pose of one actor at wall time `now` (never extrapolates)
  function sample(a, now) {
    const s = a.samples;
    const rt = now - RENDER_DELAY_MS;
    const p = a.pose;
    let from;
    let to;
    let k = 0;
    if (s.length === 1 || rt <= s[0].t) {
      from = to = s[0]; // first frame, or older than anything we have
    } else if (rt >= s[s.length - 1].t) {
      from = to = s[s.length - 1];
    } else {
      let i = 0;
      while (i < s.length - 2 && s[i + 1].t <= rt) i++;
      from = s[i];
      to = s[i + 1];
      k = (rt - from.t) / Math.max(1, to.t - from.t);
    }
    const dist = Math.hypot(to.x - from.x, to.z - from.z);
    if (dist > SNAP_DISTANCE) {
      // A jump (resync, teleport): take the nearer sample instead of gliding
      const near = k < 0.5 ? from : to;
      p.x = near.x;
      p.z = near.z;
      p.h = near.h;
      p.moving = false;
      p.speed = 0;
    } else {
      p.x = from.x + (to.x - from.x) * k;
      p.z = from.z + (to.z - from.z) * k;
      // Shortest-angle lerp so a +3.1 -> -3.1 turn does not spin the long way
      p.h = from.h + wrapAngle(to.h - from.h) * k;
      const dtS = Math.max(0.001, (to.t - from.t) / 1000);
      p.speed = from !== to ? dist / dtS : 0; // m/s, drives the walk cycle
      p.moving = p.speed > MOVING_SPEED;
    }
    return p;
  }

  // Calls visit(track, pose) for each live actor; drops stale ones (their ids
  // are returned so the caller can free their instance slots)
  function update(now, visit) {
    const gone = [];
    for (const a of tracks.values()) {
      if (now - a.lastSeen > STALE_MS) {
        gone.push(a);
        continue;
      }
      visit(a, sample(a, now));
    }
    for (const a of gone) tracks.delete(a.id);
    return gone;
  }

  return {
    push,
    update,
    has: (id) => tracks.has(id),
    clear: () => tracks.clear(),
    size: () => tracks.size,
    // Rendered poses for the DEV hook
    debug: () =>
      [...tracks.values()].map((a) => ({
        id: a.id,
        kind: a.kind,
        x: +a.pose.x.toFixed(2),
        z: +a.pose.z.toFixed(2),
        heading: +a.pose.h.toFixed(3),
        moving: a.pose.moving,
      })),
  };
}
