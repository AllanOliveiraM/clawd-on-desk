"use strict";

// Clawd Alive moments outside mischief: the landing after a throw, the party
// for a milestone, and the work he shares with you.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createCompanionRuntime } = require("../src/companion-runtime");
const { createCompanionStore } = require("../src/companion-store");
const { applyEvent, createInitialState, getTraits } = require("../src/companion-model");

const DAY = 24 * 60 * 60 * 1000;
const START = new Date(2026, 11, 16, 12).getTime();
const KEYS = ["landDizzy", "landCheer", "party", "grumpy", "shy", "petting", "fetchExitLeft", "fetchDuckLeft"];

function harness({ personality = "playful", config = {}, keys = KEYS, memories = null, mode = "roam", options = {} } = {}) {
  let t = START;
  let timers = [];
  const env = { state: "idle", gate: true, mode, gen: 0, files: [], milestones: [], saved: [], removed: 0 };
  const companionAnimations = Object.fromEntries(keys.map((key) => [key, { files: [`${key}.svg`], duration: 2000 }]));
  env.runtime = createCompanionRuntime({
    getTheme: () => ({ states: { idle: ["idle.svg"] }, companionAnimations }),
    getCurrentState: () => env.state,
    canPlay: () => env.gate,
    isVisualGenerationCurrent: (generation) => generation === env.gen,
    sendToRenderer: (_channel, _state, file, options) => {
      env.gen += 1;
      env.files.push(file);
      const generation = env.gen;
      queueMicrotask(() => options.onLogicalSettlement({ status: "committed", visualGeneration: generation }));
      return { visualGeneration: generation };
    },
    getIdleMode: () => env.mode,
    onMilestone: (milestone) => env.milestones.push(milestone),
    random: () => 0.99,
    now: () => t,
    setTimeout: (fn, ms) => { const timer = { fn, at: t + ms }; timers.push(timer); return timer; },
    clearTimeout: (timer) => { timers = timers.filter((other) => other !== timer); },
    store: {
      load: () => ({ state: null, restSpot: null, memories }),
      schedule: (payload) => env.saved.push(JSON.parse(JSON.stringify(payload))),
      flush() {},
      remove: () => { env.removed += 1; },
    },
    ...options,
  });
  env.runtime.configure({ enabled: true, personality, autonomy: true, interactions: true, memory: true, mischief: false, ...config });
  // Ticks every 100 ms, timers included, letting settlements through.
  env.run = async (ms) => {
    for (const end = t + ms; t < end;) {
      t += 100;
      for (const timer of timers.filter((other) => other.at <= t)) {
        timers = timers.filter((other) => other !== timer);
        timer.fn();
      }
      env.runtime.tick(null);
      await null;
      await null;
    }
  };
  env.memories = () => env.runtime.getMoodSnapshot().memories;
  return env;
}
const metDaysAgo = (days, extra = {}) => ({
  metAt: START - days * DAY, tasks: 0, pets: 0, throws: 0, gifts: 0, celebrated: {}, last: null, ...extra,
});

describe("landing after a throw", () => {
  it("shows the stars of a hard one, then how this personality liked it", async () => {
    for (const [personality, expected] of [
      ["playful", ["landDizzy.svg", "landCheer.svg"]],
      ["curious", ["landDizzy.svg", "landCheer.svg"]],
      ["balanced", ["landDizzy.svg"]],
      ["calm", ["landDizzy.svg"]],
      ["shy", ["landDizzy.svg", "shy.svg"]],
    ]) {
      const env = harness({ personality });
      env.runtime.noteLanding({ intensity: 0.9, thrown: true });
      await env.run(400);
      assert.deepEqual(env.files, [], `${personality}: the landing squash goes first`);
      await env.run(5000);
      assert.deepEqual(env.files, expected, personality);
      assert.equal(env.memories().throws, 1);
    }
  });

  it("a soft one only cheers, and has nothing to say for a balanced pet", async () => {
    const playful = harness();
    playful.runtime.noteLanding({ intensity: 0.1, thrown: true });
    await playful.run(3000);
    assert.deepEqual(playful.files, ["landCheer.svg"]);
    const balanced = harness({ personality: "balanced" });
    balanced.runtime.noteLanding({ intensity: 0.1, thrown: true });
    await balanced.run(3000);
    assert.deepEqual(balanced.files, []);
    assert.equal(balanced.runtime.holdsRoam(), false, "nothing is left waiting");
  });

  it("too many in a row and even a playful pet has had enough", async () => {
    const env = harness();
    const mood = () => env.runtime.getMood().contentment;
    const before = mood();
    for (let i = 0; i < 4; i += 1) env.runtime.noteLanding({ intensity: 0.9, thrown: true });
    const happy = mood();
    assert.ok(happy > before);
    env.runtime.noteLanding({ intensity: 0.9, thrown: true });
    assert.ok(mood() < happy);
    await env.run(5000);
    assert.deepEqual(env.files, ["landDizzy.svg", "grumpy.svg"]);
  });

  it("is dropped when he is picked up again or an agent needs him", async () => {
    const env = harness();
    env.gate = false;
    env.runtime.noteLanding({ intensity: 0.9, thrown: true });
    assert.equal(env.runtime.holdsRoam(), true, "he does not walk off meanwhile");
    await env.run(4000);
    env.gate = true;
    await env.run(2000);
    assert.deepEqual(env.files, []);
    assert.equal(env.runtime.holdsRoam(), false);
  });

  it("ignores plain drops, and does nothing with the feature or interactions off", async () => {
    for (const [config, landing] of [
      [{}, { intensity: 0.9, thrown: false }], [{}, null],
      [{ enabled: false }, { intensity: 0.9, thrown: true }],
    ]) {
      const env = harness({ config });
      env.runtime.noteLanding(landing);
      await env.run(2000);
      assert.deepEqual(env.files, []);
    }
    const env = harness({ config: { interactions: false } });
    env.runtime.noteLanding({ intensity: 0.9, thrown: true });
    await env.run(2000);
    assert.deepEqual(env.files, []);
  });
});

