<script setup>
import {
  ref,
  shallowRef,
  computed,
  onMounted,
  onBeforeUnmount,
  nextTick,
  watch,
} from "vue";
import { useI18n } from "../composables/useI18n";
import { useTwin } from "../composables/useTwin";
import { useFilters } from "../composables/useFilters";
import { useShipmentText } from "../composables/useShipmentText";
import { useHierarchy, isCityId } from "../composables/useHierarchy";
import { useFactoryText, CELL_STATES } from "../composables/useFactoryText";
import { api } from "../api";
import { hasWebGL } from "../twin/webgl";
import { usePanels, PROPS_TABS } from "../composables/usePanels";
import TwinFallback from "../components/twin/TwinFallback.vue";
import TwinSearch from "../components/twin/TwinSearch.vue";
import TwinTree from "../components/twin/TwinTree.vue";
import TwinToolbar from "../components/twin/TwinToolbar.vue";
import TwinKpiStrip from "../components/twin/TwinKpiStrip.vue";
import TwinStatusBar from "../components/twin/TwinStatusBar.vue";
import TwinDock from "../components/twin/TwinDock.vue";
import TwinIconButton from "../components/twin/TwinIconButton.vue";
import TwinShortcuts from "../components/twin/TwinShortcuts.vue";
import TwinImmersiveChip from "../components/twin/TwinImmersiveChip.vue";
import TwinInspector from "../components/twin/TwinInspector.vue";
import TwinShipmentCard from "../components/twin/TwinShipmentCard.vue";
import TwinShipments from "../components/twin/TwinShipments.vue";
import TwinFeed from "../components/twin/TwinFeed.vue";
import ModeGlyph from "../components/twin/ModeGlyph.vue";
import InventoryDetailModal from "../components/InventoryDetailModal.vue";

const { t, translateWarehouse, translateProductName } = useI18n();
const { selectedLocation } = useFilters();
const hier = useHierarchy();
const tx = useShipmentText();
const ft = useFactoryText();

// three.js engine lives in a plain variable on purpose: never make it reactive.
// Declared before useTwin(), which hands live state frames to it.
let engine = null;
const {
  sites,
  kpis,
  siteData,
  rackRev,
  loading,
  error,
  connection,
  events,
  shipments,
  recentShipments,
  selectedShipmentId,
  activeShipmentRecords,
  pushPadLoading,
  factorySites,
  factoryBlocks,
  downCounts,
  factoryLoadingId,
  factoryError,
  ensureFactory,
  sceneBlock,
  setWatchedFactory,
  debugExtras,
  load,
  stop: stopTwin,
} = useTwin({ getEngine: () => engine, onAlert: announceMachineDown });

const host = ref(null);
// Pause control: freezes the motion of the scene (the data keeps streaming).
// `prefersReducedMotion` only makes the control more prominent; it never
// pauses by itself.
const paused = ref(false);
const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
const prefersReducedMotion = ref(reducedQuery.matches);
const onReducedChange = (e) => (prefersReducedMotion.value = e.matches);
reducedQuery.addEventListener("change", onReducedChange);
const togglePause = () => {
  paused.value = !paused.value;
  engine?.setPaused(paused.value);
  announcement.value = t(
    paused.value ? "twin.pause.paused" : "twin.pause.resumed",
  );
};
const webglUnavailable = ref(false);
const manual2d = ref(false); // user chose the 2D view
const selectedSiteId = ref(null);
// Hierarchy node shown in the inspector/breadcrumb/tree (any level)
const selectedNodeId = ref(null);
// 2D only: the building whose schematic / heatmap is open (the 2D counterpart
// of being inside a building in 3D)
const enteredSiteId = ref(null);
const emptyTwinState = () => ({
  mode: "globe",
  siteId: null,
  cityId: null,
  siteKind: null,
  focusId: null,
  tweening: false,
});
const twinState = ref(emptyTwinState());
// Docks, popovers, immersive mode and render quality (user-event state only)
const {
  state: panels,
  set: setPanel,
  toggle: togglePanel,
  openProps,
} = usePanels();
// Phones (< 768 px): the docks become bottom sheets and the toolbar compresses
const narrowQuery = window.matchMedia("(max-width: 767px)");
const narrow = ref(narrowQuery.matches);
const onNarrow = (e) => (narrow.value = e.matches);
narrowQuery.addEventListener("change", onNarrow);
const searchOpen = ref(false);
const shortcutsOpen = ref(false);
const toolbarRef = ref(null);
const statusRef = ref(null);
const stageDock = ref(null);
const propsDock = ref(null);

// Immersive mode hides the app header and filter bar through a body class
// (App.vue owns the CSS). Applied in setup so the header never flashes on
// entry, removed in onBeforeUnmount so no other route is affected.
const applyImmersive = (on) =>
  document.body.classList.toggle("twin-immersive", on);
applyImmersive(panels.immersive);
// { rack, x, y } for the hover tooltip. Shallow: the rack object is live data
// mutated by the stream, and must not be wrapped in a deep proxy.
const tip = shallowRef(null);
// { id, x, y } of the vehicle under the pointer (globe hover tooltip)
const shipTip = shallowRef(null);
// { id, x, y } of the factory cell under the pointer
const nodeTip = shallowRef(null);
const useFallback = computed(() => webglUnavailable.value || manual2d.value);

let unmounted = false;
// siteId -> label element, filled by function refs in the template (plain Map)
const labelEls = new Map();
const setLabelEl = (id, el) => {
  if (el) labelEls.set(id, el);
  else labelEls.delete(id);
};

// Localised site name: factories via the hierarchy (city keys), warehouses
// via translateWarehouse. Works before the hierarchy has loaded.
const siteLabel = (site) => {
  const node = hier.byId(site.id);
  return node ? hier.labelOf(node) : translateWarehouse(site.name);
};
const siteName = (id) => {
  const s = sites.value.find((x) => x.id === id);
  return s ? siteLabel(s) : "";
};
const activeSiteName = computed(() => siteName(twinState.value.siteId));

// ---- inventory rows (fetched once, cached by sku) --------------------------
const inventory = shallowRef(new Map());
let inventoryPromise = null;
const ensureInventory = () => {
  if (!inventoryPromise) {
    inventoryPromise = api
      .getInventory()
      .then((rows) => {
        inventory.value = new Map(rows.map((r) => [r.sku, r]));
      })
      .catch((err) => {
        inventoryPromise = null; // allow a retry on the next open
        console.error("Failed to load inventory for the twin:", err);
      });
  }
  return inventoryPromise;
};

// ---- detail modal ------------------------------------------------------------
const modalOpen = ref(false);
const modalItem = shallowRef(null);
let lastFocus = null;
const openRack = async (rack) => {
  if (!rack?.sku) return;
  lastFocus = document.activeElement;
  tip.value = null;
  await ensureInventory();
  const row = inventory.value.get(rack.sku);
  if (!row) return;
  modalItem.value = row;
  modalOpen.value = true;
};
const closeModal = () => {
  modalOpen.value = false;
  // Hand focus back to whatever opened the modal (keyboard users)
  nextTick(() => {
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus?.();
  });
};

// Keeps a tooltip (240 px wide, up to ~130 px tall) inside the stage: it flips
// to the left of the pointer near the right edge and moves up near the bottom
const TIP_W = 240;
const TIP_H = 130;
const tipPosition = (tp) => {
  const w = host.value?.clientWidth || 0;
  const h = host.value?.clientHeight || 0;
  let left = tp.x + 16 + TIP_W > w ? tp.x - 16 - TIP_W : tp.x + 16;
  left = Math.max(4, Math.min(left, w - TIP_W - 4));
  let top = tp.y + 16;
  if (h) top = Math.min(top, h - TIP_H - 4);
  return { left: `${left}px`, top: `${Math.max(4, top)}px` };
};

