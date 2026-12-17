"use strict";

// A visit, both sides (src/friends/friends-visit.js): Clawds joined by an
// in-memory line, with fake pets, fake guest windows and a fake clock. The
// traveler asks, climbs into the box and waits; the host stages the visit and
// sends him home; whatever goes wrong on either side, nobody is left in a box
// or behind a window, and the host's pet gets his sleep and roam back.

const test = require("node:test");
const assert = require("node:assert/strict");
const { createVisits } = require("../src/friends/friends-visit");
const { parseMessage } = require("../src/friends/friends-protocol");
const { facing } = require("../src/friends/guest-window");
const THEME = require("../themes/clawd/theme.json");

const A = "0a0a0a0a0a0a0a0a";
const B = "0b0b0b0b0b0b0b0b";
const C = "0c0c0c0c0c0c0c0c";
const LATENCY_MS = 5;
const OPEN_MS = 30;
const WALK_MS = 1500;
const VISIT_ID_RE = /^[a-z0-9-]{1,32}$/;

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

function durationOf(key, overrides = {}) {
  if (Object.hasOwn(overrides, key)) return overrides[key];
  if (key === "walk") return WALK_MS;
  const anim = THEME.companionAnimations[key];
  return anim && anim.duration > 0 ? anim.duration : 3000;
}

