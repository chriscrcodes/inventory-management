import { useI18n } from "./useI18n";
import { useHierarchy } from "./useHierarchy";

// Text helpers shared by every place that shows a shipment (panel, card,
// tooltip, 2D table, feed, search). Pure functions of a shipment summary
// ({ mode, from, to, source, urgency, progress, real_days, duration, cargo,
// status }); locale changes are picked up because t() reads the locale ref.
export function useShipmentText() {
  const { t, translateProductName } = useI18n();
  const { byId, labelOf, categoryLabel } = useHierarchy();

  const modeLabel = (mode) => t(`twin.shipment.mode.${mode}`);
  const siteLabel = (id) => {
    const node = byId(id);
    return node ? labelOf(node) : id || "";
  };
  // Factories are demo data: callers show the Demo chip next to them
  const isDemoSite = (id) => !!byId(id)?.demo;
  const routeText = (s) => `${siteLabel(s.from)} > ${siteLabel(s.to)}`;
  const percent = (s) => Math.round(Math.min(1, Math.max(0, s.progress)) * 100);

  // Real-world time left: (1 - progress) * real_days, as days and hours
  const etaText = (s) => {
    const left = Math.max(0, (1 - s.progress) * (s.real_days || 0));
    let d = Math.floor(left);
    let h = Math.round((left - d) * 24);
    if (h === 24) {
      d += 1;
      h = 0;
    }
    if (d === 0 && h === 0) return t("twin.shipment.etaNow");
    return d === 0
      ? t("twin.shipment.etaHours", { h })
      : t("twin.shipment.eta", { d, h });
  };
  // Demo-clock time left (m:ss)
  const demoLeft = (s) => {
    const sec = Math.max(0, Math.round((1 - s.progress) * (s.duration || 0)));
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  };
  const demoLeftText = (s) =>
    t("twin.shipment.demoLeft", { time: demoLeft(s) });

  const sourceLabel = (s) => {
    const base = t(`twin.shipment.source.${s.source}`);
    const order = s.cargo?.order_id;
    return s.source === "restocking" && order ? `${base} ${order}` : base;
  };
  const urgencyLabel = (s) => t(`twin.shipment.urgency.${s.urgency}`);
  const statusLabel = (s) => t(`twin.shipment.status.${s.status}`);
  // A ship or plane waits at its quay / apron for a few demo seconds before it
  // leaves; its progress stays 0, so "arrives in" would be misleading then.
  const isLoading = (s) => s.status === "loading";
  const loadingText = (s) =>
    t(
      s.mode === "plane"
        ? "twin.shipment.loadingApron"
        : "twin.shipment.loadingQuay",
    );
  // `loadLeft` (demo seconds until departure) is filled in by useTwin
  const departsText = (s) =>
    t("twin.shipment.departsIn", {
      s: Math.max(0, Math.round(s.loadLeft ?? 0)),
    });
  // The second line of a row / tooltip: loading state, else real ETA + demo time
  const etaLine = (s) =>
    isLoading(s)
      ? `${loadingText(s)} \u00b7 ${departsText(s)}`
      : `${etaText(s)} \u00b7 ${demoLeftText(s)}`;
  const cargoLabel = (s) => {
    const c = s.cargo || {};
    return c.supplier || (c.label ? categoryLabel(c.label) : "");
  };
  const skuNames = (s) =>
    (s.cargo?.skus || []).map((k) => translateProductName(k.name));

  // One-line text for assistive tech and tooltips
  const summaryText = (s) =>
    isLoading(s)
      ? `${modeLabel(s.mode)} ${s.id}: ${routeText(s)}, ${loadingText(s)}, ${departsText(s)}`
      : `${modeLabel(s.mode)} ${s.id}: ${routeText(s)}, ${percent(s)}%, ${etaText(s)}`;

  return {
    modeLabel,
    siteLabel,
    isDemoSite,
    routeText,
    percent,
    etaText,
    demoLeft,
    demoLeftText,
    sourceLabel,
    urgencyLabel,
    statusLabel,
    isLoading,
    loadingText,
    departsText,
    etaLine,
    cargoLabel,
    skuNames,
    summaryText,
  };
}
