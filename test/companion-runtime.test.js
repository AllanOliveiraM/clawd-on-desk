"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createCompanionRuntime } = require("../src/companion-runtime");
const { DEFAULT_MOOD } = require("../src/companion-model");

function fakeClock() {
  let nowMs = 0;
  let nextId = 0;
  const timers = [];
  return {
    now: () => nowMs,
    get pendingTimers() { return timers.length; },
    setTimeout(fn, ms) {
      const timer = { id: ++nextId, at: nowMs + ms, fn };
      timers.push(timer);
      return timer.id;
    },
    clearTimeout(id) {
      const index = timers.findIndex((timer) => timer.id === id);
      if (index >= 0) timers.splice(index, 1);
    },
    advance(ms) {
      const target = nowMs + ms;
      for (;;) {
        const due = timers
          .filter((timer) => timer.at <= target)
          .sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.splice(timers.indexOf(due), 1);
        nowMs = due.at;
        due.fn();
      }
      nowMs = target;
    },
  };
}

const ALL_KEYS = ["petting", "content", "tired", "shy", "grumpy", "curious", "greet"];

function themeWith(keys = ALL_KEYS) {
  const companionAnimations = {};
  for (const key of keys) companionAnimations[key] = { files: [`${key}.svg`], duration: null };
  return { states: { idle: ["idle.svg"] }, companionAnimations };
}

function fakeStore(loaded) {
  const calls = [];
  return {
    calls,
    load() { calls.push(["load"]); return loaded || { state: null, restSpot: null }; },
    schedule(payload) { calls.push(["schedule", payload]); },
    flush() { calls.push(["flush"]); },
    remove() { calls.push(["remove"]); },
    dispose() { calls.push(["dispose"]); },
    count(name) { return calls.filter((c) => c[0] === name).length; },
  };
}

function setup(overrides = {}) {
  const clock = fakeClock();
  const env = {
    clock,
    state: "idle",
    gate: true,
    mode: "roam",
    roamAnimating: false,
    theme: themeWith(),
    generation: 0,
    sends: [],
    restores: 0,
    store: fakeStore(overrides.loaded),
    randomValue: 0.99,
  };
  const options = {
    getTheme: () => env.theme,
    getCurrentState: () => env.state,
    canPlay: () => env.gate,
    restoreIdleVisual: () => { env.restores += 1; },
    isVisualGenerationCurrent: (g) => g === env.generation,
    sendToRenderer: (channel, state, file, opts) => {
      env.generation += 1;
      env.sends.push({ channel, state, file, opts, generation: env.generation });
      return { visualGeneration: env.generation };
    },
    getIdleMode: () => env.mode,
    isRoamAnimating: () => env.roamAnimating,
    store: env.store,
    random: () => env.randomValue,
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    ...overrides.options,
  };
  env.runtime = createCompanionRuntime(options);
  env.commitLast = () => {
    const last = env.sends[env.sends.length - 1];
    last.opts.onLogicalSettlement({ status: "committed", visualGeneration: last.generation });
  };
  return env;
}

const ON = { enabled: true, personality: "balanced", autonomy: true, interactions: true, memory: true };

// Arms the beat clock and runs ticks until a beat is sent (or the window ends).
function tickUntilBeat(env, maxMs = 400000) {
  env.runtime.tick();
  for (let t = 0; t < maxMs && env.sends.length === 0; t += 1000) {
    env.clock.advance(1000);
    env.runtime.tick();
  }
}

test("disabled runtime does nothing", () => {
  const env = setup();
  env.runtime.configure({ ...ON, enabled: false });
  const storeCallsAfterConfigure = env.store.calls.length;
  for (let i = 0; i < 400; i += 1) {
    env.clock.advance(1000);
    env.runtime.tick();
  }
  env.runtime.noteEvent("pet");
  env.runtime.noteEvent("clickBurst");
  env.runtime.handleGesture("pet-start");
  env.runtime.handleGesture("hover-dwell");
  env.runtime.noteDragEnd({ displayId: 1, x: 0.5, y: 0.5 });
  env.runtime.noteWalkFinished({ preferred: true });
  assert.equal(env.sends.length, 0);
  assert.equal(env.store.calls.length, 0);
  assert.equal(storeCallsAfterConfigure, 0);
  assert.equal(env.runtime.chooseIdleActivity({ theme: env.theme }), null);
  assert.equal(env.runtime.getRoamDelayMs(true, 8000), 8000);
  assert.equal(env.runtime.pickRoamTarget({ xMin: 0, xMax: 100, yMin: 0, yMax: 100 }), null);
  assert.equal(env.runtime.isAnimating(), false);
  assert.equal(env.clock.pendingTimers, 0);
});

test("stay-put mode never plays autonomously", () => {
  const env = setup();
  env.mode = "none";
  env.runtime.configure(ON);
  for (let i = 0; i < 3600; i += 1) {
    env.clock.advance(1000);
    env.runtime.tick();
  }
  assert.equal(env.sends.length, 0);
  assert.equal(env.runtime.chooseIdleActivity({ theme: env.theme }), null);
});

test("roam mode plays a beat after the delay and respects canPlay", () => {
  const env = setup();
  env.runtime.configure(ON);
  env.gate = false;
  tickUntilBeat(env);
  assert.equal(env.sends.length, 0);
  env.gate = true;
  env.runtime.tick();
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].channel, "state-change");
  assert.equal(env.sends[0].state, "idle");
  assert.match(env.sends[0].file, /\.svg$/);
  assert.equal(env.runtime.isAnimating(), true);
});

test("roam mode never plays while the roam is animating", () => {
  const env = setup();
  env.runtime.configure(ON);
  env.roamAnimating = true;
  tickUntilBeat(env);
  assert.equal(env.sends.length, 0);
  env.roamAnimating = false;
  env.runtime.tick();
  assert.equal(env.sends.length, 1);
});

test("beat waits for committed settlement before timing", () => {
  const env = setup();
  env.runtime.configure(ON);
  tickUntilBeat(env);
  assert.equal(env.sends.length, 1);
  env.clock.advance(20000);
  assert.equal(env.restores, 0, "no timer before settlement");
  env.commitLast();
  env.clock.advance(1999);
  assert.equal(env.restores, 0);
  env.clock.advance(10000);
  assert.equal(env.restores, 1);
  assert.equal(env.runtime.isAnimating(), false);
});

test("non-committed settlement abandons the beat without restoring", () => {
  const env = setup();
  env.runtime.configure(ON);
  tickUntilBeat(env);
  const last = env.sends[0];
  last.opts.onLogicalSettlement({ status: "superseded", visualGeneration: last.generation });
  assert.equal(env.runtime.isAnimating(), false);
  env.clock.advance(20000);
  assert.equal(env.restores, 0);
  assert.equal(env.clock.pendingTimers, 0);
});

test("stale beat never restores after newer generation", () => {
  const env = setup();
  env.runtime.configure(ON);
  tickUntilBeat(env);
  env.commitLast();
  env.generation += 1; // a real state change painted something newer
  assert.equal(env.runtime.isAnimating(), false);
  env.clock.advance(10000);
  assert.equal(env.restores, 0);
});

test("disabling mid-beat restores idle and clears timers", () => {
  const env = setup();
  env.runtime.configure(ON);
  tickUntilBeat(env);
  env.commitLast();
  assert.equal(env.clock.pendingTimers, 1);
  env.runtime.configure({ ...ON, enabled: false });
  assert.equal(env.restores, 1);
  assert.equal(env.clock.pendingTimers, 0);
  assert.equal(env.runtime.isAnimating(), false);
  assert.equal(env.store.count("flush"), 1);
  env.clock.advance(20000);
  assert.equal(env.restores, 1);
});

test("activities chooser returns skip for observe and null for themeActivity", () => {
  const env = setup();
  env.mode = "activities";
  env.runtime.configure(ON);
  // INTENTS order: observe first, so a tiny random picks observe.
  env.randomValue = 0;
  assert.deepEqual(env.runtime.chooseIdleActivity({ theme: env.theme }), { skip: true });
  // themeActivity is last in INTENTS, so random near 1 picks it.
  env.randomValue = 0.999;
  assert.equal(env.runtime.chooseIdleActivity({ theme: env.theme }), null);
});

test("activities chooser returns a companion file with clamped duration and cooldown", () => {
  const env = setup();
  env.mode = "activities";
  env.theme = themeWith(["curious"]);
  env.theme.companionAnimations.curious.duration = 60000;
  env.runtime.configure({ ...ON, personality: "curious" });
  // observe ~4.5, content 0, curious 1.8, themeActivity 2: pick inside curious.
  env.randomValue = 0.6;
  const choice = env.runtime.chooseIdleActivity({ theme: env.theme });
  assert.deepEqual(choice, { file: "curious.svg", durationMs: 8000 });
  // On cooldown now: the same random value can no longer land on curious.
  const again = env.runtime.chooseIdleActivity({ theme: env.theme });
  assert.notDeepEqual(again, choice);
  assert.equal(env.sends.length, 0, "the chooser never plays by itself");
});

test("activities chooser is null in roam mode and without autonomy", () => {
  const env = setup();
  env.runtime.configure(ON);
  assert.equal(env.runtime.chooseIdleActivity({ theme: env.theme }), null);
  env.mode = "activities";
  env.runtime.configure({ ...ON, autonomy: false });
  assert.equal(env.runtime.chooseIdleActivity({ theme: env.theme }), null);
  assert.equal(env.runtime.getRoamDelayMs(false, 4000), 4000);
});

test("missing theme animation degrades to observe", () => {
  const env = setup();
  env.theme = { states: { idle: ["idle.svg"] } };
  env.runtime.configure(ON);
  for (let i = 0; i < 3600; i += 1) {
    env.clock.advance(1000);
    env.runtime.tick();
  }
  env.runtime.handleGesture("pet-start");
  env.runtime.handleGesture("hover-dwell");
  assert.equal(env.sends.length, 0);
  env.mode = "activities";
  env.randomValue = 0;
  assert.deepEqual(env.runtime.chooseIdleActivity({ theme: env.theme }), { skip: true });
});

test("petting plays, continues and ends; mood registers without visual when gate closed", () => {
  const env = setup();
  env.mode = "none";
  env.runtime.configure(ON);
  const before = env.runtime.getMood().contentment;
  env.runtime.handleGesture("pet-start");
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].file, "petting.svg");
  assert.ok(env.runtime.getMood().contentment > before);
  env.commitLast();
  // Loop: after the 2000 ms default duration the same file is sent again.
  env.clock.advance(1000);
  env.runtime.handleGesture("pet-continue");
  env.clock.advance(1000);
  assert.equal(env.sends.length, 2);
  assert.equal(env.sends[1].file, "petting.svg");
  assert.equal(env.restores, 0);
  env.commitLast();
  env.runtime.handleGesture("pet-end");
  assert.equal(env.restores, 1);
  assert.equal(env.runtime.isAnimating(), false);
  assert.equal(env.clock.pendingTimers, 0);

  // Inactivity ends a session after 3000 ms without pet-continue.
  env.runtime.handleGesture("pet-start");
  env.commitLast();
  env.clock.advance(3000);
  assert.equal(env.runtime.isAnimating(), false);
  assert.equal(env.clock.pendingTimers, 0);

  // Gate closed: mood still registers, no visual.
  env.gate = false;
  const sends = env.sends.length;
  const c0 = env.runtime.getMood().contentment;
  env.runtime.handleGesture("pet-start");
  env.runtime.handleGesture("pet-continue");
  assert.equal(env.sends.length, sends);
  assert.ok(env.runtime.getMood().contentment > c0);
});

test("petting takes over a playing beat", () => {
  const env = setup();
  env.runtime.configure(ON);
  tickUntilBeat(env);
  env.commitLast();
  env.runtime.handleGesture("pet-start");
  assert.equal(env.sends.length, 2);
  assert.equal(env.sends[1].file, "petting.svg");
  env.commitLast();
  assert.equal(env.clock.pendingTimers, 2, "petting duration + inactivity timers only");
});

test("shy pet with low familiarity answers petting with shy", () => {
  const env = setup();
  env.runtime.configure({ ...ON, personality: "shy" });
  env.runtime.handleGesture("pet-start");
  assert.equal(env.sends[0].file, "shy.svg");
});

test("interactions off ignores gestures but clicks still change mood", () => {
  const env = setup();
  env.runtime.configure({ ...ON, interactions: false });
  const before = env.runtime.getMood();
  env.runtime.handleGesture("pet-start");
  env.runtime.handleGesture("hover-dwell");
  assert.equal(env.sends.length, 0);
  assert.equal(env.runtime.getMood().contentment, before.contentment);
  env.runtime.noteEvent("clickBurst");
  assert.ok(env.runtime.getMood().contentment < before.contentment);
});

test("hover dwell fires at most once per minute", () => {
  const env = setup();
  env.mode = "none";
  env.runtime.configure({ ...ON, personality: "playful" });
  env.runtime.handleGesture("hover-dwell");
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].file, "greet.svg");
  env.commitLast();
  env.clock.advance(10000);
  env.runtime.handleGesture("hover-dwell");
  assert.equal(env.sends.length, 1);
  env.clock.advance(51000);
  env.runtime.handleGesture("hover-dwell");
  assert.equal(env.sends.length, 2);

  const calm = setup();
  calm.runtime.configure({ ...ON, personality: "balanced" });
  calm.runtime.handleGesture("hover-dwell");
  assert.equal(calm.sends.length, 0);

  const shy = setup();
  shy.runtime.configure({ ...ON, personality: "shy" });
  shy.runtime.handleGesture("hover-dwell");
  assert.equal(shy.sends[0].file, "shy.svg");
});

test("memory off removes file and never schedules writes", () => {
  const env = setup();
  env.runtime.configure({ ...ON, memory: false });
  assert.equal(env.store.count("remove"), 1);
  assert.equal(env.store.count("load"), 0);
  env.runtime.noteEvent("pet");
  env.runtime.noteDragEnd({ displayId: 1, x: 0.2, y: 0.8 });
  env.runtime.configure({ ...ON, memory: false });
  assert.equal(env.store.count("schedule"), 0);
  assert.equal(env.store.count("remove"), 1, "idempotent configure");

  const on = setup();
  on.runtime.configure(ON);
  assert.equal(on.store.count("load"), 1);
  on.runtime.noteEvent("pet");
  assert.ok(on.store.count("schedule") >= 1);
  on.runtime.configure({ ...ON, memory: false });
  assert.equal(on.store.count("remove"), 1);
});

test("loaded state is used and restSpot persisted", () => {
  const loaded = {
    state: { mood: { energy: 20, contentment: 90, familiarity: 42 }, label: "content", streak: null, lastAdvanceAt: null, lastInteractionAt: null },
    restSpot: { displayId: 7, x: 0.25, y: 0.75 },
  };
  const env = setup({ loaded });
  env.runtime.configure(ON);
  assert.equal(env.runtime.getMood().familiarity, 42);
  assert.deepEqual(env.runtime.getRestSpot(), loaded.restSpot);
  env.runtime.noteDragEnd({ displayId: 2, x: 0.5, y: 0.1 });
  const last = env.store.calls.filter((c) => c[0] === "schedule").pop();
  assert.deepEqual(last[1].restSpot, { displayId: 2, x: 0.5, y: 0.1 });
});

test("reset restores defaults and removes file without touching configure state", () => {
  const env = setup();
  env.runtime.configure({ ...ON, personality: "playful" });
  env.runtime.noteEvent("pet");
  env.runtime.noteDragEnd({ displayId: 1, x: 0.3, y: 0.3 });
  env.runtime.handleGesture("pet-start");
  env.commitLast();
  env.runtime.reset();
  assert.deepEqual(env.runtime.getMood(), { ...DEFAULT_MOOD });
  assert.equal(env.runtime.getRestSpot(), null);
  assert.equal(env.store.count("remove"), 1);
  assert.equal(env.restores, 1);
  assert.equal(env.clock.pendingTimers, 0);
  // Still enabled with the same personality: a playful hover still greets.
  env.runtime.handleGesture("hover-dwell");
  assert.equal(env.sends[env.sends.length - 1].file, "greet.svg");
});

test("personality change applies without resetting mood", () => {
  const env = setup();
  env.runtime.configure(ON);
  env.runtime.noteEvent("pet");
  env.runtime.noteEvent("pet");
  const mood = env.runtime.getMood();
  env.runtime.configure({ ...ON, personality: "shy" });
  assert.deepEqual(env.runtime.getMood(), mood);
  assert.equal(env.store.count("load"), 1, "no reload on personality change");
  env.runtime.handleGesture("hover-dwell");
  assert.equal(env.sends[0].file, "shy.svg");
});

