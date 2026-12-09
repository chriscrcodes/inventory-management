<script setup>
import {
  ref,
  computed,
  watch,
  nextTick,
  onMounted,
  onBeforeUnmount,
} from "vue";
import { useI18n } from "../../composables/useI18n";
import { useHierarchy } from "../../composables/useHierarchy";

// Enterprise > Site > Area > Line > Cell for the current node, inline in the
// toolbar. When the toolbar is narrow the middle crumbs collapse behind an
// ellipsis menu (first crumb, menu, last crumb(s)).
const props = defineProps({
  nodeId: { type: String, default: null },
});
const emit = defineEmits(["select"]);

const { t } = useI18n();
const { enterprise, byId, pathNodes, labelOf, levelLabel } = useHierarchy();

const crumbs = computed(() => {
  const node = props.nodeId ? byId(props.nodeId) : null;
  const path = node
    ? pathNodes(node)
    : enterprise.value
      ? [enterprise.value]
      : [];
  return path.map((n, i) => ({ node: n, last: i === path.length - 1 }));
});

// Available width of the breadcrumb, from a ResizeObserver (no media query:
// the toolbar width depends on which docks and buttons are around it).
const navEl = ref(null);
const width = ref(1000);
let observer = null;
onMounted(() => {
  if (!navEl.value || typeof ResizeObserver === "undefined") return;
  observer = new ResizeObserver(([entry]) => {
    width.value = entry.contentRect.width;
  });
  observer.observe(navEl.value);
});
onBeforeUnmount(() => observer?.disconnect());

// How many crumbs are shown at the end: all five from ~520 px, the last three
// from ~420, the last two from ~330. Below that only the last crumb stays (the
// first one too is moved into the ellipsis menu). The rest of the path lives in
// the ellipsis menu.
const keepTail = computed(() => {
  const n = crumbs.value.length;
  if (width.value >= n * 104) return n; // everything fits
  if (width.value >= 420) return 3;
  if (width.value >= 330) return 2;
  return 1;
});
const hideHead = computed(() => width.value < 330 && crumbs.value.length > 2);
const collapsed = computed(
  () => crumbs.value.length > keepTail.value + (hideHead.value ? 0 : 1),
);
const visibleHead = computed(() =>
  hideHead.value ? [] : crumbs.value.slice(0, 1),
);
const hidden = computed(() =>
  collapsed.value
    ? crumbs.value.slice(
        hideHead.value ? 0 : 1,
        crumbs.value.length - keepTail.value,
      )
    : [],
);
const visibleTail = computed(() =>
  collapsed.value
    ? crumbs.value.slice(crumbs.value.length - keepTail.value)
    : crumbs.value.slice(1),
);

