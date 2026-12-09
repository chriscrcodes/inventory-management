import { ref, shallowRef, computed } from "vue";
import { api } from "../api";
import { useI18n } from "./useI18n";
import en from "../locales/en";
import ja from "../locales/ja";

// ISA-95 hierarchy (enterprise > site > area > line > cell): loaded once from
// /api/twin/hierarchy and shared by the search box, the tree, the breadcrumb
// and the inspector (module-level singleton, like useFilters). Node data is
// plain and read-only, so it lives in shallow refs.

// "city" is a UI grouping (the campus view), not an ISA-95 level: it sits
// between the enterprise and its sites for the breadcrumb and the search only.
// City nodes are synthetic (`city:<id>`), built from /api/twin/cities.
export const LEVELS = ["enterprise", "site", "area", "line", "cell"];
const DEPTH = {
  enterprise: 0,
  city: 1,
  site: 2,
  area: 3,
  line: 4,
  cell: 5,
};
export const CITY_PREFIX = "city:";
export const isCityId = (id) =>
  typeof id === "string" && id.startsWith(CITY_PREFIX);
const MAX_RESULTS = 12;
const MAX_SHIPMENT_RESULTS = 4;

const nodes = shallowRef([]);
const enterprise = shallowRef(null);
// /api/twin/cities: [{ id, name, lat, lng, kind_counts, caps, site_ids }]
const cities = shallowRef([]);
const loading = ref(false);
const errorKey = ref(null);
let loadPromise = null;

// id -> node and id -> children[] (the server sends parents before children)
const model = computed(() => {
  const byId = new Map();
  const children = new Map();
  const roots = [];
  for (const n of nodes.value) {
    byId.set(n.id, n);
    children.set(n.id, []);
  }
  for (const n of nodes.value) {
    if (n.parent && children.has(n.parent)) children.get(n.parent).push(n);
    else roots.push(n);
  }
  return { byId, children, roots };
});

// city id -> synthetic node, rebuilt when the hierarchy or the cities change
const cityModel = computed(() => {
  const map = new Map();
  const root = enterprise.value?.id;
  for (const c of cities.value) {
    map.set(`${CITY_PREFIX}${c.id}`, {
      id: `${CITY_PREFIX}${c.id}`,
      level: "city",
      name: c.name,
      cityId: c.id,
      kind: null,
      demo: c.kind_counts?.factory > 0,
      caps: c.caps,
      site_ids: c.site_ids,
      geo: { lat: c.lat, lng: c.lng },
      path_ids: root
        ? [root, `${CITY_PREFIX}${c.id}`]
        : [`${CITY_PREFIX}${c.id}`],
      site_id: null,
      tags: ["city", "campus"],
      categories: [],
    });
  }
  return map;
});

// ---- text helpers ------------------------------------------------------------
// NFKC folds full-width forms and compatibility characters, so "ＰＣＢ" and
// "pcb" (or half-width katakana) find each other.
const norm = (s) =>
  String(s ?? "")
    .normalize("NFKC")
    .toLowerCase();
const WORD = /[\p{L}\p{N}]+/gu;
const tokenize = (s) => norm(s).match(WORD) || [];
const CJK = /[぀-ヿ㐀-鿿]/;
const compact = (s) => norm(s).replace(/[^\p{L}\p{N}]/gu, "");

// Japanese has no spaces, so a query word may match inside a word; for other
// scripts a query word must match the start of a word.
const tokenMatches = (q, words) => {
  const cjk = CJK.test(q);
  for (const w of words) {
    if (w.startsWith(q) || (cjk && w.includes(q))) return true;
  }
  return false;
};

// Split `text` into { text, mark } segments for the query words. Returns the
// text unmarked when normalisation changed its length (indices would drift).
export function highlightSegments(text, queryTokens) {
  const plain = [{ text, mark: false }];
  if (!text || !queryTokens.length) return plain;
  const folded = norm(text);
  if (folded.length !== text.length) return plain;
  const marks = new Array(text.length).fill(false);
  let any = false;
  for (const m of folded.matchAll(WORD)) {
    for (const q of queryTokens) {
      const at = m[0].startsWith(q) ? 0 : CJK.test(q) ? m[0].indexOf(q) : -1;
      if (at < 0) continue;
      for (let i = 0; i < q.length; i++) marks[m.index + at + i] = true;
      any = true;
    }
  }
  if (!any) return plain;
  const out = [];
  let start = 0;
  for (let i = 1; i <= text.length; i++) {
    if (i === text.length || marks[i] !== marks[start]) {
      out.push({ text: text.slice(start, i), mark: marks[start] });
      start = i;
    }
  }
  return out;
}

