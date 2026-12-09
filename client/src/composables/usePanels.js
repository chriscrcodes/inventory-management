import { reactive } from "vue";

// Layout state of the Digital Twin chrome (docks, popovers, immersive mode,
// render quality). Module-level singleton like useFilters.
//
// Rule: this state is only written from user events (clicks, keys, selection),
// never from the render loop or the 60 fps tick, so it cannot cause per-frame
// Vue work. Values are persisted under `twin.*` keys.

const PREFIX = "twin.";
export const PROPS_TABS = ["properties", "feed", "shipments"];
export const QUALITY_MODES = ["auto", "high", "medium", "low"];

// localStorage can throw (private mode, blocked storage): never touch it bare
const read = (key) => {
  try {
    return localStorage.getItem(PREFIX + key);
  } catch {
    return null;
  }
};
const write = (key, value) => {
  try {
    localStorage.setItem(PREFIX + key, value);
  } catch {
    // Not persisted: the choice still applies for this session
  }
};
const readBool = (key, fallback) => {
  const v = read(key);
  return v === null ? fallback : v === "1";
};

// Phones start with both docks closed whatever was saved on a desktop: an open
// bottom sheet would cover most of a 390 px scene on load.
const narrowAtLoad =
  typeof window !== "undefined" &&
  !!window.matchMedia?.("(max-width: 767px)").matches;

const savedTab = read("propsTab");
const savedQuality = read("quality");

const state = reactive({
  stageOpen: narrowAtLoad ? false : readBool("stageOpen", false),
  propsOpen: narrowAtLoad ? false : readBool("propsOpen", false),
  propsTab: PROPS_TABS.includes(savedTab) ? savedTab : "properties",
  // The legend is a popover: it is never restored open on load
  legendOpen: false,
  kpisOpen: readBool("kpisOpen", true),
  // Immersive is the default on this tab (also on phones); only an explicit
  // user choice turns it off
  immersive: readBool("immersive", true),
  quality: QUALITY_MODES.includes(savedQuality) ? savedQuality : "auto",
});

const NOT_PERSISTED = new Set(["legendOpen"]);

// `persist: false` is for automatic changes (the Properties dock opening on a
// selection): they must not come back after a reload as a "user choice".
function set(key, value, { persist = true } = {}) {
  if (!(key in state) || state[key] === value) return;
  state[key] = value;
  if (persist && !NOT_PERSISTED.has(key)) {
    write(key, typeof value === "boolean" ? (value ? "1" : "0") : value);
  }
}

const toggle = (key, opts) => set(key, !state[key], opts);
const open = (key, opts) => set(key, true, opts);
const close = (key, opts) => set(key, false, opts);

// Opens the Properties dock on a tab (Feed and Shipments live there too)
function openProps(tab = "properties", opts) {
  if (PROPS_TABS.includes(tab)) set("propsTab", tab, opts);
  set("propsOpen", true, opts);
}

export function usePanels() {
  return { state, set, toggle, open, close, openProps };
}