// Timers move only when the test says so; now() is the wall clock, which a
// jump moves on its own (a suspended PC, a clock set by hand). Between two
// timers every pending promise callback runs, as in the real event loop.
function fakeClock() {
  let mono = 0;
  let wall = Date.UTC(2026, 11, 16, 15, 0, 0);
  let nextId = 1;
  let turn = 0; // one per timer fired: what runs in its promise callbacks shares it
  const pending = new Map();
  function timersFor(owner) {
    return {
      setTimeout: (fn, ms) => {
        const id = nextId++;
        pending.set(id, { fn, at: mono + Math.max(0, Number(ms) || 0), owner });
        return id;
      },
      clearTimeout: (id) => { pending.delete(id); },
    };
  }
  const settle = async () => {
    for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  async function advance(ms) {
    const end = mono + ms;
    await settle();
    for (;;) {
      let next = null;
      for (const [id, timer] of pending) {
        if (timer.at > end) continue;
        if (!next || timer.at < next.timer.at || (timer.at === next.timer.at && id < next.id)) next = { id, timer };
      }
      if (!next) break;
      wall += next.timer.at - mono;
      mono = next.timer.at;
      pending.delete(next.id);
      turn += 1;
      next.timer.fn();
      await settle();
    }
    wall += end - mono;
    mono = end;
    await settle();
  }
  const count = (owner) => [...pending.values()].filter((timer) => timer.owner === owner).length;
  return { timersFor, advance, settle, now: () => wall, mono: () => mono, turn: () => turn, jump: (ms) => { wall += ms; }, count };
}

// The pet, as src/companion-runtime.js behaves for a visit.
function fakePet(clock, durations, sentSoFar = () => 0) {
  const timers = clock.timersFor("pet");
  const later = (fn, ms) => timers.setTimeout(fn, ms);
  const pet = {
    log: [], plays: [], violations: [], social: null, away: null, working: false, refuse: 0, failSend: false,
    socialFlag: false, deafToHome: false, endAwayAfter: [], beforePlay: null,
  };

  // The module shields itself from a pet that throws, so a wrong call is
  // written down here and checked by the tests.
  pet.playSocial = (parts, options = {}) => {
    const wrong = !Array.isArray(parts) || parts.length === 0 ? "a scene without parts"
      : parts.map((part) => (typeof part.key !== "string" ? `not a key: ${JSON.stringify(part)}`
        : part.key.endsWith("@") ? `${part.key} not turned towards the guest`
          : Object.hasOwn(part, "walk") ? "the host's pet walking" : null)).find(Boolean);
    if (wrong) {
      pet.violations.push(wrong);
      return false;
    }
    if (typeof pet.beforePlay === "function") pet.beforePlay();
    if (pet.refuse > 0) {
      pet.refuse -= 1;
      pet.log.push(["refused", parts[0].key, clock.turn()]);
      return false;
    }
    if (pet.working || pet.social || pet.away) {
      pet.log.push(["refused", parts[0].key, clock.turn()]);
      return false;
    }
    const scene = {
      key: parts[0].key, loopMs: parts[0].loopMs, onEnd: options.onEnd,
      at: clock.mono(), turn: clock.turn(), endedAt: null, endTurn: null, finished: null,
    };
    pet.social = scene;
    pet.plays.push(scene);
    pet.log.push(["play", scene.key]);
    const ms = parts.reduce((sum, part) => sum + (part.loopMs || durationOf(part.key, durations)), 0);
    scene.timer = later(() => endScene(scene, true), ms);
    return true;
  };
  function endScene(scene, finished) {
    if (pet.social !== scene) return;
    pet.social = null;
    timers.clearTimeout(scene.timer);
    scene.endedAt = clock.mono();
    scene.endTurn = clock.turn();
    scene.finished = finished;
    if (typeof scene.onEnd === "function") scene.onEnd(finished);
  }
  pet.stopSocial = () => {
    pet.log.push(["stopSocial"]);
    if (pet.social) endScene(pet.social, false);
    callHome();
  };
  pet.setSocial = (on) => {
    pet.socialFlag = on === true;
    pet.log.push(["setSocial", on]);
  };
  pet.startAway = (options = {}) => {
    if (pet.refuse > 0) {
      pet.refuse -= 1;
      pet.log.push(["away-refused"]);
      return false;
    }
    if (pet.working || pet.social || pet.away) {
      pet.log.push(["away-refused"]);
      return false;
    }
    const trip = { onAway: options.onAway, onEnded: options.onEnded, phase: "in", home: false, reason: null, timer: null };
    pet.away = trip;
    pet.log.push(["startAway", options.thrown === true]);
    if (pet.failSend) {
      // The renderer refused the first send: he never left.
      end(trip, "called");
      return true;
    }
    if (options.thrown === true) enter(trip);
    else trip.timer = later(() => (trip.home ? out(trip, "home") : enter(trip)), durationOf("boxIn"));
    return true;
  };
  function enter(trip) {
    trip.phase = "away";
    pet.log.push(["boxAway"]);
    if (typeof trip.onAway === "function") trip.onAway();
    if (pet.away === trip && trip.phase === "away") trip.timer = later(() => out(trip, "timeout"), 240_000);
  }
  function out(trip, reason) {
    trip.phase = "out";
    trip.reason = reason;
    pet.log.push(["boxOut", reason]);
    trip.timer = later(() => end(trip, reason), durationOf("boxOut"));
  }
  function end(trip, reason) {
    if (pet.away !== trip) return;
    pet.away = null;
    timers.clearTimeout(trip.timer);
    pet.log.push(["home", reason]);
    if (typeof trip.onEnded === "function") trip.onEnded(reason);
  }
  function callHome() {
    const trip = pet.away;
    if (trip) end(trip, trip.phase === "out" ? trip.reason : "called");
  }
  pet.endAway = () => {
    pet.log.push(["endAway"]);
    pet.endAwayAfter.push(sentSoFar());
    if (pet.deafToHome) return; // a runtime that lost the trip: no onEnded ever
    const trip = pet.away;
    if (!trip || trip.home || trip.phase === "out") return;
    trip.home = true;
    if (trip.phase === "away") {
      timers.clearTimeout(trip.timer);
      out(trip, "home");
    }
  };
  // Work (an agent, a permission) takes his screen: a social scene is cut
  // and, away, he is home at once.
  pet.work = () => {
    pet.working = true;
    pet.log.push(["work"]);
    if (pet.social) endScene(pet.social, false);
    callHome();
  };
  pet.count = (what) => pet.log.filter((entry) => entry[0] === what).length;
  return pet;
}

// The guest window, as src/friends/guest-window.js behaves.
function fakeGuest(clock, durations, { onSendHome, onLost } = {}, side) {
  const timers = clock.timersFor("guest");
  const g = {
    acts: [], leaves: [], worn: [], sideValue: side, ready: false, closed: false, closedAt: null,
    current: null, leaving: null, handles: new Set(), openedWith: null, failOpen: false, hang: false, hangLeave: false,
  };
  const later = (fn, ms) => {
    const id = timers.setTimeout(() => {
      g.handles.delete(id);
      fn();
    }, ms);
    g.handles.add(id);
    return id;
  };
  const drop = (id) => {
    if (id === null) return;
    timers.clearTimeout(id);
    g.handles.delete(id);
  };
  function act(entry, ms, internal = false) {
    return new Promise((resolve) => {
      if (g.closed || !g.ready || (g.leaving && !internal)) {
        resolve(false);
        return;
      }
      if (g.current) g.current.end(false);
      const me = {
        ...entry, internal, at: clock.mono(), turn: clock.turn(), endedAt: null, endTurn: null,
        ok: null, done: false, timer: null, waiters: [],
      };
      me.end = (ok) => {
        if (me.done) return;
        me.done = true;
        drop(me.timer);
        if (g.current === me) g.current = null;
        me.endedAt = clock.mono();
        me.endTurn = clock.turn();
        me.ok = ok;
        resolve(ok);
        for (const wake of me.waiters) wake();
      };
      g.current = me;
      g.acts.push(me);
      if (g.hang && !internal) return; // a part that never ends on its own
      me.timer = later(() => {
        if (entry.kind === "walk" && entry.place === "behind") g.sideValue = g.sideValue === "left" ? "right" : "left";
        me.end(true);
      }, ms);
    });
  }
  g.open = (args) => {
    g.openedWith = args;
    return new Promise((resolve) => {
      later(() => {
        if (g.closed) return resolve(false);
        if (g.failOpen) {
          g.close();
          return resolve(false);
        }
        g.ready = true;
        return resolve(true);
      }, OPEN_MS);
    });
  };
  g.play = (key, { loopMs } = {}) => {
    const shown = key.endsWith("@") ? facing(key, g.sideValue === "left" ? "right" : "left") : key;
    return act({ kind: "play", key: shown, asked: key, loopMs }, loopMs || durationOf(shown, durations));
  };
  g.walk = (style, place) => act({ kind: "walk", key: "walk", style, place }, durationOf("walk", durations));
  g.side = () => g.sideValue;
  g.wear = (look) => { g.worn.push(look); };
  g.fly = () => Promise.resolve(false);
  g.leave = ({ quick = false } = {}) => {
    g.leaves.push({ quick, at: clock.mono(), turn: clock.turn() });
    if (g.closed || !g.ready) {
      g.close();
      return Promise.resolve();
    }
    if (g.leaving) {
      if (quick) hurry();
      return g.leaving.promise;
    }
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    g.leaving = { promise, resolve, quick: false, timer: null };
    if (g.hangLeave) return promise; // a window that never gets out of the way
    if (quick) hurry();
    (async () => {
      if (g.current) await new Promise((wake) => g.current.waiters.push(wake));
      if (g.closed) return;
      if (await act({ kind: "play", key: "boxIn" }, durationOf("boxIn"), true)) {
        await act({ kind: "play", key: "boxLift" }, durationOf("boxLift"), true);
      }
      g.close();
    })();
    return promise;
  };
  function hurry() {
    if (!g.leaving || g.leaving.quick) return;
    g.leaving.quick = true;
    g.leaving.timer = later(() => g.close(), 3900);
    if (g.current && !g.current.internal) g.current.end(false);
  }
  g.close = () => {
    if (g.closed) return;
    g.closed = true;
    g.ready = false;
    g.closedAt = clock.mono();
    if (g.current) g.current.end(false);
    for (const id of [...g.handles]) drop(id);
    if (g.leaving) g.leaving.resolve();
  };
  g.windows = () => (g.closed || !g.ready ? [] : [{}]);
  // What the window does on its own.
  g.lose = (reason) => {
    g.close();
    onLost(reason);
  };
  g.menuSendHome = () => onSendHome();
  g.played = () => g.acts.map((entry) => entry.key);
  return g;
}

// Clawds on one line. `manual` ones have no visits of their own: the test
// speaks for them and reads what they are sent.
function world({ ids = [A, B], manual = [], durations = {}, side = "right", seed = 7, has = () => true, selfIds = true, skit } = {}) {
  const clock = fakeClock();
  const log = [];
  const down = new Set();
  const nodes = {};
  const pair = (x, y) => (x < y ? `${x}|${y}` : `${y}|${x}`);
  function deliver(from, to, message) {
    if (down.has(pair(from, to)) || !nodes[to]) return false;
    const parsed = parseMessage(JSON.parse(JSON.stringify(message)));
    assert.ok(parsed, `not a valid message on the wire: ${JSON.stringify(message)}`);
    log.push({ from, to, at: clock.mono(), ...parsed });
    clock.timersFor("line").setTimeout(() => {
      const node = nodes[to];
      if (down.has(pair(from, to)) || !node.visits || node.deaf) return;
      node.visits.receive(from, { ...parsed });
    }, LATENCY_MS);
    return true;
  }
  ids.forEach((id, index) => {
    const node = {
      id, can: { host: true, travel: true }, guests: [], changes: 0, personality: "balanced", deaf: false, noVisits: new Set(),
      offline: new Set(), refused: [], refusedThrows: false, levels: {}, visited: [],
    };
    nodes[id] = node;
    if (manual.includes(id)) return;
    node.pet = fakePet(clock, durations, () => log.length);
    node.side = side;
    node.visits = createVisits({
      selfId: selfIds ? id : undefined,
      send: (to, message) => deliver(id, to, message),
      isOnline: (to) => !!nodes[to] && !down.has(pair(id, to)) && !node.offline.has(to),
      getFriend: (friendId) => (ids.includes(friendId) && friendId !== id
        ? {
          id: friendId, name: `Clawd ${friendId.slice(0, 2)}`, look: { head: "beanie" }, personality: "balanced",
          visits: !node.noVisits.has(friendId),
        }
        : null),
      pet: node.pet,
      openGuest: (options) => {
        const guest = fakeGuest(clock, durations, options, node.side);
        node.guests.push(guest);
        return guest;
      },
      canHost: () => node.can.host,
      canTravel: () => node.can.travel,
      timers: clock.timersFor(id),
      now: clock.now,
      random: seeded(seed * 31 + index),
      onChange: () => { node.changes += 1; },
      onRefused: (friendId, reason) => {
        node.refused.push([friendId, reason]);
        if (node.refusedThrows) throw new Error("bubble broke");
      },
      onVisited: (friendId) => node.visited.push(friendId),
      friendLevel: (friendId) => node.levels[friendId] || 0,
      personality: () => node.personality,
      hasArt: has,
      skit,
    });
  });
  const between = (x, y) => log.filter((m) => (m.from === x && m.to === y) || (m.from === y && m.to === x));
  return {
    clock, log, nodes,
    cut: (x, y) => down.add(pair(x, y)),
    violations: () => Object.values(nodes).flatMap((node) => (node.pet ? node.pet.violations : [])),
    types: (x = A, y = B) => between(x, y).map((m) => m.t),
    sent: (from, t) => log.filter((m) => m.from === from && (!t || m.t === t)),
    say: (from, to, message) => nodes[to].visits.receive(from, { ...message }),
  };
}

// Until `ready()` holds, in small steps; false when it never did.
async function until(w, ready, { step = 50, max = 300_000 } = {}) {
  for (let spent = 0; spent <= max; spent += step) {
    if (ready()) return true;
    await w.clock.advance(step);
  }
  return ready();
}

// A visits B, and the test stops once B's pet plays a part of his own.
async function midVisit(w, { from = A, to = B } = {}) {
  assert.deepEqual(w.nodes[from].visits.go(to), { ok: true });
  assert.ok(await until(w, () => !!w.nodes[to].pet.social), "the host plays a part");
}

const idle = (node) => node.visits.state().away === null && node.visits.state().guest === null;
const lastSocial = (pet) => {
  const calls = pet.log.filter((entry) => entry[0] === "setSocial");
  return calls.length ? calls[calls.length - 1][1] : undefined;
};

// ── a whole visit ──

test("a whole visit: ask, yes, start, home, and both Clawds end where they began", async () => {
  const w = world();
  const a = w.nodes[A];
  const b = w.nodes[B];

  assert.deepEqual(a.visits.go(B), { ok: true });
  assert.deepEqual(a.visits.state(), { away: { friendId: B, phase: "asking" }, guest: null });
  await w.clock.advance(2 * LATENCY_MS);
  assert.deepEqual(a.visits.state().away, { friendId: B, phase: "leaving" });
  assert.deepEqual(b.visits.state(), { away: null, guest: { friendId: A, phase: "expecting", onScreen: false } });
  assert.equal(b.pet.socialFlag, true, "sleep and roam held while a guest is expected");

  await w.clock.advance(durationOf("boxIn") + 2 * LATENCY_MS);
  assert.deepEqual(a.visits.state().away, { friendId: B, phase: "away" });
  assert.equal(b.visits.state().guest.phase, "playing");
  assert.equal(b.guests.length, 1);
  assert.deepEqual(b.guests[0].openedWith, { look: { head: "beanie" }, name: "Clawd 0a", side: null });

  assert.ok(await until(w, () => idle(a) && idle(b)), "the visit ends");
  assert.deepEqual(w.types(), ["visit-ask", "visit-yes", "visit-start", "visit-home"]);
  assert.deepEqual(w.log.map((m) => m.from), [A, B, A, B]);
  const visitId = w.log[0].visitId;
  assert.match(visitId, VISIT_ID_RE);
  assert.ok(w.log.every((m) => m.visitId === visitId));
  assert.equal(w.log[0].mode, "box");
  const home = w.log[3];
  assert.equal(home.skits[0], "hello");
  assert.ok(home.skits.length === 3 || home.skits.length === 4, home.skits.join());
  assert.equal(home.hat, null);

  // The host: the box drops, he climbs out, the skits, back in, lifted away.
  const guest = b.guests[0];
  const played = guest.played();
  assert.deepEqual(played.slice(0, 3), ["boxDrop", "boxOut", "walk"]);
  assert.deepEqual(played.slice(-2), ["boxIn", "boxLift"]);
  assert.deepEqual(guest.leaves.map((l) => l.quick), [false]);
  assert.ok(guest.closed);
  assert.ok(guest.closedAt <= w.log[3].at, "visit-home once the window is gone");
  assert.equal(b.pet.socialFlag, false);
  assert.deepEqual(b.pet.log.filter((e) => e[0] === "setSocial").map((e) => e[1]), [true, false]);

  // The traveler climbed in, waited, and came out only once told.
  assert.deepEqual(a.pet.log.filter((e) => ["startAway", "boxAway", "endAway", "boxOut", "home"].includes(e[0])), [
    ["startAway", false], ["boxAway"], ["endAway"], ["boxOut", "home"], ["home", "home"],
  ]);
  assert.equal(a.guests.length, 0);
  assert.equal(w.clock.count(A), 0);
  assert.equal(w.clock.count(B), 0);
  assert.ok(a.changes > 0 && b.changes > 0, "onChange told");
  assert.deepEqual(w.violations(), []);
});

test("a skit asked for by name (CLAWD_FRIENDS_SKIT) is the one after hello; an unknown id changes nothing", async () => {
  for (const id of ["coffee", "boo", "napTwo"]) {
    const w = world({ skit: id });
    assert.deepEqual(w.nodes[A].visits.go(B), { ok: true });
    assert.ok(await until(w, () => idle(w.nodes[A]) && idle(w.nodes[B])), id);
    assert.deepEqual(w.sent(B, "visit-home")[0].skits, ["hello", id]);
  }
  for (const id of ["nope", "hello", "constructor", "__proto__", 7, ""]) {
    const w = world({ skit: id });
    assert.deepEqual(w.nodes[A].visits.go(B), { ok: true });
    assert.ok(await until(w, () => idle(w.nodes[A]) && idle(w.nodes[B])), String(id));
    const { skits } = w.sent(B, "visit-home")[0];
    assert.equal(skits[0], "hello");
    assert.ok(skits.length === 3 || skits.length === 4, `${String(id)}: ${skits.join()}`);
  }
});

test("the host turns @ parts towards the side his guest is on", async () => {
  for (const side of ["left", "right"]) {
    const w = world({ side });
    w.nodes[A].visits.go(B);
    assert.ok(await until(w, () => idle(w.nodes[A]) && idle(w.nodes[B])));
    const keys = w.nodes[B].pet.plays.map((scene) => scene.key);
    assert.ok(keys.includes(facing("greet@", side)), `${side}: ${keys.join()}`);
    assert.ok(!keys.includes(facing("greet@", side === "left" ? "right" : "left")), `${side}: ${keys.join()}`);
    // The guest got the @ keys as they are, and turns them himself.
    assert.ok(w.nodes[B].guests[0].acts.some((act) => act.asked === "greet@"));
    assert.deepEqual(w.violations(), []);
  }
});

test("beats follow one another with no gap: every part starts in the turn another one ends", async () => {
  for (const seed of [3, 4, 5]) {
    const w = world({ seed });
    w.nodes[A].visits.go(B);
    assert.ok(await until(w, () => idle(w.nodes[A]) && idle(w.nodes[B])));
    const guest = w.nodes[B].guests[0];
    const parts = [...guest.acts, ...w.nodes[B].pet.plays];
    const ends = new Set(parts.map((part) => part.endTurn));
    const first = guest.acts[0];
    assert.equal(first.key, "boxDrop");
    for (const part of parts) {
      if (part === first) continue;
      assert.ok(ends.has(part.turn), `seed ${seed}: ${part.key} at ${part.at} started in a turn where nothing ended`);
    }
  }
});

test("a part the skits give the host as a walk leaves him standing; the guest plays his side", async () => {
  // Only hello and boo have art, so boo comes second; in about half the
  // visits boo's roles are swapped and the host's first part is a walk.
  const art = new Set(["walkCurious", "greet", "greetLeft", "fakeNap", "boo", "landCheer", "landDizzy", "grumpy"]);
  let swapped = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const w = world({ seed, has: (key) => art.has(key) });
    w.nodes[A].visits.go(B);
    assert.ok(await until(w, () => idle(w.nodes[A]) && idle(w.nodes[B])));
    assert.deepEqual(w.sent(B, "visit-home")[0].skits, ["hello", "boo"]);
    assert.deepEqual(w.violations(), [], `seed ${seed}`);
    const nap = w.nodes[B].guests[0].acts.find((act) => act.key === "fakeNap");
    if (!nap) continue;
    swapped += 1;
    assert.equal(nap.loopMs, 3200, "the guest naps as long as the host would have");
    assert.ok(!w.nodes[B].pet.plays.some((scene) => scene.key === "fakeNap"));
    assert.deepEqual(w.nodes[B].guests[0].leaves.map((l) => l.quick), [false], `seed ${seed}: a whole visit`);
  }
  assert.ok(swapped > 0, "some visit swapped boo's roles");
});