// ---- tooltip -----------------------------------------------------------------
const tipName = computed(() => {
  const row = tip.value && inventory.value.get(tip.value.rack.sku);
  return row ? translateProductName(row.name) : tip.value?.rack.sku || "";
});
const tipStyle = computed(() => (tip.value ? tipPosition(tip.value) : {}));

// ---- engine lifecycle ----------------------------------------------------------
// Single entry point for every selection (search, tree, breadcrumb, marker
// click, HUD buttons, debug hook): sets the selection and moves the camera.
// In the 2D fallback there is no engine, so it only selects.
// Latest command wins: a slow factory fetch must not fly the camera after the
// user already picked something else
let navToken = 0;
// `announcement` (the polite live region) is declared with the other state
// below; this hoisted function only reads it when an alert arrives
function announceMachineDown(ev) {
  const p = ev.params || {};
  const cell = hier.byId(p.node);
  const line = hier.byId(p.line);
  announcement.value = t("twin.announce.machineDown", {
    node: cell ? hier.labelOf(cell) : p.node || "",
    line: line ? hier.labelOf(line) : "",
    site: siteName(ev.site),
  });
}

// A city (the campus) selects the synthetic `city:<id>` node and opens the
// campus. In 2D it selects the city card.
const selectCity = async (id) => {
  const node = hier.byId(id);
  if (!node) return;
  const token = ++navToken;
  clearShipmentSelection();
  selectedNodeId.value = id;
  selectedSiteId.value = null;
  autoOpenProps();
  if (useFallback.value) {
    enteredSiteId.value = null;
    return;
  }
  if (token !== navToken || unmounted) return;
  engine?.goToNode(id);
};

const selectNode = async (id) => {
  if (isCityId(id)) return selectCity(id);
  const node = hier.byId(id);
  if (!node) {
    // Hierarchy not loaded (should not happen): open the city of that site
    selectedSiteId.value = id;
    engine?.flyTo(id);
    return;
  }
  const token = ++navToken;
  clearShipmentSelection();
  selectedNodeId.value = id;
  autoOpenProps();
  selectedSiteId.value = node.site_id || null;
  const name = hier.labelOf(node);
  const factory =
    sites.value.find((s) => s.id === node.site_id)?.kind === "factory";
  // A factory floor is fetched on first entry (and cached); both the 3D scene
  // and the 2D schematic need it
  if (factory && !(await ensureFactory(node.site_id))) return;
  if (token !== navToken || unmounted) return;
  if (useFallback.value) {
    // 2D: a building is only selected; anything below it needs its schematic
    if (node.level !== "site" && node.level !== "enterprise")
      enteredSiteId.value = node.site_id;
    return;
  }
  // A building of the campus on screen is only selected (outline + Properties);
  // the camera stays where it is. Anywhere else the rig opens the city campus
  // first (a floor is entered with enterBuilding).
  const s = twinState.value;
  const sameCampus =
    node.level === "site" && s.mode === "campus" && s.cityId === node.city;
  if (!sameCampus) engine?.goToNode(id);
  if (node.level === "site") {
    if (sameCampus)
      announcement.value = t("twin.campus.announceSelected", { name });
    return; // entering / opening is announced when the camera arrives
  }
  announcement.value = !node.site_id
    ? t("twin.announce.globe")
    : t("twin.announce.focused", { name });
};

// Enter a building: its floor in 3D, its schematic / heatmap in 2D. Reached by
// the Enter button, the Enter key and a double-click on the building.
const enterBuilding = async (id) => {
  const node = hier.byId(id);
  if (!node || node.level !== "site") return;
  const token = ++navToken;
  clearShipmentSelection();
  selectedNodeId.value = id;
  selectedSiteId.value = id;
  autoOpenProps();
  const factory = node.kind === "factory";
  if (factory && !(await ensureFactory(id))) return;
  if (token !== navToken || unmounted) return;
  if (useFallback.value) {
    enteredSiteId.value = id;
    return;
  }
  engine?.goToNode(id, { enter: true });
};
// On a phone the Stage sheet covers the scene, so picking a node closes it
const selectFromTree = (id) => {
  if (narrow.value) setPanel("stageOpen", false, { persist: false });
  selectNode(id);
};
// A globe marker is one city: its campus opens. (Without city data the marker
// is the site itself, which selectNode handles.)
const onSiteClick = (id) =>
  hier.byId(`city:${id}`) ? selectNode(`city:${id}`) : selectNode(id);
const retryFactory = () => {
  if (selectedNodeId.value) selectNode(selectedNodeId.value);
};

// ---- shipments ---------------------------------------------------------------
// Selection card data: an active shipment, or one that just arrived
const selectedShipment = computed(
  () =>
    shipments.value.find((s) => s.id === selectedShipmentId.value) ||
    recentShipments.value.find((s) => s.id === selectedShipmentId.value) ||
    null,
);
const tipShipment = computed(
  () =>
    (shipTip.value && shipments.value.find((s) => s.id === shipTip.value.id)) ||
    null,
);
const shipTipStyle = computed(() =>
  shipTip.value ? tipPosition(shipTip.value) : {},
);

function clearShipmentSelection() {
  if (selectedShipmentId.value == null) return;
  selectedShipmentId.value = null;
  engine?.selectShipment(null);
}
// Panel row, search result and globe click all end up here: select the
// shipment, and (3D) fly the camera to where it is now and follow it
const focusShipment = (id) => {
  const rec = shipments.value.find((s) => s.id === id);
  if (!rec) return;
  selectedShipmentId.value = id;
  selectedNodeId.value = null; // Properties/breadcrumb now describe the shipment
  shipTip.value = null;
  autoOpenProps();
  if (useFallback.value) return;
  engine?.focusShipment(id);
  announcement.value = t("twin.shipment.announceFocus", {
    mode: tx.modeLabel(rec.mode),
    id,
    route: tx.routeText(rec),
  });
};
// A selected shipment that left both lists (e.g. after a backend reset)
watch([shipments, recentShipments], () => {
  if (selectedShipmentId.value && !selectedShipment.value)
    clearShipmentSelection();
});
const enterSite = (id) => enterBuilding(id);

const initEngine = async () => {
  // Guard against double init and against the fallback being active
  if (engine || !host.value || useFallback.value) return;
  if (!hasWebGL()) {
    webglUnavailable.value = true;
    return;
  }
  // Loaded lazily so the fallback path never downloads or runs three.js
  const { createTwinEngine } = await import("../twin/engine");
  if (unmounted || engine || !host.value || useFallback.value) return;
  try {
    engine = createTwinEngine(host.value, {
      onSiteClick,
      onBuildingClick: (id) => selectNode(id),
      onBuildingEnter: (id) => enterBuilding(id),
      onStateChange: (s) => (twinState.value = { ...s }),
      onRackHover: (h) => (tip.value = h),
      onRackClick: openRack,
      onNodeHover: (h) => (nodeTip.value = h),
      onNodeClick: (id) => selectNode(id),
      onShipmentHover: (id, x, y) => {
        // Skip the update when nothing changed for a non-vehicle pointer move
        if (!id && !shipTip.value) return;
        shipTip.value = id ? { id, x, y } : null;
      },
      onShipmentClick: focusShipment,
      // DEV hook payload: stream stats plus the view's selection helpers
      debugExtras: {
        ...debugExtras,
        select: selectNode,
        enter: enterBuilding,
        selected: () => selectedNodeId.value,
        hierarchy: () => hier.levelCounts(),
        selectedShipment: () => selectedShipmentId.value,
        // DEV: where the canvas sits and which panels are open
        ...(import.meta.env.DEV ? { layout: debugLayout } : {}),
      },
    });
  } catch (err) {
    console.warn("WebGL unavailable:", err);
    engine = null;
    webglUnavailable.value = true;
    return;
  }
  // Surface async failures (e.g. land mask fetch) without breaking the page
  engine.ready.catch((err) => {
    if (err?.name !== "AbortError") console.error("Twin engine failed:", err);
  });
  pushSites();
  // Factory floors fetched before this engine existed (2D -> 3D switch)
  for (const f of Object.values(factorySites.value)) {
    engine.setFactorySite({ ...f, factory: sceneBlock(f.id) });
  }
  engine.setHierarchy(hier.nodes.value);
  engine.setSelectedSite(selectedSiteId.value);
  pushCampusStatus();
  // An engine created after the snapshot (first load or 2D -> 3D) needs the
  // current active shipments and the selection
  engine.setShipments(activeShipmentRecords());
  pushPadLoading(true);
  engine.selectShipment(selectedShipmentId.value);
  engine.setPaused(paused.value);
  // Apply the persisted quality choice, then mirror what the engine reports
  Promise.resolve(engine.setQuality?.(panels.quality)).then(refreshQuality);
  refreshQuality();
};

