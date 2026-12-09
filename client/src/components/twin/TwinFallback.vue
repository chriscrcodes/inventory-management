<script setup>
import { computed } from "vue";
import { useI18n } from "../../composables/useI18n";
import { useHierarchy } from "../../composables/useHierarchy";
import ModeGlyph from "./ModeGlyph.vue";
import { useShipmentText } from "../../composables/useShipmentText";
import { useFactoryText } from "../../composables/useFactoryText";

// Viewport of the 2D replacement for the 3D view (WebGL unavailable, or the
// user chose it): cards, the factory line schematic, the shipments table and
// the rack heatmap. The toolbar, docks, KPI strip, status bar and legend are
// the view's own and are shared with 3D. Pure DOM/CSS, no three.js.
const props = defineProps({
  sites: { type: Array, required: true },
  siteData: { type: Object, required: true },
  inventory: { type: Object, required: true }, // Map sku -> /api/inventory row
  selectedSiteId: { type: String, default: null },
  selectedNodeId: { type: String, default: null }, // hierarchy node (cell/slot outline)
  // 2D "inside" a building: its schematic / heatmap is shown (Enter semantics)
  enteredSiteId: { type: String, default: null },
  notice: { type: String, default: null },
  // Cargo shipments (summaries from useTwin): the globe layer does not exist here
  shipments: { type: Array, default: () => [] },
  recentShipments: { type: Array, default: () => [] },
  selectedShipmentId: { type: String, default: null },
  // Factory floors (fetched when a factory is selected): siteId -> site / block
  factorySites: { type: Object, default: () => ({}) },
  factoryBlocks: { type: Object, default: () => ({}) },
});
const emit = defineEmits(["select-node", "enter-node", "open-rack"]);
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

// One card per city (the campus), holding a card per building. Select and
// Enter work like the 3D campus: a click selects, a double-click or Enter on
// the selected card opens the building (its schematic or heatmap below).
const groups = computed(() => {
  const map = new Map();
  for (const s of props.sites) {
    const cid = s.city || s.id;
    if (!map.has(cid)) map.set(cid, { id: cid, sites: [] });
    map.get(cid).sites.push(s);
  }
  return [...map.values()].map((g) => {
    const cityNode = byId(`city:${g.id}`);
    const first = g.sites[0];
    return {
      id: g.id,
      nodeId: `city:${g.id}`,
      name: cityNode
        ? labelOf(cityNode)
        : first.kind === "factory"
          ? first.name
          : translateWarehouse(first.name),
      count:
        g.sites.length === 1
          ? t("twin.campus.oneBuilding")
          : t("twin.campus.buildings", { n: g.sites.length }),
      buildings: g.sites.map((s) => {
        const node = byId(s.id);
        const factory = s.kind === "factory";
        return {
          site: s,
          factory,
          name: node ? labelOf(node) : s.name,
          kind: t(`twin.kind.${s.kind}`),
          categories: joinList(
            (node?.categories || s.categories || []).map(categoryLabel),
          ),
          caps: [s.caps?.port && "port", s.caps?.airfield && "airfield"].filter(
            Boolean,
          ),
          counts: node ? countsOf(node) : null,
        };
      }),
    };
  });
});
// Click selects, double-click opens; on an already selected card the Enter key
// opens it too (a focused button would otherwise just click again)
const onCardKey = (id) =>
  emit(props.selectedNodeId === id ? "enter-node" : "select-node", id);