test("state() has the guest on screen only once his window has opened", async () => {
  const w = world({ manual: [A] });
  const b = w.nodes[B];
  w.say(A, B, { t: "visit-ask", visitId: "v1", mode: "box" });
  assert.deepEqual(b.visits.state().guest, { friendId: A, phase: "expecting", onScreen: false }, "only expected");
  w.say(A, B, { t: "visit-start", visitId: "v1" });
  assert.deepEqual(b.visits.state().guest, { friendId: A, phase: "playing", onScreen: false }, "his window is opening");
  await w.clock.advance(OPEN_MS - 1);
  assert.equal(b.visits.state().guest.onScreen, false);
  const changes = b.changes;
  await w.clock.advance(1);
  assert.deepEqual(b.visits.state().guest, { friendId: A, phase: "playing", onScreen: true }, "here he is");
  assert.ok(b.changes > changes, "and onChange says so");
  b.visits.sendGuestHome();
  assert.deepEqual(b.visits.state().guest, { friendId: A, phase: "leaving", onScreen: true }, "still here while he leaves");
  assert.ok(await until(w, () => idle(b), { max: 8000 }));

  // A window that never opens: he is never on screen.
  w.say(A, B, { t: "visit-ask", visitId: "v2", mode: "box" });
  w.say(A, B, { t: "visit-start", visitId: "v2" });
  b.guests[1].failOpen = true;
  const seen = [];
  for (let i = 0; i < 10 && !idle(b); i++) {
    seen.push(b.visits.state().guest.onScreen);
    await w.clock.advance(10);
  }
  assert.ok(idle(b));
  assert.ok(seen.length > 0 && seen.every((value) => value === false), JSON.stringify(seen));
});

// ── who may visit whom ──

test("busy when the host cannot host, already has a guest, or is away himself; off when visits are off", async () => {
  const cases = [
    { why: "cannot host", setup: (w) => { w.nodes[B].can.host = false; }, reason: "busy" },
    { why: "visits off", setup: (w) => { w.nodes[B].can.host = "off"; }, reason: "off" },
    {
      why: "has a guest",
      setup: async (w) => {
        w.nodes[C].visits.go(B);
        assert.ok(await until(w, () => w.nodes[B].visits.state().guest?.phase === "playing"));
      },
      reason: "busy",
    },
    {
      why: "away himself",
      setup: async (w) => {
        w.nodes[B].visits.go(C);
        assert.ok(await until(w, () => w.nodes[B].visits.state().away?.phase === "away"));
      },
      reason: "busy",
    },
    {
      why: "asking someone else",
      setup: (w) => { w.nodes[B].visits.go(C); },
      reason: "busy",
    },
  ];
  for (const { why, setup, reason } of cases) {
    const w = world({ ids: [A, B, C] });
    await setup(w);
    const before = w.nodes[B].pet.count("setSocial");
    assert.deepEqual(w.nodes[A].visits.go(B), { ok: true }, why);
    await w.clock.advance(3 * LATENCY_MS);
    const no = w.sent(B, "visit-no").filter((m) => m.to === A);
    assert.equal(no.length, 1, why);
    assert.equal(no[0].reason, reason, why);
    assert.equal(no[0].visitId, w.sent(A, "visit-ask")[0].visitId, why);
    assert.equal(w.nodes[A].visits.state().away, null, `${why}: back home at once`);
    assert.equal(w.nodes[A].pet.count("startAway"), 0, why);
    assert.equal(w.nodes[B].pet.count("setSocial"), before, `${why}: the refusal holds nothing`);
  }
});

test("go() says why it cannot, and sends nothing then", async () => {
  const w = world({ ids: [A, B, C] });
  const a = w.nodes[A];
  assert.deepEqual(a.visits.go("ffffffffffffffff"), { ok: false, reason: "unknown" });
  a.offline.add(C); // the service says so; the line would still take an ask
  assert.deepEqual(a.visits.go(C), { ok: false, reason: "offline" });
  a.offline.clear();
  w.cut(A, C);
  assert.deepEqual(a.visits.go(C), { ok: false, reason: "offline" }, "an ask that cannot be sent");
  a.noVisits.add(B);
  assert.deepEqual(a.visits.go(B), { ok: false, reason: "no-visits" });
  a.noVisits.clear();
  a.can.travel = false;
  assert.deepEqual(a.visits.go(B), { ok: false, reason: "cannot" });
  assert.equal(w.log.length, 0);
  a.can.travel = true;
  assert.deepEqual(a.visits.go(B), { ok: true });
  assert.deepEqual(a.visits.go(B), { ok: false, reason: "busy" }, "one trip at a time");
  // Hosting, he does not leave.
  w.nodes[C].visits.go(B);
  await w.clock.advance(3 * LATENCY_MS);
  assert.deepEqual(w.nodes[B].visits.go(C), { ok: false, reason: "busy" });
});