test("getRoamDelayMs scales with personality", () => {
  const env = setup();
  env.runtime.configure({ ...ON, personality: "calm" });
  const calm = env.runtime.getRoamDelayMs(false, 8000);
  env.runtime.configure({ ...ON, personality: "playful" });
  const playful = env.runtime.getRoamDelayMs(false, 8000);
  // Never more walking than plain roam; calmer pets pause longer.
  assert.equal(playful, 12000);
  assert.ok(calm > playful);
});

test("pickRoamTarget returns rest spot when tired, explores when curious, else null", () => {
  const loaded = {
    state: { mood: { energy: 20, contentment: 55, familiarity: 0 }, label: "tired", streak: null, lastAdvanceAt: null, lastInteractionAt: null },
    restSpot: { displayId: 2, x: 0.5, y: 0.5 },
  };
  const env = setup({
    loaded,
    options: { getDisplayWorkArea: (id) => (id === 2 ? { x: 1000, y: 0, width: 1000, height: 800 } : null) },
  });
  env.runtime.configure(ON);
  const args = {
    xMin: 0, xMax: 1900, yMin: 0, yMax: 700,
    bounds: { x: 0, y: 0, width: 100, height: 100 },
    size: { width: 100, height: 100 },
    displayId: 1,
    workArea: { x: 0, y: 0, width: 2000, height: 800 },
  };
  assert.deepEqual(env.runtime.pickRoamTarget(args), { x: 1450, y: 350, preferred: true });
  // Clamped into the allowed window range.
  assert.deepEqual(env.runtime.pickRoamTarget({ ...args, xMax: 1200 }), { x: 1200, y: 350, preferred: true });

  // Not tired: exploration with probability curiosity * 0.6 (balanced 0.3).
  const exp = setup();
  exp.runtime.configure(ON);
  exp.randomValue = 0.1;
  const target = exp.runtime.pickRoamTarget(args);
  assert.equal(target.preferred, false);
  // Pet sits in the top-left cell, so the least-visited cell is another one.
  assert.ok(!(target.x < 600 && target.y < 216));
  assert.ok(target.x >= 0 && target.x <= 1900 && target.y >= 0 && target.y <= 700);
  exp.randomValue = 0.9;
  assert.equal(exp.runtime.pickRoamTarget(args), null);
});

test("walk to preferred spot with low energy forces a tired beat soon", () => {
  const loaded = {
    state: { mood: { energy: 40, contentment: 55, familiarity: 0 }, label: "neutral", streak: null, lastAdvanceAt: null, lastInteractionAt: null },
    restSpot: null,
  };
  const env = setup({ loaded });
  env.runtime.configure(ON);
  env.runtime.tick(); // arms the regular (long) beat clock
  env.runtime.noteWalkFinished({ preferred: true });
  env.clock.advance(1000);
  env.runtime.tick();
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].file, "tired.svg");
});

test("dispose cancels timers, flushes and turns every method into a no-op", () => {
  const env = setup();
  env.runtime.configure(ON);
  env.runtime.handleGesture("pet-start");
  env.commitLast();
  env.runtime.dispose();
  assert.equal(env.clock.pendingTimers, 0);
  assert.equal(env.store.count("flush"), 1);
  const calls = env.store.calls.length;
  const sends = env.sends.length;
  env.runtime.configure({ ...ON, personality: "shy" });
  env.runtime.tick();
  env.runtime.noteEvent("pet");
  env.runtime.handleGesture("pet-start");
  env.runtime.reset();
  env.runtime.dispose();
  assert.equal(env.store.calls.length, calls);
  assert.equal(env.sends.length, sends);
  assert.equal(env.runtime.chooseIdleActivity({}), null);
  assert.equal(env.runtime.getRoamDelayMs(true, 8000), 8000);
});

test("one hour of roaming keeps energy healthy", () => {
  const loaded = { state: null, restSpot: { displayId: null, x: 0.5, y: 0.5 } };
  const env = setup({ loaded });
  env.runtime.configure(ON); // balanced
  const workArea = { x: 0, y: 0, width: 2000, height: 1000 };
  const size = { width: 100, height: 100 };
  const restTarget = { x: 950, y: 450 };
  let pos = { x: 100, y: 100 };
  let calls = 0;
  let holds = 0;
  let isFirst = true;
  for (let t = 0; t < 3600 * 1000; t += 10000) {
    env.runtime.getRoamDelayMs(isFirst, 4000);
    isFirst = false;
    env.clock.advance(10000);
    calls += 1;
    const target = env.runtime.pickRoamTarget({
      xMin: 0, xMax: 1900, yMin: 0, yMax: 900,
      bounds: { ...pos, ...size }, size, displayId: null, workArea,
    });
    if (target && target.preferred && Math.hypot(target.x - pos.x, target.y - pos.y) < 100) {
      holds += 1; // roam holds: already at the rest spot
      continue;
    }
    pos = target ? { x: target.x, y: target.y } : (pos.x === restTarget.x ? { x: 100, y: 100 } : { x: 1500, y: 700 });
    env.runtime.noteWalkFinished({ preferred: !!(target && target.preferred) });
  }
  const energy = env.runtime.getMood().energy;
  assert.ok(energy >= 40, `energy ${energy}`);
  assert.ok(holds <= calls * 0.1, `holds ${holds} of ${calls}`);
});

test("rest-spot hold yields to a normal walk after three consecutive holds", () => {
  const loaded = {
    state: { mood: { energy: 10, contentment: 55, familiarity: 0 }, label: "tired", streak: null, lastAdvanceAt: null, lastInteractionAt: null },
    restSpot: { displayId: null, x: 0.5, y: 0.5 },
  };
  const env = setup({ loaded });
  env.runtime.configure(ON);
  const args = {
    xMin: 0, xMax: 1900, yMin: 0, yMax: 900,
    bounds: { x: 950, y: 450, width: 100, height: 100 },
    size: { width: 100, height: 100 },
    displayId: null,
    workArea: { x: 0, y: 0, width: 2000, height: 1000 },
  };
  const results = [];
  for (let i = 0; i < 8; i++) results.push(env.runtime.pickRoamTarget(args));
  assert.deepEqual(results.map((r) => (r ? "rest" : "walk")), ["rest", "rest", "rest", "walk", "rest", "rest", "rest", "walk"]);
});

test("petting loop stops re-sending when the gate closes but keeps the session for mood", () => {
  const env = setup();
  env.mode = "none";
  env.runtime.configure(ON);
  env.runtime.handleGesture("pet-start");
  env.commitLast();
  assert.equal(env.sends.length, 1);
  env.gate = false;
  env.clock.advance(1000);
  env.runtime.handleGesture("pet-continue");
  env.clock.advance(1000); // petting duration ends while the gate is closed
  assert.equal(env.sends.length, 1, "no re-send through a closed gate");
  assert.equal(env.restores, 1, "our petting visual is replaced by idle");
  assert.equal(env.runtime.isAnimating(), false);
  // Session still alive: strokes keep raising contentment and keep the timer.
  const c0 = env.runtime.getMood().contentment;
  env.runtime.handleGesture("pet-continue");
  assert.ok(env.runtime.getMood().contentment > c0);
  assert.equal(env.clock.pendingTimers, 1, "inactivity timer only");
});

test("petting loop does not restore idle when a newer visual owns the screen", () => {
  const env = setup();
  env.mode = "none";
  env.runtime.configure(ON);
  env.runtime.handleGesture("pet-start");
  env.commitLast();
  env.gate = false;
  env.generation += 1; // someone else painted
  env.clock.advance(2000);
  assert.equal(env.sends.length, 1);
  assert.equal(env.restores, 0);
});

test("an active petting session blocks beats and idle activities even without a visual", () => {
  const env = setup();
  env.runtime.configure(ON);
  env.gate = false;
  env.runtime.handleGesture("pet-start"); // session, no visual (gate closed)
  env.gate = true;
  for (let i = 0; i < 2; i += 1) {
    env.runtime.handleGesture("pet-continue");
    env.runtime.tick();
    env.clock.advance(1000);
  }
  // Keep stroking for a long time: no beat may start mid-session.
  for (let i = 0; i < 400; i += 1) {
    env.runtime.handleGesture("pet-continue");
    env.clock.advance(1000);
    env.runtime.tick();
  }
  assert.equal(env.sends.filter((s) => s.file !== "petting.svg").length, 0);
  env.mode = "activities";
  assert.deepEqual(env.runtime.chooseIdleActivity({ theme: env.theme }), { skip: true });
});

test("idle activities skip while a petting visual plays even without autonomy", () => {
  const env = setup();
  env.mode = "activities";
  env.runtime.configure({ ...ON, autonomy: false });
  env.runtime.handleGesture("pet-start");
  env.commitLast();
  assert.deepEqual(env.runtime.chooseIdleActivity({ theme: env.theme }), { skip: true });
  env.runtime.handleGesture("pet-end");
  assert.equal(env.runtime.chooseIdleActivity({ theme: env.theme }), null);
  // Disabled: nothing can be playing, chooser keeps the original path.
  env.runtime.configure({ ...ON, enabled: false });
  assert.equal(env.runtime.chooseIdleActivity({ theme: env.theme }), null);
});

test("hover greet never interrupts another idle visual", () => {
  let other = true;
  const env = setup({ options: { isOtherIdleVisualPlaying: () => other } });
  env.mode = "none";
  env.runtime.configure({ ...ON, personality: "playful" });
  env.runtime.handleGesture("hover-dwell");
  assert.equal(env.sends.length, 0);
  other = false;
  env.runtime.handleGesture("hover-dwell");
  assert.equal(env.sends.length, 1, "no cooldown was spent while blocked");
  // Petting may still take over by design.
  const pet = setup({ options: { isOtherIdleVisualPlaying: () => true } });
  pet.mode = "none";
  pet.runtime.configure(ON);
  pet.runtime.handleGesture("pet-start");
  assert.equal(pet.sends.length, 1);
});

test("a discarded explore target is not credited to the visit grid", () => {
  const env = setup();
  env.runtime.configure({ ...ON, personality: "curious" });
  env.randomValue = 0.1; // explore
  const args = {
    xMin: 0, xMax: 1900, yMin: 0, yMax: 700,
    bounds: { x: 0, y: 0, width: 100, height: 100 },
    size: { width: 100, height: 100 },
    displayId: 1,
    workArea: { x: 0, y: 0, width: 2000, height: 800 },
  };
  const first = env.runtime.pickRoamTarget(args);
  assert.equal(first.preferred, false);
  env.runtime.onPreferredTargetDiscarded();
  env.runtime.noteWalkFinished({ preferred: false });
  // Not credited: the same least-visited cell is still the explore answer.
  const second = env.runtime.pickRoamTarget(args);
  assert.deepEqual(second, first);

  // Credited (control): after a real arrival the next explore picks another cell.
  const ctl = setup();
  ctl.runtime.configure({ ...ON, personality: "curious" });
  ctl.randomValue = 0.1;
  const a = ctl.runtime.pickRoamTarget(args);
  ctl.runtime.noteWalkFinished({ preferred: false });
  assert.notDeepEqual(ctl.runtime.pickRoamTarget(args), a);
});

test("tick checks the beat clock before asking canPlay", () => {
  let gateCalls = 0;
  const env = setup({ options: { canPlay: () => { gateCalls += 1; return true; } } });
  env.runtime.configure(ON);
  env.runtime.tick(); // arms the clock
  env.clock.advance(1000);
  env.runtime.tick();
  assert.equal(gateCalls, 0);
});

test("noteIdleEntered restarts the beat delay", () => {
  const env = setup();
  env.runtime.configure(ON);
  env.runtime.tick(); // arms the clock at t=0
  // Find when the beat would have fired, then re-enter idle just before it.
  const probe = setup();
  probe.runtime.configure(ON);
  tickUntilBeat(probe);
  const firesAt = probe.clock.now();
  env.clock.advance(firesAt - 1000);
  env.runtime.noteIdleEntered();
  env.clock.advance(1000);
  env.runtime.tick();
  assert.equal(env.sends.length, 0, "fresh delay after a new idle entry");
  env.clock.advance(firesAt);
  env.runtime.tick();
  assert.equal(env.sends.length, 1);
  // Disabled: a no-op without computation.
  const off = setup();
  off.runtime.configure({ ...ON, enabled: false });
  off.runtime.noteIdleEntered();
  assert.equal(off.clock.pendingTimers, 0);
});

// ---- mischief (scenes) ----

const MISCHIEF_KEYS = [
  "catch", "catchMiss", "pounceLeft", "pounceRight", "fakeNap", "boo",
  "pokeLeft", "pokeRight", "reachClose", "wallPushLeft", "wallPushRight",
  "wallPeekLeft", "wallPeekRight", "sitEdge", "morningStretch", "coffee",
  "nightSleepy", "welcome", "stretchBack", "toyBall", "toyYoyo", "toyPlane",
];
const MON = { ...ON, mischief: true };
const PET_RECT = { x: 500, y: 500, width: 100, height: 100 };
const ROAM_ARGS = {
  xMin: 0, xMax: 1900, yMin: 0, yMax: 900,
  bounds: { x: 950, y: 450, width: 100, height: 100 },
  size: { width: 100, height: 100 },
  displayId: null,
  workArea: { x: 0, y: 0, width: 2000, height: 1000 },
};

function sample(x, y, overPet = false) {
  return { x, y, petRect: { ...PET_RECT }, overPet };
}

// Ticks with the same cursor sample every 250 ms for `ms`.
function tickWithCursor(env, cursor, ms) {
  for (let t = 0; t < ms; t += 250) {
    env.clock.advance(250);
    env.runtime.tick(cursor);
  }
}

// Advances time in small steps, committing every new (uncommitted) send right away.
function runCommitting(env, ms, step = 250) {
  const commitPending = () => {
    const last = env.sends[env.sends.length - 1];
    if (last && !last.committedByHelper) {
      last.committedByHelper = true;
      env.commitLast();
    }
  };
  for (let t = 0; t < ms; t += step) {
    commitPending();
    env.clock.advance(step);
  }
  commitPending();
}

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test("mischief off is identical to Clawd Alive", () => {
  // Same script and theme (with mischief art) twice: once with mischief:false
  // and every new input; once the way Clawd Alive was driven. Sends, restores
  // and answers match.
  function run(withExtras) {
    const env = setup({ options: { random: lcg(7) } });
    env.theme = themeWith([...ALL_KEYS, ...MISCHIEF_KEYS]);
    const log = [];
    const cfg = withExtras ? { ...ON, personality: "playful", mischief: false } : { ...ON, personality: "playful" };
    env.runtime.configure(cfg);
    env.runtime.handleGesture("hover-dwell");
    if (withExtras) env.runtime.handleGesture("hover-move");
    env.commitLast();
    for (let i = 0; i < 1200; i += 1) {
      env.clock.advance(500);
      if (env.sends.length && !env.sends[env.sends.length - 1].committedSeen) {
        env.sends[env.sends.length - 1].committedSeen = true;
        env.commitLast();
      }
      const cursor = i < 600 ? sample(700, 550) : sample(1500, 1200);
      env.runtime.tick(withExtras ? cursor : undefined);
    }
    env.runtime.noteIdleEntered(withExtras ? { from: "sleep", awayMs: 9e6 } : undefined);
    for (let i = 0; i < 100; i += 1) {
      env.clock.advance(1000);
      env.runtime.tick(withExtras ? sample(700, 550) : undefined);
    }
    log.push(env.runtime.getRoamDelayMs(false, 8000));
    log.push(env.runtime.pickRoamTarget(ROAM_ARGS));
    env.runtime.noteWalkFinished(withExtras
      ? { preferred: true, mischief: "reachClose", reachedEdgeDistancePx: 0 }
      : { preferred: true });
    env.runtime.handleGesture("hover-dwell");
    env.mode = "activities";
    for (let i = 0; i < 20; i += 1) log.push(env.runtime.chooseIdleActivity({ theme: env.theme }));
    log.push(env.runtime.getMood());
    return { sends: env.sends.map((s) => s.file), restores: env.restores, log, timers: env.clock.pendingTimers };
  }
  const off = run(true);
  const alive = run(false);
  assert.ok(alive.sends.length > 1, "the script exercises real playback");
  assert.deepEqual(off, alive);
});

