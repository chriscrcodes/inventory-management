<script setup>
import { ref, computed, watch, onBeforeUnmount } from "vue";
import { useI18n } from "../../composables/useI18n";
import { useHierarchy } from "../../composables/useHierarchy";

// Enterprise > Site > Area > Line > Cell for the current node. On narrow
// screens the middle crumbs collapse behind an ellipsis button.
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

const narrowQuery = window.matchMedia("(max-width: 640px)");
const narrow = ref(narrowQuery.matches);
const onNarrow = (e) => (narrow.value = e.matches);
narrowQuery.addEventListener("change", onNarrow);
onBeforeUnmount(() => narrowQuery.removeEventListener("change", onNarrow));

// The user can open the collapsed middle; a new location collapses it again
const showAll = ref(false);
watch(
  () => props.nodeId,
  () => (showAll.value = false),
);

// Collapsed form keeps the first and the last two crumbs
const collapsed = computed(
  () => narrow.value && !showAll.value && crumbs.value.length > 3,
);
const visible = computed(() =>
  collapsed.value
    ? crumbs.value.filter((_, i) => i === 0 || i >= crumbs.value.length - 2)
    : crumbs.value,
);
</script>

<template>
  <nav :aria-label="t('twin.breadcrumbLabel')">
    <ol class="crumbs">
      <template v-for="(c, i) in visible" :key="c.node.id">
        <li v-if="collapsed && i === 1" class="more">
          <button
            type="button"
            class="crumb-btn"
            :aria-label="t('twin.crumb.hidden')"
            :title="t('twin.crumb.hidden')"
            @click="showAll = true"
          >
            &hellip;
          </button>
        </li>
        <li>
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
      </template>
    </ol>
  </nav>
</template>

<style scoped>
.crumbs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 0.875rem;
  color: var(--muted);
}

.crumbs li + li::before {
  content: ">";
  margin: 0 0.375rem;
  color: var(--muted);
}

.crumb-btn {
  padding: 0.125rem 0.25rem;
  border: 0;
  border-radius: 4px;
  background: none;
  color: var(--link);
  font: inherit;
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
</style>
