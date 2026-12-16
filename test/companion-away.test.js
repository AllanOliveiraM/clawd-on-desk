"use strict";

// Clawd Amigos, phase B: away from home. He climbs into the box, the closed
// box stays in his place while he visits a friend, and he climbs back out.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createCompanionRuntime } = require("../src/companion-runtime");
const themeLoader = require("../src/theme-loader");

const START = new Date(2026, 11, 16, 15).getTime();
const DAY = 24 * 60 * 60 * 1000;
// The clawd theme's lengths (B1); only boxAway loops.
const BOX = { boxIn: 2600, boxAway: 3000, boxOut: 2400, boxDrop: 900, boxLift: 1100 };
// 42 days together: a milestone party is due.
const MILESTONE_DUE = { metAt: START - 43 * DAY, tasks: 0, pets: 0, throws: 0, gifts: 0, celebrated: {}, last: null };

const animationsOf = (durations) => Object.fromEntries(
  Object.entries(durations).map(([key, duration]) => [key, { files: [`${key}.svg`], duration }]),
);

function harness({ mode = "none", config = {}, keys = [], anims = null, memories = null, options = {} } = {}) {
  let t = START;
  let timers = [];
  const env = { state: "idle", gate: true, block: null, gen: 0, files: [], sends: [] };
  const companionAnimations = anims
    ? animationsOf(anims)
    : { ...animationsOf(BOX), ...animationsOf(Object.fromEntries(keys.map((key) => [key, 2000]))) };
  // Like main's requestDisplayedVisual: every visual request asks checkSocial
  // from a microtask. env.request is another module's visual (work, a
  // permission, a click or drag reaction, the idle restore).
  const checkSoon = () => queueMicrotask(() => env.runtime.checkSocial());
  env.request = (file) => {
    env.gen += 1;
    env.files.push(file);
    checkSoon();
  };
  env.runtime = createCompanionRuntime({
    getTheme: () => ({ states: { idle: ["idle.svg"] }, companionAnimations }),
    getCurrentState: () => env.state,
    // canPlay also closes for the open context menu; the test gate does not.
    canPlay: () => env.gate,
    canStartSocial: () => env.gate,
    getDebugBlockReason: () => env.block,
    restoreIdleVisual: () => env.request("idle.svg"),
    isVisualGenerationCurrent: (generation) => generation === env.gen,
    // The renderer commits at once, inside the send.
    sendToRenderer: (_channel, _state, file, opts) => {
      env.gen += 1;
      env.files.push(file);
      env.sends.push({ file, at: t });
      const generation = env.gen;
      opts.onLogicalSettlement({ status: "committed", visualGeneration: generation });
      checkSoon();
      return { visualGeneration: generation };
    },
    getIdleMode: () => mode,
    random: () => 0.99,
    now: () => t,
    setTimeout: (fn, ms) => { const timer = { fn, at: t + ms }; timers.push(timer); return timer; },
    clearTimeout: (timer) => { timers = timers.filter((other) => other !== timer); },
    store: { load: () => ({ state: null, restSpot: null, memories }), schedule() {}, flush() {}, remove() {} },
    ...options,
  });
  env.runtime.configure({
    enabled: true, personality: "playful", autonomy: true, interactions: true, memory: true, mischief: false, ...config,
  });
  // Like src/tick.js every 100 ms: timers on their time, checkSocial in every
  // state, the companion tick only in idle.
  env.advance = (ms) => {
    for (const end = t + ms; t < end;) {
      const step = Math.min(end, t + 100);
      for (;;) {
        const due = timers.filter((timer) => timer.at <= step).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((timer) => timer !== due);
        t = Math.max(t, due.at);
        due.fn();
      }
      t = step;
      env.runtime.checkSocial();
      if (env.state === "idle") env.runtime.tick(null);
    }
  };
  // Starts a trip and records every callback.
  env.away = (opts = {}) => {
    const seen = [];
    const ok = env.runtime.startAway({
      thrown: false, onAway: () => seen.push("away"), onEnded: (reason) => seen.push(reason), ...opts,
    });
    return { ok, seen };
  };
  return env;
}

