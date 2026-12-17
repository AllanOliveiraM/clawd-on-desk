"use strict";

// Clawd Amigos phase C, the throw between PCs (spec 7): with gravity on, a
// strong throw at an outer edge of the screen asks a friend as Clawd leaves
// the hand. A yes before the wall: he goes through and lands spinning on the
// friend's screen. No yes in time: he bounces as always, and the friend's
// screen gets nobody. Covers the visit (src/friends/friends-visit.js), the
// message (friends-protocol.js), the service's choice of friend, the guest's
// flight (guest-window.js fly) and main.js's edge and travel checks.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { createVisits, pickThrowTarget, THROW_MIN_SPEED } = require("../src/friends/friends-visit");
const { parseMessage } = require("../src/friends/friends-protocol");
const { createFriendsService } = require("../src/friends/friends-service");
const { createIdentity, identityId } = require("../src/friends/friends-channel");
const { createGuestWindow } = require("../src/friends/guest-window");
const { resolveHorizontalEdgeContext } = require("../src/display-edge");
const themeLoader = require("../src/theme-loader");

const ROOT = path.resolve(__dirname, "..");
themeLoader.init(path.join(ROOT, "src"));
const THEME = themeLoader.loadTheme("clawd", { strict: true });

const A = "0a0a0a0a0a0a0a0a";
const B = "0b0b0b0b0b0b0b0b";
const LATENCY_MS = 5;

