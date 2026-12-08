<script setup>
import { useI18n } from "../../composables/useI18n";
import { useShipmentText } from "../../composables/useShipmentText";
import ModeGlyph from "./ModeGlyph.vue";

// Details of the selected shipment (sits above the inspector). Escape is
// handled by the view (deselects); the close button covers pointer users.
defineProps({
  shipment: { type: Object, required: true },
});
const emit = defineEmits(["close"]);

const { t } = useI18n();
const tx = useShipmentText();
</script>

<template>
  <section
    class="ship-card"
    :aria-label="t('twin.shipment.cardLabel', { id: shipment.id })"
  >
    <header class="head">
      <h3 class="name">
        <ModeGlyph :mode="shipment.mode" :size="16" />
        {{ tx.modeLabel(shipment.mode) }}
        <span class="sid">{{ shipment.id }}</span>
      </h3>
      <button
        type="button"
        class="close"
        :aria-label="t('twin.shipment.close')"
        :title="t('twin.shipment.close')"
        @click="emit('close')"
      >
        &times;
      </button>
    </header>
    <p class="route">
      {{ tx.siteLabel(shipment.from) }}
      <span v-if="tx.isDemoSite(shipment.from)" class="chip demo">{{
        t("twin.demo.chip")
      }}</span>
      &gt; {{ tx.siteLabel(shipment.to) }}
      <span v-if="tx.isDemoSite(shipment.to)" class="chip demo">{{
        t("twin.demo.chip")
      }}</span>
    </p>
    <p class="chips">
      <span class="chip">{{ tx.statusLabel(shipment) }}</span>
      <span class="chip">{{ tx.sourceLabel(shipment) }}</span>
      <span class="chip" :class="`urg-${shipment.urgency}`">{{
        tx.urgencyLabel(shipment)
      }}</span>
    </p>
    <div class="prog">
      <span class="bar" aria-hidden="true"
        ><span
          class="fill"
          :style="{ width: `${tx.percent(shipment)}%` }"
        ></span
      ></span>
      <span class="pct">{{ tx.percent(shipment) }}%</span>
    </div>
    <dl class="facts">
      <div>
        <dt>{{ t("twin.shipment.cargo") }}</dt>
        <dd>{{ tx.cargoLabel(shipment) || "-" }}</dd>
      </div>
      <div>
        <dt>{{ t("twin.shipment.units") }}</dt>
        <dd>{{ shipment.cargo?.units ?? "-" }}</dd>
      </div>
      <div>
        <dt>{{ t("twin.shipment.pallets") }}</dt>
        <dd>{{ shipment.cargo?.pallets ?? "-" }}</dd>
      </div>
      <div v-if="shipment.cargo?.order_id">
        <dt>{{ t("twin.shipment.order") }}</dt>
        <dd>{{ shipment.cargo.order_id }}</dd>
      </div>
      <div v-if="tx.isLoading(shipment)" class="wide">
        <dt>{{ t("twin.shipment.departure") }}</dt>
        <dd>
          {{ tx.loadingText(shipment) }} &middot; {{ tx.departsText(shipment) }}
        </dd>
      </div>
      <div class="wide">
        <dt>{{ t("twin.shipment.arrival") }}</dt>
        <dd>{{ tx.etaText(shipment) }}</dd>
      </div>
      <div class="wide">
        <dt>{{ t("twin.shipment.demoLeftLabel") }}</dt>
        <dd>{{ tx.demoLeft(shipment) }}</dd>
      </div>
    </dl>
    <ul v-if="shipment.cargo?.skus?.length" class="skus">
      <li
        v-for="(name, i) in tx.skuNames(shipment)"
        :key="shipment.cargo.skus[i].sku"
      >
        <span class="sku">{{ shipment.cargo.skus[i].sku }}</span> {{ name }}
      </li>
    </ul>
    <p class="note">{{ t("twin.shipment.demoClockNote") }}</p>
  </section>
</template>

<style scoped>
.ship-card {
  flex: none;
  max-height: min(340px, 42vh);
  padding: 0.5rem 0.75rem;
  overflow-y: auto;
  border: 1px solid var(--primary);
  border-radius: 10px;
  background: color-mix(in srgb, var(--surface) 88%, transparent);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
  box-shadow: 0 4px 16px var(--shadow);
  color: var(--text);
  font-size: 0.8125rem;
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.name {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  margin: 0;
  font-size: 1rem;
}

.sid {
  color: var(--muted);
  font-size: 0.75rem;
  font-weight: 400;
}

.close {
  width: 1.5rem;
  height: 1.5rem;
  border: 0;
  border-radius: 4px;
  background: none;
  color: var(--muted);
  font-size: 1.25rem;
  line-height: 1;
  cursor: pointer;
}

.close:hover {
  background: var(--border);
}

.close:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}

.route {
  margin: 0.25rem 0;
  font-size: 0.8125rem;
}

.chips {
  display: flex;
  flex-wrap: wrap;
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
  white-space: nowrap;
}
.chip.demo {
  border-color: var(--link);
  color: color-mix(in srgb, var(--link) 75%, var(--text));
}
.chip.urg-high {
  border-color: var(--warning-text);
  color: color-mix(in srgb, var(--warning-text) 70%, var(--text));
}

.prog {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.5rem;
}
.bar {
  flex: 1;
  height: 6px;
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
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.facts {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.375rem 0.75rem;
  margin: 0 0 0.5rem;
}
.facts .wide {
  grid-column: span 3;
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

.skus {
  margin: 0 0 0.5rem;
  padding: 0;
  list-style: none;
  font-size: 0.75rem;
}
.sku {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.note {
  margin: 0;
  color: var(--muted);
  font-size: 0.6875rem;
}

@media (max-width: 720px) {
  .ship-card {
    max-height: 24vh;
  }
}
</style>