test("crossed asks: the lower id's ask goes ahead, the other gets busy, and nobody vanishes", async () => {
  for (const first of [A, B]) {
    const w = world();
    const second = first === A ? B : A;
    assert.deepEqual(w.nodes[first].visits.go(second), { ok: true });
    assert.deepEqual(w.nodes[second].visits.go(first), { ok: true });
    assert.ok(await until(w, () => idle(w.nodes[A]) && idle(w.nodes[B])), `${first} first`);

    const askA = w.sent(A, "visit-ask")[0];
    const askB = w.sent(B, "visit-ask")[0];
    assert.deepEqual(w.sent(A, "visit-no").map((m) => [m.visitId, m.reason]), [[askB.visitId, "busy"]], `${first} first`);
    assert.equal(w.sent(B, "visit-no").length, 0, `${first} first`);
    assert.deepEqual(w.sent(B, "visit-yes").map((m) => m.visitId), [askA.visitId], `${first} first`);
    assert.equal(w.sent(A, "visit-start").length, 1);
    assert.equal(w.sent(B, "visit-start").length, 0);
    assert.equal(w.sent(B, "visit-home").length, 1);
    // A went and came back; B stayed home and hosted.
    assert.equal(w.nodes[A].pet.count("startAway"), 1);
    assert.equal(w.nodes[B].pet.count("startAway"), 0);
    assert.equal(w.nodes[B].guests.length, 1);
    assert.equal(w.nodes[A].guests.length, 0);
    assert.equal(w.nodes[B].pet.socialFlag, false);
    assert.deepEqual(w.violations(), []);
  }
});

test("crossed asks without our own id: both are refused, and nobody vanishes", async () => {
  const w = world({ selfIds: false });
  w.nodes[A].visits.go(B);
  w.nodes[B].visits.go(A);
  await w.clock.advance(1000);
  assert.deepEqual(w.log.map((m) => [m.from, m.t, m.reason]).sort(), [
    [A, "visit-ask", undefined], [A, "visit-no", "busy"], [B, "visit-ask", undefined], [B, "visit-no", "busy"],
  ]);
  assert.ok(idle(w.nodes[A]) && idle(w.nodes[B]));
  assert.equal(w.nodes[A].pet.count("startAway") + w.nodes[B].pet.count("startAway"), 0);
  assert.equal(w.nodes[A].pet.count("setSocial") + w.nodes[B].pet.count("setSocial"), 0);
});

// ── called home, from either side ──

test("called at home (a permission): visit-recall at once, and the guest is gone within 4 s", async () => {
  const w = world();
  const a = w.nodes[A];
  const b = w.nodes[B];
  await midVisit(w);
  const endAways = a.pet.count("endAway");
  a.pet.work();
  // He is home now, with no boxOut over the visual that called him.
  assert.equal(a.visits.state().away, null);
  assert.equal(a.pet.count("endAway"), endAways);
  assert.equal(a.pet.count("boxOut"), 0);
  const recall = w.sent(A, "visit-recall");
  assert.equal(recall.length, 1);
  assert.equal(recall[0].visitId, w.sent(A, "visit-ask")[0].visitId);

  const arrived = recall[0].at + LATENCY_MS;
  await w.clock.advance(4000 + LATENCY_MS);
  const guest = b.guests[0];
  assert.ok(guest.closed, "the guest window closed");
  assert.ok(guest.closedAt - arrived <= 4000, `${guest.closedAt - arrived} ms`);
  assert.deepEqual(guest.leaves.map((l) => l.quick), [true]);
  assert.deepEqual(guest.played().slice(-2), ["boxIn", "boxLift"]);
  assert.equal(w.sent(B, "visit-home").length, 1);
  assert.ok(idle(b));
  assert.equal(b.pet.socialFlag, false);
  // The late visit-home changes nothing at home.
  await w.clock.advance(1000);
  assert.ok(idle(a));
  assert.equal(a.pet.count("endAway"), endAways);
  assert.equal(w.clock.count(A), 0);
  assert.equal(w.clock.count(B), 0);
});

test("recall(): visit-recall first, then he climbs out of the box at home", async () => {
  const w = world();
  const a = w.nodes[A];
  await midVisit(w);
  assert.equal(a.visits.recall(), true);
  assert.equal(w.sent(A, "visit-recall").length, 1);
  assert.equal(a.pet.log.filter((e) => e[0] === "endAway").length, 1);
  const recallIndex = w.log.findIndex((m) => m.t === "visit-recall");
  assert.ok(a.pet.endAwayAfter[0] > recallIndex, "the host is told before he climbs out");
  assert.deepEqual(a.visits.state().away, { friendId: B, phase: "returning" });
  assert.equal(a.visits.recall(), false, "already on his way");
  assert.ok(await until(w, () => idle(a) && idle(w.nodes[B]), { max: 6000 }));
  assert.deepEqual(a.pet.log.filter((e) => e[0] === "home"), [["home", "home"]]);
  assert.deepEqual(w.nodes[B].guests[0].leaves.map((l) => l.quick), [true]);
  assert.equal(w.nodes[B].pet.socialFlag, false);
});

test("recall() while asking or climbing in takes the ask back with visit-cancel", async () => {
  {
    const w = world();
    w.nodes[A].visits.go(B);
    assert.equal(w.nodes[A].visits.recall(), true);
    assert.ok(idle(w.nodes[A]));
    assert.deepEqual(w.types(), ["visit-ask", "visit-cancel"]);
    await w.clock.advance(1000);
    assert.ok(idle(w.nodes[B]));
    assert.equal(w.nodes[B].pet.socialFlag, false);
    // B's yes crossed the cancel: it is answered with another one, and nothing moved.
    assert.deepEqual(w.types(), ["visit-ask", "visit-cancel", "visit-yes", "visit-cancel"]);
    assert.equal(w.nodes[A].pet.count("startAway"), 0);
  }
  {
    const w = world();
    w.nodes[A].visits.go(B);
    await w.clock.advance(2 * LATENCY_MS + 100); // the box is closing over him
    assert.equal(w.nodes[A].visits.state().away.phase, "leaving");
    assert.equal(w.nodes[A].visits.recall(), true);
    assert.ok(await until(w, () => idle(w.nodes[A]) && idle(w.nodes[B]), { max: 8000 }));
    assert.deepEqual(w.types(), ["visit-ask", "visit-yes", "visit-cancel"]);
    assert.equal(w.nodes[B].guests.length, 0);
    assert.equal(w.nodes[B].pet.socialFlag, false);
    assert.deepEqual(w.nodes[A].pet.log.filter((e) => e[0] === "home"), [["home", "home"]]);
  }
});

test("the host starts working: stopSocial, the quick leave, and visit-home", async () => {
  const w = world();
  const a = w.nodes[A];
  const b = w.nodes[B];
  await midVisit(w);
  b.can.host = false; // an agent started on the host's PC
  await w.clock.advance(600);
  assert.equal(b.pet.count("stopSocial"), 1, "his part is cut");
  assert.equal(b.pet.social, null);
  const guest = b.guests[0];
  assert.deepEqual(guest.leaves.map((l) => l.quick), [true]);
  await w.clock.advance(4000);
  assert.ok(guest.closed);
  assert.deepEqual(w.types(), ["visit-ask", "visit-yes", "visit-start", "visit-home"]);
  assert.equal(b.pet.socialFlag, false);
  assert.ok(await until(w, () => idle(a), { max: 4000 }));
  assert.deepEqual(a.pet.log.filter((e) => e[0] === "home"), [["home", "home"]]);
});

test("the host's own part cut short (work's visual, a click) sends the guest home quickly too", async () => {
  const w = world();
  const b = w.nodes[B];
  await midVisit(w);
  b.pet.work();
  await w.clock.advance(4000 + LATENCY_MS);
  assert.ok(b.guests[0].closed);
  assert.deepEqual(b.guests[0].leaves.map((l) => l.quick), [true]);
  assert.equal(w.sent(B, "visit-home").length, 1);
  assert.ok(idle(b));
  assert.equal(b.pet.socialFlag, false);
  assert.ok(await until(w, () => idle(w.nodes[A]), { max: 4000 }));
});

test("a moment the host's pet will not play (another friend's wave) is skipped; the visit goes on", async () => {
  const w = world();
  const b = w.nodes[B];
  await midVisit(w);
  b.pet.refuse = 1;
  // His current part ends, the next is refused once and the guest plays on.
  assert.ok(await until(w, () => idle(w.nodes[A]) && idle(b)));
  assert.ok(b.pet.log.some((e) => e[0] === "refused"));
  assert.deepEqual(w.types(), ["visit-ask", "visit-yes", "visit-start", "visit-home"]);
  assert.deepEqual(b.guests[0].leaves.map((l) => l.quick), [false]);
});