describe("milestones", () => {
  it("throws one party for the days already spent together, and says which", async () => {
    const env = harness({ memories: metDaysAgo(43) });
    await env.run(10000);
    assert.deepEqual(env.files, [], "not while the app is still starting");
    await env.run(10000);
    assert.deepEqual(env.files, ["party.svg"]);
    assert.deepEqual(env.milestones, [{ kind: "days", level: 30 }]);
    assert.equal(env.memories().days, 43);
    assert.deepEqual(env.memories().last, { kind: "days", level: 30, at: env.memories().last.at });
    assert.equal(env.saved.at(-1).memories.celebrated.days, 30, "saved, so it never repeats");
    await env.run(60000);
    assert.equal(env.files.length, 1);
  });

  it("waits for a free moment instead of skipping it", async () => {
    const env = harness({ memories: metDaysAgo(8) });
    env.gate = false;
    await env.run(5 * 60000);
    assert.deepEqual(env.milestones, []);
    env.gate = true;
    await env.run(20000);
    assert.deepEqual(env.milestones, [{ kind: "days", level: 7 }]);
  });

  it("a pet that is always walking stops for it at the end of the walk", async () => {
    let walking = true;
    const env = harness({ memories: metDaysAgo(43), options: { isRoamAnimating: () => walking } });
    await env.run(16000);
    assert.deepEqual(env.files, []);
    assert.equal(env.runtime.holdsRoam(), true, "no next walk before the party");
    walking = false;
    await env.run(200);
    assert.deepEqual(env.files, ["party.svg"], "right away, not at the next check");
    await env.run(10000);
    assert.equal(env.runtime.holdsRoam(), false);
  });

  it("a party cut short never happened: it comes again, and only then counts", async () => {
    const env = harness({ memories: metDaysAgo(43) });
    while (!env.files.length) await env.run(100);
    await env.run(300);
    env.gen += 1; // another visual takes the screen, as the app's own start does
    await env.run(1000);
    assert.deepEqual(env.milestones, []);
    assert.equal(env.memories().last, null);
    await env.run(20000);
    assert.deepEqual(env.files, ["party.svg", "party.svg"]);
    assert.deepEqual(env.milestones, [{ kind: "days", level: 30 }]);
    await env.run(60000);
    assert.equal(env.files.length, 2);
  });

  it("lets him finish landing first", async () => {
    let walking = true;
    const env = harness({ memories: metDaysAgo(43), options: { isRoamAnimating: () => walking } });
    await env.run(16000);
    env.runtime.noteLanding({ intensity: 0.9, thrown: true });
    walking = false;
    await env.run(12000);
    assert.deepEqual(env.files, ["landDizzy.svg", "landCheer.svg", "party.svg"]);
  });

  it("leaving after the cake still counts", async () => {
    const env = harness({ memories: metDaysAgo(43) });
    while (!env.files.length) await env.run(100);
    await env.run(1500);
    env.gen += 1;
    await env.run(60000);
    assert.deepEqual(env.files, ["party.svg"]);
    assert.equal(env.milestones.length, 1);
  });

  it("needs memory, autonomy, an idle mode and the art", async () => {
    for (const options of [
      { config: { memory: false } }, { config: { autonomy: false } }, { mode: "none" },
      { keys: KEYS.filter((key) => key !== "party") },
    ]) {
      const env = harness({ memories: metDaysAgo(43), ...options });
      await env.run(40000);
      assert.deepEqual(env.milestones, [], JSON.stringify(options));
      assert.ok(!env.files.includes("party.svg"));
    }
  });

  it("counts a petting session once, however long the strokes go on", () => {
    const env = harness();
    env.runtime.handleGesture("pet-start");
    for (let i = 0; i < 9; i += 1) env.runtime.handleGesture("pet-continue");
    env.runtime.handleGesture("pet-end");
    env.runtime.handleGesture("pet-start");
    assert.equal(env.memories().pets, 2);
  });

  it("forgets everything when told to, and shows nothing while it may not remember", () => {
    const env = harness({ memories: metDaysAgo(43, { pets: 7 }) });
    env.runtime.reset();
    assert.deepEqual([env.memories().days, env.memories().pets], [0, 0]);
    env.runtime.noteTaskDone();
    env.runtime.configure({ memory: false });
    assert.equal(env.memories(), null);
    env.runtime.configure({ memory: true });
    assert.equal(env.memories().tasks, 0);
  });
});

