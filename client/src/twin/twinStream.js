// EventSource wrapper for /api/twin/stream. Plain JS, no Vue.
//
// Status: connecting | live | reconnecting | offline
// - The browser reconnects by itself after network errors (readyState stays
//   CONNECTING); we only report that as "reconnecting".
// - When the browser gives up (readyState CLOSED, e.g. HTTP 503) we reopen
//   ourselves with exponential backoff.
// - EventSource comment lines (": hb") are invisible to JS, so a watchdog
//   based on the 4 Hz state frames detects a silently dead connection.

const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 15000;
// Continuous failure for this long flips "reconnecting" to "offline"
const OFFLINE_AFTER_MS = 6000;
const WATCHDOG_MS = 15000;

export function createTwinStream({
  url,
  onState,
  onEvent,
  onStatus,
  onReset,
} = {}) {
  let es = null;
  let status = "offline";
  let closed = true; // true until open() is called, and after close()
  let backoff = BACKOFF_MIN_MS;
  let retryTimer = 0;
  let offlineTimer = 0;
  let watchdog = 0;
  let lastMsgAt = 0;
  let lastSeq = 0;
  let framesReceived = 0;
  let eventsReceived = 0;
  // Timestamps of recent state frames, for the frames/s figure
  const frameTimes = [];

  const setStatus = (next) => {
    if (next === status) return;
    status = next;
    onStatus?.(status);
  };

  const clearTimers = () => {
    clearTimeout(retryTimer);
    clearTimeout(offlineTimer);
    clearInterval(watchdog);
    retryTimer = offlineTimer = watchdog = 0;
  };

  const parse = (e) => {
    try {
      return JSON.parse(e.data);
    } catch {
      return null; // malformed frame: skip it, never throw into the event loop
    }
  };

  const touch = () => {
    lastMsgAt = performance.now();
  };

  const markLive = () => {
    clearTimeout(offlineTimer);
    offlineTimer = 0;
    backoff = BACKOFF_MIN_MS;
    setStatus("live");
  };

  const markTrouble = () => {
    if (closed) return;
    // Offline right away when the browser says so, else after a grace period
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setStatus("offline");
      return;
    }
    if (status !== "offline") setStatus("reconnecting");
    if (!offlineTimer) {
      offlineTimer = setTimeout(() => {
        offlineTimer = 0;
        if (!closed && status !== "live") setStatus("offline");
      }, OFFLINE_AFTER_MS);
    }
  };

  const teardownSource = () => {
    if (!es) return;
    es.onopen = es.onerror = null;
    es.close();
    es = null;
  };

  const connect = () => {
    teardownSource();
    if (closed) return;
    es = new EventSource(url);
    const source = es;

    source.onopen = () => {
      touch();
      markLive();
    };

    source.onerror = () => {
      if (closed || source !== es) return;
      markTrouble();
      if (source.readyState === 2 /* CLOSED */) {
        // The browser gave up: reopen ourselves with backoff + jitter
        teardownSource();
        const delay = backoff + Math.random() * 300;
        backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
        clearTimeout(retryTimer);
        retryTimer = setTimeout(connect, delay);
      }
    };

    source.addEventListener("hello", (e) => {
      touch();
      const d = parse(e);
      if (d?.seq != null) lastSeq = Math.max(lastSeq, d.seq);
      markLive();
    });

    source.addEventListener("state", (e) => {
      touch();
      const d = parse(e);
      if (!d) return;
      framesReceived++;
      const now = performance.now();
      frameTimes.push(now);
      while (frameTimes.length && now - frameTimes[0] > 2000)
        frameTimes.shift();
      onState?.(d);
    });

    source.addEventListener("event", (e) => {
      touch();
      const d = parse(e);
      if (!d) return;
      eventsReceived++;
      if (typeof d.seq === "number") lastSeq = Math.max(lastSeq, d.seq);
      onEvent?.(d);
    });

    // The client fell behind: the server closes right after this. Close our
    // side too (no stale Last-Event-ID on the next connection), let the owner
    // refetch the snapshot, then reconnect.
    source.addEventListener("reset", async () => {
      touch();
      teardownSource();
      try {
        await onReset?.();
      } catch {
        // the owner reports its own errors; reconnect regardless
      }
      if (!closed) connect();
    });
  };

  const onBrowserOnline = () => {
    if (closed || status === "live") return;
    // Network is back: do not wait out the backoff
    clearTimeout(retryTimer);
    backoff = BACKOFF_MIN_MS;
    connect();
  };
  const onBrowserOffline = () => {
    if (!closed) setStatus("offline");
  };

  return {
    open() {
      if (!closed) return;
      closed = false;
      backoff = BACKOFF_MIN_MS;
      setStatus("connecting");
      touch();
      window.addEventListener("online", onBrowserOnline);
      window.addEventListener("offline", onBrowserOffline);
      watchdog = setInterval(() => {
        if (!closed && performance.now() - lastMsgAt > WATCHDOG_MS) {
          touch();
          markTrouble();
          connect();
        }
      }, 5000);
      connect();
    },
    close() {
      closed = true;
      clearTimers();
      teardownSource();
      window.removeEventListener("online", onBrowserOnline);
      window.removeEventListener("offline", onBrowserOffline);
      setStatus("offline");
    },
    stats() {
      const span =
        frameTimes.length > 1
          ? (frameTimes[frameTimes.length - 1] - frameTimes[0]) / 1000
          : 0;
      return {
        status,
        lastSeq,
        framesReceived,
        eventsReceived,
        framesPerSec:
          span > 0 ? +((frameTimes.length - 1) / span).toFixed(1) : 0,
        readyState: es ? es.readyState : 2,
      };
    },
  };
}
