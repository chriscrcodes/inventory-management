<script setup>
import { ref, computed, nextTick, onBeforeUnmount } from "vue";
import { useI18n } from "../../composables/useI18n";
import TwinBreadcrumb from "./TwinBreadcrumb.vue";
import TwinIconButton from "./TwinIconButton.vue";
import TwinIcon from "./TwinIcon.vue";

// Top toolbar (44 px): Stage toggle, inline breadcrumb, search trigger (the
// palette itself is TwinSearch), and the view tools as icon buttons. Under
// 768 px only the Stage toggle, the breadcrumb, a search icon and a "more"
// menu remain; the menu carries every other action.
const props = defineProps({
  nodeId: { type: String, default: null },
  narrow: { type: Boolean, default: false },
  stageOpen: { type: Boolean, default: false },
  propsOpen: { type: Boolean, default: false },
  legendOpen: { type: Boolean, default: false },
  kpisOpen: { type: Boolean, default: true },
  immersive: { type: Boolean, default: true },
  paused: { type: Boolean, default: false },
  prefersReducedMotion: { type: Boolean, default: false },
  // 2D view is on (manual choice or WebGL missing)
  in2d: { type: Boolean, default: false },
  canSwitchView: { type: Boolean, default: true },
  canReset: { type: Boolean, default: true },
});
const emit = defineEmits([
  "select",
  "toggle-stage",
  "toggle-props",
  "toggle-legend",
  "toggle-kpis",
  "toggle-immersive",
  "toggle-pause",
  "toggle-view",
  "reset-view",
  "open-search",
  "open-shortcuts",
]);

const { t } = useI18n();

const root = ref(null);
const stageBtn = ref(null);
const searchBtn = ref(null);
const immersiveBtn = ref(null);
const shortcutsBtn = ref(null);
const menuBtn = ref(null);
const menuEl = ref(null);
// null | 'panels' | 'more'
const menu = ref(null);

// Lets the view return focus to the control that opened something
defineExpose({
  focusStage: () => stageBtn.value?.$el.focus(),
  focusSearch: () => searchBtn.value?.focus(),
  focusImmersive: () => immersiveBtn.value?.$el.focus(),
  focusShortcuts: () => shortcutsBtn.value?.$el.focus(),
});

// Panel toggles: shared by the desktop "panels" menu and the phone "more" menu
const panelItems = computed(() => [
  {
    id: "stage",
    label: t("twin.panels.stage"),
    key: "S",
    checked: props.stageOpen,
    run: () => emit("toggle-stage"),
  },
  {
    id: "props",
    label: t("twin.panels.properties"),
    key: "P",
    checked: props.propsOpen,
    run: () => emit("toggle-props"),
  },
  {
    id: "legend",
    label: t("twin.panels.legend"),
    key: "L",
    checked: props.legendOpen,
    run: () => emit("toggle-legend"),
  },
  {
    id: "kpis",
    label: t("twin.panels.kpis"),
    key: "",
    checked: props.kpisOpen,
    run: () => emit("toggle-kpis"),
  },
]);
// Actions the phone toolbar has no room for
const actionItems = computed(() => [
  ...(props.canSwitchView
    ? [
        {
          id: "view",
          label: props.in2d ? t("twin.switchTo3d") : t("twin.switchTo2d"),
          key: props.in2d ? "3" : "2",
          run: () => emit("toggle-view"),
        },
      ]
    : []),
  ...(props.canReset
    ? [
        {
          id: "reset",
          label: t("twin.resetView"),
          key: "",
          run: () => emit("reset-view"),
        },
      ]
    : []),
  {
    id: "pause",
    label: props.paused ? t("twin.pause.resume") : t("twin.pause.label"),
    key: "Space",
    checked: props.paused,
    run: () => emit("toggle-pause"),
  },
]);
const moreItems = computed(() => [
  ...actionItems.value,
  ...panelItems.value,
  {
    id: "immersive",
    label: props.immersive
      ? t("twin.immersive.exit")
      : t("twin.immersive.enter"),
    key: "F",
    checked: props.immersive,
    run: () => emit("toggle-immersive"),
  },
  {
    id: "shortcuts",
    label: t("twin.shortcuts.open"),
    key: "?",
    run: () => emit("open-shortcuts"),
  },
]);
const menuItems = computed(() =>
  menu.value === "more" ? moreItems.value : panelItems.value,
);