test("work that makes the host's pet refuse his next part sends the guest home in that same turn", async () => {
  const w = world();
  const b = w.nodes[B];
  await midVisit(w);
  b.pet.beforePlay = () => {
    b.pet.beforePlay = null;
    b.can.host = false;
    b.pet.working = true;
  };
  assert.ok(await until(w, () => b.guests[0].leaves.length > 0));
  const refused = b.pet.log.find((e) => e[0] === "refused");
  assert.ok(refused, "his next part was refused");
  assert.equal(b.guests[0].leaves[0].turn, refused[2], "no waiting for the next check");
  assert.deepEqual(b.guests[0].leaves.map((l) => l.quick), [true]);
  assert.ok(await until(w, () => idle(b) && idle(w.nodes[A]), { max: 8000 }));
});

test("sendGuestHome() and the guest's own menu send him home quickly", async () => {
  for (const how of ["api", "menu"]) {
    const w = world();
    const b = w.nodes[B];
    await midVisit(w);
    if (how === "api") assert.equal(b.visits.sendGuestHome(), true);
    else b.guests[0].menuSendHome();
    await w.clock.advance(4000 + LATENCY_MS);
    assert.ok(b.guests[0].closed, how);
    assert.deepEqual(b.guests[0].leaves.map((l) => l.quick), [true], how);
    assert.equal(b.pet.count("stopSocial"), 1, how);
    assert.equal(w.sent(B, "visit-home").length, 1, how);
    assert.equal(b.pet.socialFlag, false, how);
    assert.ok(await until(w, () => idle(w.nodes[A]), { max: 4000 }), how);
    assert.equal(b.visits.sendGuestHome(), false, `${how}: nobody left to send`);
  }
});

// ── the line, the other PC, the clock ──

test("a friend offline on either side: the traveler comes back and the window closes", async () => {
  for (const who of ["both", "traveler", "host"]) {
    const w = world();
    const a = w.nodes[A];
    const b = w.nodes[B];
    await midVisit(w);
    w.cut(A, B);
    if (who !== "host") a.visits.friendOffline(B);
    if (who !== "traveler") b.visits.friendOffline(A);
    await w.clock.advance(4000);
    if (who !== "host") {
      assert.ok(idle(a), who);
      assert.deepEqual(a.pet.log.filter((e) => e[0] === "home"), [["home", "home"]], `${who}: out of the box at home`);
    }
    if (who !== "traveler") {
      assert.ok(idle(b), who);
      assert.ok(b.guests[0].closed, `${who}: no window left behind`);
      assert.equal(b.pet.socialFlag, false, who);
    }
  }
});

test("offline before the box closed: the ask is dropped on both sides", async () => {
  const w = world();
  assert.deepEqual(w.nodes[A].visits.go(B), { ok: true });
  await w.clock.advance(2 * LATENCY_MS);
  assert.equal(w.nodes[A].visits.state().away.phase, "leaving");
  assert.equal(w.nodes[B].visits.state().guest.phase, "expecting");
  w.cut(A, B);
  w.nodes[A].visits.friendOffline(B);
  w.nodes[B].visits.friendOffline(A);
  assert.ok(idle(w.nodes[B]));
  assert.equal(w.nodes[B].pet.socialFlag, false);
  assert.ok(await until(w, () => idle(w.nodes[A]), { max: 6000 }));
  assert.deepEqual(w.nodes[A].pet.log.filter((e) => e[0] === "home"), [["home", "home"]]);
  assert.equal(w.sent(A, "visit-start").length, 0, "the box never told anyone it closed");
  assert.equal(w.nodes[B].guests.length, 0);

  const w2 = world();
  assert.deepEqual(w2.nodes[A].visits.go(B), { ok: true });
  w2.nodes[A].visits.friendOffline(B);
  assert.ok(idle(w2.nodes[A]), "asking: home at once");
});

test("a clock that jumped an hour ends the visit on both sides, even with the line gone", async () => {
  const w = world();
  const a = w.nodes[A];
  const b = w.nodes[B];
  await midVisit(w);
  w.cut(A, B); // each side has to notice on its own
  w.clock.jump(60 * 60 * 1000);
  await w.clock.advance(1000);
  assert.deepEqual(b.guests[0].leaves.map((l) => l.quick), [true]);
  assert.ok(a.pet.count("endAway") >= 1, "the traveler climbs out");
  await w.clock.advance(5000);
  assert.ok(idle(a));
  assert.ok(idle(b));
  assert.ok(b.guests[0].closed);
  assert.equal(b.pet.socialFlag, false);
  assert.equal(w.clock.count(A), 0);
  assert.equal(w.clock.count(B), 0);
});

test("a clock that jumped, with the line up: the traveler sends visit-recall himself", async () => {
  const w = world();
  assert.deepEqual(w.nodes[A].visits.go(B), { ok: true });
  assert.ok(await until(w, () => w.nodes[A].visits.state().away?.phase === "away"));
  w.nodes[B].deaf = true; // only the traveler's own watch can end it
  w.clock.jump(60 * 60 * 1000);
  await w.clock.advance(600);
  assert.deepEqual(w.sent(A).map((m) => m.t), ["visit-ask", "visit-start", "visit-recall"]);
  assert.ok(await until(w, () => idle(w.nodes[A]), { max: 4000 }));
});

test("visit-start when the host can no longer host: visit-home at once, and no window", async () => {
  const w = world({ manual: [A] });
  w.say(A, B, { t: "visit-ask", visitId: "v1", mode: "box" });
  w.nodes[B].can.host = false;
  w.say(A, B, { t: "visit-start", visitId: "v1" });
  assert.deepEqual(w.sent(B).map((m) => [m.t, m.visitId]), [["visit-yes", "v1"], ["visit-home", "v1"]]);
  assert.equal(w.nodes[B].guests.length, 0);
  assert.ok(idle(w.nodes[B]));
  assert.equal(w.nodes[B].pet.socialFlag, false);
  assert.equal(w.clock.count(B), 0);
});

test("the ask gives up after 10 s without an answer, and the host after 10 s without visit-start", async () => {
  {
    const w = world();
    w.nodes[B].deaf = true;
    w.nodes[A].visits.go(B);
    await w.clock.advance(9_900);
    assert.equal(w.nodes[A].visits.state().away.phase, "asking");
    await w.clock.advance(200);
    assert.ok(idle(w.nodes[A]));
    assert.deepEqual(w.types(), ["visit-ask", "visit-cancel"]);
    assert.equal(w.nodes[A].pet.count("startAway"), 0, "nothing moved");
    assert.equal(w.clock.count(A), 0);
  }
  {
    const w = world({ manual: [A] });
    const b = w.nodes[B];
    w.say(A, B, { t: "visit-ask", visitId: "v1", mode: "box" });
    assert.deepEqual(b.visits.state().guest, { friendId: A, phase: "expecting", onScreen: false });
    assert.equal(b.pet.socialFlag, true);
    await w.clock.advance(9_900);
    assert.equal(b.visits.state().guest.phase, "expecting");
    await w.clock.advance(200);
    assert.ok(idle(b));
    assert.equal(b.pet.socialFlag, false);
    assert.deepEqual(w.sent(B).map((m) => [m.t, m.visitId]), [["visit-yes", "v1"], ["visit-cancel", "v1"]]);
    // A traveler who climbed in late is sent straight back out.
    w.say(A, B, { t: "visit-start", visitId: "v1" });
    const back = w.sent(B, "visit-home");
    assert.deepEqual(back.map((m) => [m.visitId, m.skits, m.hat]), [["v1", [], null]]);
    assert.equal(b.guests.length, 0);
    assert.ok(idle(b));
    assert.equal(w.clock.count(B), 0);
  }
});

