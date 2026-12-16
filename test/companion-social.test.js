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
const DAY = 24 * 60 * 60 * 1000;
// None of these is a beat (intent) key, so the files list only shows the scene.
const KEYS = ["wave", "hug", "dance", "bow", "petting", "catch"];

// checkAfterSend: like main's requestDisplayedVisual, every visual request
// (the companion's own sends and env.request) asks checkSocial from a
// microtask. settleLater: the renderer commits at the next tick, not in a
// microtask, so main's check sees the request still in flight.
function harness({
  personality = "playful", config = {}, keys = KEYS, duration = 2000, mode = "roam", memories = null,
  checkAfterSend = false, settleLater = false, options = {},
} = {}) {
  let t = START;
  let timers = [];
  const env = { state: "idle", gate: true, block: null, mode, gen: 0, files: [], sends: [], saved: [], milestones: [] };
  // A caller's own timer (not the runtime's), run by env.run like the rest.
  env.later = (fn, ms = 0) => { timers.push({ fn, at: t + ms }); };
  const checkSoon = () => { if (checkAfterSend) queueMicrotask(() => env.runtime.checkSocial()); };
  // Another module's visual registered by main's requestDisplayedVisual (a
  // click or drag reaction, work), which asks the same check.
  env.request = (file) => {
    env.gen += 1;
    env.files.push(file);
    checkSoon();
  };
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
      const settle = () => options.onLogicalSettlement({ status: "committed", visualGeneration: generation });
      if (settleLater) env.later(settle);
      else queueMicrotask(settle);
      checkSoon();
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
  // Runs 100 ms at a time until the check holds, a minute at most.
  env.until = async (check, label) => {
    for (let waited = 0; !check(); waited += 100) {
      assert.ok(waited < 60000, `never: ${label}`);
      await env.run(100);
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

  it("an outside visual ends it within the one checkSocial call that sees it", async () => {
    const env = harness();
    const scene = env.play(WAVE_HUG);
    await env.run(500);
    env.gen += 1;
    env.runtime.checkSocial();
    assert.deepEqual(scene.ends, [false]);
    assert.deepEqual(env.files, ["wave.svg"]);
  });

  it("checked after every visual request, as main does: its own parts play on, anything else ends it in the same turn", async () => {
    for (const settleLater of [false, true]) {
      const env = harness({ checkAfterSend: true, settleLater });
      const own = env.play([{ key: "wave" }, { key: "hug" }, { key: "bow", once: true }]);
      await null;
      await null;
      assert.deepEqual(own.ends, [], `its first part, settleLater ${settleLater}`);
      await env.run(10000);
      assert.deepEqual(env.files, ["wave.svg", "hug.svg", "bow.svg", "idle"], `settleLater ${settleLater}`);
      assert.deepEqual(own.ends, [true], `settleLater ${settleLater}`);

      for (const label of ["first part", "second part"]) {
        const cut = env.play(WAVE_HUG);
        await env.run(label === "first part" ? 500 : 2500);
        env.request("click.svg");
        assert.deepEqual(cut.ends, [], `not before the check, ${label}`);
        await null;
        assert.deepEqual(cut.ends, [false], `in the same turn, ${label}, settleLater ${settleLater}`);
        assert.equal(env.files.at(-1), "click.svg", "no idle over it");
        env.files.length = 0;
      }
    }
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

  it("a second request while one plays is refused, and the refusal never ends the first", async () => {
    for (const wait of [0, 500, 2500]) { // in flight, on screen, in its second part
      const env = harness();
      const first = env.play(WAVE_HUG);
      await env.run(wait);
      const second = env.play([{ key: "dance" }]);
      assert.equal(second.ok, false, `after ${wait} ms`);
      assert.deepEqual(first.ends, [], `after ${wait} ms`);
      await env.run(5000);
      assert.deepEqual(env.files, ["wave.svg", "hug.svg", "idle"], `after ${wait} ms`);
      assert.deepEqual(first.ends, [true], `after ${wait} ms`);
      assert.deepEqual(second.ends, [], `after ${wait} ms`);
    }
  });

  it("to replace one, a caller stops it first", async () => {
    const env = harness();
    const first = env.play(WAVE_HUG);
    await env.run(500);
    env.runtime.stopSocial();
    const second = env.play([{ key: "dance" }]);
    assert.equal(second.ok, true);
    assert.deepEqual(first.ends, [false]);
    await env.run(5000);
    assert.deepEqual(env.files, ["wave.svg", "idle", "dance.svg", "idle"]);
    assert.deepEqual(first.ends, [false]);
    assert.deepEqual(second.ends, [true]);
  });

  it("never cuts the milestone party, before or after it counted; the test menu's party is cut", async () => {
    const env = harness({
      keys: [...KEYS, "party"],
      memories: { metAt: START - 43 * DAY, tasks: 0, pets: 0, throws: 0, gifts: 0, celebrated: {}, last: null },
    });
    await env.until(() => env.files.includes("party.svg"), "the party");
    await env.run(300);
    assert.deepEqual(env.milestones, []);
    const early = env.play(WAVE_HUG);
    assert.equal(early.ok, false, "before it counted");
    await env.until(() => env.milestones.length > 0, "the party counts");
    const late = env.play(WAVE_HUG);
    assert.equal(late.ok, false, "after it counted, while it still plays");
    assert.deepEqual(env.files, ["party.svg"]);
    await env.until(() => env.files.at(-1) === "idle", "the party ends");
    const after = env.play(WAVE_HUG);
    assert.equal(after.ok, true, "once it is over");
    assert.deepEqual(env.files, ["party.svg", "idle", "wave.svg"]);
    assert.deepEqual([...early.ends, ...late.ends], []);

    const menu = harness({ keys: [...KEYS, "party"] });
    assert.deepEqual(menu.runtime.debugPlay("party"), { ok: true });
    await menu.run(300);
    const scene = menu.play(WAVE_HUG);
    assert.equal(scene.ok, true);
    assert.deepEqual(menu.files, ["party.svg", "wave.svg"]);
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

  it("a cut scene's onEnd that turns Alive off or disposes leaves nothing playing", async () => {
    for (const end of [(env) => env.runtime.configure({ enabled: false }), (env) => env.runtime.dispose()]) {
      const env = harness();
      const ends = [];
      env.runtime.playSocial([{ key: "wave" }], { onEnd: (finished) => { ends.push(finished); end(env); } });
      await env.run(500);
      env.runtime.stopSocial();
      const second = env.play([{ key: "hug" }]);
      assert.equal(second.ok, false);
      await env.run(3000);
      assert.deepEqual(env.files, ["wave.svg", "idle"]);
      assert.deepEqual(ends, [false]);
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
    env.runtime.handleGesture("pet-start");
    assert.equal(retried, false, "the one that cut it takes the screen");
    await env.run(3000);
    assert.deepEqual(env.files.slice(0, 2), ["wave.svg", "petting.svg"]);
    assert.equal(env.files.includes("dance.svg"), false);
  });

  it("a cut scene's retry deferred to a timer is accepted", async () => {
    const env = harness();
    const retry = { now: null, later: null, ends: [] };
    env.runtime.playSocial([{ key: "wave" }], {
      onEnd: (finished) => {
        if (finished) return;
        retry.now = env.runtime.playSocial([{ key: "dance" }]);
        env.later(() => {
          retry.later = env.runtime.playSocial([{ key: "dance" }], { onEnd: (done) => retry.ends.push(done) });
        });
      },
    });
    await env.run(500);
    env.runtime.stopSocial();
    assert.equal(retry.now, false, "not from inside onEnd(false)");
    await env.run(100);
    assert.equal(retry.later, true);
    await env.run(3000);
    assert.deepEqual(env.files, ["wave.svg", "idle", "dance.svg", "idle"]);
    assert.deepEqual(retry.ends, [true]);
  });

  it("a send refused while it starts ends it with onEnd(false) before playSocial returns true", () => {
    for (const [label, refuse] of [
      // The projection fails a delivery at once (renderer gone): settled as
      // failed during the send, which still returns the request.
      ["failed at once", (options, generation) => {
        options.onLogicalSettlement({ status: "failed", visualGeneration: generation });
        return { visualGeneration: generation };
      }],
      ["no request", () => null],
    ]) {
      const log = [];
      let generation = 0;
      const env = harness({
        options: {
          sendToRenderer: (_channel, _state, file, options) => {
            generation += 1;
            log.push(`send ${file}`);
            return refuse(options, generation);
          },
        },
      });
      const ok = env.runtime.playSocial(WAVE_HUG, { onEnd: (finished) => log.push(`onEnd ${finished}`) });
      log.push(`returned ${ok}`);
      assert.deepEqual(log, ["send wave.svg", "onEnd false", "returned true"], label);
    }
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