const destroyEngine = () => {
  engine?.dispose();
  engine = null;
  refreshQuality();
  tip.value = null;
  shipTip.value = null;
  nodeTip.value = null;
  twinState.value = emptyTwinState();
};

// Hand the sites, layouts and label elements to the engine once all exist
const pushSites = async () => {
  if (!engine || !sites.value.length) return;
  await nextTick(); // wait for the label elements to render
  if (!engine) return;
  engine.setLayouts(new Map(Object.entries(siteData.value)));
  // One marker per city; the sites carry their city id
  engine.setCities(
    hier.cities.value.map((c) => ({
      id: c.id,
      name: c.name,
      lat: c.lat,
      lng: c.lng,
      caps: c.caps,
      site_ids: c.site_ids,
    })),
  );
  engine.setSites(sites.value, labelEls);
  syncFilter();
};

watch([sites, hier.cities], pushSites);
// Campus beacons: green while nothing is down, red when a machine is; a
// factory without data yet is left out (grey)
const pushCampusStatus = () => {
  const map = {};
  for (const s of sites.value) {
    if (s.kind !== "factory") map[s.id] = { down: 0 };
    // downCounts lists only factories with a machine down: a loaded block
    // with no entry means "all running"
    else if (factoryBlocks.value[s.id])
      map[s.id] = { down: downCounts.value[s.id] || 0 };
  }
  engine?.setCampusStatus?.(map);
};
watch([downCounts, factoryBlocks, sites], pushCampusStatus);
watch(hier.nodes, (list) => engine?.setHierarchy(list));
watch(selectedSiteId, (id) => engine?.setSelectedSite(id));
// A new campus scene must outline the building that is already selected
watch(
  () => twinState.value.mode,
  (m) => {
    if (m === "campus") engine?.setSelectedSite(selectedSiteId.value);
  },
);

// Warehouse filter: selecting a site name selects and faces it (no auto-enter);
// "all" clears the selection and returns to the globe.
const syncFilter = () => {
  const site = sites.value.find((s) => s.name === selectedLocation.value);
  if (site) {
    selectedSiteId.value = site.id;
    selectedNodeId.value = site.id;
    engine?.faceSite(site.id);
  } else if (selectedLocation.value === "all") {
    selectedSiteId.value = null;
    selectedNodeId.value = null;
    if (twinState.value.mode !== "globe") engine?.goGlobe();
  }
};
watch(selectedLocation, syncFilter);

const toggleView = async () => {
  if (webglUnavailable.value) return;
  manual2d.value = !manual2d.value;
  if (manual2d.value) {
    // 3D -> 2D: being inside a building keeps its schematic open
    enteredSiteId.value =
      twinState.value.mode === "site" ? twinState.value.siteId : null;
    destroyEngine();
  } else {
    await nextTick(); // the canvas host exists again only after the re-render
    await initEngine();
  }
};

// ---- overlays, docks and focus return ---------------------------------------
// Remembers what had focus when a dock/popover/overlay opened, so closing it
// hands the keyboard back (the rail button of a dock is replaced by the open
// panel, so a detached element is looked up again by its id).
const focusMemory = {};
const remember = (key) => (focusMemory[key] = document.activeElement);
const restore = (key, fallback) => {
  let el = focusMemory[key];
  focusMemory[key] = null;
  nextTick(() => {
    if (el && !el.isConnected && el.id) el = document.getElementById(el.id);
    if (el && el.isConnected && el !== document.body) el.focus();
    else fallback?.();
  });
};

const openStage = async () => {
  remember("stage");
  // A phone shows one sheet at a time
  if (narrow.value) setPanel("propsOpen", false, { persist: false });
  setPanel("stageOpen", true);
  await nextTick();
  stageDock.value?.focusFirst();
};
const closeStage = () => {
  setPanel("stageOpen", false);
  restore("stage", () => toolbarRef.value?.focusStage());
};
const toggleStage = () => (panels.stageOpen ? closeStage() : openStage());

// The Properties dock opens by itself on a selection (without taking focus,
// and without being remembered as a user choice) and collapses again when the
// selection is cleared, unless the user opened or switched it on purpose.
let propsAutoOpened = false;
function autoOpenProps() {
  if (panels.propsOpen && panels.propsTab === "properties") return;
  const wasClosed = !panels.propsOpen;
  openProps("properties", { persist: false });
  if (wasClosed) propsAutoOpened = true;
}
watch([selectedNodeId, selectedShipmentId], ([node, ship]) => {
  if (node || ship) return;
  if (propsAutoOpened && panels.propsOpen && panels.propsTab === "properties")
    setPanel("propsOpen", false, { persist: false });
  propsAutoOpened = false;
});
const openPropsTab = async (tab) => {
  remember("props");
  propsAutoOpened = false;
  if (narrow.value) setPanel("stageOpen", false, { persist: false });
  openProps(tab);
  await nextTick();
  propsDock.value?.focusFirst();
};
const closeProps = () => {
  propsAutoOpened = false;
  setPanel("propsOpen", false);
  restore("props", () =>
    document.getElementById("twin-props-rail-properties")?.focus(),
  );
};
const toggleProps = () =>
  panels.propsOpen ? closeProps() : openPropsTab(panels.propsTab);

// ARIA tabs: arrow keys move between the tabs and activate them
const onTabKey = (e) => {
  const i = PROPS_TABS.indexOf(panels.propsTab);
  const last = PROPS_TABS.length - 1;
  let next = -1;
  if (e.key === "ArrowRight") next = i === last ? 0 : i + 1;
  else if (e.key === "ArrowLeft") next = i === 0 ? last : i - 1;
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = last;
  if (next < 0) return;
  e.preventDefault();
  propsAutoOpened = false;
  setPanel("propsTab", PROPS_TABS[next]);
  nextTick(() =>
    document.getElementById(`twin-tab-${PROPS_TABS[next]}`)?.focus(),
  );
};
const selectTab = (tab) => {
  propsAutoOpened = false;
  setPanel("propsTab", tab);
};

// Unread badge of the Feed tab: events newer than the newest one seen while the
// tab was visible. The first batch of events is the baseline, not "unread".
const feedSeenSeq = ref(null);
const feedVisible = computed(
  () => panels.propsOpen && panels.propsTab === "feed",
);
watch(
  [events, feedVisible],
  () => {
    const newest = events.value[0]?.seq;
    if (newest == null) return;
    if (feedSeenSeq.value === null || feedVisible.value)
      feedSeenSeq.value = newest;
  },
  { immediate: true },
);
const unreadCount = computed(() =>
  feedVisible.value || feedSeenSeq.value === null
    ? 0
    : events.value.filter((e) => e.seq > feedSeenSeq.value).length,
);
const unreadText = computed(() =>
  unreadCount.value > 99
    ? "99+"
    : unreadCount.value
      ? String(unreadCount.value)
      : "",
);

