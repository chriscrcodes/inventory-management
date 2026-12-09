<script setup>
import { ref, computed, watch, onBeforeUnmount } from "vue";
import { useI18n } from "../../composables/useI18n";
import { useHierarchy } from "../../composables/useHierarchy";
import { CELL_STATES, useFactoryText } from "../../composables/useFactoryText";

// Body of the Properties tab for the selected hierarchy node (the view shows
// the empty state). Static facts come from the hierarchy; live quantities come
// from the snapshot data and exist only for warehouses (factories have no
// snapshot yet, so every lookup is optional). KPIs are not repeated here: the
// KPI strip is the one place they live. The path is not repeated either: the
// breadcrumb shows it.
const props = defineProps({
  nodeId: { type: String, default: null },
  sites: { type: Array, default: () => [] }, // for the warehouse's time zone
  siteData: { type: Object, default: () => ({}) },
  // siteId -> live `factory` block (cells, lines, kpis, simT), fetched on entry
  factoryBlocks: { type: Object, default: () => ({}) },
  // siteId -> number of down cells (factories), for the city's building list
  downCounts: { type: Object, default: () => ({}) },
});
const emit = defineEmits(["open-rack", "select"]);

const { t, translateProductName, currentLocale } = useI18n();
const {
  byId,
  labelOf,
  levelLabel,
  levelIsa,
  countsOf,
  descendants,
  classLabel,
  categoryLabel,
  joinList,
  sitesOfCity,
} = useHierarchy();
const ft = useFactoryText();

const node = computed(() => (props.nodeId ? byId(props.nodeId) : null));
const isa = computed(() => (node.value ? levelIsa(node.value.level) : ""));
const isCity = computed(() => node.value?.level === "city");
// A city is a UI grouping: its counters are the sum over its buildings
const counts = computed(() => {
  if (!node.value) return null;
  if (!isCity.value) return countsOf(node.value);
  const sum = { areas: 0, lines: 0, cells: 0, skus: 0 };
  for (const s of sitesOfCity(node.value.cityId)) {
    const c = countsOf(s);
    for (const k of Object.keys(sum)) sum[k] += c[k];
  }
  return sum;
});
// The buildings of the selected city, each selectable
const cityBuildings = computed(() => {
  if (!isCity.value) return [];
  return sitesOfCity(node.value.cityId).map((s) => {
    // downCounts lists only factories with a machine down: a loaded block
    // with no entry means all running
    const down = props.factoryBlocks[s.id]
      ? props.downCounts[s.id] || 0
      : undefined;
    return {
      id: s.id,
      name: labelOf(s),
      kind: t(`twin.kind.${s.kind}`),
      status:
        s.kind !== "factory" || down === undefined
          ? "-"
          : down > 0
            ? t("twin.campus.down", { n: down })
            : t("twin.campus.allRunning"),
      alert: down > 0,
    };
  });
});

