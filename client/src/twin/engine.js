import {
  Material,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Texture,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { createCameraRig } from "./cameraRig.js";
import { createGlobe } from "./globe.js";
import { createLabels } from "./labels.js";
import { latLngToVec3 } from "./geo.js";
import { loadLandMask, sampleLandPoints } from "./landMask.js";
import { createShipmentLayer } from "./shipments.js";
import { createThemeBridge } from "./themeBridge.js";
import { createWarehouseScene } from "./warehouseScene.js";
import { createFactoryScene } from "./factoryScene.js";
import { createCampusScene } from "./campusScene.js";
import {
  createGovernor,
  createRenderPipeline,
  detectTier,
  tierConfig,
} from "./renderPipeline.js";

const LAND_URL = `${import.meta.env.BASE_URL}twin/land-110m.json`;
const QUALITY_MODES = ["auto", "high", "medium", "low"];
const CLICK_DRAG_PX = 5;
const HOVER_THROTTLE_MS = 30;
// Two clicks on the same building within this time enter it (a drag in
// between breaks the pair: only pointer-ups under CLICK_DRAG_PX count)
const DOUBLE_CLICK_MS = 380;

// DEV only: count live engines so route-cycling can prove nothing leaks
let liveEngines = 0;

// Everything here (renderer, scene, three.js objects) is deliberately kept
// out of Vue reactivity: the caller holds the returned handle in a plain
// variable. Throws if WebGL is unavailable.
export function createTwinEngine(
  host,
  {
    onSiteClick, // (cityId) a globe marker (one per city)
    onBuildingClick, // campus: (siteId) select a building
    onBuildingEnter, // campus: (siteId) double-click on a building
    onStateChange,
    onRackHover,
    onRackClick,
    onNodeHover, // factory: ({ id, x, y } | null), x/y relative to the canvas
    onNodeClick, // factory: (cell node id)
    onShipmentHover, // (id | null, x, y) with x/y relative to the canvas
    onShipmentClick, // (id)
    debugExtras, // DEV: { stream, feedCount, select, selected, hierarchy }
  } = {},
) {
  const reducedMotionQuery = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  );
  const reducedMotion = reducedMotionQuery.matches;

  const renderer = new WebGLRenderer({
    antialias: true,
    // Opaque canvas: the studio / space gradients are drawn inside the scene
    // (renderPipeline.js), independent of the app theme
    alpha: false,
    powerPreference: "high-performance",
  });
  const deviceDpr = window.devicePixelRatio || 1;
  renderer.setPixelRatio(1);
  const canvas = renderer.domElement;
  canvas.style.display = "block";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.touchAction = "none";
  host.appendChild(canvas);
  liveEngines++;

  const scene = new Scene();
  const camera = new PerspectiveCamera(40, 1, 0.1, 50);
  // Start looking at the Atlantic so London is visible; auto-rotate does the rest
  camera.position.copy(latLngToVec3(22, -20, 3.3));
  camera.lookAt(0, 0, 0);

  // The render pipeline owns tone mapping, backgrounds, lights, shadows, IBL
  // and the post-processing tiers
  const pipeline = createRenderPipeline({
    renderer,
    scene,
    camera,
    reducedMotion,
    // The composer could not run: the engine reports Low from now on
    onFallback: () => {
      fellBack = true;
    },
  });

  // Cross-fade overlay used to hide the globe/site scene swap. It sits inside
  // the host (below the HUD) and takes the colour of the scene background
  // (space for the globe, studio graphite for a site), not the app theme.
  const fadeEl = document.createElement("div");
  fadeEl.style.cssText = `position:absolute;inset:0;background:${pipeline.fadeColor("globe")};opacity:0;pointer-events:none;`;
  host.appendChild(fadeEl);

  const bridge = createThemeBridge();
  const labels = createLabels(camera);
  const raycaster = new Raycaster();
  const pointer = new Vector2();

  let globe = null;
  let rig = null;
  let shipments = null; // cargo layer, a child group of the globe
  let hoveredShipment = null;
  // Shipment data that arrived before the globe/layer existed (applied on
  // creation): id -> record, plus the last seeded list
  const pendingShipments = new Map();
  // The site scene of the entered site (built per entry, disposed on leaving),
  // by kind: a provider with the shared interface { group, update(now),
  // applyState(frame), applyBlock(block), pick(raycaster), find(id),
  // getFocus(id), highlight(id), hoverNode(id), applyTheme(), dispose(),
  // stats() }. Warehouse-only and factory-only extras are reached through
  // the two typed getters below.
  let siteScene = null;
  let siteKind = null; // 'warehouse' | 'factory' | 'campus'
  let siteSceneId = null; // the site id, or the city id for a campus
  const warehouse = () => (siteKind === "warehouse" ? siteScene : null);
  const factory = () => (siteKind === "factory" ? siteScene : null);
  const campus = () => (siteKind === "campus" ? siteScene : null);
  // The scenes that pick hierarchy nodes by hover (factory cells, buildings)
  const nodeScene = () =>
    siteKind === "factory" || siteKind === "campus" ? siteScene : null;
  // City data (one globe marker per city) and the site -> city map
  let cityList = []; // [{ id, name, lat, lng, caps, site_ids }]
  const siteCity = new Map();
  let selectedBuilding = null; // campus outline (a site id)
  let buildingStatus = {}; // siteId -> { down } (campus beacons)
  let lastClick = null; // { id, t } for the double-click on a building
  // siteId -> snapshot site of a factory (layout + live block), fetched lazily
  // by the view on entry; kept apart from the warehouse layouts
  const factorySites = new Map();
  let nodeLabelEls = new Map(); // factory label elements (id -> el), from the view
  let hoveredNode = null;
  const nodeIndex = new Map(); // hierarchy node id -> node (from /hierarchy)
  let selectedSiteId = null; // label priority
  let hoveredSiteId = null;
  const fpsTimes = []; // render timestamps of the last second, for the fps figure
  let hovered = null;
  let lastMove = 0;
  let disposed = false;
  // Pause control: the scene stops advancing, the camera stays interactive
  let paused = false;
  // siteId -> [{ id, mode, endAt }] of shipments loading at that factory (fed by
  // useTwin when the set changes; the entered factory's pad props follow it)
  let padLoading = {};
  let pinnedPads = false; // DEV: injectPadLoading() pins its fake set
  let perfLog = null; // DEV: per-frame timings while __twin.perf() records
  const layouts = new Map(); // siteId -> snapshot site (with layout)
  const v3 = new Vector3();
  let pendingSites = null;
  let labelEls = new Map();
  let width = 1;
  let height = 1;
  let last = 0;
  let clock = 0;
  const abort = new AbortController();

  const resize = () => {
    width = Math.max(1, host.clientWidth);
    height = Math.max(1, host.clientHeight);
    renderer.setSize(width, height, false);
    pipeline.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    globe?.setPixelScale(renderer.domElement.height);
  };
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(host);

  // One marker per city: sites that share a city collapse into one entry. A
  // city holding any factory gets the factory marker. Without city data (the
  // fetch failed) every site stays its own marker.
  const markerList = () => {
    const sites = pendingSites?.sites || [];
    if (!cityList.length) return sites;
    return cityList.map((c) => {
      const members = sites.filter((s) => (s.city || s.id) === c.id);
      return {
        id: c.id,
        name: c.name,
        lat: c.lat,
        lng: c.lng,
        kind: members.some((s) => s.kind === "factory")
          ? "factory"
          : "warehouse",
      };
    });
  };
  const applySites = () => {
    if (!globe || !pendingSites) return;
    const markers = markerList();
    globe.setSites(markers);
    const items = [];
    for (const site of markers) {
      const el = labelEls.get(site.id);
      const anchor = globe.anchors.get(site.id);
      if (el && anchor) {
        items.push({ id: site.id, el, anchor, kind: site.kind || "warehouse" });
      }
    }
    labels.setItems(items);
  };

  const tick = (now) => {
    if (disposed || !globe) return;
    const cpuStart = perfLog ? performance.now() : 0;
    const frameMs = last ? now - last : 16;
    const dt = Math.min(frameMs / 1000, 0.1);
    last = now;
    clock += dt;

    // Auto quality: step down when the GPU (or software GL) cannot keep up,
    // and back up (to the detected ceiling) once it has had room for a while.
    // Inert after a manual choice.
    governor.sample(frameMs, now, tier, cap, mode === "auto" && !switching);

    fpsTimes.push(now);
    while (fpsTimes.length && now - fpsTimes[0] > 1000) fpsTimes.shift();

    rig.update(dt);
    if (paused) {
      // Frozen: no vehicles, people, arms, pulses or auto-rotation, but the
      // camera (damping, drags, zoom) keeps working
      globe.controls.update(dt);
    } else {
      globe.update(dt, clock);
      // The vehicles are for the globe/region views only: nothing to do while
      // the camera is inside a site scene (the layer is hidden with the globe)
      if (globe.group.visible) shipments.update(dt, camera);
      // Same clock as the state frames (performance.now), see applyState()
      siteScene?.update(performance.now());
    }
    pipeline.render(dt, now, paused);
    labels.update(width, height);
    if (perfLog) perfLog.push([frameMs, performance.now() - cpuStart]);
  };

  const emptyState = () => ({
    mode: "globe",
    siteId: null,
    cityId: null,
    siteKind: null,
    focusId: null,
    tweening: false,
  });

  // ---- quality tiers ---------------------------------------------------------------
  // mode: the user's choice (auto | high | medium | low); tier: what renders
  // now; cap: the highest tier auto may use (the detected one)
  let mode = "auto";
  let tier = "low";
  let cap = detectTier(renderer, reducedMotion);
  let switching = false;
  let fellBack = false;
  let userChoseQuality = false;
  const governor = createGovernor({
    onChange: (next) => {
      applyTier(next);
    },
  });

  // Applies a tier: DPR and globe density here, composer / shadows / decals in
  // the pipeline. Safe to call repeatedly; the newest call wins.
  async function applyTier(target) {
    switching = true;
    try {
      const got = await pipeline.setTier(target);
      if (disposed) return;
      tier = got;
      if (got !== target && target !== "low") cap = got; // composer failed
      const cfg = tierConfig(got);
      renderer.setPixelRatio(Math.min(deviceDpr, cfg.dpr));
      globe?.setDensity(cfg.density);
      shipments?.setTier(got);
      resize();
    } finally {
      switching = false;
      governor.reset(performance.now());
    }
  }

  const start = () => {
    last = 0; // avoid counting the hidden period as one huge slow frame
    governor.reset(performance.now());
    renderer.setAnimationLoop(tick);
  };
  const stop = () => renderer.setAnimationLoop(null);

  // Pause rendering while the tab is hidden
  const onVisibility = () => {
    if (disposed) return;
    if (document.hidden) stop();
    else if (globe) start();
  };
  document.addEventListener("visibilitychange", onVisibility);

  // Context loss: stop drawing and allow restoration (preventDefault is what
  // tells the browser we can handle it). three.js re-uploads resources itself.
  const onContextLost = (e) => {
    e.preventDefault();
    stop();
  };
  const onContextRestored = () => {
    if (!disposed && globe && !document.hidden) start();
  };
  canvas.addEventListener("webglcontextlost", onContextLost);
  canvas.addEventListener("webglcontextrestored", onContextRestored);

  // Scene swap, called by the rig at the midpoint of the fade. The globe group
  // stays built (only hidden); the site scene is rebuilt per entry.
  function swapScene(to, siteId) {
    lastClick = null;
    setHover(null);
    setNodeHover(null);
    setShipmentHover(null);
    shipments?.setActive(to === "region");
    siteScene?.dispose();
    siteScene = null;
    siteKind = null;
    siteSceneId = null;
    if (to === "campus") {
      siteScene = buildCampus(siteId);
      siteKind = "campus";
      siteSceneId = siteId;
      if (paused) siteScene.update(performance.now());
      scene.add(siteScene.group);
      globe.group.visible = false;
      pipeline.enterSite(siteScene);
      fadeEl.style.background = pipeline.fadeColor("site");
      labels.clear();
      applyNodeLabels();
      // ~300 m across: a wider clip range than a floor
      camera.near = 1;
      camera.far = 1200;
    } else if (to === "site") {
      const factorySite = factorySites.get(siteId);
      if (factorySite) {
        siteScene = createFactoryScene({ site: factorySite, bridge });
        siteKind = "factory";
      } else {
        siteScene = createWarehouseScene({
          layout: layouts.get(siteId)?.layout,
          // hierarchy nodes of this site (their `local` rects drive focus/outline)
          nodes: [...nodeIndex.values()].filter((n) => n.site_id === siteId),
          bridge,
        });
        siteKind = "warehouse";
        seedWarehouse(layouts.get(siteId));
      }
      siteSceneId = siteId;
      // Props of shipments already loading appear in place (no slide-in)
      if (siteKind === "factory")
        siteScene.setPadLoading(padLoading[siteId] || [], false);
      // A frozen view still needs one pass to place people and vehicles
      if (paused) siteScene.update(performance.now());
      scene.add(siteScene.group);
      globe.group.visible = false;
      // Studio lights, shadow fit, background and quality of the site
      pipeline.enterSite(siteScene);
      fadeEl.style.background = pipeline.fadeColor("site");
      labels.clear();
      applyNodeLabels();
      // Metre-scale scene: widen the clip range
      camera.near = 0.5;
      camera.far = 400;
    } else {
      globe.group.visible = true;
      pipeline.enterGlobe();
      fadeEl.style.background = pipeline.fadeColor("globe");
      if (paused) shipments?.update(0, camera);
      camera.near = 0.1;
      camera.far = 50;
      applySites();
    }
    camera.updateProjectionMatrix();
  }

  // Factory floor labels (areas, lines, cells, quay/apron): the elements are
  // rendered by the view; the scene supplies anchors and level of detail.
  function applyNodeLabels() {
    const f = nodeScene();
    if (!f) return;
    const items = [];
    for (const n of f.labelNodes()) {
      const el = nodeLabelEls.get(n.id);
      if (el) items.push({ ...n, el, flat: true });
    }
    labels.setItems(items);
  }

  // The campus of a city: its buildings sized by their content, the quay and
  // apron from the city's capabilities, the pad props of the loading shipments
  function buildCampus(cityId) {
    const city = cityList.find((c) => c.id === cityId) || {
      id: cityId,
      caps: {},
      site_ids: [...siteCity].filter(([, c]) => c === cityId).map(([s]) => s),
    };
    const sites = new Map((pendingSites?.sites || []).map((s) => [s.id, s]));
    const buildings = city.site_ids.map((id) => {
      const kind = sites.get(id)?.kind === "factory" ? "factory" : "warehouse";
      const nodes = [...nodeIndex.values()].filter((n) => n.site_id === id);
      const lay = (kind === "factory" ? factorySites.get(id) : layouts.get(id))
        ?.layout;
      const b = {
        id,
        kind,
        cells:
          nodes.filter((n) => n.level === "cell").length || lay?.cells?.length,
        lines: nodes.filter((n) => n.level === "line").length,
        docks: lay?.docks?.length || undefined,
      };
      // A warehouse is as big as its racks and docks plus the aisle margins
      if (kind === "warehouse" && lay?.racks?.length) {
        const xs = lay.racks.map((r) => r.x);
        const zs = lay.racks.map((r) => r.z);
        b.w = Math.round(Math.max(...xs) - Math.min(...xs) + 8 + 10);
        b.d = Math.round(Math.max(...zs) - Math.min(...zs) + 6 + 10);
      }
      return b;
    });
    const s = createCampusScene({ city, buildings, bridge });
    s.setStatus(buildingStatus);
    s.highlight(selectedBuilding);
    s.setPadLoading(campusPadLoading(city), false);
    return s;
  }
  // Loading shipments of every plant of the city (a pad is shared)
  function campusPadLoading(city) {
    const c = city || cityList.find((x) => x.id === siteSceneId);
    return (c?.site_ids || []).flatMap((id) => padLoading[id] || []);
  }

  // Initial live state from the snapshot (first frame / after a resync), so
  // the floor is populated before the next state frame arrives
  function seedWarehouse(site) {
    const wh = warehouse();
    if (!wh || !site) return;
    const now = performance.now();
    wh.applyRacks(
      (site.layout?.racks || [])
        .filter((r) => r.kind === "sku")
        .map((r) => [r.id, r.qty_live, r.status]),
      now,
      false, // no flash: nothing "just changed"
    );
    wh.applyState(
      {
        v: (site.vehicles || []).map((v) => [v.id, v.x, v.z, v.heading]),
        k: (site.trucks || []).map((t) => [t.id, t.dock_id, t.phase]),
      },
      now,
    );
  }

  const inSite = () => !!siteScene && rig.state().mode === "site";
  const inCampus = () => !!siteScene && rig.state().mode === "campus";

  // Picking: a click counts only if the pointer moved < 5 px (otherwise it was
  // a drag-rotate). The sea sphere is raycast too so markers on the far side
  // of the globe cannot be hit through it.
  let down = null;
  const setRay = (clientX, clientY) => {
    const rect = canvas.getBoundingClientRect();
    pointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(pointer, camera);
  };
  const pick = (clientX, clientY) => {
    if (!globe) return null;
    setRay(clientX, clientY);
    const hits = raycaster.intersectObjects([...globe.hitTargets, globe.sea]);
    const first = hits[0]?.object;
    return first && first !== globe.sea ? first.userData.siteId : null;
  };
  const pickRackAt = (clientX, clientY) => {
    if (!siteScene) return null;
    setRay(clientX, clientY);
    return siteScene.pick(raycaster);
  };

  // Hover state for racks; shared by real pointer moves and the debug hook
  function setHover(rack, clientX = 0, clientY = 0) {
    if (rack !== hovered) {
      warehouse()?.hoverRack(rack);
      hovered = rack;
      canvas.style.cursor = rack ? "pointer" : "grab";
    }
    if (!onRackHover) return;
    if (!rack) return onRackHover(null);
    const rect = canvas.getBoundingClientRect();
    onRackHover({ rack, x: clientX - rect.left, y: clientY - rect.top });
  }
  // Hover state for factory cells (node id); same shape as the rack hover
  function setNodeHover(id, clientX = 0, clientY = 0) {
    if (id !== hoveredNode) {
      nodeScene()?.hoverNode(id);
      hoveredNode = id;
      canvas.style.cursor = id ? "pointer" : "grab";
    }
    if (!onNodeHover) return;
    if (!id) return onNodeHover(null);
    const rect = canvas.getBoundingClientRect();
    onNodeHover({ id, x: clientX - rect.left, y: clientY - rect.top });
  }
  // Shipment hover (globe/region views). Shared by pointer moves and the hook.
  function setShipmentHover(id, clientX = 0, clientY = 0) {
    if (id !== hoveredShipment) {
      hoveredShipment = id;
      shipments?.hover(id);
    }
    if (!onShipmentHover) return;
    if (!id) return onShipmentHover(null, 0, 0);
    const rect = canvas.getBoundingClientRect();
    onShipmentHover(id, clientX - rect.left, clientY - rect.top);
  }
  const pickShipmentAt = (clientX, clientY) =>
    shipments?.pick(clientX, clientY, camera, canvas.getBoundingClientRect()) ||
    null;
  // Same code path for a real click and the debug pickRack()
  function clickRack(rack) {
    if (rack && onRackClick) onRackClick(rack);
  }

  const onPointerDown = (e) => {
    down = { x: e.clientX, y: e.clientY };
    setHover(null);
    setNodeHover(null);
    setShipmentHover(null);
  };
  const onPointerUp = (e) => {
    if (!down) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved >= CLICK_DRAG_PX) {
      lastClick = null; // a drag between two clicks breaks the double-click
      return;
    }
    const s = rig?.state();
    if (!s || s.tweening) return;
    if (inCampus()) {
      const hit = pickRackAt(e.clientX, e.clientY);
      const now = performance.now();
      // A second click on the same building within the window enters it;
      // anything else (empty ground, another building) restarts the pair
      if (
        hit &&
        lastClick &&
        lastClick.id === hit &&
        now - lastClick.t < DOUBLE_CLICK_MS
      ) {
        lastClick = null;
        onBuildingEnter?.(hit);
      } else {
        lastClick = hit ? { id: hit, t: now } : null;
        if (hit) onBuildingClick?.(hit);
      }
      return;
    }
    if (inSite()) {
      const hit = pickRackAt(e.clientX, e.clientY);
      if (siteKind === "factory") {
        if (hit && onNodeClick) onNodeClick(hit);
      } else clickRack(hit);
      return;
    }
    // Vehicles sit above the markers: they win when both are under the pointer
    const ship = pickShipmentAt(e.clientX, e.clientY);
    if (ship) {
      onShipmentClick?.(ship);
      return;
    }
    const id = pick(e.clientX, e.clientY);
    if (id && onSiteClick) onSiteClick(id);
  };
  const onPointerMove = (e) => {
    if (e.buttons || !rig) return;
    const s = rig.state();
    if (s.tweening) return;
    if (inSite() || inCampus()) {
      const now = performance.now();
      if (now - lastMove < HOVER_THROTTLE_MS) return;
      lastMove = now;
      const hit = pickRackAt(e.clientX, e.clientY);
      if (siteKind === "factory" || siteKind === "campus")
        setNodeHover(hit, e.clientX, e.clientY);
      else setHover(hit, e.clientX, e.clientY);
      return;
    }
    const now = performance.now();
    if (now - lastMove >= HOVER_THROTTLE_MS) {
      lastMove = now;
      const ship = pickShipmentAt(e.clientX, e.clientY);
      // Keep reporting while over a vehicle so the tooltip follows the pointer
      if (ship || hoveredShipment) setShipmentHover(ship, e.clientX, e.clientY);
    }
    const siteHit = pick(e.clientX, e.clientY);
    canvas.style.cursor = siteHit || hoveredShipment ? "pointer" : "grab";
    if (siteHit !== hoveredSiteId) {
      hoveredSiteId = siteHit;
      labels.setPriority(
        siteCity.get(selectedSiteId) || selectedSiteId,
        hoveredSiteId,
      );
    }
  };
  const onPointerLeave = () => {
    setHover(null);
    setNodeHover(null);
    setShipmentHover(null);
    if (hoveredSiteId) {
      hoveredSiteId = null;
      labels.setPriority(siteCity.get(selectedSiteId) || selectedSiteId, null);
    }
  };
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerleave", onPointerLeave);

  // Async: fetch the land mask, then build the globe and start the loop
  const ready = loadLandMask(LAND_URL, abort.signal).then((mask) => {
    if (disposed) return;
    const landPositions = sampleLandPoints(mask, 12000);
    globe = createGlobe({
      camera,
      domElement: canvas,
      bridge,
      landPositions,
      reducedMotion,
    });
    scene.add(globe.group);
    shipments = createShipmentLayer({ bridge });
    globe.group.add(shipments.group);
    shipments.setTier(tier);
    if (pendingShipments.size)
      shipments.setShipments([...pendingShipments.values()]);
    rig = createCameraRig({
      camera,
      controls: globe.controls,
      setGlobeAutoRotate: globe.setAutoRotate,
      fadeEl,
      reducedMotion,
      onSwap: swapScene,
      getFocus: (id) => siteScene?.getFocus(id) || null,
      onFocus: (id) => siteScene?.highlight(id),
      onChange: (s) => onStateChange?.(s),
    });
    if (pendingSites) rig.setSites(pendingSites.sites);
    if (cityList.length) rig.setCities(cityList);
    globe.setDensity(tierConfig(tier).density);
    pipeline.enterGlobe();
    resize();
    // Only the cell-state colours follow the theme now; scenes re-tint them
    bridge.onChange(() => {
      globe?.applyTheme();
      shipments?.applyTheme();
      siteScene?.applyTheme(); // re-tints instance colours too
    });
    applySites();
    if (!document.hidden) start();
  });

  resize();

  function setSites(sites, els) {
    pendingSites = { sites };
    siteCity.clear();
    for (const s of sites) siteCity.set(s.id, s.city || s.id);
    rig?.setSites(sites);
    labelEls = els || new Map();
    applySites();
  }

  // Camera commands wait for the globe so early calls (e.g. a preselected
  // Warehouse filter) are not lost.
  // Once the globe exists the command runs synchronously, so callers (and the
  // debug hook's whenIdle) observe the tween starting immediately.
  const afterReady = (fn) => {
    if (rig) {
      if (!disposed) fn();
      return;
    }
    ready.then(
      () => {
        if (!disposed && rig) fn();
      },
      () => {}, // load failure is already reported by the caller of `ready`
    );
  };

  function dispose() {
    if (disposed) return;
    disposed = true;
    rig?.dispose();
    siteScene?.dispose();
    siteScene = null;
    fadeEl.remove();
    abort.abort();
    stop();
    resizeObserver.disconnect();
    document.removeEventListener("visibilitychange", onVisibility);
    canvas.removeEventListener("webglcontextlost", onContextLost);
    canvas.removeEventListener("webglcontextrestored", onContextRestored);
    canvas.removeEventListener("pointerdown", onPointerDown);
    canvas.removeEventListener("pointerup", onPointerUp);
    canvas.removeEventListener("pointermove", onPointerMove);
    canvas.removeEventListener("pointerleave", onPointerLeave);
    bridge.dispose();
    labels.clear();
    shipments?.dispose();
    shipments = null;
    globe?.dispose();
    // Composer, passes, PMREM target, shadow maps and the background meshes
    pipeline.dispose();
    scene.traverse((obj) => {
      obj.geometry?.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!(m instanceof Material)) continue;
        // Free any textures referenced by material fields or uniforms
        for (const v of Object.values(m)) if (v instanceof Texture) v.dispose();
        if (m.uniforms) {
          for (const u of Object.values(m.uniforms)) {
            if (u.value instanceof Texture) u.value.dispose();
          }
        }
        m.dispose();
      }
    });
    scene.clear();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
    liveEngines--;
    if (import.meta.env.DEV && window.__twin === debugApi) delete window.__twin;
  }

  // DEV-only debug hook for browser verification
  const debugApi = {
    // Renders once, then samples the drawing buffer in the same task (before
    // the browser clears it) to prove the canvas is not blank. The canvas is
    // opaque now, so the in-scene background is hidden over a black clear: a
    // pixel counts as "scene" when any channel is above zero.
    snapshot() {
      if (!globe) return { ready: false };
      globe.update(0, clock);
      const gl = renderer.getContext();
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      const px = new Uint8Array(w * h * 4);
      pipeline.withoutBackground(() => {
        pipeline.render(0, performance.now(), true);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      });
      let covered = 0;
      let sampled = 0;
      const colors = new Set();
      const stride = 3;
      for (let y = 0; y < h; y += stride) {
        for (let x = 0; x < w; x += stride) {
          const i = (y * w + x) * 4;
          sampled++;
          if (px[i] | px[i + 1] | px[i + 2]) {
            covered++;
            colors.add(
              ((px[i] >> 4) << 8) | ((px[i + 1] >> 4) << 4) | (px[i + 2] >> 4),
            );
          }
        }
      }
      return {
        ready: true,
        theme: bridge.theme,
        width: w,
        height: h,
        nonBackgroundFraction: +(covered / sampled).toFixed(4),
        distinctColors: colors.size,
        tier,
        landPoints: globe.landCount,
        markers: globe.hitTargets.length,
      };
    },
    // Mean colour of the 5x5 pixels at a fractional canvas position (0..1,
    // y down), from the last drawn frame; for background / theme comparisons.
    // Renders one frame in the same task so the buffer is readable.
    pixel(fx, fy) {
      const gl = renderer.getContext();
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      pipeline.render(0, performance.now(), true);
      const x = Math.min(w - 5, Math.max(0, Math.round(fx * w) - 2));
      const y = Math.min(h - 5, Math.max(0, Math.round((1 - fy) * h) - 2));
      const px = new Uint8Array(5 * 5 * 4);
      gl.readPixels(x, y, 5, 5, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const sum = [0, 0, 0];
      for (let i = 0; i < 25; i++)
        for (let c = 0; c < 3; c++) sum[c] += px[i * 4 + c];
      return sum.map((v) => Math.round(v / 25));
    },
    // Synchronous throughput of the current tier, NOT limited by vsync: renders
    // `n` frames back to back and waits for the GPU with a 1-pixel readback.
    // `shadows: true` refreshes the shadow map on every frame (the worst case;
    // normally it refreshes at 20 / 10 Hz). Returns ms per frame (CPU + GPU).
    bench(n = 60, shadows = false) {
      const gl = renderer.getContext();
      const px = new Uint8Array(4);
      pipeline.render(0, performance.now(), true); // warm up (compiles)
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      for (let i = 0; i < n; i++) {
        if (shadows) pipeline.requestShadowUpdate();
        pipeline.render(0.016, performance.now(), false);
      }
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return +((performance.now() - t0) / n).toFixed(2);
    },
    // DEV: feed `n` synthetic frames of `ms` each to the auto-quality governor
    // (the real wiring: it may call applyTier), starting at `t` (ms).
    simulateFrames(n, ms, t = performance.now()) {
      for (let i = 0; i < n; i++) {
        t += ms;
        governor.sample(ms, t, tier, cap, mode === "auto" && !switching);
      }
      return { mode, tier };
    },
    // Set / read the render quality. quality() -> {mode, tier}; quality('high')
    // chooses a tier manually, quality('auto') hands control back.
    async quality(next) {
      if (next) await api.setQuality(next);
      return api.getQuality();
    },
    // Client coordinates of a marker / rack, so tests can use a real mouse
    markerScreen(siteId) {
      // Markers are per city: a site id resolves to its city's marker
      const city = siteCity.get(siteId) || siteId;
      const hit = globe?.hitTargets.find((h) => h.userData.siteId === city);
      if (!hit) return null;
      globe.group.updateWorldMatrix(true, true);
      camera.updateMatrixWorld();
      hit.getWorldPosition(v3);
      // facing: marker is on the camera-side hemisphere (clickable)
      const facing = v3.dot(camera.position) > 1;
      return { ...toClient(v3), facing };
    },
    rackScreen(idOrSku) {
      const wh = warehouse();
      const rack = wh?.find(idOrSku);
      if (!rack) return null;
      wh.group.updateWorldMatrix(true, true);
      camera.updateMatrixWorld();
      return toClient(wh.rackPosition(rack, v3));
    },
    // Client coordinates of a factory cell (a point on its machine body), so
    // a real mouse can hover/click it
    nodeScreen(nodeId) {
      const f = factory();
      if (!f || !f.nodePosition(nodeId, v3)) return null;
      f.group.updateWorldMatrix(true, true);
      camera.updateMatrixWorld();
      return toClient(v3);
    },
    // Same path as the UI (sets the selection too when the view provides it)
    async goToNode(id) {
      // The view's select() may first fetch a factory floor: wait for it
      if (debugExtras?.select) await debugExtras.select(id);
      else api.goToNode(id);
      return rig.whenIdle();
    },
    selected: () => debugExtras?.selected?.() ?? null,
    // DEV: canvas rect, its share of the window and the open panels (view hook)
    layout: () => debugExtras?.layout?.() ?? null,
    selectedShipment: () => debugExtras?.selectedShipment?.() ?? null,
    hierarchy: () => debugExtras?.hierarchy?.() ?? null,
    // "Go to this site": open its city campus, then select the building (the
    // floor is entered with enterBuilding)
    async flyTo(siteId) {
      const city = siteCity.get(siteId) || siteId;
      // The view's handlers are async (a floor may be fetched first): wait
      // for them before waiting for the camera
      if (onSiteClick) await onSiteClick(city);
      else api.enterCampus(city);
      await rig.whenIdle();
      if (onBuildingClick) await onBuildingClick(siteId);
      return rig.whenIdle();
    },
    // Same path as a double-click on the building (campus) or the Enter key
    async enterBuilding(siteId) {
      if (onBuildingEnter) await onBuildingEnter(siteId);
      else api.enter(siteId);
      return rig.whenIdle();
    },
    // Same path as a click on the city's globe marker
    async flyToCity(cityId) {
      if (onSiteClick) await onSiteClick(cityId);
      else api.enterCampus(cityId);
      return rig.whenIdle();
    },
    // Client coordinates of a campus building (a point on its south face)
    buildingScreen(siteId) {
      const c = campus();
      if (!c || !c.nodePosition(siteId, v3)) return null;
      c.group.updateWorldMatrix(true, true);
      camera.updateMatrixWorld();
      return toClient(v3);
    },
    // Campus facts: buildings, draw calls, pad props
    campus() {
      const c = campus();
      return c
        ? {
            cityId: siteSceneId,
            ...c.stats(),
            buildingIds: c.buildings.map((b) => b.id),
          }
        : null;
    },
    back() {
      api.goGlobe();
      return rig.whenIdle();
    },
    paused: () => paused,
    state: () => rig?.state() || emptyState(),
    // DEV: frame a pad ('berth' | 'apron') of the entered factory
    focusPad(kind) {
      if (!siteSceneId) return;
      return api.focusPad(kind);
    },
    // DEV: put fake loading shipments on the entered factory's pads
    injectPadLoading(list) {
      const now = performance.now();
      pinnedPads = false;
      if (!list) return; // unpinned: the next real change takes over again
      api.setPadLoading(
        siteSceneId
          ? {
              [siteSceneId]: (list || []).map((x) => ({
                ...x,
                endAt: x.endAt ?? now + (x.ms ?? 60000),
              })),
            }
          : {},
      );
      pinnedPads = true;
    },
    // DEV: `n` synthetic active shipments through the real frame path
    // (applyShipmentFrame -> shipments.applyFrame); 0 removes them again
    injectShipments(n = 24) {
      shipments?.debugClear("dbg-");
      const pts = [
        [37.77, -122.42],
        [51.5, -0.12],
        [35.68, 139.69],
        [22.54, 114.06],
        [51.11, 17.04],
        [32.5, -117.04],
      ];
      const modes = ["plane", "ship", "truck"];
      const sn = [];
      for (let i = 0; i < n; i++) {
        const a = pts[i % 6];
        const b = pts[(i + 1 + (i % 4)) % 6];
        sn.push({
          id: `dbg-${i}`,
          mode: modes[i % 3],
          status: "in_transit",
          urgency: i % 4 === 0 ? "high" : "normal",
          progress: 0.05 + (i / Math.max(1, n)) * 0.85,
          duration: 100000, // effectively frozen in place for the measurement
          route: [a, [(a[0] + b[0]) / 2 + 8, (a[1] + b[1]) / 2], b],
        });
      }
      api.applyShipmentFrame(null, sn);
      return shipments?.count() ?? 0;
    },
    // DEV: frame timings over `ms`: interval between frames and the CPU time
    // of one tick (update + render submit), plus the draw calls of the last frame
    perf(ms = 3000) {
      perfLog = [];
      return new Promise((resolve) =>
        setTimeout(() => {
          const log = perfLog;
          perfLog = null;
          const stat = (i) => {
            const v = log.map((x) => x[i]).sort((a, b) => a - b);
            const avg = v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
            return {
              avg: +avg.toFixed(2),
              p95: +(v[Math.floor(v.length * 0.95)] ?? 0).toFixed(2),
            };
          };
          const { render } = renderer.info;
          resolve({
            frames: log.length,
            interval: stat(0),
            cpu: stat(1),
            calls: render.calls,
            triangles: render.triangles,
            tier,
            mode,
          });
        }, ms),
      );
    },
    // Camera pose (metres in site scenes) for framing checks
    camera: () => ({
      pos: camera.position.toArray().map((v) => +v.toFixed(2)),
      dist: +camera.position.length().toFixed(2),
      target: globe?.controls.target.toArray().map((v) => +v.toFixed(2)),
      aspect: +camera.aspect.toFixed(3),
    }),
    // DEV: put the camera at `pos` looking at `target` (metres), for
    // repeatable screenshots; the orbit controls keep working from there
    setCamera(pos, target) {
      if (!globe) return false;
      globe.controls.target.set(...target);
      camera.position.set(...pos);
      camera.lookAt(globe.controls.target);
      globe.controls.update(0);
      return true;
    },
    // DEV: feed rack stock changes ([[rackId, qty, status]]) through the same
    // call the live frames use (re-stocks the pallets, lights the tag, flashes)
    injectRacks(list) {
      warehouse()?.applyRacks(list);
      return !!warehouse();
    },
    pickRack(idOrSku) {
      const rack = warehouse()?.find(idOrSku);
      if (!rack) return false;
      clickRack(rack);
      return true;
    },
    hoverRack(idOrSku) {
      if (idOrSku == null) return setHover(null);
      const rack = warehouse()?.find(idOrSku);
      if (!rack) return false;
      const p = debugApi.rackScreen(idOrSku);
      setHover(rack, p.x, p.y);
      return true;
    },
    shipments: () => shipments?.debugList() || [],
    shipmentScreen: (id) =>
      shipments?.screenOf(id, camera, canvas.getBoundingClientRect()) || null,
    racks: () => warehouse()?.stats() || null,
    vehicles: () => warehouse()?.debugVehicles() || [],
    trucks: () => warehouse()?.debugTrucks() || [],
    // Factory floor facts: layout counts, instance counts, lamp colours
    factory() {
      const f = factory();
      if (!f) return null;
      return {
        siteId: siteSceneId,
        ...f.stats(),
        ...f.liveStats(),
        lamps: f.debugLamps(),
      };
    },
    // Dock fleet (factory floor or campus): visits, trucks, shuttles, pallets;
    // dockCall("inbound" | "outbound" | bay id) forces a visit now
    dock: () => siteScene?.dockDebug?.() ?? null,
    dockCall: (what) => siteScene?.dockCall?.(what),
    dockSeek: (id, seconds) => siteScene?.dockSeek?.(id, seconds),
    dockPallet: () => siteScene?.queuePallet?.() ?? null,
    // Feed a synthetic `fac` frame for one factory through the real code path
    // (useTwin's store, then the entered scene): e.g. force a cell down
    injectFactoryFrame: (siteId, fac) =>
      debugExtras?.injectFactoryFrame?.(siteId, fac),
    stream: () => ({
      ...(debugExtras?.stream?.() || {}),
      fps: fpsTimes.length,
    }),
    feedCount: () => debugExtras?.feedCount?.() ?? 0,
    info() {
      const { memory, render } = renderer.info;
      return {
        warehouse: siteKind === "warehouse",
        factory: siteKind === "factory",
        campus: siteKind === "campus",
        sceneChildren: scene.children.length,
        geometries: memory.geometries,
        textures: memory.textures,
        calls: render.calls,
        // Whole frame: shadow pass, gbuffer, bloom and output included (the
        // counters are reset once per frame, not per render() call)
        drawCalls: render.calls,
        triangles: render.triangles,
        points: render.points,
        tier,
        mode,
        passes: pipeline.passes,
        pipeline: pipeline.info(),
        liveEngines,
        // Cargo layer: 3 instanced meshes + 1 lane LineSegments + a ring
        shipmentMeshes: shipments ? 3 : 0, // drawn per frame (near or far level)
        shipmentLanes: shipments ? 1 : 0,
        shipments: shipments?.count() ?? 0,
        // Live layer (vehicles, trucks, workers, lamps): one instanced mesh per
        // prototype in the warehouse group
        liveMeshes: warehouse()?.stats().liveMeshes ?? 0,
        // Factory floor draw calls (floor, grid, walls, plates, pads, docks,
        // machines, lamps, conveyors, items, 3 arms, workers x2, AGVs,
        // beacons, technician links, + outline)
        factoryMeshes: factory()?.stats().drawCalls ?? 0,
        // Campus scene meshes (yard, statics, trees, lamps, beacons, proxy,
        // outlines, AO decals, pad props)
        campusMeshes: campus()?.stats().drawCalls ?? 0,
      };
    },
  };
  if (import.meta.env.DEV) window.__twin = debugApi;

  function toClient(world) {
    const p = world.clone().project(camera);
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + (p.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-p.y * 0.5 + 0.5) * rect.height,
      inView: p.z < 1 && Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1,
    };
  }

  const api = {
    ready,
    setSites,
    setLayouts(map) {
      layouts.clear();
      for (const [id, site] of map) layouts.set(id, site);
      // Resync while inside a warehouse: re-seed from the fresh snapshot
      if (warehouse() && siteSceneId) seedWarehouse(layouts.get(siteSceneId));
    },
    // Live state frame ({sites:{id:{v,k,r}}, fac:{id:{v,c,l}}}); only the
    // entered site is applied (the other factories are tracked by useTwin)
    applyState(frame) {
      if (!siteSceneId) return;
      const now = performance.now();
      // Paused: positions (v, k) are dropped, they are stale on resume anyway
      // and the next frame (4/s) brings the live ones; discrete changes
      // (cell states c, rack stock r) still apply so the colours stay true.
      if (siteKind === "factory") {
        const part = frame?.fac?.[siteSceneId];
        siteScene.applyState(paused && part ? { c: part.c } : part, now);
      } else {
        const part = frame?.sites?.[siteSceneId];
        warehouse()?.applyState(paused && part ? { r: part.r } : part, now);
      }
    },
    // Pause / resume the motion of the scene (the stream keeps running)
    setPaused(on) {
      on = !!on;
      if (on === paused) return;
      paused = on;
      globe?.setMotionPaused(on);
      if (!on) last = 0; // the paused gap must not count as one slow frame
    },
    // Loading shipments per origin factory: { siteId: [{ id, mode, endAt }] }
    setPadLoading(map) {
      if (pinnedPads) return; // DEV: a synthetic set is being inspected
      padLoading = map || {};
      if (siteKind === "factory")
        siteScene.setPadLoading(padLoading[siteSceneId] || [], true);
      // A campus shows the pad props of every plant of its city
      else if (siteKind === "campus")
        siteScene.setPadLoading(campusPadLoading(), true);
    },
    // Cargo shipments. setShipments seeds/resyncs the active list (snapshot);
    // applyShipmentFrame takes the `sh` / `sn` parts of a state frame.
    setShipments(list) {
      pendingShipments.clear();
      for (const s of list || []) pendingShipments.set(s.id, s);
      shipments?.setShipments(list);
    },
    applyShipmentFrame(sh, sn) {
      if (shipments) return shipments.applyFrame(sh, sn);
      // Before the layer exists keep only the new records (they carry the
      // route); the snapshot seed or the next frames bring the rest
      for (const s of sn || []) pendingShipments.set(s.id, s);
    },
    selectShipment(id) {
      shipments?.select(id);
      if (!id) rig?.stopFollow(); // deselecting ends the camera follow
    },
    // Select, then face the shipment's CURRENT position and keep following it
    // until the user drags
    focusShipment(id) {
      shipments?.select(id);
      afterReady(() => {
        if (!shipments?.has(id)) return;
        rig.faceLatLng(() => shipments?.latLngOf(id) || null);
      });
    },
    // A live feed event: a finished pallet of the entered factory is queued for
    // the next outbound dock truck (the factory stream carries no truck data)
    noteEvent(ev) {
      if (
        siteKind === "factory" &&
        ev?.site === siteSceneId &&
        ev.type === "production.pallet_ready"
      )
        siteScene.queuePallet?.();
    },
    // Marker pulse on the globe when an event for a site arrives
    pulseSite(id, alert = false) {
      globe?.pulse(siteCity.get(id) || id, alert); // the marker is the city's
    },
    // One marker per city: [{ id, name, lat, lng, caps, site_ids }]
    setCities(list) {
      cityList = list || [];
      rig?.setCities(cityList);
      applySites();
    },
    // Open the campus of a city; a selected building keeps its outline
    enterCampus: (city) => afterReady(() => rig.enterCampus(city)),
    // Per-building status for the campus beacons: { siteId: { down } }
    setCampusStatus(map) {
      buildingStatus = map || {};
      campus()?.setStatus(buildingStatus);
    },
    flyTo: (id) => afterReady(() => rig.enter(id)),
    enter: (id) => afterReady(() => rig.enter(id)),
    faceSite: (id) => afterReady(() => rig.faceSite(id)),
    goGlobe: () => afterReady(() => rig.goGlobe()),
    resetView: () => afterReady(() => rig.resetView()),
    highlightRack: (idOrSku) => {
      const wh = warehouse();
      wh?.hoverRack(idOrSku ? wh.find(idOrSku) : null);
    },
    // Lighten one factory machine (the cell list's hover / focus)
    hoverNode: (id) => nodeScene()?.hoverNode(id || null),
    // A factory's snapshot site (layout + live block); needed before entering
    setFactorySite(site) {
      if (site?.id) factorySites.set(site.id, site);
    },
    hasFactorySite: (id) => factorySites.has(id),
    // Latest `factory` block of a site (snapshot refresh): recolours only the
    // changed cells while that floor is shown, else just updates the cache
    applyFactoryBlock(siteId, block) {
      const site = factorySites.get(siteId);
      if (site) site.factory = block;
      if (siteKind === "factory" && siteSceneId === siteId)
        siteScene.applyBlock(block);
    },
    // Label elements of the factory floor (id -> element), from the view
    setNodeLabels(els) {
      nodeLabelEls = els || new Map();
      applyNodeLabels();
    },
    // Hierarchy nodes (for goToNode and for the scene's node rectangles)
    setHierarchy(list) {
      nodeIndex.clear();
      for (const n of list) nodeIndex.set(n.id, n);
    },
    // Fly to any hierarchy node; the latest command wins (see cameraRig)
    // `enter`: a site node opens its floor instead of just its campus
    goToNode(id, { enter = false } = {}) {
      if (typeof id === "string" && id.startsWith("city:")) {
        afterReady(() =>
          rig.goTo({ id, level: "city", cityId: id.slice(5), siteId: null }),
        );
        return;
      }
      const n = nodeIndex.get(id);
      if (!n) return;
      afterReady(() =>
        rig.goTo({ id: n.id, level: n.level, siteId: n.site_id, enter }),
      );
    },
    // Pan the camera to a quay / apron of the entered factory
    focusPad(kind) {
      afterReady(() =>
        rig.goTo({ id: `pad:${kind}`, level: "cell", siteId: siteSceneId }),
      );
      return rig.whenIdle();
    },
    // Back to the site home view (clears the node focus and its outline)
    clearFocus: () => afterReady(() => rig.clearFocus()),
    // Label priority: the selected site's label is never hidden by overlaps
    setSelectedSite(id) {
      selectedSiteId = id;
      // On the globe the labels are per city; the campus outlines a building
      labels.setPriority(siteCity.get(id) || id, hoveredSiteId);
      selectedBuilding = id;
      campus()?.highlight(id);
    },
    state: () => rig?.state() || emptyState(),
    // Re-measure the host after a layout change the ResizeObserver may not
    // see yet (e.g. the app header hidden); safe to call at any time
    resize() {
      if (!disposed) resize();
    },
    // Render quality: mode is auto | high | medium | low. Manual modes fix the
    // tier (and the governor stays out); auto starts from the detected tier
    // and may move down and back up to it. Resolves once the tier is applied.
    async setQuality(next) {
      if (disposed || !QUALITY_MODES.includes(next)) return;
      userChoseQuality = true;
      fellBack = false;
      mode = next;
      cap = next === "auto" ? detectTier(renderer, reducedMotion) : next;
      const target = next === "auto" ? cap : next;
      if (target === tier && !switching) return;
      await applyTier(target);
    },
    getQuality: () => ({
      mode,
      tier: fellBack && tier === "low" ? "low" : tier,
    }),
    dispose,
  };
  // Start in the detected tier, unless the owner chooses one right away (the
  // view applies the saved choice in the same tick): a saved Low must never
  // download the post-processing chunk first
  queueMicrotask(() => {
    if (!userChoseQuality && !disposed) applyTier(cap);
  });
  return api;
}
