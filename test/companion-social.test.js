"use strict";

// Clawd Amigos: a scene played on request (playSocial), outside the mischief
// rules, under the test-mode gate.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

// Every mischief cooldown the runtime spends, so a test can see that a
// social scene spends none. Wrapped before the runtime takes the factory.
const mischief = require("../src/companion-mischief");
const marked = [];
const createBrain = mischief.createMischiefBrain;
mischief.createMischiefBrain = (options) => {
  const brain = createBrain(options);
  return { ...brain, markPlayed: (id, ...rest) => { marked.push(id); return brain.markPlayed(id, ...rest); } };
};
const { createCompanionRuntime } = require("../src/companion-runtime");

const START = new Date(2026, 11, 16, 15).getTime();
// None of these is a beat (intent) key, so the files list only shows the scene.
const KEYS = ["wave", "hug", "dance", "bow", "petting", "catch"];

function harness({ personality = "playful", config = {}, keys = KEYS, duration = 2000, mode = "roam", options = {} } = {}) {
  let t = START;
  let timers = [];
  const env = { state: "idle", gate: true, block: null, mode, gen: 0, files: [], sends: [], saved: [] };
  const companionAnimations = Object.fromEntries(keys.map((key) => [key, { files: [`${key}.svg`], duration }]));
  env.runtime = createCompanionRuntime({
    getTheme: () => ({ states: { idle: ["idle.svg"] }, companionAnimations }),
    getCurrentState: () => env.state,
    // canPlay also closes for the open context menu; the test gate does not.
    // A friend's scene starts only through canPlay, as main wires it.
    canPlay: () => env.gate,
    canStartSocial: () => env.gate,
    getDebugBlockReason: () => env.block,
    restoreIdleVisual: () => env.files.push("idle"),
    isVisualGenerationCurrent: (generation) => generation === env.gen,
    sendToRenderer: (_channel, _state, file, options) => {
      env.gen += 1;
      env.files.push(file);
      env.sends.push({ file, at: t });
      const generation = env.gen;
      queueMicrotask(() => options.onLogicalSettlement({ status: "committed", visualGeneration: generation }));
      return { visualGeneration: generation };
    },
    getIdleMode: () => env.mode,
    random: () => 0.99,
    now: () => t,
    setTimeout: (fn, ms) => { const timer = { fn, at: t + ms }; timers.push(timer); return timer; },
    clearTimeout: (timer) => { timers = timers.filter((other) => other !== timer); },
    store: {
      load: () => ({ state: null, restSpot: null, memories: null }),
      schedule: (payload) => env.saved.push(JSON.parse(JSON.stringify(payload))),
      flush() {},
      remove() {},
    },
    ...options,
  });
  env.runtime.configure({ enabled: true, personality, autonomy: true, interactions: true, memory: true, mischief: false, ...config });
  // Ticks like src/tick.js: checkSocial in every state, the companion tick
  // only in idle. Every 100 ms by default, timers included, letting
  // settlements through.
  env.run = async (ms, step = 100) => {
    for (const end = t + ms; t < end;) {
      t += step;
      for (const timer of timers.filter((other) => other.at <= t)) {
        timers = timers.filter((other) => other !== timer);
        timer.fn();
      }
      env.runtime.checkSocial();
      if (env.state === "idle") env.runtime.tick(null);
      await null;
      await null;
    }
  };
  // Asks for a scene and records every onEnd call.
  env.play = (parts) => {
    const ends = [];
    const ok = env.runtime.playSocial(parts, { onEnd: (finished) => ends.push(finished) });
    return { ok, ends };
  };
  return env;
}

const WAVE_HUG = [{ key: "wave" }, { key: "hug" }];

