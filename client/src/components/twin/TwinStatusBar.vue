<script setup>
import { ref, computed, watch, onBeforeUnmount } from "vue";
import { useI18n } from "../../composables/useI18n";
import TwinIcon from "./TwinIcon.vue";
import TwinIconButton from "./TwinIconButton.vue";
import TwinLegend from "./TwinLegend.vue";

// Bottom status bar (28 px): live connection, simulation time, the single
// "Demo data" chip, render quality, pause and the legend popover. On phones
// only the connection pill and the pause button remain.
const props = defineProps({
  connection: { type: String, default: "connecting" },
  simTime: { type: String, default: "" }, // HH:MM:SS from the latest event
  paused: { type: Boolean, default: false },
  prefersReducedMotion: { type: Boolean, default: false },
  narrow: { type: Boolean, default: false },
  demo: { type: Boolean, default: false }, // the current view involves demo data
  legendOpen: { type: Boolean, default: false },
  legend: { type: Object, required: true }, // props of TwinLegend
  // Render quality: `quality` is the user's choice, `qualityInfo` what the
  // engine reports ({ mode, tier })
  quality: { type: String, default: "auto" },
  qualityInfo: { type: Object, default: null },
  show3dControls: { type: Boolean, default: true },
});
const emit = defineEmits([
  "toggle-pause",
  "toggle-legend",
  "close-legend",
  "update:quality",
]);

const { t } = useI18n();

const connLabel = computed(() => t(`twin.connection.${props.connection}`));
const QUALITIES = ["auto", "high", "medium", "low"];
// "Auto (High)": the tier the governor picked is shown next to the mode
const qualityText = (q) => {
  const base = t(`twin.quality.${q}`);
  return q === "auto" && props.qualityInfo?.tier
    ? `${base} (${t(`twin.quality.${props.qualityInfo.tier}`)})`
    : base;
};

// ---- popovers: the demo notice and the filter note -------------------------
// null | 'demo' | 'info'. Each closes on Escape (own handler: it must not also
// peel the camera) and on a click elsewhere.
const pop = ref(null);
const root = ref(null);
const demoBtn = ref(null);
const infoBtn = ref(null);
const closePop = (refocus = false) => {
  const was = pop.value;
  pop.value = null;
  document.removeEventListener("pointerdown", onOutside, true);
  if (refocus) (was === "demo" ? demoBtn.value : infoBtn.value?.$el)?.focus();
};
const onOutside = (e) => {
  if (!root.value?.querySelector(".pop-wrap")?.contains(e.target)) closePop();
};
const togglePop = (name) => {
  if (pop.value === name) return closePop(true);
  pop.value = name;
  document.addEventListener("pointerdown", onOutside, true);
};
const onPopKey = (e) => {
  if (e.key !== "Escape" || !pop.value) return;
  e.preventDefault();
  e.stopPropagation();
  closePop(true);
};
onBeforeUnmount(() =>
  document.removeEventListener("pointerdown", onOutside, true),
);

// Legend: a click outside closes it (Escape is handled by the view)
const legendWrap = ref(null);
const legendBtn = ref(null);
defineExpose({ focusLegend: () => legendBtn.value?.$el.focus() });
const onLegendOutside = (e) => {
  if (!legendWrap.value?.contains(e.target)) emit("close-legend");
};
// Open from the button, the L key or the panels menu: the outside-click
// listener follows the prop, and exists only while the popover is open
watch(
  () => props.legendOpen,
  (on) => {
    if (on) document.addEventListener("pointerdown", onLegendOutside, true);
    else document.removeEventListener("pointerdown", onLegendOutside, true);
  },
);
const toggleLegend = () => emit("toggle-legend");
onBeforeUnmount(() =>
  document.removeEventListener("pointerdown", onLegendOutside, true),
);
</script>