test("hover dwell plays catch and a move turns it into catchMiss", () => {
  const env = setup();
  env.mode = "none";
  env.theme = themeWith([...ALL_KEYS, ...MISCHIEF_KEYS]);
  env.runtime.configure(MON); // balanced: no greet today, catch with mischief
  env.runtime.handleGesture("hover-dwell");
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].file, "catch.svg");
  env.commitLast();
  env.clock.advance(500);
  env.runtime.handleGesture("hover-move");
  assert.equal(env.sends.length, 2);
  assert.equal(env.sends[1].file, "catchMiss.svg");
  assert.equal(env.restores, 0, "the miss takes the visual over directly");
  env.runtime.handleGesture("hover-move"); // at most one switch per scene
  assert.equal(env.sends.length, 2);
  env.commitLast();
  env.clock.advance(3500);
  assert.equal(env.restores, 1);
  assert.equal(env.runtime.isAnimating(), false);
  assert.equal(env.clock.pendingTimers, 0);
  // catch is on its 90 s cooldown: a balanced pet falls back to today's hover (nothing).
  env.runtime.handleGesture("hover-dwell");
  assert.equal(env.sends.length, 2);
  // A move outside a catch scene does nothing.
  env.runtime.handleGesture("hover-move");
  assert.equal(env.sends.length, 2);
  env.clock.advance(90000);
  env.runtime.handleGesture("hover-dwell");
  assert.equal(env.sends[2].file, "catch.svg");
});

test("shy hover still plays shy", () => {
  const env = setup();
  env.mode = "none";
  env.theme = themeWith([...ALL_KEYS, ...MISCHIEF_KEYS]);
  env.runtime.configure({ ...MON, personality: "shy" });
  env.runtime.handleGesture("hover-dwell");
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].file, "shy.svg");
  env.runtime.handleGesture("hover-move");
  assert.equal(env.sends.length, 1);
});

test("hover catch plays the bucket's catch and miss, falling back to the plain keys", () => {
  const BUCKET_KEYS = ["catchLeft", "catchMissLeft", "catchHigh"];
  const env = setup();
  env.mode = "none";
  env.theme = themeWith([...ALL_KEYS, ...MISCHIEF_KEYS, ...BUCKET_KEYS]);
  env.runtime.configure(MON);
  env.runtime.handleGesture("hover-dwell", { bucket: "left", side: "left" });
  assert.equal(env.sends[0].file, "catchLeft.svg");
  env.commitLast();
  env.runtime.handleGesture("hover-move");
  assert.equal(env.sends[1].file, "catchMissLeft.svg");
  env.commitLast();
  env.clock.advance(100000);
  // High has a catch but no miss art: the miss falls back to catchMiss.
  env.runtime.handleGesture("hover-dwell", { bucket: "high", side: "right" });
  assert.equal(env.sends[2].file, "catchHigh.svg");
  env.commitLast();
  env.runtime.handleGesture("hover-move");
  assert.equal(env.sends[3].file, "catchMiss.svg");
  env.commitLast();
  env.clock.advance(100000);
  // No bucket art at all (or no bucket info): the plain pair.
  for (const info of [{ bucket: "low", side: "left" }, undefined, { bucket: "bogus" }]) {
    const before = env.sends.length;
    env.runtime.handleGesture("hover-dwell", info);
    assert.equal(env.sends[before].file, "catch.svg", JSON.stringify(info));
    env.commitLast();
    env.runtime.handleGesture("hover-move");
    assert.equal(env.sends[before + 1].file, "catchMiss.svg");
    env.commitLast();
    env.clock.advance(100000);
  }
});

test("hover greet and shy face the cursor side, falling back to the originals", () => {
  const cases = [
    ["playful", { side: "left", bucket: "body" }, ["greetLeft"], "greetLeft.svg"],
    ["playful", { side: "right", bucket: "body" }, ["greetLeft"], "greet.svg"],
    ["playful", { side: "left", bucket: "body" }, [], "greet.svg"],
    ["shy", { side: "left", bucket: "body" }, ["shyRight"], "shyRight.svg"],
    ["shy", { side: "right", bucket: "body" }, ["shyRight"], "shy.svg"],
    ["shy", { side: "left", bucket: "body" }, [], "shy.svg"],
    ["playful", undefined, ["greetLeft"], "greet.svg"],
  ];
  for (const [personality, info, extra, file] of cases) {
    for (const mischief of [false, true]) {
      const env = setup();
      env.mode = "none";
      env.theme = themeWith([...ALL_KEYS, ...extra]);
      env.runtime.configure({ ...ON, personality, mischief });
      env.runtime.handleGesture("hover-dwell", info);
      assert.equal(env.sends.length, 1, `${personality} ${JSON.stringify(info)}`);
      assert.equal(env.sends[0].file, file, `${personality} ${JSON.stringify(info)} ${extra}`);
    }
  }
});

test("pounce plays the side-correct file", () => {
  for (const [x, file] of [[700, "pounceRight.svg"], [400, "pounceLeft.svg"]]) {
    const env = setup();
    env.mode = "none";
    env.theme = themeWith(MISCHIEF_KEYS);
    env.runtime.configure({ ...MON, personality: "playful" });
    tickWithCursor(env, sample(x, 550), 2000);
    assert.equal(env.sends.length, 0, "not before 2.5 s in the band");
    tickWithCursor(env, sample(x, 550), 1000);
    assert.equal(env.sends.length, 1);
    assert.equal(env.sends[0].file, file);
  }
  // Shy never pounces; interactions off never pounces.
  for (const cfg of [{ ...MON, personality: "shy" }, { ...MON, personality: "playful", interactions: false }]) {
    const env = setup();
    env.mode = "none";
    env.theme = themeWith(MISCHIEF_KEYS);
    env.runtime.configure(cfg);
    tickWithCursor(env, sample(700, 550), 5000);
    assert.equal(env.sends.length, 0);
  }
});

test("pounce triggers inside the strike reach and plays the strike art", () => {
  // Window 100x100 at (450, 400); idle hit rect x 475.35..524.65. Strike tips
  // (u -9 / 24, v 9.6): x 452.15 / 547.85 at y 473.54, +/- 15 px (0.15 H).
  const petBounds = { x: 450, y: 400, width: 100, height: 100 };
  const petRect = { x: 475.35, y: 434.15, width: 49.3, height: 34.8 };
  const at = (x, y) => ({ x, y, petRect, overPet: false, petBounds });
  const run = (keys, x, y) => {
    const env = setup();
    env.mode = "none";
    env.theme = geoTheme(keys);
    env.runtime.configure({ ...MON, personality: "playful" });
    tickWithCursor(env, at(x, y), 3000);
    return env.sends.map((send) => send.file);
  };
  const STRIKE = ["pounceStrikeLeft", "pounceStrikeRight", "pounceLeft", "pounceRight"];
  assert.deepEqual(run(STRIKE, 460, 480), ["pounceStrikeLeft.svg"]);
  assert.deepEqual(run(STRIKE, 540, 465), ["pounceStrikeRight.svg"]);
  assert.deepEqual(run(["pounceLeft", "pounceRight"], 460, 480), ["pounceLeft.svg"], "falls back to pounce<Side>");
  // Old band, beyond the reach / off the arm height: nothing.
  assert.deepEqual(run(STRIKE, 420, 474), []);
  assert.deepEqual(run(STRIKE, 460, 500), []);
});

test("fake nap loops until cursor approach then boo", () => {
  const env = setup();
  env.theme = themeWith(["fakeNap", "boo"]);
  env.runtime.configure({ ...MON, personality: "playful" });
  tickUntilBeat(env);
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].file, "fakeNap.svg");
  env.commitLast();
  env.clock.advance(3500);
  assert.equal(env.sends.length, 2, "the loop re-sends the nap");
  assert.equal(env.sends[1].file, "fakeNap.svg");
  assert.equal(env.restores, 0);
  env.commitLast();
  env.runtime.tick(sample(1200, 550)); // far away: keeps napping
  assert.equal(env.sends.length, 2);
  env.clock.advance(250);
  env.runtime.tick(sample(650, 550)); // sneaks up
  assert.equal(env.sends.length, 3);
  assert.equal(env.sends[2].file, "boo.svg");
  env.commitLast();
  env.clock.advance(3500);
  assert.equal(env.restores, 1);
  assert.equal(env.clock.pendingTimers, 0);

  // Without an approach the nap ends at 20 s.
  const nap = setup();
  nap.theme = themeWith(["fakeNap"]);
  nap.runtime.configure({ ...MON, personality: "playful" });
  tickUntilBeat(nap);
  const startedAt = nap.clock.now();
  runCommitting(nap, 25000);
  assert.ok(nap.sends.every((s) => s.file === "fakeNap.svg"));
  assert.equal(nap.sends.length, 6);
  assert.equal(nap.restores, 1);
  assert.ok(nap.clock.now() - startedAt >= 20000);
  assert.equal(nap.runtime.isAnimating(), false);
});

test("real state change mid-scene kills every part", () => {
  const env = setup();
  env.theme = themeWith(["fakeNap", "boo"]);
  env.runtime.configure({ ...MON, personality: "playful" });
  tickUntilBeat(env);
  env.commitLast();
  env.generation += 1; // a real event painted something newer
  env.runtime.tick(sample(650, 550)); // even a boo trigger cannot revive the scene
  env.clock.advance(30000);
  assert.equal(env.sends.length, 1);
  assert.equal(env.restores, 0);
  assert.equal(env.clock.pendingTimers, 0);
  assert.equal(env.runtime.isAnimating(), false);

  // Catch: a move after a newer generation never sends the miss nor restores.
  const hover = setup();
  hover.mode = "none";
  hover.theme = themeWith(MISCHIEF_KEYS);
  hover.runtime.configure(MON);
  hover.runtime.handleGesture("hover-dwell");
  hover.commitLast();
  hover.generation += 1;
  hover.runtime.handleGesture("hover-move");
  hover.clock.advance(10000);
  assert.equal(hover.sends.length, 1);
  assert.equal(hover.restores, 0);
  assert.equal(hover.clock.pendingTimers, 0);

  // Logical state left idle between loop iterations: no re-send, no restore.
  const work = setup();
  work.theme = themeWith(["sitEdge"]);
  work.runtime.configure(MON);
  tickUntilBeat(work, 200000);
  work.runtime.pickRoamTarget(ROAM_ARGS);
  work.runtime.noteWalkFinished({ preferred: true, mischief: "sitEdge", reachedEdgeDistancePx: 0 });
  assert.equal(work.sends.length, 1);
  work.commitLast();
  work.state = "working";
  work.clock.advance(30000);
  assert.equal(work.sends.length, 1);
  assert.equal(work.restores, 0);
  assert.equal(work.clock.pendingTimers, 0);
});

test("welcome waits for the gate up to 60 s then drops", () => {
  const env = setup();
  env.theme = themeWith(["welcome"]);
  env.runtime.configure(MON);
  env.gate = false;
  env.runtime.noteIdleEntered({ from: "sleep", awayMs: 3600000 });
  for (let i = 0; i < 59; i += 1) {
    env.clock.advance(1000);
    env.runtime.tick();
  }
  assert.equal(env.sends.length, 0);
  env.gate = true;
  env.runtime.tick();
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].file, "welcome.svg");

  const late = setup();
  late.theme = themeWith(["welcome"]);
  late.runtime.configure(MON);
  late.gate = false;
  late.runtime.noteIdleEntered({ from: "sleep", awayMs: 3600000 });
  for (let i = 0; i < 61; i += 1) {
    late.clock.advance(1000);
    late.runtime.tick();
  }
  late.gate = true;
  late.runtime.tick();
  late.clock.advance(1000);
  late.runtime.tick();
  assert.equal(late.sends.length, 0);
});

test("stretch only after long work", () => {
  const cases = [
    [{ from: "work", awayMs: 599999 }, 0],
    [{ from: "other", awayMs: 9e6 }, 0],
    [{ from: "work", awayMs: 600000 }, 1],
  ];
  for (const [info, expected] of cases) {
    const env = setup();
    env.theme = themeWith(["stretchBack", "welcome"]);
    env.runtime.configure(MON);
    env.runtime.noteIdleEntered(info);
    env.clock.advance(1000);
    env.runtime.tick();
    assert.equal(env.sends.length, expected, JSON.stringify(info));
    if (expected) assert.equal(env.sends[0].file, "stretchBack.svg");
  }
});

test("walking mischief shortens the roam delay and targets the right corner per platform", () => {
  // Inset from the corner: 1.5 pet widths from the side, 0.4 pet heights from the top.
  for (const [platform, x] of [["linux", 1750], ["win32", 1750], ["darwin", 150]]) {
    const env = setup({ options: { getPlatform: () => platform } });
    env.theme = themeWith(["reachClose"]);
    env.runtime.configure(MON); // balanced: 8000 * 1.95
    assert.equal(env.runtime.getRoamDelayMs(false, 8000), 15600);
    tickUntilBeat(env, 200000);
    assert.equal(env.sends.length, 0, "a walking mischief waits for the roam");
    assert.equal(env.runtime.getRoamDelayMs(false, 8000), 4000);
    const target = env.runtime.pickRoamTarget(ROAM_ARGS);
    assert.deepEqual(target, { x, y: 40, preferred: true, mischief: "reachClose" });
    assert.equal(env.runtime.getRoamDelayMs(false, 8000), 15600);
    env.runtime.noteWalkFinished({ preferred: true, mischief: "reachClose", reachedEdgeDistancePx: 0 });
    assert.equal(env.sends.length, 1);
    assert.equal(env.sends[0].file, "reachClose.svg");
  }
});

test("walking mischief targets the nearest wall, the bottom edge and the cursor", () => {
  const wall = setup();
  wall.theme = themeWith(["wallPushLeft", "wallPushRight"]);
  wall.runtime.configure(MON);
  tickUntilBeat(wall, 200000);
  const nearLeft = { ...ROAM_ARGS, bounds: { x: 300, y: 600, width: 100, height: 100 } };
  assert.deepEqual(wall.runtime.pickRoamTarget(nearLeft), { x: 0, y: 600, preferred: true, mischief: "wall", side: "left" });
  wall.runtime.noteWalkFinished({ preferred: true, mischief: "wall", reachedEdgeDistancePx: 0 });
  assert.equal(wall.sends[0].file, "wallPushLeft.svg");

  const edge = setup();
  edge.theme = themeWith(["sitEdge"]);
  edge.runtime.configure(MON);
  tickUntilBeat(edge, 200000);
  assert.deepEqual(edge.runtime.pickRoamTarget(nearLeft), { x: 300, y: 900, preferred: true, mischief: "sitEdge" });
  edge.runtime.noteWalkFinished({ preferred: true, mischief: "sitEdge", reachedEdgeDistancePx: 40 });
  assert.equal(edge.sends[0].file, "sitEdge.svg");
  runCommitting(edge, 20000);
  assert.ok(edge.sends.length > 1 && edge.sends.every((s) => s.file === "sitEdge.svg"));
  assert.equal(edge.restores, 1, "the sit loop ends at 15 s");

  const poke = setup();
  poke.theme = themeWith(["pokeLeft", "pokeRight"]);
  poke.runtime.configure({ ...MON, personality: "curious" }); // poke weight 1.2: always accepted
  const parked = { x: 1500, y: 300, petRect: { x: 950, y: 450, width: 100, height: 100 }, overPet: false };
  for (let t = 0; t < 21000; t += 250) {
    poke.clock.advance(250);
    poke.runtime.tick(parked);
  }
  assert.equal(poke.runtime.getRoamDelayMs(false, 8000), 4000);
  // Pet sits left of the cursor: stop half a pet before it, cursor on the right.
  assert.deepEqual(poke.runtime.pickRoamTarget(ROAM_ARGS), { x: 1350, y: 250, preferred: true, mischief: "poke" });
  poke.runtime.noteWalkFinished({ preferred: true, mischief: "poke", reachedEdgeDistancePx: 700 });
  assert.equal(poke.sends.length, 1);
  assert.equal(poke.sends[0].file, "pokeRight.svg");
});

test("poke follows its personality weight: shy pokes far less than curious", () => {
  const queued = (personality, randomValue) => {
    const env = setup();
    env.randomValue = randomValue;
    env.theme = themeWith(["pokeLeft", "pokeRight"]);
    env.runtime.configure({ ...MON, personality });
    const parked = { x: 1500, y: 300, petRect: { x: 950, y: 450, width: 100, height: 100 }, overPet: false };
    for (let t = 0; t < 21000; t += 250) {
      env.clock.advance(250);
      env.runtime.tick(parked);
    }
    const target = env.runtime.pickRoamTarget(ROAM_ARGS);
    return !!(target && target.mischief === "poke");
  };
  // A roll of 0.3 passes curious (1.2) and balanced (0.6) but not shy (0.2).
  assert.equal(queued("curious", 0.3), true);
  assert.equal(queued("balanced", 0.3), true);
  assert.equal(queued("shy", 0.3), false);
  assert.equal(queued("shy", 0.1), true, "shy still pokes, just rarely");
});

