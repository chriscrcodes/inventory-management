<script setup>
import { computed } from "vue";
import { useI18n } from "../../composables/useI18n";
import { useFactoryText } from "../../composables/useFactoryText";

// Slim KPI strip (28 px) over the top of the scene. The one place KPIs live:
// network totals on the globe, the subject site's KPIs once a warehouse or a
// factory is selected or entered. Loading and error states of the data land
// here too (they used to sit in the big KPI panel).
const props = defineProps({
  // 'globe' | 'campus' | 'warehouse' | 'factory'
  kind: { type: String, required: true },
  subject: { type: String, default: "" }, // site name, empty for the network
  sites: { type: Array, required: true },
  kpis: { type: Object, required: true },
  shipments: { type: Array, default: () => [] },
  siteId: { type: String, default: null },
  factoryBlock: { type: Object, default: null },
  // Campus: the sites (buildings) of the city and every factory's live block
  campusSites: { type: Array, default: () => [] },
  factoryBlocks: { type: Object, default: () => ({}) },
  loading: { type: Boolean, default: false },
  error: { type: String, default: null },
  factoryLoading: { type: Boolean, default: false },
  factoryError: { type: String, default: null },
});
const emit = defineEmits(["retry", "retry-factory"]);

const { t } = useI18n();
const ft = useFactoryText();

const fmtPct = (v) => (typeof v === "number" ? `${v.toFixed(1)}%` : "-");
const num = (v) => v ?? "-";

// City totals for the campus view: buildings, lines running, down cells,
// open orders / low stock of its warehouses and the shipments touching it
const campusChips = () => {
  const ids = new Set(props.campusSites.map((s) => s.id));
  const factories = props.campusSites.filter((s) => s.kind === "factory");
  const warehouses = props.campusSites.filter((s) => s.kind !== "factory");
  const sum = (list, get) => {
    let n = 0;
    let any = false;
    for (const s of list) {
      const v = get(s);
      if (typeof v === "number") {
        n += v;
        any = true;
      }
    }
    return any ? ft.fmtInt(n) : "-";
  };
  const down = factories.reduce(
    (n, s) => n + (props.factoryBlocks[s.id]?.kpis?.down_cells || 0),
    0,
  );
  const out = [
    {
      id: "buildings",
      label: t("twin.campus.kpi.buildings"),
      value: String(props.campusSites.length),
    },
  ];
  if (factories.length) {
    out.push(
      {
        id: "lines",
        label: t("twin.campus.kpi.linesRunning"),
        value: sum(
          factories,
          (s) => props.factoryBlocks[s.id]?.kpis?.lines_running,
        ),
      },
      {
        id: "down",
        label: t("twin.campus.kpi.downCells"),
        value: sum(
          factories,
          (s) => props.factoryBlocks[s.id]?.kpis?.down_cells,
        ),
        alert: down > 0,
      },
    );
  }
  if (warehouses.length) {
    out.push({
      id: "orders",
      label: t("twin.kpi.openOrders"),
      value: sum(warehouses, (s) => props.kpis[s.id]?.open_orders),
    });
  }
  out.push({
    id: "ship",
    label: t("twin.kpi.activeShipments"),
    value: String(
      props.shipments.filter((x) => ids.has(x.from) || ids.has(x.to)).length,
    ),
  });
  return out;
};