const openSearch = () => {
  if (searchOpen.value) return;
  remember("search");
  searchOpen.value = true;
};
const onSearchOpen = (open) => {
  searchOpen.value = open;
  if (!open) restore("search", () => toolbarRef.value?.focusSearch());
};
// A search pick selects a city or a building: park the keyboard focus on the
// canvas so Enter enters the building (a focused toolbar button would take it)
const onSearchSelect = (id) => {
  selectNode(id);
  setTimeout(() => host.value?.focus({ preventScroll: true }), 60);
};
const openShortcuts = () => {
  remember("shortcuts");
  shortcutsOpen.value = true;
};
const closeShortcuts = () => {
  shortcutsOpen.value = false;
  restore("shortcuts", () => toolbarRef.value?.focusShortcuts());
};
const toggleLegend = () => setPanel("legendOpen", !panels.legendOpen);
const closeLegend = () => setPanel("legendOpen", false);

// Immersive: the layout changes under the canvas, so re-measure it (the engine
// also has a ResizeObserver; this covers the frame the class lands on)
watch(
  () => panels.immersive,
  async (on) => {
    applyImmersive(on);
    await nextTick();
    engine?.resize?.();
    requestAnimationFrame(() => engine?.resize?.());
  },
);
const toggleImmersive = () => togglePanel("immersive");
const exitImmersiveFromChip = () => {
  togglePanel("immersive");
  // The chip disappears: hand focus to the toolbar toggle
  nextTick(() => toolbarRef.value?.focusImmersive());
};

// ---- render quality ------------------------------------------------------------
const qualityInfo = ref(null);
const refreshQuality = () => {
  const q = engine?.getQuality?.() ?? null;
  // Compared by value: Auto can change tier at any time, rarely
  if (JSON.stringify(q) !== JSON.stringify(qualityInfo.value))
    qualityInfo.value = q;
};
const onQuality = async (mode) => {
  setPanel("quality", mode);
  // setQuality resolves once the tier is applied (a tier switch is async):
  // reading getQuality() before that showed the previous tier until the next poll
  await engine?.setQuality?.(mode);
  refreshQuality();
};
let qualityTimer = 0;

// ---- keyboard ----------------------------------------------------------------
// Escape peels the topmost layer first: shortcuts overlay, detail modal,
// legend, an open dock the focus is in (any open sheet on a phone), then the
// scene: shipment -> node focus -> site home view -> globe. The palette, the
// menus and the popovers handle their own Escape and never reach this.
const onEscape = () => {
  if (shortcutsOpen.value) {
    closeShortcuts();
    return;
  }
  if (modalOpen.value) {
    closeModal();
    return;
  }
  if (panels.legendOpen) {
    closeLegend();
    statusRef.value?.focusLegend();
    return;
  }
  const inside = (dock) => dock?.root?.contains(document.activeElement);
  if (panels.stageOpen && (narrow.value || inside(stageDock.value))) {
    closeStage();
    return;
  }
  if (panels.propsOpen && (narrow.value || inside(propsDock.value))) {
    closeProps();
    return;
  }
  // Escape deselects a shipment first (and stops the camera following it)
  if (selectedShipmentId.value) {
    clearShipmentSelection();
    return;
  }
  if (useFallback.value) {
    // 2D: leave the open building (back to its city card)
    if (enteredSiteId.value) {
      selectedNodeId.value = enteredSiteId.value;
      enteredSiteId.value = null;
    }
    return;
  }
  const s = twinState.value;
  // Escape peels one layer: node focus -> site home view -> campus -> globe
  if (s.focusId) {
    if (s.mode === "site") {
      engine?.clearFocus();
      selectedNodeId.value = s.siteId;
    } else {
      selectNode(s.siteId); // factory region view: back to the site node
    }
    return;
  }
  if (s.mode === "site" && s.cityId) {
    // Out of the building into its campus, the building stays selected
    engine?.enterCampus(s.cityId);
    selectedNodeId.value = s.siteId;
    return;
  }
  if (s.mode !== "globe") {
    engine?.goGlobe();
    selectedNodeId.value = null;
  }
};

// Controls where Space and the letter keys keep their own meaning
const OWN_KEYS =
  'button, a, summary, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="treeitem"], [role="option"], [role="combobox"]';

const onKeydown = (e) => {
  if (e.defaultPrevented) return;
  if (e.key === "Escape") {
    onEscape();
    return;
  }
  // Ctrl/Cmd+K works from anywhere on the tab (also from a text field)
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
    if (modalOpen.value || shortcutsOpen.value) return;
    e.preventDefault();
    openSearch();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  // Overlays own the keyboard while they are open
  if (modalOpen.value || searchOpen.value || shortcutsOpen.value) return;
  const el = document.activeElement;
  if (
    el &&
    (el.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))
  )
    return;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  switch (key) {
    case " ":
      // Space activates buttons and tree rows itself
      if (el?.closest?.(OWN_KEYS)) return;
      e.preventDefault();
      togglePause();
      break;
    case "Enter":
      // Enter activates buttons, links and tree rows itself: it enters the
      // selected building only when the focus is not on such a control
      if (el?.closest?.(OWN_KEYS)) return;
      if (canEnter.value) {
        e.preventDefault();
        enterSite(selectedNode.value.id);
      }
      break;
    case "/":
      e.preventDefault();
      openSearch();
      break;
    case "?":
      e.preventDefault();
      openShortcuts();
      break;
    case "f":
      toggleImmersive();
      break;
    case "s":
      toggleStage();
      break;
    case "p":
      toggleProps();
      break;
    case "l":
      toggleLegend();
      break;
    case "2":
    case "3":
      if (!webglUnavailable.value && manual2d.value === (key === "3"))
        toggleView();
      break;
    default:
  }
};

const resetView = () => {
  engine?.resetView();
  // Inside a site the reset also drops the node focus
  if (twinState.value.mode === "site")
    selectedNodeId.value = twinState.value.siteId;
  else if (twinState.value.mode === "campus" && twinState.value.cityId)
    selectedNodeId.value = `city:${twinState.value.cityId}`;
};

onMounted(async () => {
  window.addEventListener("keydown", onKeydown);
  qualityTimer = setInterval(refreshQuality, 2000);
  load();
  hier.load();
  ensureInventory();
  await initEngine();
});

onBeforeUnmount(() => {
  unmounted = true;
  reducedQuery.removeEventListener("change", onReducedChange);
  narrowQuery.removeEventListener("change", onNarrow);
  window.removeEventListener("keydown", onKeydown);
  clearInterval(qualityTimer);
  applyImmersive(false);
  stopTwin(); // closes the EventSource
  destroyEngine();
});

