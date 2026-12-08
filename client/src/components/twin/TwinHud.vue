<script setup>
import { ref, computed, watch, onBeforeUnmount } from "vue";
import { useI18n } from "../../composables/useI18n";
import { useHierarchy } from "../../composables/useHierarchy";
import TwinFeed from "./TwinFeed.vue";
import TwinInspector from "./TwinInspector.vue";
import TwinShipments from "./TwinShipments.vue";
import TwinShipmentCard from "./TwinShipmentCard.vue";
import ModeGlyph from "./ModeGlyph.vue";
import { useFactoryText } from "../../composables/useFactoryText";

const props = defineProps({
  mode: { type: String, required: true }, // 'globe' | 'region' | 'site'
  sites: { type: Array, required: true },
  kpis: { type: Object, required: true },
  siteData: { type: Object, required: true },
  inventory: { type: Object, required: true }, // Map sku -> /api/inventory row
  selectedSiteId: { type: String, default: null },
  selectedNodeId: { type: String, default: null }, // hierarchy node shown in the inspector
  activeSiteId: { type: String, default: null }, // site shown in warehouse mode
  loading: { type: Boolean, default: false },
  error: { type: String, default: null },
  busy: { type: Boolean, default: false },
  events: { type: Array, default: () => [] },
  connection: { type: String, default: "connecting" },
  paused: { type: Boolean, default: false },
  prefersReducedMotion: { type: Boolean, default: false },
  shipments: { type: Array, default: () => [] },
  recentShipments: { type: Array, default: () => [] },
  selectedShipment: { type: Object, default: null }, // summary of the selection
  // Factory floors (fetched on entry): siteId -> snapshot site / live block
  factorySites: { type: Object, default: () => ({}) },
  factoryBlocks: { type: Object, default: () => ({}) },
  factoryLoading: { type: Boolean, default: false },
  factoryError: { type: String, default: null },
});
const emit = defineEmits([
  "enter-site",
  "reset-view",
  "open-rack",
  "highlight-rack",
  "select-node",
  "retry",
  "retry-factory",
  "hover-node",
  "focus-shipment",
  "close-shipment",
  "toggle-pause",
]);

const { t, translateWarehouse, translateProductName, currentLocale } =
  useI18n();

const { countsOf, byId, labelOf, classLabel, categoryLabel, joinList } =
  useHierarchy();
const ft = useFactoryText();
const CELL_STATE_CODES = [0, 1, 2, 3, 4, 5];

// Factories are not in the snapshot: they get their own short block
const warehouses = computed(() =>
  props.sites.filter((s) => s.kind !== "factory"),
);
const factories = computed(() =>
  props.sites
    .filter((s) => s.kind === "factory")
    .map((s) => {
      const node = byId(s.id);
      return {
        site: s,
        name: node ? labelOf(node) : s.name,
        categories: joinList((s.categories || []).map(categoryLabel)),
        counts: node ? countsOf(node) : null,
      };
    }),
);