// Timers and intervals that move only when the test says so; between two
// timers every pending promise callback runs, as in the real event loop.
function fakeClock(start = Date.UTC(2026, 11, 16, 15, 0, 0)) {
  let time = start;
  let nextId = 1;
  const pending = new Map();
  const add = (fn, ms, repeat) => {
    const id = nextId++;
    const delay = Math.max(0, Number(ms) || 0);
    pending.set(id, { fn, at: time + delay, every: Math.max(1, delay), repeat });
    return id;
  };
  const timers = {
    setTimeout: (fn, ms) => add(fn, ms, false),
    clearTimeout: (id) => { pending.delete(id); },
    setInterval: (fn, ms) => add(fn, ms, true),
    clearInterval: (id) => { pending.delete(id); },
  };
  const settle = async () => {
    for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  async function advance(ms) {
    const end = time + ms;
    await settle();
    for (;;) {
      let next = null;
      for (const [id, timer] of pending) {
        if (timer.at > end) continue;
        if (!next || timer.at < next.timer.at || (timer.at === next.timer.at && id < next.id)) next = { id, timer };
      }
      if (!next) break;
      time = Math.max(time, next.timer.at);
      if (next.timer.repeat) next.timer.at = time + next.timer.every;
      else pending.delete(next.id);
      next.timer.fn();
      await settle();
    }
    time = end;
    await settle();
  }
  return { timers, now: () => time, advance, settle, count: () => pending.size };
}

function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── whom he is thrown to ──

test("several friends could catch him: the most points, then the latest visit, then the first online", () => {
  assert.equal(pickThrowTarget([]), null);
  assert.equal(pickThrowTarget(null), null);
  assert.equal(pickThrowTarget([{ id: "a" }]), "a");
  assert.equal(pickThrowTarget([
    { id: "a", points: 3, lastVisitAt: 900 },
    { id: "b", points: 12, lastVisitAt: 100 },
    { id: "c", points: 7, lastVisitAt: 2000 },
  ]), "b", "the most points");
  assert.equal(pickThrowTarget([
    { id: "a", points: 5, lastVisitAt: 100 },
    { id: "b", points: 5, lastVisitAt: 300 },
    { id: "c", points: 2, lastVisitAt: 900 },
  ]), "b", "a tie goes to the latest visit");
  assert.equal(pickThrowTarget([
    { id: "a", points: 0, lastVisitAt: null },
    { id: "b", points: 0, lastVisitAt: 50 },
  ]), "b", "never visited counts as the oldest");
  assert.equal(pickThrowTarget([
    { id: "a", points: 0, lastVisitAt: null },
    { id: "b", points: 0, lastVisitAt: null },
  ]), "a", "then the first online");
  assert.equal(pickThrowTarget([null, { id: "" }, { id: 7 }, { id: "z", points: "lots" }]), "z", "junk is skipped; bad points count 0");
});

// ── the message ──

test("visit-start carries the flight of a thrown visit, checked, and nothing else", () => {
  const fly = { side: "right", vx: 2600, vy: -300.5, y: 0.35 };
  assert.deepEqual(parseMessage({ t: "visit-start", visitId: "v1", fly }), { t: "visit-start", visitId: "v1", fly });
  assert.deepEqual(parseMessage({ t: "visit-start", visitId: "v1" }), { t: "visit-start", visitId: "v1" }, "a box visit");
  for (const bad of [
    { ...fly, side: "up" }, { ...fly, vx: "fast" }, { ...fly, vy: Infinity }, { ...fly, y: 1.2 }, { ...fly, y: -0.1 },
    { ...fly, vx: 1e6 }, [fly], "fly", null,
  ]) {
    assert.deepEqual(parseMessage({ t: "visit-start", visitId: "v1", fly: bad }), { t: "visit-start", visitId: "v1" }, JSON.stringify(bad));
  }
  const extra = parseMessage({ t: "visit-start", visitId: "v1", fly: { ...fly, secret: "x" }, other: 1 });
  assert.deepEqual(extra, { t: "visit-start", visitId: "v1", fly });
});

// ── two Clawds on one line ──

// The companion runtime as a visit uses it: thrown, he is in the box at once.
function fakePet(clock) {
  const pet = { log: [], away: null, refuse: false, scene: null };
  pet.startAway = (options = {}) => {
    pet.log.push(["startAway", options.thrown === true]);
    if (pet.refuse) return false;
    const trip = { onEnded: options.onEnded, timer: null, out: false };
    pet.away = trip;
    if (options.thrown === true) options.onAway();
    else trip.timer = clock.timers.setTimeout(() => options.onAway(), 2600);
    return true;
  };
  pet.endAway = () => {
    pet.log.push(["endAway"]);
    const trip = pet.away;
    if (!trip || trip.out) return;
    trip.out = true;
    clock.timers.clearTimeout(trip.timer);
    clock.timers.setTimeout(() => {
      pet.away = null;
      trip.onEnded("home");
    }, 2400);
  };
  pet.playSocial = (parts, { onEnd } = {}) => {
    if (pet.scene) return false;
    const scene = { onEnd };
    pet.scene = scene;
    pet.log.push(["play", parts[0].key]);
    scene.timer = clock.timers.setTimeout(() => {
      if (pet.scene !== scene) return;
      pet.scene = null;
      onEnd(true);
    }, 1000);
    return true;
  };
  pet.stopSocial = () => {
    const scene = pet.scene;
    pet.scene = null;
    if (scene) {
      clock.timers.clearTimeout(scene.timer);
      scene.onEnd(false);
    }
  };
  pet.setSocial = (on) => pet.log.push(["setSocial", on]);
  return pet;
}

// The guest window as the visit uses it; fly takes 1.5 s.
function fakeGuest(clock) {
  const g = { acts: [], flown: [], closed: false, flyResult: true };
  const timed = (entry, ms, result = true) => new Promise((resolve) => {
    if (g.closed) {
      resolve(false);
      return;
    }
    g.acts.push(entry);
    clock.timers.setTimeout(() => resolve(!g.closed && result), ms);
  });
  g.open = (args) => {
    g.openedWith = args;
    return timed({ kind: "open" }, 30);
  };
  g.fly = (args) => {
    g.flown.push(args);
    return timed({ kind: "fly" }, 1500, g.flyResult);
  };
  g.play = (key) => timed({ kind: "play", key }, 800);
  g.walk = (style, place) => timed({ kind: "walk", place }, 800);
  g.side = () => "right";
  g.wear = () => {};
  g.leave = () => {
    g.acts.push({ kind: "leave" });
    return new Promise((resolve) => clock.timers.setTimeout(() => {
      g.close();
      resolve();
    }, 1000));
  };
  g.close = () => { g.closed = true; };
  g.windows = () => [];
  g.played = () => g.acts.map((a) => (a.kind === "play" ? a.key : a.kind));
  return g;
}

function world() {
  const clock = fakeClock();
  const log = [];
  const nodes = {};
  function deliver(from, to, message) {
    const parsed = parseMessage(JSON.parse(JSON.stringify(message)));
    assert.ok(parsed, `not a valid message on the wire: ${JSON.stringify(message)}`);
    log.push({ from, to, ...parsed });
    clock.timers.setTimeout(() => {
      const node = nodes[to];
      if (node && !node.deaf) node.visits.receive(from, { ...parsed });
    }, LATENCY_MS);
    return true;
  }
  [A, B].forEach((id, index) => {
    const node = {
      id, can: { host: true, travel: true }, travelAsked: [], guests: [], refused: [], deaf: false, noVisits: false,
      flyResult: true, sideOf: {}, // the side of this screen each friend's is on, as set here
      seam: null, // an edge of this screen with another of its monitors past it
      outerAsked: [], // what outerSide was asked with
    };
    node.pet = fakePet(clock);
    node.visits = createVisits({
      selfId: id,
      send: (to, message) => deliver(id, to, message),
      isOnline: (to) => !!nodes[to],
      getFriend: (friendId) => (friendId !== id && (friendId === A || friendId === B)
        ? {
          name: `Clawd ${friendId.slice(0, 2)}`, look: { head: "beanie" }, personality: "balanced", visits: !node.noVisits,
          side: node.sideOf[friendId] || null,
        }
        : null),
      pet: node.pet,
      openGuest: () => {
        const guest = fakeGuest(clock);
        guest.flyResult = node.flyResult;
        node.guests.push(guest);
        return guest;
      },
      canHost: () => node.can.host,
      canTravel: (mode) => {
        node.travelAsked.push(mode);
        return node.can.travel;
      },
      // As main's outerSideFor: the side asked for when that edge is outer,
      // else the other one.
      outerSide: (prefer) => {
        node.outerAsked.push(prefer);
        if (node.outerSide) return node.outerSide(prefer);
        return node.seam === prefer ? (prefer === "left" ? "right" : "left") : prefer;
      },
      timers: clock.timers,
      now: clock.now,
      random: seeded(11 + index),
      onRefused: (friendId, reason) => node.refused.push([friendId, reason]),
      personality: () => "balanced",
      hasArt: () => true,
    });
    nodes[id] = node;
  });
  return { clock, log, nodes, types: () => log.map((m) => m.t) };
}

// Gravity numbers each flight: the wall answers only the flight that asked.
const THROW = { side: "right", speed: 2600, etaMs: 400, flight: 1 };
const WALL = { side: "right", vx: 2600, vy: 300, y: 0.35, flight: 1 };

async function until(w, ready, { step = 50, max = 300_000 } = {}) {
  for (let spent = 0; spent <= max; spent += step) {
    if (ready()) return true;
    await w.clock.advance(step);
  }
  return ready();
}

test("a yes before the wall: he leaves through it, the box waits at home, and he flies in on the friend's screen", async () => {
  const w = world();
  const a = w.nodes[A];
  const b = w.nodes[B];
  assert.deepEqual(a.visits.throwTo(B, THROW), { ok: true });
  assert.deepEqual(a.travelAsked, ["thrown"], "the throw itself is no reason to stay home");
  const ask = w.log.at(-1);
  assert.deepEqual([ask.t, ask.mode, ask.to], ["visit-ask", "thrown", B]);
  await w.clock.advance(2 * LATENCY_MS);
  assert.deepEqual(w.types(), ["visit-ask", "visit-yes"]);
  assert.deepEqual(a.pet.log, [], "still in the air: the wall decides");

  assert.equal(a.visits.wallHit(WALL), true, "the yes is in: he goes through");
  assert.deepEqual(a.pet.log, [], "the flight ends first (gravity finishes right after this answer)");
  await w.clock.advance(0);
  assert.deepEqual(a.pet.log, [["startAway", true]], "thrown: no climbing into the box, he is already gone");
  const start = w.log.at(-1);
  assert.equal(start.t, "visit-start");
  assert.deepEqual(start.fly, { side: "right", vx: 2600, vy: 300, y: 0.35 });

  await w.clock.advance(2 * LATENCY_MS + 30);
  const [guest] = b.guests;
  assert.ok(guest, "the friend's screen gets him");
  assert.deepEqual(guest.flown, [{ from: "left", vx: 2600, vy: 300, y: 0.35 }], "in from the opposite edge, at the same height");
  assert.ok(await until(w, () => guest.played().includes("greet@")), "then hello, as any visit");
  assert.ok(!guest.played().includes("boxDrop") && !guest.played().includes("boxOut"), "no box on the friend's screen");
  assert.equal(guest.played()[1], "fly");

  assert.ok(await until(w, () => a.visits.state().away === null && b.visits.state().guest === null), "the visit ends");
  assert.deepEqual(w.types(), ["visit-ask", "visit-yes", "visit-start", "visit-home"]);
  assert.deepEqual(a.pet.log.slice(-1), [["endAway"]], "and he climbs out of the box at home");
  assert.deepEqual(a.refused, []);
});

test("thrown to a friend who set the side we are on: he flies in by that edge, his window on that side of the host", async () => {
  // [the wall he leaves by, the side B set for A, the edge he comes in by]
  for (const [wall, set, from] of [["right", null, "left"], ["right", "right", "right"], ["left", null, "right"], ["left", "left", "left"]]) {
    const w = world();
    const a = w.nodes[A];
    const b = w.nodes[B];
    if (set) b.sideOf[A] = set;
    const vx = wall === "right" ? 2600 : -2600;
    assert.deepEqual(a.visits.throwTo(B, { ...THROW, side: wall }), { ok: true });
    await w.clock.advance(2 * LATENCY_MS);
    assert.equal(a.visits.wallHit({ ...WALL, side: wall, vx }), true);
    await w.clock.advance(0);
    assert.deepEqual(w.log.at(-1).fly, { side: wall, vx, vy: 300, y: 0.35 }, "the flight travels as before");
    await w.clock.advance(2 * LATENCY_MS + 30);
    const [guest] = b.guests;
    assert.ok(guest, `${wall}/${set}: the friend's screen gets him`);
    assert.equal(guest.openedWith.side, set, `${wall}/${set}: his window opens on that side`);
    assert.deepEqual(guest.flown, [{ from, vx, vy: 300, y: 0.35 }], `${wall}/${set}: in from the ${from}`);
    assert.deepEqual(b.outerAsked, set ? [set] : [], `${wall}/${set}: the screen is asked only for a side that is set`);
  }
});

test("thrown to a friend whose set side is a seam of his own monitors: he flies in by the other, outer edge", async () => {
  // [the side B set for A, B's seam, the edge he comes in by]; A leaves by his right wall.
  for (const [set, seam, from] of [["right", "right", "left"], ["left", "left", "right"], ["right", "left", "right"], [null, "left", "left"]]) {
    const w = world();
    const a = w.nodes[A];
    const b = w.nodes[B];
    if (set) b.sideOf[A] = set;
    b.seam = seam;
    assert.deepEqual(a.visits.throwTo(B, THROW), { ok: true });
    await w.clock.advance(2 * LATENCY_MS);
    assert.equal(a.visits.wallHit(WALL), true);
    await w.clock.advance(2 * LATENCY_MS + 30);
    const [guest] = b.guests;
    assert.ok(guest, `${set}/${seam}: the friend's screen gets him`);
    assert.deepEqual(guest.flown, [{ from, vx: 2600, vy: 300, y: 0.35 }], `${set}/${seam}: in from the ${from}`);
    assert.equal(guest.openedWith.side, set, "his window still opens on the side set (only the flight needs an outer edge)");
  }
});

test("a screen that cannot say, or says nonsense: a set side is taken as it is", async () => {
  for (const answer of [() => { throw new Error("no screen"); }, () => "up", () => undefined]) {
    const w = world();
    const a = w.nodes[A];
    const b = w.nodes[B];
    b.sideOf[A] = "right";
    b.outerSide = answer;
    assert.deepEqual(a.visits.throwTo(B, THROW), { ok: true });
    await w.clock.advance(2 * LATENCY_MS);
    assert.equal(a.visits.wallHit(WALL), true);
    await w.clock.advance(2 * LATENCY_MS + 30);
    assert.deepEqual(b.guests[0].flown, [{ from: "right", vx: 2600, vy: 300, y: 0.35 }]);
  }
});

test("by box, his window opens on the side the host set for him; either side is left to the room", async () => {
  for (const set of ["left", "right", null]) {
    const w = world();
    const a = w.nodes[A];
    const b = w.nodes[B];
    if (set) b.sideOf[A] = set;
    assert.deepEqual(a.visits.go(B), { ok: true });
    assert.ok(await until(w, () => b.guests.length === 1 && b.guests[0].openedWith), `${set}: he comes over`);
    assert.equal(b.guests[0].openedWith.side, set);
    assert.deepEqual(b.guests[0].flown, [], "by box: no flight");
    assert.deepEqual(b.outerAsked, [], "by box: no edge to ask about");
  }
});

test("the yes arrives after the wall: he bounces, the friend hears visit-cancel and no window opens there", async () => {
  const w = world();
  const a = w.nodes[A];
  const b = w.nodes[B];
  assert.deepEqual(a.visits.throwTo(B, THROW), { ok: true });
  // The ask is there and the yes is on its way when he reaches the wall.
  await w.clock.advance(LATENCY_MS + 2);
  assert.deepEqual(w.types(), ["visit-ask", "visit-yes"]);
  assert.equal(a.visits.wallHit(WALL), false, "too late: he bounces");
  assert.deepEqual(w.types(), ["visit-ask", "visit-yes", "visit-cancel"]);
  assert.deepEqual(a.visits.state(), { away: null, guest: null });
  await w.clock.advance(5000);
  assert.deepEqual(w.types(), ["visit-ask", "visit-yes", "visit-cancel", "visit-cancel"], "the late yes is answered with a cancel too");
  assert.equal(b.guests.length, 0, "no ghost visitor on the friend's screen");
  assert.deepEqual(b.visits.state(), { away: null, guest: null });
  assert.deepEqual(b.pet.log, [["setSocial", true], ["setSocial", false]], "the friend's pet is free again");
  assert.deepEqual(a.pet.log, [], "never left home");
  assert.deepEqual(a.refused, [], "nothing to say: he bounced, as always");
});

test("a no, silence or a catch mid-air: he stays, nobody is told he could not go", async () => {
  // The friend is busy: a no, then the wall.
  const busy = world();
  busy.nodes[B].can.host = false;
  busy.nodes[A].visits.throwTo(B, THROW);
  await busy.clock.advance(2 * LATENCY_MS);
  assert.deepEqual(busy.types(), ["visit-ask", "visit-no"]);
  assert.equal(busy.nodes[A].visits.wallHit(WALL), false);
  assert.deepEqual(busy.types(), ["visit-ask", "visit-no"], "nothing more to say");
  assert.deepEqual(busy.nodes[A].refused, [], "no bubble: he bounced, as always");

  // Nobody answers before the wall.
  const deaf = world();
  deaf.nodes[B].deaf = true;
  deaf.nodes[A].visits.throwTo(B, THROW);
  await deaf.clock.advance(300);
  assert.equal(deaf.nodes[A].visits.wallHit(WALL), false);
  assert.deepEqual(deaf.types(), ["visit-ask", "visit-cancel"]);
  assert.deepEqual(deaf.nodes[A].refused, []);

  // Caught mid-air: no wall ever comes; the ask ends on its own, soon.
  const caught = world();
  caught.nodes[A].visits.throwTo(B, THROW);
  await caught.clock.advance(2 * LATENCY_MS);
  assert.equal(caught.nodes[B].visits.state().guest.phase, "expecting");
  await caught.clock.advance(2 * THROW.etaMs + 1000);
  assert.deepEqual(caught.types(), ["visit-ask", "visit-yes", "visit-cancel"], "within twice the time to the wall, plus a second");
  assert.deepEqual(caught.nodes[A].visits.state(), { away: null, guest: null });
  await caught.clock.advance(50);
  assert.deepEqual(caught.nodes[B].visits.state(), { away: null, guest: null }, "the friend stops waiting");
  assert.deepEqual(caught.nodes[A].refused, []);
  assert.equal(caught.nodes[A].visits.wallHit(WALL), false, "a wall after that is just a wall");
});

test("only a strong throw, a known side, a friend online who takes visits and a pet free of work", async () => {
  const w = world();
  const a = w.nodes[A];
  assert.equal(THROW_MIN_SPEED, 900);
  assert.deepEqual(a.visits.throwTo(B, { ...THROW, speed: 899 }), { ok: false, reason: "slow" });
  assert.deepEqual(a.visits.throwTo(B, { ...THROW, side: "up" }), { ok: false, reason: "side" });
  assert.deepEqual(a.visits.throwTo("0c0c0c0c0c0c0c0c", THROW), { ok: false, reason: "unknown" });
  a.noVisits = true;
  assert.deepEqual(a.visits.throwTo(B, THROW), { ok: false, reason: "no-visits" });
  a.noVisits = false;
  a.can.travel = false;
  assert.deepEqual(a.visits.throwTo(B, THROW), { ok: false, reason: "cannot" });
  assert.deepEqual(a.travelAsked, ["thrown"]);
  a.can.travel = true;
  assert.deepEqual(w.log, [], "no ask for any of them");
  assert.deepEqual(a.visits.throwTo(B, { ...THROW, speed: 900 }), { ok: true }, "900 px/s sideways is enough");
  assert.deepEqual(a.visits.throwTo(B, { ...THROW, side: "left" }), { ok: true }, "a new throw takes the place of one that never reached its wall");
  assert.deepEqual(w.types(), ["visit-ask", "visit-cancel", "visit-ask"]);
  assert.equal(a.visits.wallHit({ ...WALL, side: "right" }), false, "the other wall: he bounces");
  // A box visit under way leaves no room for a throw.
  const box = world();
  assert.deepEqual(box.nodes[A].visits.go(B), { ok: true });
  assert.deepEqual(box.nodes[A].visits.throwTo(B, THROW), { ok: false, reason: "busy" });
  assert.equal(box.nodes[A].visits.wallHit(WALL), false, "and a box trip has no wall");
});

test("work arrives while he flies: he bounces and the friend stops waiting", async () => {
  const w = world();
  const a = w.nodes[A];
  a.visits.throwTo(B, THROW);
  await w.clock.advance(2 * LATENCY_MS);
  a.can.travel = false;
  assert.equal(a.visits.wallHit(WALL), false);
  assert.deepEqual(w.types(), ["visit-ask", "visit-yes", "visit-cancel"]);
  assert.deepEqual(a.travelAsked, ["thrown", "thrown"]);
  assert.deepEqual(a.pet.log, []);
});

test("the box cannot take his place at home: the friend is told and nobody flies in", async () => {
  const w = world();
  const a = w.nodes[A];
  a.pet.refuse = true;
  a.visits.throwTo(B, THROW);
  await w.clock.advance(2 * LATENCY_MS);
  const dropped = [];
  assert.equal(a.visits.wallHit(WALL, (away) => dropped.push(away)), true);
  await w.clock.advance(299);
  assert.ok(a.pet.log.length > 1, "he keeps trying while the pet is not free");
  assert.deepEqual(w.types(), ["visit-ask", "visit-yes"], "for up to 300 ms");
  assert.deepEqual(dropped, [], "meanwhile he stays where he left the screen");
  await w.clock.advance(1);
  assert.ok(a.pet.log.every((entry) => entry[0] === "startAway" && entry[1] === true));
  assert.deepEqual(w.types(), ["visit-ask", "visit-yes", "visit-cancel"]);
  assert.deepEqual(a.visits.state(), { away: null, guest: null });
  assert.deepEqual(dropped, [false], "then he falls, as a throw that went nowhere");
  const tries = a.pet.log.length;
  await w.clock.advance(1000);
  assert.equal(a.pet.log.length, tries, "and stops trying");
  assert.equal(w.nodes[B].guests.length, 0);
  assert.deepEqual(w.nodes[B].visits.state(), { away: null, guest: null });
  assert.deepEqual(dropped, [false]);
});

test("a real hand throw: the drag pose holds idle paused at the wall, and the box comes once it clears", async () => {
  // The renderer's drag pose pauses idle (main's idlePaused) and main holds
  // that pose through the flight: it ends only at the wall, and the pause
  // clears when the renderer answers, a frame or two later. Until then the
  // companion refuses the box (canStartSocial is isPetFreeForIdle).
  const w = world();
  const a = w.nodes[A];
  a.visits.throwTo(B, THROW);
  await w.clock.advance(2 * LATENCY_MS);
  a.pet.refuse = true; // idlePaused: the drag pose is still on
  const dropped = [];
  assert.equal(a.visits.wallHit(WALL, (away) => dropped.push(away)), true);
  w.clock.timers.setTimeout(() => { a.pet.refuse = false; }, 15); // the renderer's answer
  await w.clock.advance(0);
  assert.deepEqual(a.pet.log, [["startAway", true]], "refused at first");
  assert.deepEqual(dropped, [], "no drop before the box: he waits at the wall");
  await w.clock.advance(20);
  assert.deepEqual(a.pet.log, [["startAway", true], ["startAway", true]], "the next try gets the box");
  assert.equal(w.log.at(-1).t, "visit-start", "the friend is told");
  assert.deepEqual(dropped, [true], "and only then the box drops to the floor");
  await w.clock.advance(2 * LATENCY_MS + 30);
  assert.equal(w.nodes[B].guests.length, 1, "he flies in on the friend's screen");
  assert.deepEqual(w.nodes[B].guests[0].flown.length, 1);
  assert.ok(!w.types().includes("visit-cancel"));
});

test("called home between the wall and the box: the trip ends at once", async () => {
  const w = world();
  const a = w.nodes[A];
  a.visits.throwTo(B, THROW);
  await w.clock.advance(2 * LATENCY_MS);
  const dropped = [];
  assert.equal(a.visits.wallHit(WALL, (away) => dropped.push(away)), true);
  assert.equal(a.visits.recall(), true);
  assert.deepEqual(a.visits.state(), { away: null, guest: null }, "no box to climb out of");
  assert.deepEqual(dropped, [false], "he drops where he is");
  await w.clock.advance(100);
  assert.deepEqual(a.pet.log, [], "the box never came");
  assert.deepEqual(w.types(), ["visit-ask", "visit-yes", "visit-cancel"]);
  assert.deepEqual(w.nodes[B].visits.state(), { away: null, guest: null });
  assert.deepEqual(dropped, [false], "once");

  // The same while he waits for the pet to be free, and when the friend's
  // line drops or the network is switched off then.
  for (const end of ["offline", "dispose"]) {
    const v = world();
    const n = v.nodes[A];
    n.visits.throwTo(B, THROW);
    await v.clock.advance(2 * LATENCY_MS);
    n.pet.refuse = true;
    const fell = [];
    assert.equal(n.visits.wallHit(WALL, (away) => fell.push(away)), true);
    await v.clock.advance(50);
    if (end === "offline") n.visits.friendOffline(B);
    else n.visits.dispose();
    assert.deepEqual(fell, [false], end);
    const tries = n.pet.log.filter((entry) => entry[0] === "startAway").length;
    n.pet.refuse = false;
    await v.clock.advance(400);
    assert.deepEqual(fell, [false], `${end}: once`);
    assert.equal(n.pet.log.filter((entry) => entry[0] === "startAway").length, tries, `${end}: no box after that`);
    assert.equal(n.pet.away, null, `${end}: never left`);
  }
});

test("the drop after the wall comes once, and only for a wall he went through", async () => {
  const w = world();
  const a = w.nodes[A];
  const dropped = [];
  a.visits.throwTo(B, THROW);
  await w.clock.advance(LATENCY_MS + 2); // no yes yet
  assert.equal(a.visits.wallHit(WALL, (away) => dropped.push(away)), false, "he bounces");
  await w.clock.advance(1000);
  assert.deepEqual(dropped, [], "a bounce is gravity's own: nothing to drop");
  // A visit that went: once, when the box took his place.
  const v = world();
  const n = v.nodes[A];
  n.visits.throwTo(B, THROW);
  await v.clock.advance(2 * LATENCY_MS);
  const fell = [];
  assert.equal(n.visits.wallHit(WALL, (away) => fell.push(away)), true);
  await v.clock.advance(0);
  assert.deepEqual(fell, [true]);
  assert.ok(await until(v, () => n.visits.state().away === null), "the visit ends");
  assert.deepEqual(fell, [true], "and the end of the visit drops nothing more");
  // A wall with no callback still works (the drop is the caller's business).
  const x = world();
  x.nodes[A].visits.throwTo(B, THROW);
  await x.clock.advance(2 * LATENCY_MS);
  assert.equal(x.nodes[A].visits.wallHit(WALL), true);
  await x.clock.advance(0);
  assert.deepEqual(x.nodes[A].pet.log, [["startAway", true]]);
});

test("a friend who cannot fly him in still gets him, in the box", async () => {
  const w = world();
  const a = w.nodes[A];
  const b = w.nodes[B];
  b.flyResult = false;
  a.visits.throwTo(B, THROW);
  await w.clock.advance(2 * LATENCY_MS);
  assert.equal(a.visits.wallHit(WALL), true);
  assert.ok(await until(w, () => b.guests.length === 1 && b.guests[0].played().includes("boxOut")));
  const [guest] = b.guests;
  assert.deepEqual(guest.played().slice(0, 4), ["open", "fly", "boxDrop", "boxOut"]);
});

test("a box visit is unchanged: no flight in visit-start, the box both ways", async () => {
  const w = world();
  assert.deepEqual(w.nodes[A].visits.go(B), { ok: true });
  assert.ok(await until(w, () => w.nodes[B].guests.length === 1 && w.nodes[B].guests[0].played().includes("boxOut")));
  const start = w.log.find((m) => m.t === "visit-start");
  assert.equal("fly" in start, false);
  assert.deepEqual(w.nodes[A].pet.log[0], ["startAway", false]);
  assert.deepEqual(w.nodes[B].guests[0].flown, []);
});

// ── the service: which friend, and the wall ──

function fakeLink(opts) {
  const link = {
    opts, online: () => [...link.onlineIds], onlineIds: new Set(), sent: [],
    start: async () => 23391,
    stop: () => Promise.resolve(),
    dial: () => true, undial: () => true, invite: () => true, cancelInvite: () => true,
    answerInvite: () => true, blockInvite: () => false, checkNow: () => {},
    removeFriend: (id) => opts.store.remove(id),
    send(id, message) {
      if (!link.onlineIds.has(id)) return false;
      link.sent.push({ id, message });
      return true;
    },
    up(id) {
      link.onlineIds.add(id);
      opts.emit("online", { id });
    },
  };
  return link;
}

async function serviceWith(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawd-friends-throw-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = fakeClock(1_000_000);
  const h = { travelAsked: [], link: null };
  h.service = createFriendsService({
    filePath: path.join(dir, "lan-friends.json"),
    getConfig: () => ({ enabled: true, name: "Ana", visits: true }),
    getProfile: () => ({ name: "Ana", personality: "playful", mood: "content", look: {}, visits: true }),
    playSocial: () => false,
    onChange: () => {},
    visits: {
      pet: fakePet(clock),
      openGuest: () => null,
      canHost: () => true,
      canTravel: (mode) => {
        h.travelAsked.push(mode);
        return true;
      },
      personality: () => "calm",
      hasArt: () => true,
    },
    deps: {
      timers: clock.timers,
      now: clock.now,
      createLink: (o) => (h.link = fakeLink(o)),
      createDiscovery: () => ({ start: async () => {}, stop: () => Promise.resolve(), peers: () => [] }),
      networkInterfaces: () => ({}),
    },
  });
  t.after(() => h.service.dispose());
  await h.service.sync();
  h.store = () => h.link.opts.store;
  // A friend, online or not, whose profile says whether it takes visits.
  h.friend = (name, { online = true, visits = true, points = 0, lastVisitAt = null } = {}) => {
    const identity = createIdentity();
    const id = identityId(identity.publicKey);
    assert.ok(h.store().add({ id, name, publicKey: identity.publicKey, pairKey: "c2VjcmV0" }));
    h.store().update(id, { points, lastVisitAt });
    if (online) {
      h.link.up(id);
      h.link.opts.emit("message", {
        id, message: { t: "profile", name, personality: "calm", mood: "content", look: {}, visits },
      });
    }
    return id;
  };
  h.asks = () => h.link.sent.filter((s) => s.message.t === "visit-ask");
  return h;
}

test("the service asks the friend who comes first, online and taking visits, only for an outer edge", async (t) => {
  const h = await serviceWith(t);
  const offline = h.friend("Off", { online: false, points: 50 });
  const closed = h.friend("Closed", { visits: false, points: 40 });
  const bia = h.friend("Bia", { points: 5, lastVisitAt: 100 });
  const cid = h.friend("Cid", { points: 5, lastVisitAt: 500 });
  assert.ok(offline && closed);
  const info = { side: "right", speed: 2600, etaMs: 400, flight: 1 };
  assert.equal(h.service.noteThrow({ ...info, outer: false }), false, "an edge with another monitor beside it");
  assert.equal(h.service.noteThrow({ ...info }), false, "an edge nobody judged");
  assert.deepEqual(h.asks(), []);
  assert.equal(h.service.noteThrow({ ...info, outer: true }), true);
  assert.deepEqual(h.asks().map((s) => [s.id, s.message.mode]), [[cid, "thrown"]], "same points: the one visited last");
  assert.deepEqual(h.travelAsked, ["thrown"]);
  // He hits the wall with no yes: the service passes the wall on.
  assert.equal(h.service.wallHit({ side: "right", vx: 2600, vy: 0, y: 0.5, flight: 1 }), false);
  assert.deepEqual(h.link.sent.map((s) => s.message.t).filter((x) => x.startsWith("visit-")), ["visit-ask", "visit-cancel"]);
  // More points win over a later visit.
  h.store().update(bia, { points: 9 });
  assert.equal(h.service.noteThrow({ ...info, outer: true }), true);
  assert.equal(h.asks().at(-1).id, bia);
  assert.equal(h.service.noteThrow({ ...info, speed: 500, outer: true }), false, "a weak throw");
});

test("each edge leads to the friend on that side; a friend on either side is there for both", async (t) => {
  const h = await serviceWith(t);
  const lia = h.friend("Lia", { points: 50 });
  const rui = h.friend("Rui", { points: 10 });
  const eve = h.friend("Eve", { points: 5 });
  assert.deepEqual(await h.service.action({ op: "set-side", id: lia, side: "left" }), { status: "ok" });
  assert.deepEqual(await h.service.action({ op: "set-side", id: rui, side: "right" }), { status: "ok" });
  const info = { speed: 2600, etaMs: 400, outer: true };
  const asked = (side, flight) => {
    assert.equal(h.service.noteThrow({ ...info, side, flight }), true, `${side}: someone is asked`);
    return h.asks().at(-1).id;
  };
  assert.equal(asked("right", 1), rui, "right: Rui, who is there (Lia is on the left)");
  assert.equal(asked("left", 2), lia, "left: Lia");
  // Eve, on either side, with the most points: both edges lead to her.
  h.store().update(eve, { points: 90 });
  assert.equal(asked("right", 3), eve);
  assert.equal(asked("left", 4), eve);
  // Nobody on that side and nobody on either: he bounces, nobody is asked.
  assert.deepEqual(await h.service.action({ op: "set-side", id: eve, side: "right" }), { status: "ok" });
  assert.deepEqual(await h.service.action({ op: "set-side", id: lia, side: "right" }), { status: "ok" });
  const before = h.asks().length;
  assert.equal(h.service.noteThrow({ ...info, side: "left", flight: 5 }), false);
  assert.equal(h.asks().length, before);
  assert.equal(asked("right", 6), eve, "the right still has them all");
});

test("a friend set on a side that is a seam of our own monitors: he bounces there, and the outer edge asks nobody", async (t) => {
  const h = await serviceWith(t);
  const bia = h.friend("Bia");
  assert.deepEqual(await h.service.action({ op: "set-side", id: bia, side: "right" }), { status: "ok" });
  // Our second monitor is on the right: main judges that edge no way out.
  assert.equal(h.service.noteThrow({ side: "right", speed: 2600, etaMs: 400, flight: 1, outer: false }), false);
  assert.equal(h.service.wallHit({ side: "right", vx: 2600, vy: 0, y: 0.5, flight: 1 }), false, "he bounces, as always");
  // The left edge is outer, but Bia is not there.
  assert.equal(h.service.noteThrow({ side: "left", speed: 2600, etaMs: 400, flight: 2, outer: true }), false);
  assert.equal(h.service.wallHit({ side: "left", vx: -2600, vy: 0, y: 0.5, flight: 2 }), false);
  assert.deepEqual(h.asks(), [], "nobody asked, nobody waits for him");
  assert.deepEqual(h.travelAsked, []);
});

test("the service with no friend online, or with the network off, asks nobody", async (t) => {
  const h = await serviceWith(t);
  h.friend("Off", { online: false });
  assert.equal(h.service.noteThrow({ side: "left", speed: 3000, etaMs: 300, outer: true }), false);
  assert.equal(h.service.wallHit({ side: "left", vx: -3000, vy: 0, y: 0.5 }), false);
  assert.deepEqual(h.asks(), []);
  await h.service.dispose();
  assert.equal(h.service.noteThrow({ side: "left", speed: 3000, etaMs: 300, outer: true }), false);
  assert.equal(h.service.wallHit({ side: "left", vx: -3000, vy: 0, y: 0.5 }), false);
});

// ── a yes belongs to the flight that asked (fix round 1) ──

test("a yes for flight 1 never opens the wall for flight 2", async () => {
  const w = world();
  const a = w.nodes[A];
  assert.deepEqual(a.visits.throwTo(B, { ...THROW, flight: 1 }), { ok: true });
  await w.clock.advance(2 * LATENCY_MS);
  assert.deepEqual(w.types(), ["visit-ask", "visit-yes"]);
  assert.equal(a.visits.withdrawThrow(2), false, "another flight's end takes nothing back");
  assert.equal(a.visits.wallHit({ ...WALL, flight: 2 }), false, "a wall of another flight: he bounces");
  assert.deepEqual(w.types(), ["visit-ask", "visit-yes", "visit-cancel"]);
  assert.equal(a.visits.wallHit({ ...WALL, flight: 1 }), false, "and the ask is over");
  assert.deepEqual(a.pet.log, []);
  await w.clock.advance(100);
  assert.equal(w.nodes[B].guests.length, 0);
  assert.deepEqual(w.nodes[B].visits.state(), { away: null, guest: null });
});

// The service, as main drives it: noteThrow at each release that will hit a
// wall, throwEnd when a flight that asked is over, wallHit at the wall.
async function yesFor(h, ask) {
  h.link.opts.emit("message", { id: ask.id, message: { t: "visit-yes", visitId: ask.message.visitId } });
}
const visitTypes = (h) => h.link.sent.map((s) => s.message.t).filter((t) => t.startsWith("visit-"));

test("caught and re-thrown at a seam: the first ask is taken back and he bounces", async (t) => {
  const h = await serviceWith(t);
  h.friend("Bia");
  const throw1 = { side: "right", speed: 2600, etaMs: 400, flight: 1 };
  assert.equal(h.service.noteThrow({ ...throw1, outer: true }), true);
  await yesFor(h, h.asks()[0]);
  // Dragged to his left monitor and thrown right, at the seam between the two.
  assert.equal(h.service.noteThrow({ ...throw1, flight: 2, outer: false }), false);
  assert.deepEqual(visitTypes(h), ["visit-ask", "visit-cancel"], "taken back before anything else is checked");
  assert.equal(h.service.wallHit({ side: "right", vx: 2600, vy: 0, y: 0.5, flight: 2 }), false, "he bounces at the seam");
  assert.deepEqual(visitTypes(h), ["visit-ask", "visit-cancel"]);
});

test("re-thrown slower than 900 px/s: the first ask is taken back and he bounces", async (t) => {
  const h = await serviceWith(t);
  h.friend("Bia");
  assert.equal(h.service.noteThrow({ side: "right", speed: 2600, etaMs: 400, flight: 1, outer: true }), true);
  await yesFor(h, h.asks()[0]);
  assert.equal(h.service.noteThrow({ side: "right", speed: 700, etaMs: 600, flight: 2, outer: true }), false);
  assert.deepEqual(visitTypes(h), ["visit-ask", "visit-cancel"]);
  assert.equal(h.service.wallHit({ side: "right", vx: 700, vy: 0, y: 0.5, flight: 2 }), false);
  assert.equal(h.asks().length, 1, "the slow throw asked nobody");
});

test("caught and dropped: the ask is taken back at the catch, and the next wall is just a wall", async (t) => {
  const h = await serviceWith(t);
  h.friend("Bia");
  assert.equal(h.service.noteThrow({ side: "right", speed: 2600, etaMs: 400, flight: 1, outer: true }), true);
  await yesFor(h, h.asks()[0]);
  assert.equal(h.service.throwEnd({ flight: 2 }), false, "another flight's end");
  assert.deepEqual(visitTypes(h), ["visit-ask"]);
  assert.equal(h.service.throwEnd({ flight: 1 }), true, "caught: flight 1 is over");
  assert.deepEqual(visitTypes(h), ["visit-ask", "visit-cancel"]);
  assert.equal(h.service.wallHit({ side: "right", vx: 2600, vy: 0, y: 0.5, flight: 1 }), false);
  // A plain drop or a weak throw tells nothing more; any later wall bounces.
  assert.equal(h.service.wallHit({ side: "right", vx: 700, vy: 0, y: 0.5, flight: 2 }), false);
  assert.deepEqual(visitTypes(h), ["visit-ask", "visit-cancel"]);
});

// ── the guest's flight onto the host's screen ──

const AREA = { x: 0, y: 0, width: 1920, height: 1040 };
const HOST = { x: 1400, y: 850, width: 200, height: 200 };

function guestHarness(t, { platform = "linux", host = HOST } = {}) {
  const clock = fakeClock(10_000);
  const wins = [];
  class Window extends EventEmitter {
    constructor(options) {
      super();
      wins.push(this);
      this.options = options;
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      this.sent = [];
      this.moves = [];
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = {};
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.send = (channel, value) => {
        if (this.destroyed) throw new Error("sent to a destroyed window");
        this.sent.push([channel, value, clock.now()]);
        if (channel === "guest:show") queueMicrotask(() => this.page("guest:shown", { seq: value.seq }));
      };
    }
    page(channel, ...args) {
      if (this.destroyed) return;
      ipcMain.emit(channel, { sender: this.webContents, senderFrame: this.webContents.mainFrame }, ...args);
    }
    async loadFile(file) { this.file = file; }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.emit("closed");
    }
    isDestroyed() { return !!this.destroyed; }
    getBounds() { return { ...this.bounds }; }
    setBounds(value) {
      this.bounds = { x: value.x, y: value.y, width: value.width, height: value.height };
      this.moves.push({ ...this.bounds, at: clock.now() });
    }
    setOpacity() {}
    setSkipTaskbar() {}
    setIgnoreMouseEvents() {}
    setShape() {}
    showInactive() { this.visible = true; }
    hide() { this.visible = false; }
    isHit() { return path.basename(this.options.webPreferences.preload) === "preload-guest-hit.js"; }
    show() { throw new Error("the guest window must never take the focus"); }
    focus() { throw new Error("the guest window must never take the focus"); }
    shows() { return this.sent.filter(([channel]) => channel === "guest:show").map(([, value, at]) => ({ ...value, at })); }
    rotations() { return this.sent.filter(([channel]) => channel === "guest:rotation").map(([, value]) => value); }
  }
  const ipcMain = new EventEmitter();
  const screen = new EventEmitter();
  screen.getAllDisplays = () => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: AREA }];
  screen.getCursorScreenPoint = () => ({ x: -1, y: -1 });
  screen.getDisplayMatching = () => screen.getAllDisplays()[0];
  const guest = createGuestWindow({
    BrowserWindow: Window,
    ipcMain,
    screen,
    Menu: { buildFromTemplate: (items) => Object.assign([...items], { popup: () => {} }) },
    t: (key) => key,
    getTheme: () => THEME,
    getHostBounds: () => ({ ...host }),
    getWorkArea: () => ({ ...AREA }),
    timers: clock.timers,
    now: clock.now,
    random: () => 0.3,
    platform,
    keepOutOfTaskbar: () => {},
  });
  t.after(() => guest.close());
  async function opened() {
    const result = guest.open({ look: { head: "top-hat" }, name: "Snow" });
    const win = wins.at(-1);
    win.page("guest:ready");
    assert.equal(await result, true);
    await clock.settle();
    return win;
  }
  return { guest, clock, wins, opened, hits: () => wins.filter((w) => w.isHit()) };
}

