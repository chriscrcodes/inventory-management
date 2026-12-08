<script setup>
import { ref, computed, watch, onBeforeUnmount } from "vue";
import { useI18n } from "../../composables/useI18n";
import { useHierarchy } from "../../composables/useHierarchy";
import { useShipmentText } from "../../composables/useShipmentText";
import { useFactoryText } from "../../composables/useFactoryText";

const props = defineProps({
  events: { type: Array, required: true }, // newest first, unique seq
  sites: { type: Array, required: true },
  mode: { type: String, required: true }, // 'globe' | 'region' | 'site'
  activeSiteId: { type: String, default: null },
  // The selected hierarchy node: enables the "This node" scope
  nodeId: { type: String, default: null },
});

const { t, translateWarehouse, translateProductName, translateCustomerName } =
  useI18n();

const { categoryLabel, byId, labelOf } = useHierarchy();
const tx = useShipmentText();
const ft = useFactoryText();

const SHOWN = 30;
const ANNOUNCE_EVERY_MS = 3000;

const inWarehouse = computed(() => props.mode === "site"); // any site floor
// Scope toggles: 'site' (default inside a site), 'all', or 'node' (the
// selected hierarchy node and everything below it). The two toggles are
// mutually exclusive; pressing the active one returns to the default.
const scope = ref("site");
const node = computed(() => (props.nodeId ? byId(props.nodeId) : null));
const effectiveScope = computed(() => {
  if (scope.value === "node" && node.value) return "node";
  if (scope.value === "all" || !inWarehouse.value) return "all";
  return "site";
});
const showAll = computed(() => effectiveScope.value === "all");
const allSitesMode = showAll;
const nodeMode = computed(() => effectiveScope.value === "node");
const toggleScope = (next) => {
  scope.value = scope.value === next ? "site" : next;
};

// Does the event concern the node or anything below it? Events carry the
// hierarchy node id they are about (params.node); site nodes also match by
// the event's site (that covers events without a node, e.g. trucks).
const inNode = (ev, n) => {
  if (n.level === "enterprise") return true;
  if (n.level === "site") return ev.site === n.id;
  const id = ev.params?.node;
  if (!id) return false;
  const evNode = byId(id);
  return evNode
    ? evNode.path_ids.includes(n.id)
    : id === n.id || id.startsWith(`${n.id}/`);
};

const scoped = computed(() => {
  if (effectiveScope.value === "node")
    return props.events.filter((e) => inNode(e, node.value));
  if (effectiveScope.value === "site")
    return props.events.filter((e) => e.site === props.activeSiteId);
  return props.events;
});
const rows = computed(() => scoped.value.slice(0, SHOWN));

const siteName = (id) => {
  // Hierarchy name first (factories are localised through their city key)
  const label = tx.siteLabel(id);
  if (label && label !== id) return label;
  const s = props.sites.find((x) => x.id === id);
  return s ? translateWarehouse(s.name) : id;
};

// 'sf-in1' -> 'IN-1', 'tyo-out2' -> 'OUT-2'; anything else is shown as is
const dockLabel = (id) => {
  const m = /-(in|out)(\d+)$/.exec(id || "");
  return m ? `${m[1].toUpperCase()}-${m[2]}` : id || "";
};

// 'sf-fl1' -> 'Forklift 1', 'lon-agv2' -> 'AGV 2'
const vehicleLabel = (id) => {
  const m = /-(fl|agv)(\d+)$/.exec(id || "");
  if (!m) return id || "";
  return t(`twin.vehicle.${m[1] === "fl" ? "forklift" : "agv"}`, { n: m[2] });
};