const closeMenu = (refocus = false) => {
  menu.value = null;
  document.removeEventListener("pointerdown", onOutside, true);
  if (refocus) menuBtn.value?.$el.focus();
};
const onOutside = (e) => {
  if (
    !menuEl.value?.contains(e.target) &&
    !menuBtn.value?.$el.contains(e.target)
  )
    closeMenu();
};
const openMenu = async (kind) => {
  if (menu.value === kind) return closeMenu(true);
  menu.value = kind;
  document.addEventListener("pointerdown", onOutside, true);
  await nextTick();
  menuEl.value?.querySelector("button")?.focus();
};
const onMenuKey = (e) => {
  if (e.key === "Escape") {
    // Closes the menu only (the view's Escape peeling must not also fire)
    e.preventDefault();
    e.stopPropagation();
    closeMenu(true);
    return;
  }
  const items = [...menuEl.value.querySelectorAll("button")];
  const i = items.indexOf(document.activeElement);
  let next = -1;
  if (e.key === "ArrowDown") next = (i + 1) % items.length;
  else if (e.key === "ArrowUp") next = (i - 1 + items.length) % items.length;
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = items.length - 1;
  else if (e.key === "Tab") return closeMenu();
  if (next >= 0) {
    e.preventDefault();
    items[next]?.focus();
  }
};
const runItem = (item) => {
  // Toggles keep the menu open so several panels can be set in one go
  if (item.checked === undefined) closeMenu(true);
  item.run();
};
onBeforeUnmount(() =>
  document.removeEventListener("pointerdown", onOutside, true),
);