const fileOf = (show) => show && show.file;

test("he flies in from the edge across from the one he left by, at the same height, spinning, and lands dizzy, then cheers", async (t) => {
  const h = guestHarness(t);
  const w = await h.opened();
  const flying = h.guest.fly({ from: "left", vx: 2600, vy: -700, y: 0.4 });
  await h.clock.settle();
  const [first] = w.moves;
  const drag = w.shows()[0];
  assert.equal(fileOf(drag), "clawd-react-drag.svg", "in the pose of a thrown pet");
  assert.ok(drag.body, "the drag pose has a body");
  assert.ok(first.x + drag.body.right * first.width <= AREA.x + 1, `he starts beyond the left edge (${first.x})`);
  const wantY = AREA.y + 0.4 * (HOST.y - AREA.y);
  assert.ok(Math.abs(first.y - wantY) <= 1, `at the same height between the top and the floor (${first.y} vs ${wantY})`);
  // About a second in the air, then landDizzy (2.6 s) and landCheer (2.4 s).
  await h.clock.advance(9000);
  assert.equal(await flying, true);
  const flight = w.moves;
  assert.ok(flight[3].x > flight[0].x, "moving right, into the screen");
  const xs = flight.map((m) => m.x);
  const lowest = AREA.x - drag.body.left * HOST.width;
  const highest = AREA.x + AREA.width - drag.body.right * HOST.width;
  assert.ok(xs.slice(5).every((x) => x >= Math.floor(lowest) - 1 && x <= Math.ceil(highest) + 1), "once in, he stays on the screen");
  const landed = flight.at(-1);
  assert.equal(landed.y, HOST.y, "lands on the host's floor line");
  assert.ok(flight.every((m) => m.y <= HOST.y), "never below it");
  const turns = w.rotations();
  assert.ok(turns.some((r) => Math.abs(r) > 90), `a real turn while he flies (${turns.slice(0, 8)})`);
  assert.equal(turns.at(-1), 0, "upright when he lands");
  const after = w.shows().map(fileOf);
  const dizzy = after.indexOf("clawd-dizzy.svg");
  const cheer = after.indexOf("clawd-alive-land-cheer.svg");
  assert.ok(dizzy > 0 && cheer > dizzy, `landDizzy, then landCheer (${after.join(", ")})`);
  // The Linux hit window kept over him, and nothing ever took the focus.
  const [hit] = h.hits();
  assert.ok(hit && hit.moves.length > 10, "the hit window followed him");
  assert.equal(h.guest.side(), landed.x + landed.width / 2 >= HOST.x + HOST.width / 2 ? "right" : "left");
});