test("he leaves in the box, stays away in a loop and comes back out of it", () => {
  const env = harness({ mode: "none" });
  const seen = [];
  assert.equal(env.runtime.startAway({ thrown: false, onAway: () => seen.push("away"), onEnded: (r) => seen.push(r) }), true);
  assert.deepEqual(env.files, ["boxIn.svg"]);
  env.advance(2600);
  assert.deepEqual([env.files.at(-1), seen], ["boxAway.svg", ["away"]]);
  env.advance(30_000);
  assert.ok(env.runtime.isAway() && env.runtime.holdsRoam());
  env.runtime.endAway();
  env.advance(2400);
  assert.deepEqual([env.files.at(-1), seen, env.runtime.isAway()], ["idle.svg", ["away", "home"], false]);
});

test("he is away from the first send until onEnded, and only the box plays meanwhile", () => {
  const env = harness();
  const trip = env.away();
  assert.equal(env.runtime.isAway(), true, "climbing in");
  env.advance(2600 + 9000);
  assert.deepEqual(env.files, ["boxIn.svg", "boxAway.svg", "boxAway.svg", "boxAway.svg", "boxAway.svg"]);
  assert.equal(env.sends[1].at - env.sends[0].at, 2600, "the box closes when boxIn is over");
  env.runtime.endAway();
  assert.equal(env.runtime.isAway(), true, "climbing out");
  env.advance(2300);
  assert.deepEqual([env.runtime.isAway(), trip.seen], [true, ["away"]]);
  env.advance(100);
  assert.deepEqual([env.runtime.isAway(), trip.seen], [false, ["away", "home"]]);
  assert.deepEqual(env.files.slice(-2), ["boxOut.svg", "idle.svg"]);
});

test("thrown starts at boxAway", () => {
  const env = harness();
  const trip = env.away({ thrown: true });
  assert.equal(trip.ok, true);
  assert.deepEqual([env.files, trip.seen, env.runtime.isAway()], [["boxAway.svg"], ["away"], true]);
  env.advance(9000);
  assert.deepEqual(env.files, ["boxAway.svg", "boxAway.svg", "boxAway.svg", "boxAway.svg"]);
  env.runtime.endAway();
  env.advance(2400);
  assert.deepEqual([env.files.slice(-2), trip.seen], [["boxOut.svg", "idle.svg"], ["away", "home"]]);
  // Thrown, he needs no art to climb in.
  const noClimb = harness({ anims: { boxAway: 3000, boxOut: 2400 } });
  assert.equal(noClimb.away().ok, false);
  assert.equal(noClimb.away({ thrown: true }).ok, true);
});

test("240 s without news ends with boxOut and \"timeout\"", () => {
  const env = harness();
  const trip = env.away();
  env.advance(2600);
  const closedAt = env.sends.at(-1).at;
  env.advance(239_900);
  assert.equal(env.files.at(-1), "boxAway.svg");
  assert.ok(env.runtime.isAway() && env.runtime.holdsRoam());
  assert.deepEqual(trip.seen, ["away"]);
  env.advance(100);
  assert.deepEqual([env.files.at(-1), env.sends.at(-1).at - closedAt, trip.seen], ["boxOut.svg", 240_000, ["away"]]);
  env.runtime.endAway(); // already on his way out: changes nothing
  env.advance(2400);
  assert.deepEqual([env.files.slice(-2), trip.seen, env.runtime.isAway()], [["boxOut.svg", "idle.svg"], ["away", "timeout"], false]);
  assert.equal(env.files.filter((file) => file === "boxOut.svg").length, 1);
});

const CALLS = [
  ["work", (env) => { env.state = "working"; env.request("working.svg"); }, "working.svg"],
  ["a permission", (env) => { env.block = "permission"; env.state = "notification"; env.request("notification.svg"); }, "notification.svg"],
  ["a click", (env) => env.request("clickLeft.svg"), "clickLeft.svg"],
  ["a drag", (env) => { env.block = "agent-busy"; env.request("dragLeft.svg"); }, "dragLeft.svg"],
];

