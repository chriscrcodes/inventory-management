<script setup>
import { ref, computed, watch, nextTick } from "vue";
import { useI18n } from "../../composables/useI18n";
import { useHierarchy } from "../../composables/useHierarchy";

// WAI-ARIA APG tree view, rendered as a flat list of treeitems (aria-level,
// aria-setsize, aria-posinset carry the structure). One treeitem is in the tab
// order (roving tabindex); focus is moved with the arrow keys.
const props = defineProps({
  selectedId: { type: String, default: null },
  // nodeId -> machines currently down below (or at) the node; live, from useTwin
  downCounts: { type: Object, default: () => ({}) },
});
const emit = defineEmits(["select"]);

const { t } = useI18n();
const { roots, byId, childrenOf, labelOf, levelLabel, nodes } = useHierarchy();

const expanded = ref(new Set());
const focusedId = ref(null);
const treeEl = ref(null);

const toggleSet = (id, on) => {
  const next = new Set(expanded.value);
  if (on) next.add(id);
  else next.delete(id);
  expanded.value = next;
};

// Visible rows in display order with their ARIA position info
const rows = computed(() => {
  const out = [];
  const walk = (list, depth) => {
    list.forEach((node, i) => {
      const kids = childrenOf(node.id);
      const open = kids.length > 0 && expanded.value.has(node.id);
      out.push({
        node,
        depth,
        setsize: list.length,
        pos: i + 1,
        hasChildren: kids.length > 0,
        open,
      });
      if (open) walk(kids, depth + 1);
    });
  };
  walk(roots.value, 1);
  return out;
});

const indexOfId = (id) => rows.value.findIndex((r) => r.node.id === id);

// The tab stop: the focused row, else the selected one, else the first
const tabStop = computed(() => {
  if (focusedId.value && indexOfId(focusedId.value) >= 0)
    return focusedId.value;
  if (props.selectedId && indexOfId(props.selectedId) >= 0)
    return props.selectedId;
  return rows.value[0]?.node.id ?? null;
});

const focusRow = async (id) => {
  focusedId.value = id;
  await nextTick();
  const el = treeEl.value?.querySelector(`[data-id="${CSS.escape(id)}"]`);
  el?.focus();
  el?.scrollIntoView?.({ block: "nearest" });
};

