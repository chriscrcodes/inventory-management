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
import { useHierarchy } from "../composables/useHierarchy";
import { useFactoryText } from "../composables/useFactoryText";
import { api } from "../api";
import { hasWebGL } from "../twin/webgl";
import TwinHud from "../components/twin/TwinHud.vue";
import TwinFallback from "../components/twin/TwinFallback.vue";
import TwinSearch from "../components/twin/TwinSearch.vue";
import TwinTree from "../components/twin/TwinTree.vue";
import TwinBreadcrumb from "../components/twin/TwinBreadcrumb.vue";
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
const emptyTwinState = () => ({
  mode: "globe",
  siteId: null,
  siteKind: null,
  focusId: null,
  tweening: false,
});
const twinState = ref(emptyTwinState());
// Tree drawer: open by default on wide screens, closed under 900 px
const drawerOpen = ref(!window.matchMedia("(max-width: 899px)").matches);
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

const selectNode = async (id) => {
  const node = hier.byId(id);
  if (!node) {
    // Hierarchy not loaded (should not happen): behave like the old site click
    selectedSiteId.value = id;
    engine?.flyTo(id);
    return;
  }
  const token = ++navToken;
  clearShipmentSelection();
  selectedNodeId.value = id;
  selectedSiteId.value = node.site_id || null;
  const name = hier.labelOf(node);
  const factory =
    sites.value.find((s) => s.id === node.site_id)?.kind === "factory";
  // A factory floor is fetched on first entry (and cached); both the 3D scene
  // and the 2D schematic need it
  if (factory && !(await ensureFactory(node.site_id))) return;
  if (token !== navToken || unmounted) return;
  if (useFallback.value) return;
  engine?.goToNode(id);
  // Entering a site is announced when the camera arrives (mode watcher)
  if (node.level === "site") return;
  announcement.value = !node.site_id
    ? t("twin.announce.globe")
    : t("twin.announce.focused", { name });
};
// Under 900 px the drawer overlays the stage, so picking a node closes it
const selectFromTree = (id) => {
  selectNode(id);
  if (window.matchMedia("(max-width: 899px)").matches) drawerOpen.value = false;
};
const onSiteClick = (id) => selectNode(id);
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
  selectedNodeId.value = null; // the inspector/breadcrumb now describe the shipment
  shipTip.value = null;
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
const enterSite = (id) => selectNode(id);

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
        selected: () => selectedNodeId.value,
        hierarchy: () => hier.levelCounts(),
        selectedShipment: () => selectedShipmentId.value,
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
  // An engine created after the snapshot (first load or 2D -> 3D) needs the
  // current active shipments and the selection
  engine.setShipments(activeShipmentRecords());
  pushPadLoading(true);
  engine.selectShipment(selectedShipmentId.value);
  engine.setPaused(paused.value);
};

const destroyEngine = () => {
  engine?.dispose();
  engine = null;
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
  engine.setSites(sites.value, labelEls);
  syncFilter();
};

watch(sites, pushSites);
watch(hier.nodes, (list) => engine?.setHierarchy(list));
watch(selectedSiteId, (id) => engine?.setSelectedSite(id));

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
    destroyEngine();
  } else {
    await nextTick(); // the canvas host exists again only after the re-render
    await initEngine();
  }
};

const onHighlight = (id) => engine?.highlightRack(id);
const onHoverNode = (id) => engine?.hoverNode(id);

// Escape leaves the warehouse / region; the modal handles its own Escape first
const onKeydown = (e) => {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  if (modalOpen.value) {
    closeModal();
    return;
  }
  // Escape deselects a shipment first (and stops the camera following it)
  if (selectedShipmentId.value) {
    clearShipmentSelection();
    return;
  }
  if (useFallback.value) return;
  const s = twinState.value;
  // Escape peels one layer: node focus -> site home view -> globe
  if (s.focusId) {
    if (s.mode === "site") {
      engine?.clearFocus();
      selectedNodeId.value = s.siteId;
    } else {
      selectNode(s.siteId); // factory region view: back to the site node
    }
    return;
  }
  if (s.mode !== "globe") {
    engine?.goGlobe();
    selectedNodeId.value = null;
  }
};

const resetView = () => {
  engine?.resetView();
  // Inside a site the reset also drops the node focus
  if (twinState.value.mode === "site")
    selectedNodeId.value = twinState.value.siteId;
};

onMounted(async () => {
  window.addEventListener("keydown", onKeydown);
  load();
  hier.load();
  ensureInventory();
  await initEngine();
});

onBeforeUnmount(() => {
  unmounted = true;
  reducedQuery.removeEventListener("change", onReducedChange);
  window.removeEventListener("keydown", onKeydown);
  stopTwin(); // closes the EventSource
  destroyEngine();
});