// ---- factory line schematic ----------------------------------------------------
// One row per line (production lines first), one real button per cell,
// coloured by state AND labelled with the state text. It doubles as the
// keyboard-accessible cell list of the 3D view.
const activeFactory = computed(
  () =>
    props.sites.find(
      (s) => s.id === props.enteredSiteId && s.kind === "factory",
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
  const picked = props.sites.find((s) => s.id === props.enteredSiteId);
  return picked && picked.kind !== "factory"
    ? picked.id
    : props.sites.find((s) => s.kind !== "factory")?.id || null;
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

    <section :aria-label="t('twin.fallback.sites')">
      <ul class="cities">
        <li v-for="g in groups" :key="g.id" class="city">
          <button
            type="button"
            class="city-head"
            :class="{ active: selectedNodeId === g.nodeId }"
            :aria-pressed="selectedNodeId === g.nodeId"
            :aria-label="
              t('twin.campus.card', { name: g.name, count: g.count })
            "
            @click="emit('select-node', g.nodeId)"
          >
            <span class="city-name">{{ g.name }}</span>
            <span class="city-count">{{ g.count }}</span>
          </button>
          <ul class="cards">
            <li v-for="b in g.buildings" :key="b.site.id">
              <button
                type="button"
                class="card"
                :class="{
                  active: selectedNodeId === b.site.id,
                  entered: enteredSiteId === b.site.id,
                }"
                :aria-pressed="selectedNodeId === b.site.id"
                :aria-current="enteredSiteId === b.site.id ? 'true' : undefined"
                @click="emit('select-node', b.site.id)"
                @dblclick="emit('enter-node', b.site.id)"
                @keydown.enter.prevent="onCardKey(b.site.id)"
              >
                <span class="card-name">{{ b.name }}</span>
                <span class="card-meta">{{ b.kind }}</span>
                <dl v-if="b.factory" class="card-kpis">
                  <div class="wide">
                    <dt>{{ t("twin.factories.categories") }}</dt>
                    <dd>{{ b.categories || "-" }}</dd>
                  </div>
                  <div>
                    <dt>{{ t("twin.factories.lines") }}</dt>
                    <dd>{{ b.counts?.lines ?? "-" }}</dd>
                  </div>
                  <div>
                    <dt>{{ t("twin.factories.cells") }}</dt>
                    <dd>{{ b.counts?.cells ?? "-" }}</dd>
                  </div>
                  <div class="wide">
                    <dt>{{ t("twin.inspector.capabilities") }}</dt>
                    <dd>
                      {{
                        b.caps.length
                          ? joinList(
                              b.caps.map((c) => t(`twin.inspector.${c}`)),
                            )
                          : "-"
                      }}
                    </dd>
                  </div>
                </dl>
                <span v-else class="card-meta">{{ b.categories || "-" }}</span>
              </button>
            </li>
          </ul>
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
      </h3>
      <p class="hint">{{ t("twin.factory.schematicHint") }}</p>
      <p v-if="!schematic.length" class="hint">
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
                {{ tx.siteLabel(r.s.from) }} &gt; {{ tx.siteLabel(r.s.to) }}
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
    </section>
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
  font-size: 0.75rem;
  text-transform: none;
  letter-spacing: 0;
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

/* The scrolling 2D viewport. The side padding keeps the content clear of the
   40 px dock rails; the top padding clears the KPI strip. */
.fallback {
  display: flex;
  flex-direction: column;
  gap: 16px;
  height: 100%;
  padding: 48px 56px 16px;
  overflow-y: auto;
  background: var(--bg);
  color: var(--text);
}

@media (max-width: 767px) {
  .fallback {
    padding: 44px 56px 12px 12px;
  }
}

.notice,
.hint {
  margin: 0;
  font-size: 0.8125rem;
  color: var(--muted);
}

.cities {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.city-head {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  margin: 0 0 0.5rem;
  padding: 0.125rem 0.375rem;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font: inherit;
  cursor: pointer;
}

.city-head.active {
  border-color: var(--primary);
}

.city-head:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

.city-name {
  font-size: 0.875rem;
  font-weight: 600;
}

.city-count {
  color: var(--muted);
  font-size: 0.75rem;
}

.card.entered {
  background: color-mix(in srgb, var(--primary) 8%, var(--surface));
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
.seg:focus-visible {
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
  font-size: 0.75rem;
  color: var(--muted);
  font-weight: 400;
  text-transform: none;
  letter-spacing: 0;
}

.card-meta {
  display: block;
  color: var(--muted);
  font-size: 0.75rem;
}

.card-kpis dd {
  margin: 0;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.heat-title {
  margin: 0 0 0.25rem;
  font-size: 0.875rem;
  font-weight: 600;
  /* the app-wide Mission rule upper-cases h3: sentence case here */
  text-transform: none;
  letter-spacing: 0;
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
  font-size: 0.75rem;
  color: var(--muted);
}

.seg.focus {
  outline: 2px solid var(--link);
  outline-offset: 1px;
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
  font-size: 0.75rem;
  font-weight: 700;
}

@media (max-width: 720px) {
  .sch-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 0.25rem;
  }
}
</style>
