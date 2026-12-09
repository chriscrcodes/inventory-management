<script setup>
import TwinIcon from "./TwinIcon.vue";

// The 28 x 28 icon button used by the toolbar, docks and status bar. `label`
// is both the tooltip and the accessible name. `text` draws a short glyph
// ("2D", "?") instead of an icon. Other attributes (aria-pressed,
// aria-expanded, @click...) fall through to the <button>.
defineProps({
  icon: { type: String, default: "" },
  text: { type: String, default: "" },
  label: { type: String, required: true },
  active: { type: Boolean, default: false }, // pressed look (toggles, open panels)
  prominent: { type: Boolean, default: false }, // prefers-reduced-motion pause
  badge: { type: String, default: "" },
});
</script>

<template>
  <button
    type="button"
    class="tw-btn"
    :class="{ active, prominent }"
    :title="label"
    :aria-label="label"
  >
    <TwinIcon v-if="icon" :name="icon" />
    <span v-else class="glyph" aria-hidden="true">{{ text }}</span>
    <span v-if="badge" class="badge" aria-hidden="true">{{ badge }}</span>
  </button>
</template>

<style scoped>
.tw-btn {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  font: inherit;
  cursor: pointer;
}

.tw-btn:hover {
  background: var(--surface-hover);
  color: var(--text);
}

.tw-btn:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}

/* Pressed / open: a filled tint, never colour alone (the tooltip names it) */
.tw-btn.active {
  border-color: var(--border-strong);
  background: var(--surface-hover);
  color: var(--text);
}

/* prefers-reduced-motion: the pause control is the way to stop motion */
.tw-btn.prominent {
  border-color: var(--primary);
}

.tw-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.glyph {
  font-size: 0.6875rem;
  font-weight: 700;
  letter-spacing: 0;
  line-height: 1;
}

/* Unread count on the Feed tab */
.badge {
  position: absolute;
  top: -6px;
  right: -8px;
  min-width: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--primary);
  color: var(--on-primary);
  font-size: 0.6875rem;
  font-weight: 700;
  line-height: 16px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
</style>