test("from the right he comes in moving left", async (t) => {
  const h = guestHarness(t, { host: { ...HOST, x: 300 } });
  const w = await h.opened();
  const flying = h.guest.fly({ from: "right", vx: -1800, vy: 0, y: 0.2 });
  await h.clock.settle();
  const [first] = w.moves;
  const drag = w.shows()[0];
  assert.ok(first.x + drag.body.left * first.width >= AREA.x + AREA.width - 1, `beyond the right edge (${first.x})`);
  await h.clock.advance(9000);
  assert.equal(await flying, true);
  assert.ok(w.moves[3].x < w.moves[0].x, "moving left");
  assert.equal(w.moves.at(-1).y, HOST.y);
});

test("a click while he flies does nothing; closing the window mid-flight ends it", async (t) => {
  const h = guestHarness(t, { platform: "win32" });
  const w = await h.opened();
  const flying = h.guest.fly({ from: "left", vx: 2600, vy: -700, y: 0.4 });
  await h.clock.advance(200);
  const shown = w.shows().length;
  w.page("guest:click", { side: "left" });
  await h.clock.advance(100);
  assert.equal(w.shows().length, shown, "no click reaction in the air");
  h.guest.close();
  assert.equal(await flying, false);
  assert.equal(h.clock.count(), 0, "no timer left");
});

