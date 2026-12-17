"use strict";

// The ball game between two friends' screens (src/friends/friends-ball.js):
// the path of the ball, the chance to miss, and whole rallies between two
// Clawds on one fake clock, their messages going through the real parser.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const {
  pathTo, missChance, catchFor, outerSideFor, bodyOnScreen, createRally, ANSWER_MS,
} = require("../src/friends/friends-ball");
const { parseMessage } = require("../src/friends/friends-protocol");
const themeLoader = require("../src/theme-loader");

themeLoader.init(path.join(__dirname, "..", "src"));
const THEME = themeLoader.loadTheme("clawd", { strict: true });

const range = (from, to, step) => {
  const out = [];
  for (let v = from; v <= to; v += step) out.push(v);
  return out;
};

// One clock for both PCs: each timer runs at its own time, in order.
function makeWorld() {
  let t = 0;
  let seq = 0;
  let queue = [];
  const order = (x, y) => x.at - y.at || x.seq - y.seq;
  const world = {
    now: () => t,
    timers: {
      setTimeout(fn, ms) {
        const h = { fn, at: t + Math.max(0, Number(ms) || 0), seq: seq++ };
        queue.push(h);
        return h;
      },
      clearTimeout(h) { queue = queue.filter((q) => q !== h); },
    },
    pending: () => queue.length,
    step() {
      if (!queue.length) return false;
      queue.sort(order);
      const h = queue.shift();
      t = h.at;
      h.fn();
      return true;
    },
    // Runs timers one by one until `cond` holds (it must, within `limit`).
    until(cond, limit = 200_000) {
      for (let i = 0; i < limit; i++) {
        if (cond()) return;
        if (!world.step()) break;
      }
      assert.ok(cond(), "the world ran out before it happened");
    },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        queue.sort(order);
        if (!queue.length || queue[0].at > end) break;
        world.step();
      }
      t = end;
    },
    // On its own, a few hundred timers per turn of the event loop, until
    // nothing is left to run.
    auto() {
      let idle = 0;
      let steps = 0;
      const tick = () => {
        for (let i = 0; i < 400 && world.step(); i++) steps += 1;
        idle = queue.length ? 0 : idle + 1;
        if (idle < 5 && steps < 200_000) setImmediate(tick);
      };
      setImmediate(tick);
    },
  };
  return world;
}

// How long each part plays on the fake pet (the clawd theme's durations).
const DURATIONS = {
  catchHigh: 1400, catchBody: 1600, catchLow: 1600, pokeLeft: 2000, pokeRight: 2000,
  catchMissHigh: 2200, catchMissBody: 2200, catchMissLow: 2200, grumpy: 3500, landCheer: 2400,
};
const AREA = Object.freeze({ x: 0, y: 0, width: 1920, height: 1040 });
const BODY = Object.freeze({ x: 900, y: 900, width: 90, height: 60 });
const BALL = 60;

// One Clawd: his pet, his ball window and his rally. Messages to a friend go
// through JSON and parseMessage, and arrive 30 ms later.
function makeSide(world, name, id, { outer, random, personality = "balanced", latency = 30 }) {
  const side = {
    name, id, outer, peers: new Map(), played: [], social: [], sent: [], ends: [], refusals: [],
    stops: 0, refused: 0, busy: false, canPlay: true, canStart: true, offline: false,
    area: { ...AREA }, body: { ...BODY }, windows: 0, opened: 0, shown: false, at: null, trail: [], errors: [],
    onEnded: null, clockOffset: 0, // the wall clock of this PC, set back or forward
    outerAsked: [], // the friend each outerSide() was asked for
  };
  let scene = null;
  side.pet = {
    playSocial(parts, { onEnd } = {}) {
      if (side.busy || scene) {
        side.refused += 1;
        return false;
      }
      const keys = parts.map((p) => p.key);
      assert.ok(parts.every((p) => p.once === true), "every part plays once");
      side.played.push(keys);
      const me = { onEnd, timer: null };
      scene = me;
      const ms = keys.reduce((sum, key) => sum + (DURATIONS[key] || 1000), 0);
      me.timer = world.timers.setTimeout(() => {
        if (scene !== me) return;
        scene = null;
        if (onEnd) onEnd(true);
      }, ms);
      return true;
    },
    stopSocial() {
      if (!scene) return;
      const me = scene;
      scene = null;
      side.stops += 1;
      world.timers.clearTimeout(me.timer);
      if (me.onEnd) me.onEnd(false);
    },
    setSocial(on) { side.social.push(on); },
    duration: (key) => DURATIONS[key],
    scene: () => scene,
  };
  side.ball = {
    show(point) {
      if (!side.windows) {
        side.windows = 1;
        side.opened += 1;
      }
      side.shown = true;
      side.at = { ...point };
      side.trail.push({ ...point });
    },
    move(point) {
      if (!side.windows) side.errors.push("moved with no window");
      side.at = { ...point };
      side.trail.push({ ...point });
    },
    hide() { side.shown = false; },
    close() {
      side.windows = 0;
      side.shown = false;
    },
    size: () => BALL,
  };
  side.rally = createRally({
    send(friendId, message) {
      if (side.offline) return false;
      side.sent.push(message);
      const peer = side.peers.get(friendId);
      if (!peer) return true; // a friend who never answers
      const parsed = parseMessage(JSON.parse(JSON.stringify(message)));
      assert.ok(parsed, `a message the friend can read: ${JSON.stringify(message)}`);
      world.timers.setTimeout(() => peer.rally.receive(side.id, parsed), latency);
      return true;
    },
    pet: side.pet,
    ball: side.ball,
    getHostBounds: () => ({ ...side.body }),
    getWorkArea: () => ({ ...side.area }),
    // `outer` may be a function of the friend's id (the side he is on).
    outerSide: (friendId) => {
      side.outerAsked.push(friendId);
      return typeof side.outer === "function" ? side.outer(friendId) : side.outer;
    },
    random: () => random(),
    timers: world.timers,
    now: () => world.now() + side.clockOffset,
    onEnd: (result) => {
      side.ends.push(result);
      if (side.onEnded) side.onEnded(result);
    },
    canPlay: () => side.canPlay,
    canStart: () => side.canPlay && side.canStart,
    personality: () => personality,
    onRefused: (friendId) => side.refusals.push(friendId),
  });
  side.serve = (friendId) => side.rally.serve(friendId);
  side.ballWindows = () => side.windows;
  side.balls = () => side.sent.filter((m) => m.t === "ball");
  side.endsSent = () => side.sent.filter((m) => m.t === "ball-end");
  return side;
}

