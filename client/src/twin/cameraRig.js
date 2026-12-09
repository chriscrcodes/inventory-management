import { Quaternion, Vector3 } from "three";
import { easeInOutCubic, latLngToVec3 } from "./geo.js";

// Camera state machine: globe -> region -> campus (the buildings of one city)
// -> site (a warehouse or factory floor). The globe
// and the floor orbit the origin, so one spherical-path tween covers those
// transitions (slerp the direction, lerp the distance, look at the origin).
// Inside a site, pan() also moves the orbit target so a node (area, line,
// cell) can be framed; the target goes back to the origin when leaving.
const GLOBE_DIST = 3.3;
const REGION_DIST = 2.0; // framing used when a site is selected but not entered
const ENTER_DIST = 1.3; // closest globe zoom, just before the fade into the floor
const FLY_SECONDS = 1.6;
const FADE_SECONDS = 0.28;
const RESET_SECONDS = 0.7;
const CUT_FADE_SECONDS = 0.12; // reduced motion: cut with a brief fade
const PAN_SECONDS = 1.0;
const FOCUS_ELEVATION = (50 * Math.PI) / 180; // camera elevation when framing a node
// Racks are stacked ~5 levels (~9 m) tall, so a closer view would sit inside
// the rack run; a single cell is framed from ~14 m at a steeper elevation
const FOCUS_MIN_DIST = 14;
const FOCUS_FILL = 1.6; // frame distance = size * FOCUS_FILL
const GLOBE_HOME = latLngToVec3(22, -20, 1);
// Isometric landing direction (~35 back : ~28 up); the distance depends on the
// viewport aspect, see warehouseHome()
const WAREHOUSE_DIR = new Vector3(0, 28, 35).normalize();
// Docked trailers stick ~24 m out of the front wall and the floor is ~46 m
// wide, so the home view has to fit roughly +-24 m sideways at any aspect
const WAREHOUSE_HOME_MIN = 62;
const WAREHOUSE_FIT_WIDTH = 59; // ~ half-width 24 m / tan(fov/2), tuned by eye
// Factory home: the whole 64 x 44 m floor plus the docks on its south wall,
// from a steeper angle (~53 deg) so the line layout reads as a plan
const FACTORY_DIR = new Vector3(0, 40, 30).normalize();
const FACTORY_HOME_MIN = 96;
const FACTORY_FIT_WIDTH = 130;
// Campus home: a high three-quarter view of the whole city site (buildings,
// quay, apron); the distance comes from the scene's extents, see campusHome()
const CAMPUS_DIR = new Vector3(0, 40, 30).normalize();
const CAMPUS_MIN_DIST = 70;
const CAMPUS_SHIFT = 0.15; // of the campus width
// The HUD panels cover the right of the stage, so the floor is framed a few
// metres to the left of centre (the orbit target moves with it)
const FACTORY_HOME_SHIFT_X = 6;

// Orbit limits per state ("free" is used only while a tween drives the camera
// so OrbitControls does not clamp the path)
const CLAMPS = {
  free: { min: 0.5, max: 400, polarMin: 0, polarMax: Math.PI },
  globe: { min: 1.6, max: 4.5, polarMin: 0, polarMax: Math.PI },
  region: { min: 1.2, max: 2.8, polarMin: 0, polarMax: Math.PI },
  // Keep the camera above the floor and inside a useful range
  // min 3.5 so a single cell can be framed up close
  site: { min: 3.5, max: 170, polarMin: 0.25, polarMax: 1.45 },
  // The campus is ~250 m across: it needs a longer reach than a floor (170)
  campus: { min: 20, max: 340, polarMin: 0.25, polarMax: 1.45 },
};

