<script setup>
import { ref } from "vue";
import { trapTab } from "../../composables/useFocusTrap";
import TwinIconButton from "./TwinIconButton.vue";

// Shared shell of the Stage (left) and Properties (right) docks. Closed it is
// a 40 px rail (slot `rail`); open it is an overlay panel above the scene (it
// never pushes the viewport) with a head (slot `head`) and a body (default
// slot). Under 768 px an open dock is a bottom sheet with a focus trap.
defineProps({
  side: { type: String, required: true }, // 'left' | 'right'
  open: { type: Boolean, default: false },
  label: { type: String, required: true }, // aria-label of the <aside>
  closeLabel: { type: String, required: true },
  sheet: { type: Boolean, default: false }, // bottom sheet (narrow screens)
});
const emit = defineEmits(["close"]);

const root = ref(null);

// Moves focus into the open dock (user-initiated opens only: the caller
// decides). Prefers the roving tab stop (tree row, selected tab), then the
// first control of the body, then the panel itself.
const focusFirst = () => {
  const el = root.value;
  if (!el) return;
  const target =
    el.querySelector(
      '.dock-body [tabindex="0"], .dock-head [aria-selected="true"]',
    ) ||
    el.querySelector(
      ".dock-body button, .dock-body input, .dock-body select",
    ) ||
    el.querySelector(".dock-head button") ||
    el;
  target.focus();
};
defineExpose({ focusFirst, root });

// A sheet is modal-like on a phone: Tab stays inside it
const onKeydown = (e, isSheet) => {
  if (isSheet) trapTab(e, root.value);
};
</script>

<template>
  <aside
    ref="root"
    class="dock"
    :class="[side, { open, rail: !open, sheet: sheet && open }]"
    :aria-label="label"
    tabindex="-1"
    @keydown="onKeydown($event, sheet && open)"
  >
    <template v-if="open">
      <div v-if="sheet" class="handle" aria-hidden="true"></div>
      <div class="dock-head">
        <div class="head-slot"><slot name="head" /></div>
        <TwinIconButton
          icon="close"
          :label="closeLabel"
          class="dock-close"
          @click="emit('close')"
        />
      </div>
      <div class="dock-body"><slot /></div>
    </template>
    <div v-else class="rail-buttons"><slot name="rail" /></div>
  </aside>
</template>

<style scoped>
.dock {
  position: absolute;
  z-index: 10;
  color: var(--text);
  font-size: 0.75rem;
}

.dock:focus {
  outline: none;
}

/* Closed: a compact 40 px rail that hugs its buttons, so it hides as little
   of the scene as possible */
.dock.rail {
  top: 8px;
  display: flex;
  flex-direction: column;
  width: 40px;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--tw-panel);
}
.dock.rail.left {
  left: 8px;
}
.dock.rail.right {
  right: 8px;
}

.rail-buttons {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* Open: an overlay panel the full height of the viewport */
.dock.open {
  top: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  background: var(--tw-panel);
  box-shadow: 0 8px 24px var(--shadow);
  animation: dock-in 0.16s ease-out;
}
.dock.open.left {
  left: 0;
  width: 280px;
  border-right: 1px solid var(--border);
}
.dock.open.right {
  right: 0;
  width: 320px;
  border-left: 1px solid var(--border);
}

.dock-head {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-height: 40px;
  padding: 0 8px 0 12px;
  border-bottom: 1px solid var(--border);
}

.head-slot {
  display: flex;
  flex: 1;
  align-items: center;
  min-width: 0;
}

.dock-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

/* Bottom sheet: about 60% of the view, with a drag-handle look */
.dock.sheet {
  top: auto;
  right: 0;
  bottom: 0;
  left: 0;
  width: auto;
  height: 60%;
  border: 0;
  border-top: 1px solid var(--border-strong);
  border-radius: 12px 12px 0 0;
  animation: sheet-in 0.18s ease-out;
}
.dock.sheet.open.left,
.dock.sheet.open.right {
  width: auto;
  border-left: 0;
  border-right: 0;
}

.handle {
  flex: none;
  width: 36px;
  height: 4px;
  margin: 6px auto 0;
  border-radius: 2px;
  background: var(--border-strong);
}

/* Slide only: an opacity fade would let the scene show through the panel
   while it opens (panels are opaque, always) */
@keyframes dock-in {
  from {
    transform: translateX(var(--dock-from, -12px));
  }
}
.dock.open.right {
  --dock-from: 12px;
}
@keyframes sheet-in {
  from {
    transform: translateY(24px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .dock.open,
  .dock.sheet {
    animation: none;
  }
}
</style>