const inspectorOpen = ref(true);
const site = computed(
  () => props.sites.find((s) => s.id === props.activeSiteId) || null,
);
const inFactory = computed(
  () => props.mode === "site" && site.value?.kind === "factory",
);
const inWarehouse = computed(() => props.mode === "site" && !inFactory.value);
const factoryName = computed(() => {
  const n = site.value && byId(site.value.id);
  return n ? labelOf(n) : site.value?.name || "";
});
const factoryKpis = computed(
  () => props.factoryBlocks[props.activeSiteId]?.kpis || null,
);
// Cells of the entered factory grouped by line (keyboard-accessible list)
const cellGroups = computed(() => {
  const layout = props.factorySites[props.activeSiteId]?.layout;
  const block = props.factoryBlocks[props.activeSiteId];
  if (!layout) return [];
  return (layout.lines || []).map((line) => {
    const node = byId(line.id);
    return {
      id: line.id,
      name: node ? labelOf(node) : line.name,
      cells: (layout.cells || [])
        .filter((c) => c.line_id === line.id)
        .sort((a, b) => a.order - b.order)
        .map((c) => {
          const cn = byId(c.id);
          const code = block?.cells?.[c.id]?.state ?? null;
          return {
            id: c.id,
            name: cn ? labelOf(cn) : c.name,
            cls: cn ? classLabel(cn) : c.cls,
            key: code === null ? "idle" : ft.stateKey(code),
            text: code === null ? "-" : ft.stateLabel(code),
          };
        }),
    };
  });
});
const cellCount = computed(() =>
  cellGroups.value.reduce((n, g) => n + g.cells.length, 0),
);
const layoutOf = computed(
  () => props.factorySites[props.activeSiteId]?.layout || null,
);
const siteKpis = computed(() => props.kpis[props.activeSiteId] || {});
const racks = computed(() =>
  (props.siteData[props.activeSiteId]?.layout?.racks || []).filter(
    (r) => r.kind === "sku",
  ),
);
// The Enter button is shown for the selected site, warehouse or factory
const selectedSite = computed(
  () => props.sites.find((x) => x.id === props.selectedSiteId) || null,
);
const selectedSiteName = computed(() => {
  const s = selectedSite.value;
  if (!s) return "";
  if (s.kind !== "factory") return translateWarehouse(s.name);
  const n = byId(s.id);
  return n ? labelOf(n) : s.name;
});

// Narrow screens: the feed is a bottom sheet toggled by a button
const narrowQuery = window.matchMedia("(max-width: 720px)");
const narrow = ref(narrowQuery.matches);
const feedOpen = ref(false);
// Narrow screens start with the inspector collapsed (it would cover the overview)
inspectorOpen.value = !narrow.value;
const onNarrow = (e) => (narrow.value = e.matches);
narrowQuery.addEventListener("change", onNarrow);
onBeforeUnmount(() => narrowQuery.removeEventListener("change", onNarrow));

const connLabel = computed(() => t(`twin.connection.${props.connection}`));

const fmtPct = (v) => (typeof v === "number" ? `${v.toFixed(1)}%` : "-");
const rackName = (rack) => {
  const row = props.inventory.get(rack.sku);
  return row ? translateProductName(row.name) : rack.sku;
};

