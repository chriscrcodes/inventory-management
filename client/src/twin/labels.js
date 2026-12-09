import { Vector3 } from "three";

const MAX_LABELS = 10;
// Globe: the selected and the hovered site, plus the nearest few (the rest
// would only crowd the sphere)
const GLOBE_NEAREST = 5;
// Flat (in-scene) labels: hard cap on what is listed, and on what is shown at once
const MAX_FLAT_ITEMS = 48;
const MAX_FLAT_SHOWN = 8;
const PAD = 4; // px kept free around an accepted label
const REMEASURE_FRAMES = 45; // label text can change with the locale

// Projects 3D anchors to screen positions for HTML label elements.
// Elements are owned by Vue; we only write their transform and visibility.
// Overlaps are resolved greedily by priority: the selected site, then the
// hovered one, then warehouses, then factories.
//
// Flat items (`flat: true`) label things inside a metre-scale scene (a factory
// floor): there is no sphere to hide them behind, so the facing test is
// skipped; instead they show only while the camera is between `dmin` and `dmax`
// metres from the anchor (level of detail) and `enabled` is not false. Their
// own `prio` (higher wins) replaces the site priority.
export function createLabels(camera) {
  let items = [];
  let selectedId = null;
  let hoveredId = null;
  let frame = 0;
  const v = new Vector3();
  const n = new Vector3();
  const toCam = new Vector3();

  const priority = (it) =>
    it.flat
      ? (typeof it.prio === "function" ? it.prio() : (it.prio ?? 1)) +
        (it.id === selectedId ? 10 : 0)
      : it.id === selectedId
        ? 4
        : it.id === hoveredId
          ? 3
          : it.kind === "factory"
            ? 1
            : 2;

  // Label box: the element sits at (x, y); its text is translated -50% / -100%
  const overlaps = (a, b) =>
    a.l < b.r + PAD && a.r + PAD > b.l && a.t < b.b + PAD && a.b + PAD > b.t;

  return {
    setItems(next) {
      for (const it of items) it.el.style.visibility = "hidden";
      const flat = next.some((it) => it.flat);
      items = next
        .slice(0, flat ? MAX_FLAT_ITEMS : MAX_LABELS)
        .map((it) => ({ ...it, w: 0, h: 0 }));
    },
    setPriority(selected, hovered) {
      selectedId = selected;
      hoveredId = hovered;
    },
    update(width, height) {
      frame++;
      const shown = [];
      for (const it of items) {
        let visible;
        let facingNow = 0;
        if (it.flat) {
          const d = camera.position.distanceTo(it.anchor);
          v.copy(it.anchor).project(camera);
          visible =
            (typeof it.enabled === "function"
              ? it.enabled()
              : it.enabled !== false) &&
            d >= (it.dmin ?? 0) &&
            d < (it.dmax ?? Infinity) &&
            v.z < 1;
        } else {
          // Anchors sit on the sphere surface direction, so the outward normal
          // is the normalised anchor. Back-facing (far side) labels are hidden.
          n.copy(it.anchor).normalize();
          toCam.copy(camera.position).sub(it.anchor).normalize();
          const facing = n.dot(toCam);
          facingNow = facing;
          v.copy(it.anchor).project(camera);
          visible = facing > 0.02 && v.z < 1;
        }
        if (!visible) {
          it.el.style.visibility = "hidden";
          continue;
        }
        if (!it.w || frame % REMEASURE_FRAMES === 0) {
          it.w = it.el.offsetWidth;
          it.h = it.el.offsetHeight;
        }
        it.x = (v.x * 0.5 + 0.5) * width;
        // In-scene labels stay inside the stage instead of being cut at its edge
        if (it.flat && it.w)
          it.x = Math.min(Math.max(it.x, it.w / 2 + 2), width - it.w / 2 - 2);
        it.y = (-v.y * 0.5 + 0.5) * height;
        it.p = priority(it);
        it.z = v.z; // nearer first on equal priority
        it.near = facingNow; // 1 = straight at the camera
        shown.push(it);
      }
      shown.sort((a, b) => b.p - a.p || a.z - b.z);
      // Globe: keep the selected / hovered labels and the nearest few (the
      // ones facing the camera most directly); the others stay hidden
      const others = shown
        .filter((it) => !it.flat && it.p < 3)
        .sort((a, b) => b.near - a.near);
      for (const it of others.slice(GLOBE_NEAREST)) {
        it.el.style.visibility = "hidden";
        shown.splice(shown.indexOf(it), 1);
      }
      const accepted = [];
      let flatShown = 0;
      for (const it of shown) {
        const box = {
          l: it.x - it.w / 2,
          r: it.x + it.w / 2,
          t: it.y - it.h,
          b: it.y,
        };
        // Selected / hovered labels always show; others yield on overlap
        if (
          (it.p < 3 && accepted.some((a) => overlaps(a, box))) ||
          (it.flat && flatShown >= MAX_FLAT_SHOWN)
        ) {
          it.el.style.visibility = "hidden";
          continue;
        }
        if (it.flat) flatShown++;
        accepted.push(box);
        it.el.style.visibility = "visible";
        it.el.style.transform = `translate3d(${it.x.toFixed(1)}px, ${it.y.toFixed(1)}px, 0)`;
      }
    },
    clear() {
      for (const it of items) it.el.style.visibility = "hidden";
      items = [];
    },
  };
}
