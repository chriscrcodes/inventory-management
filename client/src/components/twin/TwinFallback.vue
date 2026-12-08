<script setup>
import { ref, computed } from "vue";
import { useI18n } from "../../composables/useI18n";
import { useHierarchy } from "../../composables/useHierarchy";
import TwinFeed from "./TwinFeed.vue";
import TwinInspector from "./TwinInspector.vue";
import ModeGlyph from "./ModeGlyph.vue";
import { useShipmentText } from "../../composables/useShipmentText";
import { useFactoryText } from "../../composables/useFactoryText";

// 2D replacement for the 3D view: used when WebGL is unavailable and as a
// manual accessible alternative. Pure DOM/CSS, no three.js.
const props = defineProps({
  sites: { type: Array, required: true },
  kpis: { type: Object, required: true },
  siteData: { type: Object, required: true },
  inventory: { type: Object, required: true }, // Map sku -> /api/inventory row
  selectedSiteId: { type: String, default: null },
  selectedNodeId: { type: String, default: null }, // hierarchy node for the inspector
  loading: { type: Boolean, default: false },
  error: { type: String, default: null },
  notice: { type: String, default: null },
  // Live events (newest first), read-only: the same feed as the 3D view
  events: { type: Array, default: () => [] },
  // Cargo shipments (summaries from useTwin): the globe layer does not exist here
  shipments: { type: Array, default: () => [] },
  recentShipments: { type: Array, default: () => [] },
  selectedShipmentId: { type: String, default: null },
  // Factory floors (fetched when a factory is selected): siteId -> site / block
  factorySites: { type: Object, default: () => ({}) },
  factoryBlocks: { type: Object, default: () => ({}) },
  factoryLoading: { type: Boolean, default: false },
  factoryError: { type: String, default: null },
});
const emit = defineEmits([
  "select-site",
  "select-node",
  "open-rack",
  "retry",
  "retry-factory",
  "focus-shipment",
]);
const ft = useFactoryText();
const tx = useShipmentText();
// Active first, then the last few arrivals (muted rows)
const shipRows = computed(() => [
  ...props.shipments.map((s) => ({ s, done: false })),
  ...props.recentShipments.slice(0, 5).map((s) => ({ s, done: true })),
]);

const { t, translateWarehouse, translateProductName } = useI18n();

const { byId, labelOf, classLabel, countsOf, categoryLabel, joinList } =
  useHierarchy();

// Warehouses and factories are listed separately; only warehouses have a layout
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
        caps: [s.caps?.port && "port", s.caps?.airfield && "airfield"].filter(
          Boolean,
        ),
        counts: node ? countsOf(node) : null,
      };
    }),
);

const inspectorOpen = ref(true);

// ---- factory line schematic ----------------------------------------------------
// One row per line (production lines first), one real button per cell,
// coloured by state AND labelled with the state text. It doubles as the
// keyboard-accessible cell list of the 3D view.
const activeFactory = computed(
  () =>
    props.sites.find(
      (s) => s.id === props.selectedSiteId && s.kind === "factory",
    ) || null,
);
const schematic = computed(() => {
  const site = activeFactory.value;
  const layout = site && props.factorySites[site.id]?.layout;
  if (!layout) return [];
  const block = props.factoryBlocks[site.id];
  return [...(layout.lines || [])]
    .sort((a, b) => (a.category ? 0 : 1) - (b.category ? 0 : 1))
    .map((line) => {
      const ln = byId(line.id);
      return {
        id: line.id,
        name: ln ? labelOf(ln) : line.name,
        cells: (layout.cells || [])
          .filter((c) => c.line_id === line.id)
          .sort((a, b) => a.order - b.order)
          .map((c) => {
            const cn = byId(c.id);
            const code = block?.cells?.[c.id]?.state ?? null;
            const name = cn ? labelOf(cn) : c.name;
            const cls = cn ? classLabel(cn) : c.cls;
            const text = code === null ? "-" : ft.stateLabel(code);
            return {
              id: c.id,
              name,
              key: code === null ? "idle" : ft.stateKey(code),
              text,
              label: ft.cellAria(name, cls, text),
            };
          }),
      };
    });
});
const activeFactoryName = computed(() => {
  const n = activeFactory.value && byId(activeFactory.value.id);
  return n ? labelOf(n) : activeFactory.value?.name || "";
});

// Default to the first warehouse so the heatmap is never empty. A selected
// factory has no layout, so the heatmap then follows the first warehouse.
const activeId = computed(() => {
  const picked = props.sites.find((s) => s.id === props.selectedSiteId);
  return picked && picked.kind !== "factory"
    ? picked.id
    : warehouses.value[0]?.id || null;
});

