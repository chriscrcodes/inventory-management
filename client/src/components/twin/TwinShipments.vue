<script setup>
import { ref, computed } from "vue";
import { useI18n } from "../../composables/useI18n";
import { useShipmentText } from "../../composables/useShipmentText";
import ModeGlyph from "./ModeGlyph.vue";

// Collapsible list of the active shipments (and the last few arrivals). The
// rows are real buttons: Enter/Space flies the globe to the shipment.
const props = defineProps({
  shipments: { type: Array, required: true }, // active summaries
  recent: { type: Array, default: () => [] }, // arrived, newest first
  selectedId: { type: String, default: null },
  startOpen: { type: Boolean, default: true },
});
const emit = defineEmits(["focus"]);

const { t } = useI18n();
const tx = useShipmentText();

const RECENT_SHOWN = 5;
const open = ref(props.startOpen);
const bodyId = `twin-ship-body-${Math.random().toString(36).slice(2, 7)}`;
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
  <section class="glass ship-panel" :aria-label="t('twin.shipment.title')">
    <button
      type="button"
      class="ship-head"
      :aria-expanded="open"
      :aria-controls="bodyId"
      @click="open = !open"
    >
      <svg
        class="chev"
        :class="{ open }"
        viewBox="0 0 10 10"
        width="10"
        height="10"
        aria-hidden="true"
      >
        <path
          d="M3 1.5 7 5 3 8.5"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
        />
      </svg>
      {{ t("twin.shipment.titleCount", { count: shipments.length }) }}
    </button>

    <div v-show="open" :id="bodyId" class="ship-body">
      <p class="note">{{ t("twin.shipment.demoClockNote") }}</p>
      <div class="ship-scroll">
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
                {{ tx.siteLabel(s.from) }}
                <span v-if="tx.isDemoSite(s.from)" class="chip demo">{{
                  t("twin.demo.chip")
                }}</span>
                &gt; {{ tx.siteLabel(s.to) }}
                <span v-if="tx.isDemoSite(s.to)" class="chip demo">{{
                  t("twin.demo.chip")
                }}</span>
              </span>
              <span class="prog">
                <span class="bar" aria-hidden="true"
                  ><span
                    class="fill"
                    :style="{ width: `${tx.percent(s)}%` }"
                  ></span
                ></span>
                <span class="pct">{{ tx.percent(s) }}%</span>
              </span>
              <span class="eta">{{ tx.etaLine(s) }}</span>
            </button>
          </li>
        </ul>

        <template v-if="recentShown.length">
          <h4 class="recent-title">{{ t("twin.shipment.recent") }}</h4>
          <ul class="recent" :aria-label="t('twin.shipment.recent')">
            <li v-for="s in recentShown" :key="s.id">
              <ModeGlyph :mode="s.mode" :size="12" />
              {{ tx.modeLabel(s.mode) }} {{ s.id }}: {{ tx.routeText(s) }}
              <span class="chip">{{ tx.sourceLabel(s) }}</span>
            </li>
          </ul>
        </template>
      </div>
    </div>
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
  font-size: 0.8125rem;
}

.ship-panel {
  display: flex;
  flex: none; /* inside the narrow bottom sheet: scroll the sheet, do not squash */
  flex-direction: column;
  min-height: 0;
  padding: 0.25rem 0.5rem;
}

.ship-head {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.375rem 0.25rem;
  border: 0;
  background: none;
  color: var(--text);
  font: inherit;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}

.ship-head:focus-visible,
.ship-row:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

.chev {
  transition: transform 0.15s;
}
.chev.open {
  transform: rotate(90deg);
}

.ship-body {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 0 0.25rem 0.375rem;
}

.ship-scroll {
  min-height: 0;
  overflow-y: auto;
}

.note {
  flex: none;
}

.note,
.empty {
  margin: 0 0 0.375rem;
  color: var(--muted);
  font-size: 0.75rem;
}

.ship-list,
.recent {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ship-row {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  width: 100%;
  padding: 0.375rem 0.5rem;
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

.ship-row.selected {
  border-color: var(--primary);
  background: var(--surface-hover);
}

.line1 {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 0.375rem;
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
  padding: 0 0.375rem;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  color: var(--muted);
  font-size: 0.6875rem;
  font-weight: 600;
  white-space: nowrap;
}

.chip.demo {
  border-color: var(--link);
  color: color-mix(in srgb, var(--link) 75%, var(--text));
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
  gap: 0.5rem;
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
  margin: 0.5rem 0 0.25rem;
  color: var(--muted);
  font-size: 0.6875rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.recent {
  color: var(--muted);
  font-size: 0.75rem;
}

@media (max-width: 720px) {
  .ship-scroll {
    max-height: 30vh;
  }
}
</style>