<template>
  <div ref="root" class="status-bar" @keydown="onPopKey">
    <span
      class="conn-pill"
      :class="connection"
      role="status"
      aria-live="polite"
      :aria-label="t('twin.connection.label', { status: connLabel })"
    >
      <span class="conn-dot" aria-hidden="true"></span>{{ connLabel }}
    </span>
    <span v-if="!narrow" class="sim-time" :title="t('twin.bar.simTime')"
      ><span class="sim-label">{{ t("twin.bar.simTime") }}</span>
      {{ simTime || "--:--:--" }}</span
    >

    <div class="spacer"></div>

    <div v-if="!narrow" class="pop-wrap">
      <button
        v-if="demo"
        ref="demoBtn"
        type="button"
        class="demo-chip"
        :aria-expanded="pop === 'demo'"
        aria-haspopup="dialog"
        @click="togglePop('demo')"
      >
        {{ t("twin.demo.label") }}
      </button>
      <TwinIconButton
        ref="infoBtn"
        icon="info"
        :label="t('twin.bar.filterInfo')"
        :active="pop === 'info'"
        :aria-expanded="pop === 'info'"
        aria-haspopup="dialog"
        @click="togglePop('info')"
      />
      <div
        v-if="pop && (pop !== 'demo' || demo)"
        class="popover"
        role="dialog"
        :aria-label="
          pop === 'demo' ? t('twin.demo.label') : t('twin.bar.filterInfo')
        "
      >
        {{ pop === "demo" ? t("twin.demo.notice") : t("twin.filterNote") }}
      </div>
    </div>

    <label
      v-if="!narrow && show3dControls"
      class="quality"
      :title="t('twin.quality.label')"
    >
      <span class="q-label">{{ t("twin.quality.label") }}</span>
      <select
        class="q-select"
        :value="quality"
        :aria-label="t('twin.quality.label')"
        @change="emit('update:quality', $event.target.value)"
      >
        <option v-for="q in QUALITIES" :key="q" :value="q">
          {{ qualityText(q) }}
        </option>
      </select>
    </label>

    <TwinIconButton
      :icon="paused ? 'play' : 'pause'"
      :label="paused ? t('twin.pause.resume') : t('twin.pause.label')"
      :active="paused"
      :prominent="prefersReducedMotion"
      @click="emit('toggle-pause')"
    />

    <div v-if="!narrow" ref="legendWrap" class="pop-wrap">
      <TwinIconButton
        ref="legendBtn"
        icon="legend"
        :label="t('twin.legend.title')"
        :active="legendOpen"
        :aria-expanded="legendOpen"
        aria-haspopup="dialog"
        @click="toggleLegend"
      />
      <div v-if="legendOpen" class="legend-pop">
        <TwinLegend v-bind="legend" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.status-bar {
  position: relative;
  z-index: 30;
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  height: 28px;
  padding: 0 8px;
  border-top: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  font-size: 0.75rem;
}

.spacer {
  flex: 1;
}

.conn-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
}

.conn-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--muted);
}
.conn-pill.live .conn-dot {
  background: var(--success-text);
}
.conn-pill.reconnecting .conn-dot,
.conn-pill.connecting .conn-dot {
  background: var(--warning-text);
}
.conn-pill.offline .conn-dot {
  background: var(--danger-text);
}

.sim-time {
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}
.sim-label {
  color: var(--muted);
}

.pop-wrap {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
}

.demo-chip {
  height: 20px;
  padding: 0 8px;
  border: 1px solid var(--link);
  border-radius: 999px;
  background: transparent;
  /* toward --text: the pure accent colours are < 4.5:1 on light */
  color: color-mix(in srgb, var(--link) 75%, var(--text));
  font: inherit;
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
}
.demo-chip:focus-visible,
.q-select:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}

.popover,
.legend-pop {
  position: absolute;
  z-index: 40;
  right: 0;
  bottom: calc(100% + 8px);
}

.popover {
  width: 280px;
  padding: 8px 12px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--surface);
  box-shadow: 0 8px 24px var(--shadow);
  color: var(--text);
  line-height: 1.4;
}

.quality {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.q-label {
  color: var(--muted);
}
.q-select {
  height: 20px;
  padding: 0 4px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 0.75rem;
}
</style>