const mode = computed(() => twinState.value.mode);
const inFactory = computed(
  () => mode.value === "site" && twinState.value.siteKind === "factory",
);
const inCampus = computed(() => mode.value === "campus");
// The city on screen (3D campus) or of the selected node (also in 2D)
const selectedCityId = computed(() => {
  const n = selectedNodeId.value ? hier.byId(selectedNodeId.value) : null;
  return hier.cityNodeOf(n)?.cityId || null;
});
const activeCityId = computed(() =>
  inCampus.value ? twinState.value.cityId : selectedCityId.value,
);
const cityName = (id) => {
  const n = hier.byId(`city:${id}`);
  return n ? hier.labelOf(n) : siteName(id);
};
const cityLabelOfActive = computed(() =>
  activeCityId.value ? cityName(activeCityId.value) : "",
);
const campusSites = computed(() =>
  sites.value.filter((s) => (s.city || s.id) === activeCityId.value),
);
// One globe marker (and label) per city; without city data, one per site
const markers = computed(() =>
  hier.cities.value.length
    ? hier.cities.value.map((c) => ({ id: c.id, text: cityName(c.id) }))
    : sites.value.map((s) => ({ id: s.id, text: siteLabel(s) })),
);
const canvasLabel = computed(() =>
  inCampus.value
    ? t("twin.campus.canvasLabel", { name: cityLabelOfActive.value })
    : inFactory.value
      ? t("twin.factory.canvasLabel", { name: activeSiteName.value })
      : mode.value === "site"
        ? t("twin.canvasLabelWarehouse", { name: activeSiteName.value })
        : t("twin.canvasLabel"),
);

// ---- what the chrome shows ---------------------------------------------------
const selectedNode = computed(() =>
  selectedNodeId.value ? hier.byId(selectedNodeId.value) : null,
);
// The site the KPI strip and legend talk about: the entered site (3D), else
// the site of the selected node (also in 2D, where nothing is "entered")
// The campus (a city on screen, or a city card selected in 2D) has its own
// totals and no single subject site
const onCampusLevel = computed(
  () =>
    inCampus.value ||
    (useFallback.value && selectedNode.value?.level === "city"),
);
const subjectSite = computed(() => {
  if (onCampusLevel.value) return null;
  const id = twinState.value.siteId || selectedNode.value?.site_id || null;
  return sites.value.find((s) => s.id === id) || null;
});
const kpiKind = computed(() =>
  onCampusLevel.value
    ? "campus"
    : !subjectSite.value
      ? "globe"
      : subjectSite.value.kind === "factory"
        ? "factory"
        : "warehouse",
);
const subjectName = computed(() =>
  onCampusLevel.value
    ? cityLabelOfActive.value
    : subjectSite.value
      ? siteLabel(subjectSite.value)
      : "",
);

// "Enter" for a selected site that is not the one on screen: its floor in 3D,
// its schematic / heatmap in 2D
const canEnter = computed(() => {
  const n = selectedNode.value;
  if (n?.level !== "site") return false;
  if (useFallback.value) return enteredSiteId.value !== n.id;
  // a site being entered shows no button
  return !twinState.value.tweening && twinState.value.siteId !== n.id;
});
const enterLabel = computed(() => {
  const n = selectedNode.value;
  if (!n) return "";
  const kind =
    sites.value.find((s) => s.id === n.id)?.kind === "factory"
      ? t("twin.factory.enter")
      : t("twin.enterWarehouse");
  return `${kind}: ${hier.labelOf(n)}`;
});

// Simulation time from the newest event ("2025-10-01T09:27:26" -> 09:27:26)
const simTime = computed(
  () => /T(\d{2}:\d{2}:\d{2})/.exec(events.value[0]?.t || "")?.[1] || "",
);

// The single "Demo data" chip: shown whenever the view involves demo data
const involvesDemo = computed(() => {
  if (kpiKind.value === "factory" || selectedNode.value?.demo) return true;
  if (kpiKind.value === "campus")
    return campusSites.value.some((s) => s.kind === "factory");
  const ship = selectedShipment.value;
  if (ship && (tx.isDemoSite(ship.from) || tx.isDemoSite(ship.to))) return true;
  // Globe and 2D lists show the factories next to the warehouses
  return (
    (useFallback.value || mode.value === "globe") &&
    sites.value.some((s) => s.kind === "factory")
  );
});

// Legend contents: only what the current view shows
const legendProps = computed(() => {
  const scope = useFallback.value
    ? "fallback"
    : inCampus.value
      ? "campus"
      : inFactory.value
        ? "factory"
        : mode.value === "site"
          ? "warehouse"
          : "globe";
  const out = { scope };
  if (scope === "campus") {
    // The quay / apron exist when any building of the city has the capability
    out.berth = campusSites.value.some((s) => s.caps?.port);
    out.apron = campusSites.value.some((s) => s.caps?.airfield);
    return out;
  }
  if (scope === "globe") {
    out.warehouses = sites.value.some((s) => s.kind !== "factory");
    out.factories = sites.value.some((s) => s.kind === "factory");
    out.modes = ["plane", "ship", "truck"].filter((m) =>
      shipments.value.some((s) => s.mode === m),
    );
    return out;
  }
  if (scope === "warehouse" || scope === "fallback") {
    // 2D: the heatmap follows the selected warehouse, else the first one
    const warehouse =
      scope === "warehouse"
        ? twinState.value.siteId
        : (subjectSite.value?.kind !== "factory" && subjectSite.value?.id) ||
          sites.value.find((s) => s.kind !== "factory")?.id;
    const racks = siteData.value[warehouse]?.layout?.racks || [];
    const kinds = new Set();
    for (const r of racks) kinds.add(r.kind === "sku" ? r.status : "filler");
    out.rackKinds = ["ok", "low", "critical", "filler"].filter((k) =>
      kinds.has(k),
    );
    out.docks = scope === "warehouse";
  }
  if (scope === "factory" || scope === "fallback") {
    const fid =
      scope === "factory" ? twinState.value.siteId : subjectSite.value?.id;
    const isFactory = sites.value.find((s) => s.id === fid)?.kind === "factory";
    if (isFactory) {
      const cells = factoryBlocks.value[fid]?.cells;
      const present = new Set(
        Object.values(cells || {}).map((c) => ft.stateKey(c.state)),
      );
      out.cellStates = CELL_STATES.filter((k) => !cells || present.has(k));
      out.beacon = (downCounts.value[fid] || 0) > 0;
      const layout = factorySites.value[fid]?.layout;
      out.berth = !!layout?.berth;
      out.apron = !!layout?.apron;
      out.docks = scope === "factory";
    }
  }
  return out;
});

// The KPI strip hugs its content between the two rails/docks: `left` leaves
// room for the Stage rail/dock, `max-width` for the Properties side
const stripStyle = computed(() => {
  const left = narrow.value ? 8 : panels.stageOpen ? 288 : 56;
  const right = panels.propsOpen ? (narrow.value ? 8 : 328) : 56;
  return { left: `${left}px`, maxWidth: `calc(100% - ${left + right}px)` };
});

// 2D viewport: its content makes room for an open dock instead of sliding
// under it (3D has nothing to reflow; the scene just continues behind the dock)
const fallbackInsets = computed(() => ({
  paddingLeft: narrow.value ? "12px" : panels.stageOpen ? "296px" : "56px",
  paddingRight: narrow.value ? "56px" : panels.propsOpen ? "336px" : "56px",
}));

// DEV hook payload for __twin.layout(): canvas rect, its share of the window
// and which panels are open
function debugLayout() {
  const r = host.value?.getBoundingClientRect();
  const w = window.innerWidth;
  const h = window.innerHeight;
  return {
    canvas: r
      ? { x: r.x, y: r.y, w: Math.round(r.width), h: Math.round(r.height) }
      : null,
    window: { w, h },
    share: r ? +((r.width * r.height) / (w * h)).toFixed(3) : 0,
    immersive: panels.immersive,
    narrow: narrow.value,
    stageOpen: panels.stageOpen,
    propsOpen: panels.propsOpen,
    propsTab: panels.propsTab,
    legendOpen: panels.legendOpen,
    kpisOpen: panels.kpisOpen,
    quality: panels.quality,
  };
}

