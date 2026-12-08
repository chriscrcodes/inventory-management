<template>
  <div class="theme-switcher">
    <!-- Listbox pattern: DOM focus stays on the button and aria-activedescendant
         points at the highlighted option, so focus never has to be moved back. -->
    <button
      ref="buttonRef"
      type="button"
      class="theme-button"
      aria-haspopup="listbox"
      :aria-expanded="isOpen"
      :aria-controls="listId"
      :aria-label="`${t('theme.label')}: ${themeName(theme)}`"
      @click="toggle"
      @blur="close"
      @keydown="onKeydown"
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 20 20"
        fill="none"
        class="theme-icon"
        aria-hidden="true"
      >
        <!-- Half-filled circle: generic "appearance" icon -->
        <circle
          cx="10"
          cy="10"
          r="7.5"
          stroke="currentColor"
          stroke-width="1.5"
        />
        <path d="M10 2.5a7.5 7.5 0 010 15z" fill="currentColor" />
      </svg>
      <span class="theme-label">{{ themeName(theme) }}</span>
      <svg
        class="chevron"
        :class="{ 'chevron-open': isOpen }"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M4 6L8 10L12 6"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
        />
      </svg>
    </button>

    <ul
      v-if="isOpen"
      :id="listId"
      class="dropdown-menu"
      role="listbox"
      :aria-label="t('theme.label')"
    >
      <li
        v-for="(value, index) in themes"
        :id="`${listId}-${value}`"
        :key="value"
        role="option"
        class="dropdown-item"
        :class="{ active: theme === value, highlighted: highlighted === index }"
        :aria-selected="theme === value"
        @mousedown.prevent="select(value)"
        @mouseenter="highlighted = index"
      >
        <span class="theme-name">{{ themeName(value) }}</span>
        <svg
          v-if="theme === value"
          width="18"
          height="18"
          viewBox="0 0 18 18"
          fill="none"
          class="check-icon"
          aria-hidden="true"
        >
          <path
            d="M4 9L7.5 12.5L14 6"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </li>
    </ul>
  </div>
</template>

<script setup>
import { ref, watch } from "vue";
import { useI18n } from "../composables/useI18n";
import { useTheme } from "../composables/useTheme";

const { t } = useI18n();
const { theme, setTheme, themes } = useTheme();

const buttonRef = ref(null);
const isOpen = ref(false);
const highlighted = ref(0);
const listId = "theme-listbox";

const themeName = (value) => t(`theme.${value}`);

// Tells assistive tech which option the arrow keys are on (focus stays on the button)
watch(highlighted, () => {
  if (buttonRef.value && isOpen.value) {
    buttonRef.value.setAttribute(
      "aria-activedescendant",
      `${listId}-${themes[highlighted.value]}`,
    );
  }
});

const open = () => {
  highlighted.value = Math.max(themes.indexOf(theme.value), 0);
  isOpen.value = true;
  buttonRef.value?.setAttribute(
    "aria-activedescendant",
    `${listId}-${themes[highlighted.value]}`,
  );
};

const close = () => {
  isOpen.value = false;
  buttonRef.value?.removeAttribute("aria-activedescendant");
};

const toggle = () => (isOpen.value ? close() : open());

const select = (value) => {
  setTheme(value);
  close();
  // Mouse selection keeps focus on the button (mousedown is prevented); make it explicit
  buttonRef.value?.focus();
};

const onKeydown = (event) => {
  const last = themes.length - 1;
  switch (event.key) {
    case "ArrowDown":
    case "ArrowUp": {
      event.preventDefault();
      if (!isOpen.value) {
        open();
        return;
      }
      const step = event.key === "ArrowDown" ? 1 : -1;
      highlighted.value = Math.min(last, Math.max(0, highlighted.value + step));
      break;
    }
    case "Home":
      if (isOpen.value) {
        event.preventDefault();
        highlighted.value = 0;
      }
      break;
    case "End":
      if (isOpen.value) {
        event.preventDefault();
        highlighted.value = last;
      }
      break;
    case "Enter":
    case " ":
      // Native button click would also fire on Enter/Space; handle here instead
      event.preventDefault();
      if (isOpen.value) select(themes[highlighted.value]);
      else open();
      break;
    case "Escape":
      if (isOpen.value) {
        event.preventDefault();
        close();
      }
      break;
    case "Tab":
      close();
      break;
  }
};
</script>

<style scoped>
.theme-switcher {
  position: relative;
}

.theme-button {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 0.875rem;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  cursor: pointer;
  transition: all 0.2s ease;
  font-family: inherit;
  font-size: 0.875rem;
  color: var(--text-2);
}

.theme-button:hover {
  background: var(--surface-alt);
  border-color: var(--border-strong);
}

.theme-button:focus-visible {
  outline: 2px solid var(--link);
  outline-offset: 2px;
}

.theme-icon {
  color: var(--muted);
  flex-shrink: 0;
}

.theme-label {
  font-weight: 500;
  white-space: nowrap;
}

/* The header is tight below ~1500px (7 nav tabs + language + profile): show only
   the icon there (no chevron either); the accessible name still carries the current theme. */
@media (max-width: 1500px) {
  .theme-label,
  .chevron {
    display: none;
  }

  .theme-button {
    padding: 0.4375rem; /* 38px square, same footprint as the old toggle */
  }
}

.chevron {
  color: var(--muted);
  transition: transform 0.2s ease;
  flex-shrink: 0;
}

.chevron-open {
  transform: rotate(180deg);
}

.dropdown-menu {
  position: absolute;
  top: calc(100% + 0.5rem);
  right: 0;
  min-width: 190px;
  list-style: none;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 10px 25px var(--shadow);
  z-index: 1000;
  overflow: hidden;
}

.dropdown-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.75rem 1rem;
  cursor: pointer;
  transition: background 0.15s ease;
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--text-2);
  white-space: nowrap;
}

.dropdown-item:hover,
.dropdown-item.highlighted {
  background: var(--surface-alt);
}

.dropdown-item.active {
  background: var(--info-soft);
  color: var(--link);
}

.theme-name {
  flex: 1;
}

.check-icon {
  color: var(--link);
  flex-shrink: 0;
}
</style>