const A_ID = "a".repeat(16);
const B_ID = "b".repeat(16);

// Two friends, A (the ball leaves by the right) and B (by the left), whose
// dice make the ball numbered `missAt` the first one missed. `ended` resolves
// once both rallies reported their end; `ended.values` says who won, as "a"
// or "b".
function rallyPair({ missAt = 7, auto = true, personality = "balanced" } = {}) {
  const world = makeWorld();
  const dice = { r: 0.5 };
  const aim = (n) => {
    dice.r = (missChance(n - 1, personality) + missChance(n, personality)) / 2;
  };
  aim(missAt);
  const random = () => dice.r;
  const a = makeSide(world, "a", A_ID, { outer: "right", random, personality });
  const b = makeSide(world, "b", B_ID, { outer: "left", random, personality });
  a.peers.set(b.id, b);
  b.peers.set(a.id, a);
  a.id = A_ID;
  b.id = B_ID;
  let values = [];
  let resolve = null;
  const ended = new Promise((r) => { resolve = r; });
  ended.values = values;
  for (const [side, mine, theirs] of [[a, "a", "b"], [b, "b", "a"]]) {
    side.onEnded = ({ n, winner }) => {
      values.push({ n, winner: winner === "me" ? mine : winner === "friend" ? theirs : winner });
      if (values.length === 2 && resolve) resolve();
    };
  }
  if (auto) world.auto();
  return { a, b, ended, world, dice, aim };
}

test("the path starts and ends where it should and goes over the top", () => {
  const path = pathTo({ from: { x: 0, y: 500 }, to: { x: 900, y: 700 }, ms: 1000 });
  assert.deepEqual([path(0), path(1000)], [{ x: 0, y: 500 }, { x: 900, y: 700 }]);
  assert.ok(Math.min(...range(0, 1000, 10).map((t) => path(t).y)) <= 440);
});

test("a path is one smooth arc: across at an even pace, up once and down once", () => {
  const path = pathTo({ from: { x: 1000, y: 300 }, to: { x: 400, y: 300 }, ms: 800 });
  const points = range(0, 800, 8).map((t) => path(t));
  for (let i = 1; i < points.length; i++) assert.ok(points[i].x < points[i - 1].x, "always towards the target");
  const top = points.reduce((best, p, i) => (p.y < points[best].y ? i : best), 0);
  for (let i = 1; i <= top; i++) assert.ok(points[i].y <= points[i - 1].y, "up to the top");
  for (let i = top + 1; i < points.length; i++) assert.ok(points[i].y >= points[i - 1].y, "then down");
  assert.ok(points[top].y <= 300 - 60, "at least 60 px over the higher end");
  assert.deepEqual(path(-5), { x: 1000, y: 300 });
  assert.deepEqual(path(5000), { x: 400, y: 300 });
  const still = pathTo({ from: { x: 5, y: 6 }, to: { x: 7, y: 8 }, ms: 0 });
  assert.deepEqual([still(0), still(1)], [{ x: 5, y: 6 }, { x: 7, y: 8 }]);
});

test("the chance to miss grows 6 points a touch, up to 70%, a little less for the playful and more for the shy", () => {
  const close = (a, b) => Math.abs(a - b) < 1e-9;
  for (const [n, chance] of [[1, 0.02], [2, 0.08], [7, 0.38], [12, 0.68], [13, 0.7], [40, 0.7]]) {
    assert.ok(close(missChance(n, "balanced"), chance), `${n}: ${missChance(n, "balanced")}`);
  }
  assert.ok(close(missChance(3, "playful"), 0.11));
  assert.ok(close(missChance(3, "shy"), 0.17));
  assert.ok(close(missChance(3, "calm"), 0.14));
  assert.ok(close(missChance(30, "shy"), 0.73));
  assert.ok(close(missChance(30, "playful"), 0.67));
  assert.equal(missChance(1, "playful"), 0, "never below nothing");
  assert.ok(close(missChance(3, undefined), 0.14));
});

test("the height a ball comes in at says how he catches it", () => {
  assert.deepEqual([0, 0.2, 0.33, 0.34, 0.5, 0.66, 0.67, 0.9, 1].map(catchFor),
    ["high", "high", "high", "body", "body", "body", "low", "low", "low"]);
});