// Arrow keys move between the toolbar buttons (APG toolbar); Tab leaves it
const onToolbarKey = (e) => {
  if (menu.value || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
  if (e.target.closest(".crumb-nav, .search-trigger")) return;
  const buttons = [...root.value.querySelectorAll("button")].filter(
    (b) => !b.closest(".crumb-nav") && !b.closest(".tb-menu"),
  );
  const i = buttons.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  const next =
    (i + (e.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next].focus();
};
</script>

<template>
  <div
    ref="root"
    class="toolbar"
    role="toolbar"
    :aria-label="t('twin.toolbar.label')"
    @keydown="onToolbarKey"
  >
    <TwinIconButton
      ref="stageBtn"
      icon="stage"
      :label="t('twin.panels.stageHint')"
      :active="stageOpen"
      :aria-pressed="stageOpen"
      aria-controls="twin-stage-dock"
      @click="emit('toggle-stage')"
    />

    <TwinBreadcrumb :node-id="nodeId" @select="emit('select', $event)" />

    <button
      ref="searchBtn"
      type="button"
      class="search-trigger"
      :class="{ compact: narrow }"
      aria-haspopup="dialog"
      :title="t('twin.search.trigger')"
      :aria-label="t('twin.search.trigger')"
      @click="emit('open-search')"
    >
      <TwinIcon name="search" :size="16" />
      <span v-if="!narrow" class="trigger-text">{{
        t("twin.search.trigger")
      }}</span>
    </button>

    <div v-if="!narrow" class="tools">
      <TwinIconButton
        v-if="canSwitchView"
        :text="in2d ? '3D' : '2D'"
        :label="in2d ? t('twin.switchTo3d') : t('twin.switchTo2d')"
        @click="emit('toggle-view')"
      />
      <TwinIconButton
        v-if="canReset"
        icon="reset"
        :label="t('twin.resetView')"
        @click="emit('reset-view')"
      />
      <TwinIconButton
        :icon="paused ? 'play' : 'pause'"
        :label="paused ? t('twin.pause.resume') : t('twin.pause.label')"
        :active="paused"
        :prominent="prefersReducedMotion"
        @click="emit('toggle-pause')"
      />
      <TwinIconButton
        ref="menuBtn"
        icon="panels"
        :label="t('twin.panels.menu')"
        :active="menu === 'panels'"
        aria-haspopup="menu"
        :aria-expanded="menu === 'panels'"
        @click="openMenu('panels')"
      />
      <TwinIconButton
        ref="immersiveBtn"
        :icon="immersive ? 'compress' : 'expand'"
        :label="
          immersive ? t('twin.immersive.exit') : t('twin.immersive.enter')
        "
        :active="immersive"
        @click="emit('toggle-immersive')"
      />
      <TwinIconButton
        ref="shortcutsBtn"
        text="?"
        :label="t('twin.shortcuts.open')"
        @click="emit('open-shortcuts')"
      />
    </div>
    <div v-else class="tools">
      <TwinIconButton
        ref="menuBtn"
        icon="more"
        :label="t('twin.panels.more')"
        :active="menu === 'more'"
        aria-haspopup="menu"
        :aria-expanded="menu === 'more'"
        @click="openMenu('more')"
      />
    </div>

    <ul
      v-if="menu"
      ref="menuEl"
      class="tb-menu"
      role="menu"
      :aria-label="
        menu === 'more' ? t('twin.panels.more') : t('twin.panels.menu')
      "
      @keydown="onMenuKey"
    >
      <li v-for="item in menuItems" :key="item.id" role="none">
        <button
          type="button"
          class="menu-item"
          :role="item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'"
          :aria-checked="item.checked === undefined ? undefined : item.checked"
          @click="runItem(item)"
        >
          <span class="check" aria-hidden="true">
            <TwinIcon v-if="item.checked" name="check" :size="14" />
          </span>
          <span class="item-label">{{ item.label }}</span>
          <kbd v-if="item.key && !narrow" class="item-key" aria-hidden="true">{{
            item.key
          }}</kbd>
        </button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.toolbar {
  position: relative;
  z-index: 30;
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  height: 44px;
  padding: 0 8px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
}

.tools {
  display: flex;
  flex: none;
  align-items: center;
  gap: 2px;
}

.search-trigger {
  display: inline-flex;
  flex: 0 1 260px;
  align-items: center;
  gap: 8px;
  min-width: 0;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--surface-alt);
  color: var(--muted);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}

.search-trigger.compact {
  flex: none;
  justify-content: center;
  width: 28px;
  padding: 0;
  border-color: transparent;
  background: transparent;
  color: var(--text-2);
}

.search-trigger:hover {
  background: var(--surface-hover);
  color: var(--text);
}

.search-trigger:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}

.trigger-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tb-menu {
  position: absolute;
  z-index: 40;
  top: calc(100% + 4px);
  right: 8px;
  min-width: 14rem;
  margin: 0;
  padding: 4px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--surface);
  box-shadow: 0 8px 24px var(--shadow);
  list-style: none;
}

.menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text);
  font: inherit;
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
}

.menu-item:hover,
.menu-item:focus-visible {
  background: var(--surface-hover);
  outline: none;
}

.menu-item:focus-visible {
  box-shadow: inset 0 0 0 2px var(--primary);
}

.menu-item:hover .item-key,
.menu-item:focus-visible .item-key {
  color: var(--text-2);
}

.check {
  display: inline-flex;
  flex: none;
  width: 14px;
  color: var(--primary);
}

.item-label {
  flex: 1;
}

.item-key {
  color: var(--muted);
  font: inherit;
  font-size: 0.6875rem;
}
</style>
