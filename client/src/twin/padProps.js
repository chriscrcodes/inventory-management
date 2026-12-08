import {
  BoxGeometry,
  Color,
  CylinderGeometry,
  DynamicDrawUsage,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from "three";

// Props on the factory pads: a container ship at the quay (berth) and a plane
// on the apron, shown while a shipment of the factory is `loading`.
//
// Primitives only, TWO draw calls for everything: one InstancedMesh of boxes
// (hull, bridge, funnel, containers, wings, tail) and one of tapered cylinders
// (fuselage, engines). Every part owns a fixed instance slot; a part that is
// not shown is scaled to zero. Colours come from the theme bridge.
//
// Local axes of a prop: +Z forward (the bow / the nose), +Y up, +X lateral.
// It faces away from the factory along the pad's heading axis, so a ship points
// out to sea and a plane points off the apron. Time is passed in (performance
// clock, ms) and no Vue state is involved.

export const LOAD_MS = 8000; // the server's loading time (demo seconds as ms)
const SLIDE_MS = 3000; // slide in / out
const SLIDE_DIST = 36; // m from the pad centre a vehicle comes from / goes to
const PLANE_RISE = 7; // m a plane has climbed by the end of its take-off roll
const PLANE_PITCH = 0.28; // rad nose-up while climbing
const PAD_Y = 0.06;

// Box slots
const B_HULL = 0;
const B_BRIDGE = 1;
const B_FUNNEL = 2;
const B_BOX0 = 3; // 16 containers: 4 columns x 2 across x 2 high
const COLS = 4;
const N_BOX = 16;
const B_WING = B_BOX0 + N_BOX; // 19
const B_FIN = B_WING + 1;
const B_TAILPLANE = B_WING + 2;
const BOX_SLOTS = B_TAILPLANE + 1; // 22
// Cylinder slots
const C_FUSELAGE = 0;
const C_ENGINE_L = 1;
const C_ENGINE_R = 2;
const CYL_SLOTS = 3;

const HULL = { w: 4.4, h: 1.6, l: 14 };
const CONTAINER = { w: 1.9, h: 1.3, l: 2.2 };

const smooth = (x) => {
  const k = Math.min(1, Math.max(0, x));
  return k * k * (3 - 2 * k);
};

export function createPadProps({ berth, apron, bridge, reduced = false }) {
  // Which way is out: along the pad's heading axis, away from the floor centre
  const outward = (rect) => {
    let psi = rect.heading || 0;
    if (rect.x * Math.sin(psi) + rect.z * Math.cos(psi) < 0) psi += Math.PI;
    return psi;
  };
  const pads = [
    berth && { kind: "berth", mode: "ship", rect: berth },
    apron && { kind: "apron", mode: "plane", rect: apron },
  ]
    .filter(Boolean)
    .map((p) => ({
      ...p,
      psi: outward(p.rect),
      // prop: { id, phase: 'in'|'idle'|'out', t0, endAt, fill, off, lift }
      prop: null,
      // the shipment that should be there: { id, endAt } or null
      desired: null,
    }));

  const boxGeo = new BoxGeometry(1, 1, 1);
  // Narrow end forward (+Z): a cheap nose cone / engine nacelle
  const cylGeo = new CylinderGeometry(0.62, 1, 1, 14).rotateX(Math.PI / 2);
  const mat = new MeshStandardMaterial({ roughness: 0.65, color: 0xffffff });
  const boxes = new InstancedMesh(boxGeo, mat, BOX_SLOTS);
  const cyls = new InstancedMesh(cylGeo, mat, CYL_SLOTS);
  for (const m of [boxes, cyls]) {
    m.instanceMatrix.setUsage(DynamicDrawUsage);
    m.frustumCulled = false; // instance bounds are not tracked
    m.visible = false; // drawn only while a prop exists
  }
  // Allocate the colour buffers
  boxes.setColorAt(0, new Color(1, 1, 1));
  cyls.setColorAt(0, new Color(1, 1, 1));

  const m4 = new Matrix4();
  const q = new Quaternion();
  const qPitch = new Quaternion();
  const AXIS_X = new Vector3(1, 0, 0);
  const AXIS_Y = new Vector3(0, 1, 0);
  const vOrigin = new Vector3();
  const vLocal = new Vector3();
  const vScale = new Vector3();
  const ZERO = new Matrix4().makeScale(0, 0, 0);
  // Written every frame while a prop is active; a flag per frame avoids
  // flushing the (small) buffers when nothing is shown
  let anyActive = false;

  // One part of a prop: local offset and size, placed with the prop's pose
  function put(mesh, slot, lx, ly, lz, sx, sy, sz) {
    vLocal.set(lx, ly, lz).applyQuaternion(q).add(vOrigin);
    mesh.setMatrixAt(slot, m4.compose(vLocal, q, vScale.set(sx, sy, sz)));
  }
  const hideRange = (mesh, from, to) => {
    for (let i = from; i < to; i++) mesh.setMatrixAt(i, ZERO);
  };

  function writeShip(p) {
    const { prop } = p;
    const n = Math.round(prop.fill * N_BOX);
    // The hull rides on the quay slab
    put(boxes, B_HULL, 0, HULL.h / 2, 0, HULL.w, HULL.h, HULL.l);
    // Bridge and funnel at the stern
    put(boxes, B_BRIDGE, 0, HULL.h + 1.4, -5.6, 3.4, 2.8, 2.4);
    put(boxes, B_FUNNEL, 0, HULL.h + 3.3, -5.6, 0.9, 1.4, 0.9);
    // Containers fill column by column from the stern, bottom tier first
    for (let i = 0; i < N_BOX; i++) {
      if (i >= n) {
        boxes.setMatrixAt(B_BOX0 + i, ZERO);
        continue;
      }
      const col = Math.floor(i / 4);
      const row = i % 4; // 0,1 = across at tier 0; 2,3 = tier 1
      const across = row % 2 === 0 ? -1.05 : 1.05;
      const tier = row < 2 ? 0 : 1;
      put(
        boxes,
        B_BOX0 + i,
        across,
        HULL.h + CONTAINER.h * (tier + 0.5),
        -2.6 + col * 2.4,
        CONTAINER.w,
        CONTAINER.h,
        CONTAINER.l,
      );
    }
  }

  function writePlane() {
    put(cyls, C_FUSELAGE, 0, 1.5, 0, 1.0, 1.0, 11.6);
    put(cyls, C_ENGINE_L, -3.4, 0.9, 1.1, 0.5, 0.5, 2.4);
    put(cyls, C_ENGINE_R, 3.4, 0.9, 1.1, 0.5, 0.5, 2.4);
    put(boxes, B_WING, 0, 1.25, 0.8, 13.5, 0.2, 2.6);
    put(boxes, B_FIN, 0, 3.0, -4.6, 0.25, 2.4, 1.8);
    put(boxes, B_TAILPLANE, 0, 1.9, -4.7, 4.6, 0.18, 1.4);
  }

  // Both start empty: a prop's parts are written only while it exists
  hideRange(boxes, 0, BOX_SLOTS);
  hideRange(cyls, 0, CYL_SLOTS);

  // Hide the parts of a pad whose prop is gone (a ship's slots, a plane's)
  function clearKind(mode) {
    if (mode === "ship") hideRange(boxes, 0, B_WING);
    else {
      hideRange(boxes, B_WING, BOX_SLOTS);
      hideRange(cyls, 0, CYL_SLOTS);
    }
  }

  // Slide offset along the heading axis (m, 0 at rest) and the plane's height
  function pose(p, now) {
    const { prop } = p;
    let off = 0;
    let lift = 0;
    if (prop.phase !== "idle") {
      const k = Math.min(1, (now - prop.t0) / SLIDE_MS);
      if (p.mode === "ship") {
        off = SLIDE_DIST * (prop.phase === "in" ? 1 - smooth(k) : smooth(k));
      } else {
        // Plane: lands / takes off. Quadratic roll, climbing past mid-roll
        const u = prop.phase === "in" ? 1 - k : k;
        off = SLIDE_DIST * u * u;
        lift = PLANE_RISE * smooth((u - 0.45) / 0.55);
      }
    }
    prop.off = off;
    prop.lift = lift;
  }

  function placeProp(p) {
    const { prop } = p;
    const r = p.rect;
    // Position: pad centre + slide along the heading axis (+ climb)
    vOrigin.set(
      r.x + Math.sin(p.psi) * prop.off,
      PAD_Y + prop.lift,
      r.z + Math.cos(p.psi) * prop.off,
    );
    q.setFromAxisAngle(AXIS_Y, p.psi);
    if (prop.lift > 0) {
      // Nose up while climbing (negative rotation about +X lifts +Z)
      q.multiply(
        qPitch.setFromAxisAngle(
          AXIS_X,
          -PLANE_PITCH * Math.min(1, prop.lift / PLANE_RISE),
        ),
      );
    }
    if (p.mode === "ship") writeShip(p);
    else writePlane();
  }

  // The loading shipments of this factory: [{ id, mode, endAt }] (endAt is the
  // clock time loading ends). `animate: false` (just entered) shows props that
  // are already loading in place instead of sliding them in.
  function setLoading(list, now = performance.now(), animate = true) {
    for (const p of pads) {
      const want = (list || []).find((x) => x.mode === p.mode) || null;
      p.desired = want && { id: want.id, endAt: want.endAt };
      if (!animate && want && !p.prop) {
        p.prop = {
          id: want.id,
          phase: "idle",
          t0: now,
          endAt: want.endAt,
          fill: 0,
          off: 0,
          lift: 0,
        };
      }
    }
  }

  // Per frame: advance the state machine of each pad and rewrite its parts
  function update(now = performance.now()) {
    let active = false;
    let wrote = false;
    for (const p of pads) {
      // Retire or start a prop according to the wanted shipment
      if (p.prop && (!p.desired || p.desired.id !== p.prop.id)) {
        if (reduced) {
          p.prop = null;
          clearKind(p.mode);
          wrote = true;
        } else if (p.prop.phase !== "out") {
          p.prop.phase = "out";
          p.prop.t0 = now;
        }
      }
      if (!p.prop && p.desired) {
        p.prop = {
          id: p.desired.id,
          // Reduced motion: no slide, the vehicle just appears
          phase: reduced ? "idle" : "in",
          t0: now,
          endAt: p.desired.endAt,
          fill: 0,
          off: 0,
          lift: 0,
        };
      }
      const prop = p.prop;
      if (!prop) continue;
      if (p.desired?.id === prop.id) prop.endAt = p.desired.endAt;
      if (prop.phase !== "idle" && now - prop.t0 >= SLIDE_MS) {
        if (prop.phase === "out") {
          p.prop = null;
          clearKind(p.mode);
          wrote = true;
          continue;
        }
        prop.phase = "idle";
      }
      active = true;
      // Containers fill over the loading time (full at the moment it leaves)
      prop.fill = Math.min(1, Math.max(0, 1 - (prop.endAt - now) / LOAD_MS));
      pose(p, now);
      placeProp(p);
      wrote = true;
    }
    anyActive = active;
    boxes.visible = cyls.visible = active;
    if (wrote) {
      boxes.instanceMatrix.needsUpdate = true;
      cyls.instanceMatrix.needsUpdate = true;
    }
  }

  function applyTheme() {
    const c = bridge.colors;
    const tmp = new Color();
    const palette = [c.primary, c.warning, c.link, c.success];
    boxes.setColorAt(B_HULL, tmp.copy(c.text).lerp(c.surface, 0.35));
    boxes.setColorAt(B_BRIDGE, tmp.copy(c.surface).lerp(c.text, 0.1));
    boxes.setColorAt(B_FUNNEL, tmp.copy(c.warning));
    for (let i = 0; i < N_BOX; i++) {
      // Columns share a hue; a little lightness shift keeps tiers readable
      const col = Math.floor(i / 4);
      boxes.setColorAt(
        B_BOX0 + i,
        tmp
          .copy(palette[col % palette.length])
          .lerp(c.surface, i % 4 < 2 ? 0.1 : 0.3),
      );
    }
    boxes.setColorAt(B_WING, tmp.copy(c.muted).lerp(c.surface, 0.5));
    boxes.setColorAt(B_FIN, tmp.copy(c.primary));
    boxes.setColorAt(B_TAILPLANE, tmp.copy(c.muted).lerp(c.surface, 0.5));
    cyls.setColorAt(C_FUSELAGE, tmp.copy(c.muted).lerp(c.surface, 0.2));
    cyls.setColorAt(C_ENGINE_L, tmp.copy(c.text).lerp(c.surface, 0.45));
    cyls.setColorAt(C_ENGINE_R, tmp.copy(c.text).lerp(c.surface, 0.45));
    boxes.instanceColor.needsUpdate = true;
    cyls.instanceColor.needsUpdate = true;
  }
  applyTheme();

  const padOf = (kind) => pads.find((p) => p.kind === kind) || null;

  return {
    boxes,
    cyls,
    meshes: [boxes, cyls],
    pads,
    setLoading,
    update,
    applyTheme,
    // Label above the vehicle: shown while it is in or at rest
    hasProp: (kind) => !!padOf(kind)?.prop,
    labelVisible: (kind) => {
      const prop = padOf(kind)?.prop;
      return !!prop && prop.phase !== "out";
    },
    drawCalls: () => (anyActive ? 2 : 0),
    // DEV: phase, fill and pose per pad
    debug: () =>
      pads.map((p) => ({
        kind: p.kind,
        shipment: p.prop?.id ?? null,
        phase: p.prop?.phase ?? null,
        fill: p.prop ? +p.prop.fill.toFixed(2) : 0,
        offset: p.prop ? +p.prop.off.toFixed(2) : 0,
        lift: p.prop ? +p.prop.lift.toFixed(2) : 0,
        wanted: p.desired?.id ?? null,
        containers: p.prop ? Math.round(p.prop.fill * N_BOX) : 0,
      })),
    dispose() {
      boxes.dispose();
      cyls.dispose();
      boxGeo.dispose();
      cylGeo.dispose();
      mat.dispose();
    },
  };
}
