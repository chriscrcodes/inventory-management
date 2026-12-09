<script setup>
import { ref, computed, watch, nextTick } from "vue";
import { useI18n } from "../../composables/useI18n";
import { useHierarchy } from "../../composables/useHierarchy";
import { trapTab } from "../../composables/useFocusTrap";
import ModeGlyph from "./ModeGlyph.vue";
import TwinIcon from "./TwinIcon.vue";

// Command palette: a centred overlay holding an editable combobox with list
// autocomplete (WAI-ARIA APG). Focus stays in the input, the "active" option
// is exposed through aria-activedescendant. Two groups in one listbox:
// hierarchy nodes, then shipments (`shipments` = active summaries from
// useTwin). Options are indexed across both groups. The view opens it
// (`/`, Ctrl+K, toolbar button) through v-model:open.
const props = defineProps({
  open: { type: Boolean, default: false },
  shipments: { type: Array, default: () => [] },
});
const emit = defineEmits(["update:open", "select", "select-shipment"]);

const { t } = useI18n();
const { search, searchShipments } = useHierarchy();

let seq = 0;
const uid = `twin-search-${++seq}-${Math.random().toString(36).slice(2, 7)}`;
const listId = `${uid}-list`;
const optionId = (i) => `${uid}-opt-${i}`;

const input = ref(null);
const panel = ref(null);
const query = ref("");
const active = ref(-1);

const nodeResults = computed(() => search(query.value));
const shipResults = computed(() =>
  searchShipments(query.value, props.shipments),
);
// Flat option list; the index into it is the option id / active index
const results = computed(() => [...nodeResults.value, ...shipResults.value]);
const shipOffset = computed(() => nodeResults.value.length);
const groupId = (g) => `${uid}-grp-${g}`;
const hasQuery = computed(() => query.value.trim().length > 0);
const expanded = computed(() => props.open && hasQuery.value);
const activeId = computed(() =>
  expanded.value && active.value >= 0 ? optionId(active.value) : undefined,
);

// Polite live region: how many results the list currently has
const status = computed(() => {
  if (!expanded.value) return "";
  const n = results.value.length;
  if (n === 0) return t("twin.search.noResults");
  return n === 1
    ? t("twin.search.resultsOne")
    : t("twin.search.results", { count: n });
});

// A new query restarts the highlighted option
watch(query, () => {
  active.value = -1;
});

// Every opening starts from an empty box with the keyboard in it
watch(
  () => props.open,
  async (on) => {
    if (!on) return;
    query.value = "";
    active.value = -1;
    await nextTick();
    input.value?.focus();
  },
);

const close = () => {
  active.value = -1;
  emit("update:open", false);
};

const choose = (res) => {
  if (!res) return;
  if (res.kind === "shipment") emit("select-shipment", res.id);
  else emit("select", res.id);
  close();
};

const move = (delta) => {
  const n = results.value.length;
  if (!n) return;
  active.value =
    active.value < 0 ? (delta > 0 ? 0 : n - 1) : (active.value + delta + n) % n;
  // keep the active option visible in the scrolling list
  document
    .getElementById(optionId(active.value))
    ?.scrollIntoView({ block: "nearest" });
};

const onKeydown = (e) => {
  trapTab(e, panel.value);
  switch (e.key) {
    case "ArrowDown":
      e.preventDefault();
      move(1);
      break;
    case "ArrowUp":
      e.preventDefault();
      move(-1);
      break;
    case "Enter":
      if (expanded.value && results.value.length) {
        e.preventDefault();
        // No option highlighted yet: take the best match
        choose(results.value[Math.max(0, active.value)]);
      }
      break;
    case "Escape":
      // The palette owns its Escape: it closes only itself, so the view's
      // Escape-leaves-site handler never also fires.
      e.preventDefault();
      e.stopPropagation();
      close();
      break;
    default:
  }
};

const clear = () => {
  query.value = "";
  active.value = -1;
  input.value?.focus();
};
</script>

