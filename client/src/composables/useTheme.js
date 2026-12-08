import { ref, watch } from "vue";

const STORAGE_KEY = "app-theme";

// Ordered list shown in the picker. Mirrored in the inline script in index.html.
export const themes = ["light", "dark", "mission"];

// localStorage can throw (private mode, blocked storage), so never touch it unguarded
const readSaved = () => {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    // Unknown/corrupt values are ignored (falls back to the OS preference below)
    return themes.includes(v) ? v : null;
  } catch (e) {
    return null;
  }
};

const osPrefersDark = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-color-scheme: dark)").matches;

// Shared theme state (singleton pattern, like useFilters).
// Saved choice wins; otherwise follow the OS preference (light/dark only,
// mission is never a default).
const theme = ref(readSaved() || (osPrefersDark() ? "dark" : "light"));

const applyTheme = (value) => {
  document.documentElement.setAttribute("data-theme", value);
};

// Apply immediately (idempotent with the inline script in index.html) and on every change
applyTheme(theme.value);
watch(theme, applyTheme);

export function useTheme() {
  const setTheme = (value) => {
    if (!themes.includes(value)) return;
    theme.value = value;
    try {
      localStorage.setItem(STORAGE_KEY, value);
    } catch (e) {
      // Not persisted: the choice still applies for this session
    }
  };

  return { theme, setTheme, themes };
}