// Some events carry optional params. Pick the wording variant that reads
// naturally without them instead of printing "undefined" or "null".
const variantKey = (ev) => {
  const p = ev.params || {};
  const key = ev.text_key;
  const hasItem = !!(p.name || p.sku);
  switch (key) {
    case "twin.events.truck.arrived":
      if (p.order) return key;
      return hasItem ? `${key}Item` : `${key}Plain`;
    case "twin.events.truck.docked":
    case "twin.events.truck.departed":
      return p.order ? key : `${key}Plain`;
    case "twin.events.shipment.loading":
    case "twin.events.shipment.departed":
    case "twin.events.shipment.arrived":
      // Restocking shipments name their order instead of the cargo
      return p.restock ? `${key}Restock` : key;
    case "twin.events.order.backordered":
      return hasItem ? key : `${key}Plain`;
    default:
      return key;
  }
};

const eventText = (ev) => {
  const p = ev.params || {};
  const params = {
    ...p,
    dock: dockLabel(p.dock),
    vehicle: vehicleLabel(p.vehicle),
    // Product names are translated by the same helper as the rest of the app;
    // fall back to the SKU when the name is missing
    name: p.name ? translateProductName(p.name) : p.sku || "",
    customer: p.customer ? translateCustomerName(p.customer) : "",
  };
  // Factory events name hierarchy nodes by id: show the localised labels
  if (/^(cell|line|production)\./.test(ev.type || "")) {
    const n = byId(p.node);
    const line = byId(p.line) || (n?.level === "cell" ? byId(n.parent) : null);
    params.node = n ? labelOf(n) : p.node || "";
    params.line = line ? labelOf(line) : "";
    params.site = siteName(ev.site);
    params.oee = typeof p.oee === "number" ? ft.fmtRatio(p.oee) : "";
    params.category = p.category ? categoryLabel(p.category) : "";
  }
  // Shipment events carry site ids and a mode code: show localised names
  if (ev.type?.startsWith("shipment.")) {
    params.mode = p.mode ? tx.modeLabel(p.mode) : "";
    params.from = tx.siteLabel(p.from);
    params.to = tx.siteLabel(p.to);
    params.label = p.label ? categoryLabel(p.label) : "";
  }
  const key = variantKey(ev);
  const text = t(key, params);
  // t() echoes the key when it is missing (e.g. an event type newer than this
  // client): show a generic line instead of a raw key
  return text === key ? t("twin.events.unknown", { type: ev.type }) : text;
};

const timeLabel = (ev) => {
  // Sim time is an ISO string without a zone: take HH:MM:SS verbatim
  const m = /T(\d{2}:\d{2}:\d{2})/.exec(ev?.t || "");
  return m ? m[1] : "--:--:--";
};

// ---- screen-reader mirror of the newest event, one announcement per 3 s -------
const liveText = ref("");
let lastAnnounce = 0;
let announceTimer = 0;
const announceNewest = () => {
  announceTimer = 0;
  const ev = rows.value[0];
  if (!ev) return;
  lastAnnounce = Date.now();
  liveText.value = `${timeLabel(ev)} ${eventText(ev)}`;
};
watch(
  () => rows.value[0]?.seq,
  (seq) => {
    if (seq == null || announceTimer) return;
    const wait = ANNOUNCE_EVERY_MS - (Date.now() - lastAnnounce);
    // Within the window: schedule once; it announces whatever is newest then
    if (wait > 0) announceTimer = setTimeout(announceNewest, wait);
    else announceNewest();
  },
);
onBeforeUnmount(() => clearTimeout(announceTimer));
</script>

