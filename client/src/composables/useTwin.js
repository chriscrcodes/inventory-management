import { ref, shallowRef, computed } from "vue";
import { api, API_BASE_URL } from "../api";
import { useI18n } from "./useI18n";
import { createTwinStream } from "../twin/twinStream";
import { simSecondsOf } from "./useFactoryText";
import { kindOfId } from "../twin/actorTracks";

const MAX_EVENTS = 100;
const KPI_INTERVAL_MS = 1000;
const HIDDEN_CLOSE_MS = 10000;
// Phases in which a truck occupies its dock (arriving/departing do not)
const DOCKED_PHASES = new Set(["docked", "loading", "unloading"]);
// Wire status codes of the `sh` entries
const SHIP_STATUS = ["loading", "in_transit", "waiting", "berthed", "arrived"];
const MAX_RECENT = 20;
// A watched factory is re-read from the snapshot this often, only to refresh
// what the stream does not carry (good/scrap lots) and to heal missed frames;
// states, people, OEE and counts all come from the stream.
const FACTORY_RESYNC_MS = 15000;
// Cell state codes the store reasons about (wire format of factory_sim)
const ST_DOWN = 4;
const MAX_PALLET_SEQS = 400;
// A ship or plane loads this long (demo seconds) at its pad before it leaves;
// the server's LOAD_SECONDS. Only used to scale the container fill-up.
// Loading time of a ship / plane at its pad; keep in step with LOAD_SECONDS
// (server/twin/shipments.py)
const LOAD_MS = 60000;