test("a no that comes later, or an ask nobody answers, is told once with its reason, and nothing else is", async () => {
  for (const [can, reason] of [[false, "busy"], ["off", "off"]]) {
    const w = world();
    w.nodes[B].can.host = can;
    assert.deepEqual(w.nodes[A].visits.go(B), { ok: true });
    assert.deepEqual(w.nodes[A].refused, [], "nothing yet: the ask is on its way");
    await w.clock.advance(3 * LATENCY_MS);
    assert.deepEqual(w.nodes[A].refused, [[B, reason]], reason);
    assert.deepEqual(w.nodes[B].refused, [], reason);
    // The same no again, or one for an ask that is over: nothing more.
    w.say(B, A, { t: "visit-no", visitId: w.sent(A, "visit-ask")[0].visitId, reason });
    w.say(B, A, { t: "visit-no", visitId: "old", reason });
    assert.deepEqual(w.nodes[A].refused, [[B, reason]], reason);
  }
  {
    const w = world();
    w.nodes[B].deaf = true;
    w.nodes[A].visits.go(B);
    await w.clock.advance(9_900);
    assert.deepEqual(w.nodes[A].refused, []);
    await w.clock.advance(200);
    assert.deepEqual(w.nodes[A].refused, [[B, "timeout"]]);
    assert.ok(idle(w.nodes[A]));
  }
  // A no from someone we are not asking, or for another ask, changes nothing.
  {
    const w = world({ ids: [A, B, C] });
    w.nodes[A].visits.go(B);
    w.say(C, A, { t: "visit-no", visitId: w.sent(A, "visit-ask")[0].visitId, reason: "busy" });
    w.say(B, A, { t: "visit-no", visitId: "another", reason: "busy" });
    assert.deepEqual(w.nodes[A].refused, []);
    assert.equal(w.nodes[A].visits.state().away.phase, "asking");
  }
  // Not refusals: a whole visit, crossed asks, an ask taken back, a friend
  // gone while asking, a dispose while asking.
  {
    const w = world();
    w.nodes[A].visits.go(B);
    assert.ok(await until(w, () => w.sent(B, "visit-home").length === 1 && idle(w.nodes[A])));
    w.nodes[A].visits.go(B);
    w.nodes[B].visits.go(A);
    assert.ok(await until(w, () => w.sent(B, "visit-home").length === 2 && idle(w.nodes[A]) && idle(w.nodes[B])));
    assert.equal(w.sent(A, "visit-no").length, 1, "the crossed ask was answered busy");
    w.nodes[A].visits.go(B);
    w.nodes[A].visits.recall();
    w.nodes[A].visits.go(B);
    w.nodes[A].visits.friendOffline(B);
    w.nodes[A].visits.go(B);
    w.nodes[A].visits.dispose();
    await w.clock.advance(20_000);
    assert.deepEqual(w.nodes[A].refused, []);
    assert.deepEqual(w.nodes[B].refused, []);
  }
  // A report that throws breaks nothing.
  {
    const w = world();
    w.nodes[A].refusedThrows = true;
    w.nodes[B].can.host = false;
    w.nodes[A].visits.go(B);
    await w.clock.advance(3 * LATENCY_MS);
    assert.deepEqual(w.nodes[A].refused, [[B, "busy"]]);
    assert.ok(idle(w.nodes[A]));
    w.nodes[B].can.host = true;
    assert.deepEqual(w.nodes[A].visits.go(B), { ok: true }, "the next visit goes ahead");
  }
});

// ── a friend who asks too often ──

// The host's side, with the real module, of a paired friend whose client
// sends visit-ask and its visit-cancel 90 ms later, every 100 ms, for
// `seconds`. Meanwhile the host's own user tries a visit of his own in the
// middle of every ask.
function askLoop(seconds) {
  let now = 1_000_000;
  const timers = [];
  const clock = {
    setTimeout: (fn, ms) => {
      const handle = { fn, at: now + ms };
      timers.push(handle);
      return handle;
    },
    clearTimeout: (handle) => {
      const index = timers.indexOf(handle);
      if (index >= 0) timers.splice(index, 1);
    },
  };
  function advance(ms) {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift();
      now = next.at;
      next.fn();
    }
    now = end;
  }
  let social = false;
  let heldMs = 0;
  let lastFlip = now;
  const sent = [];
  const stats = { setSocial: 0, opened: 0, hostAsked: 0, ownBusy: 0, ownTried: 0 };
  const visits = createVisits({
    send: (id, message) => {
      sent.push(message);
      return true;
    },
    isOnline: () => true,
    getFriend: () => ({ name: "Mallory", look: {}, personality: "balanced", visits: true }),
    pet: {
      playSocial: () => true,
      stopSocial() {},
      setSocial: (on) => {
        stats.setSocial += 1;
        if (social) heldMs += now - lastFlip;
        lastFlip = now;
        social = on === true;
      },
      startAway: () => true,
      endAway() {},
    },
    openGuest: () => {
      stats.opened += 1;
      throw new Error("no window in this loop");
    },
    canHost: () => {
      stats.hostAsked += 1;
      return true;
    },
    canTravel: () => true,
    timers: clock,
    now: () => now,
    random: seeded(3),
    selfId: A,
  });
  for (let i = 0; i < seconds * 10; i++) {
    const visitId = `v${i}`;
    visits.receive(B, { t: "visit-ask", visitId, mode: "box" });
    advance(45);
    stats.ownTried += 1;
    if (visits.go(C).reason === "busy") stats.ownBusy += 1;
    else visits.recall();
    advance(45);
    visits.receive(B, { t: "visit-cancel", visitId });
    advance(10);
  }
  if (social) heldMs += now - lastFlip;
  const answers = sent.filter((m) => m.t === "visit-yes" || m.t === "visit-no");
  return {
    ...stats,
    yes: answers.filter((m) => m.t === "visit-yes").map((m) => Number(m.visitId.slice(1))),
    noReasons: [...new Set(answers.filter((m) => m.t === "visit-no").map((m) => m.reason))],
    answered: answers.length,
    held: heldMs / (seconds * 1000),
    timers: timers.length,
    state: visits.state(),
  };
}

test("a friend who asks and takes it back in a loop is answered busy: no hold on the pet, no window", () => {
  const minute = askLoop(60);
  assert.equal(minute.answered, 600, "every ask is answered");
  // The first ask, and the first one 30 s after it was taken back.
  assert.deepEqual(minute.yes, [0, 301]);
  assert.deepEqual(minute.noReasons, ["busy"]);
  assert.equal(minute.setSocial, 4, "the pet was held for the two yeses only");
  assert.ok(minute.held < 0.01, `the pet was held ${(minute.held * 100).toFixed(1)}% of the minute`);
  assert.equal(minute.hostAsked, 2, "main is not even asked about the others");
  assert.equal(minute.opened, 0);
  assert.equal(minute.ownBusy, 2, "the host's own visits go ahead");
  assert.equal(minute.timers, 0);
  assert.deepEqual(minute.state, { away: null, guest: null });

  // Ten minutes: no more than 6 asks are heard, however long each wait was.
  const ten = askLoop(600);
  assert.deepEqual(ten.yes, [0, 301, 602, 903, 1204, 1505]);
  assert.equal(ten.answered, 6000);
  assert.equal(ten.setSocial, 12);
  assert.equal(ten.opened, 0);
});

test("an ask that never reached visit-start keeps that friend's next asks busy for 30 s; a whole visit does not", async () => {
  const ask = (w, from, visitId) => w.say(from, B, { t: "visit-ask", visitId, mode: "box" });
  const answer = (w, visitId) => w.sent(B).filter((m) => m.visitId === visitId).map((m) => (m.t === "visit-no" ? `no ${m.reason}` : m.t));
  // Taken back, let run out, or the line lost before visit-start.
  const endings = {
    cancelled: (w) => w.say(A, B, { t: "visit-cancel", visitId: "v1" }),
    expired: (w) => w.clock.advance(10_100),
    offline: (w) => w.nodes[B].visits.friendOffline(A),
  };
  for (const [name, end] of Object.entries(endings)) {
    const w = world({ ids: [A, B, C], manual: [A, C] });
    const b = w.nodes[B];
    ask(w, A, "v1");
    assert.deepEqual(answer(w, "v1"), ["visit-yes"], name);
    await end(w);
    assert.ok(idle(b), name);
    const flips = b.pet.count("setSocial");
    await w.clock.advance(29_000);
    ask(w, A, "v2");
    assert.deepEqual(answer(w, "v2"), ["no busy"], `${name}: busy within 30 s`);
    assert.equal(b.pet.count("setSocial"), flips, `${name}: no hold for a busy answer`);
    assert.ok(idle(b), name);
    // Another friend is not kept waiting.
    ask(w, C, "c1");
    assert.deepEqual(answer(w, "c1"), ["visit-yes"], `${name}: another friend`);
    w.say(C, B, { t: "visit-cancel", visitId: "c1" });
    await w.clock.advance(1_100);
    ask(w, A, "v3");
    assert.deepEqual(answer(w, "v3"), ["visit-yes"], `${name}: heard again after 30 s`);
    assert.equal(b.guests.length, 0, name);
  }
  // A visit that reached visit-start, or an ask answered no, keeps nobody waiting.
  {
    const w = world({ manual: [A] });
    const b = w.nodes[B];
    b.can.host = false;
    ask(w, A, "v1");
    assert.deepEqual(answer(w, "v1"), ["no busy"]);
    b.can.host = true;
    ask(w, A, "v2");
    assert.deepEqual(answer(w, "v2"), ["visit-yes"], "a no is no reason to wait");
    w.say(A, B, { t: "visit-start", visitId: "v2" });
    assert.ok(await until(w, () => b.visits.state().guest?.phase === "playing"));
    w.say(A, B, { t: "visit-recall", visitId: "v2" });
    assert.ok(await until(w, () => idle(b), { max: 8000 }));
    ask(w, A, "v3");
    assert.deepEqual(answer(w, "v3"), ["visit-yes"], "after a visit, the next one");
  }
});

// ── stale and foreign messages ──

