<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from "vue";
import { useI18n } from "../../composables/useI18n";
import { useHierarchy } from "../../composables/useHierarchy";
import ModeGlyph from "./ModeGlyph.vue";

// Editable combobox with list autocomplete (WAI-ARIA APG): focus stays in the
// input, the "active" option is exposed through aria-activedescendant.
// Two groups in one listbox: hierarchy nodes, then shipments (`shipments` =
// active summaries from useTwin). Options are indexed across both groups.
const props = defineProps({
  shipments: { type: Array, default: () => [] },
});
const emit = defineEmits(["select", "select-shipment"]);

const { t } = useI18n();
const { search, searchShipments } = useHierarchy();

let seq = 0;
const uid = `twin-search-${++seq}-${Math.random().toString(36).slice(2, 7)}`;
const listId = `${uid}-list`;
const optionId = (i) => `${uid}-opt-${i}`;

const input = ref(null);
const query = ref("");
const open = ref(false);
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
const expanded = computed(() => open.value && hasQuery.value);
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
  open.value = true;
});

const close = () => {
  open.value = false;
  active.value = -1;
};

const choose = (res) => {
  if (!res) return;
  if (res.kind === "shipment") emit("select-shipment", res.id);
  else emit("select", res.id);
  query.value = "";
  close();
  input.value?.blur(); // hand the keyboard back to the page
};

const move = (delta) => {
  const n = results.value.length;
  if (!n) return;
  open.value = true;
  active.value =
    active.value < 0 ? (delta > 0 ? 0 : n - 1) : (active.value + delta + n) % n;
  // keep the active option visible in the scrolling list
  document
    .getElementById(optionId(active.value))
    ?.scrollIntoView({ block: "nearest" });
};

const onKeydown = (e) => {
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
      // First Escape closes the list, the next one clears the text. Always
      // swallowed here so the view's Escape-leaves-site handler never also fires.
      e.preventDefault();
      e.stopPropagation();
      if (expanded.value) close();
      else query.value = "";
      break;
    default:
  }
};

const clear = () => {
  query.value = "";
  close();
  input.value?.focus();
};

// '/' focuses the box unless the user is already typing somewhere
const onGlobalKey = (e) => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented)
    return;
  const el = document.activeElement;
  const typing =
    el &&
    (el.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
  if (typing) return;
  e.preventDefault();
  input.value?.focus();
  input.value?.select();
};
onMounted(() => window.addEventListener("keydown", onGlobalKey));
onBeforeUnmount(() => window.removeEventListener("keydown", onGlobalKey));

defineExpose({ focus: () => input.value?.focus() });
</script>

<template>
  <div class="twin-search">
    <div class="search-box">
      <svg
        class="search-icon"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 20 20"
        fill="currentColor"
        aria-hidden="true"
      >
        <path
          fill-rule="evenodd"
          d="M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z"
          clip-rule="evenodd"
        />
      </svg>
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
        @focus="open = true"
        @blur="close"
      />
      <kbd
        v-if="!hasQuery"
        class="hint-key"
        :title="t('twin.search.shortcut')"
        aria-hidden="true"
        >/</kbd
      >
      <button
        v-if="hasQuery"
        type="button"
        class="clear-search"
        :title="t('twin.search.clear')"
        :aria-label="t('twin.search.clear')"
        @mousedown.prevent
        @click="clear"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden="true"
        >
          <path
            fill-rule="evenodd"
            d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z"
            clip-rule="evenodd"
          />
        </svg>
      </button>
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
              <span v-if="r.demo" class="chip demo">{{
                t("twin.demo.chip")
              }}</span>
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
              <span v-if="r.demo" class="chip demo">{{
                t("twin.demo.chip")
              }}</span>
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
    <p class="sr-only" role="status" aria-live="polite">{{ status }}</p>
  </div>
</template>

<style scoped>
.twin-search {
  position: relative;
  flex: 1 1 260px;
  min-width: 200px;
  max-width: 400px;
}

.search-box {
  position: relative;
  display: flex;
  align-items: center;
}

.search-icon {
  position: absolute;
  left: 0.75rem;
  width: 16px;
  height: 16px;
  color: var(--muted-2);
  pointer-events: none;
}

.search-input {
  width: 100%;
  padding: 0.375rem 2.25rem 0.375rem 2.25rem;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  font: inherit;
  font-size: 0.875rem;
  color: var(--text);
  background: var(--surface-alt);
  transition: all 0.2s;
}

.search-input:focus {
  outline: none;
  border-color: var(--primary);
  background: var(--surface);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--primary) 18%, transparent);
}

.search-input::placeholder {
  color: var(--muted-2);
}

.hint-key {
  position: absolute;
  right: 0.5rem;
  min-width: 1.25rem;
  padding: 0 0.25rem;
  border: 1px solid var(--border-strong);
  border-radius: 4px;
  color: var(--muted);
  font: inherit;
  font-size: 0.75rem;
  text-align: center;
  pointer-events: none;
}

.clear-search {
  position: absolute;
  right: 0.375rem;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 1.5rem;
  height: 1.5rem;
  padding: 0.25rem;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--muted-2);
  cursor: pointer;
}

.clear-search:hover {
  background: var(--border);
  color: var(--muted);
}

.clear-search:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}

.results,
.empty {
  position: absolute;
  z-index: 30;
  top: calc(100% + 4px);
  left: 0;
  width: max(100%, min(420px, 90vw));
  margin: 0;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--surface);
  box-shadow: 0 8px 24px var(--shadow);
}

.results {
  max-height: min(420px, 60vh);
  padding: 0.25rem;
  overflow-y: auto;
  list-style: none;
}

.empty {
  padding: 0.5rem 0.75rem;
  font-size: 0.8125rem;
  color: var(--muted);
}

.group {
  margin: 0;
  padding: 0;
  list-style: none;
}

.group-label {
  display: block;
  padding: 0.25rem 0.5rem 0.125rem;
  color: var(--muted);
  font-size: 0.6875rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.result {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  padding: 0.375rem 0.5rem;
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
  gap: 0.375rem;
  min-width: 0;
}

.name {
  min-width: 0;
  overflow: hidden;
  font-size: 0.875rem;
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

mark {
  padding: 0;
  border-radius: 2px;
  background: color-mix(in srgb, var(--warning-text) 30%, transparent);
  color: inherit;
}

.chip {
  flex: none;
  padding: 0 0.375rem;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  color: var(--muted);
  font-size: 0.6875rem;
  font-weight: 600;
  white-space: nowrap;
}

.chip.demo {
  border-color: var(--link);
  color: color-mix(in srgb, var(--link) 75%, var(--text));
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
</style>