test("a rally counts touches on both sides and ends once", async () => {
  const { a, b, ended } = rallyPair({ missAt: 7 });
  a.serve(b.id);
  await ended;
  assert.deepEqual(ended.values, [{ n: 7, winner: "a" }, { n: 7, winner: "a" }]);
  assert.deepEqual([a.ballWindows(), b.ballWindows()], [0, 0]);
});

test("touches alternate, each side numbers the ball it sends, and the end is the missed ball", async () => {
  const { a, b, ended } = rallyPair({ missAt: 7 });
  assert.deepEqual(a.serve(b.id), { ok: true });
  assert.equal(a.rally.active(), true);
  await ended;
  assert.deepEqual(a.balls().map((m) => m.n), [1, 3, 5, 7]);
  assert.deepEqual(b.balls().map((m) => m.n), [2, 4, 6]);
  const rally = a.balls()[0].rally;
  assert.ok([...a.balls(), ...b.balls()].every((m) => m.rally === rally), "one rally id");
  assert.deepEqual(b.endsSent(), [{ t: "ball-end", rally, n: 7 }]);
  assert.deepEqual(a.endsSent(), [], "the winner says nothing more");
  assert.deepEqual(a.ends.map(({ friendId, n, winner }) => ({ friendId, n, winner })), [{ friendId: B_ID, n: 7, winner: "me" }]);
  assert.deepEqual(b.ends.map(({ friendId, n, winner }) => ({ friendId, n, winner })), [{ friendId: A_ID, n: 7, winner: "friend" }]);
  assert.deepEqual([a.rally.active(), b.rally.active()], [false, false]);
  assert.deepEqual([a.rally.state(), b.rally.state()], [null, null]);
  assert.deepEqual([a.opened, b.opened], [1, 1], "one ball window each, the whole rally");
  assert.deepEqual([a.errors, b.errors], [[], []]);
  // Faster as it goes, always inside the protocol's ranges.
  const speeds = [...a.balls(), ...b.balls()].sort((x, y) => x.n - y.n).map((m) => m.speed);
  for (let i = 1; i < speeds.length; i++) assert.ok(speeds[i] >= speeds[i - 1], JSON.stringify(speeds));
  assert.ok([...a.balls(), ...b.balls()].every((m) => m.y >= 0.1 && m.y <= 0.9 && m.speed > 0 && m.speed <= 1));
  // The pet is kept for the game, and let go once.
  assert.deepEqual([a.social, b.social], [[true, false], [true, false]]);
});

test("he catches high, at the belly or low by the height the ball comes in at, and pokes it back out his edge", () => {
  for (const [y, catchKey] of [[0.1, "catchHigh"], [0.5, "catchBody"], [0.9, "catchLow"]]) {
    const world = makeWorld();
    const b = makeSide(world, "b", B_ID, { outer: "left", random: () => 0.99 });
    b.rally.receive(A_ID, { t: "ball", rally: "r1", n: 1, y, speed: 0.5 });
    assert.equal(b.rally.active(), true);
    assert.deepEqual(b.rally.state(), { friendId: A_ID, n: 1 });
    // It comes in from outside his left edge, at that height of his screen.
    assert.deepEqual(b.trail[0], { x: AREA.x - BALL / 2, y: AREA.y + AREA.height * y });
    world.advance(5000);
    assert.deepEqual(b.played, [[catchKey, "pokeLeft"]], `y ${y}`);
    const sent = b.balls();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].rally, "r1");
    assert.equal(sent[0].n, 2);
    // ...and it leaves by the same edge, at the height it says.
    const last = b.trail.at(-1);
    assert.deepEqual(last, { x: AREA.x - BALL / 2, y: AREA.y + AREA.height * sent[0].y });
    assert.equal(b.shown, false, "on the friend's screen now");
    assert.equal(b.ballWindows(), 1, "kept for the rest of the rally");
    assert.deepEqual(b.rally.state(), { friendId: A_ID, n: 2 });
  }
  // The other way round: a ball out by the right edge is poked to the right.
  const world = makeWorld();
  const a = makeSide(world, "a", A_ID, { outer: "right", random: () => 0.99 });
  a.rally.receive(B_ID, { t: "ball", rally: "r2", n: 1, y: 0.5, speed: 1 });
  world.advance(5000);
  assert.deepEqual(a.played, [["catchBody", "pokeRight"]]);
  assert.deepEqual(a.trail[0], { x: AREA.x + AREA.width + BALL / 2, y: AREA.y + AREA.height / 2 });
});

test("the ball lands where he catches it: over his head, at his belly, at his feet", () => {
  const landing = {};
  for (const y of [0.1, 0.5, 0.9]) {
    const world = makeWorld();
    const b = makeSide(world, "b", B_ID, { outer: "left", random: () => 0.99 });
    b.rally.receive(A_ID, { t: "ball", rally: "r1", n: 1, y, speed: 0 });
    world.until(() => b.played.length === 1); // it landed: he catches it
    landing[catchFor(y)] = { ...b.at };
  }
  const { x, y, width, height } = BODY;
  assert.ok(landing.high.y < y, "above his head");
  assert.ok(landing.body.y > y + height * 0.3 && landing.body.y < y + height * 0.6, "at his belly");
  assert.ok(landing.low.y > y + height * 0.6 && landing.low.y < y + height, "at his feet");
  for (const point of Object.values(landing)) assert.ok(point.x > x && point.x < x + width, "in front of him");
});