// ---- factory floor: labels, polling, cell tooltip ------------------------------
// The factory whose counters are re-read now and then (the live states come
// from the stream): the entered floor, or in 2D the selected factory
const pollTarget = computed(() => {
  if (inFactory.value) return twinState.value.siteId;
  if (!useFallback.value) return null;
  const s = sites.value.find(
    (x) => x.id === (enteredSiteId.value || selectedSiteId.value),
  );
  return s?.kind === "factory" ? s.id : null;
});
watch(pollTarget, (id) => setWatchedFactory(id), { immediate: true });

// Labels of the floor in 3D (areas, lines, cells, quay/apron). The elements
// are plain DOM owned here; the engine positions them with level of detail.
const factoryLabelNodes = computed(() => {
  if (!inFactory.value) return [];
  const layout = factorySites.value[twinState.value.siteId]?.layout;
  if (!layout) return [];
  const named = (kind, list) =>
    list.map((n) => {
      const node = hier.byId(n.id);
      return { id: n.id, kind, text: node ? hier.labelOf(node) : n.name };
    });
  return [
    ...named("area", layout.areas || []),
    ...named("line", layout.lines || []),
    ...named("cell", layout.cells || []),
    ...(layout.berth
      ? [{ id: "pad:berth", kind: "pad", text: t("twin.factory.quay") }]
      : []),
    ...(layout.apron
      ? [{ id: "pad:apron", kind: "pad", text: t("twin.factory.apron") }]
      : []),
  ];
});
// Labels above the ship at the quay / the plane on the apron: one element per
// pad, positioned and shown by the scene while a vehicle is there. The text
// follows the loading shipment of this factory (the summaries, <= 1 Hz).
const padLabelItems = computed(() => {
  if (!inFactory.value) return [];
  const layout = factorySites.value[twinState.value.siteId]?.layout;
  return [
    ...(layout?.berth ? [{ id: "prop:berth", mode: "ship" }] : []),
    ...(layout?.apron ? [{ id: "prop:apron", mode: "plane" }] : []),
  ];
});
const propText = (mode) => {
  const s = shipments.value.find(
    (x) =>
      x.status === "loading" &&
      x.from === twinState.value.siteId &&
      x.mode === mode,
  );
  if (!s) return "";
  const params = {
    cargo: s.cargo?.label
      ? hier.categoryLabel(s.cargo.label)
      : tx.cargoLabel(s),
    to: tx.siteLabel(s.to),
    order: s.cargo?.order_id || "",
  };
  return t(
    params.order
      ? "twin.factory.loadingLabelRestock"
      : "twin.factory.loadingLabel",
    params,
  );
};
const nodeLabelEls = new Map();
const setNodeLabelEl = (id, el) => {
  if (el) nodeLabelEls.set(id, el);
  else nodeLabelEls.delete(id);
};
// Labels of the campus: one per building (name + kind) and the quay / apron
const campusLabelNodes = computed(() => {
  if (!inCampus.value) return [];
  const list = campusSites.value.map((s) => ({
    id: s.id,
    kind: "building",
    text: siteLabel(s),
    sub: t(`twin.kind.${s.kind}`),
  }));
  if (campusSites.value.some((s) => s.caps?.port))
    list.push({ id: "pad:berth", kind: "pad", text: t("twin.factory.quay") });
  if (campusSites.value.some((s) => s.caps?.airfield))
    list.push({ id: "pad:apron", kind: "pad", text: t("twin.factory.apron") });
  return list;
});
watch([factoryLabelNodes, padLabelItems, campusLabelNodes], async () => {
  await nextTick(); // the elements exist after the patch
  engine?.setNodeLabels(nodeLabelEls);
});

const tipNode = computed(() => {
  const n = nodeTip.value && hier.byId(nodeTip.value.id);
  if (!n) return null;
  const state = factoryBlocks.value[n.site_id]?.cells?.[n.id]?.state ?? null;
  return {
    name: hier.labelOf(n),
    cls: hier.classLabel(n),
    state,
    stateKey: state === null ? null : ft.stateKey(state),
    stateText: state === null ? "-" : ft.stateLabel(state),
  };
});
const nodeTipStyle = computed(() =>
  nodeTip.value ? tipPosition(nodeTip.value) : {},
);
// Hover tooltip of a campus building: name, kind and live status
const tipBuilding = computed(() => {
  const n = inCampus.value && nodeTip.value && hier.byId(nodeTip.value.id);
  if (!n || n.level !== "site") return null;
  const down = factoryBlocks.value[n.id]
    ? downCounts.value[n.id] || 0
    : undefined;
  return {
    name: hier.labelOf(n),
    kind: t(`twin.kind.${n.kind}`),
    status:
      n.kind !== "factory" || down === undefined
        ? ""
        : down > 0
          ? t("twin.campus.down", { n: down })
          : t("twin.campus.allRunning"),
    alert: down > 0,
  };
});
// Screen-reader announcement of the state change
const announcement = ref("");
watch(
  () => twinState.value.mode,
  (m, prev) => {
    if (m === "campus") {
      const count = campusSites.value.length;
      announcement.value = t("twin.campus.announceOpened", {
        name: cityLabelOfActive.value,
        count:
          count === 1
            ? t("twin.campus.oneBuilding")
            : t("twin.campus.buildings", { n: count }),
      });
    } else if (m === "site") {
      announcement.value =
        twinState.value.siteKind === "factory"
          ? t("twin.factory.announceEntered", { name: activeSiteName.value })
          : t("twin.announce.entered", { name: activeSiteName.value });
    } else if (m === "globe" && prev) {
      announcement.value = t("twin.announce.globe");
    }
  },
);
</script>