test("no flight without a ready window, a side, or while he leaves", async (t) => {
  const h = guestHarness(t);
  assert.equal(await h.guest.fly({ from: "left", vx: 2600, vy: 0, y: 0.5 }), false, "not open");
  await h.opened();
  assert.equal(await h.guest.fly({ from: "up", vx: 2600, vy: 0, y: 0.5 }), false);
  assert.equal(await h.guest.fly({ from: { x: 0, y: 0 }, vx: 1, vy: 0 }), false);
  h.guest.leave({ quick: true });
  assert.equal(await h.guest.fly({ from: "left", vx: 2600, vy: 0, y: 0.5 }), false);
});

// ── main.js: the edge, the trip and the gravity hooks ──

const MAIN = fs.readFileSync(path.join(ROOT, "src", "main.js"), "utf8").replace(/\r\n/g, "\n");

function fn(name) {
  const start = MAIN.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `missing function ${name} in main.js`);
  const end = MAIN.indexOf("\n}\n", start);
  return MAIN.slice(start, end + 2);
}

test("main: an edge with another monitor beside it is no way out; an outer one is", () => {
  const left = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const right = { id: 2, bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 0, width: 1920, height: 1040 } };
  const ctx = {
    displays: [left, right],
    screen: { getAllDisplays: () => ctx.displays },
    getNearestWorkArea: (cx) => (cx < 1920 ? left.workArea : right.workArea),
    resolveHorizontalEdgeContext,
  };
  vm.runInNewContext(`${fn("isOuterThrowEdge")}\nthis.isOuterThrowEdge = isOuterThrowEdge;`, ctx);
  const onLeft = { x: 1770, y: 500, width: 200, height: 200 };
  const onRight = { x: 3690, y: 500, width: 200, height: 200 };
  assert.equal(ctx.isOuterThrowEdge("right", onLeft), false, "the seam between his two monitors");
  assert.equal(ctx.isOuterThrowEdge("left", onLeft), true);
  assert.equal(ctx.isOuterThrowEdge("right", onRight), true);
  assert.equal(ctx.isOuterThrowEdge("left", onRight), false);
  ctx.displays = [left];
  assert.equal(ctx.isOuterThrowEdge("right", onLeft), true, "one monitor: both edges are outer");
  assert.equal(ctx.isOuterThrowEdge("up", onLeft), false);
  assert.equal(ctx.isOuterThrowEdge("right", null), false);
  ctx.screen.getAllDisplays = () => { throw new Error("no screen"); };
  assert.equal(ctx.isOuterThrowEdge("right", onLeft), false, "unknown is not outer");
});