// Racks that belong to the selected hierarchy node (a slot's SKUs) get an
// outline in the heatmap, the 2D equivalent of the floor outline
const focusSkus = computed(() => {
  const n = props.selectedNodeId ? byId(props.selectedNodeId) : null;
  return n && n.site_id === activeId.value && n.level !== "site"
    ? new Set((n.skus || []).map((x) => x.sku))
    : new Set();
});
const activeSite = computed(
  () => props.sites.find((s) => s.id === activeId.value) || null,
);
const layout = computed(() => props.siteData[activeId.value]?.layout || null);

const fmtPct = (v) => (typeof v === "number" ? `${v.toFixed(1)}%` : "-");
const nameOf = (rack) => {
  const row = props.inventory.get(rack.sku);
  return row ? translateProductName(row.name) : rack.sku;
};

// Place racks on a grid: columns = distinct x (aisles), rows = distinct z
// (bays). Racks sharing x/z at different levels share a cell and are stacked.
const heat = computed(() => {
  const racks = layout.value?.racks || [];
  const key = (v) => Math.round(v * 10) / 10;
  const xs = [...new Set(racks.map((r) => key(r.x)))].sort((a, b) => a - b);
  const zs = [...new Set(racks.map((r) => key(r.z)))].sort((a, b) => a - b);
  const cells = new Map();
  for (const r of racks) {
    const col = xs.indexOf(key(r.x));
    const row = zs.indexOf(key(r.z));
    const id = `${col}:${row}`;
    if (!cells.has(id)) cells.set(id, { id, col, row, stack: [] });
    cells.get(id).stack.push(r);
  }
  for (const c of cells.values()) c.stack.sort((a, b) => a.level - b.level);
  return { cols: xs.length, cells: [...cells.values()] };
});

const dockCount = (kind) =>
  (layout.value?.docks || []).filter((d) => d.kind === kind).length;

const label = (rack) =>
  t("twin.fallback.openRack", {
    sku: rack.sku,
    name: nameOf(rack),
    qty: rack.qty_live,
    reorder: rack.reorder_point,
    status: t(`twin.status.${rack.status}`),
  });
</script>

