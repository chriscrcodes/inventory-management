<script setup>
import { computed } from "vue";
import { useI18n } from "../../composables/useI18n";
import { useHierarchy } from "../../composables/useHierarchy";
import { CELL_STATES, useFactoryText } from "../../composables/useFactoryText";

// Details of the selected hierarchy node. Static facts come from the hierarchy;
// live quantities and KPIs come from the snapshot data and exist only for
// warehouses (factories have no snapshot yet, so every lookup is optional).
const props = defineProps({
  nodeId: { type: String, default: null },
  kpis: { type: Object, default: () => ({}) },
  siteData: { type: Object, default: () => ({}) },
  inventory: { type: Object, default: () => new Map() }, // sku -> /api/inventory row
  open: { type: Boolean, default: true },
  // siteId -> live `factory` block (cells, lines, kpis, simT), fetched on entry
  factoryBlocks: { type: Object, default: () => ({}) },
});
const emit = defineEmits(["open-rack", "toggle"]);

const { t, translateProductName } = useI18n();
const {
  byId,
  pathNodes,
  labelOf,
  levelLabel,
  levelIsa,
  countsOf,
  descendants,
  classLabel,
  categoryLabel,
  joinList,
} = useHierarchy();
const ft = useFactoryText();

const node = computed(() => (props.nodeId ? byId(props.nodeId) : null));
const isFactorySite = computed(
  () => node.value?.level === "site" && node.value.kind === "factory",
);
const pathText = computed(() =>
  node.value
    ? pathNodes(node.value)
        .map((n) => labelOf(n))
        .join(" > ")
    : "",
);
const isa = computed(() => (node.value ? levelIsa(node.value.level) : ""));
const counts = computed(() => (node.value ? countsOf(node.value) : null));

// Which counters make sense for the level
const countRows = computed(() => {
  const c = counts.value;
  const lvl = node.value?.level;
  if (!c || lvl === "cell") return [];
  const rows = [];
  if (lvl === "enterprise" || lvl === "site") rows.push(["areas", c.areas]);
  if (lvl !== "line") rows.push(["lines", c.lines]);
  rows.push(["cells", c.cells], ["skus", c.skus]);
  return rows;
});

const caps = computed(() => {
  const c = node.value?.caps;
  if (!c) return [];
  return [c.port && "port", c.airfield && "airfield"].filter(Boolean);
});

// ---- factory live data ---------------------------------------------------------
const block = computed(() =>
  node.value ? props.factoryBlocks[node.value.site_id] || null : null,
);
const factoryKpis = computed(() =>
  isFactorySite.value ? block.value?.kpis || null : null,
);
const cellLive = computed(() => {
  const n = node.value;
  if (n?.level !== "cell") return null;
  const c = block.value?.cells?.[n.id];
  if (!c) return null;
  const elapsed =
    typeof block.value.simT === "number" ? block.value.simT - c.since : null;
  return {
    key: ft.stateKey(c.state),
    state: ft.stateLabel(c.state),
    since: ft.fmtDuration(elapsed),
    reason: ft.reasonLabel(c.reason),
    cls: classLabel(n),
  };
});
const lineLive = computed(() => {
  const n = node.value;
  if (n?.level !== "line") return null;
  const l = block.value?.lines?.[n.id];
  if (!l) return null;
  return {
    oee: l.oee,
    bars: [
      ["availability", l.a],
      ["performance", l.p],
      ["quality", l.q],
    ],
    uph: ft.fmtInt(Math.round(l.uph)),
    good: ft.fmtInt(l.good),
    scrap: ft.fmtInt(l.scrap),
  };
});
const areaLive = computed(() => {
  const n = node.value;
  if (n?.level !== "area" || !block.value?.cells) return null;
  const counts = Object.fromEntries(CELL_STATES.map((k) => [k, 0]));
  for (const d of descendants(n)) {
    const c = d.level === "cell" ? block.value.cells[d.id] : null;
    if (c) counts[ft.stateKey(c.state)]++;
  }
  return counts;
});
const pct = (v) =>
  typeof v === "number" ? Math.max(0, Math.min(100, v * 100)) : 0;

const siteKpis = computed(() =>
  node.value?.level === "site" ? props.kpis[node.value.id] : null,
);
const fmtPct = (v) => (typeof v === "number" ? `${v.toFixed(1)}%` : "-");