const mode = computed(() => twinState.value.mode);
const inFactory = computed(
  () => mode.value === "site" && twinState.value.siteKind === "factory",
);
const canvasLabel = computed(() =>
  inFactory.value
    ? t("twin.factory.canvasLabel", { name: activeSiteName.value })
    : mode.value === "site"
      ? t("twin.canvasLabelWarehouse", { name: activeSiteName.value })
      : t("twin.canvasLabel"),
);

// ---- factory floor: labels, polling, cell tooltip ------------------------------
// The factory whose counters are re-read now and then (the live states come
// from the stream): the entered floor, or in 2D the selected factory
const pollTarget = computed(() => {
  if (inFactory.value) return twinState.value.siteId;
  if (!useFallback.value) return null;
  const s = sites.value.find((x) => x.id === selectedSiteId.value);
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
watch([factoryLabelNodes, padLabelItems], async () => {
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
// Screen-reader announcement of the state change
const announcement = ref("");
watch(
  () => twinState.value.mode,
  (m, prev) => {
    if (m === "site") {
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
  <div class="twin-view">
    <div class="twin-bar">
      <h2 class="twin-title">{{ t("twin.title") }}</h2>
      <TwinSearch
        :shipments="shipments"
        @select="selectNode"
        @select-shipment="focusShipment"
      />
      <button
        type="button"
        class="toggle-btn"
        aria-controls="twin-drawer"
        :aria-expanded="drawerOpen"
        @click="drawerOpen = !drawerOpen"
      >
        {{ drawerOpen ? t("twin.tree.toggleHide") : t("twin.tree.toggleShow") }}
      </button>
      <button
        v-if="!webglUnavailable"
        type="button"
        class="toggle-btn"
        @click="toggleView"
      >
        {{ manual2d ? t("twin.switchTo3d") : t("twin.switchTo2d") }}
      </button>
    </div>
    <div class="twin-subbar">
      <TwinBreadcrumb :node-id="selectedNodeId" @select="selectNode" />
      <p class="twin-note">{{ t("twin.filterNote") }}</p>
    </div>
    <p v-if="hier.error.value" class="hier-error" role="alert">
      {{ hier.error.value }}
      <button type="button" class="toggle-btn" @click="hier.load()">
        {{ t("twin.retry") }}
      </button>
    </p>
    <p class="sr-only" role="status" aria-live="polite">{{ announcement }}</p>

    <div class="twin-body">
      <aside
        v-show="drawerOpen"
        id="twin-drawer"
        class="twin-drawer"
        :aria-label="t('twin.tree.title')"
      >
        <div class="drawer-head">
          <h3>{{ t("twin.tree.title") }}</h3>
          <button
            type="button"
            class="drawer-close"
            :aria-label="t('twin.tree.close')"
            :title="t('twin.tree.close')"
            @click="drawerOpen = false"
          >
            &times;
          </button>
        </div>
        <TwinTree
          :selected-id="selectedNodeId"
          :down-counts="downCounts"
          @select="selectFromTree"
        />
      </aside>
      <div class="twin-main">
        <TwinFallback
          v-if="useFallback"
          :sites="sites"
          :kpis="kpis"
          :site-data="siteData"
          :inventory="inventory"
          :selected-site-id="selectedSiteId"
          :selected-node-id="selectedNodeId"
          :loading="loading"
          :error="error"
          :factory-sites="factorySites"
          :factory-blocks="factoryBlocks"
          :factory-loading="factoryLoadingId !== null"
          :factory-error="factoryError"
          :notice="webglUnavailable ? t('twin.webglUnavailable') : null"
          :events="events"
          :shipments="shipments"
          :recent-shipments="recentShipments"
          :selected-shipment-id="selectedShipmentId"
          @select-node="selectNode"
          @focus-shipment="focusShipment"
          @open-rack="openRack"
          @retry="load"
          @retry-factory="retryFactory"
        />

        <div v-else class="twin-stage">
          <div
            ref="host"
            class="twin-canvas"
            role="img"
            :aria-label="canvasLabel"
          ></div>

          <div class="twin-labels" aria-hidden="true">
            <div
              v-for="site in sites"
              :key="site.id"
              :ref="(el) => setLabelEl(site.id, el)"
              class="twin-label"
            >
              <span
                class="twin-label-text"
                :class="{ active: selectedSiteId === site.id }"
                >{{ siteLabel(site)
                }}<span v-if="site.demo" class="twin-label-demo">{{
                  t("twin.demo.chip")
                }}</span></span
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

          <TwinHud
            :mode="mode"
            :sites="sites"
            :kpis="kpis"
            :site-data="siteData"
            :inventory="inventory"
            :selected-site-id="selectedSiteId"
            :selected-node-id="selectedNodeId"
            :active-site-id="twinState.siteId"
            :loading="loading"
            :error="error"
            :busy="twinState.tweening"
            :events="events"
            :connection="connection"
            :paused="paused"
            :prefers-reduced-motion="prefersReducedMotion"
            :factory-sites="factorySites"
            :factory-blocks="factoryBlocks"
            :factory-loading="factoryLoadingId !== null"
            :factory-error="factoryError"
            :shipments="shipments"
            :recent-shipments="recentShipments"
            :selected-shipment="selectedShipment"
            @focus-shipment="focusShipment"
            @toggle-pause="togglePause"
            @close-shipment="clearShipmentSelection"
            @enter-site="enterSite"
            @reset-view="resetView"
            @select-node="selectNode"
            @open-rack="openRack"
            @highlight-rack="onHighlight"
            @hover-node="onHoverNode"
            @retry="load"
            @retry-factory="retryFactory"
          />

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
            <span>{{ tx.cargoLabel(tipShipment) }}</span>
            <span>{{
              t("twin.shipment.tipUnits", {
                units: tipShipment.cargo?.units ?? "-",
              })
            }}</span>
            <span>{{ tx.routeText(tipShipment) }}</span>
            <span>{{
              tx.isLoading(tipShipment)
                ? `${tx.loadingText(tipShipment)}, ${tx.departsText(tipShipment)}`
                : tx.etaText(tipShipment)
            }}</span>
          </div>

          <div
            v-if="tipNode && inFactory"
            class="twin-tip"
            role="tooltip"
            :style="nodeTipStyle"
          >
            <strong
              >{{ tipNode.name }}
              <span class="tip-demo">{{ t("twin.demo.chip") }}</span></strong
            >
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
      </div>
    </div>

    <InventoryDetailModal
      :is-open="modalOpen"
      :inventory-item="modalItem"
      @close="closeModal"
    />
  </div>
</template>

<style scoped>
.twin-view {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.twin-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 1rem;
}

.twin-title {
  margin: 0;
  font-size: 1.25rem;
  color: var(--text);
}

.toggle-btn:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

.twin-subbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 1rem;
}

.hier-error {
  margin: 0;
  font-size: 0.8125rem;
  color: var(--danger-text);
}

.twin-note {
  flex: 1;
  margin: 0;
  font-size: 0.75rem;
  color: var(--muted);
}

.toggle-btn {
  padding: 0.25rem 0.75rem;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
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

/* Tree drawer: a left column on wide screens, an overlay under 900 px */
.twin-body {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
}

.twin-main {
  flex: 1;
  min-width: 0;
}

.twin-drawer {
  flex: none;
  width: 260px;
  height: clamp(520px, calc(100vh - 260px), 900px);
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
}

.drawer-head {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.5rem 0.75rem;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}

.drawer-head h3 {
  margin: 0;
  font-size: 0.875rem;
  color: var(--muted);
}

.drawer-close {
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--muted);
  font-size: 1.25rem;
  line-height: 1;
  cursor: pointer;
}

.drawer-close:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}

@media (max-width: 899px) {
  .twin-drawer {
    position: absolute;
    z-index: 20;
    top: 0;
    left: 0;
    width: min(300px, 82%);
    box-shadow: 0 8px 24px var(--shadow);
  }
}

.twin-stage {
  position: relative;
  height: clamp(520px, calc(100vh - 260px), 900px);
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 12px;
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
  padding: 0.125rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--text);
  font-size: 0.75rem;
  font-weight: 600;
  white-space: nowrap;
  box-shadow: 0 1px 4px var(--shadow);
}

.twin-label-demo {
  margin-left: 0.375rem;
  padding: 0 0.25rem;
  border: 1px solid var(--link);
  border-radius: 999px;
  color: var(--link);
  font-size: 0.625rem;
}

.twin-label-text.active {
  border-color: var(--primary);
}

.twin-tip {
  position: absolute;
  z-index: 3;
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  width: 240px;
  padding: 0.5rem 0.75rem;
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
  color: var(--success-text);
}
.tip-status.low {
  color: var(--warning-text);
}
.tip-status.critical {
  color: var(--danger-text);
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

.tip-demo {
  padding: 0 0.25rem;
  border: 1px solid var(--link);
  border-radius: 999px;
  color: var(--link);
  font-size: 0.625rem;
  font-weight: 600;
}

/* In-scene factory labels: smaller and plainer than the site labels */
.twin-label-text.flat {
  padding: 0 0.375rem;
  border-radius: 6px;
  font-size: 0.6875rem;
  font-weight: 600;
  box-shadow: 0 1px 3px var(--shadow);
}

.twin-label-text.flat.area {
  font-size: 0.8125rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.twin-label-text.flat.cell {
  font-weight: 500;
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
