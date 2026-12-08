import { useI18n } from "./useI18n";

// Wire codes of factory cell states (server `factory_sim`), in code order
export const CELL_STATES = [
  "running",
  "idle",
  "starved",
  "blocked",
  "down",
  "changeover",
];

// The server clock (`since`, simulated seconds) starts here; the snapshot's
// `sim_time` is this epoch plus the current simulated seconds.
const SIM_EPOCH_MS = Date.parse("2025-10-01T08:00:00Z");

// Simulated seconds elapsed at the snapshot, or null when it cannot be told
export function simSecondsOf(simTime) {
  if (typeof simTime !== "string") return null;
  // sim_time carries no zone designator: read it as UTC like the epoch
  const ms = Date.parse(
    /Z|[+-]\d\d:\d\d$/.test(simTime) ? simTime : simTime + "Z",
  );
  return Number.isNaN(ms) ? null : (ms - SIM_EPOCH_MS) / 1000;
}

// Text helpers shared by the inspector, HUD, tooltip and the 2D schematic
export function useFactoryText() {
  const { t, currentLocale } = useI18n();

  const stateKey = (code) => CELL_STATES[code] ?? "idle";
  const stateLabel = (code) => t(`twin.cellState.${stateKey(code)}`);
  const reasonLabel = (reason) => {
    if (!reason) return t("twin.reason.none");
    const key = `twin.reason.${reason}`;
    const s = t(key);
    return s === key ? reason : s;
  };

  const nf = (digits) =>
    new Intl.NumberFormat(currentLocale.value === "ja" ? "ja-JP" : "en-US", {
      maximumFractionDigits: digits,
    });
  const fmtInt = (v) => (typeof v === "number" ? nf(0).format(v) : "-");
  // 0..1 ratio -> "85.9%"
  const fmtRatio = (v) =>
    typeof v === "number" ? `${nf(1).format(v * 100)}%` : "-";

  // Elapsed simulated seconds -> "3 min 12 s"
  const fmtDuration = (seconds) => {
    if (typeof seconds !== "number" || !Number.isFinite(seconds)) return "-";
    const total = Math.max(0, Math.round(seconds));
    if (total < 60) return t("twin.duration.sec", { s: total });
    if (total < 3600) {
      return t("twin.duration.min", {
        m: Math.floor(total / 60),
        s: total % 60,
      });
    }
    return t("twin.duration.hour", {
      h: Math.floor(total / 3600),
      m: Math.floor((total % 3600) / 60),
    });
  };

  // Accessible name of a cell button; the class is left out when it only
  // repeats the cell name ("Board Loader, Board Loader, ...")
  const cellAria = (name, cls, state) =>
    name === cls
      ? t("twin.factory.cellOpenShort", { name, state })
      : t("twin.factory.cellOpen", { name, cls, state });

  return {
    cellAria,
    stateKey,
    stateLabel,
    reasonLabel,
    fmtInt,
    fmtRatio,
    fmtDuration,
  };
}
