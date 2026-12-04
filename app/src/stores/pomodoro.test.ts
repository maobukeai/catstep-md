import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import {
  usePomodoroStore,
  getLastPreset,
  localDateIso,
  loadDailyStats,
} from './pomodoro';

const LS_GOAL = 'solomd.pomodoro.goal.v1';
const LS_DAILY = 'solomd.pomodoro.daily.v1';
const LS_SESSIONS = 'solomd.pomodoro.sessions.v1';

let backing: Map<string, string>;

function installStorage() {
  backing = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (backing.has(k) ? (backing.get(k) as string) : null),
    setItem: (k: string, v: string) => void backing.set(k, String(v)),
    removeItem: (k: string) => void backing.delete(k),
    clear: () => backing.clear(),
    key: (i: number) => [...backing.keys()][i] ?? null,
    get length() {
      return backing.size;
    },
  };
}

let activeStore: ReturnType<typeof usePomodoroStore> | null = null;

beforeEach(() => {
  installStorage();
  setActivePinia(createPinia());
  activeStore = null;
});

afterEach(() => {
  if (activeStore) {
    activeStore.stop();
    activeStore = null;
  }
});

test('focusGoal persists to localStorage and rehydrates across fresh store instances', () => {
  const store = usePomodoroStore();
  activeStore = store;
  assert.equal(store.focusGoal, '');

  store.setFocusGoal('Finish Chapter 3 draft');
  assert.equal(store.focusGoal, 'Finish Chapter 3 draft');
  assert.equal(backing.get(LS_GOAL), 'Finish Chapter 3 draft');

  // Fresh Pinia instance should pick up persisted focusGoal
  setActivePinia(createPinia());
  const nextStore = usePomodoroStore();
  activeStore = nextStore;
  assert.equal(nextStore.focusGoal, 'Finish Chapter 3 draft');

  // Clearing removes key
  nextStore.setFocusGoal('');
  assert.equal(nextStore.focusGoal, '');
  assert.equal(backing.has(LS_GOAL), false);

  // Overlong string is clamped to 120 chars
  const longGoal = 'x'.repeat(200);
  nextStore.setFocusGoal(longGoal);
  const clampedGoal: string = nextStore.focusGoal;
  assert.equal(clampedGoal.length, 120);
});

test('completedToday increments on completed focus sessions and ignores manual stops & breaks', () => {
  const store = usePomodoroStore();
  activeStore = store;
  assert.equal(store.completedToday, 0);

  // Manual stop should not count
  store.start(25, { autoBreak: false, notify: false, engageFocusMode: false });
  store.stop();
  assert.equal(store.completedToday, 0);

  // Completing a focus session increments completedToday and persists LS_DAILY
  store.start(25, { autoBreak: false, notify: false, engageFocusMode: false });
  store._finishPhase();
  assert.equal(store.completedToday, 1);

  const saved = JSON.parse(backing.get(LS_DAILY) || '{}');
  assert.equal(saved.date, localDateIso());
  assert.equal(saved.count, 1);

  // Finishing a break phase must NOT increment completedToday
  store.stop();
  store._startBreak();
  store._finishPhase();
  assert.equal(store.completedToday, 1);
  store.stop();
});

test('completedToday automatically resets to 0 on local date rollover', () => {
  // Seed yesterday's daily count
  backing.set(LS_DAILY, JSON.stringify({ date: '2020-01-01', count: 7 }));

  const stats = loadDailyStats('2020-01-02');
  assert.equal(stats.date, '2020-01-02');
  assert.equal(stats.count, 0);

  // Store state seeded with stale date returns 0 via getter and resets via syncTodayCount
  backing.set(LS_DAILY, JSON.stringify({ date: '2020-01-01', count: 5 }));
  setActivePinia(createPinia());
  const store = usePomodoroStore();
  activeStore = store;
  assert.equal(store.completedToday, 0);

  // Simulate midnight rollover while store stays mounted
  store.completedDate = '2020-01-01';
  store.completedCount = 4;
  assert.equal(store.completedToday, 0);
  store.syncTodayCount(new Date(2026, 4, 10));
  assert.equal(store.completedDate, '2026-05-10');
  assert.equal(store.completedCount, 0);
});

test('loadDailyStats falls back to historical LS_SESSIONS for today when LS_DAILY is missing', () => {
  const today = localDateIso();
  backing.set(
    LS_SESSIONS,
    JSON.stringify([
      { date: '2020-01-01', durationMin: 25, wordsWritten: 100 },
      { date: today, durationMin: 25, wordsWritten: 200 },
      { date: today, durationMin: 45, wordsWritten: 350 },
    ]),
  );

  const store = usePomodoroStore();
  activeStore = store;
  assert.equal(store.completedToday, 2);
});

test('applyPreset persists presetMinutes, rejects invalid values, and updates active/paused sessions', () => {
  const store = usePomodoroStore();
  activeStore = store;

  // Reject invalid values
  assert.equal(store.applyPreset(0), false);
  assert.equal(store.applyPreset(-10), false);
  assert.equal(store.applyPreset(Number.NaN), false);
  assert.equal(store.applyPreset(Number.POSITIVE_INFINITY), false);

  // Valid idle preset selection persists and clamps upper bound to 300
  assert.equal(store.applyPreset(45), true);
  assert.equal(store.presetMinutes, 45);
  assert.equal(getLastPreset(), 45);
  assert.equal(store.active, false);

  assert.equal(store.applyPreset(999), true);
  assert.equal(store.presetMinutes, 300);

  // autoStart immediately starts a focus session
  assert.equal(store.applyPreset(15, { autoStart: true, engageFocusMode: false }), true);
  assert.equal(store.active, true);
  assert.equal(store.durationMs, 15 * 60 * 1000);
  assert.equal(store.presetMinutes, 15);

  // Switching preset while paused updates remaining time cleanly
  store.pause();
  assert.equal(store.isPaused, true);
  assert.equal(store.applyPreset(60), true);
  assert.equal(store.durationMs, 60 * 60 * 1000);
  assert.equal(store.remainingMs, 60 * 60 * 1000);
  assert.equal(store.countdown, '60:00');
});

test('progressRatio reflects idle, halfway, and flashing states', () => {
  const store = usePomodoroStore();
  activeStore = store;
  assert.equal(store.progressRatio, 0);

  store.start(10, { autoBreak: false, notify: false, engageFocusMode: false });
  store.startedAt = store.now - 5 * 60 * 1000;
  assert.ok(Math.abs(store.progressRatio - 0.5) < 0.01);

  store._finishPhase();
  assert.equal(store.flashing, true);
  assert.equal(store.progressRatio, 1);
});