test("main: a thrown trip ignores the fall and the drag but nothing else", () => {
  const ctx = {
    theme: { _id: "clawd" },
    getActiveTheme: () => ctx.theme,
    doNotDisturb: false,
    falling: true,
    dragLocked: false,
    petFree: false,
    _mini: { getMiniMode: () => false, getMiniTransitioning: () => false },
    _perm: { hasVisiblePermissionBubbles: () => false },
    busy: false,
    anySessionInProgress: () => ctx.busy,
    win: { isDestroyed: () => false, isVisible: () => true },
    petWindowRuntime: {
      isDragLocked: () => ctx.dragLocked,
      isSettingsSizePreviewActive: () => false,
      isPetEffectivelyHidden: () => false,
    },
    _gravity: { isFalling: () => ctx.falling },
    away: false,
    _companion: { isAway: () => ctx.away },
    _state: { isSettingsPreviewVisual: () => false },
    isPetFreeForIdle: () => ctx.petFree,
  };
  vm.runInNewContext(`${fn("getCompanionDebugBlockReason")}
${fn("friendsVisitBlocked")}
${fn("canTravelToFriend")}
this.canTravelToFriend = canTravelToFriend;
this.reason = getCompanionDebugBlockReason;`, ctx);
  assert.equal(ctx.reason(), "agent-busy", "a falling pet is busy for everything else");
  assert.equal(ctx.canTravelToFriend("thrown"), true, "in the air, thrown: he can go");
  assert.equal(ctx.canTravelToFriend(), false, "a box visit still waits for him to land");
  ctx.dragLocked = true;
  assert.equal(ctx.canTravelToFriend("thrown"), true);
  ctx.doNotDisturb = true;
  assert.equal(ctx.canTravelToFriend("thrown"), false, "Do Not Disturb");
  ctx.doNotDisturb = false;
  ctx.busy = true;
  assert.equal(ctx.canTravelToFriend("thrown"), false, "an agent at work");
  ctx.busy = false;
  ctx.theme = { _id: "calico" };
  assert.equal(ctx.canTravelToFriend("thrown"), false, "only the clawd theme travels");
  // Away, the box dropping to the floor where he left is no reason to come home.
  ctx.dragLocked = false;
  ctx.falling = true;
  ctx.away = true;
  assert.equal(ctx.reason(), null, "the box falls");
  ctx.dragLocked = false;
  ctx.falling = false;
  ctx.away = false;
  assert.equal(ctx.reason(), null);
  ctx.dragLocked = true;
  ctx.away = true;
  assert.equal(ctx.reason(), "agent-busy", "a drag on the box calls him home");
});