describe("a scene on request", () => {
  it("plays the parts in order, then idle, and says it finished once", async () => {
    const env = harness();
    const scene = env.play([{ key: "wave" }, { key: "hug" }, { key: "bow", once: true }]);
    assert.equal(scene.ok, true);
    assert.deepEqual(env.files, ["wave.svg"]);
    await env.run(10000);
    assert.deepEqual(env.files, ["wave.svg", "hug.svg", "bow.svg", "idle"]);
    assert.deepEqual(scene.ends, [true]);
  });

  it("needs neither autonomy, interactions nor mischief, in every idle mode", async () => {
    for (const [config, mode] of [
      [{ autonomy: false, interactions: false, mischief: false }, "none"],
      [{ autonomy: false, mischief: false }, "activities"],
      [{ mischief: true }, "roam"],
      [{}, "none"],
    ]) {
      const env = harness({ config, mode });
      const scene = env.play(WAVE_HUG);
      assert.equal(scene.ok, true, JSON.stringify({ config, mode }));
      await env.run(500);
      // Switches flipped mid-scene do not end it either.
      env.runtime.configure({ autonomy: false, interactions: false, mischief: false });
      await env.run(6000);
      assert.deepEqual(env.files, ["wave.svg", "hug.svg", "idle"], JSON.stringify({ config, mode }));
      assert.deepEqual(scene.ends, [true]);
    }
  });

  it("plays nothing and returns false with the gate closed, Alive off, missing art or a bad request", async () => {
    const closed = [
      ["dnd", (env) => { env.block = "dnd"; }],
      ["permission", (env) => { env.block = "permission"; }],
      ["working", (env) => { env.state = "working"; }],
      ["sleeping", (env) => { env.state = "sleeping"; }],
      ["roam state", (env) => { env.state = "roam"; }],
    ];
    for (const [label, close] of closed) {
      const env = harness();
      close(env);
      const scene = env.play(WAVE_HUG);
      await env.run(3000);
      assert.equal(scene.ok, false, label);
      assert.deepEqual(env.files, [], label);
      assert.deepEqual(scene.ends, [], label);
    }
    const off = harness({ config: { enabled: false } });
    const offScene = off.play(WAVE_HUG);
    assert.equal(offScene.ok, false);
    const many = Array.from({ length: 13 }, () => ({ key: "wave" }));
    for (const parts of [
      [{ key: "wave" }, { key: "nope" }], null, undefined, [], "wave", [null], [{}], [{ key: 3 }], [{ key: "" }],
      many, [{ key: "wave", loopMs: 499 }], [{ key: "wave", loopMs: 60001 }], [{ key: "wave", loopMs: NaN }],
      [{ key: "wave", loopMs: Infinity }], [{ key: "wave", loopMs: "1000" }], [{ key: "wave", loopMs: null }],
    ]) {
      const env = harness();
      const scene = env.play(parts);
      await env.run(500);
      assert.equal(scene.ok, false, JSON.stringify(parts));
      assert.deepEqual(env.files, [], JSON.stringify(parts));
      assert.deepEqual(scene.ends, []);
    }
    for (const [env, parts] of [
      [harness(), many.slice(0, 12)],
      [harness(), [{ key: "wave", loopMs: 500 }]],
      [harness(), [{ key: "wave", loopMs: 60000 }]],
    ]) {
      assert.equal(env.play(parts).ok, true, `${parts.length} parts, loopMs ${parts[0].loopMs}`);
    }
    const disposed = harness();
    disposed.runtime.dispose();
    assert.equal(disposed.play(WAVE_HUG).ok, false);
    assert.deepEqual(disposed.files, []);
  });

  it("a state change mid-scene ends it at the next tick, once, and leaves the work on screen", async () => {
    for (const [label, config, newVisual] of [
      ["new visual", {}, true], ["state only", {}, false], ["new visual, mischief on", { mischief: true }, true],
    ]) {
      const env = harness({ config });
      const scene = env.play(WAVE_HUG);
      await env.run(500);
      env.state = "working";
      if (newVisual) env.gen += 1; // the work animation took the screen
      await env.run(100);
      assert.deepEqual(scene.ends, [false], label);
      await env.run(6000);
      assert.deepEqual(env.files, ["wave.svg"], label);
      assert.deepEqual(scene.ends, [false], label);
      env.state = "idle";
      await env.run(3000);
      assert.deepEqual(scene.ends, [false], label);
    }
  });

  it("the open context menu does not end it between two parts", async () => {
    const env = harness();
    const scene = env.play(WAVE_HUG);
    await env.run(500);
    env.gate = false; // menu open: canPlay closed, test gate open
    await env.run(6000);
    assert.deepEqual(env.files, ["wave.svg", "hug.svg", "idle"]);
    assert.deepEqual(scene.ends, [true]);
  });

  it("does not start while the idle gate is closed (a click reaction, the menu), nor stop a walk for it", async () => {
    const env = harness({ options: { isRoamAnimating: () => true, interruptRoam: () => { env.interrupts += 1; } } });
    Object.assign(env, { gate: false, interrupts: 0 });
    const scene = env.play(WAVE_HUG);
    await env.run(3000);
    assert.equal(scene.ok, false);
    assert.deepEqual(env.files, []);
    assert.deepEqual(scene.ends, []);
    assert.equal(env.interrupts, 0);
  });

  it("the test gate closing ends it at the next tick, restoring idle while it is still ours", async () => {
    const env = harness();
    const scene = env.play(WAVE_HUG);
    await env.run(500);
    env.block = "dnd";
    await env.run(100);
    assert.deepEqual(scene.ends, [false]);
    assert.deepEqual(env.files, ["wave.svg", "idle"]);
    await env.run(6000);
    assert.deepEqual(env.files, ["wave.svg", "idle"]);
  });

  it("another visual taking the screen ends it at the next tick, with no idle over it", async () => {
    const env = harness();
    const scene = env.play(WAVE_HUG);
    await env.run(500);
    env.gen += 1; // e.g. an idle activity
    await env.run(100);
    assert.deepEqual(scene.ends, [false]);
    assert.deepEqual(env.files, ["wave.svg"]);
  });

  it("ends within one background tick once work starts, though only the idle tick reaches the companion", async () => {
    for (const config of [{}, { mischief: true }]) {
      // Long parts: waiting for the part to run out would take 8 s.
      const env = harness({ config, duration: 8000 });
      const scene = env.play(WAVE_HUG);
      await env.run(1000);
      env.state = "working";
      env.gen += 1;
      await env.run(750, 750); // BACKGROUND_TICK_MS in src/tick.js
      assert.deepEqual(scene.ends, [false], JSON.stringify(config));
      assert.deepEqual(env.files, ["wave.svg"], JSON.stringify(config));
    }
  });

  it("a looping part ends at loopMs, then the next part plays", async () => {
    const env = harness();
    const scene = env.play([{ key: "wave" }, { key: "dance", loopMs: 5000 }, { key: "bow", once: true }]);
    await env.run(15000);
    assert.deepEqual(env.files, ["wave.svg", "dance.svg", "dance.svg", "dance.svg", "bow.svg", "idle"]);
    const dance = env.sends.find((send) => send.file === "dance.svg").at;
    const bow = env.sends.find((send) => send.file === "bow.svg").at;
    assert.equal(bow - dance, 5000);
    assert.deepEqual(scene.ends, [true]);
  });

  it("a second request takes over without idle in between, and the first ends once", async () => {
    const env = harness();
    const first = env.play(WAVE_HUG);
    await env.run(500);
    const second = env.play([{ key: "dance" }]);
    assert.equal(second.ok, true);
    assert.deepEqual(first.ends, [false]);
    assert.deepEqual(env.files, ["wave.svg", "dance.svg"]);
    await env.run(5000);
    assert.deepEqual(env.files, ["wave.svg", "dance.svg", "idle"]);
    assert.deepEqual(first.ends, [false]);
    assert.deepEqual(second.ends, [true]);
  });

  it("takes over petting, and petting takes it over", async () => {
    const env = harness();
    env.runtime.handleGesture("pet-start");
    assert.deepEqual(env.files, ["petting.svg"]);
    const scene = env.play(WAVE_HUG);
    assert.equal(scene.ok, true);
    assert.deepEqual(env.files, ["petting.svg", "wave.svg"]);
    await env.run(500);
    env.runtime.handleGesture("pet-start");
    assert.deepEqual(scene.ends, [false]);
    assert.deepEqual(env.files, ["petting.svg", "wave.svg", "petting.svg"]);
  });

  it("stopSocial ends it at once, and does nothing to anything else", async () => {
    const env = harness();
    env.runtime.stopSocial();
    assert.deepEqual(env.files, []);
    const scene = env.play(WAVE_HUG);
    await env.run(500);
    env.runtime.stopSocial();
    assert.deepEqual(scene.ends, [false]);
    assert.deepEqual(env.files, ["wave.svg", "idle"]);
    env.runtime.stopSocial();
    await env.run(5000);
    assert.deepEqual(env.files, ["wave.svg", "idle"]);
    assert.deepEqual(scene.ends, [false]);
    env.runtime.handleGesture("pet-start");
    env.runtime.stopSocial();
    assert.deepEqual(env.files, ["wave.svg", "idle", "petting.svg"], "petting goes on");
  });

  it("Alive off, cancel or dispose ends it once", async () => {
    for (const end of [
      (env) => env.runtime.configure({ enabled: false }), (env) => env.runtime.cancel(), (env) => env.runtime.dispose(),
    ]) {
      const env = harness();
      const scene = env.play(WAVE_HUG);
      await env.run(500);
      end(env);
      assert.deepEqual(scene.ends, [false]);
      await env.run(5000);
      assert.deepEqual(scene.ends, [false]);
      assert.equal(env.files.includes("hug.svg"), false);
    }
  });

  it("an onEnd that throws does not break the pet", async () => {
    const env = harness();
    assert.equal(env.runtime.playSocial([{ key: "wave" }], { onEnd: () => { throw new Error("boom"); } }), true);
    await env.run(3000);
    assert.equal(env.runtime.playSocial([{ key: "hug" }], { onEnd: () => { throw new Error("boom"); } }), true);
    env.runtime.stopSocial();
    const scene = env.play([{ key: "bow" }]);
    await env.run(3000);
    assert.deepEqual(env.files, ["wave.svg", "idle", "hug.svg", "idle", "bow.svg", "idle"]);
    assert.deepEqual(scene.ends, [true]);
    assert.equal(env.runtime.playSocial([{ key: "wave" }]), true, "onEnd is optional");
  });

  it("a cut scene's onEnd that turns Alive off or disposes keeps the new scene from starting", async () => {
    for (const end of [(env) => env.runtime.configure({ enabled: false }), (env) => env.runtime.dispose()]) {
      const env = harness();
      env.runtime.playSocial([{ key: "wave" }], { onEnd: () => end(env) });
      await env.run(500);
      const second = env.play([{ key: "hug" }]);
      assert.equal(second.ok, false);
      await env.run(3000);
      assert.deepEqual(env.files, ["wave.svg"]);
      assert.deepEqual(second.ends, []);
    }
  });

  it("a finished scene may chain the next from onEnd, a cut one may not", async () => {
    const env = harness();
    let chained = null;
    env.runtime.playSocial([{ key: "wave" }], { onEnd: (finished) => { if (finished) chained = env.runtime.playSocial([{ key: "hug" }]); } });
    await env.run(5000);
    assert.equal(chained, true);
    assert.deepEqual(env.files, ["wave.svg", "idle", "hug.svg", "idle"]);
    env.files.length = 0;
    let retried = null;
    env.runtime.playSocial([{ key: "wave" }], { onEnd: () => { retried = env.runtime.playSocial([{ key: "dance" }]); } });
    await env.run(500);
    const second = env.play([{ key: "bow" }]);
    assert.equal(retried, false, "the one that cut it takes the screen");
    await env.run(3000);
    assert.deepEqual(env.files, ["wave.svg", "bow.svg", "idle"]);
    assert.deepEqual(second.ends, [true]);
  });

  it("stops a walk in progress first", async () => {
    const env = harness({
      options: {
        isRoamAnimating: () => env.walking,
        interruptRoam: () => {
          env.interrupts += 1;
          env.walking = false;
          if (env.backToIdle) env.state = "idle";
        },
      },
    });
    Object.assign(env, { walking: true, interrupts: 0, backToIdle: true, state: "roam" });
    const scene = env.play(WAVE_HUG);
    assert.equal(scene.ok, true);
    assert.equal(env.interrupts, 1);
    assert.deepEqual(env.files, ["wave.svg"]);
    Object.assign(env, { walking: true, backToIdle: false, state: "roam" });
    env.files.length = 0;
    const stuck = env.play(WAVE_HUG);
    assert.equal(stuck.ok, false, "still not idle after the stop");
    assert.deepEqual(env.files, []);
  });

  it("holds the roam while it plays", async () => {
    const env = harness();
    assert.equal(env.runtime.holdsRoam(), false);
    const scene = env.play([{ key: "wave" }, { key: "dance", loopMs: 3000 }]);
    for (let ms = 0; !scene.ends.length; ms += 100) {
      assert.equal(env.runtime.holdsRoam(), true, `at ${ms} ms`);
      await env.run(100);
    }
    assert.equal(env.runtime.holdsRoam(), true, "and a short breather after");
    await env.run(1600);
    assert.equal(env.runtime.holdsRoam(), false);
  });
});

describe("a scene on request leaves him as he was", () => {
  it("no mood, no memories, nothing saved", async () => {
    const env = harness({ mode: "none" });
    const control = harness({ mode: "none" });
    const savedBefore = env.saved.length;
    const scene = env.play([{ key: "wave" }, { key: "dance", loopMs: 3000 }, { key: "bow", once: true }]);
    await env.run(12000);
    await control.run(12000);
    assert.deepEqual(scene.ends, [true]);
    assert.deepEqual(env.runtime.getMoodSnapshot(), control.runtime.getMoodSnapshot());
    assert.equal(env.saved.length, savedBefore);
    assert.equal(env.saved.length, control.saved.length);
  });

  it("spends no mischief cooldown", async () => {
    const env = harness({ config: { mischief: true } });
    marked.length = 0;
    const scene = env.play([{ key: "catch" }, { key: "wave" }]);
    await env.run(8000);
    assert.deepEqual(scene.ends, [true]);
    assert.deepEqual(marked, []);
    // The spy works: a real catch right after spends its own cooldown.
    env.runtime.handleGesture("hover-dwell", { bucket: "body" });
    assert.deepEqual(marked, ["catch"]);
  });
});
