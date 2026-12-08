<template>
  <div class="restocking">
    <div class="page-header">
      <h2>{{ t("restocking.title") }}</h2>
      <p>{{ t("restocking.description") }}</p>
    </div>

    <div v-if="loading" class="loading">{{ t("common.loading") }}</div>
    <div v-else-if="error" class="error">{{ error }}</div>
    <div v-else>
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">{{ t("restocking.budget") }}</h3>
          <span class="budget-readout">{{ money(budget) }}</span>
        </div>
        <input
          v-model.number="budget"
          class="budget-slider"
          type="range"
          min="0"
          :max="sliderMax"
          :step="sliderStep"
          :aria-label="t('restocking.budget')"
        />
        <div class="slider-scale">
          <span>{{ money(0) }}</span>
          <span>{{ money(sliderMax) }}</span>
        </div>
        <p class="hint">{{ t("restocking.budgetHint") }}</p>
      </div>

      <div class="stats-grid">
        <div class="stat-card info">
          <div class="stat-label">{{ t("restocking.summary.spend") }}</div>
          <div class="stat-value">{{ money(totalSpend) }}</div>
        </div>
        <div class="stat-card success">
          <div class="stat-label">{{ t("restocking.summary.remaining") }}</div>
          <div class="stat-value">{{ money(remainingBudget) }}</div>
        </div>
        <div class="stat-card warning">
          <div class="stat-label">
            {{ t("restocking.summary.longestLead") }}
          </div>
          <div class="stat-value">
            {{ t("restocking.summary.days", { count: longestLeadTime }) }}
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">
            {{ t("restocking.recommendations") }} ({{ recommendations.length }})
          </h3>
          <button
            class="place-order"
            type="button"
            :disabled="includedLines.length === 0 || submitting"
            @click="placeOrder"
          >
            {{
              submitting ? t("restocking.placing") : t("restocking.placeOrder")
            }}
          </button>
        </div>

        <div v-if="successOrder" class="success-msg">
          {{ t("restocking.success", { id: successOrder.id }) }}
          <router-link to="/orders">{{
            t("restocking.viewOrders")
          }}</router-link>
          <!-- The server launches a cargo shipment per supplier group within a
               second or so; the twin shows them on the globe -->
          <router-link to="/digital-twin">{{
            t("restocking.trackInTwin")
          }}</router-link>
        </div>
        <div v-if="submitError" class="error">{{ submitError }}</div>

        <p v-if="needs.length === 0" class="empty">
          {{ t("restocking.empty") }}
        </p>
        <p v-else-if="recommendations.length === 0" class="empty">
          {{ t("restocking.noneFit") }}
        </p>
        <div v-else class="table-container">
          <table>
            <thead>
              <tr>
                <th class="col-check">{{ t("restocking.table.include") }}</th>
                <th>{{ t("restocking.table.sku") }}</th>
                <th>{{ t("restocking.table.name") }}</th>
                <th>{{ t("restocking.table.trend") }}</th>
                <th class="num">{{ t("restocking.table.quantity") }}</th>
                <th class="num">{{ t("restocking.table.unitCost") }}</th>
                <th class="num">{{ t("restocking.table.lineTotal") }}</th>
                <th>{{ t("restocking.table.supplier") }}</th>
                <th class="num">{{ t("restocking.table.leadTime") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="line in recommendations"
                :key="line.sku"
                :class="{ excluded: !isIncluded(line.sku) }"
              >
                <td class="col-check">
                  <input
                    type="checkbox"
                    :checked="isIncluded(line.sku)"
                    :aria-label="line.sku"
                    @change="toggleLine(line.sku)"
                  />
                </td>
                <td>
                  <strong>{{ line.sku }}</strong>
                </td>
                <td>{{ translateProductName(line.name) }}</td>
                <td>
                  <span :class="['badge', line.trend]">{{
                    t(`trends.${line.trend}`)
                  }}</span>
                </td>
                <td class="num">{{ line.quantity.toLocaleString() }}</td>
                <td class="num">{{ money(line.unitCost) }}</td>
                <td class="num">
                  <strong>{{ money(line.lineTotal) }}</strong>
                </td>
                <td>{{ line.supplier || t("restocking.unknownSupplier") }}</td>
                <td class="num">{{ line.leadTime }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import { ref, computed, onMounted } from "vue";
import { api } from "../api";
import { useI18n } from "../composables/useI18n";
import { formatCurrency } from "../utils/currency";

export default {
  name: "Restocking",
  setup() {
    const { t, currentCurrency, translateProductName } = useI18n();

    const loading = ref(true);
    const error = ref(null);
    const demand = ref([]);
    const inventory = ref([]);
    const budget = ref(0);
    // Store unticked SKUs (not ticked ones) so lines default to included and
    // user choices survive the list being recomputed as the slider moves.
    const excludedSkus = ref(new Set());
    const submitting = ref(false);
    const submitError = ref(null);
    const successOrder = ref(null);

    // API amounts are USD; formatCurrency converts for the active locale.
    const money = (usd) => formatCurrency(usd, currentCurrency.value);

    // Everything that could be ordered, ignoring budget, in priority order.
    const needs = computed(() => {
      const onHand = new Map(
        inventory.value.map((i) => [i.sku, i.quantity_on_hand || 0]),
      );
      return demand.value
        .map((d) => {
          // SKUs absent from inventory have nothing on hand, so the full forecast is needed.
          const quantity =
            (d.forecasted_demand || 0) - (onHand.get(d.item_sku) || 0);
          const unitCost = d.unit_cost || 0;
          return {
            sku: d.item_sku,
            name: d.item_name,
            trend: d.trend,
            quantity,
            unitCost,
            lineTotal: quantity * unitCost,
            supplier: d.supplier_name,
            leadTime: d.lead_time_days || 0,
          };
        })
        .filter((n) => n.quantity > 0)
        .sort((a, b) => {
          // Rising demand is the biggest stockout risk, so it is funded first.
          const ar = a.trend === "increasing" ? 0 : 1;
          const br = b.trend === "increasing" ? 0 : 1;
          return ar - br || b.quantity - a.quantity;
        });
    });

    const totalNeedCost = computed(() =>
      needs.value.reduce((s, n) => s + n.lineTotal, 0),
    );

    // Step scales with magnitude (1/100th of the leading power of ten) so the slider
    // stays usable whether needs total hundreds or millions; max is rounded up to a step.
    const sliderStep = computed(() => {
      const total = totalNeedCost.value;
      if (total <= 0) return 1;
      return Math.max(1, Math.pow(10, Math.floor(Math.log10(total)) - 2));
    });
    const sliderMax = computed(() => {
      const step = sliderStep.value;
      return Math.max(step, Math.ceil(totalNeedCost.value / step) * step);
    });

    // Greedy fill: a line that does not fit is skipped (not a stop) so smaller,
    // lower-priority lines can still use leftover budget.
    const recommendations = computed(() => {
      let remaining = budget.value;
      const picked = [];
      for (const n of needs.value) {
        if (n.lineTotal <= remaining) {
          picked.push(n);
          remaining -= n.lineTotal;
        }
      }
      return picked;
    });

    const isIncluded = (sku) => !excludedSkus.value.has(sku);
    const toggleLine = (sku) => {
      // Replace the Set so the ref triggers reactivity.
      const next = new Set(excludedSkus.value);
      if (next.has(sku)) next.delete(sku);
      else next.add(sku);
      excludedSkus.value = next;
    };

    const includedLines = computed(() =>
      recommendations.value.filter((l) => isIncluded(l.sku)),
    );
    const totalSpend = computed(() =>
      includedLines.value.reduce((s, l) => s + l.lineTotal, 0),
    );
    const remainingBudget = computed(() => budget.value - totalSpend.value);
    const longestLeadTime = computed(() =>
      includedLines.value.reduce((m, l) => Math.max(m, l.leadTime), 0),
    );

    const loadData = async () => {
      try {
        loading.value = true;
        error.value = null;
        const [d, inv] = await Promise.all([
          api.getDemandForecasts(),
          api.getInventory(),
        ]);
        demand.value = d;
        inventory.value = inv;
        // Start at half of the full-need cost so the slider visibly changes the result.
        budget.value =
          Math.round(sliderMax.value / 2 / sliderStep.value) * sliderStep.value;
      } catch (err) {
        error.value = "Failed to load restocking data: " + err.message;
      } finally {
        loading.value = false;
      }
    };

    const placeOrder = async () => {
      if (includedLines.value.length === 0 || submitting.value) return;
      submitting.value = true;
      submitError.value = null;
      successOrder.value = null;
      try {
        successOrder.value = await api.createRestockingOrder({
          budget: budget.value,
          items: includedLines.value.map((l) => ({
            sku: l.sku,
            quantity: l.quantity,
          })),
        });
        // Refresh so on-hand/forecast reflect the backend after the order.
        await loadDataQuietly();
      } catch (err) {
        // Prefer the server's explanation (empty / over budget / unknown SKU).
        submitError.value =
          err.response?.data?.detail || t("restocking.failed");
      } finally {
        submitting.value = false;
      }
    };

    // Refresh without the full-page loading state, which would hide the success message.
    const loadDataQuietly = async () => {
      try {
        const [d, inv] = await Promise.all([
          api.getDemandForecasts(),
          api.getInventory(),
        ]);
        demand.value = d;
        inventory.value = inv;
      } catch (err) {
        console.error("Refresh failed:", err);
      }
    };

    onMounted(loadData);

    return {
      t,
      translateProductName,
      loading,
      error,
      budget,
      sliderMax,
      sliderStep,
      needs,
      recommendations,
      includedLines,
      totalSpend,
      remainingBudget,
      longestLeadTime,
      submitting,
      submitError,
      successOrder,
      money,
      isIncluded,
      toggleLine,
      placeOrder,
    };
  },
};
</script>

<style scoped>
.budget-readout {
  font-size: 1.5rem;
  font-weight: 700;
  color: var(--text);
}

.budget-slider {
  width: 100%;
  accent-color: #2563eb;
}

.slider-scale {
  display: flex;
  justify-content: space-between;
  font-size: 0.813rem;
  color: var(--muted);
}

.hint {
  margin-top: 0.5rem;
  font-size: 0.813rem;
  color: var(--muted);
}

.place-order {
  background: var(--primary);
  color: var(--on-primary);
  border: none;
  border-radius: 6px;
  padding: 0.5rem 1.25rem;
  font-weight: 600;
  font-size: 0.875rem;
  cursor: pointer;
}

.place-order:hover:not(:disabled) {
  background: var(--primary-hover);
}

.place-order:disabled {
  background: var(--border-strong);
  color: var(--muted);
  cursor: not-allowed;
}

.success-msg {
  background: var(--success-bg);
  border: 1px solid var(--success-border);
  color: var(--success-fg);
  padding: 0.75rem 1rem;
  border-radius: 8px;
  margin-bottom: 1rem;
  font-size: 0.938rem;
}

.success-msg a {
  margin-left: 0.5rem;
  color: var(--success-fg);
  font-weight: 600;
}

.empty {
  color: var(--muted);
  padding: 1rem 0;
  font-size: 0.938rem;
}

.col-check {
  width: 70px;
  text-align: center;
}

.num {
  text-align: right;
}

tr.excluded td {
  color: var(--muted-2);
}
</style>