<template>
  <div class="twin-view" :class="{ immersive: panels.immersive }">
    <p class="sr-only" role="status" aria-live="polite">{{ announcement }}</p>

    <TwinToolbar
      ref="toolbarRef"
      :node-id="selectedNodeId"
      :narrow="narrow"
      :stage-open="panels.stageOpen"
      :props-open="panels.propsOpen"
      :legend-open="panels.legendOpen"
      :kpis-open="panels.kpisOpen"
      :immersive="panels.immersive"
      :paused="paused"
      :prefers-reduced-motion="prefersReducedMotion"
      :in2d="useFallback"
      :can-switch-view="!webglUnavailable"
      :can-reset="!useFallback"
      @select="selectNode"
      @toggle-stage="toggleStage"
      @toggle-props="toggleProps"
      @toggle-legend="toggleLegend"
      @toggle-kpis="togglePanel('kpisOpen')"
      @toggle-immersive="toggleImmersive"
      @toggle-pause="togglePause"
      @toggle-view="toggleView"
      @reset-view="resetView"
      @open-search="openSearch"
      @open-shortcuts="openShortcuts"
    />
    <p v-if="hier.error.value" class="hier-error" role="alert">
      {{ hier.error.value }}
      <button type="button" class="btn" @click="hier.load()">
        {{ t("twin.retry") }}
      </button>
    </p>

    <div class="twin-viewport">
      <TwinFallback
        v-if="useFallback"
        :style="fallbackInsets"
        :sites="sites"
        :site-data="siteData"
        :inventory="inventory"
        :selected-site-id="selectedSiteId"
        :selected-node-id="selectedNodeId"
        :entered-site-id="enteredSiteId"
        :factory-sites="factorySites"
        :factory-blocks="factoryBlocks"
        :notice="webglUnavailable ? t('twin.webglUnavailable') : null"
        :shipments="shipments"
        :recent-shipments="recentShipments"
        :selected-shipment-id="selectedShipmentId"
        @select-node="selectNode"
        @enter-node="enterBuilding"
        @open-rack="openRack"
      />

      <div v-else class="twin-stage">
        <div
          ref="host"
          class="twin-canvas"
          tabindex="-1"
          role="img"
          :aria-label="canvasLabel"
        ></div>

        <div class="twin-labels" aria-hidden="true">
          <div
            v-for="m in markers"
            :key="m.id"
            :ref="(el) => setLabelEl(m.id, el)"
            class="twin-label"
          >
            <span
              class="twin-label-text"
              :class="{ active: selectedCityId === m.id }"
              >{{ m.text }}</span
            >
          </div>
          <div
            v-for="n in campusLabelNodes"
            :key="n.id"
            :ref="(el) => setNodeLabelEl(n.id, el)"
            class="twin-label"
          >
            <span
              class="twin-label-text flat"
              :class="[n.kind, { active: selectedNodeId === n.id }]"
              >{{ n.text }}<small v-if="n.sub"> {{ n.sub }}</small></span
            >
          </div>
          <div
            v-for="p in padLabelItems"
            :key="p.id"
            :ref="(el) => setNodeLabelEl(p.id, el)"
            class="twin-label"
          >
            <span class="twin-label-text flat prop">{{
              propText(p.mode)
            }}</span>
          </div>
          <div
            v-for="n in factoryLabelNodes"
            :key="n.id"
            :ref="(el) => setNodeLabelEl(n.id, el)"
            class="twin-label"
          >
            <span
              class="twin-label-text flat"
              :class="[n.kind, { active: selectedNodeId === n.id }]"
              >{{ n.text }}</span
            >
          </div>
        </div>

        <div
          v-if="tipShipment && mode !== 'site'"
          class="twin-tip"
          role="tooltip"
          :style="shipTipStyle"
        >
          <strong
            ><ModeGlyph :mode="tipShipment.mode" />
            {{ tx.modeLabel(tipShipment.mode) }} {{ tipShipment.id }}</strong
          >
          <span>{{
            tx.isLoading(tipShipment)
              ? `${tx.loadingText(tipShipment)}, ${tx.departsText(tipShipment)}`
              : tx.etaText(tipShipment)
          }}</span>
        </div>

        <div
          v-if="tipBuilding"
          class="twin-tip"
          role="tooltip"
          :style="nodeTipStyle"
        >
          <strong>{{ tipBuilding.name }}</strong>
          <span>{{ tipBuilding.kind }}</span>
          <span
            v-if="tipBuilding.status"
            class="tip-status"
            :class="tipBuilding.alert ? 'st-down' : 'st-running'"
            >{{ tipBuilding.status }}</span
          >
        </div>

        <div
          v-if="tipNode && inFactory"
          class="twin-tip"
          role="tooltip"
          :style="nodeTipStyle"
        >
          <strong>{{ tipNode.name }}</strong>
          <span>{{ t("twin.factory.tipClass", { cls: tipNode.cls }) }}</span>
          <span class="tip-status" :class="`st-${tipNode.stateKey}`">{{
            tipNode.stateText
          }}</span>
        </div>

        <div
          v-if="tip && mode === 'site' && !inFactory"
          class="twin-tip"
          role="tooltip"
          :style="tipStyle"
        >
          <strong>{{ tipName }}</strong>
          <span>{{ t("twin.tip.sku", { sku: tip.rack.sku }) }}</span>
          <!-- rackRev: re-read the live qty/status when the stream updated it -->
          <span :data-rev="rackRev">{{
            t("twin.tip.qty", {
              qty: tip.rack.qty_live,
              reorder: tip.rack.reorder_point,
            })
          }}</span>
          <span class="tip-status" :class="tip.rack.status">{{
            t(`twin.status.${tip.rack.status}`)
          }}</span>
        </div>
      </div>

      <TwinKpiStrip
        v-if="panels.kpisOpen"
        class="kpi-slot"
        :style="stripStyle"
        :kind="kpiKind"
        :subject="subjectName"
        :sites="sites"
        :kpis="kpis"
        :shipments="shipments"
        :site-id="subjectSite?.id || null"
        :factory-block="
          subjectSite ? factoryBlocks[subjectSite.id] || null : null
        "
        :campus-sites="campusSites"
        :factory-blocks="factoryBlocks"
        :loading="loading"
        :error="error"
        :factory-loading="factoryLoadingId !== null"
        :factory-error="factoryError"
        @retry="load"
        @retry-factory="retryFactory"
      />

      <!-- Stage (left): the hierarchy. Its content is mounted only while open,
           so the tree reveals the current selection when it opens and never
           opens by itself. -->
      <TwinDock
        id="twin-stage-dock"
        ref="stageDock"
        side="left"
        :open="panels.stageOpen"
        :sheet="narrow"
        :label="t('twin.panels.stage')"
        :close-label="t('twin.panels.closeStage')"
        :class="{ 'hide-rail': narrow }"
        @close="closeStage"
      >
        <template #rail>
          <TwinIconButton
            id="twin-stage-rail-btn"
            icon="stage"
            :label="t('twin.panels.stageHint')"
            aria-controls="twin-stage-dock"
            aria-expanded="false"
            @click="openStage"
          />
        </template>
        <template #head>
          <span class="dock-title">{{ t("twin.panels.stage") }}</span>
        </template>
        <TwinTree
          :selected-id="selectedNodeId"
          :down-counts="downCounts"
          @select="selectFromTree"
        />
      </TwinDock>

      <!-- Properties (right): one subject at a time, plus the Feed and the
           Shipments list as tabs -->
      <TwinDock
        id="twin-props-dock"
        ref="propsDock"
        side="right"
        :open="panels.propsOpen"
        :sheet="narrow"
        :label="t('twin.panels.properties')"
        :close-label="t('twin.panels.closeProps')"
        @close="closeProps"
      >
        <template #rail>
          <TwinIconButton
            id="twin-props-rail-properties"
            icon="props"
            :label="t('twin.panels.properties')"
            @click="openPropsTab('properties')"
          />
          <TwinIconButton
            id="twin-props-rail-feed"
            icon="feed"
            :label="t('twin.panels.feed')"
            :badge="unreadText"
            @click="openPropsTab('feed')"
          />
          <TwinIconButton
            id="twin-props-rail-shipments"
            icon="ship"
            :label="t('twin.panels.shipments')"
            @click="openPropsTab('shipments')"
          />
        </template>
        <template #head>
          <div
            class="tabs"
            role="tablist"
            :aria-label="t('twin.panels.properties')"
            @keydown="onTabKey"
          >
            <button
              v-for="tab in PROPS_TABS"
              :id="`twin-tab-${tab}`"
              :key="tab"
              type="button"
              class="tab"
              role="tab"
              :aria-selected="panels.propsTab === tab"
              aria-controls="twin-props-panel"
              :tabindex="panels.propsTab === tab ? 0 : -1"
              @click="selectTab(tab)"
            >
              {{ t(`twin.panels.${tab}`) }}
              <span v-if="tab === 'feed' && unreadText" class="tab-badge">{{
                unreadText
              }}</span>
            </button>
          </div>
        </template>

        <div
          id="twin-props-panel"
          class="props-panel"
          :class="{ fill: panels.propsTab === 'feed' }"
          role="tabpanel"
          :aria-labelledby="`twin-tab-${panels.propsTab}`"
        >
          <template v-if="panels.propsTab === 'properties'">
            <template v-if="selectedNode">
              <TwinInspector
                :node-id="selectedNodeId"
                :sites="sites"
                :site-data="siteData"
                :factory-blocks="factoryBlocks"
                :down-counts="downCounts"
                @open-rack="openRack"
                @select="selectNode"
              />
              <div v-if="canEnter" class="enter-row">
                <button
                  type="button"
                  class="btn primary"
                  :disabled="factoryLoadingId !== null"
                  @click="enterSite(selectedNode.id)"
                >
                  {{ enterLabel }}
                </button>
                <p class="enter-hint">{{ t("twin.campus.enterHint") }}</p>
              </div>
            </template>
            <TwinShipmentCard
              v-else-if="selectedShipment"
              :shipment="selectedShipment"
              @close="clearShipmentSelection"
            />
            <div v-else class="props-empty">
              <p class="empty-title">{{ t("twin.properties.empty") }}</p>
              <p class="empty-hint">{{ t("twin.properties.hint") }}</p>
            </div>
          </template>
          <TwinFeed
            v-else-if="panels.propsTab === 'feed'"
            :events="events"
            :sites="sites"
            :mode="mode"
            :active-site-id="twinState.siteId"
            :node-id="selectedNodeId"
          />
          <TwinShipments
            v-else
            :shipments="shipments"
            :recent="recentShipments"
            :selected-id="selectedShipmentId"
            @focus="focusShipment"
          />
        </div>
      </TwinDock>
    </div>

    <TwinStatusBar
      ref="statusRef"
      :connection="connection"
      :sim-time="simTime"
      :paused="paused"
      :prefers-reduced-motion="prefersReducedMotion"
      :narrow="narrow"
      :demo="involvesDemo"
      :legend-open="panels.legendOpen"
      :legend="legendProps"
      :quality="qualityInfo?.mode ?? panels.quality"
      :quality-info="qualityInfo"
      :show3d-controls="!useFallback"
      @toggle-pause="togglePause"
      @toggle-legend="toggleLegend"
      @close-legend="closeLegend"
      @update:quality="onQuality"
    />

    <TwinImmersiveChip v-if="panels.immersive" @exit="exitImmersiveFromChip" />

    <TwinSearch
      :open="searchOpen"
      :shipments="shipments"
      @update:open="onSearchOpen"
      @select="onSearchSelect"
      @select-shipment="focusShipment"
    />
    <TwinShortcuts :open="shortcutsOpen" @close="closeShortcuts" />

    <InventoryDetailModal
      :is-open="modalOpen"
      :inventory-item="modalItem"
      @close="closeModal"
    />
  </div>
