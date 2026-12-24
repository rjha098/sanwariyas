// Synthetic display only. Never consume presence, identifiers or analytics.
export const ranges = [[10, 20], [30, 40], [40, 60], [50, 90], [100, 150]];
const minute = 60_000;
export const popup = { delay: 6000, visible: 16_000, cooldown: 120_000, dismissed: 30 * minute };
const key = "sanwariyas-illustration-v1";
const inBounds = (n, a, b) => Number.isSafeInteger(n) && n >= a && n <= b;
const pick = (random, size) => Math.floor(random() * size);
const interval = random => (25 + pick(random, 36)) * 1000;

function valid(c, now) {
  if (!c || !inBounds(c.range, 0, ranges.length - 1)) return false;
  const [min, max] = ranges[c.range];
  return inBounds(c.value, min, max) && inBounds(c.start, 0, now) &&
    inBounds(c.expires, c.start + minute, c.start + 100 * minute) &&
    (c.expires - c.start) % minute === 0 &&
    inBounds(c.updated, c.start, Math.min(now, c.expires - 1)) &&
    inBounds(c.next, c.updated + 25_000, c.updated + 60_000) &&
    inBounds(c.streak, -3, 3) && inBounds(c.value - c.streak, min, max);
}

// Advance at most once. A missed deadline never creates a backlog of draws.
export function advance(previous, now, random = Math.random) {
  const c = valid(previous, now) ? previous : null;
  if (!c || now >= c.expires) {
    const choices = ranges.map((_, i) => i).filter(i => i !== c?.range);
    const range = choices[pick(random, choices.length)];
    const expires = now + (1 + pick(random, 100)) * minute;
    const [min, max] = ranges[range];
    // Two bands overlap. Skip the last value without retry loops.
    const skip = inBounds(c?.value, min, max);
    let value = min + pick(random, max - min + 1 - Number(skip));
    if (skip && value >= c.value) value++;
    return { range, value, start: now, expires, updated: now, next: now + interval(random), streak: 0 };
  }
  if (now < c.next) return c;
  const [min, max] = ranges[c.range];
  let sign = random() < 0.5 ? -1 : 1;
  if (c.value === min || c.streak === -3) sign = 1;
  if (c.value === max || c.streak === 3) sign = -1;
  const room = sign > 0 ? max - c.value : c.value - min;
  const value = c.value + sign * (1 + pick(random, Math.min(5, room)));
  const streak = sign === Math.sign(c.streak) ? c.streak + sign : sign;
  return { ...c, value, updated: now, next: now + interval(random), streak };
}

// A separate deadline for the sticker. No animation or dismissal draws a number.
export function appearance(at, now, dismiss = false) {
  if (dismiss) return now + popup.dismissed;
  if (!inBounds(at, 1, now + popup.dismissed)) return now + popup.delay;
  if (now < at + popup.visible) return at;
  const next = at + popup.visible + popup.cooldown;
  return next > now ? next : now + popup.delay;
}

export function snapshot(old, now, dismiss = false) {
  const cycle = advance(old?.cycle, now);
  const at = appearance(old?.at, now, dismiss);
  return cycle === old?.cycle && at === old.at ? old : { cycle, at };
}

// IndexedDB serializes read-modify-write transactions across tabs, including
// simultaneous first loads. Broadcasts are invalidations only, never state.
let memory;
function reconcile(dismiss) {
  return new Promise((resolve, reject) => {
    let blocked = false;
    const open = indexedDB.open(key, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("state");
    open.onerror = reject;
    open.onblocked = () => { blocked = true; reject(); };
    open.onsuccess = () => {
      const db = open.result;
      if (blocked) return db.close();
      try {
        const tx = db.transaction("state", "readwrite");
        const store = tx.objectStore("state");
        const request = store.get("current");
        let state, changed;
        request.onsuccess = () => {
          state = snapshot(request.result, Date.now(), dismiss);
          changed = state !== request.result;
          if (changed) store.put(state, "current");
        };
        tx.oncomplete = () => resolve({ state, changed });
        tx.onabort = reject;
      } catch (error) {
        reject(error);
      } finally {
        db.close(); // closes after the pending transaction commits
      }
    };
  });
}

export function watchActivity(render) {
  let timer, channel, busy = false, queued = false, closing = false;
  let stopped = false, paused = document.hidden, local = false;
  const update = async () => {
    if (stopped || (paused && !closing)) return;
    if (busy) { queued = true; return; }
    busy = true;
    clearTimeout(timer);
    const dismiss = closing;
    closing = false;
    let result;
    if (!local) {
      try { result = await reconcile(dismiss); }
      catch { local = true; } // blocked storage: stay in memory for this document
    }
    busy = false;
    if (stopped) return;
    memory = result?.state ?? snapshot(memory, Date.now(), dismiss);
    if (result?.changed) channel?.postMessage(null);
    if (queued) { queued = false; return update(); }
    if (paused) return;

    const now = Date.now();
    const { cycle, at } = memory;
    const visible = now >= at && now < at + popup.visible;
    const wake = Math.min(cycle.next, cycle.expires, now < at ? at : at + popup.visible);
    // Do not paint stale data if a transaction completed after its deadline.
    if (wake > now) render(visible ? cycle : null);
    timer = setTimeout(update, Math.max(0, wake - now));
  };
  const pause = () => { paused = true; clearTimeout(timer); render(null); };
  const resume = () => {
    if (document.hidden) return pause();
    paused = false;
    update();
  };
  try {
    channel = new BroadcastChannel(key);
    channel.onmessage = update;
  } catch { /* Other tabs still read the shared record at each deadline. */ }
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("pagehide", pause);
  window.addEventListener("pageshow", resume);
  update();
  return {
    dismiss() { closing = true; render(null); update(); },
    stop() {
      stopped = true;
      clearTimeout(timer);
      channel?.close();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pagehide", pause);
      window.removeEventListener("pageshow", resume);
    },
  };
}