const chips = computed(() => {
  if (props.kind === "campus") return campusChips();
  if (props.kind === "factory") {
    const k = props.factoryBlock?.kpis;
    return [
      {
        id: "lines",
        label: t("twin.kpi.factory.linesRunning"),
        value: ft.fmtInt(k?.lines_running),
      },
      {
        id: "oee",
        label: t("twin.kpi.factory.avgOee"),
        value: ft.fmtRatio(k?.avg_oee),
      },
      {
        id: "down",
        label: t("twin.kpi.factory.downCells"),
        value: ft.fmtInt(k?.down_cells),
        alert: k?.down_cells > 0,
      },
      {
        id: "pallets",
        label: t("twin.kpi.factory.palletsShipped"),
        value: ft.fmtInt(k?.pallets_shipped),
      },
    ];
  }
  if (props.kind === "warehouse") {
    const k = props.kpis[props.siteId] || {};
    return [
      {
        id: "orders",
        label: t("twin.kpi.openOrders"),
        value: num(k.open_orders),
      },
      {
        id: "transit",
        label: t("twin.kpi.inTransit"),
        value: num(k.in_transit),
      },
      {
        id: "low",
        label: t("twin.kpi.lowStock"),
        value: num(k.low_stock_count),
      },
      {
        id: "util",
        label: t("twin.kpi.utilisation"),
        value: fmtPct(k.utilisation_pct),
      },
      {
        id: "trucks",
        label: t("twin.kpi.trucksDocked"),
        value: num(k.trucks_docked),
      },
    ];
  }
  // Network totals
  const warehouses = props.sites.filter((s) => s.kind !== "factory");
  const open = warehouses.reduce(
    (sum, s) => sum + (props.kpis[s.id]?.open_orders ?? 0),
    0,
  );
  return [
    {
      id: "wh",
      label: t("twin.kpi.warehouses"),
      value: String(warehouses.length),
    },
    {
      id: "fac",
      label: t("twin.kpi.factories"),
      value: String(props.sites.length - warehouses.length),
    },
    {
      id: "ship",
      label: t("twin.kpi.activeShipments"),
      value: String(props.shipments.length),
    },
    {
      id: "orders",
      label: t("twin.kpi.openOrders"),
      value: props.sites.length ? String(open) : "-",
    },
  ];
});

// Data not here yet / failed: say so in the strip instead of showing dashes
const message = computed(() => {
  if (props.kind === "globe" && !props.sites.length) {
    if (props.error) return { text: props.error, retry: "retry" };
    if (props.loading) return { text: t("twin.loading") };
  }
  if (props.kind === "factory" || props.factoryLoading || props.factoryError) {
    if (props.factoryLoading) return { text: t("twin.factory.loading") };
    if (props.factoryError)
      return { text: props.factoryError, retry: "retry-factory" };
  }
  return null;
});
</script>

<template>
  <div class="kpi-strip" role="group" :aria-label="t('twin.kpiTitle')">
    <span v-if="subject" class="subject">{{ subject }}</span>
    <span
      v-if="message"
      class="message"
      :role="message.retry ? 'alert' : 'status'"
      >{{ message.text }}</span
    >
    <button
      v-if="message?.retry"
      type="button"
      class="retry"
      @click="emit(message.retry)"
    >
      {{ t("twin.retry") }}
    </button>
    <dl v-if="!message || kind !== 'globe' || sites.length" class="chips">
      <div
        v-for="c in chips"
        :key="c.id"
        class="chip"
        :class="{ alert: c.alert }"
      >
        <dt>{{ c.label }}</dt>
        <dd>{{ c.value }}</dd>
      </div>
    </dl>
  </div>
</template>

<style scoped>
.kpi-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  padding: 0 4px 0 8px;
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--tw-panel);
  color: var(--text);
  font-size: 0.75rem;
  white-space: nowrap;
  scrollbar-width: none;
}
.kpi-strip::-webkit-scrollbar {
  display: none;
}

.subject {
  flex: none;
  padding-right: 8px;
  border-right: 1px solid var(--border);
  font-weight: 600;
}

.message {
  color: var(--muted);
}

.retry {
  flex: none;
  height: 20px;
  padding: 0 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
.retry:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}

.chips {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 0;
}

.chip {
  display: inline-flex;
  flex: none;
  align-items: baseline;
  gap: 6px;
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

/* Down cells above zero: the value turns to the danger colour and is bold */
.chip.alert dd {
  color: var(--danger-text);
  font-weight: 700;
}
</style>