test("corner target clamped by fence skips the scene", () => {
  const env = setup();
  env.theme = themeWith(["reachClose"]);
  env.runtime.configure(MON);
  tickUntilBeat(env, 200000);
  assert.equal(env.runtime.pickRoamTarget(ROAM_ARGS).mischief, "reachClose");
  env.runtime.noteWalkFinished({ preferred: true, mischief: "reachClose", reachedEdgeDistancePx: 500 });
  assert.equal(env.sends.length, 0);
  assert.equal(env.runtime.getRoamDelayMs(false, 8000), 15600, "nothing pending afterwards");
});

// Roam's margin band (15%) as xMin..xMax, plus its edgeBounds (work area,
// whole window, narrowed by an active fence).
const BAND_ARGS = {
  ...ROAM_ARGS,
  xMin: 300, xMax: 1600, yMin: 150, yMax: 750,
  bounds: { x: 300, y: 600, width: 100, height: 100 },
  edgeBounds: { xMin: 0, xMax: 1900, yMin: 0, yMax: 900 },
};

test("edge mischief targets leave the margin band and play at the real edge", () => {
  const cases = [
    [["reachClose"], { x: 1750, y: 40 }, "reachClose.svg"],
    [["wallPushLeft", "wallPushRight"], { x: 0, y: 600 }, "wallPushLeft.svg"],
    [["sitEdge"], { x: 300, y: 900 }, "sitEdge.svg"],
  ];
  for (const [keys, spot, file] of cases) {
    const env = setup();
    env.theme = themeWith(keys);
    env.runtime.configure(MON);
    tickUntilBeat(env, 200000);
    const target = env.runtime.pickRoamTarget(BAND_ARGS);
    assert.deepEqual({ x: target.x, y: target.y }, spot, keys[0]);
    // Roam reports the gap of its final bounds: 0 at the real edge.
    env.runtime.noteWalkFinished({ preferred: true, mischief: target.mischief, reachedEdgeDistancePx: 0 });
    assert.equal(env.sends.length, 1, keys[0]);
    assert.equal(env.sends[0].file, file);
  }

  // Without edgeBounds (older roam) the band still clamps, as before.
  const old = setup();
  old.theme = themeWith(["reachClose"]);
  old.runtime.configure(MON);
  tickUntilBeat(old, 200000);
  const { edgeBounds, ...bandOnly } = BAND_ARGS;
  assert.ok(edgeBounds);
  assert.deepEqual(old.runtime.pickRoamTarget(bandOnly), { x: 1600, y: 150, preferred: true, mischief: "reachClose" });
});

test("edge mischief inside a fence stays in the fence and skips the scene", () => {
  const env = setup();
  env.theme = themeWith(["reachClose"]);
  env.runtime.configure(MON);
  tickUntilBeat(env, 200000);
  const fenced = { ...BAND_ARGS, edgeBounds: { xMin: 500, xMax: 1400, yMin: 250, yMax: 650 } };
  const target = env.runtime.pickRoamTarget(fenced);
  assert.deepEqual(target, { x: 1400, y: 250, preferred: true, mischief: "reachClose" });
  // Final gap: max(top 250, right 2000 - 1500) = 500 > petWidth 100.
  env.runtime.noteWalkFinished({ preferred: true, mischief: "reachClose", reachedEdgeDistancePx: 500 });
  assert.equal(env.sends.length, 0);
});

test("poke and normal targets ignore edgeBounds", () => {
  const poke = setup();
  poke.theme = themeWith(["pokeLeft", "pokeRight"]);
  poke.runtime.configure({ ...MON, personality: "curious" }); // poke weight 1.2: always accepted
  // Cursor parked at the far top right: the poke goal sits outside the band.
  const parked = { x: 1990, y: 5, petRect: { x: 300, y: 600, width: 100, height: 100 }, overPet: false };
  for (let t = 0; t < 21000; t += 250) {
    poke.clock.advance(250);
    poke.runtime.tick(parked);
  }
  const target = poke.runtime.pickRoamTarget(BAND_ARGS);
  assert.equal(target.mischief, "poke");
  assert.deepEqual({ x: target.x, y: target.y }, { x: 1600, y: 150 });

  const plain = setup();
  plain.runtime.configure(MON);
  plain.randomValue = 0.1; // explore: a normal (non-preferred) target
  let checked = 0;
  for (let i = 0; i < 20; i++) {
    const t = plain.runtime.pickRoamTarget(BAND_ARGS);
    if (!t) continue;
    checked += 1;
    assert.ok(t.x >= 300 && t.x <= 1600 && t.y >= 150 && t.y <= 750, JSON.stringify(t));
  }
  assert.ok(checked > 0, "at least one normal target was checked");
});

// ---- polish: art-anchored edge mimes (clawd layout, 100 px pet) ----
// px offset of viewBox (u, v) in a 100x100 window: x = -15.25 + (u + 15) * 2.9,
// y = -26.8 + (v + 25) * 2.9.
function geoTheme(keys) {
  return {
    ...themeWith(keys),
    viewBox: { x: -15, y: -25, width: 45, height: 45 },
    layout: {
      contentBox: { x: -4, y: -3, width: 23, height: 20 },
      marginBox: { x: -8, y: -7, width: 30, height: 24 },
      centerX: 7.5, centerXRatio: 0.5, baselineY: 17, visibleHeightRatio: 0.58, baselineBottomRatio: 0.05,
    },
  };
}
const approx = (actual, expected, label) => {
  assert.ok(actual && Math.abs(actual.x - expected.x) < 0.01 && Math.abs(actual.y - expected.y) < 0.01,
    `${label}: ${JSON.stringify(actual)} vs ${JSON.stringify(expected)}`);
};

function edgeWalk(keys, { platform = "linux", args = BAND_ARGS, randomAtPick } = {}) {
  const env = setup({ options: { getPlatform: () => platform } });
  env.theme = geoTheme(keys);
  env.runtime.configure(MON);
  tickUntilBeat(env, 200000);
  if (randomAtPick !== undefined) env.randomValue = randomAtPick;
  return { env, target: env.runtime.pickRoamTarget(args) };
}

test("reach-close parks the hand tip under the titlebar near the close corner", () => {
  const linux = edgeWalk(["reachClose", "reachCloseLeft"]);
  approx(linux.target, { x: 2000 - 20 - 74.65, y: 48 - 19.6 }, "linux");
  assert.equal(linux.target.mischief, "reachClose");
  approx(linux.target.spot, linux.target, "spot");
  assert.ok(Math.abs(linux.target.overhang.right - 5.35) < 0.01 && linux.target.overhang.left === 0);
  linux.env.runtime.noteWalkFinished({ preferred: true, mischief: "reachClose", reachedEdgeDistancePx: 0 });
  assert.equal(linux.env.sends[0].file, "reachClose.svg");

  for (const [keys, file] of [[["reachClose", "reachCloseLeft"], "reachCloseLeft.svg"], [["reachClose"], "reachClose.svg"]]) {
    const mac = edgeWalk(keys, { platform: "darwin" });
    // Mirrored tip (u -1): x = 20 - 25.35.
    approx(mac.target, { x: 20 - 25.35, y: 28.4 }, `darwin ${keys}`);
    assert.ok(Math.abs(mac.target.overhang.left - 5.35) < 0.01);
    mac.env.runtime.noteWalkFinished({ preferred: true, mischief: "reachClose", reachedEdgeDistancePx: 2 });
    assert.equal(mac.env.sends[0].file, file);
  }
});

test("wall walks plan push or peek and put its hands or edge on the wall", () => {
  const nearLeft = { ...BAND_ARGS, bounds: { x: 300, y: 600, width: 100, height: 100 } };
  const nearRight = { ...BAND_ARGS, bounds: { x: 1600, y: 200, width: 100, height: 100 } };
  const keys = ["wallPushLeft", "wallPushRight", "wallPeekLeft", "wallPeekRight"];
  const push = edgeWalk(keys, { args: nearLeft, randomAtPick: 0.1 });
  approx(push.target, { x: -21, y: 600 }, "push left");
  assert.equal(push.target.side, "left");
  push.env.randomValue = 0.99; // the variant is fixed at planning, not at arrival
  push.env.runtime.noteWalkFinished({ preferred: true, mischief: "wall", reachedEdgeDistancePx: 0 });
  assert.equal(push.env.sends[0].file, "wallPushLeft.svg");

  const peek = edgeWalk(keys, { args: nearLeft, randomAtPick: 0.99 });
  approx(peek.target, { x: -25.002, y: 600 }, "peek left");
  peek.env.runtime.noteWalkFinished({ preferred: true, mischief: "wall", reachedEdgeDistancePx: 0 });
  assert.equal(peek.env.sends[0].file, "wallPeekLeft.svg");

  const right = edgeWalk(keys, { args: nearRight, randomAtPick: 0.1 });
  approx(right.target, { x: 2000 - 79, y: 200 }, "push right");
  assert.ok(Math.abs(right.target.overhang.right - 21) < 0.01);

  // Too far from the planned spot (fence, clamp): skipped.
  const far = edgeWalk(keys, { args: nearLeft, randomAtPick: 0.1 });
  far.env.runtime.noteWalkFinished({ preferred: true, mischief: "wall", reachedEdgeDistancePx: 10 });
  assert.equal(far.env.sends.length, 0);
});

test("sit-edge puts the ledge on the work-area bottom, legs over the taskbar", () => {
  const nearLeft = { ...BAND_ARGS, bounds: { x: 300, y: 600, width: 100, height: 100 } };
  const edge = edgeWalk(["sitEdge"], { args: nearLeft });
  approx(edge.target, { x: 300, y: 1000 - 89.2 }, "sitEdge");
  assert.ok(Math.abs(edge.target.overhang.bottom - 10.8) < 0.01);
  edge.env.runtime.noteWalkFinished({ preferred: true, mischief: "sitEdge", reachedEdgeDistancePx: 0 });
  assert.equal(edge.env.sends[0].file, "sitEdge.svg");
});

test("an active fence drops the overhang and the spot is judged on arrival", () => {
  const nearLeft = { ...BAND_ARGS, bounds: { x: 300, y: 600, width: 100, height: 100 }, fence: { left: 0, top: 0, right: 2000, bottom: 1000 } };
  const fenced = edgeWalk(["sitEdge"], { args: nearLeft });
  assert.deepEqual({ x: fenced.target.x, y: fenced.target.y }, { x: 300, y: 900 });
  assert.equal(fenced.target.overhang, undefined);
  fenced.env.runtime.noteWalkFinished({ preferred: true, mischief: "sitEdge", reachedEdgeDistancePx: 10.8 });
  assert.equal(fenced.env.sends.length, 0);
});

function parkCursor(env, cursor, petRect = { x: 950, y: 450, width: 100, height: 100 }) {
  for (let t = 0; t < 21000; t += 250) {
    env.clock.advance(250);
    env.runtime.tick({ ...cursor, petRect, overPet: false });
  }
}

test("poke puts the fingertip on the parked cursor", () => {
  const env = setup();
  env.theme = geoTheme(["pokeLeft", "pokeRight"]);
  env.runtime.configure({ ...MON, personality: "curious" });
  parkCursor(env, { x: 1500, y: 300 });
  const target = env.runtime.pickRoamTarget(BAND_ARGS);
  // Pet left of the cursor: pokeRight, fingertip u 20.5 -> (87.7, 74.7).
  approx(target, { x: 1500 - 87.7, y: 300 - 74.7 }, "poke right");
  assert.equal(target.mischief, "poke");
  env.runtime.noteWalkFinished({ preferred: true, mischief: "poke", reachedEdgeDistancePx: 6 });
  assert.equal(env.sends.length, 0, "fingertip more than 0.05 W off: skipped");

  const ok = setup();
  ok.theme = geoTheme(["pokeLeft", "pokeRight"]);
  ok.runtime.configure({ ...MON, personality: "curious" });
  parkCursor(ok, { x: 400, y: 600 });
  const left = ok.runtime.pickRoamTarget({ ...BAND_ARGS, bounds: { x: 950, y: 450, width: 100, height: 100 } });
  approx(left, { x: 400 - 12.3, y: 600 - 74.7 }, "poke left");
  ok.runtime.noteWalkFinished({ preferred: true, mischief: "poke", reachedEdgeDistancePx: 4 });
  assert.equal(ok.sends[0].file, "pokeLeft.svg");
});

test("poke skips (and spends its cooldown) when the screen clamp would move the fingertip", () => {
  // Too high: the window would sit above the visual top limit (74.7 - 25.4 px).
  // Too low: the window would hang below the visual bottom limit (5 px).
  // (Sideways the fingertip never needs more than the 0.25 W side limit.)
  for (const cursor of [{ x: 1500, y: 40 }, { x: 1500, y: 990 }]) {
    const env = setup();
    env.theme = geoTheme(["pokeLeft", "pokeRight"]);
    env.runtime.configure({ ...MON, personality: "curious" });
    parkCursor(env, cursor);
    assert.equal(env.runtime.getRoamDelayMs(false, 8000), 4000, "the poke walk was queued");
    const target = env.runtime.pickRoamTarget(BAND_ARGS);
    assert.ok(!target || target.mischief !== "poke", JSON.stringify(cursor));
    parkCursor(env, { x: cursor.x + 1, y: 500 });
    const again = env.runtime.pickRoamTarget(BAND_ARGS);
    assert.ok(!again || again.mischief !== "poke", "on cooldown");
  }
});

test("welcome needs a long sleep", () => {
  for (const [awayMs, queued] of [[599999, false], [600000, true], [undefined, false]]) {
    const env = setup();
    env.theme = themeWith(["welcome"]);
    env.runtime.configure(MON);
    env.runtime.noteIdleEntered({ from: "sleep", awayMs });
    for (let t = 0; t < 2000; t += 250) {
      env.clock.advance(250);
      env.runtime.tick(null);
    }
    const welcomed = env.sends.some((s) => s.file === "welcome.svg");
    assert.equal(welcomed, queued, String(awayMs));
  }
});

test("a fenced wall walk is judged on the side it proposed", () => {
  const env = setup();
  env.theme = themeWith(["wallPushLeft", "wallPushRight"]);
  env.runtime.configure(MON);
  tickUntilBeat(env, 200000);
  // Pet near the left wall, fence on the right half of the work area.
  const fenced = { ...BAND_ARGS, edgeBounds: { xMin: 1200, xMax: 1800, yMin: 0, yMax: 900 } };
  const target = env.runtime.pickRoamTarget(fenced);
  assert.deepEqual(target, { x: 1200, y: 600, preferred: true, mischief: "wall", side: "left" });
  // Roam measures the left gap (1200), not the nearer right one: no push.
  env.runtime.noteWalkFinished({ preferred: true, mischief: "wall", reachedEdgeDistancePx: 1200 });
  assert.equal(env.sends.length, 0);
});

test("discarded preferred target clears the pending walk", () => {
  const env = setup();
  env.theme = themeWith(["reachClose"]);
  env.runtime.configure(MON);
  tickUntilBeat(env, 200000);
  assert.equal(env.runtime.getRoamDelayMs(false, 8000), 4000);
  env.runtime.onPreferredTargetDiscarded();
  assert.equal(env.runtime.getRoamDelayMs(false, 8000), 15600);

  const walked = setup();
  walked.theme = themeWith(["reachClose"]);
  walked.runtime.configure(MON);
  tickUntilBeat(walked, 200000);
  assert.equal(walked.runtime.pickRoamTarget(ROAM_ARGS).mischief, "reachClose");
  walked.runtime.onPreferredTargetDiscarded();
  walked.runtime.noteWalkFinished({ preferred: true, mischief: "reachClose", reachedEdgeDistancePx: 0 });
  assert.equal(walked.sends.length, 0);
});

test("stay-put mode only allows reactive mischief", () => {
  const env = setup();
  env.mode = "none";
  env.theme = themeWith(MISCHIEF_KEYS);
  env.runtime.configure({ ...MON, personality: "playful" });
  env.runtime.noteIdleEntered({ from: "sleep", awayMs: 9e6 });
  for (let i = 0; i < 3600; i += 1) {
    env.clock.advance(1000);
    env.runtime.tick();
  }
  // Parked far cursor: no poke walk in stay-put.
  tickWithCursor(env, sample(1500, 1200), 30000);
  assert.equal(env.sends.length, 0);
  assert.equal(env.runtime.chooseIdleActivity({ theme: env.theme }), null);
  // Reactive: lurking cursor pounces.
  tickWithCursor(env, sample(700, 550), 3000);
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].file, "pounceRight.svg");
  env.mode = "roam";
  assert.equal(env.runtime.getRoamDelayMs(false, 8000), 12000, "no poke walk was queued");
});