test("work, a permission, a click or a drag brings him home at once", async () => {
  for (const [label, call, file] of CALLS) {
    for (const [phase, wait, before] of [["climbing in", 1000, []], ["away", 10_000, ["away"]]]) {
      const where = `${label}, ${phase}`;
      const env = harness();
      const trip = env.away();
      env.advance(wait);
      call(env);
      assert.deepEqual(trip.seen, before, `not before main's check: ${where}`);
      await null;
      assert.deepEqual(trip.seen, [...before, "called"], `in the same turn: ${where}`);
      assert.equal(env.runtime.isAway(), false, where);
      env.advance(10_000);
      assert.deepEqual(trip.seen, [...before, "called"], `once: ${where}`);
      assert.equal(env.files.at(-1), file, `no idle over it: ${where}`);
      assert.equal(env.files.includes("boxOut.svg"), false, `no boxOut: ${where}`);
    }
  }
});

test("once he is on his way out, being cut keeps the reason he came out for", async () => {
  const home = harness();
  const asked = home.away();
  home.advance(5000);
  home.runtime.endAway();
  home.advance(1000);
  home.request("clickLeft.svg");
  await null;
  assert.deepEqual(asked.seen, ["away", "home"]);

  const late = harness();
  const ceiling = late.away();
  late.advance(2600 + 240_000 + 1000);
  late.request("clickLeft.svg");
  await null;
  assert.deepEqual(ceiling.seen, ["away", "timeout"]);

  // A friend's scene stopped by its caller: the trip ends the same way.
  const stopped = harness();
  const trip = stopped.away();
  stopped.advance(5000);
  stopped.runtime.stopSocial();
  assert.deepEqual([trip.seen, stopped.files.at(-1)], [["away", "called"], "idle.svg"]);
});

test("asked home while climbing in, he finishes climbing in and comes straight back out", () => {
  const env = harness();
  const trip = env.away();
  env.advance(1000);
  env.runtime.endAway();
  env.runtime.endAway();
  assert.deepEqual(env.files, ["boxIn.svg"], "boxIn is not cut");
  env.advance(1600);
  assert.deepEqual(env.files, ["boxIn.svg", "boxOut.svg"]);
  env.advance(2400);
  assert.deepEqual([env.files, trip.seen], [["boxIn.svg", "boxOut.svg", "idle.svg"], ["home"]]);
});

test("endAway does nothing when he is home, nor twice", () => {
  const env = harness({ keys: ["wave"] });
  env.runtime.endAway();
  assert.deepEqual(env.files, []);
  const ends = [];
  env.runtime.playSocial([{ key: "wave" }], { onEnd: (finished) => ends.push(finished) });
  env.runtime.endAway();
  env.advance(3000);
  assert.deepEqual([env.files, ends], [["wave.svg", "idle.svg"], [true]], "a friend's scene is not a trip");
  env.files.length = 0;
  const trip = env.away();
  env.advance(5000);
  env.runtime.endAway();
  env.advance(1000);
  env.runtime.endAway();
  env.advance(5000);
  assert.deepEqual(env.files.filter((file) => file === "boxOut.svg").length, 1);
  assert.deepEqual(trip.seen, ["away", "home"]);
});

test("he does not fall asleep, party or start mischief while away or with a guest", () => {
  // Away: the party that came due meanwhile waits for him to be home.
  const away = harness({ mode: "roam", config: { mischief: true }, keys: ["party"], memories: MILESTONE_DUE });
  const trip = away.away();
  away.advance(30_000);
  assert.equal(away.runtime.sleepClockMs(600_000, 60_000), 0);
  assert.equal(away.runtime.holdsRoam(), true);
  assert.deepEqual([...new Set(away.files)], ["boxIn.svg", "boxAway.svg"]);
  away.runtime.endAway();
  away.advance(2500);
  assert.deepEqual(trip.seen, ["away", "home"]);
  assert.deepEqual(away.files.slice(-3), ["boxOut.svg", "idle.svg", "party.svg"]);
  assert.equal(away.runtime.sleepClockMs(600_000, 60_000), 600_000);

  // A guest: nothing of his own starts over minutes; the same pet without
  // one parties and plays beats.
  const keys = ["party", "content", "curious", "greet"];
  const host = harness({ mode: "roam", config: { mischief: true }, keys, memories: MILESTONE_DUE });
  const control = harness({ mode: "roam", config: { mischief: true }, keys, memories: MILESTONE_DUE });
  host.runtime.setSocial(true);
  host.advance(400_000);
  control.advance(400_000);
  assert.deepEqual(host.files, []);
  assert.equal(host.runtime.sleepClockMs(600_000, 60_000), 0);
  assert.equal(host.runtime.holdsRoam(), true);
  assert.deepEqual(host.runtime.chooseIdleActivity({}), { skip: true });
  assert.ok(control.files.includes("party.svg"), JSON.stringify(control.files));
  assert.ok(control.files.some((file) => ["content.svg", "curious.svg", "greet.svg"].includes(file)), JSON.stringify(control.files));
  host.runtime.setSocial(false);
  assert.equal(host.runtime.sleepClockMs(600_000, 60_000), 600_000);
  host.advance(100);
  assert.deepEqual(host.files, ["party.svg"], "what was due waits until he is free");

  // The welcome back after a long sleep waits too.
  const welcome = harness({ mode: "roam", config: { mischief: true }, keys: ["welcome"] });
  welcome.runtime.setSocial(true);
  welcome.runtime.noteIdleEntered({ from: "sleep", awayMs: 3_600_000 });
  welcome.advance(30_000);
  assert.deepEqual(welcome.files, []);
  welcome.runtime.setSocial(false);
  welcome.advance(100);
  assert.deepEqual(welcome.files, ["welcome.svg"]);
});