// ---- ellipsis menu ----------------------------------------------------------
const menuOpen = ref(false);
const menuEl = ref(null);
const moreBtn = ref(null);
const closeMenu = (refocus = false) => {
  menuOpen.value = false;
  document.removeEventListener("pointerdown", onOutside, true);
  if (refocus) moreBtn.value?.focus();
};
const onOutside = (e) => {
  if (!menuEl.value?.contains(e.target) && !moreBtn.value?.contains(e.target))
    closeMenu();
};
const toggleMenu = async () => {
  if (menuOpen.value) return closeMenu();
  menuOpen.value = true;
  document.addEventListener("pointerdown", onOutside, true);
  await nextTick();
  menuEl.value?.querySelector("button")?.focus();
};
const onMenuKey = (e) => {
  if (e.key === "Escape") {
    // Own Escape: closes the menu only, never the view's focus peeling
    e.preventDefault();
    e.stopPropagation();
    closeMenu(true);
    return;
  }
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const items = [...menuEl.value.querySelectorAll("button")];
  const i = items.indexOf(document.activeElement);
  const next =
    (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
  items[next]?.focus();
};
const pick = (id) => {
  closeMenu();
  emit("select", id);
};
// A new location resets the menu; a collapsed crumb list may have vanished
watch(
  () => props.nodeId,
  () => closeMenu(),
);
onBeforeUnmount(() =>
  document.removeEventListener("pointerdown", onOutside, true),
);
</script>

<template>
  <nav ref="navEl" class="crumb-nav" :aria-label="t('twin.breadcrumbLabel')">
    <ol class="crumbs">
      <li v-for="c in visibleHead" :key="c.node.id">
        <button
          type="button"
          class="crumb-btn"
          :class="{ current: c.last }"
          :aria-current="c.last ? 'page' : undefined"
          :title="levelLabel(c.node.level)"
          @click="emit('select', c.node.id)"
        >
          {{ labelOf(c.node) }}
        </button>
      </li>
      <li v-if="collapsed" class="more">
        <button
          ref="moreBtn"
          type="button"
          class="crumb-btn"
          aria-haspopup="menu"
          :aria-expanded="menuOpen"
          :aria-label="t('twin.crumb.hidden')"
          :title="t('twin.crumb.hidden')"
          @click="toggleMenu"
        >
          &hellip;
        </button>
        <ul
          v-if="menuOpen"
          ref="menuEl"
          class="crumb-menu"
          role="menu"
          :aria-label="t('twin.crumb.hidden')"
          @keydown="onMenuKey"
        >
          <li v-for="c in hidden" :key="c.node.id" role="none">
            <button
              type="button"
              role="menuitem"
              class="menu-item"
              @click="pick(c.node.id)"
            >
              {{ labelOf(c.node) }}
              <span class="lvl">{{ levelLabel(c.node.level) }}</span>
            </button>
          </li>
        </ul>
      </li>
      <li v-for="c in visibleTail" :key="c.node.id">
        <button
          type="button"
          class="crumb-btn"
          :class="{ current: c.last }"
          :aria-current="c.last ? 'page' : undefined"
          :title="levelLabel(c.node.level)"
          @click="emit('select', c.node.id)"
        >
          {{ labelOf(c.node) }}
        </button>
      </li>
    </ol>
  </nav>
</template>

<style scoped>
.crumb-nav {
  flex: 1 1 0;
  min-width: 0;
}

.crumbs {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  min-width: 0;
  margin: 0;
  padding: 0;
  overflow: hidden;
  list-style: none;
  color: var(--muted);
  font-size: 0.8125rem;
  white-space: nowrap;
}

.crumbs > li {
  position: relative;
  flex: 0 1 auto;
  min-width: 0;
}

.crumbs > li.more {
  flex: none;
}

.crumbs > li + li::before {
  content: ">";
  margin: 0 2px;
  color: var(--muted);
}

.crumb-btn {
  max-width: 100%;
  padding: 2px 6px;
  overflow: hidden;
  border: 0;
  border-radius: 4px;
  background: none;
  color: var(--link);
  font: inherit;
  text-overflow: ellipsis;
  cursor: pointer;
}

.crumb-btn:hover {
  background: var(--surface-hover);
}

.crumb-btn.current {
  color: var(--text);
  font-weight: 600;
}

.crumb-btn:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}

/* The ellipsis popover must escape the clipped row */
.crumbs:has(.crumb-menu) {
  overflow: visible;
}

.crumb-menu {
  position: absolute;
  z-index: 30;
  top: calc(100% + 6px);
  left: 0;
  min-width: 11rem;
  margin: 0;
  padding: 4px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--tw-panel, var(--surface));
  box-shadow: 0 8px 24px var(--shadow);
  list-style: none;
}

.menu-item {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.menu-item:hover,
.menu-item:focus-visible {
  background: var(--surface-hover);
  outline: none;
}

.menu-item:hover .lvl,
.menu-item:focus-visible .lvl {
  color: var(--text-2);
}

.lvl {
  color: var(--muted);
  font-size: 0.6875rem;
}
</style>