// SKUs of the node, with the live rack (warehouse only) when there is one
const skuRows = computed(() => {
  const n = node.value;
  if (!n?.skus?.length) return [];
  const racks = props.siteData[n.site_id]?.layout?.racks || [];
  return n.skus.map((s) => ({
    ...s,
    product: translateProductName(s.name),
    rack: racks.find((r) => r.kind === "sku" && r.sku === s.sku) || null,
  }));
});
const live = computed(
  () => node.value?.cls === "storage_slot" && skuRows.value.length > 0,
);
</script>

<template>
  <details
    class="inspector"
    :open="open"
    @toggle="emit('toggle', $event.target.open)"
  >
    <summary>{{ t("twin.inspector.title") }}</summary>
    <div class="body">
      <p v-if="!node" class="empty">{{ t("twin.inspector.empty") }}</p>
      <template v-else>
        <h3 class="name">{{ labelOf(node) }}</h3>
        <p class="chips">
          <span class="chip">{{ levelLabel(node.level) }}</span>
          <span v-if="isa" class="subtitle">{{ isa }}</span>
          <span v-if="node.kind" class="chip">{{
            t(`twin.kind.${node.kind}`)
          }}</span>
          <span v-if="node.demo" class="chip demo">{{
            t("twin.demo.label")
          }}</span>
        </p>
        <p class="path">{{ pathText }}</p>
        <p v-if="node.demo" class="notice">{{ t("twin.demo.notice") }}</p>

        <dl v-if="caps.length || node.categories?.length" class="facts">
          <div v-if="node.level === 'site'">
            <dt>{{ t("twin.inspector.capabilities") }}</dt>
            <dd>
              {{
                caps.length
                  ? joinList(caps.map((c) => t(`twin.inspector.${c}`)))
                  : "-"
              }}
            </dd>
          </div>
          <div v-if="node.categories?.length">
            <dt>{{ t("twin.inspector.categories") }}</dt>
            <dd>{{ joinList(node.categories.map(categoryLabel)) }}</dd>
          </div>
        </dl>

        <dl v-if="countRows.length" class="counts">
          <div v-for="[key, n] in countRows" :key="key">
            <dt>{{ t(`twin.inspector.${key}`) }}</dt>
            <dd>{{ n }}</dd>
          </div>
        </dl>

        <!-- Factory cell: state (text and colour), time in state, reason -->
        <template v-if="cellLive">
          <h4 class="sub">{{ t("twin.inspector.state") }}</h4>
          <p class="state-line">
            <span class="state-chip" :class="`st-${cellLive.key}`">{{
              cellLive.state
            }}</span>
          </p>
          <dl class="counts">
            <div>
              <dt>{{ t("twin.inspector.equipment") }}</dt>
              <dd>{{ cellLive.cls }}</dd>
            </div>
            <div>
              <dt>{{ t("twin.inspector.since") }}</dt>
              <dd>{{ cellLive.since }}</dd>
            </div>
            <div>
              <dt>{{ t("twin.inspector.reason") }}</dt>
              <dd>{{ cellLive.reason }}</dd>
            </div>
          </dl>
        </template>

        <!-- Production line: OEE with availability / performance / quality -->
        <template v-if="lineLive">
          <h4 class="sub" :title="t('twin.inspector.oeeFull')">
            {{ t("twin.inspector.oee") }} ({{ t("twin.inspector.oeeFull") }})
          </h4>
          <p class="oee">{{ ft.fmtRatio(lineLive.oee) }}</p>
          <div class="bars">
            <div v-for="[key, v] in lineLive.bars" :key="key" class="bar-row">
              <span class="bar-name">{{ t(`twin.inspector.${key}`) }}</span>
              <span
                class="bar-track"
                role="meter"
                :aria-label="t(`twin.inspector.${key}`)"
                aria-valuemin="0"
                aria-valuemax="100"
                :aria-valuenow="Math.round(pct(v))"
                ><span class="bar-fill" :style="{ width: `${pct(v)}%` }"></span
              ></span>
              <span class="bar-num">{{ ft.fmtRatio(v) }}</span>
            </div>
          </div>
          <dl class="counts">
            <div>
              <dt>{{ t("twin.inspector.throughput") }}</dt>
              <dd>
                {{ t("twin.inspector.unitsPerHour", { n: lineLive.uph }) }}
              </dd>
            </div>
            <div>
              <dt>{{ t("twin.inspector.goodLots") }}</dt>
              <dd>{{ lineLive.good }}</dd>
            </div>
            <div>
              <dt>{{ t("twin.inspector.scrapLots") }}</dt>
              <dd>{{ lineLive.scrap }}</dd>
            </div>
          </dl>
        </template>

        <!-- Area: how many cells are in each state -->
        <template v-if="areaLive">
          <h4 class="sub">{{ t("twin.inspector.cellsByState") }}</h4>
          <dl class="counts">
            <div v-for="(n, key) in areaLive" :key="key">
              <dt>
                <span class="state-dot" :class="`st-${key}`"></span
                >{{ t(`twin.cellState.${key}`) }}
              </dt>
              <dd>{{ n }}</dd>
            </div>
          </dl>
        </template>

        <template v-if="node.level === 'site' && !isFactorySite">
          <h4 class="sub">{{ t("twin.inspector.kpis") }}</h4>
          <dl v-if="siteKpis" class="counts">
            <div>
              <dt>{{ t("twin.kpi.openOrders") }}</dt>
              <dd>{{ siteKpis.open_orders ?? "-" }}</dd>
            </div>
            <div>
              <dt>{{ t("twin.kpi.inTransit") }}</dt>
              <dd>{{ siteKpis.in_transit ?? "-" }}</dd>
            </div>
            <div>
              <dt>{{ t("twin.kpi.lowStock") }}</dt>
              <dd>{{ siteKpis.low_stock_count ?? "-" }}</dd>
            </div>
            <div>
              <dt>{{ t("twin.kpi.utilisation") }}</dt>
              <dd>{{ fmtPct(siteKpis.utilisation_pct) }}</dd>
            </div>
          </dl>
          <p v-else class="empty">{{ t("twin.inspector.noKpis") }}</p>
        </template>
        <template v-else-if="isFactorySite">
          <h4 class="sub">{{ t("twin.inspector.factoryKpis") }}</h4>
          <dl v-if="factoryKpis" class="counts">
            <div>
              <dt>{{ t("twin.kpi.factory.linesRunning") }}</dt>
              <dd>{{ ft.fmtInt(factoryKpis.lines_running) }}</dd>
            </div>
            <div>
              <dt>{{ t("twin.kpi.factory.avgOee") }}</dt>
              <dd>{{ ft.fmtRatio(factoryKpis.avg_oee) }}</dd>
            </div>
            <div :class="{ alert: factoryKpis.down_cells > 0 }">
              <dt>{{ t("twin.kpi.factory.downCells") }}</dt>
              <dd>{{ ft.fmtInt(factoryKpis.down_cells) }}</dd>
            </div>
            <div>
              <dt>{{ t("twin.kpi.factory.palletsShipped") }}</dt>
              <dd>{{ ft.fmtInt(factoryKpis.pallets_shipped) }}</dd>
            </div>
          </dl>
          <p v-else class="empty">{{ t("twin.inspector.noKpis") }}</p>
        </template>

        <template v-if="skuRows.length">
          <h4 class="sub">{{ t("twin.inspector.skuTable") }}</h4>
          <table class="skus">
            <thead>
              <tr>
                <th scope="col">{{ t("twin.inspector.sku") }}</th>
                <th scope="col">{{ t("twin.inspector.product") }}</th>
                <template v-if="live">
                  <th scope="col" class="num">{{ t("twin.inspector.qty") }}</th>
                  <th scope="col">{{ t("twin.inspector.status") }}</th>
                </template>
              </tr>
            </thead>
            <tbody>
              <tr v-for="s in skuRows" :key="s.sku">
                <th scope="row">
                  <button
                    v-if="live && s.rack"
                    type="button"
                    class="link-btn"
                    :aria-label="
                      t('twin.inspector.openDetails', {
                        sku: s.sku,
                        name: s.product,
                      })
                    "
                    @click="emit('open-rack', s.rack)"
                  >
                    {{ s.sku }}
                  </button>
                  <template v-else>{{ s.sku }}</template>
                </th>
                <td>{{ s.product }}</td>
                <template v-if="live">
                  <td class="num">{{ s.rack ? s.rack.qty_live : "-" }}</td>
                  <td>
                    <span
                      v-if="s.rack"
                      class="status-chip"
                      :class="s.rack.status"
                      >{{ t(`twin.status.${s.rack.status}`) }}</span
                    >
                    <template v-else>-</template>
                  </td>
                </template>
              </tr>
            </tbody>
          </table>
        </template>
      </template>
    </div>
  </details>