<template>
  <div class="fallback">
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <p v-if="loading && !sites.length" class="state-msg" role="status">
      {{ t("twin.loading") }}
    </p>
    <div v-else-if="error" class="state-msg" role="alert">
      <p>{{ error }}</p>
      <button type="button" class="btn" @click="emit('retry')">
        {{ t("twin.retry") }}
      </button>
    </div>

    <section :aria-label="t('twin.fallback.sites')">
      <ul class="cards">
        <li v-for="s in warehouses" :key="s.id">
          <button
            type="button"
            class="card"
            :class="{ active: activeId === s.id }"
            :aria-pressed="activeId === s.id"
            @click="emit('select-node', s.id)"
          >
            <span class="card-name">{{ translateWarehouse(s.name) }}</span>
            <dl class="card-kpis">
              <div>
                <dt>{{ t("twin.kpi.openOrders") }}</dt>
                <dd>{{ kpis[s.id]?.open_orders ?? "-" }}</dd>
              </div>
              <div>
                <dt>{{ t("twin.kpi.inTransit") }}</dt>
                <dd>{{ kpis[s.id]?.in_transit ?? "-" }}</dd>
              </div>
              <div>
                <dt>{{ t("twin.kpi.lowStock") }}</dt>
                <dd>{{ kpis[s.id]?.low_stock_count ?? "-" }}</dd>
              </div>
              <div>
                <dt>{{ t("twin.kpi.utilisation") }}</dt>
                <dd>{{ fmtPct(kpis[s.id]?.utilisation_pct) }}</dd>
              </div>
            </dl>
          </button>
        </li>
      </ul>
    </section>

    <section v-if="factories.length" :aria-label="t('twin.factories.title')">
      <h3 class="heat-title">
        {{ t("twin.factories.title") }}
        <span class="chip-demo">{{ t("twin.demo.chip") }}</span>
      </h3>
      <ul class="cards">
        <li v-for="f in factories" :key="f.site.id">
          <button
            type="button"
            class="card"
            :class="{ active: selectedNodeId === f.site.id }"
            :aria-pressed="selectedNodeId === f.site.id"
            @click="emit('select-node', f.site.id)"
          >
            <span class="card-name"
              >{{ f.name }}
              <span class="chip-demo">{{ t("twin.demo.chip") }}</span></span
            >
            <dl class="card-kpis">
              <div class="wide">
                <dt>{{ t("twin.factories.categories") }}</dt>
                <dd>{{ f.categories || "-" }}</dd>
              </div>
              <div>
                <dt>{{ t("twin.factories.lines") }}</dt>
                <dd>{{ f.counts?.lines ?? "-" }}</dd>
              </div>
              <div>
                <dt>{{ t("twin.factories.cells") }}</dt>
                <dd>{{ f.counts?.cells ?? "-" }}</dd>
              </div>
              <div class="wide">
                <dt>{{ t("twin.inspector.capabilities") }}</dt>
                <dd>
                  {{
                    f.caps.length
                      ? joinList(f.caps.map((c) => t(`twin.inspector.${c}`)))
                      : "-"
                  }}
                </dd>
              </div>
            </dl>
          </button>
        </li>
      </ul>
    </section>

    <section
      v-if="activeFactory"
      class="schematic"
      :aria-label="t('twin.factory.schematic', { name: activeFactoryName })"
    >
      <h3 class="heat-title">
        {{ t("twin.factory.schematic", { name: activeFactoryName }) }}
        <span class="chip-demo">{{ t("twin.demo.chip") }}</span>
      </h3>
      <p class="hint">{{ t("twin.factory.schematicHint") }}</p>
      <p v-if="factoryLoading" class="state-msg" role="status">
        {{ t("twin.factory.loading") }}
      </p>
      <div v-else-if="factoryError" class="state-msg" role="alert">
        <p>{{ factoryError }}</p>
        <button type="button" class="btn" @click="emit('retry-factory')">
          {{ t("twin.retry") }}
        </button>
      </div>
      <p v-else-if="!schematic.length" class="hint">
        {{ t("twin.factory.noData") }}
      </p>
      <div v-else class="sch">
        <div
          v-for="row in schematic"
          :key="row.id"
          class="sch-row"
          role="group"
          :aria-label="t('twin.factory.lineRow', { name: row.name })"
        >
          <span class="sch-line">{{ row.name }}</span>
          <div class="sch-cells">
            <button
              v-for="c in row.cells"
              :key="c.id"
              type="button"
              class="sch-cell"
              :class="[`st-${c.key}`, { focus: selectedNodeId === c.id }]"
              :aria-label="c.label"
              :aria-pressed="selectedNodeId === c.id"
              @click="emit('select-node', c.id)"
            >
              <span class="sch-name">{{ c.name }}</span>
              <span class="sch-state">{{ c.text }}</span>
            </button>
          </div>
        </div>
      </div>
      <div
        class="legend"
        role="group"
        :aria-label="t('twin.legend.cellStates')"
      >
        <span v-for="code in 6" :key="code" class="legend-item"
          ><span class="sw lamp" :class="`st-${ft.stateKey(code - 1)}`"></span
          >{{ ft.stateLabel(code - 1) }}</span
        >
      </div>
    </section>

    <section :aria-label="t('twin.shipment.title')">
      <h3 class="heat-title">
        {{ t("twin.shipment.titleCount", { count: shipments.length }) }}
      </h3>
      <p class="hint">{{ t("twin.shipment.demoClockNote") }}</p>
      <p v-if="!shipRows.length" class="hint">{{ t("twin.shipment.empty") }}</p>
      <div v-else class="ship-scroll">
        <table class="ship-table">
          <caption class="sr-only">
            {{
              t("twin.shipment.listLabel")
            }}
          </caption>
          <thead>
            <tr>
              <th scope="col">{{ t("twin.shipment.col.mode") }}</th>
              <th scope="col">{{ t("twin.shipment.col.route") }}</th>
              <th scope="col">{{ t("twin.shipment.col.source") }}</th>
              <th scope="col">{{ t("twin.shipment.col.urgency") }}</th>
              <th scope="col" class="num">
                {{ t("twin.shipment.col.progress") }}
              </th>
              <th scope="col">{{ t("twin.shipment.col.eta") }}</th>
              <th scope="col" class="num">{{ t("twin.shipment.col.demo") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="r in shipRows"
              :key="r.s.id"
              :class="{ done: r.done, selected: selectedShipmentId === r.s.id }"
            >
              <th scope="row">
                <ModeGlyph :mode="r.s.mode" />
                {{ tx.modeLabel(r.s.mode) }}
                <span class="sid">{{ r.s.id }}</span>
              </th>
              <td>
                {{ tx.siteLabel(r.s.from) }}
                <span v-if="tx.isDemoSite(r.s.from)" class="chip-demo">{{
                  t("twin.demo.chip")
                }}</span>
                &gt; {{ tx.siteLabel(r.s.to) }}
                <span v-if="tx.isDemoSite(r.s.to)" class="chip-demo">{{
                  t("twin.demo.chip")
                }}</span>
              </td>
              <td>{{ tx.sourceLabel(r.s) }}</td>
              <td>{{ tx.urgencyLabel(r.s) }}</td>
              <td class="num">{{ r.done ? "100" : tx.percent(r.s) }}%</td>
              <!-- A loading ship/plane has not left its quay/apron yet -->
              <td>
                {{
                  r.done
                    ? tx.statusLabel(r.s)
                    : tx.isLoading(r.s)
                      ? `${tx.loadingText(r.s)}, ${tx.departsText(r.s)}`
                      : tx.etaText(r.s)
                }}
              </td>
              <td class="num">{{ r.done ? "-" : tx.demoLeft(r.s) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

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

    <section v-if="activeSite && layout" class="heat-wrap">
      <h3 class="heat-title">
        {{
          t("twin.fallback.heatmap", {
            name: translateWarehouse(activeSite.name),
          })
        }}
      </h3>
      <p class="hint">{{ t("twin.fallback.hint") }}</p>
      <div
        class="heat"
        role="group"
        :aria-label="
          t('twin.fallback.heatmap', {
            name: translateWarehouse(activeSite.name),
          })
        "
        :style="{ gridTemplateColumns: `repeat(${heat.cols}, minmax(0, 1fr))` }"
      >
        <div
          v-for="cell in heat.cells"
          :key="cell.id"
          class="cell"
          :style="{ gridColumn: cell.col + 1, gridRow: cell.row + 1 }"
        >
          <template v-for="r in cell.stack" :key="r.id">
            <button
              v-if="r.kind === 'sku'"
              type="button"
              class="seg"
              :class="[r.status, { focus: focusSkus.has(r.sku) }]"
              :aria-label="label(r)"
              :title="`${nameOf(r)} (${t('twin.fallback.level', { level: r.level + 1 })})`"
              @click="emit('open-rack', r)"
            >
              <span class="seg-sku">{{ r.sku }}</span>
              <span class="seg-status">{{ t(`twin.status.${r.status}`) }}</span>
            </button>
            <div
              v-else
              class="seg filler"
              role="img"
              :aria-label="t('twin.fallback.filler')"
            ></div>
          </template>
        </div>
      </div>
      <p class="hint">
        {{
          t("twin.fallback.docks", {
            inbound: dockCount("inbound"),
            outbound: dockCount("outbound"),
          })
        }}
      </p>
      <div class="legend" role="group" :aria-label="t('twin.legend.title')">
        <span class="legend-item"
          ><span class="sw ok"></span>{{ t("twin.legend.rackOk") }}</span
        >
        <span class="legend-item"
          ><span class="sw low"></span>{{ t("twin.legend.rackLow") }}</span
        >
        <span class="legend-item"
          ><span class="sw critical"></span
          >{{ t("twin.legend.rackCritical") }}</span
        >
        <span class="legend-item"
          ><span class="sw filler"></span
          >{{ t("twin.legend.rackFiller") }}</span
        >
      </div>
    </section>

    <!-- Read-only live feed; the stream keeps running while the fallback shows -->
    <div class="feed-wrap">
      <!-- A selected factory scopes the list to that factory (recent events of
           its lines and cells); otherwise all sites -->
      <TwinFeed
        :events="events"
        :sites="sites"
        :mode="activeFactory ? 'site' : 'globe'"
        :active-site-id="activeFactory ? activeFactory.id : activeId"
        :node-id="selectedNodeId"
      />
    </div>
  </div>
</template>

<style scoped>
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.ship-scroll {
  overflow-x: auto;
}

.ship-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.8125rem;
}

.ship-table th,
.ship-table td {
  padding: 0.375rem 0.5rem;
  border-bottom: 1px solid var(--border-subtle);
  text-align: left;
  font-weight: 400;
  white-space: nowrap;
}

.ship-table thead th {
  color: var(--muted);
  font-size: 0.6875rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.ship-table th[scope="row"] {
  font-weight: 600;
  text-transform: none; /* the global th rule would upper-case the id */
}

.ship-table .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.ship-table .sid {
  color: var(--muted);
  font-size: 0.75rem;
  font-weight: 400;
}

.ship-table tr.done {
  color: var(--muted);
}

.ship-table .chip-demo {
  padding: 0 0.375rem;
  border: 1px solid var(--link);
  border-radius: 999px;
  color: var(--link);
  font-size: 0.6875rem;
}

/* TwinFeed sizes itself with a flex basis, so give it a column of fixed height */
.feed-wrap {
  display: flex;
  flex-direction: column;
  height: 20rem;
}

.fallback {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  padding: 1rem;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
  color: var(--text);
}

.notice,
.hint,
.state-msg {
  margin: 0;
  font-size: 0.8125rem;
  color: var(--muted);
}

.cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 0.75rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.card {
  width: 100%;
  padding: 0.75rem 1rem;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  box-shadow: 0 1px 4px var(--shadow);
}

.card.active {
  border-color: var(--primary);
  box-shadow: 0 0 0 1px var(--primary);
}

.card:focus-visible,
.seg:focus-visible,
.btn:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

.card-name {
  display: block;
  margin-bottom: 0.5rem;
  font-weight: 600;
}

.card-kpis {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.375rem 1rem;
  margin: 0;
}

.card-kpis dt {
  font-size: 0.6875rem;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.card-kpis dd {
  margin: 0;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.heat-title {
  margin: 0 0 0.25rem;
  font-size: 1rem;
}

.heat {
  display: grid;
  gap: 0.5rem;
  margin: 0.75rem 0;
  padding: 0.75rem;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
}

/* Higher levels render on top of lower ones */
.cell {
  display: flex;
  flex-direction: column-reverse;
  gap: 2px;
  min-width: 0;
}

.seg {
  display: flex;
  flex-direction: column;
  min-height: 2.5rem;
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--border);
  border-left-width: 5px;
  border-radius: 4px;
  background: var(--surface-alt);
  color: var(--text);
  font: inherit;
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
}

.seg-sku {
  font-weight: 600;
}

.seg-status {
  font-size: 0.6875rem;
  color: var(--muted);
}

.seg.focus {
  outline: 2px solid var(--link);
  outline-offset: 1px;
}

.chip-demo {
  padding: 0 0.375rem;
  border: 1px solid var(--link);
  border-radius: 999px;
  color: var(--link);
  font-size: 0.6875rem;
  font-weight: 600;
}

.card-kpis .wide {
  grid-column: 1 / -1;
}

.seg.ok {
  border-left-color: var(--success-text);
  background: color-mix(in srgb, var(--success-text) 16%, var(--surface));
}
.seg.low {
  border-left-color: var(--warning-text);
  background: color-mix(in srgb, var(--warning-text) 18%, var(--surface));
}
.seg.critical {
  border-left-color: var(--danger-text);
  background: color-mix(in srgb, var(--danger-text) 18%, var(--surface));
}

/* Filler racks: inert, dim, no hover/focus affordance */
.seg.filler {
  cursor: default;
  min-height: 1.25rem;
  border-style: dashed;
  border-left-width: 1px;
  background: transparent;
  opacity: 0.5;
}

.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  font-size: 0.75rem;
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
}

.sw {
  width: 10px;
  height: 10px;
  border-radius: 2px;
}
.sw.ok {
  background: var(--success-text);
}
.sw.low {
  background: var(--warning-text);
}
.sw.critical {
  background: var(--danger-text);
}
.sw.filler {
  background: var(--muted);
  opacity: 0.45;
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
.sw.lamp {
  background: var(--st);
}

.sch {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin: 0.75rem 0;
  padding: 0.75rem;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
}

.sch-row {
  display: grid;
  grid-template-columns: 9rem minmax(0, 1fr);
  align-items: center;
  gap: 0.75rem;
}

.sch-line {
  font-size: 0.8125rem;
  font-weight: 600;
}

.sch-cells {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(7.5rem, 1fr));
  gap: 0.375rem;
}

.sch-cell {
  display: flex;
  flex-direction: column;
  min-height: 2.75rem;
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--border);
  border-left: 5px solid var(--st);
  border-radius: 4px;
  background: color-mix(in srgb, var(--st) 14%, var(--surface));
  color: var(--text);
  font: inherit;
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
}

.sch-cell.focus {
  outline: 2px solid var(--link);
  outline-offset: 1px;
}

.sch-cell:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

.sch-name {
  font-weight: 600;
}

.sch-state {
  /* text a little toward --text: the pure state colours are < 4.5:1 on light */
  color: color-mix(in srgb, var(--st) 70%, var(--text));
  font-size: 0.6875rem;
  font-weight: 700;
}

@media (max-width: 720px) {
  .sch-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 0.25rem;
  }
}

.btn {
  padding: 0.375rem 0.875rem;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
</style>
