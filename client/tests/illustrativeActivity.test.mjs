import { test } from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import {
  ranges, popup, advance, appearance, snapshot, watchActivity,
} from "../src/lib/illustrativeActivity.mjs";

const start = 1_800_000_000_000;
const high = 0.99999999;
const draw = (...numbers) => () => {
  assert.ok(numbers.length, "unexpected random draw");
  return numbers.shift();
};
const cycle = (i, edge = 0) => advance(null, start, draw((i + 0.5) / 5, high, edge, 0));
const bounds = c => {
  const [lo, hi] = ranges[c.range];
  assert.ok(Number.isInteger(c.value) && c.value >= lo && c.value <= hi);
  assert.ok(c.next - c.updated >= 25_000 && c.next - c.updated <= 60_000);
  assert.ok(c.expires - c.start >= 60_000 && c.expires - c.start <= 6_000_000);
};

test("all five inclusive bands, duration and update endpoints", () => {
  assert.deepEqual(ranges, [[10,20], [30,40], [40,60], [50,90], [100,150]]);
  for (const [i, [min, max]] of ranges.entries()) {
    const low = advance(null, start, draw((i + 0.5) / 5, 0, 0, high));
    assert.deepEqual([low.value, low.expires - start, low.next - start], [min, 60_000, 60_000]);
    const top = cycle(i, high);
    assert.deepEqual([top.value, top.expires - start, top.next - start], [max, 6_000_000, 25_000]);
    assert.equal(advance(low, low.expires - 1, draw()), low);
  }
});

test("each band can follow any other at expiry, including overlapping endpoints", () => {
  for (const [i] of ranges.entries()) {
    for (const edge of [0, high]) {
      const old = cycle(i, edge);
      const following = new Set();
      for (let k = 0; k < 4; k++) {
        const next = advance(old, old.expires, draw(k / 4, 0.45, edge, 0.25));
        bounds(next);
        assert.notEqual(next.range, i);
        assert.notEqual(next.value, old.value);
        assert.equal(next.expires - next.start, 46 * 60_000);
        following.add(next.range);
      }
      assert.equal(following.size, 4);
    }
  }
});

test("boundary steps point inward even under repeated adverse draws", () => {
  for (const [i, [min, max]] of ranges.entries()) {
    const a = cycle(i), b = cycle(i, high);
    assert.equal(advance(a, a.next, draw(0, high, 0)).value, min + 5);
    assert.equal(advance(b, b.next, draw(high, 0, 0)).value, max - 1);
  }
});

test("independent timing and bounded, non-monotone steps over long runs", () => {
  let seed = 947;
  const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32);
  let a = cycle(0);
  const steps = new Set(), gaps = new Set(), durations = new Set();
  for (let j = 0; j < 5000; j++) {
    const now = Math.min(a.expires, a.next);
    const b = advance(a, now, random);
    bounds(b);
    assert.ok(Math.abs(b.streak) <= 3);
    gaps.add(b.next - now);
    durations.add(b.expires - b.start);
    if (now === a.expires) {
      assert.notEqual(b.range, a.range);
    } else {
      assert.deepEqual([b.range,b.start,b.expires], [a.range,a.start,a.expires]);
      const delta = b.value - a.value;
      assert.ok(Math.abs(delta) >= 1 && Math.abs(delta) <= 5);
      steps.add(delta);
    }
    a = b;
  }
  assert.equal(steps.size, 10);
  assert.equal(gaps.size, 36);
  assert.ok(durations.size > 25);
});

test("refresh and early reads preserve exact deadlines without drawing", () => {
  const old = structuredClone({ cycle: cycle(1), at: start + popup.delay });
  assert.equal(snapshot(old, start + 10_000), old);
  assert.equal(advance(old.cycle, old.cycle.next - 1, draw()), old.cycle);
});

test("expiry takes precedence over a pending update, with one recovery after sleep", () => {
  const a = { ...cycle(0), expires: start + 60_000 };
  const b = advance(a, a.next, draw(0, 0, high));
  assert.ok(b.next > b.expires);
  assert.equal(advance(b, b.expires - 1, draw()), b);
  for (const t of [b.expires, b.expires + 1e9]) {
    const c = advance(b, t, draw(high, 0, 0, 0));
    assert.equal(c.start, t);
    assert.equal(c.value, 100);
    bounds(c);
  }
  const late = advance(cycle(1), start + 300_000, draw(0, 0, 0));
  assert.equal(late.value, 31);
  assert.equal(late.next, start + 325_000);
});

test("missing, corrupt, future or impossible state resets safely", () => {
  const a = cycle(0);
  for (const patch of [{range: 8},{value: 99},{start: start + 1},{next: NaN},
    {expires: start + 1},{updated: start - 1},{streak: 3}]) {
    assert.equal(advance({ ...a, ...patch }, start, draw(high, 0, 0, 0)).range, 4);
  }
  for (const bad of [undefined, null, 0, "old", {cycle: [], at: Infinity}]) {
    const result = snapshot(bad, start);
    bounds(result.cycle);
    assert.equal(result.at, start + popup.delay);
  }
});

test("appearance, normal cooldown and dismissal leave the cycle independent", () => {
  const at = appearance(undefined, start);
  const close = at + popup.visible;
  assert.equal(appearance(at, close - 1), at);
  assert.equal(appearance(at, close), close + popup.cooldown);
  const old = { cycle: cycle(3), at };
  const dismissed = snapshot(old, at, true);
  assert.equal(dismissed.at, at + popup.dismissed);
  assert.equal(dismissed.cycle, old.cycle);
  const hidden = snapshot(dismissed, old.cycle.next);
  assert.notEqual(hidden.cycle.value, old.cycle.value);
  assert.equal(hidden.at, dismissed.at);
  assert.equal(hidden.cycle.expires, old.cycle.expires);
  assert.equal(appearance(at, at + 1e9), at + 1e9 + popup.delay);
});

test("blocked storage, strict remount, suspension, resume and teardown", async t => {
  const doc = new EventTarget(), win = new EventTarget();
  let active = 0, timerId = 0, writes = 0, now = start;
  const timers = new Map();
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const env = {
    window: win, document: doc, indexedDB: { open() { throw Error("disabled"); } },
    BroadcastChannel: class { constructor() { active++; } close() { active--; } },
    setTimeout(fn, delay) { timers.set(++timerId, { fn, delay }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  };
  for (const [key, value] of Object.entries(env)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  t.mock.method(Date, "now", () => now);
  watchActivity(() => writes++).stop();
  let display;
  const live = watchActivity(value => { display = value; });
  await flush();
  assert.equal(writes, 0);
  assert.equal(active, 1);
  assert.equal(timers.size, 1);
  const first = [...timers.values()][0];
  assert.equal(first.delay, popup.delay);
  now += first.delay;
  first.fn();
  assert.ok(display);
  const previous = display;
  for (let i = 0; i < 5; i++) win.dispatchEvent(new Event("pageshow"));
  assert.equal(display, previous);
  assert.equal(timers.size, 1);
  win.dispatchEvent(new Event("pagehide"));
  assert.equal(timers.size, 0);
  assert.equal(display, null);
  now += 1e9;
  win.dispatchEvent(new Event("pageshow"));
  assert.equal(timers.size, 1);
  live.stop();
  assert.equal(active + timers.size, 0);
  for (const [target, type] of [[win,"pageshow"],[win,"pagehide"],[doc,"visibilitychange"]])
    assert.equal(getEventListeners(target, type).length, 0);
});