test("main: the throw reaches the friends service, with the edge judged; the wall asks it", () => {
  const start = MAIN.indexOf('const _gravity = require("./gravity")(_roamCtx, {');
  assert.ok(start >= 0);
  const options = MAIN.slice(start, MAIN.indexOf("\n});", start));
  assert.ok(options.includes("onThrow: (info) => noteFriendsThrow(info),"), "onThrow wired");
  assert.ok(options.includes("onWallExit: (info) => friendsWallHit(info),"), "onWallExit wired");
  assert.ok(options.includes("onThrowEnd: (info) => friendsThrowEnd(info),"), "onThrowEnd wired");
  // A drag's late resume finds the box in his place: it leaves it there.
  const ipcStart = MAIN.indexOf("registerPetInteractionIpc({");
  const ipcOptions = MAIN.slice(ipcStart, MAIN.indexOf("\n  });", ipcStart));
  assert.ok(ipcOptions.includes("isPetAway: () => _companion.isAway(),"), "isPetAway wired");
  const calls = [];
  const later = [];
  const ctx = {
    _friends: null,
    setTimeout: (fn, ms) => later.push([fn, ms]),
    _gravity: { startFall: () => calls.push(["drop"]) },
    isOuterThrowEdge: (side, at) => {
      calls.push(["outer", side, at]);
      return side === "right";
    },
    console: { warn: (...args) => calls.push(["warn", ...args]) },
  };
  vm.runInNewContext(`${fn("noteFriendsThrow")}
${fn("friendsWallHit")}
${fn("friendsThrowEnd")}
this.noteFriendsThrow = noteFriendsThrow;
this.friendsWallHit = friendsWallHit;
this.friendsThrowEnd = friendsThrowEnd;`, ctx);
  const at = { x: 1770, y: 300, width: 200, height: 200 };
  ctx.noteFriendsThrow({ side: "right", speed: 2600, etaMs: 400, at });
  assert.equal(ctx.friendsWallHit({ side: "right", vx: 1, vy: 0, y: 0.5 }), false, "network off: he bounces");
  assert.deepEqual(calls, [], "network off: no screen question either");
  ctx.friendsThrowEnd({ flight: 1 });
  let settle = null;
  ctx._friends = {
    noteThrow: (info) => { calls.push(["noteThrow", info]); return true; },
    wallHit: (info, afterWall) => {
      calls.push(["wallHit", info]);
      settle = afterWall;
      return info.y === 0.5;
    },
    throwEnd: (info) => { calls.push(["throwEnd", info]); return true; },
  };
  ctx.noteFriendsThrow({ side: "right", speed: 2600, etaMs: 400, at });
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ["outer", "right", at],
    ["noteThrow", { side: "right", speed: 2600, etaMs: 400, at, outer: true }],
  ]);
  assert.equal(ctx.friendsWallHit({ side: "right", vx: 1, vy: 0, y: 0.4 }), false, "no yes: he bounces");
  settle(false);
  assert.equal(calls.filter((c) => c[0] === "drop").length, 0, "a bounce drops nothing");
  assert.equal(ctx.friendsWallHit({ side: "right", vx: 1, vy: 0, y: 0.5 }), true);
  // The pose ends with the flight, then the box takes his place (once the
  // pet is free), then it drops: main waits for the visit's word.
  assert.deepEqual(later, [], "no timer of main's own: the drop waits for the box");
  assert.equal(calls.filter((c) => c[0] === "drop").length, 0, "not before the box");
  settle(true);
  assert.deepEqual(calls.at(-1), ["drop"], "the box drops to the floor");
  settle(true);
  assert.equal(calls.filter((c) => c[0] === "drop").length, 1, "once");
  // The trip given up at the wall: he drops as a throw that went nowhere.
  assert.equal(ctx.friendsWallHit({ side: "right", vx: 1, vy: 0, y: 0.5 }), true);
  settle(false);
  assert.equal(calls.filter((c) => c[0] === "drop").length, 2);
  ctx._friends.wallHit = () => { throw new Error("boom"); };
  assert.equal(ctx.friendsWallHit({ side: "right", vx: 1, vy: 0, y: 0.5 }), false, "a failure is a bounce");
  assert.equal(calls.filter((c) => c[0] === "drop").length, 2);
  // A flight that asked is over (caught, replaced, landed): the service hears it.
  ctx.friendsThrowEnd({ flight: 7 });
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), ["throwEnd", { flight: 7 }]);
  ctx._friends.throwEnd = () => { throw new Error("boom"); };
  ctx.friendsThrowEnd({ flight: 8 });
});