test("a miss: catchMiss at that height, then grumpy, and the friend cheers", async () => {
  const { a, b, ended } = rallyPair({ missAt: 2 });
  a.serve(b.id);
  await ended;
  assert.deepEqual(ended.values, [{ n: 2, winner: "b" }, { n: 2, winner: "b" }]);
  const missKey = a.played.at(-1);
  assert.ok(/^catchMiss(High|Body|Low)$/.test(missKey[0]), JSON.stringify(a.played));
  assert.deepEqual(missKey.slice(1), ["grumpy"]);
  assert.deepEqual(a.played[0], ["pokeRight"], "his serve");
  assert.deepEqual(b.played.at(-1), ["landCheer"]);
  // The missed ball falls off the bottom of his screen before it goes.
  assert.ok(a.trail.at(-1).y > AREA.y + AREA.height, JSON.stringify(a.trail.at(-1)));
  assert.deepEqual([a.ballWindows(), b.ballWindows()], [0, 0]);
});

test("in a long rally the winner still cheers: his last poke is cut for it", async () => {
  // Fast balls late in a rally land the friend's miss while our poke still
  // plays: the cheer must not be refused for it.
  // (The dice can aim a miss up to ball 13: past it the chance stays at 70%.)
  for (const missAt of [9, 10, 11, 12, 13]) {
    const { a, b, ended } = rallyPair({ missAt });
    a.serve(b.id);
    await ended;
    const winner = missAt % 2 === 0 ? b : a;
    const loser = winner === a ? b : a;
    assert.equal(ended.values[0].winner, winner === a ? "a" : "b", `${missAt}`);
    assert.deepEqual(winner.played.at(-1), ["landCheer"], `${missAt}: ${JSON.stringify(winner.played.slice(-3))}`);
    assert.deepEqual(loser.played.at(-1).slice(-1), ["grumpy"], `${missAt}`);
    assert.deepEqual([a.ballWindows(), b.ballWindows()], [0, 0]);
  }
});

test("a rally called off midway ends on both sides with no score and no ball left", async (t) => {
  await t.test("work in the middle", () => {
    const { a, b, world } = rallyPair({ missAt: 60, auto: false });
    a.serve(b.id);
    world.until(() => b.played.length === 2 && b.pet.scene() !== null); // B is catching ball 3
    assert.equal(b.rally.active(), true);
    b.canPlay = false; // an agent started working on B's PC
    world.advance(600);
    assert.deepEqual([a.rally.active(), b.rally.active()], [false, false]);
    assert.deepEqual([a.ends, b.ends], [[], []]);
    assert.deepEqual([a.ballWindows(), b.ballWindows()], [0, 0]);
    assert.equal(b.endsSent().length, 1);
    assert.deepEqual([a.refusals, b.refusals], [[], []], "they played: no refusal");
    assert.deepEqual(b.endsSent().map((m) => m.n), [4], "one past the ball he got");
    world.advance(30_000);
    assert.deepEqual([a.ends, b.ends, a.endsSent()], [[], [], []], "and nothing more");
  });
  await t.test("a visit coming (the service cancels the rally)", () => {
    for (const who of ["a", "b"]) {
      const pair = rallyPair({ missAt: 60, auto: false });
      pair.a.serve(pair.b.id);
      pair.world.until(() => pair.b.pet.scene() !== null);
      const side = pair[who];
      assert.equal(side.rally.cancel(), true);
      assert.equal(side.rally.cancel(), false, "once");
      pair.world.advance(30_000);
      assert.deepEqual([pair.a.ends, pair.b.ends], [[], []], who);
      assert.deepEqual([pair.a.rally.active(), pair.b.rally.active()], [false, false], who);
      assert.deepEqual([pair.a.ballWindows(), pair.b.ballWindows()], [0, 0], who);
    }
  });
  await t.test("the friend going offline", () => {
    const { a, b, world } = rallyPair({ missAt: 60, auto: false });
    a.serve(b.id);
    world.until(() => b.rally.active());
    a.offline = true;
    b.offline = true;
    a.rally.friendOffline(B_ID);
    b.rally.friendOffline(A_ID);
    assert.deepEqual([a.rally.active(), b.rally.active()], [false, false]);
    world.advance(30_000);
    assert.deepEqual([a.ends, b.ends], [[], []]);
    assert.deepEqual([a.ballWindows(), b.ballWindows()], [0, 0]);
    assert.deepEqual([a.endsSent(), b.endsSent()], [[], []], "nobody to tell");
  });
  await t.test("6 s with no answer", () => {
    const world = makeWorld();
    const a = makeSide(world, "a", A_ID, { outer: "right", random: () => 0.5 });
    a.serve(B_ID); // nobody on the other end
    world.until(() => a.balls().length === 1);
    const [ball] = a.balls();
    assert.equal(ball.n, 1);
    assert.equal(a.rally.active(), true);
    world.advance(ANSWER_MS - 100);
    assert.equal(a.rally.active(), true, "still waiting");
    world.advance(200);
    assert.equal(a.rally.active(), false);
    assert.deepEqual(a.endsSent(), [{ t: "ball-end", rally: ball.rally, n: 1 }]);
    assert.deepEqual(a.ends, []);
    assert.equal(a.ballWindows(), 0);
    assert.deepEqual(a.refusals, [B_ID], "the friend never played: said once");
  });
  await t.test("a called-off end is never read as a miss, even when it crosses a ball", () => {
    // B calls it off while the ball is his (he got 3, has not sent 4): he
    // says 4. A, waiting on 3, must not count it.
    const world = makeWorld();
    const a = makeSide(world, "a", A_ID, { outer: "right", random: () => 0.99 });
    a.rally.receive(B_ID, { t: "ball", rally: "r1", n: 2, y: 0.5, speed: 0.5 });
    assert.equal(a.rally.active(), false, "a ball 2 of a rally he does not know");
    assert.deepEqual(a.endsSent(), [{ t: "ball-end", rally: "r1", n: 3 }], "ends it on the other side");
    a.sent.length = 0;
    a.serve(B_ID);
    world.until(() => a.balls().length === 1);
    const rally = a.balls()[0].rally;
    a.rally.receive(B_ID, { t: "ball-end", rally, n: 2 });
    assert.equal(a.rally.active(), false);
    assert.deepEqual(a.ends, [], "n 2 while waiting on 1: called off");
    // A calls it off while waiting on his ball 3, and B's 4 crosses it:
    // B, now waiting on 4, hears 3 and does not count it either.
    const pair = rallyPair({ missAt: 60, auto: false });
    pair.a.serve(pair.b.id);
    pair.world.until(() => pair.a.balls().length === 2);
    pair.world.until(() => pair.b.balls().length === 2); // B sent 4: A has not heard it yet
    pair.a.rally.cancel();
    assert.deepEqual(pair.a.endsSent().map((m) => m.n), [3]);
    pair.world.advance(30_000);
    assert.deepEqual([pair.a.ends, pair.b.ends], [[], []]);
    assert.deepEqual([pair.a.rally.active(), pair.b.rally.active()], [false, false]);
    assert.deepEqual(pair.b.endsSent(), [], "A already ended: nothing to tell him");
  });
});