</template>

<style scoped>
.inspector {
  flex: none;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: color-mix(in srgb, var(--surface) 88%, transparent);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
  box-shadow: 0 4px 16px var(--shadow);
  color: var(--text);
  font-size: 0.8125rem;
}

summary {
  cursor: pointer;
  font-weight: 600;
}

summary:focus-visible,
.link-btn:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

.body {
  max-height: min(340px, 40vh);
  margin-top: 0.5rem;
  overflow-y: auto;
}

.name {
  margin: 0 0 0.25rem;
  font-size: 1rem;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 0.375rem;
  margin: 0 0 0.375rem;
}

.chip {
  padding: 0 0.375rem;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  color: var(--muted);
  font-size: 0.6875rem;
  font-weight: 600;
}

.chip.demo {
  border-color: var(--link);
  color: color-mix(in srgb, var(--link) 75%, var(--text));
}

.subtitle {
  color: var(--muted);
  font-size: 0.6875rem;
}

.path,
.notice,
.empty {
  margin: 0 0 0.5rem;
  color: var(--muted);
  font-size: 0.75rem;
}

.notice {
  padding: 0.375rem 0.5rem;
  border-left: 3px solid var(--link);
  background: var(--surface-alt);
}

.facts,
.counts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.375rem 1rem;
  margin: 0 0 0.5rem;
}