test("a guest's scenes play with the pet held for them", () => {
  const env = harness({ keys: ["wave"] });
  env.runtime.setSocial(true);
  const ends = [];
  assert.equal(env.runtime.playSocial([{ key: "wave" }], { onEnd: (finished) => ends.push(finished) }), true);
  env.advance(2000 + 5000); // the scene, then well past its breather
  assert.deepEqual([env.files, ends, env.runtime.holdsRoam()], [["wave.svg", "idle.svg"], [true], true]);
  env.runtime.setSocial(false);
  assert.equal(env.runtime.holdsRoam(), false);
  // Alive off: the original answers, whatever the flag says.
  env.runtime.setSocial(true);
  env.runtime.configure({ enabled: false });
  assert.deepEqual(
    [env.runtime.holdsRoam(), env.runtime.sleepClockMs(600_000, 60_000), env.runtime.chooseIdleActivity({})],
    [false, 600_000, null],
    "Alive off",
  );
});

test("the main tick's idle look waits while he is away or has a guest, and only then", () => {
  const env = harness({ keys: ["wave"] });
  assert.equal(env.runtime.holdsIdleLook(), false, "home, nobody here");
  env.runtime.setSocial(true);
  assert.equal(env.runtime.holdsIdleLook(), true, "a guest here, between his scenes too");
  env.runtime.setSocial(false);
  assert.equal(env.runtime.holdsIdleLook(), false);
  const trip = env.away();
  env.advance(5000);
  assert.equal(env.runtime.holdsIdleLook(), true, "in his box at a friend's");
  env.runtime.endAway();
  env.advance(2500);
  assert.deepEqual(trip.seen, ["away", "home"]);
  assert.equal(env.runtime.holdsIdleLook(), false, "home again");
  // Alive off, or gone: the original tick answers, whatever the flag says.
  env.runtime.setSocial(true);
  env.runtime.configure({ enabled: false });
  assert.equal(env.runtime.holdsIdleLook(), false, "Alive off");
  env.runtime.configure({ enabled: true });
  assert.equal(env.runtime.holdsIdleLook(), true);
  env.runtime.dispose();
  assert.equal(env.runtime.holdsIdleLook(), false, "disposed");
});

test("the right-click menu does not open the box", () => {
  const env = harness();
  const trip = env.away();
  env.advance(1000);
  // The right-click ends any petting gesture, and the open menu closes
  // canPlay (the test gate stays open).
  env.runtime.handleGesture("pet-end");
  env.gate = false;
  env.advance(20_000);
  assert.deepEqual([trip.seen, env.runtime.isAway()], [["away"], true]);
  assert.deepEqual([...new Set(env.files)], ["boxIn.svg", "boxAway.svg"]);
  env.gate = true; // the menu closed
  env.advance(10_000);
  assert.deepEqual([trip.seen, env.runtime.isAway()], [["away"], true]);
  assert.deepEqual([...new Set(env.files)], ["boxIn.svg", "boxAway.svg"]);
  env.runtime.endAway();
  env.advance(2400);
  assert.deepEqual(trip.seen, ["away", "home"]);
});