// Loads the Digital Twin data and runs the live stream. Each call gets its own
// state (the view owns it); three.js objects never live in here.
//
// Reactivity budget: state frames (4/s) go straight to the engine through
// getEngine(). Only throttled data is reactive: `kpis` and the rack table
// (<= 1 Hz), the shipment summaries (<= 1 Hz), the factory summaries
// (`factoryBlocks`, `downCounts`, <= 1 Hz) and `events` (batched per
// animation frame).
//
// onAlert(event): called once for every new `alert` severity event
// (cell.down), for the view's screen-reader announcement.
export function useTwin({ getEngine = () => null, onAlert = () => {} } = {}) {
  const { t } = useI18n();
  const sites = ref([]);
  // siteId -> kpis object from /api/twin/snapshot, kept current from the stream
  const kpis = ref({});
  // siteId -> full snapshot site (incl. layout). Shallow: the rack arrays are
  // plain data that the stream mutates (qty_live / status) without per-frame
  // reactivity; the 1 Hz flush swaps the site entry to re-render the table.
  // The InventoryDetailModal never reads these: it gets the real
  // /api/inventory row.
  const siteData = shallowRef({});
  // Bumped when live rack values changed (lets the tooltip re-read them)
  const rackRev = ref(0);
  const loading = ref(false);
  // Store the key, not the text, so the message follows locale changes
  const errorKey = ref(null);
  const error = computed(() => (errorKey.value ? t(errorKey.value) : null));

  // 'connecting' | 'live' | 'reconnecting' | 'offline'
  const connection = ref("connecting");
  // Newest first, capped at MAX_EVENTS, unique by seq
  const events = shallowRef([]);

  // Shipments: reactive summaries (flushed <= 1 Hz). The full records (routes
  // included) live in the plain `shipMap`, which the engine is fed from.
  const shipments = shallowRef([]);
  const recentShipments = shallowRef([]);
  const selectedShipmentId = ref(null);

  // Factory floors: the three layouts are fetched once in the background after
  // the first load (and on demand), then cached. factorySites = siteId ->
  // snapshot site (the layout is static).
  //
  // Live data lives in a NON-reactive store per factory (`fstore`, fed by the
  // stream's `fac` part and the feed events). Once a second it is flushed into
  // `factoryBlocks` (siteId -> { cells, lines, kpis, simT }): `simT` is the
  // simulated seconds now, which turns a cell's `since` into a duration, and
  // the whole block is replaced so every consumer re-renders at most 1 Hz.
  const factorySites = shallowRef({});
  const factoryBlocks = shallowRef({});
  // nodeId (site / area / line / cell) -> number of machines currently down
  const downCounts = shallowRef({});
  const factoryLoadingId = ref(null);
  const factoryErrorKey = ref(null);
  const factoryError = computed(() =>
    factoryErrorKey.value ? t(factoryErrorKey.value) : null,
  );
  const floorLoads = new Map(); // siteId -> promise of the fetch in flight
  let factoryTimer = 0;
  let watchedFactory = null;
  let factoryBusy = false;
  // siteId -> { cells: Map(id -> {state, since, reason, seq}), lines: Map(id ->
  //   {oee,a,p,q,uph,good,scrap,seq}), lineCells: Map(lineId -> [cellId]),
  //   palletsBase, baseSeq, palletSeqs: [], workers: [[id,x,z,h]], kinds,
  //   dirty }
  const fstore = new Map();
  let simNow = null; // simulated seconds of the newest frame
  let simWall = 0; // performance.now() when simNow was received
  let lastDownJson = "";

  // ---- non-reactive live bookkeeping ----------------------------------------
  let snapshotSeq = 0;
  let stream = null;
  let stopped = false;
  let pendingEvents = [];
  let eventRaf = 0;
  let kpiTimer = 0;
  const dirtySites = new Set(); // sites with rack changes since the last flush
  const rackIndex = new Map(); // siteId -> Map(rackId -> rack object)
  const liveDocked = {}; // siteId -> trucks currently at a dock
  const shipMap = new Map(); // id -> full active Shipment (progress/status live)
  let recentRecords = []; // arrived, newest first (summaries are built from them)
  let shipDirty = false;
  // Pad props: the loading shipments per origin factory, fed to the engine only
  // when the set changes (a few times a minute), never per frame.
  let padSignature = "";

  const trucksDocked = (list) =>
    list.filter((k) => DOCKED_PHASES.has(k[2])).length;

  // ---- events ---------------------------------------------------------------
  const mergeEvents = (incoming) => {
    const seen = new Set(events.value.map((e) => e.seq));
    const fresh = [];
    for (const ev of incoming) {
      if (typeof ev?.seq !== "number" || seen.has(ev.seq)) continue;
      seen.add(ev.seq); // also dedupes within the batch itself
      fresh.push(ev);
    }
    if (!fresh.length) return;
    // Sort by seq (not arrival order) so a replayed event lands in place
    events.value = [...fresh, ...events.value]
      .sort((a, b) => b.seq - a.seq)
      .slice(0, MAX_EVENTS);
  };

  const flushEvents = () => {
    eventRaf = 0;
    const batch = pendingEvents;
    pendingEvents = [];
    mergeEvents(batch);
  };

  const queueEvent = (ev) => {
    pendingEvents.push(ev);
    if (eventRaf) return;
    // rAF does not run in hidden tabs; fall back to a timer so nothing piles up
    eventRaf = document.hidden
      ? setTimeout(flushEvents, 250)
      : requestAnimationFrame(flushEvents);
  };

  // ---- snapshot -------------------------------------------------------------
  const applySnapshot = (snapshot) => {
    const map = {};
    const data = {};
    rackIndex.clear();
    for (const s of snapshot?.sites || []) {
      map[s.id] = { ...s.kpis };
      data[s.id] = s;
      const racks = new Map();
      for (const r of s.layout?.racks || []) racks.set(r.id, r);
      rackIndex.set(s.id, racks);
      liveDocked[s.id] = trucksDocked(
        (s.trucks || []).map((tr) => [tr.id, tr.dock_id, tr.phase]),
      );
    }
    snapshotSeq = snapshot?.seq ?? 0;
    siteData.value = data;
    kpis.value = map;
    mergeEvents(snapshot?.recent_events || []);
    applyShipmentSnapshot(snapshot?.shipments);
    // Re-seed an engine that is already inside a warehouse
    getEngine()?.setLayouts(new Map(Object.entries(data)));
  };

  // ---- shipments ------------------------------------------------------------
  // The snapshot lists active and recent shipments together; recent ones have
  // status 'arrived'. A resync replaces everything.
  const applyShipmentSnapshot = (list) => {
    shipMap.clear();
    const recent = [];
    for (const s of list || []) {
      if (!s?.id) continue;
      if (s.status === "arrived") recent.push(s);
      else shipMap.set(s.id, { ...s, seenInSh: true });
    }
    recentRecords = recent.sort(byNewest).slice(0, MAX_RECENT);
    flushShipments();
    getEngine()?.setShipments([...shipMap.values()]);
    pushPadLoading(true);
  };

  const byNewest = (a, b) => b.depart - a.depart || (a.id < b.id ? 1 : -1);

  // Demo seconds until a loading shipment leaves its pad (null otherwise)
  const loadLeftOf = (s) => {
    if (s.status !== "loading" || typeof s.depart !== "number") return null;
    const now = simSecondsNow();
    return now === null ? null : Math.max(0, s.depart - now);
  };

  // site id -> [{ id, mode, endAt }] of the shipments loading there, where
  // `endAt` is the performance.now() time the loading ends (the engine scales
  // the container fill-up and the slide on it). Pushed when the set changes.
  function pushPadLoading(force = false) {
    const bySite = {};
    for (const rec of shipMap.values()) {
      if (rec.status !== "loading") continue;
      // Anchor once, on first sight, so frame jitter does not move the end
      if (rec.loadEndAt === undefined) {
        const left = loadLeftOf(rec);
        rec.loadEndAt = performance.now() + (left ?? LOAD_MS / 1000) * 1000;
      }
      (bySite[rec.from_site] ||= []).push({
        id: rec.id,
        mode: rec.mode,
        endAt: rec.loadEndAt,
      });
    }
    const sig = JSON.stringify(
      Object.entries(bySite).map(([id, l]) => [id, l.map((x) => x.id)]),
    );
    if (sig === padSignature && !force) return;
    padSignature = sig;
    getEngine()?.setPadLoading(bySite);
  }

  const summarise = (s) => ({
    id: s.id,
    mode: s.mode,
    from: s.from_site,
    to: s.to_site,
    source: s.source,
    urgency: s.urgency,
    progress: s.progress ?? 0,
    real_days: s.real_days,
    duration: s.duration,
    cargo: s.cargo,
    status: s.status,
    loadLeft: loadLeftOf(s),
  });

  function flushShipments() {
    shipDirty = false;
    shipments.value = [...shipMap.values()].sort(byNewest).map(summarise);
    recentShipments.value = recentRecords.map(summarise);
  }

  // Frame parts `sn` (new records) and `sh` ([id, progress, statusCode] of the
  // active ones); a record that stops appearing in `sh` has arrived.
  const onShipmentFrame = (sh, sn) => {
    let changed = false;
    for (const s of sn || []) {
      if (!s?.id || shipMap.has(s.id)) continue; // dedupe by id
      if (recentRecords.some((r) => r.id === s.id)) continue;
      shipMap.set(s.id, { ...s, seenInSh: false });
      changed = true;
    }
    if (sh) {
      const seen = new Set();
      for (const [id, progress, code] of sh) {
        const rec = shipMap.get(id);
        if (!rec) continue;
        seen.add(id);
        rec.seenInSh = true;
        rec.progress = progress;
        rec.status = SHIP_STATUS[code] || "in_transit";
      }
      for (const rec of [...shipMap.values()]) {
        if (seen.has(rec.id) || !rec.seenInSh) continue;
        shipMap.delete(rec.id);
        recentRecords = [
          { ...rec, progress: 1, status: "arrived" },
          ...recentRecords,
        ]
          .sort(byNewest)
          .slice(0, MAX_RECENT);
      }
      changed = true;
    }
    if (changed) shipDirty = true;
    pushPadLoading();
  };

  const load = async () => {
    loading.value = true;
    errorKey.value = null;
    try {
      const [siteList, snapshot] = await Promise.all([
        api.getTwinSites(),
        api.getTwinSnapshot("all"),
      ]);
      applySnapshot(snapshot);
      sites.value = siteList; // last: watchers on sites expect kpis/layouts ready
      startStream();
      prefetchFactories(siteList);
    } catch (err) {
      console.error("Failed to load digital twin data:", err);
      errorKey.value = "twin.error";
    } finally {
      loading.value = false;
    }
  };

  // Refetch after a `reset` or after the tab was hidden. Failures are silent:
  // the stream's own status already tells the user about connectivity.
  const resync = async () => {
    resyncFactories();
    try {
      const snapshot = await api.getTwinSnapshot("all");
      if (!stopped) applySnapshot(snapshot);
    } catch {
      // keep the current data
    }
  };

  // ---- live frames ----------------------------------------------------------
  const onState = (frame) => {
    // Frames older than the snapshot are already reflected in it
    if (!frame || frame.seq < snapshotSeq) return;
    // Straight to the engine: no reactivity involved
    getEngine()?.applyState(frame);
    if (frame.sh || frame.sn?.length) {
      getEngine()?.applyShipmentFrame(frame.sh, frame.sn);
      onShipmentFrame(frame.sh, frame.sn);
    }
    if (frame.fac) applyFactoryFrame(frame);
    for (const [id, s] of Object.entries(frame.sites || {})) {
      const racks = rackIndex.get(id);
      if (!racks) continue;
      if (s.r?.length) {
        for (const [rackId, qty, status] of s.r) {
          const rack = racks.get(rackId);
          if (!rack) continue;
          rack.qty_live = qty;
          rack.status = status;
        }
        dirtySites.add(id);
      }
      if (s.k) liveDocked[id] = trucksDocked(s.k);
    }
    scheduleKpiFlush();
  };

  const announced = new Set(); // seqs of alerts already announced
  const onEvent = (ev) => {
    if (!ev || ev.seq <= snapshotSeq) return;
    queueEvent(ev);
    const alert = ev.severity === "alert";
    // Alerts pulse the site marker on the globe harder (and turn it red)
    getEngine()?.pulseSite(ev.site, alert);
    applyFactoryEvent(ev);
    getEngine()?.noteEvent?.(ev);
    if (alert && !announced.has(ev.seq)) {
      announced.add(ev.seq);
      if (announced.size > 100)
        announced.delete(announced.values().next().value);
      onAlert(ev);
    }
  };

  // At most one reactive update per second, however many frames arrive
  const scheduleKpiFlush = () => {
    if (kpiTimer) return;
    kpiTimer = setTimeout(flushKpis, KPI_INTERVAL_MS);
  };

  const flushKpis = () => {
    kpiTimer = 0;
    let kpiChanged = false;
    const next = { ...kpis.value };
    for (const [id, racks] of rackIndex) {
      const cur = next[id];
      if (!cur) continue;
      let low = 0;
      for (const r of racks.values()) {
        if (r.kind === "sku" && r.status !== "ok") low++;
      }
      const docked = liveDocked[id] ?? cur.trucks_docked;
      if (cur.low_stock_count !== low || cur.trucks_docked !== docked) {
        next[id] = { ...cur, low_stock_count: low, trucks_docked: docked };
        kpiChanged = true;
      }
    }
    if (kpiChanged) kpis.value = next;
    if (shipDirty) flushShipments();
    flushFactories();
    if (dirtySites.size) {
      const data = { ...siteData.value };
      for (const id of dirtySites) {
        if (data[id]) data[id] = { ...data[id] };
      }
      dirtySites.clear();
      siteData.value = data;
      rackRev.value++;
    }
  };

  // ---- stream lifecycle -----------------------------------------------------
  let hiddenTimer = 0;
  let closedWhileHidden = false;

  const onVisibility = async () => {
    if (stopped || !stream) return;
    if (document.hidden) {
      clearTimeout(hiddenTimer);
      hiddenTimer = setTimeout(() => {
        // Nobody is looking: free the server subscription
        closedWhileHidden = true;
        stream.close();
      }, HIDDEN_CLOSE_MS);
      return;
    }
    clearTimeout(hiddenTimer);
    if (closedWhileHidden) {
      closedWhileHidden = false;
      await resync(); // catch up on everything missed, then reopen
      if (!stopped) stream.open();
    }
  };

  // A frame only carries the cells that changed, so after a gap (offline,
  // reconnect) the factory stores must be re-read from the snapshot
  let wasInterrupted = false;
  function onStatus(status) {
    connection.value = status;
    if (
      status === "reconnecting" ||
      (status === "offline" && !closedWhileHidden)
    ) {
      wasInterrupted = true;
    } else if (status === "live" && wasInterrupted) {
      wasInterrupted = false;
      resyncFactories();
    }
  }

  function startStream() {
    if (stream || stopped) return;
    stream = createTwinStream({
      url: `${API_BASE_URL}/twin/stream`,
      onState,
      onEvent,
      onStatus: onStatus,
      onReset: resync,
    });
    document.addEventListener("visibilitychange", onVisibility);
    stream.open();
  }

  // ---- factory floors -------------------------------------------------------
  // The seeding / frame / event code below keeps `fstore` (plain objects) up to
  // date at the stream rate; flushFactories() publishes it at <= 1 Hz.

  // Simulated seconds now: the newest frame's clock plus the local time since
  // it arrived (capped, so a stalled stream does not run on forever). This is
  // what makes "down for" durations tick without refetching.
  const simSecondsNow = () =>
    simNow === null
      ? null
      : simNow + Math.min(5, (performance.now() - simWall) / 1000);

  const newFactoryStore = (id) => ({
    id,
    cells: new Map(),
    lines: new Map(),
    lineCells: new Map(),
    palletsBase: 0,
    baseSeq: 0,
    palletSeqs: [],
    workers: [],
    kinds: {},
    dirty: true,
  });

  // Merge a snapshot site into the store. A cell or line already changed by a
  // frame NEWER than the snapshot (frame seq > snapshot seq) is kept: a slow
  // response must not rewind live state.
  const seedFactoryStore = (site, snap) => {
    const seq = snap?.seq ?? 0;
    const F = fstore.get(site.id) || newFactoryStore(site.id);
    fstore.set(site.id, F);
    const fb = site.factory || {};
    for (const [cid, c] of Object.entries(fb.cells || {})) {
      const cur = F.cells.get(cid);
      if (cur && cur.seq > seq) continue;
      F.cells.set(cid, {
        state: c.state,
        since: c.since,
        reason: c.reason ?? null,
        seq,
      });
    }
    for (const [lid, l] of Object.entries(fb.lines || {})) {
      const cur = F.lines.get(lid);
      // Frames carry oee/a/p/q/uph; good/scrap only come from here
      if (cur && cur.seq > seq) {
        cur.good = l.good;
        cur.scrap = l.scrap;
      } else F.lines.set(lid, { ...l, seq });
    }
    if (!F.lineCells.size) {
      for (const c of site.layout?.cells || []) {
        if (!F.lineCells.has(c.line_id)) F.lineCells.set(c.line_id, []);
        F.lineCells.get(c.line_id).push(c.id);
      }
    }
    // Pallets: the snapshot value plus the production.pallet_ready events newer than it
    F.palletsBase = fb.kpis?.pallets_shipped ?? F.palletsBase;
    F.baseSeq = seq;
    F.palletSeqs = F.palletSeqs.filter((q) => q > seq);
    for (const w of fb.workers || []) F.kinds[w.id] = w.kind;
    if (!F.workers.length) {
      F.workers = (fb.workers || []).map((w) => [w.id, w.x, w.z, w.heading]);
    }
    const t0 = simSecondsOf(snap?.sim_time);
    if (t0 !== null && (simNow === null || t0 > simNow)) {
      simNow = t0;
      simWall = performance.now();
    }
    F.dirty = true;
  };

  // The `factory` block the 3D scene is built from (cell states + people)
  const sceneBlock = (id) => {
    const F = fstore.get(id);
    if (!F) return factorySites.value[id]?.factory || null;
    return {
      cells: Object.fromEntries(
        [...F.cells].map(([cid, c]) => [cid, { state: c.state }]),
      ),
      workers: F.workers.map(([wid, x, z, heading]) => ({
        id: wid,
        kind: F.kinds[wid] || kindOfId(wid),
        x,
        z,
        heading,
      })),
      // Real pallet count (snapshot + live events): the dock trucks of the 3D
      // floor are derived from it
      kpis: { pallets_shipped: (F.palletsBase ?? 0) + F.palletSeqs.length },
    };
  };

  // Stream part `fac`: { siteId: { v, c, l } }
  function applyFactoryFrame(frame) {
    const t = simSecondsOf(frame.t);
    if (t !== null) {
      simNow = t;
      simWall = performance.now();
    }
    for (const [id, part] of Object.entries(frame.fac)) {
      // (The entered floor already got this frame from onState -> engine)
      const F = fstore.get(id);
      if (!F) continue; // not seeded yet: the seeding snapshot is newer than this frame
      if (part.v) F.workers = part.v;
      for (const [cid, state] of part.c || []) {
        const cur = F.cells.get(cid);
        if (cur && cur.state === state) continue;
        F.cells.set(cid, {
          state,
          since: t ?? simNow ?? 0,
          // A machine that just went down waits for a technician until
          // `cell.repair_started` says otherwise
          reason: state === ST_DOWN ? "waiting_for_technician" : null,
          seq: frame.seq,
        });
        F.dirty = true;
      }
      for (const [lid, oee, a, p, q, uph] of part.l || []) {
        const cur = F.lines.get(lid);
        F.lines.set(lid, {
          good: 0,
          scrap: 0,
          ...cur,
          oee,
          a,
          p,
          q,
          uph,
          seq: frame.seq,
        });
        F.dirty = true;
      }
    }
  }

  // Feed events that change the store: repair progress and pallet counts
  function applyFactoryEvent(ev) {
    const F = fstore.get(ev.site);
    if (!F) return;
    const node = ev.params?.node;
    if (ev.type === "cell.repair_started") {
      const c = F.cells.get(node);
      if (c && c.state === ST_DOWN && c.reason !== "repair") {
        c.reason = "repair";
        F.dirty = true;
      }
    } else if (ev.type === "production.pallet_ready") {
      if (!F.palletSeqs.includes(ev.seq) && ev.seq > F.baseSeq) {
        F.palletSeqs.push(ev.seq);
        if (F.palletSeqs.length > MAX_PALLET_SEQS) F.palletSeqs.shift();
        F.dirty = true;
      }
    }
  }

  // Publish the stores: KPIs derived from the cell map and line KPIs, the
  // reactive blocks (watched factory every second so durations tick, others
  // only when something changed) and the down counters of the tree
  function flushFactories() {
    if (!fstore.size) return;
    const simT = simSecondsNow();
    let blocks = null;
    const down = {};
    for (const [id, F] of fstore) {
      let downCells = 0;
      let runningCells = 0;
      for (const [cid, c] of F.cells) {
        if (c.state === ST_DOWN) {
          downCells++;
          // Ids are path slugs ('sz/smt/smt1/reflow'): every prefix is an ancestor
          const parts = cid.split("/");
          for (let n = 1; n <= parts.length; n++) {
            const key = parts.slice(0, n).join("/");
            down[key] = (down[key] || 0) + 1;
          }
        } else if (c.state === 0) runningCells++;
      }
      if (!F.dirty && id !== watchedFactory) continue;
      F.dirty = false;
      let linesRunning = 0;
      for (const ids of F.lineCells.values()) {
        if (ids.some((cid) => F.cells.get(cid)?.state === 0)) linesRunning++;
      }
      let oeeSum = 0;
      for (const l of F.lines.values()) oeeSum += l.oee;
      const block = {
        cells: Object.fromEntries(
          [...F.cells].map(([cid, c]) => [
            cid,
            { state: c.state, since: c.since, reason: c.reason },
          ]),
        ),
        lines: Object.fromEntries(F.lines),
        kpis: {
          lines_running: linesRunning,
          avg_oee: F.lines.size
            ? Math.round((oeeSum / F.lines.size) * 1000) / 1000
            : 0,
          down_cells: downCells,
          running_cells: runningCells,
          pallets_shipped: F.palletsBase + F.palletSeqs.length,
        },
        simT,
      };
      (blocks ||= { ...factoryBlocks.value })[id] = block;
    }
    if (blocks) factoryBlocks.value = blocks;
    // Replace only when something changed (most seconds nothing does)
    const json = JSON.stringify(down);
    if (json !== lastDownJson) {
      lastDownJson = json;
      downCounts.value = down;
    }
  }

  // Re-read the factories from the snapshot (after a gap in the stream)
  const reseedFactory = async (id) => {
    const snap = await api.getTwinSnapshot(id);
    const site = (snap?.sites || []).find((s) => s.id === id);
    if (!site?.factory || stopped) return false;
    seedFactoryStore(site, snap);
    // The entered floor: re-colour from the fresh states (no flashes)
    getEngine()?.applyFactoryBlock(id, sceneBlock(id));
    flushFactories();
    return true;
  };
  async function resyncFactories() {
    await Promise.all(
      [...fstore.keys()].map((id) => reseedFactory(id).catch(() => false)),
    );
  }

  // One fetch per floor in flight; resolves true when the floor is available
  const fetchFloor = (id) => {
    if (floorLoads.has(id)) return floorLoads.get(id);
    const promise = api
      .getTwinSnapshot(id)
      .then((snap) => {
        const site = (snap?.sites || []).find((s) => s.id === id);
        if (!site?.layout?.cells || !site.factory) throw new Error("no floor");
        if (stopped) return false;
        seedFactoryStore(site, snap);
        factorySites.value = { ...factorySites.value, [id]: site };
        getEngine()?.setFactorySite({ ...site, factory: sceneBlock(id) });
        flushFactories();
        return true;
      })
      .catch(() => false)
      .finally(() => floorLoads.delete(id));
    floorLoads.set(id, promise);
    return promise;
  };

  // Resolves true when the floor data is available (cached or just fetched)
  const ensureFactory = async (id) => {
    if (factorySites.value[id]) {
      // The engine's cached copy may be minutes old: hand it the live states
      getEngine()?.setFactorySite({
        ...factorySites.value[id],
        factory: sceneBlock(id),
      });
      return true;
    }
    factoryLoadingId.value = id;
    factoryErrorKey.value = null;
    const ok = await fetchFloor(id);
    if (!ok && !stopped) {
      console.error("Failed to load the factory floor:", id);
      factoryErrorKey.value = "twin.factory.error";
    }
    if (factoryLoadingId.value === id) factoryLoadingId.value = null;
    return ok;
  };

  // Background fetch of every factory floor (silent): the down counters of the
  // tree and the KPIs of all factories need the initial cell states, and a
  // later entry is instant
  const prefetchFactories = async (siteList) => {
    for (const s of siteList) {
      if (s.kind !== "factory" || stopped) continue;
      if (!factorySites.value[s.id]) await fetchFloor(s.id);
    }
  };

  // The factory whose good/scrap counters are refreshed (null stops). One slow
  // timer; cleared here and in stop().
  const setWatchedFactory = (id) => {
    if (id === watchedFactory) return;
    clearInterval(factoryTimer);
    factoryTimer = 0;
    watchedFactory = id;
    if (id) {
      factoryTimer = setInterval(() => {
        if (factoryBusy || document.hidden || stopped || !watchedFactory)
          return;
        factoryBusy = true;
        reseedFactory(watchedFactory)
          .catch(() => false)
          .finally(() => (factoryBusy = false));
      }, FACTORY_RESYNC_MS);
      scheduleKpiFlush(); // the durations start ticking right away
    }
  };

  // Close the stream and every timer (route leave)
  const stop = () => {
    stopped = true;
    clearInterval(factoryTimer);
    factoryTimer = 0;
    watchedFactory = null;
    stream?.close();
    stream = null;
    document.removeEventListener("visibilitychange", onVisibility);
    clearTimeout(hiddenTimer);
    clearTimeout(kpiTimer);
    if (eventRaf) {
      cancelAnimationFrame(eventRaf);
      clearTimeout(eventRaf);
    }
    eventRaf = kpiTimer = 0;
  };

  // DEV debug hook payload (merged into window.__twin by the engine)
  const debugExtras = {
    stream: () => {
      const s = stream?.stats();
      return {
        status: s?.status ?? "offline",
        lastSeq: s?.lastSeq ?? 0,
        framesReceived: s?.framesReceived ?? 0,
        eventsReceived: s?.eventsReceived ?? 0,
        framesPerSec: s?.framesPerSec ?? 0,
        readyState: s?.readyState ?? 2,
      };
    },
    feedCount: () => events.value.length,
    // DEV: a synthetic `fac` part through the real frame path (store, flush,
    // engine); a later snapshot resync overwrites what it injected.
    injectFactoryFrame: (siteId, fac) =>
      onState({
        seq: snapshotSeq, // not older than the snapshot, so it is not dropped
        t: null,
        fac: { [siteId]: fac },
      }),
    // DEV: the non-reactive store of one factory (counts and down cells)
    factoryStore: (siteId) => {
      const F = fstore.get(siteId);
      if (!F) return null;
      const states = {};
      const down = [];
      for (const [cid, c] of F.cells) {
        states[c.state] = (states[c.state] || 0) + 1;
        if (c.state === ST_DOWN) down.push(cid);
      }
      return {
        states,
        down,
        pallets: F.palletsBase + F.palletSeqs.length,
        simT: simSecondsNow(),
      };
    },
  };

  // Full active records for (re)seeding an engine created after the snapshot
  const activeShipmentRecords = () => [...shipMap.values()];

  return {
    sites,
    kpis,
    siteData,
    rackRev,
    loading,
    error,
    connection,
    events,
    shipments,
    recentShipments,
    selectedShipmentId,
    activeShipmentRecords,
    pushPadLoading,
    factorySites,
    factoryBlocks,
    downCounts,
    factoryLoadingId,
    factoryError,
    ensureFactory,
    sceneBlock,
    setWatchedFactory,
    debugExtras,
    load,
    stop,
  };
}
