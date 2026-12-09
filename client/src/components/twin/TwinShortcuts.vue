<script setup>
import { ref, watch, nextTick } from "vue";
import { useI18n } from "../../composables/useI18n";
import { trapTab } from "../../composables/useFocusTrap";
import TwinIconButton from "./TwinIconButton.vue";

// Keyboard shortcuts overlay (opened with ?). Modal: focus is trapped inside,
// Escape closes it and the view hands focus back to whatever opened it.
const props = defineProps({
  open: { type: Boolean, default: false },
});
const emit = defineEmits(["close"]);

const { t } = useI18n();

const panel = ref(null);
const closeBtn = ref(null);

// Keys are literal key names (not translated); only the actions are
const ROWS = [
  { id: "immersive", keys: ["F"] },
  { id: "search", keys: ["/", "Ctrl+K"] },
  { id: "pause", keys: ["Space"] },
  { id: "stage", keys: ["S"] },
  { id: "properties", keys: ["P"] },
  { id: "legend", keys: ["L"] },
  { id: "view", keys: ["2", "3"] },
  { id: "enter", keys: ["Enter"] },
  // The key name is a word here, so it is translated
  { id: "doubleClick", keys: [], textKey: "twin.shortcuts.doubleClickKey" },
  { id: "help", keys: ["?"] },
  { id: "escape", keys: ["Esc"] },
];

watch(
  () => props.open,
  async (on) => {
    if (!on) return;
    await nextTick();
    closeBtn.value?.$el.focus();
  },
);

const onKeydown = (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    emit("close");
    return;
  }
  trapTab(e, panel.value);
};
</script>

<template>
  <div v-if="open" class="backdrop" @mousedown.self="emit('close')">
    <div
      ref="panel"
      class="panel"
      role="dialog"
      aria-modal="true"
      :aria-label="t('twin.shortcuts.title')"
      @keydown="onKeydown"
    >
      <div class="head">
        <span class="title">{{ t("twin.shortcuts.title") }}</span>
        <TwinIconButton
          ref="closeBtn"
          icon="close"
          :label="t('twin.shortcuts.close')"
          @click="emit('close')"
        />
      </div>
      <dl class="rows">
        <div v-for="r in ROWS" :key="r.id" class="row">
          <dt>{{ t(`twin.shortcuts.${r.id}`) }}</dt>
          <dd>
            <kbd v-if="r.textKey">{{ t(r.textKey) }}</kbd>
            <template v-for="(k, i) in r.keys" :key="k"
              ><span v-if="i" class="or">{{ t("twin.shortcuts.or") }}</span
              ><kbd>{{ k }}</kbd></template
            >
          </dd>
        </div>
      </dl>
    </div>
  </div>
</template>

<style scoped>
.backdrop {
  position: absolute;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: color-mix(in srgb, var(--bg) 55%, transparent);
}

.panel {
  width: min(420px, 100%);
  max-height: 100%;
  overflow-y: auto;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: 0 16px 48px var(--shadow);
  color: var(--text);
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 8px 8px 16px;
  border-bottom: 1px solid var(--border);
}

.title {
  font-size: 0.875rem;
  font-weight: 600;
}

.rows {
  margin: 0;
  padding: 8px 16px 16px;
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 0.8125rem;
}
.row:last-child {
  border-bottom: 0;
}

dt {
  color: var(--text-2);
  font-weight: 400;
}

dd {
  display: flex;
  flex: none;
  align-items: center;
  gap: 4px;
  margin: 0;
}

kbd {
  min-width: 22px;
  padding: 1px 6px;
  border: 1px solid var(--border-strong);
  border-radius: 4px;
  background: var(--surface-alt);
  color: var(--text);
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  text-align: center;
}

.or {
  color: var(--muted);
  font-size: 0.75rem;
}
</style>