export function createCameraRig({
  camera,
  controls,
  setGlobeAutoRotate,
  fadeEl,
  reducedMotion,
  onSwap,
  onChange,
  getFocus, // (nodeId) -> { center: {x, z}, size } | null, from the active site scene
  onFocus, // (nodeId | null) -> void: the scene outlines the focused node
}) {
  const sites = new Map(); // id -> { lat, lng, kind, city }
  const cities = new Map(); // id -> { lat, lng }
  let mode = "globe"; // globe | region | campus | site
  let siteId = null;
  let cityId = null; // the campus on screen (or the city of the entered site)
  let focusId = null; // node the camera is framing (or a selected factory node)
  let busy = false;
  let pending = null; // latest command received while busy (runs afterwards)
  let queue = [];
  let cur = null;
  let idleResolvers = [];
  let lastEmitted = "";
  // Shipment follow: while set, the camera keeps facing a moving point until
  // the user drags/zooms (OrbitControls "start") or a new command starts
  let follow = null; // () => { lat, lng } | null
  const followDir = new Vector3();
  const followQ = new Quaternion();
  const followQi = new Quaternion();
  const onUserStart = () => {
    follow = null;
  };
  controls.addEventListener("start", onUserStart);

  const emit = () => {
    const s = state();
    const key = `${s.mode}|${s.siteId}|${s.cityId}|${s.focusId}|${s.tweening}`;
    if (key === lastEmitted) return;
    lastEmitted = key;
    onChange?.(s);
  };

  function state() {
    return {
      mode,
      siteId,
      cityId,
      siteKind: (siteId && sites.get(siteId)?.kind) || null,
      focusId,
      tweening: busy || !!pending,
    };
  }

  // Globe direction of a city (the marker position) or, failing that, a site
  const dirOf = (id) => {
    const s = cities.get(id) || sites.get(id);
    return s ? latLngToVec3(s.lat, s.lng, 1) : null;
  };
  const cityOf = (id) => sites.get(id)?.city || id;
  const inScene = () => mode === "site" || mode === "campus";

  function applyClamps(kind) {
    const c = CLAMPS[kind];
    controls.minDistance = c.min;
    controls.maxDistance = c.max;
    controls.minPolarAngle = c.polarMin;
    controls.maxPolarAngle = c.polarMax;
  }

  // Home position: far enough that the whole floor, docks and docked trucks
  // are in frame. Wide viewports are limited by height (constant minimum);
  // portrait ones by width, so the distance grows as the aspect shrinks.
  function warehouseHome() {
    const aspect = Math.max(0.2, camera.aspect || 1.5);
    const dist = Math.max(WAREHOUSE_HOME_MIN, WAREHOUSE_FIT_WIDTH / aspect);
    return WAREHOUSE_DIR.clone().multiplyScalar(dist);
  }
  function factoryHome() {
    const aspect = Math.max(0.2, camera.aspect || 1.5);
    const dist = Math.max(FACTORY_HOME_MIN, FACTORY_FIT_WIDTH / aspect);
    return FACTORY_DIR.clone().multiplyScalar(dist);
  }
  // Home pose of a site's floor, by the kind of site: { pos, target }
  const siteHome = (id) => {
    if (sites.get(id)?.kind !== "factory") {
      return { pos: warehouseHome(), target: new Vector3() };
    }
    const shift = new Vector3(FACTORY_HOME_SHIFT_X, 0, 0);
    return { pos: factoryHome().add(shift), target: shift };
  };

  function placeCamera(dir, dist) {
    camera.position.copy(dir).normalize().multiplyScalar(dist);
    camera.lookAt(0, 0, 0);
    controls.target.set(0, 0, 0);
  }

  const setFade = (v) => {
    if (fadeEl) fadeEl.style.opacity = String(v);
  };

  // ---- step builders -----------------------------------------------------
  // A step is { dur, begin?, update(easedK) }. dur 0 steps run immediately.
  const call = (fn) => ({ dur: 0, update: fn });
  const fade = (from, to, dur) => ({
    dur,
    update: (e) => setFade(from + (to - from) * e),
  });

  // Spherical path from wherever the camera is when the step starts.
  // `target` is resolved lazily because earlier steps may move the camera.
  function fly(target, dur) {
    const from = new Vector3();
    const q = new Quaternion();
    const qi = new Quaternion();
    const qs = new Quaternion();
    const dir = new Vector3();
    let fromDist = 1;
    let toDist = 1;
    return {
      dur,
      begin() {
        const t = target();
        fromDist = camera.position.length();
        from.copy(camera.position).normalize();
        toDist = t.dist;
        q.setFromUnitVectors(from, t.dir.clone().normalize());
      },
      update(e) {
        qs.copy(qi.identity()).slerp(q, e);
        dir.copy(from).applyQuaternion(qs);
        camera.position
          .copy(dir)
          .multiplyScalar(fromDist + (toDist - fromDist) * e);
        camera.lookAt(0, 0, 0);
      },
    };
  }

  const setFocus = (id) => {
    focusId = id;
    onFocus?.(id);
    emit();
  };

  // Lerp BOTH the camera position and the orbit target (fly() only orbits the
  // origin). Targets are resolved lazily when the step starts.
  function pan(resolve, dur) {
    const p0 = new Vector3();
    const t0 = new Vector3();
    const p1 = new Vector3();
    const t1 = new Vector3();
    const p = new Vector3();
    const t = new Vector3();
    return {
      dur,
      begin() {
        const r = resolve();
        p0.copy(camera.position);
        t0.copy(controls.target);
        p1.copy(r.pos);
        t1.copy(r.target);
      },
      update(e) {
        p.lerpVectors(p0, p1, e);
        t.lerpVectors(t0, t1, e);
        camera.position.copy(p);
        controls.target.copy(t);
        camera.lookAt(t);
      },
    };
  }

  // Pan, or (reduced motion) cut with a brief fade
  function panSteps(resolve) {
    if (reducedMotion) {
      return cut(() => {
        const r = resolve();
        camera.position.copy(r.pos);
        controls.target.copy(r.target);
        camera.lookAt(r.target);
      });
    }
    return [pan(resolve, PAN_SECONDS)];
  }

  // Campus home: fit the whole campus (width by the aspect ratio, depth after
  // foreshortening by the camera elevation) around its centre
  function campusHome() {
    const f = getFocus?.("campus");
    if (!f)
      return {
        pos: CAMPUS_DIR.clone().multiplyScalar(160),
        target: new Vector3(),
      };
    const aspect = Math.max(0.2, camera.aspect || 1.5);
    const tanHalf = Math.tan((camera.fov * Math.PI) / 360);
    const sinEl = CAMPUS_DIR.y;
    const distW = ((f.w / 2) * 1.36) / (tanHalf * aspect);
    const distD = (((f.d * sinEl + 14) / 2) * 1.12) / tanHalf;
    // A portrait phone cannot fit the whole campus within the orbit limit:
    // stay inside it (the user zooms and pans from there)
    const dist = Math.min(
      CLAMPS.campus.max * 0.97,
      Math.max(CAMPUS_MIN_DIST, distW, distD),
    );
    // The docks cover the right of the stage: frame the campus a little to
    // the left of centre (the orbit target moves east with it)
    const target = new Vector3(f.center.x + f.w * CAMPUS_SHIFT, 0, f.center.z);
    return { pos: target.clone().addScaledVector(CAMPUS_DIR, dist), target };
  }
  const homeView = () => (mode === "campus" ? campusHome() : siteHome(siteId));

  // Camera pose framing a node: ~40 degrees elevation, distance from its size.
  // Falls back to the site home view when the scene knows no rectangle for it.
  function focusView(nodeId) {
    const f = getFocus?.(nodeId);
    if (!f) return homeView();
    const dist = Math.max(f.size * FOCUS_FILL, FOCUS_MIN_DIST);
    const target = new Vector3(f.center.x, 0, f.center.z);
    const pos = new Vector3(
      f.center.x,
      Math.sin(FOCUS_ELEVATION) * dist,
      f.center.z + Math.cos(FOCUS_ELEVATION) * dist,
    );
    return { pos, target };
  }

  // Reduced motion: fade out, jump, fade in (no flight)
  function cut(fn) {
    return [
      fade(0, 1, CUT_FADE_SECONDS),
      call(fn),
      fade(1, 0, CUT_FADE_SECONDS),
    ];
  }

  const currentDir = () => camera.position.clone().normalize();

  // Replace the campus or the floor by the globe, camera framed on the city
  function leaveSteps() {
    const id = mode === "campus" ? cityId : siteId;
    const fd = reducedMotion ? CUT_FADE_SECONDS : FADE_SECONDS;
    return [
      fade(0, 1, fd),
      call(() => {
        onSwap("region", id);
        placeCamera(dirOf(id) || GLOBE_HOME, ENTER_DIST);
        mode = "region";
        focusId = null;
        onFocus?.(null);
        emit();
      }),
      fade(1, 0, fd),
    ];
  }

  // Fade through a scene swap (site <-> campus <-> site): no flight, the
  // scenes share no coordinates
  const swapSteps = (swapIn) => {
    const fd = reducedMotion ? CUT_FADE_SECONDS : FADE_SECONDS;
    return [fade(0, 1, fd), call(swapIn), fade(1, 0, fd)];
  };

  // ---- commands (planned when they start, so they see the live state) ----
  // Fly to a city on the globe, then swap to `swapIn`'s scene at the fade's
  // midpoint. Coming from a campus or a floor there is no globe flight.
  function planSwapTo(id, swapIn) {
    const dir = dirOf(id);
    if (!dir) return [];
    if (inScene()) return swapSteps(swapIn);
    if (reducedMotion) return swapSteps(swapIn);
    return [
      fly(() => ({ dir, dist: ENTER_DIST }), FLY_SECONDS),
      ...swapSteps(swapIn),
    ];
  }

  // Enter a building (its floor)
  function planEnter(id) {
    if (mode === "site" && siteId === id) return [];
    return planSwapTo(id, () => {
      onSwap("site", id);
      const home = siteHome(id);
      camera.position.copy(home.pos);
      controls.target.copy(home.target);
      camera.lookAt(home.target);
      mode = "site";
      siteId = id;
      cityId = cityOf(id);
      focusId = null;
      onFocus?.(null);
      emit();
    });
  }

  // Open the campus of a city (from the globe, another campus or a floor)
  function planCampus(city) {
    if (mode === "campus" && cityId === city) return [];
    return planSwapTo(city, () => {
      onSwap("campus", city);
      const home = campusHome();
      camera.position.copy(home.pos);
      controls.target.copy(home.target);
      camera.lookAt(home.target);
      mode = "campus";
      cityId = city;
      siteId = null;
      focusId = null;
      onFocus?.(null);
      emit();
    });
  }

  function planFace(id) {
    const dir = dirOf(id);
    if (!dir) return [];
    const steps = [];
    if (inScene()) steps.push(...leaveSteps());
    const arrive = () => {
      mode = "region";
      siteId = id;
      cityId = cityOf(id);
      focusId = null;
      emit();
    };
    if (reducedMotion) {
      steps.push(
        ...cut(() => {
          placeCamera(dir, REGION_DIST);
          arrive();
        }),
      );
    } else {
      steps.push(
        fly(() => ({ dir, dist: REGION_DIST }), FLY_SECONDS),
        call(arrive),
      );
    }
    return steps;
  }

  // Face a moving lat/lng (a shipment). `at` is a getter so the flight ends
  // on where the shipment is NOW, not where it was when the command started.
  function planFaceLatLng(at) {
    const steps = [];
    if (inScene()) steps.push(...leaveSteps());
    const dirNow = () => {
      const p = at();
      return p ? latLngToVec3(p.lat, p.lng, 1) : currentDir();
    };
    const arrive = () => {
      mode = "region";
      siteId = null;
      cityId = null;
      focusId = null;
      follow = at; // keep following after the flight
      emit();
    };
    if (reducedMotion) {
      steps.push(
        ...cut(() => {
          placeCamera(dirNow(), REGION_DIST);
          arrive();
        }),
      );
    } else {
      steps.push(
        fly(() => ({ dir: dirNow(), dist: REGION_DIST }), FLY_SECONDS),
        call(arrive),
      );
    }
    return steps;
  }

  function planGlobe() {
    if (mode === "globe") return [];
    const steps = [];
    if (inScene()) steps.push(...leaveSteps());
    const arrive = () => {
      mode = "globe";
      siteId = null;
      cityId = null;
      focusId = null;
      emit();
    };
    if (reducedMotion) {
      steps.push(
        ...cut(() => {
          placeCamera(currentDir(), GLOBE_DIST);
          arrive();
        }),
      );
    } else {
      // Keep the current viewing direction and pull back: the reverse of the fly-in
      steps.push(
        fly(() => ({ dir: currentDir(), dist: GLOBE_DIST }), FLY_SECONDS),
        call(arrive),
      );
    }
    return steps;
  }

  // Frame the site's home view again and drop any node focus
  function planHome() {
    return [call(() => setFocus(null)), ...panSteps(homeView)];
  }

  // Go to a hierarchy node. target = { id, level, siteId, cityId?, enter? }.
  // Planned when the command starts, so it sees the live state (latest command
  // wins). A city opens its campus; a site opens its campus too (the building
  // is only selected there) unless `enter` asks for the floor; deeper nodes
  // always enter their site.
  function planGoTo(tg) {
    if (tg.level === "city") return planCampus(tg.cityId);
    if (tg.level === "enterprise" || !tg.siteId) return planGlobe();
    const sameSite = mode === "site" && siteId === tg.siteId;
    if (tg.level === "site" && !tg.enter && !sameSite)
      return planCampus(cityOf(tg.siteId));
    const steps = sameSite ? [] : planEnter(tg.siteId);
    if (tg.level === "site") {
      // Entering lands on the home view; inside the site, pan back to it
      if (sameSite) steps.push(...planHome());
      return steps;
    }
    steps.push(
      call(() => setFocus(tg.id)),
      ...panSteps(() => focusView(tg.id)),
    );
    return steps;
  }

  function planReset() {
    if (inScene()) return planHome();
    const target =
      mode === "region" && dirOf(siteId)
        ? { dir: dirOf(siteId), dist: REGION_DIST }
        : { dir: GLOBE_HOME, dist: GLOBE_DIST };
    if (reducedMotion) {
      return cut(() => placeCamera(target.dir, target.dist));
    }
    return [fly(() => target, RESET_SECONDS)];
  }

  // ---- runner ------------------------------------------------------------
  function start(planFn) {
    busy = true;
    follow = null; // any new command ends a shipment follow
    // OrbitControls would clamp (and fight) the tween, so lift limits and input
    controls.enabled = false;
    applyClamps("free");
    setGlobeAutoRotate(false);
    queue = planFn();
    cur = null;
    emit();
  }

  function finish() {
    busy = false;
    cur = null;
    queue = [];
    setFade(0);
    applyClamps(mode);
    controls.enabled = true;
    setGlobeAutoRotate(mode === "globe");
    if (pending) {
      const next = pending;
      pending = null;
      start(next);
    } else {
      const done = idleResolvers;
      idleResolvers = [];
      done.forEach((r) => r());
    }
    emit();
  }

  function run(planFn) {
    // Commands that arrive mid-flight are not dropped: the latest one runs next
    if (busy) {
      pending = planFn;
      emit();
    } else {
      start(planFn);
    }
  }

  // Ease the camera direction toward the followed point (distance unchanged)
  function stepFollow(dt) {
    const p = follow();
    if (!p) {
      follow = null;
      return;
    }
    const dist = camera.position.length();
    followDir.copy(camera.position).normalize();
    followQ.setFromUnitVectors(followDir, latLngToVec3(p.lat, p.lng, 1));
    followQi.identity().slerp(followQ, 1 - Math.exp(-dt * 4));
    followDir.applyQuaternion(followQi);
    camera.position.copy(followDir).multiplyScalar(dist);
    camera.lookAt(controls.target);
  }

  function update(dt) {
    if (!busy) {
      if (follow) stepFollow(dt);
      return;
    }
    let budget = dt;
    for (;;) {
      if (!cur) {
        cur = queue.shift();
        if (!cur) return finish();
        cur.el = 0;
        cur.begin?.();
      }
      if (cur.dur > 0) {
        cur.el += budget;
        budget = 0;
        const k = Math.min(1, cur.el / cur.dur);
        cur.update(easeInOutCubic(k));
        if (k < 1) return;
      } else {
        cur.update(1);
      }
      cur = null;
    }
  }

  applyClamps("globe");

  return {
    state,
    update,
    setSites(list) {
      sites.clear();
      for (const s of list) {
        sites.set(s.id, {
          lat: s.lat,
          lng: s.lng,
          kind: s.kind || "warehouse",
          city: s.city || s.id,
        });
      }
    },
    setCities(list) {
      cities.clear();
      for (const c of list) cities.set(c.id, { lat: c.lat, lng: c.lng });
    },
    stopFollow() {
      follow = null;
    },
    goTo: (tg) => run(() => planGoTo(tg)),
    clearFocus: () => run(planHome),
    enter: (id) => run(() => planEnter(id)),
    enterCampus: (city) => run(() => planCampus(city)),
    faceSite: (id) => run(() => planFace(id)),
    // lat/lng, or a getter returning { lat, lng } to keep following
    faceLatLng: (a, b) =>
      run(() =>
        planFaceLatLng(
          typeof a === "function" ? a : () => ({ lat: a, lng: b }),
        ),
      ),
    goGlobe: () => run(planGlobe),
    resetView: () => run(planReset),
    // Resolves once no tween is running or queued
    whenIdle: () =>
      busy || pending
        ? new Promise((resolve) => idleResolvers.push(resolve))
        : Promise.resolve(),
    dispose() {
      controls.removeEventListener("start", onUserStart);
      follow = null;
      busy = false;
      pending = null;
      queue = [];
      cur = null;
      idleResolvers.forEach((r) => r());
      idleResolvers = [];
    },
  };
}