<template>
  <section class="glass feed" :aria-label="t('twin.feed.title')">
    <header class="feed-head">
      <h3 class="feed-title">
        {{ t("twin.feed.title") }}
        <span class="feed-count" :title="t('twin.feed.countLabel')"
          >({{ scoped.length }})</span
        >
      </h3>
      <span class="toggles">
        <button
          v-if="node"
          type="button"
          class="chip-toggle"
          :aria-pressed="nodeMode"
          :title="t('twin.feed.thisNodeHint')"
          @click="toggleScope('node')"
        >
          {{ t("twin.feed.thisNode") }}
        </button>
        <button
          v-if="inWarehouse"
          type="button"
          class="chip-toggle"
          :aria-pressed="showAll && scope === 'all'"
          @click="toggleScope('all')"
        >
          {{ t("twin.feed.allSites") }}
        </button>
      </span>
    </header>

    <ol class="feed-list" :aria-label="t('twin.feed.listLabel')">
      <li
        v-for="ev in rows"
        :key="ev.seq"
        class="feed-row"
        :class="`sev-${ev.severity || 'info'}`"
        :title="eventText(ev)"
      >
        <span class="meta">
          <span class="time">{{ timeLabel(ev) }}</span>
          <span class="sev">{{
            t(`twin.severity.${ev.severity || "info"}`)
          }}</span>
        </span>
        <span class="body">
          <span v-if="allSitesMode" class="site-chip">{{
            siteName(ev.site)
          }}</span>
          {{ eventText(ev) }}
        </span>
      </li>
      <li v-if="!rows.length" class="feed-empty">
        {{ t("twin.feed.empty") }}
      </li>
    </ol>

    <p class="sr-only" role="status" aria-live="polite">{{ liveText }}</p>
  </section>
</template>

<style scoped>
.glass {
  background: color-mix(in srgb, var(--surface) 80%, transparent);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 4px 16px var(--shadow);
  color: var(--text);
}

/* Fixed basis so the panel never changes size as events arrive */
.feed {
  display: flex;
  flex: 0 1 24rem;
  flex-direction: column;
  min-height: 0;
  padding: 0.5rem 0.5rem 0.5rem 0.75rem;
}

.feed-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0 0.25rem 0.375rem 0;
}

.feed-title {
  margin: 0;
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--muted);
}

.feed-count {
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}

.toggles {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.25rem;
}

.chip-toggle {
  padding: 0.0625rem 0.5rem;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 0.6875rem;
  cursor: pointer;
}

.chip-toggle[aria-pressed="true"] {
  border-color: var(--primary);
  background: var(--primary);
  color: var(--on-primary);
}

.chip-toggle:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

.feed-list {
  flex: 1;
  min-height: 0;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}

/* Fixed row height: prepending a row never reflows the others */
.feed-row {
  display: grid;
  grid-template-columns: 4.25rem minmax(0, 1fr);
  align-items: center;
  gap: 0.5rem;
  box-sizing: border-box;
  height: 2.75rem;
  padding-left: 0.5rem;
  border-left: 3px solid var(--link);
  border-bottom: 1px solid var(--border-subtle);
  font-size: 0.75rem;
  line-height: 1.25;
}

.feed-row.sev-warn {
  border-left-color: var(--warning-text);
}
.feed-row.sev-alert {
  border-left-color: var(--danger-text);
  background: color-mix(in srgb, var(--danger-text) 9%, transparent);
  font-weight: 600;
}

.meta {
  display: flex;
  flex-direction: column;
  font-variant-numeric: tabular-nums;
}

.time {
  font-size: 0.6875rem;
  color: var(--muted);
}

.sev {
  font-size: 0.625rem;
  font-weight: 600;
  color: var(--muted);
}
/* Warn / alert rows are tinted: muted text there falls under 4.5:1 in light */
.sev-warn .time,
.sev-alert .time,
.sev-warn .site-chip,
.sev-alert .site-chip {
  color: var(--text-2);
}
.sev-warn .sev {
  color: color-mix(in srgb, var(--warning-text) 70%, var(--text));
}
.sev-alert .sev {
  color: color-mix(in srgb, var(--danger-text) 70%, var(--text));
}

.body {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.site-chip {
  display: inline-block;
  margin-right: 0.25rem;
  padding: 0 0.375rem;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  color: var(--muted);
  font-size: 0.625rem;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
}

.feed-empty {
  padding: 0.75rem 0.25rem;
  color: var(--muted);
  font-size: 0.8125rem;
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
</style>