test("the ball window is closed whatever ends the rally, and the pet's part is stopped only when it is ours", () => {
  const { a, b, world } = rallyPair({ missAt: 60, auto: false });
  a.serve(b.id);
  world.until(() => b.pet.scene() !== null);
  assert.ok(b.pet.scene(), "B plays his catch");
  b.rally.cancel();
  assert.equal(b.stops, 1, "his catch stopped");
  assert.equal(b.ballWindows(), 0);
  // A friend's scene that is not the rally's is never stopped.
  const pair = rallyPair({ missAt: 60, auto: false });
  pair.a.serve(pair.b.id);
  pair.world.until(() => pair.a.balls().length === 1);
  pair.world.until(() => pair.a.pet.scene() === null); // A's poke is over: he waits
  pair.a.pet.playSocial([{ key: "greet", once: true }], {}); // a friend waved meanwhile
  pair.a.rally.cancel();
  assert.equal(pair.a.stops, 0);
});

test("a rally's end says with whom, how many touches and who won; the record is the service's", () => {
  const pair = rallyPair({ missAt: 5, auto: false });
  const { a, b, world } = pair;
  const play = (missAt) => {
    world.advance(20_001); // B rests after each rally A served him
    pair.aim(missAt);
    const before = a.ends.length;
    assert.deepEqual(a.serve(b.id), { ok: true });
    world.until(() => a.ends.length > before && b.ends.length > before);
    world.until(() => world.pending() === 0); // both pets done cheering and sulking
  };
  play(5);
  play(3);
  assert.deepEqual(a.ends, [{ friendId: B_ID, n: 5, winner: "me" }, { friendId: B_ID, n: 3, winner: "me" }]);
  assert.deepEqual(b.ends, [{ friendId: A_ID, n: 5, winner: "friend" }, { friendId: A_ID, n: 3, winner: "friend" }]);
  assert.equal("record" in a.rally, false, "no record kept here: the friends file has it (recordBall)");
});

test("a friend's serves have a budget: 20 s of rest after each of his rallies, and 6 heard in 10 minutes", () => {
  // A friend who serves again the moment each rally ends cannot keep our pet
  // catching: past either limit his serve is turned down (ball-end, no
  // score), with no window, nothing played and no bubble.
  const C_ID = "c".repeat(16);
  const world = makeWorld();
  const b = makeSide(world, "b", B_ID, { outer: "left", random: () => 0.99 }); // he never misses
  let k = 0;
  const serveFrom = (friend = A_ID) => {
    const rally = `r${++k}`;
    b.rally.receive(friend, { t: "ball", rally, n: 1, y: 0.5, speed: 0.5 });
    return rally;
  };
  // B returns it, and the friend misses it: the rally ends with a score.
  const playOut = (rally, friend = A_ID) => {
    world.until(() => b.balls().some((m) => m.rally === rally));
    b.rally.receive(friend, { t: "ball-end", rally, n: 2 });
    assert.equal(b.rally.active(), false);
  };
  const turnedDown = (rally, label) => {
    assert.equal(b.rally.active(), false, label);
    assert.deepEqual(b.endsSent().at(-1), { t: "ball-end", rally, n: 2 }, label);
  };

  playOut(serveFrom());
  assert.equal(b.ends.length, 1, "scored");
  const endedAt = world.now();
  const before = { opened: b.opened, played: b.played.length, social: b.social.length };
  turnedDown(serveFrom(), "again at once: he rests");
  assert.deepEqual({ opened: b.opened, played: b.played.length, social: b.social.length }, before,
    "no window, no catch, the pet not even held");
  assert.equal(b.ends.length, 1, "no score");
  assert.deepEqual(b.refusals, [], "and no bubble here");

  // Another friend is not held by A's rest; his rally called off midway
  // (work, a visit) is a rally that ended too: C rests, not A.
  serveFrom(C_ID);
  assert.equal(b.rally.active(), true, "each friend has his own");
  b.rally.cancel();
  turnedDown(serveFrom(C_ID), "C rests after his rally was called off");

  world.advance(endedAt + 19_999 - world.now());
  turnedDown(serveFrom(), "19.999 s after: still resting");
  world.advance(2);
  playOut(serveFrom()); // the 2nd heard in this window
  // Up to 6 in 10 minutes, each after its 20 s of rest.
  for (let heard = 3; heard <= 6; heard++) {
    world.advance(20_001);
    playOut(serveFrom());
  }
  assert.equal(b.ends.length, 6);
  world.advance(20_001);
  turnedDown(serveFrom(), "a 7th within 10 minutes");
  world.advance(20_001);
  turnedDown(serveFrom(), "still");
  // Once the first one heard is 10 minutes old, one more is.
  world.advance(600_001 - world.now());
  const r = serveFrom();
  assert.equal(b.rally.active(), true, "heard again");
  playOut(r);

  // Serves that come while a rally is on, and balls past the first, cost
  // nothing: they are turned down before they are counted.
  const w2 = makeWorld();
  const b2 = makeSide(w2, "b", B_ID, { outer: "left", random: () => 0.99 });
  b2.rally.receive(C_ID, { t: "ball", rally: "c1", n: 1, y: 0.5, speed: 0.5 });
  for (let i = 1; i <= 8; i++) b2.rally.receive(A_ID, { t: "ball", rally: `a${i}`, n: 1, y: 0.5, speed: 0.5 });
  b2.rally.receive(A_ID, { t: "ball", rally: "a3", n: 3, y: 0.5, speed: 0.5 });
  assert.deepEqual(b2.rally.state(), { friendId: C_ID, n: 1 });
  b2.rally.cancel();
  b2.rally.receive(A_ID, { t: "ball", rally: "a9", n: 1, y: 0.5, speed: 0.5 });
  assert.deepEqual(b2.rally.state(), { friendId: A_ID, n: 1 }, "A's first heard serve");
});