describe("shared work", () => {
  it("a finished task makes him proud and a little tired", () => {
    const env = harness();
    const before = env.runtime.getMood();
    env.runtime.noteTaskDone();
    const after = env.runtime.getMood();
    assert.ok(after.contentment > before.contentment);
    assert.ok(after.energy < before.energy);
    assert.equal(env.memories().tasks, 1);
  });

  it("a burst of them counts every one but does not pile up the mood", () => {
    const traits = getTraits("balanced");
    let state = createInitialState();
    for (let i = 0; i < 10; i += 1) state = applyEvent(state, { kind: "taskDone" }, traits, 1000 + i);
    assert.ok(state.mood.contentment < createInitialState().mood.contentment + 12, String(state.mood.contentment));
  });
});

describe("memories on disk", () => {
  it("an older file keeps its mood and starts counting from the day he moved in", (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawd-memories-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const filePath = path.join(dir, "companion-state.json");
    fs.writeFileSync(filePath, JSON.stringify({
      version: 1, mood: { energy: 92, contentment: 69, familiarity: 100 }, label: "neutral",
      lastAdvanceAt: START, lastInteractionAt: START, restSpot: { displayId: 33, x: 0.9, y: 0 },
    }));
    const open = (getFirstSeenAt) => createCompanionStore({ filePath, now: () => START, getFirstSeenAt });
    const store = open(() => START - 43 * DAY);
    const loaded = store.load();
    assert.equal(loaded.state.mood.familiarity, 100);
    assert.equal(loaded.memories.metAt, START - 43 * DAY);
    store.schedule({ ...loaded, memories: { ...loaded.memories, pets: 3 } });
    store.flush();
    // Once written, the file knows better than any guess.
    const again = open(() => { throw new Error("must not matter"); }).load();
    assert.equal(again.memories.metAt, START - 43 * DAY);
    assert.equal(again.memories.pets, 3);
    assert.deepEqual(again.restSpot, loaded.restSpot);
  });
});

describe("on the ground (gravity on)", () => {
  const AREA = { x: 0, y: 0, width: 1920, height: 1080 };
  const walks = async (grounded) => {
    const ids = new Set();
    // Every autonomous pick over a long, very active evening.
    for (let seed = 0; seed < 40; seed += 1) {
      let n = seed;
      const env = harness({
        config: { mischief: true },
        keys: ["reachClose", "sitEdge", "wallPushLeft", "wallPushRight", "fetchExitLeft", "fetchDuckLeft"],
        options: { isGrounded: () => grounded, getHour: () => 15, random: () => { n = (n * 16807 + 11) % 2147483647; return n / 2147483647; } },
      });
      for (let i = 0; i < 60; i += 1) {
        await env.run(10000);
        const bounds = { x: 900, y: 900, width: 180, height: 180 };
        const target = env.runtime.pickRoamTarget({
          xMin: 100, xMax: 1600, yMin: 900, yMax: 900, bounds, size: { width: 180, height: 180 },
          workArea: AREA, edgeBounds: { xMin: 0, xMax: 1740, yMin: 900, yMax: 900 }, displayId: 1,
        });
        if (target && target.mischief) ids.add(target.mischief);
      }
    }
    return [...ids].sort();
  };

  it("he leaves out what is up high and keeps the rest", async () => {
    assert.deepEqual(await walks(false), ["fetch", "reachClose", "sitEdge", "wall"]);
    assert.deepEqual(await walks(true), ["fetch", "wall"]);
  });
});