test("activities mode only picks single-part mischief", () => {
  const env = setup({ options: { getHour: () => 7 } });
  env.mode = "activities";
  env.theme = themeWith(["fakeNap", "boo", "sitEdge", "reachClose", "wallPushLeft", "coffee"]);
  env.runtime.configure({ ...MON, personality: "playful" });
  assert.deepEqual(env.runtime.chooseIdleActivity({ theme: env.theme }), { file: "coffee.svg", durationMs: 3500 });
  for (let i = 0; i < 50; i += 1) {
    env.clock.advance(60000);
    const choice = env.runtime.chooseIdleActivity({ theme: env.theme });
    assert.ok(!choice || !choice.file || choice.file === "coffee.svg", JSON.stringify(choice));
  }
  assert.equal(env.sends.length, 0, "the chooser never plays by itself");

  const toy = setup();
  toy.mode = "activities";
  toy.theme = themeWith(["fakeNap", "toyYoyo"]);
  toy.runtime.configure({ ...MON, personality: "playful" });
  assert.deepEqual(toy.runtime.chooseIdleActivity({ theme: toy.theme }), { file: "toyYoyo.svg", durationMs: 3500 });
});

test("dispose mid-scene clears all timers", () => {
  const env = setup();
  env.mode = "none";
  env.theme = themeWith(MISCHIEF_KEYS);
  env.runtime.configure(MON);
  env.runtime.handleGesture("hover-dwell");
  env.commitLast();
  assert.equal(env.clock.pendingTimers, 1);
  env.runtime.dispose();
  assert.equal(env.clock.pendingTimers, 0);
  env.clock.advance(20000);
  env.runtime.tick(sample(700, 550));
  env.runtime.handleGesture("hover-move");
  assert.equal(env.sends.length, 1);
  assert.equal(env.restores, 0);
  assert.equal(env.runtime.isAnimating(), false);
});

test("turning mischief off mid-scene restores idle and drops pending work", () => {
  const env = setup();
  env.theme = themeWith(["sitEdge", "welcome"]);
  env.runtime.configure(MON);
  tickUntilBeat(env, 200000);
  env.runtime.pickRoamTarget(ROAM_ARGS);
  env.runtime.noteWalkFinished({ preferred: true, mischief: "sitEdge", reachedEdgeDistancePx: 0 });
  env.commitLast();
  env.runtime.noteIdleEntered({ from: "sleep", awayMs: 9e6 });
  env.runtime.configure({ ...MON, mischief: false });
  assert.equal(env.restores, 1);
  assert.equal(env.clock.pendingTimers, 0);
  env.clock.advance(1000);
  env.runtime.tick();
  assert.equal(env.sends.length, 1, "queued welcome was dropped");
});

test("a pet already at the bottom edge sits in place once and is not re-picked", () => {
  const env = setup();
  env.theme = themeWith(["sitEdge"]);
  env.runtime.configure(MON);
  tickUntilBeat(env, 200000);
  const atBottom = { ...ROAM_ARGS, bounds: { x: 950, y: 900, width: 100, height: 100 } };
  assert.equal(env.runtime.pickRoamTarget(atBottom).mischief, "sitEdge");
  env.runtime.onPreferredTargetDiscarded(); // roam: already there (< minDist)
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].file, "sitEdge.svg");
  runCommitting(env, 20000);
  const sends = env.sends.length;
  // One return walk back into the band, then nothing more.
  assert.equal(env.runtime.getRoamDelayMs(false, 8000), 4000);
  assert.equal(env.runtime.pickRoamTarget(atBottom), null);
  for (let i = 0; i < 500; i += 1) {
    env.clock.advance(1000);
    env.runtime.tick();
    assert.equal(env.runtime.getRoamDelayMs(false, 8000), 15600, "sitEdge is not picked again");
  }
  assert.equal(env.sends.length, sends);
});

test("a discarded walking mischief far from its edge spends its cooldown", () => {
  const env = setup();
  env.theme = themeWith(["reachClose"]);
  env.runtime.configure(MON);
  tickUntilBeat(env, 200000);
  assert.equal(env.runtime.pickRoamTarget(ROAM_ARGS).mischief, "reachClose");
  env.runtime.onPreferredTargetDiscarded();
  assert.equal(env.sends.length, 0);
  for (let i = 0; i < 900; i += 1) {
    env.clock.advance(1000);
    env.runtime.tick();
    assert.equal(env.runtime.getRoamDelayMs(false, 8000), 15600, "no repeat while on cooldown");
  }
  assert.equal(env.sends.length, 0);
});

test("an expired pending walk spends its cooldown", () => {
  const env = setup();
  env.theme = themeWith(["reachClose"]);
  env.runtime.configure(MON);
  tickUntilBeat(env, 200000);
  assert.equal(env.runtime.getRoamDelayMs(false, 8000), 4000);
  // The roam never asks for a target: dropped after 120 s.
  for (let i = 0; i < 121; i += 1) {
    env.clock.advance(1000);
    env.runtime.tick();
  }
  for (let i = 0; i < 900; i += 1) {
    env.clock.advance(1000);
    env.runtime.tick();
    assert.equal(env.runtime.getRoamDelayMs(false, 8000), 15600, "not re-picked after expiry");
  }
});

test("reachClose stops inset from the corner, never over the window controls", () => {
  const { walkEdgeDistance } = require("../src/companion-scenes");
  for (const platform of ["linux", "win32", "darwin"]) {
    const env = setup({ options: { getPlatform: () => platform } });
    env.theme = themeWith(["reachClose"]);
    env.runtime.configure(MON);
    tickUntilBeat(env, 200000);
    const target = env.runtime.pickRoamTarget(BAND_ARGS);
    const area = BAND_ARGS.workArea;
    const sideGap = platform === "darwin" ? target.x - area.x : area.x + area.width - (target.x + 100);
    assert.ok(sideGap >= 150, `${platform}: ${sideGap} px from the corner side`);
    assert.ok(target.y - area.y >= 40, `${platform}: ${target.y - area.y} px below the top`);
    // Arrival is measured against the inset spot: there it plays, in the corner it does not.
    const walk = { id: "reachClose" };
    const at = (x, y) => walkEdgeDistance(walk, { area, bounds: { x, y, width: 100, height: 100 }, platform });
    assert.equal(at(target.x, target.y), 0, platform);
    const cornerX = platform === "darwin" ? 0 : 1900;
    assert.ok(at(cornerX, 0) > 100, `${platform}: the bare corner is not an arrival`);
  }
});

// Plays one edge scene to its end through a walk (or kills it), then returns the env.
function playEdgeScene(keys, kill = false) {
  const env = setup();
  env.theme = themeWith(keys);
  env.runtime.configure(MON);
  tickUntilBeat(env, 200000);
  const target = env.runtime.pickRoamTarget(BAND_ARGS);
  assert.ok(target && target.mischief, keys[0]);
  env.runtime.noteWalkFinished({ preferred: true, mischief: target.mischief, reachedEdgeDistancePx: 0 });
  assert.equal(env.sends.length, 1, keys[0]);
  env.commitLast();
  if (kill) {
    env.state = "working";
    env.runtime.tick();
    env.state = "idle";
  } else {
    runCommitting(env, 20000);
  }
  assert.equal(env.runtime.isAnimating(), false, keys[0]);
  return env;
}

test("after an edge scene the pet walks back into the band once", () => {
  for (const kill of [false, true]) {
    for (const keys of [["reachClose"], ["wallPushLeft", "wallPushRight"], ["sitEdge"], ["fetchExitLeft", "fetchDuckLeft"]]) {
      const label = `${keys[0]}${kill ? " (killed)" : ""}`;
      const env = playEdgeScene(keys, kill);
      env.randomValue = 0.1; // would explore a grid cell without the return walk
      assert.equal(env.runtime.getRoamDelayMs(false, 8000), 4000, label);
      assert.equal(env.runtime.getRoamDelayMs(false, 8000), 4000, `${label}: until the walk is asked`);
      assert.equal(env.runtime.pickRoamTarget(BAND_ARGS), null, `${label}: roam picks a band target`);
      // Cleared after one walk.
      assert.ok(env.runtime.getRoamDelayMs(false, 8000) > 4000, label);
      const next = env.runtime.pickRoamTarget(BAND_ARGS);
      assert.ok(next && next.preferred === false, `${label}: normal explore again`);
    }
  }
});

test("the return walk is dropped on disable, reset, mischief off and mode change", () => {
  const changes = [
    (env) => env.runtime.configure({ ...MON, enabled: false }),
    (env) => env.runtime.reset(),
    (env) => env.runtime.configure({ ...MON, mischief: false }),
    (env) => env.runtime.configure({ ...MON, autonomy: false }),
    (env) => { env.mode = "activities"; env.runtime.tick(); },
  ];
  changes.forEach((change, i) => {
    const env = playEdgeScene(["sitEdge"]);
    change(env);
    env.runtime.configure(MON);
    env.mode = "roam";
    assert.notEqual(env.runtime.getRoamDelayMs(false, 8000), 4000, `change ${i}`);
  });
});

// ---- polish: roam walk variants (Rulings P5/P6) ----

function walkEnv({ personality = "balanced", energy = 70, contentment = 55, keys = ["walkBouncy", "walkTired", "walkCurious"], cfg = {} } = {}) {
  const loaded = {
    state: { mood: { energy, contentment, familiarity: 0 }, label: "neutral", streak: null, lastAdvanceAt: null, lastInteractionAt: null },
    restSpot: null,
  };
  const env = setup({ loaded });
  env.theme = themeWith([...ALL_KEYS, ...keys]);
  env.runtime.configure({ ...ON, personality, ...cfg });
  return env;
}

test("walk variants: tired when low on energy, bouncy for playful or content pets, curious for curious", () => {
  const cases = [
    [{ energy: 20 }, 0.59, "walkTired.svg"],
    [{ energy: 20 }, 0.61, null],
    [{ energy: 20, personality: "playful" }, 0.61, null, "a tired pet does not bounce"],
    [{ personality: "playful" }, 0.39, "walkBouncy.svg"],
    [{ personality: "playful" }, 0.41, null],
    [{ contentment: 80 }, 0.24, "walkBouncy.svg"],
    [{ contentment: 80 }, 0.26, null],
    [{ contentment: 60 }, 0.01, null],
    [{ personality: "curious" }, 0.34, "walkCurious.svg"],
    [{ personality: "curious" }, 0.36, null],
    [{ personality: "calm" }, 0.01, null],
    [{ energy: 20, keys: ["walkBouncy"] }, 0.01, null, "missing art: original walk"],
    [{ personality: "playful", keys: [] }, 0.01, null],
    [{ personality: "playful", cfg: { enabled: false } }, 0.01, null, "feature off"],
  ];
  for (const [opts, roll, file, label] of cases) {
    const env = walkEnv(opts);
    env.randomValue = roll;
    assert.equal(env.runtime.pickWalkVisual(), file, label || `${JSON.stringify(opts)} @ ${roll}`);
  }
});

test("walk variants never consume randomness without their art or with the feature off", () => {
  for (const [opts] of [[{ keys: [] }], [{ personality: "playful", cfg: { enabled: false } }], [{ energy: 20, keys: ["walkCurious"] }]]) {
    let rolls = 0;
    const env = walkEnv(opts);
    const rt = createCompanionRuntime({
      getTheme: () => env.theme,
      random: () => { rolls += 1; return 0.01; },
      store: fakeStore(),
    });
    rt.configure({ ...ON, memory: false, ...(opts.cfg || {}) });
    rt.pickWalkVisual();
    assert.equal(rolls, 0, JSON.stringify(opts));
  }
});

// ---- polish: dreamy sleep (twitching legs) ----

test("sleep uses the twitch variant ~35% when companion enabled", () => {
  for (const [roll, file] of [[0, "sleepTwitch.svg"], [0.34, "sleepTwitch.svg"], [0.35, null], [0.9, null]]) {
    const env = setup();
    env.theme = themeWith([...ALL_KEYS, "sleepTwitch"]);
    env.runtime.configure({ ...ON });
    env.randomValue = roll;
    assert.equal(env.runtime.pickSleepVisual(), file, `roll ${roll}`);
  }
  // Mood and personality do not change the chance.
  for (const personality of ["calm", "playful", "curious"]) {
    const env = walkEnv({ personality, energy: 10, contentment: 90, keys: ["sleepTwitch"] });
    env.randomValue = 0.34;
    assert.equal(env.runtime.pickSleepVisual(), "sleepTwitch.svg", personality);
  }
  // Over many sleeps the injected random decides about 35% of them.
  let seed = 12345;
  const rt = createCompanionRuntime({
    getTheme: () => themeWith([...ALL_KEYS, "sleepTwitch"]),
    random: () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; },
    store: fakeStore(),
  });
  rt.configure({ ...ON, memory: false });
  let twitches = 0;
  for (let n = 0; n < 1000; n += 1) if (rt.pickSleepVisual()) twitches += 1;
  assert.ok(twitches > 300 && twitches < 400, `twitches ${twitches}`);
});

test("feature off never overrides sleep", () => {
  let rolls = 0;
  const rt = createCompanionRuntime({
    getTheme: () => themeWith([...ALL_KEYS, "sleepTwitch"]),
    random: () => { rolls += 1; return 0; },
    store: fakeStore(),
  });
  assert.equal(rt.pickSleepVisual(), null, "never configured");
  rt.configure({ ...ON, memory: false, enabled: false });
  assert.equal(rt.pickSleepVisual(), null, "disabled");
  rt.configure({ ...ON, memory: false });
  rt.dispose();
  assert.equal(rt.pickSleepVisual(), null, "disposed");
  assert.equal(rolls, 0);
});

test("missing theme key falls back to original", () => {
  let rolls = 0;
  for (const theme of [themeWith(ALL_KEYS), null, { states: {} }]) {
    const rt = createCompanionRuntime({
      getTheme: () => theme,
      random: () => { rolls += 1; return 0; },
      store: fakeStore(),
    });
    rt.configure({ ...ON, memory: false });
    assert.equal(rt.pickSleepVisual(), null);
  }
  assert.equal(rolls, 0, "no roll without the art");
});

// ---- polish: dreamy sleep in the collapse sleep ----

const SLEEP_KEYS = [...ALL_KEYS, "sleepTwitch", "collapseSleepTwitch"];

function countingRuntime(theme, value = () => 0) {
  const counter = { rolls: 0 };
  const rt = createCompanionRuntime({
    getTheme: () => theme,
    random: () => { counter.rolls += 1; return value(); },
    store: fakeStore(),
  });
  return { rt, counter };
}

test("collapsing uses the twitch variant ~35% when companion enabled", () => {
  for (const [roll, file] of [[0, "collapseSleepTwitch.svg"], [0.34, "collapseSleepTwitch.svg"], [0.35, null], [0.9, null]]) {
    const env = setup();
    env.theme = themeWith(SLEEP_KEYS);
    env.runtime.configure({ ...ON });
    env.randomValue = roll;
    assert.equal(env.runtime.pickSleepVisual("collapsing"), file, `roll ${roll}`);
  }
  let seed = 54321;
  const rt = createCompanionRuntime({
    getTheme: () => themeWith(SLEEP_KEYS),
    random: () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; },
    store: fakeStore(),
  });
  rt.configure({ ...ON, memory: false });
  let twitches = 0;
  for (let n = 0; n < 1000; n += 1) if (rt.pickSleepVisual("collapsing")) twitches += 1;
  assert.ok(twitches > 300 && twitches < 400, `twitches ${twitches}`);
});