const camel = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ""))
    .replace(/^(.)/, (c) => c.toLowerCase());

export function useHierarchy() {
  const { t, translateWarehouse, translateProductName, currentLocale } =
    useI18n();

  // t() echoes the key when it has no translation: use the data name instead
  const tr = (key, params, fallback) => {
    const s = t(key, params);
    return s === key ? fallback : s;
  };

  const trailingNumber = (node) => {
    if (node.ordinal != null) return node.ordinal;
    const m = /(\d+)$/.exec(node.id.split("/").pop());
    return m ? m[1] : "";
  };

  // Localised display name. English `name` is the fallback everywhere, so an
  // unknown class never shows a raw translation key.
  const labelOf = (node) => {
    if (!node) return "";
    switch (node.level) {
      case "city":
        return tr(`twin.campus.cityName.${node.cityId}`, {}, node.name);
      case "enterprise":
        // Same company name the app header shows (nav.companyName), if any
        return tr("nav.companyName", {}, node.name);
      case "site":
        return node.kind === "factory"
          ? tr(`twin.city.${node.id}`, {}, node.name)
          : translateWarehouse(node.name);
      case "area":
        return tr(`twin.area.${node.cls}`, {}, node.name);
      case "line": {
        if (node.cls === "aisle") {
          return tr("twin.eq.aisle", { n: node.ordinal ?? "" }, node.name);
        }
        if (node.cls === "dock_row") {
          // Both docks rows share the class; the area in the id tells them apart
          const key = node.id.includes("/shipping/")
            ? "dockRowOutbound"
            : "dockRowInbound";
          return tr(`twin.lineName.${key}`, {}, node.name);
        }
        // Line ids end in a stem plus a number: smt1 -> stem smt, n 1
        const seg = node.id.split("/").pop();
        return tr(
          `twin.lineName.${seg.replace(/\d+$/, "")}`,
          { n: trailingNumber(node) },
          node.name,
        );
      }
      default:
        return cellLabel(node);
    }
  };

  function cellLabel(node) {
    if (node.cls === "storage_slot") {
      // The location code (A-12) is data, kept as is
      return tr(
        "twin.eq.storage_slot",
        { code: node.name.replace(/^Slot\s+/i, "") },
        node.name,
      );
    }
    if (node.cls === "dock_inbound" || node.cls === "dock_outbound") {
      return tr(
        `twin.eq.${node.cls}`,
        { n: trailingNumber(node) || node.name.replace(/\D+/g, "") },
        node.name,
      );
    }
    const base = tr(`twin.eq.${node.cls}`, {}, node.name);
    // Twin machines carry a letter suffix ("Pick-and-Place A"): keep it
    const enBase = en.twin.eq[node.cls];
    if (enBase && node.name.startsWith(enBase) && node.name !== enBase) {
      return `${base} ${node.name.slice(enBase.length).trim()}`;
    }
    return base;
  }

  // Equipment / area class as plain text ("Slot", "Reflow Oven", "Storage")
  const classLabel = (node) => {
    if (node.level === "enterprise") return t("twin.level.enterprise");
    if (node.level === "city") return t("twin.level.city");
    if (node.level === "site") return t(`twin.kind.${node.kind}`);
    if (node.level === "area") return labelOf(node);
    const key = `twin.eq.${node.cls}`;
    const s = t(key, { n: "", code: "" }).trim();
    return s === key ? t(`twin.level.${node.level}`) : s;
  };

  // Locale-aware list: "A, B" in English, "A、B" in Japanese
  const joinList = (items) =>
    items.join(currentLocale.value === "ja" ? "、" : ", ");
  const levelLabel = (level) => t(`twin.level.${level}`);
  // ISA-95 term, or "" when it would only repeat the level label
  const levelIsa = (level) => {
    const isa = t(`twin.levelIsa.${level}`);
    return isa === levelLabel(level) ? "" : isa;
  };
  const categoryLabel = (c) => {
    const key = `categories.${camel(c)}`;
    const s = t(key);
    return s === key ? c : s;
  };

  const byId = (id) =>
    model.value.byId.get(id) || cityModel.value.get(id) || null;
  const childrenOf = (id) => model.value.children.get(id) || [];
  // The sites of a city, in server order
  const sitesOfCity = (cityId) =>
    nodes.value.filter((n) => n.level === "site" && n.city === cityId);
  // The city node a node belongs to (itself for a city); null when unknown
  const cityNodeOf = (node) => {
    if (!node) return null;
    if (node.level === "city") return node;
    const site = node.level === "site" ? node : byId(node.site_id);
    return site?.city ? cityModel.value.get(CITY_PREFIX + site.city) : null;
  };
  // Enterprise > City > Site > ... The city crumb appears only for cities with
  // several buildings: for a single-building city it would repeat the site name.
  const pathNodes = (node) => {
    if (!node) return [];
    const path = node.path_ids.map(byId).filter(Boolean);
    if (node.level === "city" || node.level === "enterprise") return path;
    const city = cityNodeOf(node);
    if (city && sitesOfCity(city.cityId).length > 1) path.splice(1, 0, city);
    return path;
  };

  const descendants = (node) => {
    const out = [];
    const walk = (id) => {
      for (const c of childrenOf(id)) {
        out.push(c);
        walk(c.id);
      }
    };
    if (node) walk(node.id);
    return out;
  };

  // Counts of what a node contains, plus distinct SKUs below it
  const countsOf = (node) => {
    const c = { areas: 0, lines: 0, cells: 0, skus: 0 };
    const skus = new Set();
    for (const d of descendants(node)) {
      if (d.level === "area") c.areas++;
      else if (d.level === "line") c.lines++;
      else if (d.level === "cell") c.cells++;
      for (const s of d.skus || []) skus.add(s.sku);
    }
    c.skus = skus.size;
    return c;
  };

  // ---- search index (rebuilt when the locale or the data changes) --------------
  const index = computed(() => {
    currentLocale.value; // dependency: labels and product names are localised
    return [...cityModel.value.values(), ...nodes.value].map((node) => {
      const label = labelOf(node);
      const cls = classLabel(node);
      const names = [...new Set([norm(label), norm(node.name)])];
      const nameWords = names.flatMap(tokenize);
      const skus = node.skus || [];
      const own = [
        label,
        node.name,
        cls,
        node.cls,
        ...(node.tags || []),
        ...skus.flatMap((s) => [s.sku, s.name, translateProductName(s.name)]),
        ...(node.categories || []),
        ...(node.categories || []).map(categoryLabel),
      ];
      // Ancestors include the city of a multi-building site, so "Shenzhen"
      // finds its buildings (and their lines) through the path words
      const ancestors = pathNodes(node).slice(0, -1);
      const pathLabels = ancestors.map(labelOf);
      // Codes that count as an exact "location" hit: SKUs and the slot code
      const codes = new Set(
        [...skus.map((s) => s.sku)].flatMap((c) => [norm(c), compact(c)]),
      );
      if (node.cls === "storage_slot") {
        const code = node.name.replace(/^Slot\s+/i, "");
        codes.add(norm(code));
        codes.add(compact(code));
      }
      return {
        node,
        label,
        level: node.level,
        levelLabel: levelLabel(node.level),
        names,
        nameWords,
        ownWords: own.flatMap(tokenize),
        pathWords: [...pathLabels, ...ancestors.map((a) => a.name)].flatMap(
          tokenize,
        ),
        codes,
        // Shown under the name; the enterprise root is left out to save width
        path: pathLabels.slice(1).join(" > "),
      };
    });
  });

  function scoreEntry(e, qn, qc, qt) {
    if (e.names.includes(qn)) return 100;
    if (e.names.some((n) => n.startsWith(qn))) return 85;
    if (e.codes.has(qn) || (qc && e.codes.has(qc))) return 70;
    if (qt.every((q) => tokenMatches(q, e.nameWords))) return 60;
    if (qt.every((q) => tokenMatches(q, e.ownWords))) return 40;
    if (
      qt.every(
        (q) => tokenMatches(q, e.ownWords) || tokenMatches(q, e.pathWords),
      )
    ) {
      return 25; // matched only through ancestors (e.g. everything in Tokyo)
    }
    return 0;
  }

  // Returns up to 12 results: [{ node, id, score, label, labelSegments,
  // path, pathSegments, levelLabel, demo }]
  const search = (query) => {
    const qn = norm(query).trim().replace(/\s+/g, " ");
    const qt = tokenize(qn);
    if (!qt.length) return [];
    const qc = compact(qn);
    const hits = [];
    for (const e of index.value) {
      const score = scoreEntry(e, qn, qc, qt);
      if (score) hits.push({ e, score });
    }
    hits.sort(
      (a, b) =>
        b.score - a.score ||
        DEPTH[a.e.level] - DEPTH[b.e.level] ||
        a.e.label.localeCompare(b.e.label),
    );
    return hits.slice(0, MAX_RESULTS).map(({ e, score }) => ({
      node: e.node,
      id: e.node.id,
      score,
      label: e.label,
      labelSegments: highlightSegments(e.label, qt),
      path: e.path,
      pathSegments: highlightSegments(e.path, qt),
      levelLabel: e.levelLabel,
      demo: !!e.node.demo && e.node.level !== "enterprise",
    }));
  };

  // ---- shipment search ---------------------------------------------------------
  // Shipments are a second result group. Mode and source words match in BOTH
  // languages (typing "plane" or the Japanese word works whatever the UI
  // locale), plus id, order id, supplier/label and the from/to names.
  // Returns up to 4: [{ id, kind: 'shipment', label, labelSegments, path,
  // pathSegments, chip, demo }]
  const searchShipments = (query, list) => {
    const qt = tokenize(query);
    if (!qt.length || !list?.length) return [];
    const hits = [];
    for (const s of list) {
      const modeWords = [
        en.twin.shipment?.mode?.[s.mode],
        ja.twin.shipment?.mode?.[s.mode],
        t(`twin.shipment.mode.${s.mode}`),
      ];
      const sourceWords = [
        en.twin.shipment?.source?.[s.source],
        ja.twin.shipment?.source?.[s.source],
        t(`twin.shipment.source.${s.source}`),
      ];
      const places = [s.from, s.to].flatMap((id) => {
        const n = byId(id);
        return n ? [n.name, labelOf(n), id] : [id];
      });
      const cargo = s.cargo || {};
      const own = [
        s.id,
        s.id.replace(/\D+/g, ""), // "0007" finds shp-0007
        cargo.order_id,
        cargo.supplier,
        cargo.label,
        ...(cargo.skus || []).map((k) => k.sku),
        ...modeWords,
        ...sourceWords,
        ...places,
      ];
      const words = own.flatMap(tokenize);
      if (!qt.every((q) => tokenMatches(q, words))) continue;
      const modeHit = modeWords
        .flatMap(tokenize)
        .some((w) => qt.some((q) => w.startsWith(q)));
      hits.push({ s, score: modeHit ? 80 : 60 });
    }
    hits.sort((a, b) => b.score - a.score || (a.s.id < b.s.id ? 1 : -1));
    return hits.slice(0, MAX_SHIPMENT_RESULTS).map(({ s }) => {
      const label = `${t(`twin.shipment.mode.${s.mode}`)} ${s.id}`;
      const path = `${labelOfSite(s.from)} > ${labelOfSite(s.to)}`;
      return {
        id: s.id,
        kind: "shipment",
        label,
        labelSegments: highlightSegments(label, qt),
        path,
        pathSegments: highlightSegments(path, qt),
        chip:
          s.source === "restocking" && s.cargo?.order_id
            ? `${t("twin.shipment.source.restocking")} ${s.cargo.order_id}`
            : t(`twin.shipment.source.${s.source}`),
        mode: s.mode,
        demo: !!byId(s.from)?.demo || !!byId(s.to)?.demo,
      };
    });
  };
  const labelOfSite = (id) => {
    const n = byId(id);
    return n ? labelOf(n) : id;
  };

  // ---- loading ---------------------------------------------------------------------
  const load = () => {
    if (loadPromise) return loadPromise;
    loading.value = true;
    errorKey.value = null;
    loadPromise = api
      .getTwinHierarchy()
      .then((data) => {
        nodes.value = data.nodes || [];
        enterprise.value =
          nodes.value.find((n) => n.level === "enterprise") || null;
        return api
          .getTwinCities()
          .then((list) => {
            cities.value = list || [];
          })
          .catch((err) => {
            // The campus view degrades to the sites alone
            console.error("Failed to load the twin cities:", err);
          });
      })
      .catch((err) => {
        console.error("Failed to load the twin hierarchy:", err);
        errorKey.value = "twin.hierarchyError";
        loadPromise = null; // allow a retry
      })
      .finally(() => {
        loading.value = false;
      });
    return loadPromise;
  };

  return {
    nodes,
    enterprise,
    cities,
    cityNodeOf,
    sitesOfCity,
    loading,
    error: computed(() => (errorKey.value ? t(errorKey.value) : null)),
    roots: computed(() => model.value.roots),
    load,
    byId,
    childrenOf,
    pathNodes,
    descendants,
    countsOf,
    labelOf,
    classLabel,
    levelLabel,
    levelIsa,
    categoryLabel,
    joinList,
    search,
    searchShipments,
    // DEV hook: node counts per level
    levelCounts: () => {
      const out = {};
      for (const n of nodes.value) out[n.level] = (out[n.level] || 0) + 1;
      return out;
    },
  };
}
