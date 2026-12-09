<script setup>
import { computed } from "vue";
import { useI18n } from "../../composables/useI18n";
import ModeGlyph from "./ModeGlyph.vue";

// Compact legend popover (opened from the status bar). It lists only what the
// current view actually shows, in one two-column grid.
const props = defineProps({
  // 'globe' | 'campus' | 'warehouse' | 'factory' | 'fallback' (the 2D view)
  scope: { type: String, required: true },
  warehouses: { type: Boolean, default: false }, // globe: warehouse markers exist
  factories: { type: Boolean, default: false }, // globe: factory markers exist
  modes: { type: Array, default: () => [] }, // globe: vehicle modes in use
  rackKinds: { type: Array, default: () => [] }, // 'ok' | 'low' | 'critical' | 'filler'
  cellStates: { type: Array, default: () => [] }, // state keys present on the floor
  beacon: { type: Boolean, default: false }, // a machine is down
  berth: { type: Boolean, default: false },
  apron: { type: Boolean, default: false },
  docks: { type: Boolean, default: false },
});

const { t } = useI18n();

const RACK_TEXT = {
  ok: "twin.legend.rackOk",
  low: "twin.legend.rackLow",
  critical: "twin.legend.rackCritical",
  filler: "twin.legend.rackFiller",
};

const items = computed(() => {
  const out = [];
  const push = (id, kind, cls, label) => out.push({ id, kind, cls, label });
  if (props.scope === "globe") {
    if (props.warehouses) push("site", "dot", "site", t("twin.legend.site"));
    if (props.factories)
      push("factory", "diamond", "factory", t("twin.legend.factory"));
    push("land", "dot", "land", t("twin.legend.land"));
    for (const m of props.modes)
      push(`mode-${m}`, "mode", m, t(`twin.legend.${m}`));
    return out;
  }
  if (props.scope === "campus") {
    // Buildings carry a status beacon; the quay and apron exist per city
    push("c-run", "lamp", "st-running", t("twin.legend.campusRunning"));
    push("c-down", "lamp", "st-down", t("twin.legend.campusDown"));
    if (props.berth) push("berth", "sq", "berth", t("twin.legend.berth"));
    if (props.apron) push("apron", "sq", "apron", t("twin.legend.apron"));
    return out;
  }
  if (props.scope === "warehouse" || props.scope === "fallback") {
    for (const k of props.rackKinds)
      push(`rack-${k}`, "sq", k, t(RACK_TEXT[k]));
  }
  if (props.scope === "factory" || props.scope === "fallback") {
    for (const k of props.cellStates)
      push(`cell-${k}`, "lamp", `st-${k}`, t(`twin.cellState.${k}`));
  }
  if (props.scope === "factory") {
    if (props.beacon) push("beacon", "ring", "beacon", t("twin.legend.beacon"));
    push("tech", "dot", "tech", t("twin.legend.technician"));
    if (props.berth) push("berth", "sq", "berth", t("twin.legend.berth"));
    if (props.apron) push("apron", "sq", "apron", t("twin.legend.apron"));
  }
  if (props.docks && props.scope !== "fallback") {
    push("dock-in", "sq", "dock-in", t("twin.legend.dockInbound"));
    push("dock-out", "sq", "dock-out", t("twin.legend.dockOutbound"));
  }
  return out;
});
</script>

<template>
  <div class="legend" role="group" :aria-label="t('twin.legend.title')">
    <ul class="grid">
      <li v-for="i in items" :key="i.id" class="item">
        <!-- Shape and line style carry the meaning too, never colour alone -->
        <template v-if="i.kind === 'mode'">
          <ModeGlyph :mode="i.cls" :size="13" />
          <svg
            class="lane"
            viewBox="0 0 24 4"
            width="20"
            height="4"
            aria-hidden="true"
          >
            <line
              x1="0"
              y1="2"
              x2="24"
              y2="2"
              stroke="currentColor"
              stroke-width="2"
              :stroke-dasharray="
                i.cls === 'plane'
                  ? '6 3'
                  : i.cls === 'truck'
                    ? '1.5 3.5'
                    : 'none'
              "
            />
          </svg>
        </template>
        <span v-else class="swatch" :class="[i.kind, i.cls]"></span>
        <span class="text">{{ i.label }}</span>
      </li>
    </ul>
    <p v-if="!items.length" class="none">{{ t("twin.legend.none") }}</p>
  </div>
</template>

<style scoped>
.legend {
  width: 300px;
  max-width: calc(100vw - 16px);
  padding: 8px 12px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--surface);
  box-shadow: 0 8px 24px var(--shadow);
  color: var(--text);
  font-size: 0.75rem;
}

.grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.text {
  min-width: 0;
  overflow-wrap: anywhere;
}

.none {
  margin: 0;
  color: var(--muted);
}

.lane {
  flex: none;
}

.swatch {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
}
.swatch.sq,
.swatch.lamp {
  border-radius: 2px;
}
.swatch.diamond {
  border-radius: 1px;
  background: var(--link);
  transform: rotate(45deg) scale(0.85);
}
.swatch.ring {
  border: 2px solid var(--danger-text);
  background: transparent;
}

.swatch.site {
  background: var(--warning-text);
}
.swatch.land {
  background: var(--link);
}
.swatch.tech {
  background: var(--warning-text);
}
.swatch.ok {
  background: var(--success-text);
}
.swatch.low {
  background: var(--warning-text);
}
.swatch.critical {
  background: var(--danger-text);
}
/* Filler racks are drawn muted grey (and opaque) in the scene */
.swatch.filler {
  background: var(--muted);
}
.swatch.dock-in {
  background: var(--link);
}
.swatch.dock-out {
  background: var(--muted);
}
.swatch.berth {
  border: 1px solid var(--link);
  background: color-mix(in srgb, var(--link) 45%, var(--bg));
}
.swatch.apron {
  border: 1px solid var(--muted);
  background: color-mix(in srgb, var(--muted) 45%, var(--bg));
}

/* Cell state colours (shared variables, see App.vue) */
.swatch.st-running {
  background: var(--state-running);
}
.swatch.st-idle {
  background: var(--state-idle);
}
.swatch.st-starved {
  background: var(--state-starved);
}
.swatch.st-blocked {
  background: var(--state-blocked);
}
.swatch.st-down {
  background: var(--state-down);
}
.swatch.st-changeover {
  background: var(--state-changeover);
}
</style>