test("the wall clock set back (or forward) while the ball flies neither freezes it nor holds the pet", () => {
  // Coming in: the clock goes back an hour mid-flight. The ball flies on at
  // its own pace, he catches it and sends it back.
  const world = makeWorld();
  const b = makeSide(world, "b", B_ID, { outer: "left", random: () => 0.99 });
  b.rally.receive(A_ID, { t: "ball", rally: "r1", n: 1, y: 0.5, speed: 0.5 });
  world.advance(200);
  const at = { ...b.at };
  b.clockOffset = -3_600_000;
  world.advance(100);
  assert.ok(b.at.x > at.x, `the ball still moves on towards him: ${JSON.stringify([at, b.at])}`);
  world.until(() => b.balls().length === 1, 2000);
  assert.deepEqual(b.played, [["catchBody", "pokeLeft"]]);
  assert.equal(b.balls()[0].n, 2, "and goes back out");
  // Set forward a day while it flies out: it does not jump to the edge.
  const out = makeWorld();
  const a = makeSide(out, "a", A_ID, { outer: "right", random: () => 0.5 });
  assert.deepEqual(a.serve(B_ID), { ok: true });
  out.until(() => a.trail.length >= 3);
  a.clockOffset = 86_400_000;
  out.advance(16);
  assert.equal(a.balls().length, 0, "still on its way");
  out.until(() => a.balls().length === 1, 2000);
  // Missed, and set back while it falls off the screen: the rally still
  // ends, the friend's win counted, and the pet is let go.
  const drop = makeWorld();
  const c = makeSide(drop, "c", B_ID, { outer: "left", random: () => 0 });
  c.rally.receive(A_ID, { t: "ball", rally: "r2", n: 1, y: 0.5, speed: 0.5 });
  drop.until(() => c.endsSent().length === 1, 2000); // the miss is said as the ball bounces off him
  c.clockOffset = -3_600_000;
  drop.until(() => !c.rally.active(), 2000);
  assert.deepEqual(c.ends.map((e) => [e.n, e.winner]), [[1, "friend"]]);
  assert.deepEqual([c.ballWindows(), c.social], [0, [true, false]]);
});

test("a pet in mini mode or hidden does not play", () => {
  const world = makeWorld();
  const a = makeSide(world, "a", A_ID, { outer: "right", random: () => 0.5 });
  a.canPlay = false;
  assert.deepEqual(a.serve(B_ID), { ok: false, reason: "cannot" });
  assert.deepEqual([a.sent, a.played, a.opened, a.rally.active()], [[], [], 0, false]);
  // Free, but something else is on (a visit, an invitation): no new rally.
  a.canPlay = true;
  a.canStart = false;
  assert.deepEqual(a.serve(B_ID), { ok: false, reason: "cannot" });
  a.rally.receive(B_ID, { t: "ball", rally: "r1", n: 1, y: 0.5, speed: 0.5 });
  assert.deepEqual(a.endsSent(), [{ t: "ball-end", rally: "r1", n: 2 }], "the serve is turned down");
  assert.equal(a.opened, 0);
  // The pet cannot start a scene (his menu is open): no serve either.
  a.canStart = true;
  a.busy = true;
  assert.deepEqual(a.serve(B_ID), { ok: false, reason: "cannot" });
  assert.deepEqual([a.opened, a.rally.active(), a.balls()], [0, false, []]);

  // The friend's pet is hidden: our serve comes back called off, no score.
  const pair = rallyPair({ missAt: 60, auto: false });
  pair.b.canPlay = false;
  pair.a.serve(pair.b.id);
  pair.world.advance(10_000);
  assert.deepEqual([pair.a.rally.active(), pair.a.ends, pair.b.opened], [false, [], 0]);
  assert.deepEqual(pair.a.refusals, [B_ID]);
  assert.equal(pair.a.ballWindows(), 0);
});