.facts {
  grid-template-columns: minmax(0, 1fr);
}

dt {
  color: var(--muted);
  font-size: 0.6875rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

dd {
  margin: 0;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.alert dd {
  color: var(--danger-text);
  font-weight: 700;
}

.sub {
  margin: 0.5rem 0 0.25rem;
  color: var(--muted);
  font-size: 0.75rem;
}

.skus {
  width: 100%;
  border-collapse: collapse;
}

.skus th,
.skus td {
  padding: 0.25rem 0.375rem;
  border-bottom: 1px solid var(--border-subtle);
  text-align: left;
  font-weight: 400;
}

.skus thead th {
  color: var(--muted);
  font-size: 0.6875rem;
}

.skus th[scope="row"] {
  white-space: nowrap;
}

.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.link-btn {
  padding: 0;
  border: 0;
  background: none;
  color: var(--link);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.status-chip {
  display: inline-block;
  padding: 0 0.375rem;
  border: 1px solid currentColor;
  border-radius: 999px;
  font-size: 0.6875rem;
  font-weight: 600;
  white-space: nowrap;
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

.state-line {
  margin: 0 0 0.375rem;
}

.state-chip {
  display: inline-block;
  padding: 0.0625rem 0.625rem;
  border: 1px solid var(--st);
  border-radius: 999px;
  background: color-mix(in srgb, var(--st) 14%, transparent);
  /* text a little toward --text: the pure state colours are < 4.5:1 on light */
  color: color-mix(in srgb, var(--st) 70%, var(--text));
  font-size: 0.8125rem;
  font-weight: 700;
}

.state-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: 0.375rem;
  border-radius: 2px;
  background: var(--st);
}

.oee {
  margin: 0 0 0.375rem;
  font-size: 1.75rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
}

.bars {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin: 0 0 0.5rem;
}

.bar-row {
  display: grid;
  grid-template-columns: 7rem minmax(0, 1fr) 3.25rem;
  align-items: center;
  gap: 0.5rem;
}

.bar-name {
  color: var(--muted);
  font-size: 0.75rem;
}

.bar-track {
  display: block;
  height: 8px;
  overflow: hidden;
  border-radius: 4px;
  background: var(--border);
}

.bar-fill {
  display: block;
  height: 100%;
  border-radius: 4px;
  background: var(--link);
}

.bar-num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

@media (max-width: 720px) {
  .body {
    max-height: 30vh;
  }
}
</style>
