import { ref, watch } from "vue";

const STORAGE_KEY = "app-theme";

// localStorage can throw (private mode, blocked storage), so never touch it unguarded
const readSaved = () => {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === "light" || v === "dark" ? v : null;
  } catch (e) {
    return null;
  }
};

const osPrefersDark = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-color-scheme: dark)").matches;

// Shared theme state (singleton pattern, like useFilters).
// Saved choice wins; otherwise follow the OS preference.
const theme = ref(readSaved() || (osPrefersDark() ? "dark" : "light"));

const applyTheme = (value) => {
  document.documentElement.setAttribute("data-theme", value);
};

// Apply immediately (idempotent with the inline script in index.html) and on every change
applyTheme(theme.value);
watch(theme, applyTheme);

export function useTheme() {
  const setTheme = (value) => {
    if (value !== "light" && value !== "dark") return;
    theme.value = value;
    try {
      localStorage.setItem(STORAGE_KEY, value);
    } catch (e) {
      // Not persisted: the choice still applies for this session
    }
  };

  const toggleTheme = () => setTheme(theme.value === "dark" ? "light" : "dark");

  return { theme, setTheme, toggleTheme };
}