test("a serve whose scene ends before it starts (the renderer is gone) serves nothing", () => {
  const world = makeWorld();
  const a = makeSide(world, "a", A_ID, { outer: "right", random: () => 0.5 });
  a.pet.playSocial = (parts, { onEnd }) => {
    onEnd(false);
    return true;
  };
  assert.deepEqual(a.serve(B_ID), { ok: false, reason: "cannot" });
  world.advance(10_000);
  assert.deepEqual([a.sent, a.opened, a.social, a.rally.active(), world.pending()], [[], 0, [], false, 0]);
});

test("one rally at a time: a second serve is turned down, and two crossed serves both end clean", () => {
  const world = makeWorld();
  const a = makeSide(world, "a", A_ID, { outer: "right", random: () => 0.5 });
  assert.deepEqual(a.serve(B_ID), { ok: true });
  assert.deepEqual(a.serve("c".repeat(16)), { ok: false, reason: "playing" });
  a.rally.receive("c".repeat(16), { t: "ball", rally: "rc", n: 1, y: 0.5, speed: 0.5 });
  assert.deepEqual(a.endsSent(), [{ t: "ball-end", rally: "rc", n: 2 }]);
  assert.deepEqual(a.rally.state(), { friendId: B_ID, n: 0 });

  const pair = rallyPair({ missAt: 60, auto: false });
  pair.a.serve(pair.b.id);
  pair.b.serve(pair.a.id);
  pair.world.advance(20_000);
  assert.deepEqual([pair.a.rally.active(), pair.b.rally.active()], [false, false]);
  assert.deepEqual([pair.a.ends, pair.b.ends], [[], []]);
  assert.deepEqual([pair.a.ballWindows(), pair.b.ballWindows()], [0, 0]);
});

test("dragging the pet moves the target of the next ball, not of the one in the air", () => {
  const { a, b, world } = rallyPair({ missAt: 60, auto: false });
  a.serve(b.id);
  world.until(() => a.trail.length >= 3); // the ball just left A's paw
  const flying = a.trail.length;
  a.body = { ...BODY, x: 300 }; // A is dragged away while his ball flies out
  world.until(() => a.balls().length === 1);
  const out = a.trail.slice(flying);
  assert.ok(out.length > 10 && out.every((p) => p.x > BODY.x), "his ball goes on from where he poked it");
  // B gets it, and is dragged a little while it flies in: it lands where it
  // was aimed and he still catches it.
  world.until(() => b.trail.length >= 3);
  const aimed = { ...BODY };
  b.body = { ...BODY, x: BODY.x + 20 };
  world.until(() => b.played.length === 1);
  assert.ok(/^catch(High|Body|Low)$/.test(b.played[0][0]), JSON.stringify(b.played));
  assert.ok(b.at.x > aimed.x && b.at.x < aimed.x + aimed.width, `where it was aimed: ${JSON.stringify(b.at)}`);
  // The ball comes back to A where he is now.
  world.until(() => a.played.length === 2);
  assert.ok(a.at.x > 300 && a.at.x < 300 + BODY.width, `aimed at where A is now: ${JSON.stringify(a.at)}`);
  // Dragged far away while a ball flies in: it lands where he was, and he misses it.
  const pair = rallyPair({ missAt: 60, auto: false });
  pair.a.serve(pair.b.id);
  pair.world.until(() => pair.b.trail.length >= 3);
  pair.b.body = { ...BODY, x: 200 };
  pair.world.until(() => pair.b.played.length === 1);
  assert.ok(/^catchMiss/.test(pair.b.played[0][0]), JSON.stringify(pair.b.played));
  assert.ok(pair.b.at.x > BODY.x, "the ball came down where he had been");
  pair.world.until(() => pair.a.ends.length === 1);
  assert.deepEqual(pair.a.ends.map((e) => [e.n, e.winner]), [[1, "me"]]);
});

test("the edge the ball leaves by: an outer one, with more room when both are", () => {
  const one = [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
  const area = one[0].workArea;
  assert.equal(outerSideFor({ displays: one, workArea: area, body: { x: 1500, y: 900, width: 90, height: 60 } }), "left");
  assert.equal(outerSideFor({ displays: one, workArea: area, body: { x: 200, y: 900, width: 90, height: 60 } }), "right");
  const two = [
    ...one,
    { bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 0, width: 1920, height: 1040 } },
  ];
  // A second monitor on the right: the ball never flies onto it.
  assert.equal(outerSideFor({ displays: two, workArea: area, body: { x: 200, y: 900, width: 90, height: 60 } }), "left");
  assert.equal(outerSideFor({ displays: two, workArea: two[1].workArea, body: { x: 3500, y: 900, width: 90, height: 60 } }), "right");
  // Between two monitors: the side with more room.
  const three = [
    { bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, workArea: { x: -1920, y: 0, width: 1920, height: 1040 } },
    ...two,
  ];
  assert.equal(outerSideFor({ displays: three, workArea: area, body: { x: 1500, y: 900, width: 90, height: 60 } }), "left");
  assert.equal(outerSideFor({ displays: [], workArea: area, body: null }), "right");
});