test("a visit-home from an old visit is ignored", async () => {
  const w = world();
  const a = w.nodes[A];
  a.visits.go(B);
  assert.ok(await until(w, () => idle(a) && idle(w.nodes[B])));
  const old = w.sent(B, "visit-home")[0].visitId;

  a.visits.go(B);
  assert.ok(await until(w, () => a.visits.state().away?.phase === "away"));
  const now = w.sent(A, "visit-ask")[1].visitId;
  assert.notEqual(now, old);
  const endAways = a.pet.count("endAway");
  w.say(B, A, { t: "visit-home", visitId: old, skits: [], hat: null });
  w.say(B, A, { t: "visit-cancel", visitId: old });
  w.say(B, A, { t: "visit-yes", visitId: now });
  assert.deepEqual(a.visits.state().away, { friendId: B, phase: "away" });
  assert.equal(a.pet.count("endAway"), endAways);
  assert.ok(await until(w, () => idle(a) && idle(w.nodes[B])));
  assert.equal(w.sent(B, "visit-home").length, 2);
});

test("messages from another friend do not touch the visit", async () => {
  const w = world({ ids: [A, B, C], manual: [C] });
  const a = w.nodes[A];
  const b = w.nodes[B];
  await midVisit(w);
  const visitId = w.sent(A, "visit-ask")[0].visitId;
  for (const t of ["visit-recall", "visit-cancel", "visit-start", "visit-yes", "visit-no"]) {
    w.say(C, B, { t, visitId, reason: "busy" });
  }
  for (const t of ["visit-home", "visit-cancel", "visit-recall", "visit-yes", "visit-no"]) {
    w.say(C, A, { t, visitId, skits: [], hat: null, reason: "busy" });
  }
  a.visits.friendOffline(C);
  b.visits.friendOffline(C);
  assert.deepEqual(a.visits.state().away, { friendId: B, phase: "away" });
  assert.equal(b.visits.state().guest.friendId, A);
  assert.equal(b.visits.state().guest.phase, "playing");
  assert.ok(await until(w, () => idle(a) && idle(b)));
  assert.deepEqual(w.types(A, B), ["visit-ask", "visit-yes", "visit-start", "visit-home"]);
  assert.deepEqual(b.guests[0].leaves.map((l) => l.quick), [false], "a whole visit");
  // Garbage is ignored too.
  for (const junk of [null, 7, "visit-home", {}, { t: "visit-home" }, { t: "visit-home", visitId: "NO SPACES" }]) {
    a.visits.receive(B, junk);
    b.visits.receive(A, junk);
  }
  assert.ok(idle(a) && idle(b));
});

// ── the 120 s ceiling ──

test("the 120 s ceiling cuts the next skit, never the one under way", async () => {
  // Only hello, coffee and toys have art: the plan is all three, coffee and
  // toys in either order. hello ends at 101.5 s; the second skit starts
  // before 120 s and has a beat that starts after it.
  const art = new Set(["walkCurious", "greet", "greetLeft", "coffee", "content", "curious", "toyYoyo", "toyPlane", "catchHigh"]);
  const durations = {
    greet: 100_000, greetLeft: 100_000, coffee: 20_000, content: 20_000,
    curious: 10_000, toyYoyo: 10_000, toyPlane: 10_000, catchHigh: 10_000,
  };
  const seen = new Set();
  for (let seed = 1; seed <= 12 && seen.size < 2; seed++) {
    const w = world({ seed, has: (key) => art.has(key), durations });
    const b = w.nodes[B];
    w.nodes[A].visits.go(B);
    assert.ok(await until(w, () => idle(w.nodes[A]) && idle(b), { step: 500 }));
    const skits = w.sent(B, "visit-home")[0].skits;
    assert.deepEqual(skits.length, 2, `seed ${seed}: ${skits.join()}`);
    assert.equal(skits[0], "hello");
    seen.add(skits[1]);
    const keys = [...b.guests[0].played(), ...b.pet.plays.map((scene) => scene.key)];
    if (skits[1] === "coffee") {
      assert.ok(keys.includes("content"), `seed ${seed}: coffee's last beat (after 120 s) played: ${keys.join()}`);
      assert.ok(!keys.includes("toyYoyo"), `seed ${seed}: toys never started: ${keys.join()}`);
    } else {
      assert.equal(skits[1], "toys");
      assert.ok(keys.includes("catchHigh") && keys.includes("content"), `seed ${seed}: toys' last beat played: ${keys.join()}`);
      assert.ok(!keys.includes("coffee"), `seed ${seed}: coffee never started: ${keys.join()}`);
    }
    // Played to its end, and then the normal way out.
    assert.ok(b.guests[0].acts.filter((act) => !act.internal).every((act) => act.ok === true), `seed ${seed}`);
    assert.ok(b.pet.plays.every((scene) => scene.finished === true), `seed ${seed}`);
    assert.deepEqual(b.guests[0].leaves.map((l) => l.quick), [false]);
  }
  assert.deepEqual([...seen].sort(), ["coffee", "toys"], "both orders were tried");
});

test("a hello longer than 120 s is the whole visit", async () => {
  const art = new Set(["walkCurious", "greet", "greetLeft", "coffee", "content", "party"]);
  const w = world({ has: (key) => art.has(key), durations: { greet: 125_000, greetLeft: 125_000 } });
  w.nodes[A].visits.go(B);
  assert.ok(await until(w, () => idle(w.nodes[A]) && idle(w.nodes[B]), { step: 500 }));
  assert.deepEqual(w.sent(B, "visit-home")[0].skits, ["hello"]);
});

// ── the traveler's pet says no ──

test("the traveler's pet will not climb in: visit-cancel, and the host stops waiting", async () => {
  for (const how of ["refused", "called before it returned", "cannot travel any more"]) {
    const w = world();
    const a = w.nodes[A];
    a.visits.go(B);
    if (how === "refused") a.pet.refuse = 1;
    else if (how === "called before it returned") a.pet.failSend = true;
    else a.can.travel = false;
    await w.clock.advance(4 * LATENCY_MS);
    assert.ok(idle(a), how);
    assert.deepEqual(w.types(), ["visit-ask", "visit-yes", "visit-cancel"], how);
    assert.ok(idle(w.nodes[B]), how);
    assert.equal(w.nodes[B].pet.socialFlag, false, how);
    assert.equal(w.clock.count(A), 0, how);
  }
});

test("the visit id comes from the injected random, never Math.random", () => {
  const original = Math.random;
  Math.random = () => { throw new Error("Math.random used"); };
  try {
    const ids = [1, 2].map(() => {
      const w = world({ seed: 11 });
      assert.deepEqual(w.nodes[A].visits.go(B), { ok: true });
      return w.sent(A, "visit-ask")[0].visitId;
    });
    assert.match(ids[0], VISIT_ID_RE);
    assert.equal(ids[0], ids[1]);
  } finally {
    Math.random = original;
  }
});

// ── every way out of hosting gives the pet his sleep and roam back ──

test("every way a host's visit ends clears setSocial", async () => {
  const expecting = async (w) => {
    w.say(A, B, { t: "visit-ask", visitId: "v1", mode: "box" });
    assert.equal(w.nodes[B].pet.socialFlag, true);
  };
  const playing = async (w) => {
    await expecting(w);
    w.say(A, B, { t: "visit-start", visitId: "v1" });
    assert.ok(await until(w, () => !!w.nodes[B].pet.social));
  };
  const paths = {
    "normal end": async (w) => {
      await expecting(w);
      w.say(A, B, { t: "visit-start", visitId: "v1" });
    },
    "recall while playing": async (w) => {
      await playing(w);
      w.say(A, B, { t: "visit-recall", visitId: "v1" });
    },
    "cancel while expecting": async (w) => {
      await expecting(w);
      w.say(A, B, { t: "visit-cancel", visitId: "v1" });
    },
    "offline while expecting": async (w) => {
      await expecting(w);
      w.nodes[B].visits.friendOffline(A);
    },
    "offline while playing": async (w) => {
      await playing(w);
      w.nodes[B].visits.friendOffline(A);
    },
    "expecting timeout": expecting,
    "clock jump": async (w) => {
      await playing(w);
      w.clock.jump(60 * 60 * 1000);
    },
    "clock set back": async (w) => {
      await playing(w);
      w.clock.jump(-60 * 60 * 1000);
    },
    "dispose while expecting": async (w) => {
      await expecting(w);
      w.nodes[B].visits.dispose();
    },
    "dispose while playing": async (w) => {
      await playing(w);
      w.nodes[B].visits.dispose();
    },
    "sent home while expecting": async (w) => {
      await expecting(w);
      w.nodes[B].visits.sendGuestHome();
    },
    "sent home while playing": async (w) => {
      await playing(w);
      w.nodes[B].visits.sendGuestHome();
    },
    "window lost": async (w) => {
      await playing(w);
      w.nodes[B].guests[0].lose("no-room");
    },
    "window never opened": async (w) => {
      await expecting(w);
      w.say(A, B, { t: "visit-start", visitId: "v1" });
      assert.equal(w.nodes[B].guests.length, 1);
      w.nodes[B].guests[0].failOpen = true;
    },
    "host can no longer host": async (w) => {
      await playing(w);
      w.nodes[B].can.host = false;
    },
    "host can no longer host at visit-start": async (w) => {
      await expecting(w);
      w.nodes[B].can.host = false;
      w.say(A, B, { t: "visit-start", visitId: "v1" });
    },
    "his part cut": async (w) => {
      await playing(w);
      w.nodes[B].pet.work();
    },
    "yes undeliverable": async (w) => {
      w.cut(A, B);
      w.say(A, B, { t: "visit-ask", visitId: "v1", mode: "box" });
    },
  };
  for (const [name, run] of Object.entries(paths)) {
    const w = world({ manual: [A] });
    await run(w);
    await w.clock.advance(200_000);
    const b = w.nodes[B];
    assert.ok(idle(b), name);
    assert.equal(b.pet.socialFlag, false, name);
    assert.equal(lastSocial(b.pet), false, name);
    for (const guest of b.guests) assert.ok(guest.closed, `${name}: window closed`);
    assert.equal(w.clock.count(B), 0, `${name}: no timer left`);
  }
});

