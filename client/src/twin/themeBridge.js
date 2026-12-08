import { Color } from "three";

// CSS variable -> palette key. Status colours use the *-text variants because
// they stay legible on every theme background.
const VARS = {
  bg: "--bg",
  surface: "--surface",
  text: "--text",
  muted: "--muted",
  border: "--border",
  link: "--link",
  primary: "--primary",
  success: "--success-text",
  warning: "--warning-text",
  danger: "--danger-text",
  // Factory cell states (defined once in App.vue so the DOM chips and the
  // 3D lamps can never disagree)
  stRunning: "--state-running",
  stIdle: "--state-idle",
  stStarved: "--state-starved",
  stBlocked: "--state-blocked",
  stDown: "--state-down",
  stChangeover: "--state-changeover",
};

// Used only when a variable is missing or unparsable (e.g. very early load)
const FALLBACK = {
  light: {
    bg: "#f8fafc",
    surface: "#ffffff",
    text: "#0f172a",
    muted: "#64748b",
    border: "#e2e8f0",
    link: "#2563eb",
    primary: "#2563eb",
    success: "#059669",
    warning: "#ea580c",
    danger: "#dc2626",
    stRunning: "#059669",
    stIdle: "#64748b",
    stStarved: "#2563eb",
    stBlocked: "#ea580c",
    stDown: "#dc2626",
    stChangeover: "#0f172a",
  },
  dark: {
    bg: "#0b1220",
    surface: "#111a2c",
    text: "#f1f5f9",
    muted: "#a3b1c6",
    border: "#2a3753",
    link: "#7db3fb",
    primary: "#2563eb",
    success: "#34d399",
    warning: "#fbbf24",
    danger: "#f87171",
    stRunning: "#34d399",
    stIdle: "#a3b1c6",
    stStarved: "#7db3fb",
    stBlocked: "#fbbf24",
    stDown: "#f87171",
    stChangeover: "#f1f5f9",
  },
  mission: {
    bg: "#040905",
    surface: "#09120b",
    text: "#d9ffe8",
    muted: "#7fc095",
    border: "#1d4a2c",
    link: "#39ff88",
    primary: "#39ff88",
    success: "#39ff88",
    warning: "#ffb020",
    danger: "#ff5c5c",
    stRunning: "#2de2c4",
    stIdle: "#7fc095",
    stStarved: "#5ab4ff",
    stBlocked: "#ffb62e",
    stDown: "#ff6b6b",
    stChangeover: "#d9ffe8",
  },
};

const currentTheme = () =>
  document.documentElement.getAttribute("data-theme") || "light";

export function createThemeBridge() {
  const listeners = new Set();
  const colors = {};
  for (const key of Object.keys(VARS)) colors[key] = new Color();
  let theme = currentTheme();
  let raf = 0;

  const read = () => {
    theme = currentTheme();
    const style = getComputedStyle(document.documentElement);
    const fb = FALLBACK[theme] || FALLBACK.light;
    for (const [key, name] of Object.entries(VARS)) {
      const raw = style.getPropertyValue(name).trim();
      try {
        // Color.set throws/warns on junk; an empty value means "not defined"
        if (!raw) throw new Error("empty");
        colors[key].set(raw);
      } catch {
        colors[key].set(fb[key]);
      }
    }
  };
  read();

  // The attribute flips before the new CSS values are computed for the next
  // frame, so re-read inside requestAnimationFrame to see the final values.
  const observer = new MutationObserver(() => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      read();
      listeners.forEach((cb) => cb(theme, colors));
    });
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });

  return {
    colors,
    get theme() {
      return theme;
    },
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    dispose() {
      cancelAnimationFrame(raf);
      observer.disconnect();
      listeners.clear();
    },
  };
}