// Selection from outside (search, breadcrumb, globe): open the path to the
// node and make it the tab stop; scroll it into view without stealing focus.
watch(
  [() => props.selectedId, nodes],
  async () => {
    const id = props.selectedId;
    if (!roots.value.length) return;
    const next = new Set(expanded.value);
    next.add(roots.value[0].id); // the enterprise stays open
    const node = id ? byId(id) : null;
    if (node) for (const pid of node.path_ids.slice(0, -1)) next.add(pid);
    expanded.value = next;
    if (!node) return;
    focusedId.value = id;
    await nextTick();
    treeEl.value
      ?.querySelector(`[data-id="${CSS.escape(id)}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  },
  { immediate: true },
);

const onKeydown = (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const i = indexOfId(tabStop.value);
  if (i < 0) return;
  const row = rows.value[i];
  let handled = true;
  switch (e.key) {
    case "ArrowDown":
      if (i < rows.value.length - 1) focusRow(rows.value[i + 1].node.id);
      break;
    case "ArrowUp":
      if (i > 0) focusRow(rows.value[i - 1].node.id);
      break;
    case "Home":
      focusRow(rows.value[0].node.id);
      break;
    case "End":
      focusRow(rows.value[rows.value.length - 1].node.id);
      break;
    case "ArrowRight":
      if (row.hasChildren && !row.open) toggleSet(row.node.id, true);
      else if (row.open) focusRow(childrenOf(row.node.id)[0].id);
      break;
    case "ArrowLeft":
      if (row.open) toggleSet(row.node.id, false);
      else if (row.node.parent) focusRow(row.node.parent);
      break;
    case "Enter":
    case " ":
      emit("select", row.node.id);
      break;
    case "*": {
      // Expand every sibling of the focused node
      const sibs = row.node.parent ? childrenOf(row.node.parent) : roots.value;
      const next = new Set(expanded.value);
      for (const s of sibs) if (childrenOf(s.id).length) next.add(s.id);
      expanded.value = next;
      break;
    }
    default:
      handled = false;
  }
  if (handled) e.preventDefault();
};

const onRowClick = (r) => {
  focusedId.value = r.node.id;
  emit("select", r.node.id);
};
</script>

<template>
  <ul
    ref="treeEl"
    class="twin-tree"
    role="tree"
    :aria-label="t('twin.tree.label')"
    @keydown="onKeydown"
  >
    <li
      v-for="r in rows"
      :key="r.node.id"
      class="row"
      :class="{ selected: selectedId === r.node.id }"
      role="treeitem"
      :data-id="r.node.id"
      :aria-level="r.depth"
      :aria-setsize="r.setsize"
      :aria-posinset="r.pos"
      :aria-expanded="r.hasChildren ? r.open : undefined"
      :aria-selected="selectedId === r.node.id"
      :tabindex="tabStop === r.node.id ? 0 : -1"
      :style="{ paddingLeft: `${(r.depth - 1) * 0.875 + 0.375}rem` }"
      @click.stop="onRowClick(r)"
    >
      <span
        class="twisty"
        :class="{ leaf: !r.hasChildren, open: r.open }"
        aria-hidden="true"
        :title="r.open ? t('twin.tree.collapse') : t('twin.tree.expand')"
        @click.stop="r.hasChildren && toggleSet(r.node.id, !r.open)"
      ></span>
      <span class="icon" :class="r.node.level" aria-hidden="true"></span>
      <span class="label">{{ labelOf(r.node) }}</span>
      <span
        v-if="downCounts[r.node.id] > 0 && r.node.level !== 'enterprise'"
        class="down-badge"
        role="img"
        :aria-label="
          t(
            downCounts[r.node.id] === 1
              ? 'twin.tree.machineDownOne'
              : 'twin.tree.machinesDown',
            { n: downCounts[r.node.id] },
          )
        "
        >{{ downCounts[r.node.id] }}</span
      >
      <span class="level">{{ levelLabel(r.node.level) }}</span>
      <span v-if="r.node.demo && r.node.level === 'site'" class="chip demo">{{
        t("twin.demo.chip")
      }}</span>
    </li>
  </ul>
</template>

<style scoped>
.twin-tree {
  margin: 0;
  padding: 0.25rem;
  list-style: none;
  font-size: 0.8125rem;
  color: var(--text);
}

.row {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-height: 1.75rem;
  padding-right: 0.5rem;
  border-radius: 6px;
  cursor: pointer;
}

.row:hover {
  background: var(--surface-hover);
}

.row:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: -2px;
}

.row.selected {
  background: color-mix(in srgb, var(--primary) 14%, var(--surface));
  font-weight: 600;
}

/* Disclosure triangle drawn with borders */
.twisty {
  flex: none;
  width: 0;
  height: 0;
  margin: 0 0.25rem 0 0.125rem;
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  border-left: 5px solid var(--muted);
  transition: transform 0.15s;
}

.twisty.open {
  transform: rotate(90deg);
}

.twisty.leaf {
  border-left-color: transparent;
}

/* One CSS shape per level */
.icon {
  flex: none;
  width: 10px;
  height: 10px;
  border: 1.5px solid var(--muted);
}

.icon.enterprise {
  border-radius: 2px;
  background: var(--muted);
}
.icon.site {
  border-radius: 50%;
}
.icon.area {
  border-radius: 2px;
}
.icon.line {
  height: 4px;
  width: 12px;
  border-radius: 2px;
  background: var(--muted);
}
.icon.cell {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--muted);
}

.label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.down-badge {
  flex: none;
  min-width: 1.125rem;
  padding: 0 0.3125rem;
  border-radius: 999px;
  background: var(--danger-text);
  color: var(--surface);
  font-size: 0.6875rem;
  font-weight: 700;
  line-height: 1.125rem;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.row.selected .level {
  color: var(--text-2); /* muted is under 4.5:1 on the selected tint in light */
}
.level {
  margin-left: auto;
  flex: none;
  color: var(--muted);
  font-size: 0.6875rem;
  font-weight: 400;
}

.chip {
  flex: none;
  padding: 0 0.375rem;
  border: 1px solid var(--link);
  border-radius: 999px;
  color: var(--link);
  font-size: 0.6875rem;
  font-weight: 600;
}
</style>
