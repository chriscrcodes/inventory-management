<script setup>
import { useI18n } from "../../composables/useI18n";
import TwinIcon from "./TwinIcon.vue";

// Floating chip shown while the app header and filter bar are hidden: the
// always-visible way back to the normal layout (the F key does the same).
const emit = defineEmits(["exit"]);
const { t } = useI18n();
</script>

<template>
  <button type="button" class="chip" @click="emit('exit')">
    <TwinIcon name="compress" :size="14" />
    {{ t("twin.immersive.exit") }}
  </button>
</template>

<style scoped>
.chip {
  position: absolute;
  z-index: 25;
  bottom: 36px;
  left: 50%;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 12px;
  transform: translateX(-50%);
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  background: var(--tw-panel);
  box-shadow: 0 4px 12px var(--shadow);
  color: var(--text);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
  white-space: nowrap;
}

.chip:hover {
  background: var(--surface-hover);
}

.chip:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
</style>
