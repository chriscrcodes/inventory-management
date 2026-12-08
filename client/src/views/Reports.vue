<template>
  <div class="reports">
    <div class="page-header">
      <h2>{{ t("reports.title") }}</h2>
      <p>{{ t("reports.description") }}</p>
    </div>

    <div v-if="loading" class="loading">{{ t("reports.loading") }}</div>
    <div v-else-if="error" class="error" role="alert">
      <span>{{ error }}</span>
      <button type="button" class="retry-btn" @click="loadData">
        {{ t("reports.retry") }}
      </button>
    </div>
    <div v-else-if="isEmpty" class="card">
      <p class="empty">{{ t("reports.empty") }}</p>
    </div>
    <div v-else>
      <!-- Quarterly Performance -->
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">{{ t("reports.quarterlyPerformance") }}</h3>
        </div>
        <div class="table-container">
          <table class="reports-table">
            <thead>
              <tr>
                <th>{{ t("reports.table.quarter") }}</th>
                <th>{{ t("reports.table.totalOrders") }}</th>
                <th>{{ t("reports.table.totalRevenue") }}</th>
                <th>{{ t("reports.table.avgOrderValue") }}</th>
                <th>{{ t("reports.table.fulfillmentRate") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="q in quarterlyData" :key="q.quarter">
                <td>
                  <strong>{{ formatQuarter(q.quarter) }}</strong>
                </td>
                <td>{{ q.total_orders }}</td>
                <td>{{ formatMoney(q.total_revenue) }}</td>
                <td>{{ formatMoney(q.avg_order_value) }}</td>
                <td>
                  <span :class="getFulfillmentClass(q.fulfillment_rate)">
                    {{ q.fulfillment_rate }}%
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Monthly Trends Chart -->
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">{{ t("reports.monthlyRevenueTrend") }}</h3>
        </div>
        <div class="chart-container">
          <div class="bar-chart" role="img" :aria-label="chartSummary">
            <div
              v-for="month in monthlyData"
              :key="month.month"
              class="bar-wrapper"
            >
              <div class="bar-container">
                <div
                  class="bar"
                  :style="{ height: getBarHeight(month.revenue) + 'px' }"
                  :title="formatMoney(month.revenue)"
                ></div>
              </div>
              <div class="bar-label">{{ formatMonth(month.month) }}</div>
            </div>
          </div>
        </div>
      </div>

      <!-- Month-over-Month Comparison -->
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">{{ t("reports.monthOverMonth") }}</h3>
        </div>
        <div class="table-container">
          <table class="reports-table">
            <thead>
              <tr>
                <th>{{ t("reports.table.month") }}</th>
                <th>{{ t("reports.table.orders") }}</th>
                <th>{{ t("reports.table.revenue") }}</th>
                <th>{{ t("reports.table.change") }}</th>
                <th>{{ t("reports.table.growthRate") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in monthRows" :key="row.month">
                <td>
                  <strong>{{ formatMonth(row.month) }}</strong>
                </td>
                <td>{{ row.order_count }}</td>
                <td>{{ formatMoney(row.revenue) }}</td>
                <td>
                  <span :class="row.changeClass">{{ row.changeText }}</span>
                </td>
                <td>
                  <span :class="row.changeClass">{{ row.growthText }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Summary Stats -->
      <div class="stats-grid">
        <div class="stat-card">
          <div class="stat-label">{{ t("reports.stats.totalRevenue") }}</div>
          <div class="stat-value">{{ formatMoney(totalRevenue) }}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">
            {{ t("reports.stats.avgMonthlyRevenue") }}
          </div>
          <div class="stat-value">{{ formatMoney(avgMonthlyRevenue) }}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">{{ t("reports.stats.totalOrders") }}</div>
          <div class="stat-value">{{ totalOrders }}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">{{ t("reports.stats.bestQuarter") }}</div>
          <div class="stat-value">
            {{ bestQuarter ? formatQuarter(bestQuarter) : t("reports.none") }}
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import { ref, computed, watch, onMounted } from "vue";
import { api } from "../api";
import { useFilters } from "../composables/useFilters";
import { useI18n } from "../composables/useI18n";
import { formatCurrency } from "../utils/currency";

const MAX_BAR_HEIGHT = 200; // px, matches .bar-container height

export default {
  name: "Reports",
  setup() {
    const { t, currentLocale, currentCurrency } = useI18n();
    const {
      selectedPeriod,
      selectedLocation,
      selectedCategory,
      selectedStatus,
      getCurrentFilters,
    } = useFilters();

    const loading = ref(true);
    const error = ref(null);
    const quarterlyData = ref([]);
    const monthlyData = ref([]);

    // Monotonic request id: only the latest request may write state, so a
    // slow response for old filters cannot overwrite newer data.
    let requestId = 0;

    const loadData = async () => {
      const myRequest = ++requestId;
      loading.value = true;
      error.value = null;
      try {
        const filters = getCurrentFilters();
        const [quarterly, monthly] = await Promise.all([
          api.getQuarterlyReports(filters),
          api.getMonthlyTrends(filters),
        ]);
        if (myRequest !== requestId) return;
        quarterlyData.value = quarterly;
        monthlyData.value = monthly;
      } catch (err) {
        if (myRequest !== requestId) return;
        error.value = t("reports.loadError");
        console.error("Failed to load reports:", err);
      } finally {
        // A superseded request must not hide the spinner of the newer one.
        if (myRequest === requestId) loading.value = false;
      }
    };

    watch(
      [selectedPeriod, selectedLocation, selectedCategory, selectedStatus],
      loadData,
    );
    onMounted(loadData);

    const formatMoney = (usd) => formatCurrency(usd, currentCurrency.value);

    const dateLocale = computed(() =>
      currentLocale.value === "ja" ? "ja-JP" : "en-US",
    );

    // Formatter is rebuilt only when the locale changes, not per cell/bar.
    const monthFormatter = computed(
      () =>
        new Intl.DateTimeFormat(dateLocale.value, {
          year: "numeric",
          month: "short",
          timeZone: "UTC", // avoid local-timezone shifts of the 1st of month
        }),
    );

    // 'YYYY-MM' -> localized label; malformed input is shown as-is.
    const formatMonth = (monthStr) => {
      const match = /^(\d{4})-(\d{2})$/.exec(monthStr || "");
      if (!match) return monthStr || t("reports.none");
      const monthNum = Number(match[2]);
      if (monthNum < 1 || monthNum > 12) return monthStr;
      return monthFormatter.value.format(
        new Date(Date.UTC(Number(match[1]), monthNum - 1, 1)),
      );
    };

    // 'Q3-2025' -> localized label via t(); unparseable labels shown as-is.
    const formatQuarter = (label) => {
      const match = /^Q([1-4])-(\d{4})$/.exec(label || "");
      if (!match) return label || t("reports.none");
      return t("reports.quarterLabel", { quarter: match[1], year: match[2] });
    };

    const isEmpty = computed(
      () => quarterlyData.value.length === 0 && monthlyData.value.length === 0,
    );

    // Summary stats are derived from whatever months the API returned
    // (all months, or the filtered period), hence neutral labels.
    const totalRevenue = computed(() =>
      monthlyData.value.reduce((sum, m) => sum + m.revenue, 0),
    );
    const totalOrders = computed(() =>
      monthlyData.value.reduce((sum, m) => sum + m.order_count, 0),
    );
    const avgMonthlyRevenue = computed(() =>
      monthlyData.value.length > 0
        ? totalRevenue.value / monthlyData.value.length
        : 0,
    );
    const bestQuarter = computed(() => {
      let best = null;
      for (const q of quarterlyData.value) {
        if (!best || q.total_revenue > best.total_revenue) best = q;
      }
      return best && best.total_revenue > 0 ? best.quarter : "";
    });

    // Computed once instead of rescanning all months for every bar.
    const maxRevenue = computed(() =>
      monthlyData.value.reduce((max, m) => Math.max(max, m.revenue), 0),
    );
    const getBarHeight = (revenue) =>
      maxRevenue.value === 0
        ? 0
        : (revenue / maxRevenue.value) * MAX_BAR_HEIGHT;

    const chartSummary = computed(() => {
      if (monthlyData.value.length === 0) return "";
      const peak = monthlyData.value.find(
        (m) => m.revenue === maxRevenue.value,
      );
      return t("reports.chartSummary", {
        count: monthlyData.value.length,
        peakMonth: formatMonth(peak.month),
        peakValue: formatMoney(peak.revenue),
      });
    });

    // Index of a 'YYYY-MM' string on a continuous month axis; null if malformed.
    const monthIndex = (monthStr) => {
      const match = /^(\d{4})-(\d{2})$/.exec(monthStr || "");
      return match ? Number(match[1]) * 12 + Number(match[2]) : null;
    };

    // Rows for the month-over-month table. Rows only get a change/growth
    // value when the previous row is the immediately preceding calendar
    // month: the API omits months without orders, so with gaps the previous
    // row would be a non-adjacent month and the comparison misleading.
    const monthRows = computed(() =>
      monthlyData.value.map((m, i) => {
        const row = {
          ...m,
          changeText: t("reports.none"),
          growthText: t("reports.none"),
          changeClass: "",
        };
        const prev = i > 0 ? monthlyData.value[i - 1] : null;
        const cur = monthIndex(m.month);
        const prevIdx = prev ? monthIndex(prev.month) : null;
        if (cur === null || prevIdx === null || cur - prevIdx !== 1) return row;

        const change = m.revenue - prev.revenue;
        const sign = change > 0 ? "+" : change < 0 ? "-" : "";
        row.changeText = sign + formatMoney(Math.abs(change));
        row.changeClass =
          change > 0 ? "positive-change" : change < 0 ? "negative-change" : "";
        if (prev.revenue === 0) {
          row.growthText = t("reports.notApplicable");
        } else {
          const rate = (change / prev.revenue) * 100;
          row.growthText = `${rate > 0 ? "+" : ""}${rate.toFixed(1)}%`;
        }
        return row;
      }),
    );

    const getFulfillmentClass = (rate) => {
      if (rate >= 90) return "badge success";
      if (rate >= 75) return "badge warning";
      return "badge danger";
    };

    return {
      t,
      loading,
      error,
      quarterlyData,
      monthlyData,
      isEmpty,
      monthRows,
      totalRevenue,
      avgMonthlyRevenue,
      totalOrders,
      bestQuarter,
      chartSummary,
      loadData,
      formatMoney,
      formatMonth,
      formatQuarter,
      getBarHeight,
      getFulfillmentClass,
    };
  },
};
</script>

<style scoped>
.card {
  background: var(--surface);
  border-radius: 12px;
  padding: 1.5rem;
  margin-bottom: 1.5rem;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
}

.card-header {
  margin-bottom: 1.5rem;
}

.card-title {
  font-size: 1.25rem;
  font-weight: 600;
  color: var(--text);
  margin: 0;
}

.reports-table {
  width: 100%;
  border-collapse: collapse;
}

.reports-table th {
  background: var(--surface-alt);
  padding: 0.75rem;
  text-align: left;
  font-weight: 600;
  color: var(--muted);
  border-bottom: 2px solid var(--border);
}

.reports-table td {
  padding: 0.75rem;
  border-bottom: 1px solid var(--border);
}

.reports-table tr:hover {
  background: var(--surface-alt);
}

.chart-container {
  padding: 2rem 1rem;
  min-height: 300px;
  overflow-x: auto;
}

.bar-chart {
  display: flex;
  align-items: flex-end;
  justify-content: space-around;
  height: 250px;
  gap: 0.5rem;
}

.bar-wrapper {
  display: flex;
  flex-direction: column;
  align-items: center;
  flex: 1 1 0;
  min-width: 3rem; /* keep rotated labels legible; chart scrolls instead of squashing */
  max-width: 80px;
}

.bar-container {
  height: 200px;
  display: flex;
  align-items: flex-end;
  width: 100%;
}

.bar {
  width: 100%;
  background: linear-gradient(to top, #3b82f6, #60a5fa);
  border-radius: 4px 4px 0 0;
  transition: all 0.3s;
  cursor: pointer;
}

.bar:hover {
  background: linear-gradient(to top, #2563eb, #3b82f6);
}

.bar-label {
  margin-top: 0.5rem;
  font-size: 0.75rem;
  color: var(--muted);
  text-align: center;
  transform: rotate(-45deg);
  white-space: nowrap;
  margin-top: 1.5rem;
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
  gap: 1rem;
  margin-top: 1.5rem;
}

.stat-card {
  background: var(--surface);
  border-radius: 12px;
  padding: 1.5rem;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
  border-left: 4px solid #3b82f6;
}

.stat-label {
  font-size: 0.875rem;
  color: var(--muted);
  margin-bottom: 0.5rem;
}

.stat-value {
  font-size: 1.875rem;
  font-weight: 700;
  color: var(--text);
}

.badge {
  padding: 0.25rem 0.75rem;
  border-radius: 9999px;
  font-size: 0.875rem;
  font-weight: 500;
}

.badge.success {
  background: var(--success-bg);
  color: var(--success-fg);
}

.badge.warning {
  background: var(--warning-bg);
  color: var(--warning-fg);
}

.badge.danger {
  background: var(--danger-bg);
  color: var(--danger-fg);
}

.positive-change {
  color: var(--success-text);
  font-weight: 600;
}

.negative-change {
  color: var(--danger-text);
  font-weight: 600;
}

.error {
  background: var(--danger-soft);
  color: var(--danger-fg);
  padding: 1rem;
  border-radius: 8px;
  margin: 1rem 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

.retry-btn {
  padding: 0.375rem 0.875rem;
  border: 1px solid var(--danger-fg);
  border-radius: 6px;
  background: var(--surface);
  color: var(--danger-fg);
  font-weight: 600;
  cursor: pointer;
}

.empty {
  text-align: center;
  padding: 3rem;
  color: var(--muted);
}
</style>