// Which counters make sense for the level
const countRows = computed(() => {
  const c = counts.value;
  const lvl = node.value?.level;
  if (!c || lvl === "cell") return [];
  const rows = [];
  if (lvl === "enterprise" || lvl === "site" || lvl === "city")
    rows.push(["areas", c.areas]);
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

// Local time at a warehouse (it has a time zone). The one-second timer runs
// only while such a node is shown.
const tzSite = computed(() =>
  node.value?.level === "site" && node.value.kind !== "factory"
    ? props.sites.find((s) => s.id === node.value.id) || null
    : null,
);
const now = ref(Date.now());
let timer = 0;
watch(
  tzSite,
  (site) => {
    clearInterval(timer);
    if (site) {
      now.value = Date.now();
      timer = setInterval(() => (now.value = Date.now()), 1000);
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => clearInterval(timer));
const localTime = computed(() => {
  if (!tzSite.value?.tz) return "-";
  try {
    return new Intl.DateTimeFormat(
      currentLocale.value === "ja" ? "ja-JP" : "en-US",
      {
        timeZone: tzSite.value.tz,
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
  <div v-if="node" class="inspector">
    <h3 class="name">{{ labelOf(node) }}</h3>
    <p class="chips">
      <span class="chip">{{ levelLabel(node.level) }}</span>
      <span v-if="isa" class="subtitle">{{ isa }}</span>
      <span v-if="node.kind" class="chip">{{
        t(`twin.kind.${node.kind}`)
      }}</span>
    </p>
    <div class="body">
      <dl v-if="caps.length || node.categories?.length" class="facts">
        <div v-if="node.level === 'site' || isCity">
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

      <template v-if="isCity">
        <h4 class="sub">
          {{ t("twin.campus.buildingList") }}
          ({{ cityBuildings.length }})
        </h4>
        <ul class="buildings">
          <li v-for="b in cityBuildings" :key="b.id">
            <button
              type="button"
              class="building"
              @click="emit('select', b.id)"
            >
              <span class="b-name">{{ b.name }}</span>
              <span class="b-meta">{{ b.kind }}</span>
              <span class="b-status" :class="{ alert: b.alert }">{{
                b.status
              }}</span>
            </button>
          </li>
        </ul>
      </template>

      <dl v-if="tzSite" class="counts">
        <div class="wide">
          <dt>{{ t("twin.site.localTime") }}</dt>
          <dd>{{ localTime }}</dd>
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
    </div>
  </div>
</template>

<style scoped>
.buildings {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0 0 12px;
  padding: 0;
  list-style: none;
}

.building {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 0 8px;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.building:hover {
  border-color: var(--border-strong);
}

.building:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

.b-name {
  font-weight: 600;
}

.b-meta,
.b-status {
  color: var(--text-2);
  font-size: 0.6875rem;
}

.b-status {
  grid-column: 2;
  grid-row: 1 / span 2;
  align-self: center;
}

.b-status.alert {
  color: color-mix(in srgb, var(--state-down) 70%, var(--text));
  font-weight: 600;
}

.inspector {
  padding: 12px;
  color: var(--text);
  font-size: 0.75rem;
}

.name {
  margin: 0 0 4px;
  font-size: 0.875rem;
  font-weight: 600;
  /* the app-wide Mission rule upper-cases h3: sentence case here */
  text-transform: none;
  letter-spacing: 0;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  margin: 0 0 12px;
}

.chip {
  padding: 0 6px;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  color: var(--muted);
  font-size: 0.6875rem;
  font-weight: 600;
}

.subtitle {
  color: var(--muted);
  font-size: 0.6875rem;
}

.link-btn:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

.facts,
.counts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 16px;
  margin: 0 0 12px;
}

.facts {
  grid-template-columns: minmax(0, 1fr);
}

.counts .wide {
  grid-column: 1 / -1;
}

dt {
  color: var(--muted);
  font-size: 0.75rem;
  font-weight: 400;
}

dd {
  margin: 0;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.sub {
  margin: 12px 0 4px;
  color: var(--text-2);
  font-size: 0.75rem;
  font-weight: 600;
  text-transform: none;
  letter-spacing: 0;
}

.skus {
  width: 100%;
  border-collapse: collapse;
}

.skus th,
.skus td {
  padding: 4px 6px;
  border-bottom: 1px solid var(--border-subtle);
  text-align: left;
  font-weight: 400;
  color: var(--text);
  font-size: 0.75rem;
  text-transform: none;
  letter-spacing: 0;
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
  padding: 0 6px;
  border: 1px solid currentColor;
  border-radius: 999px;
  font-size: 0.6875rem;
  font-weight: 600;
  white-space: nowrap;
}
/* toward --text: the pure status colours are < 4.5:1 on light */
.status-chip.ok {
  color: color-mix(in srgb, var(--success-text) 70%, var(--text));
}
.status-chip.low {
  color: color-mix(in srgb, var(--warning-text) 70%, var(--text));
}
.status-chip.critical {
  color: color-mix(in srgb, var(--danger-text) 70%, var(--text));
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
  margin: 0 0 8px;
}

.state-chip {
  display: inline-block;
  padding: 1px 10px;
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
  margin-right: 6px;
  border-radius: 2px;
  background: var(--st);
}

.oee {
  margin: 0 0 8px;
  font-size: 1.5rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
}

.bars {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0 0 12px;
}

.bar-row {
  display: grid;
  grid-template-columns: 6.5rem minmax(0, 1fr) 3.25rem;
  align-items: center;
  gap: 8px;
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
</style>
