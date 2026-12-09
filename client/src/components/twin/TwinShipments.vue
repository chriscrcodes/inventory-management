<script setup>
import { computed } from "vue";
import { useI18n } from "../../composables/useI18n";
import { useShipmentText } from "../../composables/useShipmentText";
import ModeGlyph from "./ModeGlyph.vue";

// Body of the Shipments tab: the active shipments (and the last few arrivals).
// The rows are real buttons: Enter/Space selects the shipment (its card then
// shows in the Properties tab and the globe flies to it).
const props = defineProps({
  shipments: { type: Array, required: true }, // active summaries
  recent: { type: Array, default: () => [] }, // arrived, newest first
  selectedId: { type: String, default: null },
});
const emit = defineEmits(["focus"]);

const { t } = useI18n();
const tx = useShipmentText();

const RECENT_SHOWN = 5;
const recentShown = computed(() => props.recent.slice(0, RECENT_SHOWN));

const rowLabel = (s) =>
  t("twin.shipment.rowLabel", {
    mode: tx.modeLabel(s.mode),
    id: s.id,
    route: `${tx.siteLabel(s.from)} - ${tx.siteLabel(s.to)}`,
    pct: tx.percent(s),
    eta: tx.isLoading(s)
      ? `${tx.loadingText(s)}, ${tx.departsText(s)}`
      : tx.etaText(s),
  });
</script>

<template>
  <section class="ship-panel" :aria-label="t('twin.shipment.title')">
    <p class="note">{{ t("twin.shipment.demoClockNote") }}</p>
    <p v-if="!shipments.length" class="empty">
      {{ t("twin.shipment.empty") }}
    </p>
    <ul v-else class="ship-list" :aria-label="t('twin.shipment.listLabel')">
      <li v-for="s in shipments" :key="s.id">
        <button
          type="button"
          class="ship-row"
          :class="{ selected: selectedId === s.id }"
          :aria-label="rowLabel(s)"
          :aria-current="selectedId === s.id ? 'true' : undefined"
          @click="emit('focus', s.id)"
        >
          <span class="line1">
            <ModeGlyph :mode="s.mode" />
            <span class="mode">{{ tx.modeLabel(s.mode) }}</span>
            <span class="sid">{{ s.id }}</span>
            <span class="chip">{{ tx.sourceLabel(s) }}</span>
            <span class="chip" :class="`urg-${s.urgency}`">{{
              tx.urgencyLabel(s)
            }}</span>
          </span>
          <span class="route">
            {{ tx.siteLabel(s.from) }} &gt; {{ tx.siteLabel(s.to) }}
          </span>
          <span class="prog">
            <span class="bar" aria-hidden="true"
              ><span class="fill" :style="{ width: `${tx.percent(s)}%` }"></span
            ></span>
            <span class="pct">{{ tx.percent(s) }}%</span>
          </span>
          <span class="eta">{{ tx.etaLine(s) }}</span>
        </button>
      </li>
    </ul>

    <template v-if="recentShown.length">
      <p class="recent-title">{{ t("twin.shipment.recent") }}</p>
      <ul class="recent" :aria-label="t('twin.shipment.recent')">
        <li v-for="s in recentShown" :key="s.id">
          <ModeGlyph :mode="s.mode" :size="12" />
          {{ tx.modeLabel(s.mode) }} {{ s.id }}: {{ tx.routeText(s) }}
          <span class="chip">{{ tx.sourceLabel(s) }}</span>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.ship-panel {
  padding: 8px 12px 12px;
  color: var(--text);
  font-size: 0.75rem;
}

.note,
.empty {
  margin: 0 0 8px;
  color: var(--muted);
  font-size: 0.75rem;
}

.ship-list,
.recent {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ship-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.ship-row:hover {
  background: var(--surface-hover);
}

.ship-row:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

.ship-row.selected {
  border-color: var(--primary);
  background: var(--surface-hover);
}

/* muted text is under 4.5:1 on the hover / selected tint in light */
.ship-row:hover .sid,
.ship-row:hover .eta,
.ship-row.selected .sid,
.ship-row.selected .eta {
  color: var(--text-2);
}

.line1 {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
}

.mode {
  font-weight: 600;
}

.sid {
  color: var(--muted);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
}

.chip {
  padding: 0 6px;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  color: var(--muted);
  font-size: 0.6875rem;
  font-weight: 600;
  white-space: nowrap;
}

/* High urgency is the only coloured chip: it must stand out in the list */
.chip.urg-high {
  border-color: var(--warning-text);
  color: color-mix(in srgb, var(--warning-text) 70%, var(--text));
}

.route {
  font-size: 0.75rem;
}

.prog {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bar {
  flex: 1;
  height: 5px;
  overflow: hidden;
  border-radius: 3px;
  background: var(--border);
}

.fill {
  display: block;
  height: 100%;
  background: var(--primary);
}

.pct {
  min-width: 2.25rem;
  font-size: 0.75rem;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.eta {
  color: var(--muted);
  font-size: 0.6875rem;
}

.recent-title {
  margin: 12px 0 4px;
  color: var(--text-2);
  font-size: 0.75rem;
  font-weight: 600;
}

.recent {
  color: var(--muted);
  font-size: 0.75rem;
}
</style>