// ── dispose ──

test("dispose() during a visit tells the friend, closes everything and leaves no timer", async () => {
  {
    const w = world();
    const b = w.nodes[B];
    await midVisit(w);
    b.visits.dispose();
    assert.equal(w.clock.count(B), 0);
    assert.ok(b.guests[0].closed);
    assert.equal(b.pet.socialFlag, false);
    assert.equal(b.pet.count("stopSocial"), 1);
    assert.ok(idle(b));
    assert.deepEqual(w.types().slice(-1), ["visit-home"]);
    assert.ok(await until(w, () => idle(w.nodes[A]), { max: 6000 }), "the traveler comes home");
    // Nothing more from a disposed one.
    assert.deepEqual(b.visits.go(A), { ok: false, reason: "off" });
    w.say(A, B, { t: "visit-ask", visitId: "v9", mode: "box" });
    assert.ok(idle(b));
    assert.equal(w.clock.count(B), 0);
  }
  {
    const w = world();
    const a = w.nodes[A];
    await midVisit(w);
    a.visits.dispose();
    assert.equal(w.clock.count(A), 0);
    assert.ok(idle(a));
    assert.deepEqual(w.types().slice(-1), ["visit-recall"]);
    assert.equal(a.pet.count("endAway"), 1, "out of the box at home");
    await w.clock.advance(10_000);
    assert.equal(w.clock.count(A), 0);
    assert.ok(idle(w.nodes[B]));
    assert.ok(w.nodes[B].guests[0].closed);
  }
  for (const phase of ["asking", "leaving"]) {
    const w = world();
    w.nodes[A].visits.go(B);
    if (phase === "leaving") await w.clock.advance(2 * LATENCY_MS);
    assert.equal(w.nodes[A].visits.state().away.phase, phase);
    w.nodes[A].visits.dispose();
    assert.equal(w.clock.count(A), 0, phase);
    assert.deepEqual(w.types().slice(-1), ["visit-cancel"], phase);
    await w.clock.advance(1000);
    assert.ok(idle(w.nodes[B]), phase);
  }
});

// ── when a piece does not do its part ──

test("visit-start that cannot be delivered: he climbs back out at once", async () => {
  const w = world();
  const a = w.nodes[A];
  a.visits.go(B);
  await w.clock.advance(2 * LATENCY_MS);
  assert.equal(a.visits.state().away.phase, "leaving");
  w.cut(A, B); // nobody told the visits yet
  assert.ok(await until(w, () => idle(a), { max: 8000 }));
  assert.equal(w.sent(A, "visit-start").length, 0);
  assert.deepEqual(a.pet.log.filter((e) => ["boxAway", "endAway", "home"].includes(e[0])), [
    ["boxAway"], ["endAway"], ["home", "home"],
  ]);
  assert.equal(w.clock.count(A), 0);
});

test("a runtime that never says he is home: the trip still ends 10 s after he was asked out", async () => {
  const w = world();
  const a = w.nodes[A];
  await midVisit(w);
  a.pet.deafToHome = true;
  a.visits.recall();
  assert.equal(a.visits.state().away.phase, "returning");
  await w.clock.advance(9_000);
  assert.equal(a.visits.state().away.phase, "returning");
  await w.clock.advance(2_000);
  assert.ok(idle(a));
  assert.equal(w.clock.count(A), 0);
  assert.deepEqual(a.visits.go(B), { ok: true }, "free to go again");
});

test("a guest part that never ends: the host's 200 s ceiling sends him home", async () => {
  const w = world();
  const b = w.nodes[B];
  await midVisit(w);
  b.guests[0].hang = true;
  const startedAt = w.sent(A, "visit-start")[0].at + LATENCY_MS;
  assert.ok(await until(w, () => b.guests[0].leaves.length > 0, { step: 500, max: 250_000 }));
  const leftAfter = w.clock.mono() - startedAt;
  assert.ok(leftAfter > 200_000 && leftAfter <= 200_000 + 1_000, `${leftAfter} ms`);
  assert.deepEqual(b.guests[0].leaves.map((l) => l.quick), [true]);
  assert.ok(await until(w, () => idle(b) && idle(w.nodes[A]), { max: 8000 }));
  assert.equal(b.pet.socialFlag, false);
});

test("a window that never gets out of the way is closed anyway", async () => {
  for (const quick of [false, true]) {
    const w = world();
    const b = w.nodes[B];
    await midVisit(w);
    b.guests[0].hangLeave = true;
    if (quick) b.visits.sendGuestHome();
    assert.ok(await until(w, () => b.guests[0].leaves.length > 0));
    const askedAt = b.guests[0].leaves[0].at;
    assert.ok(await until(w, () => b.guests[0].closed, { max: 20_000 }));
    assert.ok(b.guests[0].closedAt - askedAt <= (quick ? 4_000 : 10_000), `${b.guests[0].closedAt - askedAt} ms`);
    assert.ok(idle(b));
    assert.equal(b.pet.socialFlag, false);
    assert.equal(w.sent(B, "visit-home").length, 1);
  }
});

test("dispose() of a host that only expected a guest tells him not to come", async () => {
  const w = world({ manual: [A] });
  w.say(A, B, { t: "visit-ask", visitId: "v1", mode: "box" });
  w.nodes[B].visits.dispose();
  assert.deepEqual(w.sent(B).map((m) => [m.t, m.visitId]), [["visit-yes", "v1"], ["visit-cancel", "v1"]]);
  assert.equal(w.nodes[B].pet.socialFlag, false);
  assert.equal(w.clock.count(B), 0);
});

// ── phase C: friendship ──

test("a visit that really happened is told once on each side; one that never began is not", async () => {
  const w = world();
  const a = w.nodes[A];
  const b = w.nodes[B];
  assert.deepEqual(a.visits.go(B), { ok: true });
  assert.ok(await until(w, () => idle(a) && idle(b)));
  assert.deepEqual([a.visited, b.visited], [[B], [A]]);

  // Refused, or taken back before the box closed: no visit.
  b.can.host = false;
  assert.deepEqual(a.visits.go(B), { ok: true });
  assert.ok(await until(w, () => idle(a) && idle(b)));
  b.can.host = true;
  assert.deepEqual(a.visits.go(B), { ok: true });
  await w.clock.advance(2 * LATENCY_MS);
  assert.equal(a.visits.recall(), true);
  assert.ok(await until(w, () => idle(a) && idle(b)));
  assert.deepEqual([a.visited, b.visited], [[B], [A]]);
  // An ask taken back before visit-start makes the host answer busy for 30 s.
  await w.clock.advance(30_000);

  // Called back from inside the box: it happened, short as it was.
  await midVisit(w);
  assert.equal(a.visits.recall(), true);
  assert.ok(await until(w, () => idle(a) && idle(b)));
  assert.deepEqual([a.visited, b.visited], [[B, B], [A, A]]);

  // dispose() is the app or the network going away: no visit to count.
  await midVisit(w);
  a.visits.dispose();
  b.visits.dispose();
  assert.deepEqual([a.visited, b.visited], [[B, B], [A, A]]);
});

test("the host plans with his own friendship level: hug from Friends (level 2) on", async () => {
  // Art for hello and the hug only: the plan is hello, then hug if allowed.
  const has = (key) => ["greet", "greetLeft", "walkCurious", "walkBouncy", "petting"].includes(key);
  for (const [level, skits] of [[0, ["hello"]], [1, ["hello"]], [2, ["hello", "hug"]], [3, ["hello", "hug"]]]) {
    const w = world({ has });
    w.nodes[B].levels[A] = level; // the host's level decides; the traveler's is not asked
    w.nodes[A].levels[B] = 3 - level;
    assert.deepEqual(w.nodes[A].visits.go(B), { ok: true });
    assert.ok(await until(w, () => idle(w.nodes[A]) && idle(w.nodes[B])));
    assert.deepEqual(w.sent(B, "visit-home")[0].skits, skits, `level ${level}`);
    if (level >= 2) {
      const guest = w.nodes[B].guests[0];
      assert.ok(guest.acts.some((act) => act.kind === "walk" && act.style === "bouncy" && act.place === "close"), "he comes close");
      assert.ok(w.nodes[B].pet.plays.some((scene) => scene.key === "petting" && scene.loopMs === 2600));
    }
    assert.deepEqual(w.violations(), []);
  }
});