// Local time at the site, ticking once per second while the panel is shown
const now = ref(Date.now());
let timer = 0;
watch(
  inWarehouse,
  (on) => {
    clearInterval(timer);
    if (on) {
      now.value = Date.now();
      timer = setInterval(() => (now.value = Date.now()), 1000);
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => clearInterval(timer));

const localTime = computed(() => {
  if (!site.value?.tz) return "-";
  try {
    return new Intl.DateTimeFormat(
      currentLocale.value === "ja" ? "ja-JP" : "en-US",
      {
        timeZone: site.value.tz,
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
        timeZoneName: "short",
      },
    ).format(now.value);
  } catch {
    return "-"; // unknown tz string: show a dash rather than throw
  }
});
</script>

<template>
  <section
    v-if="!inWarehouse && !inFactory"
    class="glass twin-panel"
    :aria-label="t('twin.kpiTitle')"
  >
    <h3 class="panel-title">{{ t("twin.kpiTitle") }}</h3>
    <table v-if="warehouses.length" class="kpi-table">
      <thead>
        <tr>
          <th scope="col">{{ t("twin.kpi.warehouse") }}</th>
          <th scope="col" class="num">{{ t("twin.kpi.openOrders") }}</th>
          <th scope="col" class="num">{{ t("twin.kpi.inTransit") }}</th>
          <th scope="col" class="num">{{ t("twin.kpi.lowStock") }}</th>
          <th scope="col" class="num">{{ t("twin.kpi.utilisation") }}</th>
          <th scope="col" class="num">{{ t("twin.kpi.trucksDocked") }}</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="s in warehouses"
          :key="s.id"
          :class="{ selected: selectedSiteId === s.id }"
        >
          <th scope="row">
            <button
              type="button"
              class="site-btn"
              :aria-label="
                t('twin.enterSite', { name: translateWarehouse(s.name) })
              "
              @click="emit('enter-site', s.id)"
            >
              {{ translateWarehouse(s.name) }}
            </button>
          </th>
          <td class="num">{{ kpis[s.id]?.open_orders ?? "-" }}</td>
          <td class="num">{{ kpis[s.id]?.in_transit ?? "-" }}</td>
          <td class="num">{{ kpis[s.id]?.low_stock_count ?? "-" }}</td>
          <td class="num">{{ fmtPct(kpis[s.id]?.utilisation_pct) }}</td>
          <td class="num">{{ kpis[s.id]?.trucks_docked ?? "-" }}</td>
        </tr>
      </tbody>
    </table>
    <p v-else-if="loading" class="state-msg" role="status">
      {{ t("twin.loading") }}
    </p>
    <div v-else-if="error" class="state-msg" role="alert">
      <p>{{ error }}</p>
      <button type="button" class="btn primary" @click="emit('retry')">
        {{ t("twin.retry") }}
      </button>
    </div>
    <template v-if="factories.length">
      <h4 class="sub-title">
        {{ t("twin.factories.title") }}
        <span class="chip-demo">{{ t("twin.demo.chip") }}</span>
      </h4>
      <ul class="factory-list">
        <li v-for="f in factories" :key="f.site.id">
          <button
            type="button"
            class="site-btn"
            :aria-label="t('twin.factories.show', { name: f.name })"
            @click="emit('select-node', f.site.id)"
          >
            {{ f.name }}
          </button>
          <span class="factory-meta"
            >{{ f.categories
            }}<template v-if="f.counts">
              &middot; {{ t("twin.factories.lines") }}
              {{ f.counts.lines }} &middot; {{ t("twin.factories.cells") }}
              {{ f.counts.cells }}</template
            ></span
          >
        </li>
      </ul>
    </template>
    <p v-if="factoryLoading" class="state-msg" role="status">
      {{ t("twin.factory.loading") }}
    </p>
    <div v-else-if="factoryError" class="state-msg" role="alert">
      <p>{{ factoryError }}</p>
      <button type="button" class="btn" @click="emit('retry-factory')">
        {{ t("twin.retry") }}
      </button>
    </div>
    <button
      v-if="selectedSite"
      type="button"
      class="btn primary enter-btn"
      :disabled="busy || factoryLoading"
      @click="emit('enter-site', selectedSite.id)"
    >
      {{
        selectedSite.kind === "factory"
          ? t("twin.factory.enter")
          : t("twin.enterWarehouse")
      }}: {{ selectedSiteName }}
      <span
        v-if="selectedSite.kind === 'factory'"
        class="chip-demo on-primary"
        >{{ t("twin.demo.chip") }}</span
      >
    </button>
  </section>

  <section
    v-else-if="inFactory && site"
    v-show="!(narrow && feedOpen)"
    class="glass twin-panel site-panel"
    :aria-label="t('twin.factory.panelTitle', { name: factoryName })"
  >
    <h3 class="panel-title">
      {{ t("twin.factory.panelTitle", { name: factoryName }) }}
      <span class="chip-demo">{{ t("twin.demo.chip") }}</span>
    </h3>
    <dl class="site-kpis factory-kpis">
      <div class="kv">
        <dt>{{ t("twin.kpi.factory.linesRunning") }}</dt>
        <dd>{{ ft.fmtInt(factoryKpis?.lines_running) }}</dd>
      </div>
      <div class="kv">
        <dt>{{ t("twin.kpi.factory.avgOee") }}</dt>
        <dd>{{ ft.fmtRatio(factoryKpis?.avg_oee) }}</dd>
      </div>
      <div class="kv" :class="{ alert: factoryKpis?.down_cells > 0 }">
        <dt>{{ t("twin.kpi.factory.downCells") }}</dt>
        <dd>{{ ft.fmtInt(factoryKpis?.down_cells) }}</dd>
      </div>
      <div class="kv">
        <dt>{{ t("twin.kpi.factory.runningCells") }}</dt>
        <dd>{{ ft.fmtInt(factoryKpis?.running_cells) }}</dd>
      </div>
      <div class="kv">
        <dt>{{ t("twin.kpi.factory.palletsShipped") }}</dt>
        <dd>{{ ft.fmtInt(factoryKpis?.pallets_shipped) }}</dd>
      </div>
    </dl>
    <button
      type="button"
      class="btn"
      :disabled="busy"
      @click="emit('reset-view')"
    >
      {{ t("twin.resetView") }}
    </button>
  </section>

  <section
    v-else-if="inWarehouse && site"
    v-show="!(narrow && feedOpen)"
    class="glass twin-panel site-panel"
    :aria-label="
      t('twin.site.panelTitle', { name: translateWarehouse(site.name) })
    "
  >
    <h3 class="panel-title">
      {{ t("twin.site.panelTitle", { name: translateWarehouse(site.name) }) }}
    </h3>
    <dl class="site-kpis">
      <div class="kv time">
        <dt>{{ t("twin.site.localTime") }}</dt>
        <dd>{{ localTime }}</dd>
      </div>
      <div class="kv">
        <dt>{{ t("twin.kpi.openOrders") }}</dt>
        <dd>{{ siteKpis.open_orders ?? "-" }}</dd>
      </div>
      <div class="kv">
        <dt>{{ t("twin.kpi.inTransit") }}</dt>
        <dd>{{ siteKpis.in_transit ?? "-" }}</dd>
      </div>
      <div class="kv">
        <dt>{{ t("twin.kpi.lowStock") }}</dt>
        <dd>{{ siteKpis.low_stock_count ?? "-" }}</dd>
      </div>
      <div class="kv">
        <dt>{{ t("twin.kpi.utilisation") }}</dt>
        <dd>{{ fmtPct(siteKpis.utilisation_pct) }}</dd>
      </div>
      <div class="kv">
        <dt>{{ t("twin.kpi.trucksDocked") }}</dt>
        <dd>{{ siteKpis.trucks_docked ?? "-" }}</dd>
      </div>
    </dl>
    <button
      type="button"
      class="btn"
      :disabled="busy"
      @click="emit('reset-view')"
    >
      {{ t("twin.resetView") }}
    </button>
  </section>

  <!-- Wide screens: bottom-left above the legend. Narrow: inside the bottom
       sheet below, so it never overlaps the inspector or the feed. -->
  <TwinShipments
    v-if="mode !== 'site' && !narrow"
    class="ship-slot"
    :shipments="shipments"
    :recent="recentShipments"
    :selected-id="selectedShipment?.id || null"
    @focus="emit('focus-shipment', $event)"
  />

  <div
    class="twin-right"
    :class="{ 'sheet-open': narrow && feedOpen, 'factory-view': inFactory }"
  >
    <TwinShipmentCard
      v-if="selectedShipment && mode !== 'site'"
      :shipment="selectedShipment"
      @close="emit('close-shipment')"
    />
    <TwinShipments
      v-if="mode !== 'site' && narrow && !feedOpen"
      :shipments="shipments"
      :recent="recentShipments"
      :selected-id="selectedShipment?.id || null"
      :start-open="false"
      @focus="emit('focus-shipment', $event)"
    />
    <TwinInspector
      :node-id="selectedNodeId"
      :kpis="kpis"
      :site-data="siteData"
      :inventory="inventory"
      :factory-blocks="factoryBlocks"
      :open="inspectorOpen"
      @toggle="inspectorOpen = $event"
      @open-rack="emit('open-rack', $event)"
    />
    <details v-if="inWarehouse && site" class="glass racks-panel">
      <summary>{{ t("twin.racks.title", { count: racks.length }) }}</summary>
      <div class="racks-scroll">
        <table class="kpi-table racks-table">
          <thead>
            <tr>
              <th scope="col">{{ t("twin.racks.sku") }}</th>
              <th scope="col">{{ t("twin.racks.name") }}</th>
              <th scope="col" class="num">{{ t("twin.racks.qty") }}</th>
              <th scope="col">{{ t("twin.racks.status") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in racks" :key="r.id">
              <th scope="row">
                <button
                  type="button"
                  class="site-btn"
                  :aria-label="
                    t('twin.racks.open', { sku: r.sku, name: rackName(r) })
                  "
                  @click="emit('open-rack', r)"
                  @focus="emit('highlight-rack', r.id)"
                  @blur="emit('highlight-rack', null)"
                  @mouseenter="emit('highlight-rack', r.id)"
                  @mouseleave="emit('highlight-rack', null)"
                >
                  {{ r.sku }}
                </button>
              </th>
              <td>{{ rackName(r) }}</td>
              <td class="num">{{ r.qty_live }}</td>
              <td>
                <span class="status-chip" :class="r.status">{{
                  t(`twin.status.${r.status}`)
                }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
    <details v-if="inFactory && site" class="glass racks-panel">
      <summary>
        {{ t("twin.factory.cellsTitle", { count: cellCount }) }}
      </summary>
      <div
        class="racks-scroll"
        role="group"
        :aria-label="t('twin.factory.cellsList')"
      >
        <div v-for="g in cellGroups" :key="g.id" class="cell-group">
          <h4 class="cell-line">{{ g.name }}</h4>
          <ul class="cell-list">
            <li v-for="c in g.cells" :key="c.id">
              <button
                type="button"
                class="site-btn cell-btn"
                :aria-label="ft.cellAria(c.name, c.cls, c.text)"
                @click="emit('select-node', c.id)"
                @focus="emit('hover-node', c.id)"
                @blur="emit('hover-node', null)"
                @mouseenter="emit('hover-node', c.id)"
                @mouseleave="emit('hover-node', null)"
              >
                {{ c.name }}
              </button>
              <span class="state-chip" :class="`st-${c.key}`">{{
                c.text
              }}</span>
            </li>
          </ul>
        </div>
      </div>
    </details>
    <TwinFeed
      v-show="!narrow || feedOpen"
      :events="events"
      :sites="sites"
      :mode="mode"
      :active-site-id="activeSiteId"
      :node-id="selectedNodeId"
    />
  </div>

  <div class="twin-status">
    <button
      v-if="narrow"
      type="button"
      class="feed-toggle"
      :aria-expanded="feedOpen"
      @click="feedOpen = !feedOpen"
    >
      {{ feedOpen ? t("twin.feed.hide") : t("twin.feed.show") }}
    </button>
    <button
      type="button"
      class="pause-btn"
      :class="{ prominent: prefersReducedMotion, on: paused }"
      :aria-pressed="paused"
      :title="t('twin.pause.hint')"
      @click="emit('toggle-pause')"
    >
      <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
        <path
          v-if="!paused"
          d="M2 1h2.2v8H2zM5.8 1H8v8H5.8z"
          fill="currentColor"
        />
        <path v-else d="M2.5 1 8.5 5 2.5 9z" fill="currentColor" />
      </svg>
      {{ t("twin.pause.label") }}
    </button>
    <span
      class="conn-pill"
      :class="connection"
      role="status"
      :aria-label="t('twin.connection.label', { status: connLabel })"
    >
      <span class="conn-dot" aria-hidden="true"></span>{{ connLabel }}
    </span>
  </div>

  <div
    class="glass twin-legend"
    :class="{ 'sheet-open': narrow && feedOpen }"
    role="group"
    :aria-label="t('twin.legend.title')"
  >
    <template v-if="inWarehouse">
      <span class="legend-item"
        ><span class="swatch sq ok"></span>{{ t("twin.legend.rackOk") }}</span
      >
      <span class="legend-item"
        ><span class="swatch sq low"></span>{{ t("twin.legend.rackLow") }}</span
      >
      <span class="legend-item"
        ><span class="swatch sq critical"></span
        >{{ t("twin.legend.rackCritical") }}</span
      >
      <span class="legend-item"
        ><span class="swatch sq filler"></span
        >{{ t("twin.legend.rackFiller") }}</span
      >
      <span class="legend-item"
        ><span class="swatch sq dock-in"></span
        >{{ t("twin.legend.dockInbound") }}</span
      >
      <span class="legend-item"
        ><span class="swatch sq dock-out"></span
        >{{ t("twin.legend.dockOutbound") }}</span
      >
    </template>
    <template v-else-if="inFactory">
      <span v-for="code in CELL_STATE_CODES" :key="code" class="legend-item"
        ><span class="swatch lamp" :class="`st-${ft.stateKey(code)}`"></span
        >{{ ft.stateLabel(code) }}</span
      >
      <span class="legend-item"
        ><span class="swatch sq dock-in"></span
        >{{ t("twin.legend.dockInbound") }}</span
      >
      <span class="legend-item"
        ><span class="swatch sq dock-out"></span
        >{{ t("twin.legend.dockOutbound") }}</span
      >
      <span class="legend-item"
        ><span class="swatch tech"></span
        >{{ t("twin.legend.technician") }}</span
      >
      <span class="legend-item"
        ><span class="swatch beacon"></span>{{ t("twin.legend.beacon") }}</span
      >
      <span v-if="layoutOf?.berth" class="legend-item"
        ><span class="swatch sq berth"></span>{{ t("twin.legend.berth") }}</span
      >
      <span v-if="layoutOf?.apron" class="legend-item"
        ><span class="swatch sq apron"></span>{{ t("twin.legend.apron") }}</span
      >
    </template>
    <template v-else>
      <span class="legend-item"
        ><span class="swatch swatch-site"></span
        >{{ t("twin.legend.site") }}</span
      >
      <span class="legend-item"
        ><span class="swatch swatch-factory"></span
        >{{ t("twin.legend.factory") }}</span
      >
      <span class="legend-item"
        ><span class="swatch swatch-land"></span
        >{{ t("twin.legend.land") }}</span
      >
      <!-- Mode glyph + lane sample: shape and line style, never colour alone -->
      <span v-for="m in ['plane', 'ship', 'truck']" :key="m" class="legend-item"
        ><ModeGlyph :mode="m" :size="13" /><svg
          class="lane"
          viewBox="0 0 24 4"
          width="24"
          height="4"
          aria-hidden="true"
        >
          <line
            x1="0"
            y1="2"
            x2="24"
            y2="2"
            stroke="currentColor"
            stroke-width="2"
            :stroke-dasharray="
              m === 'plane' ? '6 3' : m === 'truck' ? '1.5 3.5' : 'none'
            "
          /></svg
        >{{ t(`twin.legend.${m}`) }}</span
      >
    </template>
  </div>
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

.twin-panel {
  position: absolute;
  top: 1rem;
  left: 1rem;
  max-width: calc(100% - 2rem);
  padding: 0.75rem 1rem;
}

.panel-title {
  margin: 0 0 0.5rem;
  font-size: 0.875rem;
  color: var(--muted);
  font-weight: 600;
}

.kpi-table {
  border-collapse: collapse;
  font-size: 0.8125rem;
}

.kpi-table th,
.kpi-table td {
  padding: 0.375rem 0.5rem;
  text-align: left;
  font-weight: 400;
  border-bottom: 1px solid var(--border-subtle);
}

.kpi-table thead th {
  color: var(--muted);
  font-size: 0.6875rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.kpi-table tbody tr:last-child th,
.kpi-table tbody tr:last-child td {
  border-bottom: 0;
}

.kpi-table .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.kpi-table tr.selected {
  background: var(--surface-hover);
}

.site-btn {
  padding: 0;
  border: 0;
  background: none;
  color: var(--link);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}

.site-btn:focus-visible,
.btn:focus-visible,
.racks-panel summary:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

.sub-title {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin: 0.75rem 0 0.25rem;
  color: var(--muted);
  font-size: 0.75rem;
  font-weight: 600;
}

.chip-demo {
  padding: 0 0.375rem;
  border: 1px solid var(--link);
  border-radius: 999px;
  color: var(--link);
  font-size: 0.6875rem;
}

.factory-list {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 0.8125rem;
}

.factory-meta {
  margin-left: 0.5rem;
  color: var(--muted);
  font-size: 0.75rem;
}

.state-msg {
  margin: 0;
  font-size: 0.875rem;
  color: var(--muted);
}

.btn {
  padding: 0.375rem 0.875rem;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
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

.enter-btn {
  margin-top: 0.75rem;
}

.site-kpis {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.5rem 1.25rem;
  margin: 0 0 0.75rem;
}

.kv {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
}

.kv.time {
  grid-column: 1 / -1;
}

/* Down cells above zero: the value takes the danger colour and is bold */
.kv.alert dd {
  color: var(--danger-text);
  font-weight: 700;
}

.kv dt {
  font-size: 0.6875rem;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.kv dd {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

/* Right column: collapsible racks list on top, live feed below. Bottom edge
   leaves room for the connection pill. */
.twin-right {
  position: absolute;
  top: 1rem;
  right: 1rem;
  bottom: 3.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  width: min(320px, calc(100% - 2rem));
  pointer-events: none; /* only the panels themselves take the pointer */
}

.twin-right > * {
  pointer-events: auto;
}

.racks-panel {
  flex: none;
  padding: 0.5rem 0.75rem;
  font-size: 0.8125rem;
}

.racks-panel summary {
  cursor: pointer;
  font-weight: 600;
}

.racks-scroll {
  max-height: min(340px, 45vh);
  margin-top: 0.5rem;
  overflow-y: auto;
}

.racks-table th[scope="row"] {
  white-space: nowrap;
}

.status-chip {
  display: inline-block;
  padding: 0 0.375rem;
  white-space: nowrap;
  border-radius: 999px;
  border: 1px solid currentColor;
  font-size: 0.6875rem;
  font-weight: 600;
}

.status-chip.ok {
  color: var(--success-text);
}
.status-chip.low {
  color: var(--warning-text);
}
.status-chip.critical {
  color: var(--danger-text);
}

.twin-legend {
  position: absolute;
  left: 1rem;
  bottom: 1rem;
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  max-width: calc(100% - 22rem);
  padding: 0.5rem 0.875rem;
  font-size: 0.75rem;
}

.lane {
  flex: none;
}

.ship-slot {
  position: absolute;
  left: 1rem;
  bottom: 5.25rem;
  z-index: 1;
  width: min(380px, calc(100% - 2rem - min(320px, 100% - 2rem) - 1rem));
  /* Leave the top-left KPI panel clear: the list scrolls instead */
  max-height: max(9rem, calc(100% - 27rem));
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
}

.swatch {
  width: 10px;
  height: 10px;
  border-radius: 50%;
}

.swatch.sq {
  border-radius: 2px;
}

.swatch-site {
  background: var(--warning-text);
}

/* Factory markers are octahedra: a rotated square */
.swatch-factory {
  border-radius: 1px;
  background: var(--link);
  transform: rotate(45deg) scale(0.85);
}

.swatch-land {
  background: var(--link);
}

.swatch.ok {
  background: var(--success-text);
}
.swatch.low {
  background: var(--warning-text);
}
.swatch.critical {
  background: var(--danger-text);
}
/* Filler racks are drawn dim and slightly transparent in the scene */
.swatch.filler {
  background: var(--muted);
  opacity: 0.45;
}
.swatch.dock-in {
  background: var(--link);
}
.swatch.dock-out {
  background: var(--muted);
}
.swatch.tech {
  border-radius: 50%;
  background: var(--warning-text);
}
.swatch.beacon {
  border-radius: 50%;
  border: 2px solid var(--danger-text);
  background: transparent;
}
.swatch.berth {
  background: color-mix(in srgb, var(--link) 45%, var(--bg));
  border: 1px solid var(--link);
}
.swatch.apron {
  background: color-mix(in srgb, var(--muted) 45%, var(--bg));
  border: 1px solid var(--muted);
}

/* Cell state colours (shared variables, see App.vue) */
.swatch.lamp {
  border-radius: 2px;
}
.st-running {
  --st: var(--state-running);
}
.st-idle {
  --st: var(--state-idle);
}
.st-starved {
  --st: var(--state-starved);
}
.st-blocked {
  --st: var(--state-blocked);
}
.st-down {
  --st: var(--state-down);
}
.st-changeover {
  --st: var(--state-changeover);
}
.swatch.lamp {
  background: var(--st);
}
.state-chip {
  display: inline-block;
  margin-left: 0.5rem;
  padding: 0 0.375rem;
  border: 1px solid var(--st);
  border-radius: 999px;
  /* text a little toward --text: the pure state colours are < 4.5:1 on light */
  color: color-mix(in srgb, var(--st) 70%, var(--text));
  font-size: 0.6875rem;
  font-weight: 600;
  white-space: nowrap;
}

.cell-line {
  margin: 0.5rem 0 0.125rem;
  color: var(--muted);
  font-size: 0.6875rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.cell-list {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.cell-btn:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

.chip-demo.on-primary {
  margin-left: 0.375rem;
  border-color: currentColor;
  color: inherit;
}

.twin-status {
  position: absolute;
  right: 1rem;
  bottom: 1rem;
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.conn-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.25rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface) 80%, transparent);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
  color: var(--text);
  font-size: 0.75rem;
  font-weight: 600;
}

.conn-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--muted);
}
.conn-pill.live .conn-dot {
  background: var(--success-text);
}
.conn-pill.reconnecting .conn-dot,
.conn-pill.connecting .conn-dot {
  background: var(--warning-text);
}
.conn-pill.offline .conn-dot {
  background: var(--danger-text);
}

.feed-toggle {
  padding: 0.25rem 0.75rem;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}

.pause-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.25rem 0.75rem;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}

/* Pressed: filled, so the state is not carried by the icon alone */
.pause-btn.on {
  border-color: var(--primary);
  background: var(--primary);
  color: var(--on-primary);
}

/* prefers-reduced-motion: the control is the way to stop motion, so make it
   easy to spot (accent border and weight); it never pauses on its own */
.pause-btn.prominent {
  border-color: var(--primary);
  border-width: 2px;
  font-weight: 700;
}

.pause-btn:focus-visible,
.feed-toggle:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

/* Keep the overview panel clear of the right column (inspector + feed):
   scroll sideways instead of overlapping when the stage is narrow */
@media (min-width: 721px) {
  .twin-panel {
    max-width: calc(100% - 2rem - min(320px, 100% - 2rem) - 1rem);
    overflow-x: auto;
  }
}

@media (max-width: 720px) {
  .twin-panel {
    right: 1rem;
    overflow-x: auto;
  }

  /* Inspector + feed become a bottom sheet above the legend and status row */
  .twin-right {
    top: auto;
    bottom: 5.5rem;
    left: 1rem;
    width: auto;
    max-height: 55%;
    overflow-y: auto; /* inspector + shipment card + list may exceed the sheet */
  }

  /* The factory legend has twice the items (4 rows at 390 px): lift the sheet */
  .twin-right.factory-view {
    bottom: 8.75rem;
    max-height: 50%; /* clear of the KPI panel above */
  }

  /* With the feed open the legend is hidden, so the sheet sits lower */
  .twin-right.sheet-open {
    bottom: 3.25rem;
  }

  /* Legend sits on its own row above the status row (side by side they
     overlapped the feed toggle at 390px) and is kept to a compact strip */
  .twin-legend {
    bottom: 3rem;
    max-width: calc(100% - 2rem);
    gap: 0.25rem 0.75rem;
    padding: 0.375rem 0.625rem;
    font-size: 0.6875rem;
  }

  /* Compact site panel: 3 KPI columns so it covers less of the scene */
  .site-kpis {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0.375rem 0.75rem;
    margin-bottom: 0.5rem;
  }

  .kv dd {
    font-size: 0.875rem;
  }

  .twin-panel {
    padding: 0.5rem 0.75rem;
  }

  /* The 4 factory KPIs stay on one row */
  .factory-kpis {
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 0.375rem 0.5rem;
  }

  /* Keep the title (and its Demo chip) clear of the Reset button */
  .site-panel .panel-title {
    padding-right: 5.5rem;
  }

  /* Reset button rides on the title row instead of adding a row of height */
  .site-panel .btn {
    position: absolute;
    top: 0.375rem;
    right: 0.75rem;
    padding: 0.25rem 0.625rem;
    font-size: 0.75rem;
  }

  .kv dt {
    font-size: 0.625rem;
    letter-spacing: 0;
  }

  .twin-legend.sheet-open {
    display: none;
  }
}
</style>