test("one roll per sleep episode across collapsing→sleeping", () => {
  // Hit: the collapse twitches and the sleep after it keeps twitching, no new roll.
  let hitNext = 0;
  const hit = countingRuntime(themeWith(SLEEP_KEYS), () => hitNext);
  hit.rt.configure({ ...ON, memory: false });
  assert.equal(hit.rt.pickSleepVisual("collapsing"), "collapseSleepTwitch.svg");
  hitNext = 0.9; // a fresh roll would miss now
  assert.equal(hit.rt.pickSleepVisual("sleeping", { fromCollapse: true }), "sleepTwitch.svg", "no second chance roll");
  // Miss: the sleep after a plain collapse stays plain even with a winning roll.
  let next = 0.9;
  const miss = countingRuntime(themeWith(SLEEP_KEYS), () => next);
  miss.rt.configure({ ...ON, memory: false });
  assert.equal(miss.rt.pickSleepVisual("collapsing"), null);
  next = 0;
  const rollsAfterMiss = miss.counter.rolls;
  assert.equal(miss.rt.pickSleepVisual("sleeping", { fromCollapse: true }), null);
  assert.equal(miss.counter.rolls, rollsAfterMiss, "the miss is kept, not re-rolled");
  // The episode is used once: a later direct sleep rolls on its own.
  assert.equal(miss.rt.pickSleepVisual("sleeping", { fromCollapse: true }), "sleepTwitch.svg");
  assert.equal(miss.rt.pickSleepVisual("sleeping"), "sleepTwitch.svg");
  // A plain sleep (not from a collapse) ignores an earlier collapse decision.
  next = 0;
  assert.equal(miss.rt.pickSleepVisual("collapsing"), "collapseSleepTwitch.svg");
  next = 0.9;
  assert.equal(miss.rt.pickSleepVisual("sleeping"), null);
});

test("feature off never overrides collapsing", () => {
  const { rt, counter } = countingRuntime(themeWith(SLEEP_KEYS));
  assert.equal(rt.pickSleepVisual("collapsing"), null, "never configured");
  rt.configure({ ...ON, memory: false, enabled: false });
  assert.equal(rt.pickSleepVisual("collapsing"), null, "disabled");
  assert.equal(rt.pickSleepVisual("sleeping", { fromCollapse: true }), null, "disabled sleep after collapse");
  rt.configure({ ...ON, memory: false });
  rt.dispose();
  assert.equal(rt.pickSleepVisual("collapsing"), null, "disposed");
  assert.equal(counter.rolls, 0);
});

test("missing key falls back", () => {
  // No collapse art: the collapse stays original without a roll, and the
  // sleep after it still gets its own roll.
  const only = countingRuntime(themeWith([...ALL_KEYS, "sleepTwitch"]));
  only.rt.configure({ ...ON, memory: false });
  assert.equal(only.rt.pickSleepVisual("collapsing"), null);
  assert.equal(only.counter.rolls, 0, "no roll without the collapse art");
  assert.equal(only.rt.pickSleepVisual("sleeping", { fromCollapse: true }), "sleepTwitch.svg");
  // Collapse art but no sleeping art: a hit collapse falls back to the
  // original sleeping visual afterwards.
  const noSleep = countingRuntime(themeWith([...ALL_KEYS, "collapseSleepTwitch"]));
  noSleep.rt.configure({ ...ON, memory: false });
  assert.equal(noSleep.rt.pickSleepVisual("collapsing"), "collapseSleepTwitch.svg");
  assert.equal(noSleep.rt.pickSleepVisual("sleeping", { fromCollapse: true }), null);
  for (const theme of [themeWith(ALL_KEYS), null, { states: {} }]) {
    const none = countingRuntime(theme);
    none.rt.configure({ ...ON, memory: false });
    assert.equal(none.rt.pickSleepVisual("collapsing"), null);
    assert.equal(none.counter.rolls, 0);
  }
});

// ---- polish: roam waits for companion visuals (item 10) ----

test("holdsRoam covers the send, the playback and a 1.5 s breather afterwards", () => {
  const env = setup();
  env.mode = "none";
  env.theme = themeWith([...ALL_KEYS]);
  env.runtime.configure({ ...ON, personality: "playful" });
  assert.equal(env.runtime.holdsRoam(), false);
  env.runtime.handleGesture("hover-dwell"); // greet
  assert.equal(env.sends.length, 1);
  assert.equal(env.runtime.holdsRoam(), true, "uncommitted send");
  env.commitLast();
  env.clock.advance(2000);
  assert.equal(env.runtime.holdsRoam(), true, "playing");
  env.clock.advance(1500); // greet ends at 3500 (beat clamp)
  assert.equal(env.runtime.isAnimating(), false);
  assert.equal(env.runtime.holdsRoam(), true, "breather");
  env.clock.advance(1499);
  assert.equal(env.runtime.holdsRoam(), true);
  env.clock.advance(1);
  assert.equal(env.runtime.holdsRoam(), false);
  assert.equal(env.clock.pendingTimers, 0, "the breather needs no timer");

  // An abandoned send (not committed) also breathes.
  env.clock.advance(60000);
  env.runtime.handleGesture("hover-dwell");
  const last = env.sends[env.sends.length - 1];
  last.opts.onLogicalSettlement({ status: "dropped" });
  assert.equal(env.runtime.isAnimating(), false);
  assert.equal(env.runtime.holdsRoam(), true);
  env.clock.advance(1500);
  assert.equal(env.runtime.holdsRoam(), false);

  // Feature off: never holds.
  env.runtime.configure({ ...ON, enabled: false });
  assert.equal(env.runtime.holdsRoam(), false);
});

test("holdsRoam covers a petting session without a visual", () => {
  const env = setup();
  env.gate = false; // petting registers but cannot paint
  env.runtime.configure(ON);
  env.runtime.handleGesture("pet-start");
  assert.equal(env.sends.length, 0);
  assert.equal(env.runtime.holdsRoam(), true);
  env.runtime.handleGesture("pet-end");
  assert.equal(env.runtime.holdsRoam(), true, "breather after the session");
  env.clock.advance(1500);
  assert.equal(env.runtime.holdsRoam(), false);
});

test("holdsRoam stays true across scene parts and event switches", () => {
  const env = setup();
  env.mode = "none";
  env.theme = themeWith([...ALL_KEYS, ...MISCHIEF_KEYS]);
  env.runtime.configure(MON);
  env.runtime.handleGesture("hover-dwell"); // catch
  const seen = [];
  const watch = () => seen.push(env.runtime.holdsRoam());
  watch();
  env.commitLast();
  env.clock.advance(500);
  env.runtime.handleGesture("hover-move"); // catch -> catchMiss, same tick
  watch();
  env.commitLast();
  for (let t = 0; t < 3000; t += 100) { env.clock.advance(100); watch(); }
  assert.ok(seen.every(Boolean), JSON.stringify(seen));

  // Fake nap loops part after part, then boo: never a gap.
  const nap = setup();
  nap.theme = themeWith(["fakeNap", "boo"]);
  nap.runtime.configure({ ...MON, personality: "playful" });
  tickUntilBeat(nap);
  const gaps = [];
  for (let t = 0; t < 12000; t += 250) {
    if (nap.sends.length && !nap.sends[nap.sends.length - 1].c) {
      nap.sends[nap.sends.length - 1].c = true;
      nap.commitLast();
    }
    nap.clock.advance(250);
    if (!nap.runtime.holdsRoam()) gaps.push(t);
  }
  assert.ok(nap.sends.length > 2, "the nap looped");
  assert.deepEqual(gaps, []);
});

test("holdsRoam covers the welcome queue and an arrival scene", () => {
  const env = setup();
  env.theme = themeWith(["welcome"]);
  env.runtime.configure(MON);
  env.gate = false;
  env.runtime.noteIdleEntered({ from: "sleep", awayMs: 9e6 });
  assert.equal(env.runtime.holdsRoam(), true, "welcome waits for the gate");
  env.clock.advance(61000);
  env.runtime.tick(null); // the queue expires
  assert.equal(env.runtime.holdsRoam(), false);

  const edge = setup();
  edge.theme = themeWith(["sitEdge"]);
  edge.runtime.configure(MON);
  tickUntilBeat(edge, 200000);
  const target = edge.runtime.pickRoamTarget(BAND_ARGS);
  edge.runtime.noteWalkFinished({ preferred: true, mischief: target.mischief, reachedEdgeDistancePx: 0 });
  assert.equal(edge.sends.length, 1);
  assert.equal(edge.runtime.holdsRoam(), true, "the arrival scene holds the next walk");
});

test("mischief off reproduces the 40b54948 golden runs exactly", () => {
  // Golden produced by test/fixtures/companion-alive-script.js against the
  // pre-mischief runtime (40b54948); every new input is fed, mischief is off.
  const { runScript } = require("./fixtures/companion-alive-script");
  const golden = require("./fixtures/companion-alive-golden.json");
  assert.equal(golden.length, 9);
  // The roam pause is the one deliberate Clawd Alive change since (polish
  // item 9: never walk more often than plain roam). The golden's pauses used
  // 8000 * (1.6 - activity) * (2 when tired); map them onto the new formula
  // and require everything else to match byte for byte.
  const { getTraits } = require("../src/companion-model");
  const { roamDelayMs } = require("../src/companion-intent");
  for (const { script, result } of golden) {
    const activity = getTraits(script.personality).activity;
    const old = 8000 * (1.6 - activity);
    const answers = result.answers.map((a) => {
      if (typeof a !== "number") return a;
      const tired = Math.abs(a - 2 * old) < 1e-6;
      assert.ok(tired || Math.abs(a - old) < 1e-6, `unexpected golden pause ${a}`);
      return roamDelayMs(false, 8000, { activity }, { energy: tired ? 10 : 80 });
    });
    assert.deepEqual(runScript(createCompanionRuntime, script), { ...result, answers }, JSON.stringify(script));
  }
});

// ---- polish integration: one-shot intro / outro parts ----

function timedTheme(durations) {
  const companionAnimations = {};
  for (const [key, duration] of Object.entries(durations)) {
    companionAnimations[key] = { files: [`${key}.svg`], duration };
  }
  return { states: { idle: ["idle.svg"] }, companionAnimations };
}

// Commits every send and records [file, time first seen] of the sends from
// index `from` on, until `ms` passed.
function recordCommitting(env, ms, from = 0, step = 50) {
  const seen = [];
  let next = from;
  for (let t = 0; t <= ms; t += step) {
    while (next < env.sends.length) {
      const send = env.sends[next];
      next += 1;
      seen.push([send.file, env.clock.now()]);
      if (send === env.sends[env.sends.length - 1]) env.commitLast();
    }
    env.clock.advance(step);
  }
  return seen;
}

function startSitEdge(theme) {
  const env = setup();
  env.theme = theme;
  env.runtime.configure(MON);
  tickUntilBeat(env, 200000);
  assert.equal(env.runtime.pickRoamTarget(ROAM_ARGS).mischief, "sitEdge");
  env.runtime.noteWalkFinished({ preferred: true, mischief: "sitEdge", reachedEdgeDistancePx: 0 });
  return env;
}

test("sit-edge sits down, loops the sit for 15 s, then stands up", () => {
  const env = startSitEdge(timedTheme({ sitEdge: 2000, sitDown: 600, standUp: 600 }));
  assert.equal(env.sends[0].file, "sitDown.svg");
  env.commitLast();
  env.clock.advance(599);
  assert.equal(env.sends.length, 1, "the one-shot plays its own 600 ms, not the 1 s scene floor");
  env.clock.advance(1);
  assert.equal(env.sends[1].file, "sitEdge.svg");
  const t0 = env.clock.now();
  const log = recordCommitting(env, 17000, 1);
  const files = log.map(([file]) => file);
  assert.deepEqual(files, [...new Array(8).fill("sitEdge.svg"), "standUp.svg"]);
  assert.equal(log[8][1] - t0, 15000, "stand up right when the sit loop reaches maxMs");
  assert.equal(env.restores, 1);
  assert.equal(env.runtime.isAnimating(), false);
  assert.equal(env.clock.pendingTimers, 0);
});

test("sit-edge without its intro or outro keeps the parts it has", () => {
  const noDown = startSitEdge(timedTheme({ sitEdge: 2000, standUp: 600 }));
  const a = recordCommitting(noDown, 17000).map(([file]) => file);
  assert.deepEqual(a, [...new Array(8).fill("sitEdge.svg"), "standUp.svg"]);
  const noUp = startSitEdge(timedTheme({ sitEdge: 2000, sitDown: 600 }));
  const b = recordCommitting(noUp, 17000).map(([file]) => file);
  assert.deepEqual(b, ["sitDown.svg", ...new Array(8).fill("sitEdge.svg")]);
  assert.equal(noUp.restores, 1);
});

test("a state change during the sit-down part kills the whole sit-edge scene", () => {
  const env = startSitEdge(timedTheme({ sitEdge: 2000, sitDown: 600, standUp: 600 }));
  env.commitLast();
  env.state = "working";
  env.clock.advance(20000);
  assert.equal(env.sends.length, 1);
  assert.equal(env.restores, 0);
  assert.equal(env.clock.pendingTimers, 0);
});

function startFakeNap(theme) {
  const env = setup();
  env.theme = theme;
  env.runtime.configure({ ...MON, personality: "playful" });
  tickUntilBeat(env);
  return env;
}

test("fake nap lies down, naps, and gets up at maxMs", () => {
  const env = startFakeNap(timedTheme({ fakeNap: 3000, fakeNapIn: 500, fakeNapOut: 500, boo: 1400 }));
  assert.equal(env.sends[0].file, "fakeNapIn.svg");
  const t0 = env.clock.now();
  const log = recordCommitting(env, 22000);
  const files = log.map(([file]) => file);
  assert.equal(files[0], "fakeNapIn.svg");
  assert.equal(files[1], "fakeNap.svg");
  assert.equal(log[1][1] - t0, 500, "the intro plays its own 500 ms");
  assert.equal(files[files.length - 1], "fakeNapOut.svg");
  assert.ok(files.slice(1, -1).every((file) => file === "fakeNap.svg"));
  assert.equal(log[log.length - 1][1] - log[1][1], 20000, "nap-out right at the loop's maxMs");
  assert.equal(env.restores, 1);
  assert.equal(env.runtime.isAnimating(), false);
});

test("boo during the fake nap jumps straight up without the nap-out", () => {
  const env = startFakeNap(timedTheme({ fakeNap: 3000, fakeNapIn: 500, fakeNapOut: 500, boo: 1400 }));
  env.commitLast();
  env.clock.advance(500);
  assert.equal(env.sends[1].file, "fakeNap.svg");
  env.commitLast();
  env.runtime.tick(sample(1200, 550)); // far away: keeps napping
  env.clock.advance(250);
  env.runtime.tick(sample(650, 550)); // sneaks up
  assert.equal(env.sends[2].file, "boo.svg");
  env.commitLast();
  env.clock.advance(5000);
  assert.deepEqual(env.sends.map((s) => s.file), ["fakeNapIn.svg", "fakeNap.svg", "boo.svg"]);
  assert.equal(env.restores, 1);
  assert.equal(env.clock.pendingTimers, 0);
});

const PET_PARTS = { petting: null, pettingIn: 250, pettingOut: 300 };

test("petting eases in, loops while stroked and eases out when the session ends", () => {
  const env = setup();
  env.mode = "none";
  env.theme = timedTheme(PET_PARTS);
  env.runtime.configure(ON);
  env.runtime.handleGesture("pet-start");
  assert.deepEqual(env.sends.map((s) => s.file), ["pettingIn.svg"]);
  env.commitLast();
  env.clock.advance(249);
  assert.equal(env.sends.length, 1, "the intro plays its own 250 ms");
  env.clock.advance(1);
  assert.equal(env.sends[1].file, "petting.svg");
  env.commitLast();
  env.runtime.handleGesture("pet-continue");
  env.clock.advance(2000);
  assert.equal(env.sends[2].file, "petting.svg", "the loop re-sends the loop file, not the intro");
  env.commitLast();
  env.runtime.handleGesture("pet-end");
  assert.equal(env.sends[3].file, "pettingOut.svg");
  assert.equal(env.restores, 0, "the outro takes over without a restore in between");
  assert.equal(env.runtime.holdsRoam(), true);
  env.commitLast();
  env.clock.advance(300);
  assert.equal(env.restores, 1);
  assert.equal(env.runtime.isAnimating(), false);
  assert.equal(env.clock.pendingTimers, 0);
  assert.equal(env.sends.length, 4);
});

test("petting outro also follows the inactivity end and the intro itself", () => {
  const idle = setup();
  idle.mode = "none";
  idle.theme = timedTheme(PET_PARTS);
  idle.runtime.configure(ON);
  idle.runtime.handleGesture("pet-start");
  runCommitting(idle, 3000, 50);
  assert.equal(idle.sends[idle.sends.length - 1].file, "pettingOut.svg", "inactivity end eases out");

  const quick = setup();
  quick.mode = "none";
  quick.theme = timedTheme(PET_PARTS);
  quick.runtime.configure(ON);
  quick.runtime.handleGesture("pet-start");
  quick.commitLast();
  quick.runtime.handleGesture("pet-end"); // still in the intro
  assert.deepEqual(quick.sends.map((s) => s.file), ["pettingIn.svg", "pettingOut.svg"]);
  quick.commitLast();
  quick.clock.advance(300);
  assert.equal(quick.restores, 1);
  assert.equal(quick.clock.pendingTimers, 0);
});