test("Clawd Alive off while away ends it", () => {
  for (const [label, end] of [
    ["Alive off", (env) => env.runtime.configure({ enabled: false })],
    ["dispose", (env) => env.runtime.dispose()],
  ]) {
    const env = harness();
    const trip = env.away();
    env.advance(10_000);
    end(env);
    assert.deepEqual(trip.seen, ["away", "called"], label);
    assert.equal(env.runtime.isAway(), false, label);
    assert.equal(env.runtime.holdsRoam(), false, label);
    env.advance(10_000);
    assert.deepEqual(trip.seen, ["away", "called"], label);
    assert.equal(env.files.includes("boxOut.svg"), false, label);
  }
  const off = harness();
  off.away();
  off.advance(1000);
  off.runtime.configure({ enabled: false });
  assert.equal(off.files.at(-1), "idle.svg", "the box gives way to him at home");
  assert.equal(off.runtime.sleepClockMs(600_000, 60_000), 600_000);
});

test("he does not leave when he cannot, and then never calls back", () => {
  for (const [label, block] of [
    ["Alive off", (env) => env.runtime.configure({ enabled: false })],
    ["the idle gate closed (the menu, a click reaction)", (env) => { env.gate = false; }],
    ["DND", (env) => { env.block = "dnd"; }],
    ["working", (env) => { env.state = "working"; }],
    ["disposed", (env) => env.runtime.dispose()],
  ]) {
    const env = harness();
    block(env);
    const trip = env.away();
    env.advance(5000);
    assert.deepEqual([trip.ok, env.files, trip.seen], [false, [], []], label);
  }
  const bare = harness({ anims: { wave: 2000 } });
  const noArt = bare.away();
  assert.deepEqual([noArt.ok, bare.files], [false, []], "no box art");

  const busy = harness({ keys: ["wave"] });
  assert.equal(busy.runtime.playSocial([{ key: "wave" }]), true);
  assert.equal(busy.away().ok, false, "a friend's scene plays");
  busy.advance(3000);
  const trip = busy.away();
  assert.equal(trip.ok, true, "once it is over");
  assert.equal(busy.away().ok, false, "already away");
  assert.equal(busy.runtime.playSocial([{ key: "wave" }]), false, "no friend's scene while he is away");
  busy.advance(5000);
  assert.deepEqual(trip.seen, ["away"]);
});

test("a send refused as he starts ends it at once, before startAway returns true", () => {
  for (const thrown of [false, true]) {
    const log = [];
    const env = harness({
      options: { sendToRenderer: (_channel, _state, file) => { log.push(`send ${file}`); return null; } },
    });
    const ok = env.runtime.startAway({ thrown, onAway: () => log.push("away"), onEnded: (reason) => log.push(`ended ${reason}`) });
    log.push(`returned ${ok}`);
    assert.deepEqual(log, [`send ${thrown ? "boxAway" : "boxIn"}.svg`, "ended called", "returned true"]);
    assert.equal(env.runtime.isAway(), false);
  }
});

test("callbacks that throw do not break the pet, and both are optional", () => {
  const env = harness();
  const boom = () => { throw new Error("boom"); };
  assert.equal(env.runtime.startAway({ thrown: false, onAway: boom, onEnded: boom }), true);
  env.advance(2600);
  env.runtime.endAway();
  env.advance(2400);
  assert.deepEqual(env.files, ["boxIn.svg", "boxAway.svg", "boxOut.svg", "idle.svg"]);
  assert.equal(env.runtime.startAway({}), true);
  assert.equal(env.runtime.isAway(), true);
});

test("with the clawd theme's own box art", () => {
  themeLoader.init(path.join(__dirname, "..", "src"));
  const theme = themeLoader.loadTheme("clawd");
  const env = harness({ options: { getTheme: () => theme } });
  const trip = env.away();
  env.advance(2600);
  env.runtime.endAway();
  env.advance(2400);
  assert.deepEqual(env.files, [
    "clawd-alive-box-in.svg", "clawd-alive-box-away.svg", "clawd-alive-box-out.svg", "idle.svg",
  ]);
  assert.deepEqual(trip.seen, ["away", "home"]);
});