<template>
  <div v-if="open" class="palette-backdrop" @mousedown.self="close">
    <div
      ref="panel"
      class="palette"
      role="dialog"
      aria-modal="true"
      :aria-label="t('twin.search.label')"
    >
      <div class="search-box">
        <TwinIcon name="search" :size="16" class="search-icon" />
        <input
          ref="input"
          v-model="query"
          type="text"
          role="combobox"
          class="search-input"
          autocomplete="off"
          spellcheck="false"
          aria-autocomplete="list"
          :aria-expanded="expanded"
          :aria-controls="listId"
          :aria-activedescendant="activeId"
          :aria-label="t('twin.search.label')"
          :placeholder="t('twin.search.placeholder')"
          @keydown="onKeydown"
        />
        <button
          v-if="hasQuery"
          type="button"
          class="clear-search"
          :title="t('twin.search.clear')"
          :aria-label="t('twin.search.clear')"
          @keydown="onKeydown"
          @click="clear"
        >
          <TwinIcon name="close" :size="14" />
        </button>
        <kbd v-else class="hint-key" aria-hidden="true">Esc</kbd>
      </div>

      <!-- The listbox always exists so aria-controls has a target -->
      <ul
        :id="listId"
        v-show="expanded && results.length"
        class="results"
        role="listbox"
        :aria-label="t('twin.search.listLabel')"
      >
        <li v-if="nodeResults.length" role="presentation">
          <span
            v-if="shipResults.length"
            :id="groupId('nodes')"
            class="group-label"
            >{{ t("twin.search.groupLocations") }}</span
          >
          <ul
            role="group"
            class="group"
            :aria-labelledby="shipResults.length ? groupId('nodes') : undefined"
            :aria-label="
              shipResults.length ? undefined : t('twin.search.listLabel')
            "
          >
            <li
              v-for="(r, i) in nodeResults"
              :id="optionId(i)"
              :key="r.id"
              role="option"
              class="result"
              :class="{ active: i === active }"
              :aria-selected="i === active"
              @mousedown.prevent
              @click="choose(r)"
              @mousemove="active = i"
            >
              <span class="line1">
                <span class="name"
                  ><template v-for="(s, k) in r.labelSegments" :key="k"
                    ><mark v-if="s.mark">{{ s.text }}</mark
                    ><template v-else>{{ s.text }}</template></template
                  ></span
                >
                <span class="chip">{{ r.levelLabel }}</span>
              </span>
              <span v-if="r.path" class="path"
                ><template v-for="(s, k) in r.pathSegments" :key="k"
                  ><mark v-if="s.mark">{{ s.text }}</mark
                  ><template v-else>{{ s.text }}</template></template
                ></span
              >
            </li>
          </ul>
        </li>
        <li v-if="shipResults.length" role="presentation">
          <span :id="groupId('ships')" class="group-label">{{
            t("twin.search.groupShipments")
          }}</span>
          <ul role="group" class="group" :aria-labelledby="groupId('ships')">
            <li
              v-for="(r, j) in shipResults"
              :id="optionId(shipOffset + j)"
              :key="r.id"
              role="option"
              class="result"
              :class="{ active: shipOffset + j === active }"
              :aria-selected="shipOffset + j === active"
              @mousedown.prevent
              @click="choose(r)"
              @mousemove="active = shipOffset + j"
            >
              <span class="line1">
                <ModeGlyph :mode="r.mode" />
                <span class="name"
                  ><template v-for="(s, k) in r.labelSegments" :key="k"
                    ><mark v-if="s.mark">{{ s.text }}</mark
                    ><template v-else>{{ s.text }}</template></template
                  ></span
                >
                <span class="chip">{{ r.chip }}</span>
              </span>
              <span class="path"
                ><template v-for="(s, k) in r.pathSegments" :key="k"
                  ><mark v-if="s.mark">{{ s.text }}</mark
                  ><template v-else>{{ s.text }}</template></template
                ></span
              >
            </li>
          </ul>
        </li>
      </ul>
      <p v-if="expanded && !results.length" class="empty" aria-hidden="true">
        {{ t("twin.search.noResults") }}
      </p>
      <p v-else-if="!hasQuery" class="empty" aria-hidden="true">
        {{ t("twin.search.hint") }}
      </p>
      <p class="sr-only" role="status" aria-live="polite">{{ status }}</p>
    </div>
  </div>
</template>

<style scoped>
/* Covers the whole twin view: a click outside the panel closes it */
.palette-backdrop {
  position: absolute;
  inset: 0;
  z-index: 50;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 72px 16px 16px;
  background: color-mix(in srgb, var(--bg) 55%, transparent);
}

.palette {
  display: flex;
  flex-direction: column;
  width: min(560px, 100%);
  max-height: min(480px, 100%);
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: 0 16px 48px var(--shadow);
  color: var(--text);
}

.search-box {
  position: relative;
  display: flex;
  flex: none;
  align-items: center;
  border-bottom: 1px solid var(--border);
}

.search-icon {
  position: absolute;
  left: 14px;
  color: var(--muted);
  pointer-events: none;
}

.search-input {
  width: 100%;
  height: 44px;
  padding: 0 48px 0 40px;
  border: 0;
  border-radius: 10px 10px 0 0;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 0.875rem;
}

.search-input:focus {
  outline: none;
  box-shadow: inset 0 -2px 0 var(--primary);
}

.search-input::placeholder {
  color: var(--muted);
}

.hint-key {
  position: absolute;
  right: 12px;
  padding: 0 6px;
  border: 1px solid var(--border-strong);
  border-radius: 4px;
  color: var(--muted);
  font: inherit;
  font-size: 0.6875rem;
  pointer-events: none;
}

.clear-search {
  position: absolute;
  right: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.clear-search:hover {
  background: var(--surface-hover);
  color: var(--text);
}

.clear-search:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}

.results {
  flex: 1;
  min-height: 0;
  margin: 0;
  padding: 4px;
  overflow-y: auto;
  list-style: none;
}

.empty {
  margin: 0;
  padding: 12px 16px;
  color: var(--muted);
  font-size: 0.75rem;
}

.group {
  margin: 0;
  padding: 0;
  list-style: none;
}

.group-label {
  display: block;
  padding: 6px 8px 2px;
  color: var(--muted);
  font-size: 0.6875rem;
  font-weight: 600;
}

.result {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border-radius: 6px;
  cursor: pointer;
}

.result.active {
  background: var(--surface-hover);
  box-shadow: inset 2px 0 0 var(--primary);
}

.line1 {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.name {
  min-width: 0;
  overflow: hidden;
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.path {
  overflow: hidden;
  font-size: 0.75rem;
  color: var(--muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* muted is under 4.5:1 on the active-row tint in light */
.result.active .path,
.result.active .chip {
  color: var(--text-2);
}

mark {
  padding: 0;
  border-radius: 2px;
  background: color-mix(in srgb, var(--warning-text) 30%, transparent);
  color: inherit;
}

.chip {
  flex: none;
  padding: 0 6px;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  color: var(--muted);
  font-size: 0.6875rem;
  font-weight: 600;
  white-space: nowrap;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

@media (max-width: 767px) {
  .palette-backdrop {
    padding-top: 52px;
  }
}
</style>