test("a new stroke during the petting outro starts petting again", () => {
  const env = setup();
  env.mode = "none";
  env.theme = timedTheme(PET_PARTS);
  env.runtime.configure(ON);
  env.runtime.handleGesture("pet-start");
  env.commitLast();
  env.runtime.handleGesture("pet-end");
  env.commitLast();
  env.runtime.handleGesture("pet-start");
  assert.equal(env.sends[2].file, "pettingIn.svg");
  env.commitLast();
  env.clock.advance(250);
  assert.equal(env.sends[3].file, "petting.svg");
  assert.equal(env.restores, 0);
});

test("petting outro is skipped when the gate closed or the visual was replaced", () => {
  for (const close of ["gate", "generation"]) {
    const env = setup();
    env.mode = "none";
    env.theme = timedTheme(PET_PARTS);
    env.runtime.configure(ON);
    env.runtime.handleGesture("pet-start");
    env.commitLast();
    env.clock.advance(250);
    env.commitLast();
    if (close === "gate") env.gate = false;
    else env.generation += 1;
    env.runtime.handleGesture("pet-end");
    assert.equal(env.sends.length, 2, close);
    assert.equal(env.restores, close === "gate" ? 1 : 0, close);
    assert.equal(env.clock.pendingTimers, 0, close);
  }
});

test("shy's petting answer has no intro or outro", () => {
  const env = setup();
  env.mode = "none";
  env.theme = timedTheme({ ...PET_PARTS, shy: 3000 });
  env.runtime.configure({ ...ON, personality: "shy" });
  env.runtime.handleGesture("pet-start");
  assert.deepEqual(env.sends.map((s) => s.file), ["shy.svg"]);
  env.commitLast();
  env.runtime.handleGesture("pet-end");
  assert.equal(env.sends.length, 1);
  assert.equal(env.restores, 1);
});

// ---- polish integration: review minors ----

test("a petting session started behind a closed gate shows its visual once the gate opens", () => {
  const env = setup();
  env.mode = "none";
  env.runtime.configure(ON);
  env.gate = false; // e.g. mid-walk
  env.runtime.handleGesture("pet-start");
  env.runtime.handleGesture("pet-continue");
  assert.equal(env.sends.length, 0);
  env.gate = true;
  env.runtime.handleGesture("pet-continue");
  assert.deepEqual(env.sends.map((s) => s.file), ["petting.svg"]);
  env.commitLast();
  env.runtime.handleGesture("pet-continue"); // already showing: no re-send
  assert.equal(env.sends.length, 1);
});

test("a discarded art-anchored walk plays in place within reach of its spot, else spends", () => {
  // sitEdge spot for a 100 px pet: y = 1000 - 89.2 (ledge v 15).
  const run = (y) => {
    const env = setup();
    env.theme = geoTheme(["sitEdge"]);
    env.runtime.configure(MON);
    tickUntilBeat(env, 200000);
    const args = { ...BAND_ARGS, bounds: { x: 300, y, width: 100, height: 100 } };
    assert.equal(env.runtime.pickRoamTarget(args).mischief, "sitEdge");
    env.runtime.onPreferredTargetDiscarded(); // roam: closer than its minimum walk
    return env;
  };
  const near = run(1000 - 89.2 - 12); // beyond the 5 px art tolerance, within reach
  assert.deepEqual(near.sends.map((s) => s.file), ["sitEdge.svg"]);
  const far = run(1000 - 89.2 - 40);
  assert.equal(far.sends.length, 0);
  assert.equal(far.runtime.getRoamDelayMs(false, 8000), 15600, "spent: no pending walk");
});

test("the pounce zone uses the short pounce's paw when there is no strike art", () => {
  // Short pounce paw (u -6.5, v 10.5): x 459.4 at y 476.15 in the 100 px window.
  const petBounds = { x: 450, y: 400, width: 100, height: 100 };
  const petRect = { x: 475.35, y: 434.15, width: 49.3, height: 34.8 };
  const at = (x, y) => ({ x, y, petRect, overPet: false, petBounds });
  const run = (keys, x, y) => {
    const env = setup();
    env.mode = "none";
    env.theme = geoTheme(keys);
    env.runtime.configure({ ...MON, personality: "playful" });
    tickWithCursor(env, at(x, y), 3000);
    return env.sends.map((send) => send.file);
  };
  const SHORT = ["pounceLeft", "pounceRight"];
  assert.deepEqual(run([...SHORT, "pounceStrikeLeft", "pounceStrikeRight"], 455, 476), ["pounceStrikeLeft.svg"]);
  assert.deepEqual(run(SHORT, 455, 476), [], "beyond the short paw");
  assert.deepEqual(run(SHORT, 462, 476), ["pounceLeft.svg"]);
  assert.deepEqual(run(SHORT, 539, 476), ["pounceRight.svg"]);
  assert.deepEqual(run(SHORT, 545, 476), [], "beyond the mirrored short paw (540.6)");
});

test("art geometry is computed once per theme, size and file", () => {
  const hitGeometry = require("../src/hit-geometry");
  const original = hitGeometry.getAssetRectScreen;
  let calls = 0;
  hitGeometry.getAssetRectScreen = (...args) => {
    calls += 1;
    return original(...args);
  };
  try {
    const petBounds = { x: 450, y: 400, width: 100, height: 100 };
    const petRect = { x: 475.35, y: 434.15, width: 49.3, height: 34.8 };
    const env = setup();
    env.mode = "none";
    env.theme = geoTheme(["pounceLeft", "pounceRight"]);
    env.runtime.configure({ ...MON, personality: "playful" });
    env.runtime.tick({ x: 100, y: 100, petRect, overPet: false, petBounds });
    const first = calls;
    assert.ok(first > 0);
    for (let i = 0; i < 20; i += 1) {
      env.clock.advance(250);
      env.runtime.tick({ x: 100 + i, y: 100, petRect, overPet: false, petBounds });
    }
    assert.equal(calls, first, "same theme and size: cached");
    env.runtime.tick({ x: 100, y: 100, petRect, overPet: false, petBounds: { ...petBounds, width: 120, height: 120 } });
    assert.ok(calls > first, "a new size measures again");
    const resized = calls;
    env.theme = geoTheme(["pounceLeft", "pounceRight"]); // theme switch (new object)
    env.runtime.tick({ x: 100, y: 100, petRect, overPet: false, petBounds: { ...petBounds, width: 120, height: 120 } });
    assert.ok(calls > resized, "a new theme object measures again");
  } finally {
    hitGeometry.getAssetRectScreen = original;
  }
});

// ---- fetch ("vai buscar") ----

const FETCH_PAIR = ["fetchExitLeft", "fetchExitRight", "fetchDuckLeft", "fetchDuckRight"];

function fetchWalk(keys, { args = BAND_ARGS, randomAtPick, personality = "playful", geo = true } = {}) {
  const env = setup();
  env.theme = geo ? geoTheme(keys) : themeWith(keys);
  env.runtime.configure({ ...MON, personality });
  tickUntilBeat(env, 200000);
  if (randomAtPick !== undefined) env.randomValue = randomAtPick;
  return { env, target: env.runtime.pickRoamTarget(args) };
}

test("fetch walks to the nearest side edge with the visible body on the screen edge", () => {
  const nearLeft = { ...BAND_ARGS, bounds: { x: 300, y: 600, width: 100, height: 100 } };
  const nearRight = { ...BAND_ARGS, bounds: { x: 1600, y: 200, width: 100, height: 100 } };
  const left = fetchWalk(FETCH_PAIR, { args: nearLeft });
  // Fetch screen edge u -1.5 (Ruling N4): x = -15.25 + 13.5 * 2.9 = 23.9 px into the window.
  approx(left.target, { x: -23.9, y: 600 }, "left");
  assert.equal(left.target.mischief, "fetch");
  assert.equal(left.target.side, "left");
  assert.ok(Math.abs(left.target.overhang.left - 23.9) < 0.01);
  assert.equal(left.env.sends.length, 0, "nothing plays before the arrival");

  const right = fetchWalk(FETCH_PAIR, { args: nearRight });
  // Mirrored edge u 16.5: 76.1 px into the window.
  approx(right.target, { x: 2000 - 76.1, y: 200 }, "right");
  assert.equal(right.target.side, "right");
  assert.ok(Math.abs(right.target.overhang.right - 23.9) < 0.01);
});

test("fetch plays the exit then the object on the walked side and restores idle once", () => {
  const nearRight = { ...BAND_ARGS, bounds: { x: 1600, y: 200, width: 100, height: 100 } };
  const { env } = fetchWalk(FETCH_PAIR, { args: nearRight });
  env.runtime.noteWalkFinished({ preferred: true, mischief: "fetch", reachedEdgeDistancePx: 0 });
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].file, "fetchExitRight.svg");
  runCommitting(env, 20000);
  assert.deepEqual(env.sends.map((s) => s.file), ["fetchExitRight.svg", "fetchDuckRight.svg"]);
  assert.equal(env.restores, 1);
  assert.equal(env.runtime.isAnimating(), false);
});

test("fetch picks its side and object at planning among the art the theme has", () => {
  const nearRight = { ...BAND_ARGS, bounds: { x: 1600, y: 200, width: 100, height: 100 } };
  const leftOnly = ["fetchExitLeft", "fetchBoxLeft", "fetchSockLeft", "fetchDuckRight"];
  for (const [randomAtPick, file] of [[0.1, "fetchBoxLeft.svg"], [0.99, "fetchSockLeft.svg"]]) {
    const { env, target } = fetchWalk(leftOnly, { args: nearRight, randomAtPick });
    assert.equal(target.side, "left", "the only side with an exit and an object");
    env.randomValue = randomAtPick < 0.5 ? 0.99 : 0.1; // fixed at planning, not at arrival
    env.runtime.noteWalkFinished({ preferred: true, mischief: "fetch", reachedEdgeDistancePx: 0 });
    runCommitting(env, 20000);
    assert.deepEqual(env.sends.map((s) => s.file), ["fetchExitLeft.svg", file]);
  }
});

test("fetch needs an exit and an object of the same side, and Free Roam", () => {
  for (const keys of [["fetchExitLeft"], ["fetchDuckLeft", "fetchDuckRight"], ["fetchExitLeft", "fetchDuckRight"]]) {
    const env = setup();
    env.theme = geoTheme(keys);
    env.runtime.configure({ ...MON, personality: "playful" });
    tickUntilBeat(env, 200000);
    assert.equal(env.runtime.getRoamDelayMs(false, 8000) === 4000, false, `${keys}: no pending walk`);
    const target = env.runtime.pickRoamTarget(BAND_ARGS);
    assert.ok(!target || !target.mischief, `${keys}: ${JSON.stringify(target)}`);
  }
  const act = setup();
  act.theme = geoTheme(FETCH_PAIR);
  act.mode = "activities";
  act.runtime.configure({ ...MON, personality: "playful" });
  for (let i = 0; i < 40; i += 1) {
    act.clock.advance(60000);
    const answer = act.runtime.chooseIdleActivity({ theme: act.theme });
    assert.ok(!answer || !answer.file || !answer.file.startsWith("fetch"), JSON.stringify(answer));
  }
});

test("a real state change during the fetch exit kills the scene without a stale restore", () => {
  const { env } = fetchWalk(FETCH_PAIR, { geo: false });
  env.runtime.noteWalkFinished({ preferred: true, mischief: "fetch", reachedEdgeDistancePx: 0 });
  env.commitLast();
  env.state = "working";
  env.sendToRendererExternal = true;
  env.generation += 1; // the working visual replaced ours
  env.runtime.tick();
  runCommitting(env, 20000);
  assert.deepEqual(env.sends.map((s) => s.file), ["fetchExitLeft.svg"]);
  assert.equal(env.restores, 0);
  assert.equal(env.runtime.isAnimating(), false);
});

// ---- searchMouse (XWayland plan B) ----

function untrustedTicks(env, ms, step = 1000) {
  for (let t = 0; t < ms && env.sends.length === 0; t += step) {
    env.clock.advance(step);
    env.runtime.tick(null, { cursorTrusted: false });
  }
}

test("searchMouse plays only after 10 min without a trusted cursor sample", () => {
  const env = setup();
  env.theme = themeWith(["searchMouse"]);
  env.runtime.configure(MON);
  env.runtime.tick(null, { cursorTrusted: false });
  untrustedTicks(env, 1200000);
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].file, "searchMouse.svg");
  assert.ok(env.clock.now() >= 600000, `too early: ${env.clock.now()}`);
});

test("a trusted sample (or a caller without trust info) keeps searchMouse away", () => {
  for (const info of [{ cursorTrusted: true }, undefined]) {
    const env = setup();
    env.theme = themeWith(["searchMouse"]);
    env.runtime.configure(MON);
    for (let t = 0; t < 1800000; t += 1000) {
      env.clock.advance(1000);
      env.runtime.tick(sample(700, 550), info);
    }
    assert.equal(env.sends.length, 0, JSON.stringify(info));
  }
  // One trusted sample re-bases the 10 min clock.
  const env = setup();
  env.theme = themeWith(["searchMouse"]);
  env.runtime.configure(MON);
  untrustedTicks(env, 500000);
  env.runtime.tick(sample(700, 550), { cursorTrusted: true });
  const rebased = env.clock.now();
  untrustedTicks(env, 1200000);
  assert.equal(env.sends[0].file, "searchMouse.svg");
  assert.ok(env.clock.now() - rebased >= 600000);
});

test("searchMouse also plays as a single-part idle activity, never without autonomy", () => {
  const env = setup();
  env.theme = themeWith(["searchMouse"]);
  env.mode = "activities";
  env.runtime.configure(MON);
  untrustedTicks(env, 700000);
  assert.equal(env.sends[0].file, "searchMouse.svg", "the tick plays it once due");
  assert.ok(env.clock.now() >= 600000);
  // With the companion's own scene blocked, the idle-activity chooser offers it.
  const chooser = setup();
  chooser.theme = themeWith(["searchMouse"]);
  chooser.mode = "activities";
  chooser.gate = false;
  chooser.runtime.configure(MON);
  untrustedTicks(chooser, 700000);
  assert.equal(chooser.sends.length, 0);
  let answer = null;
  for (let i = 0; i < 20 && !(answer && answer.file); i += 1) answer = chooser.runtime.chooseIdleActivity({ theme: chooser.theme });
  assert.equal(answer.file, "searchMouse.svg");

  const off = setup();
  off.theme = themeWith(["searchMouse"]);
  off.runtime.configure({ ...MON, autonomy: false });
  untrustedTicks(off, 1200000);
  assert.equal(off.sends.length, 0);
});

// ---- test mode: debugCatalog / debugPlay / getMoodSnapshot ----

function debugEnv({ keys = [...ALL_KEYS, ...MISCHIEF_KEYS], config = { ...ON }, options } = {}) {
  const calls = { interrupt: 0 };
  const env = setup({ options: { interruptRoam: () => { calls.interrupt += 1; }, ...options } });
  env.calls = calls;
  env.theme = themeWith(keys);
  env.runtime.configure(config);
  return env;
}

test("debugCatalog lists the playable art by group with English labels", () => {
  const env = debugEnv({ keys: [
    "content", "greetLeft", "catchHigh", "catchMiss", "pounceStrikeLeft", "fakeNap", "wallPeekRight",
    "fetchExitLeft", "fetchDuckLeft", "fetchBoxLeft", "fetchSockRight", "searchMouse", "walkTired",
    "sleepTwitch", "sitDown",
  ] });
  env.theme.companionWorkTiers = {
    working: [{ minSessions: 3, files: ["w3.svg"], variants: ["w3-coffee.svg"] }],
    juggling: [{ minSessions: 2, files: ["j2.svg"], variants: [] }],
  };
  const rows = env.runtime.debugCatalog();
  const byId = (id, variant) => rows.find((r) => r.id === id && (variant === undefined || r.variant === variant));
  for (const row of rows) {
    assert.ok(typeof row.group === "string" && typeof row.id === "string" && typeof row.label === "string", JSON.stringify(row));
    assert.ok(/^[\x20-\x7e]+$/.test(row.label), `English label: ${row.label}`);
  }
  assert.deepEqual([...new Set(rows.map((r) => r.group))],
    ["Moods", "Catch", "Mischief", "Walks", "Sleep", "Work", "Transitions"]);
  assert.ok(byId("mood", "content") && byId("mood", "greetLeft"));
  assert.ok(!byId("mood", "tired"), "no art, not listed");
  assert.ok(byId("catch", "catchHigh") && byId("catch", "catchMiss"));
  assert.ok(byId("pounce", "pounceStrikeLeft") && byId("fakeNap"));
  assert.equal(byId("wall", "wallPeekRight").walking, true);
  assert.ok(byId("fetch", "fetchDuckLeft") && byId("fetch", "fetchBoxLeft"));
  assert.ok(!byId("fetch", "fetchSockRight"), "no right exit");
  assert.ok(byId("searchMouse") && byId("walk", "walkTired") && byId("sleep", "sleepTwitch"));
  assert.ok(byId("work", "w3.svg") && byId("work", "w3-coffee.svg") && byId("work", "j2.svg"));
  assert.ok(byId("transition", "sitDown"));
  assert.ok(!byId("poke") && !byId("reachClose") && !byId("sitEdge"));
  assert.ok(byId("fetch", "fetchDuckLeft").label.toLowerCase().includes("duck"));

  const off = debugEnv({ config: { ...ON, enabled: false } });
  assert.deepEqual(off.runtime.debugCatalog(), []);
});