</template>

<style scoped>
/*
 * Layout: toolbar (44 px) / viewport / status bar (28 px). The viewport is
 * full-bleed: docks, the KPI strip and popovers overlay it, they never push
 * it. Immersive mode (body.twin-immersive, set in App.vue) hides the app
 * header and filter bar and lets this view take the whole window.
 */
.twin-view {
  /* Opaque panels (no blur): the plain surface colour, with a 1 px border.
     It used to be color-mix(surface 96%, transparent), whose 4% alpha let
     the scene show through the docks, the KPI strip and the chips. */
  --tw-panel: var(--surface);
  position: relative;
  display: flex;
  flex-direction: column;
  /* Header + filter bar + page padding are about 178 px when shown */
  height: max(480px, calc(100vh - 178px));
  height: max(480px, calc(100dvh - 178px));
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
  color: var(--text);
  font-size: 0.75rem;
}

.twin-view.immersive {
  height: 100vh;
  height: 100dvh;
  border: 0;
  border-radius: 0;
}

.twin-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.hier-error {
  flex: none;
  margin: 0;
  padding: 4px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  color: var(--danger-text);
  font-size: 0.75rem;
}

.btn {
  padding: 4px 12px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}

.btn:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

.btn.primary {
  border-color: var(--primary);
  background: var(--primary);
  color: var(--on-primary);
}

.btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.kpi-slot {
  position: absolute;
  z-index: 5;
  top: 8px;
}

/* On a phone the toolbar's Stage toggle replaces the left rail */
.twin-viewport :deep(.dock.rail.hide-rail) {
  display: none;
}

.dock-title {
  font-size: 0.8125rem;
  font-weight: 600;
}

.tabs {
  display: flex;
  gap: 2px;
}

.tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border: 0;
  border-bottom: 2px solid transparent;
  border-radius: 6px 6px 0 0;
  background: none;
  color: var(--muted);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}

.tab:hover {
  color: var(--text);
}

.tab[aria-selected="true"] {
  border-bottom-color: var(--primary);
  color: var(--text);
  font-weight: 600;
}

.tab:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: -2px;
}

/* Unread events on the Feed tab while it is not the active one */
.tab-badge {
  min-width: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--primary);
  color: var(--on-primary);
  font-size: 0.6875rem;
  font-weight: 700;
  line-height: 16px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.props-panel {
  min-height: 100%;
}

/* The Feed fills the tab and scrolls inside */
.props-panel.fill {
  height: 100%;
}

.enter-row {
  padding: 0 12px 12px;
}

.enter-hint {
  margin: 6px 0 0;
  color: var(--muted);
  font-size: 0.6875rem;
}

.props-empty {
  padding: 16px 12px;
}

.empty-title {
  margin: 0 0 4px;
  font-size: 0.8125rem;
  font-weight: 600;
}

.empty-hint {
  margin: 0;
  color: var(--muted);
  line-height: 1.4;
}

.twin-stage {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background: var(--bg);
}

.twin-canvas {
  position: absolute;
  inset: 0;
}

.twin-labels {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}

/* Position is driven per frame by labels.js via transform */
.twin-label {
  position: absolute;
  top: 0;
  left: 0;
  visibility: hidden;
  will-change: transform;
}

.twin-label-text {
  display: inline-block;
  transform: translate(-50%, -100%);
  padding: 2px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--text);
  font-size: 0.75rem;
  font-weight: 600;
  white-space: nowrap;
  box-shadow: 0 1px 4px var(--shadow);
}

.twin-label-text.active {
  border-color: var(--primary);
}

.twin-tip {
  position: absolute;
  z-index: 3;
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 240px;
  padding: 8px 12px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  font-size: 0.75rem;
  box-shadow: 0 4px 16px var(--shadow);
  pointer-events: none;
}

.tip-status {
  font-weight: 600;
}
.tip-status.ok {
  color: color-mix(in srgb, var(--success-text) 70%, var(--text));
}
.tip-status.low {
  color: color-mix(in srgb, var(--warning-text) 70%, var(--text));
}
.tip-status.critical {
  color: color-mix(in srgb, var(--danger-text) 70%, var(--text));
}
.tip-status.st-running {
  color: color-mix(in srgb, var(--state-running) 70%, var(--text));
}
.tip-status.st-idle {
  color: color-mix(in srgb, var(--state-idle) 70%, var(--text));
}
.tip-status.st-starved {
  color: color-mix(in srgb, var(--state-starved) 70%, var(--text));
}
.tip-status.st-blocked {
  color: color-mix(in srgb, var(--state-blocked) 70%, var(--text));
}
.tip-status.st-down {
  color: color-mix(in srgb, var(--state-down) 70%, var(--text));
}
.tip-status.st-changeover {
  color: color-mix(in srgb, var(--state-changeover) 70%, var(--text));
}

/* In-scene factory labels: smaller and plainer than the site labels (11 px is
   the smallest text size of the twin) */
.twin-label-text.flat {
  padding: 0 6px;
  border-radius: 6px;
  font-size: 0.6875rem;
  box-shadow: 0 1px 3px var(--shadow);
}

.twin-label-text.flat.area {
  font-size: 0.75rem;
}

.twin-label-text.flat.cell {
  font-weight: 500;
}

.twin-label-text.flat.building {
  font-size: 0.75rem;
  font-weight: 600;
}

.twin-label-text.flat.building small {
  margin-left: 6px;
  color: var(--muted);
  font-size: 0.6875rem;
  font-weight: 400;
}

.twin-label-text.flat.pad {
  border-style: dashed;
  color: var(--muted);
}

/* The loading label above a vehicle: solid, in the accent, never dashed */
.twin-label-text.flat.prop {
  border-color: var(--primary);
  font-weight: 600;
}
</style>
