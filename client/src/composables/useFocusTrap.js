// Keeps Tab / Shift+Tab inside a container (modal overlays, bottom sheets).
// Call from the container's keydown handler: `trapTab(event, rootElement)`.
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusablesIn(root) {
  if (!root) return [];
  // offsetParent is null for display:none subtrees (and position:fixed, which
  // the twin overlays do not use for their focusable children)
  return [...root.querySelectorAll(FOCUSABLE)].filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  );
}

export function trapTab(e, root) {
  if (e.key !== "Tab" || !root) return;
  const list = focusablesIn(root);
  if (!list.length) {
    e.preventDefault();
    return;
  }
  const first = list[0];
  const last = list[list.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && (active === first || !root.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (active === last || !root.contains(active))) {
    e.preventDefault();
    first.focus();
  }
}