test("debugCatalog consumes no randomness", () => {
  let draws = 0;
  const env = debugEnv({ options: { random: () => { draws += 1; return 0.5; } } });
  draws = 0;
  env.runtime.debugCatalog();
  assert.equal(draws, 0);
});

test("debugPlay plays now, again and again, without touching mood, cooldowns or the store", () => {
  const env = debugEnv({ config: { ...ON, personality: "shy" } });
  const mood = env.runtime.getMood();
  const writes = env.store.count("schedule");
  for (let i = 0; i < 3; i += 1) {
    assert.deepEqual(env.runtime.debugPlay("pounce", { variant: "pounceLeft" }), { ok: true });
    assert.equal(env.sends[env.sends.length - 1].file, "pounceLeft.svg");
    runCommitting(env, 9000);
  }
  assert.equal(env.restores, 3);
  assert.deepEqual(env.runtime.debugPlay("mood", { variant: "content" }), { ok: true });
  assert.equal(env.sends[env.sends.length - 1].file, "content.svg");
  runCommitting(env, 9000);
  assert.deepEqual(env.runtime.getMood(), mood);
  assert.equal(env.store.count("schedule"), writes);
});

test("debugPlay does not spend the brain's cooldowns", () => {
  const env = debugEnv({ keys: ["pounceLeft", "pounceRight"], config: { ...MON, personality: "playful" } });
  env.mode = "none";
  env.runtime.debugPlay("pounce", { variant: "pounceRight" });
  runCommitting(env, 9000);
  const before = env.sends.length;
  // A real lurk right after still pounces (no 10 min cooldown from the test play).
  env.randomValue = 0.1;
  tickWithCursor(env, sample(400, 550), 3000);
  assert.equal(env.sends.length, before + 1);
  assert.equal(env.sends[env.sends.length - 1].file, "pounceLeft.svg");
});

test("debugPlay takes over a playing companion visual", () => {
  const env = debugEnv();
  tickUntilBeat(env);
  env.commitLast();
  const beat = env.sends.length;
  assert.deepEqual(env.runtime.debugPlay("toy", { variant: "toyBall" }), { ok: true });
  assert.equal(env.sends.length, beat + 1);
  assert.equal(env.sends[beat].file, "toyBall.svg");
  assert.equal(env.restores, 0, "no restore in between");
});

test("debugPlay maps the closed gate, missing art and Free Roam to reasons", () => {
  const off = debugEnv({ config: { ...ON, enabled: false } });
  assert.deepEqual(off.runtime.debugPlay("mood", { variant: "content" }), { ok: false, reason: "disabled" });

  for (const reason of ["agent-busy", "permission", "dnd", "mini", "sleeping"]) {
    const env = debugEnv({ options: { getDebugBlockReason: () => reason } });
    assert.deepEqual(env.runtime.debugPlay("mood", { variant: "content" }), { ok: false, reason });
    assert.equal(env.sends.length, 0);
  }
  const plain = debugEnv();
  plain.gate = false;
  assert.deepEqual(plain.runtime.debugPlay("mood", { variant: "content" }), { ok: false, reason: "agent-busy" });
  plain.gate = true;
  plain.state = "sleeping";
  assert.deepEqual(plain.runtime.debugPlay("mood", { variant: "content" }), { ok: false, reason: "sleeping" });
  plain.state = "working";
  assert.deepEqual(plain.runtime.debugPlay("mood", { variant: "content" }), { ok: false, reason: "agent-busy" });
  plain.state = "idle";

  const bare = debugEnv({ keys: ["content"] });
  assert.deepEqual(bare.runtime.debugPlay("mood", { variant: "tired" }), { ok: false, reason: "missing-art" });
  assert.deepEqual(bare.runtime.debugPlay("fetch", { variant: "fetchDuckLeft" }), { ok: false, reason: "missing-art" });
  assert.deepEqual(bare.runtime.debugPlay("nope"), { ok: false, reason: "missing-art" });
  assert.deepEqual(bare.runtime.debugPlay("mood", { variant: "fetchDuckLeft" }), { ok: false, reason: "missing-art" });

  const still = debugEnv();
  still.mode = "none";
  assert.deepEqual(still.runtime.debugPlay("wall", { variant: "wallPushLeft" }), { ok: false, reason: "no-roam" });
  assert.deepEqual(still.runtime.debugPlay("walk", { variant: "walkTired" }).ok, false);
  assert.deepEqual(still.runtime.debugPlay("toy", { variant: "toyBall" }), { ok: true }, "in-place scenes need no roam");
});

test("a test-mode fetch walks right away to its side and plays its object, even with mischief and autonomy off", () => {
  const env = debugEnv({ keys: FETCH_PAIR, config: { ...ON, autonomy: false } });
  env.theme = geoTheme(FETCH_PAIR);
  const mood = env.runtime.getMood();
  const nearLeft = { ...BAND_ARGS, bounds: { x: 300, y: 600, width: 100, height: 100 } };
  assert.deepEqual(env.runtime.debugPlay("fetch", { variant: "fetchDuckRight" }), { ok: true });
  assert.equal(env.calls.interrupt, 1, "roam re-arms its pause");
  assert.equal(env.sends.length, 0, "the scene waits for the walk");
  assert.equal(env.runtime.getRoamDelayMs(false, 4000), 0);
  const target = env.runtime.pickRoamTarget(nearLeft);
  assert.equal(target.mischief, "fetch");
  assert.equal(target.side, "right", "the tested side wins over the nearest");
  approx(target, { x: 2000 - 76.1, y: 600 }, "right edge (u 16.5)");
  env.runtime.noteWalkFinished({ preferred: true, mischief: "fetch", reachedEdgeDistancePx: 0 });
  runCommitting(env, 20000);
  assert.deepEqual(env.sends.map((s) => s.file), ["fetchExitRight.svg", "fetchDuckRight.svg"]);
  assert.deepEqual(env.runtime.getMood(), mood, "no walk or beat mood event");
});

test("a test-mode wall walk keeps its variant and plays in place when roam discards it", () => {
  const env = debugEnv({ config: MON });
  env.theme = geoTheme(["wallPushLeft", "wallPushRight", "wallPeekLeft", "wallPeekRight"]);
  const nearRight = { ...BAND_ARGS, bounds: { x: 1600, y: 200, width: 100, height: 100 } };
  env.runtime.debugPlay("wall", { variant: "wallPeekLeft" });
  const target = env.runtime.pickRoamTarget(nearRight);
  assert.equal(target.side, "left");
  env.runtime.onPreferredTargetDiscarded();
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].file, "wallPeekLeft.svg");
});

test("a test-mode poke walks to the last trusted cursor, else pokes in place", () => {
  const env = debugEnv({ config: MON });
  env.runtime.tick(sample(1500, 300), { cursorTrusted: true });
  env.runtime.tick(sample(100, 100), { cursorTrusted: false });
  assert.deepEqual(env.runtime.debugPlay("poke"), { ok: true });
  const target = env.runtime.pickRoamTarget(ROAM_ARGS);
  assert.equal(target.mischief, "poke");
  assert.deepEqual(target, { x: 1350, y: 250, preferred: true, mischief: "poke" });

  const cold = debugEnv({ config: MON });
  assert.deepEqual(cold.runtime.debugPlay("poke"), { ok: true });
  assert.equal(cold.sends[0].file, "pokeRight.svg");
});

test("a test-mode walk variant rides the next walk once", () => {
  const env = debugEnv({ keys: ["walkTired", "walkBouncy"], config: { ...ON, personality: "playful" } });
  env.randomValue = 0.99;
  assert.deepEqual(env.runtime.debugPlay("walk", { variant: "walkBouncy" }), { ok: true });
  assert.equal(env.runtime.getRoamDelayMs(false, 4000), 0);
  assert.equal(env.runtime.pickWalkVisual(), "walkBouncy.svg");
  assert.equal(env.runtime.pickWalkVisual(), null, "only once (0.99 misses the bouncy roll)");
});

test("test-mode sleep, work and transition previews play their file once", () => {
  const env = debugEnv({ keys: ["sleepTwitch", "sitDown"] });
  env.theme.companionAnimations.sitDown.duration = 600;
  env.theme.companionWorkTiers = { working: [{ minSessions: 2, files: ["w2.svg"], variants: [] }], juggling: [] };
  for (const [id, variant, file, ms] of [
    ["sleep", "sleepTwitch", "sleepTwitch.svg", 3500],
    ["transition", "sitDown", "sitDown.svg", 600],
    ["work", "w2.svg", "w2.svg", 3500],
  ]) {
    const before = env.sends.length;
    assert.deepEqual(env.runtime.debugPlay(id, { variant }), { ok: true }, id);
    assert.equal(env.sends[before].file, file);
    env.commitLast();
    env.clock.advance(ms - 1);
    assert.equal(env.runtime.isAnimating(), true, id);
    env.clock.advance(1);
    assert.equal(env.runtime.isAnimating(), false, id);
  }
  assert.deepEqual(env.runtime.debugPlay("work", { variant: "other.svg" }), { ok: false, reason: "missing-art" });
});

test("getMoodSnapshot reports mood, label, personality and the last interaction without changing state", () => {
  const env = debugEnv({ config: { ...ON, personality: "curious" } });
  env.clock.advance(5000);
  env.runtime.noteEvent("pet");
  const snap = env.runtime.getMoodSnapshot();
  assert.deepEqual(Object.keys(snap).sort(), ["label", "lastInteractionAt", "memories", "mood", "personality"]);
  assert.equal(snap.personality, "curious");
  assert.equal(snap.lastInteractionAt, 5000);
  assert.ok(["tired", "grumpy", "content", "neutral"].includes(snap.label));
  assert.deepEqual(snap.mood, env.runtime.getMood());
  snap.mood.energy = -1;
  assert.notEqual(env.runtime.getMood().energy, -1);
  const writes = env.store.count("schedule");
  env.runtime.getMoodSnapshot();
  assert.equal(env.store.count("schedule"), writes);
});

// ---- fix round 1 (Rulings N1-N3) ----

test("under XWayland searchMouse looks for the cursor after 30 s, elsewhere after 10 min", () => {
  const xw = setup({ options: { xwayland: true } });
  xw.theme = themeWith(["searchMouse"]);
  xw.runtime.configure(MON);
  xw.runtime.tick(null, { cursorTrusted: false });
  untrustedTicks(xw, 120000);
  assert.equal(xw.sends.length, 1);
  assert.equal(xw.sends[0].file, "searchMouse.svg");
  assert.ok(xw.clock.now() >= 30000 && xw.clock.now() < 600000, `at ${xw.clock.now()}`);

  const plain = setup();
  plain.theme = themeWith(["searchMouse"]);
  plain.runtime.configure(MON);
  plain.runtime.tick(null, { cursorTrusted: false });
  untrustedTicks(plain, 120000);
  assert.equal(plain.sends.length, 0, "10 min elsewhere");
});

test("a test walk is dropped off Free Roam and expires even with mischief off", () => {
  const env = debugEnv({ keys: ["sitEdge"], config: { ...ON } });
  assert.deepEqual(env.runtime.debugPlay("sitEdge"), { ok: true });
  env.mode = "none";
  env.runtime.tick();
  env.mode = "roam";
  assert.ok(env.runtime.getRoamDelayMs(false, 4000) > 0, "dropped when Free Roam went off");

  const old = debugEnv({ keys: ["sitEdge"], config: { ...ON } });
  old.runtime.debugPlay("sitEdge");
  old.clock.advance(121000);
  old.runtime.tick();
  assert.ok(old.runtime.getRoamDelayMs(false, 4000) > 0, "expired after 2 min");
});

test("later parts of a test scene follow the test gate, not the idle gate", () => {
  const env = debugEnv({ keys: FETCH_PAIR, config: { ...ON }, options: { getDebugBlockReason: () => null } });
  env.runtime.debugPlay("fetch", { variant: "fetchDuckLeft" });
  const target = env.runtime.pickRoamTarget(BAND_ARGS);
  env.runtime.noteWalkFinished({ preferred: true, mischief: target.mischief, reachedEdgeDistancePx: 0 });
  env.gate = false; // e.g. the doze guard closes the idle gate; the test gate stays open
  runCommitting(env, 20000);
  assert.deepEqual(env.sends.map((s) => s.file), ["fetchExitLeft.svg", "fetchDuckLeft.svg"]);

  const dnd = debugEnv({ keys: FETCH_PAIR, config: { ...ON }, options: { getDebugBlockReason: () => dndReason } });
  let dndReason = null;
  dnd.runtime.debugPlay("fetch", { variant: "fetchDuckLeft" });
  const t2 = dnd.runtime.pickRoamTarget(BAND_ARGS);
  dnd.runtime.noteWalkFinished({ preferred: true, mischief: t2.mischief, reachedEdgeDistancePx: 0 });
  dndReason = "dnd";
  runCommitting(dnd, 20000);
  assert.deepEqual(dnd.sends.map((s) => s.file), ["fetchExitLeft.svg"], "a closed test gate ends it");
});

test("a test fetch gets the return walk even with mischief and autonomy off", () => {
  const env = debugEnv({ keys: FETCH_PAIR, config: { ...ON, autonomy: false } });
  env.runtime.debugPlay("fetch", { variant: "fetchDuckLeft" });
  const target = env.runtime.pickRoamTarget(BAND_ARGS);
  env.runtime.noteWalkFinished({ preferred: true, mischief: target.mischief, reachedEdgeDistancePx: 0 });
  runCommitting(env, 20000);
  assert.equal(env.runtime.isAnimating(), false);
  assert.equal(env.runtime.getRoamDelayMs(false, 4000), 2000, "short pause for the walk back");
  assert.equal(env.runtime.pickRoamTarget(BAND_ARGS), null, "roam picks a band target");
  assert.equal(env.runtime.getRoamDelayMs(false, 4000), 4000, "once");
});

test("a test fetch keeps its return walk with mischief on and autonomy off (M5)", () => {
  const env = debugEnv({ keys: FETCH_PAIR, config: { ...ON, autonomy: false, mischief: true } });
  env.runtime.debugPlay("fetch", { variant: "fetchDuckLeft" });
  const target = env.runtime.pickRoamTarget(BAND_ARGS);
  env.runtime.noteWalkFinished({ preferred: true, mischief: target.mischief, reachedEdgeDistancePx: 0 });
  runCommitting(env, 20000);
  env.runtime.tick();
  assert.equal(env.runtime.isAnimating(), false);
  assert.equal(env.runtime.getRoamDelayMs(false, 4000), 2000, "short pause for the walk back");
  assert.equal(env.runtime.pickRoamTarget(BAND_ARGS), null, "roam picks a band target");
  assert.equal(env.runtime.getRoamDelayMs(false, 4000), 4000, "once");
  // Leaving Free Roam still drops it.
  const off = debugEnv({ keys: FETCH_PAIR, config: { ...ON, autonomy: false, mischief: true } });
  off.runtime.debugPlay("fetch", { variant: "fetchDuckLeft" });
  const t2 = off.runtime.pickRoamTarget(BAND_ARGS);
  off.runtime.noteWalkFinished({ preferred: true, mischief: t2.mischief, reachedEdgeDistancePx: 0 });
  runCommitting(off, 20000);
  off.mode = "none";
  off.runtime.tick();
  off.mode = "roam";
  assert.equal(off.runtime.getRoamDelayMs(false, 4000), 4000);
});

test("FETCH_OBJECTS has one definition", () => {
  assert.equal(require("../src/companion-scenes").FETCH_OBJECTS, require("../src/theme-schema").FETCH_OBJECTS);
});