test("the edge the ball leaves by: the side the friend is on when that edge is outer, else as before", () => {
  const one = [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
  const area = one[0].workArea;
  const nearRight = { x: 1500, y: 900, width: 90, height: 60 }; // more room on his left
  const nearLeft = { x: 200, y: 900, width: 90, height: 60 };
  // One monitor: both edges are outer, and the friend's side wins over the room.
  assert.equal(outerSideFor({ displays: one, workArea: area, body: nearRight, prefer: "right" }), "right");
  assert.equal(outerSideFor({ displays: one, workArea: area, body: nearLeft, prefer: "left" }), "left");
  // Either side, or anything else: exactly as before.
  for (const prefer of [null, undefined, "up", 1, {}]) {
    assert.equal(outerSideFor({ displays: one, workArea: area, body: nearRight, prefer }), "left", String(prefer));
    assert.equal(outerSideFor({ displays: one, workArea: area, body: nearLeft, prefer }), "right", String(prefer));
  }
  // A second monitor of ours on the right: a friend set on the right is past
  // the seam, so the ball goes out by the other outer edge, never onto it.
  const two = [
    ...one,
    { bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 0, width: 1920, height: 1040 } },
  ];
  assert.equal(outerSideFor({ displays: two, workArea: area, body: nearRight, prefer: "right" }), "left");
  assert.equal(outerSideFor({ displays: two, workArea: area, body: nearLeft, prefer: "left" }), "left");
  assert.equal(outerSideFor({ displays: two, workArea: two[1].workArea, body: { x: 2100, y: 900, width: 90, height: 60 }, prefer: "right" }), "right");
  assert.equal(outerSideFor({ displays: two, workArea: two[1].workArea, body: { x: 2100, y: 900, width: 90, height: 60 }, prefer: "left" }), "right");
  // Between two monitors, no outer edge: the side with more room, as before.
  const three = [
    { bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, workArea: { x: -1920, y: 0, width: 1920, height: 1040 } },
    ...two,
  ];
  assert.equal(outerSideFor({ displays: three, workArea: area, body: nearRight, prefer: "right" }), "left");
  assert.equal(outerSideFor({ displays: three, workArea: area, body: nearLeft, prefer: "left" }), "right");
});

test("with each friend the ball goes out and comes in by the edge the rally is asked for him", () => {
  const C_ID = "c".repeat(16);
  const world = makeWorld();
  const sides = { [B_ID]: "left", [C_ID]: "right" };
  const a = makeSide(world, "a", A_ID, { outer: (id) => sides[id], random: () => 0.99 });
  const leftEdge = AREA.x - BALL / 2;
  const rightEdge = AREA.x + AREA.width + BALL / 2;
  // B's ball comes in by the left edge, and goes back out by it.
  a.rally.receive(B_ID, { t: "ball", rally: "r1", n: 1, y: 0.5, speed: 0.5 });
  assert.deepEqual(a.trail[0], { x: leftEdge, y: AREA.y + AREA.height / 2 });
  world.until(() => a.balls().length === 1);
  assert.deepEqual(a.played, [["catchBody", "pokeLeft"]]);
  assert.equal(a.trail.at(-1).x, leftEdge);
  assert.ok(a.outerAsked.length > 0 && a.outerAsked.every((id) => id === B_ID), `asked for B (${a.outerAsked})`);
  assert.equal(a.rally.cancel(), true);
  // Our serve to C: poked to the right, out by the right edge.
  a.outerAsked.length = 0;
  a.played.length = 0;
  assert.deepEqual(a.serve(C_ID), { ok: true });
  world.until(() => a.balls().length === 2);
  assert.deepEqual(a.played, [["pokeRight"]]);
  assert.equal(a.trail.at(-1).x, rightEdge);
  assert.ok(a.outerAsked.length > 0 && a.outerAsked.every((id) => id === C_ID), `asked for C (${a.outerAsked})`);
});

test("the pet's body on screen, from the clawd theme's layout", () => {
  const bounds = { x: 100, y: 200, width: 200, height: 200 };
  const body = bodyOnScreen(THEME, bounds);
  assert.ok(body, "found");
  assert.ok(body.x > bounds.x && body.x + body.width < bounds.x + bounds.width, JSON.stringify(body));
  assert.ok(body.y > bounds.y && body.y + body.height <= bounds.y + bounds.height, JSON.stringify(body));
  assert.ok(body.width > bounds.width * 0.25 && body.width < bounds.width * 0.75, JSON.stringify(body));
  const twice = bodyOnScreen(THEME, { x: 100, y: 200, width: 400, height: 400 });
  assert.ok(Math.abs(twice.width - body.width * 2) < 1e-6, "scales with the pet");
  assert.equal(bodyOnScreen(null, bounds), null);
  assert.equal(bodyOnScreen(THEME, null), null);
});

test("a disposed rally ends what is under way, tells the friend, and starts nothing more", () => {
  const { a, b, world } = rallyPair({ missAt: 60, auto: false });
  a.serve(b.id);
  world.until(() => a.balls().length === 1);
  a.rally.dispose();
  assert.equal(a.ballWindows(), 0);
  assert.equal(a.endsSent().length, 1);
  world.advance(10_000);
  assert.deepEqual([a.rally.active(), b.rally.active(), a.ends, b.ends], [false, false, [], []]);
  assert.deepEqual(a.serve(b.id), { ok: false, reason: "off" });
  b.serve(a.id);
  world.advance(10_000);
  assert.equal(a.opened, 1, "a disposed rally opens no ball");
  assert.equal(world.pending(), 0, "and leaves no timer");
});
