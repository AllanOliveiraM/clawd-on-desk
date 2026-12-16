"use strict";

// Clawd Amigos phase C: friendships that grow with the moments two Clawds
// share, and visits a Clawd makes on his own (spec 7). The rules are pure
// (src/friends/friends-friendship.js); the service counts the moments, says
// when a friendship grew, and draws a visit every 10 minutes.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  POINTS, levelOf, addMoment, spontaneousChance, shouldVisit,
} = require("../src/friends/friends-friendship");
const { SKITS, planVisit } = require("../src/friends/friends-skits");
const { createFriendsService } = require("../src/friends/friends-service");
const { createIdentity, identityId } = require("../src/friends/friends-channel");
const { createTranslator } = require("../src/i18n");
const { showLevelUpBubble, buildLevelUpBubble } = require("../src/friends/friends-bubble");

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
// Local time: the day and the hour are the ones on the person's clock.
const NOON = new Date(2026, 11, 16, 12, 0, 0).getTime();

const friend = (extra = {}) => ({
  id: "0123456789abcdef", name: "Bob", points: 0, counts: {}, lastVisitAt: null, ...extra,
});

// ── the rules ──

test("friendship grows, and one long day does not buy it", () => {
  assert.deepEqual([0, 9, 10, 29, 30, 79, 80].map(levelOf), [0, 0, 1, 1, 2, 2, 3]);
  let bob = friend();
  for (let i = 0; i < 50; i++) bob = addMoment(bob, "visit", NOON);
  assert.deepEqual([bob.points, bob.counts.visit], [20, 50]);
  assert.equal(addMoment(bob, "wave", NOON + DAY).points, 21);
  assert.equal(addMoment(bob, "wave", NOON - 3 * DAY).points, 21, "a clock set back starts another day, never a debt");
});

test("he goes by himself at decent hours and not too often", () => {
  const at = (hour, extra = {}) => shouldVisit({ friend: friend(), personality: "playful", hour, now: NOON, random: () => 0, ...extra });
  assert.deepEqual([6, 7, 22, 23].map((hour) => at(hour)), [false, true, true, false]);
  assert.equal(at(14, { friend: friend({ lastVisitAt: NOON - 44 * MIN }) }), false);
  assert.equal(at(14, { friend: friend({ lastVisitAt: NOON - 46 * MIN }) }), true);
  assert.ok(Math.abs(spontaneousChance({ personality: "shy", level: 3 }) - 0.18) < 1e-9);
});

test("each moment is worth its points, counted apart, and the day turns at local midnight", () => {
  assert.deepEqual(POINTS, { visit: 3, party: 3, hat: 2, ball: 2, wave: 1 });
  let bob = friend();
  bob = addMoment(bob, "visit", NOON);
  bob = addMoment(bob, "party", NOON);
  bob = addMoment(bob, "hat", NOON);
  bob = addMoment(bob, "ball", NOON);
  bob = addMoment(bob, "wave", NOON);
  assert.equal(bob.points, 11);
  assert.deepEqual(bob.counts, { visit: 1, party: 1, hat: 1, ball: 1, wave: 1 });
  assert.equal(bob.today.points, 11);
  assert.equal(levelOf(bob.points), 1);

  // The last moment of a full day gives only what is left of the 20.
  for (let i = 0; i < 3; i++) bob = addMoment(bob, "visit", NOON);
  assert.deepEqual([bob.points, bob.today.points], [20, 20]);
  const lateNight = new Date(2026, 11, 16, 23, 59, 59).getTime();
  const justAfter = new Date(2026, 11, 17, 0, 0, 1).getTime();
  assert.equal(addMoment(bob, "visit", lateNight).points, 20, "still the same day");
  const tomorrow = addMoment(bob, "visit", justAfter);
  assert.deepEqual([tomorrow.points, tomorrow.today.points], [23, 3], "a new day, a new 20");
  assert.notEqual(tomorrow.today.day, bob.today.day);

  // Back to a day already full, after another: that day starts over, the
  // points earned stay. Nothing is ever taken away.
  const back = addMoment(tomorrow, "wave", NOON);
  assert.deepEqual([back.points, back.today.points], [24, 1]);

  // An unknown kind, or a friend with no counts yet, changes nothing it should not.
  assert.deepEqual(addMoment(bob, "hug", NOON), bob);
  assert.deepEqual(addMoment({ id: "x" }, "wave", NOON).counts, { wave: 1 });
  assert.equal(addMoment({ id: "x" }, "wave", NOON).points, 1);
  // The friend passed in is never changed.
  const before = JSON.stringify(bob);
  addMoment(bob, "visit", justAfter);
  assert.equal(JSON.stringify(bob), before);
});

test("the chance of a visit nobody asked for: his personality, plus 4% a level", () => {
  const chance = (personality, level = 0) => spontaneousChance({ personality, level });
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  assert.ok(near(chance("playful"), 0.2));
  assert.ok(near(chance("curious"), 0.16));
  assert.ok(near(chance("calm"), 0.08));
  assert.ok(near(chance("shy"), 0.06));
  assert.ok(near(chance("balanced"), 0.12));
  assert.ok(near(chance(null), 0.12), "unknown: the plain 12%");
  assert.ok(near(chance("playful", 2), 0.28));
  assert.ok(near(chance("balanced", 9), 0.24), "never past best friends");

  const roll = (value, extra = {}) => shouldVisit({ friend: friend(), personality: "balanced", hour: 14, now: NOON, random: () => value, ...extra });
  assert.equal(roll(0.119), true);
  assert.equal(roll(0.12), false);
  assert.equal(roll(0.15, { friend: friend({ points: 30 }) }), true, "friends (level 2) go more often");
  assert.equal(shouldVisit({ friend: null, personality: "playful", hour: 14, now: NOON, random: () => 0 }), false);
  // A last visit "in the future" (the clock was set back since) holds only
  // while it is within 45 minutes of now: never days of waiting.
  assert.equal(roll(0, { friend: friend({ lastVisitAt: NOON + 10 * MIN }) }), false);
  assert.equal(roll(0, { friend: friend({ lastVisitAt: NOON + 3 * DAY }) }), true);
});

// ── the hug ──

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

test("hug only comes once they are Friends (level 2)", () => {
  assert.deepEqual(SKITS.hug, {
    id: "hug", level: 2, swap: false,
    beats: [
      { host: null, guest: { walk: "bouncy", to: "close" } },
      { host: { key: "petting", loopMs: 2600 }, guest: { key: "petting", loopMs: 2600 } },
    ],
  });
  const drawn = (level, host = "balanced", n = 400) => {
    let hits = 0;
    for (let seed = 1; seed <= n; seed++) {
      const ids = planVisit({
        host: { personality: host }, guest: { personality: "balanced" }, has: () => true, hour: 14, level, random: seeded(seed),
      }).map((skit) => skit.id);
      if (ids.includes("hug")) hits += 1;
    }
    return hits / n;
  };
  assert.equal(drawn(undefined), 0, "no level given: level 0");
  assert.equal(drawn(0), 0);
  assert.equal(drawn(1), 0);
  assert.ok(drawn(2) > 0.1, String(drawn(2)));
  assert.ok(drawn(3) > 0.1);
  assert.ok(drawn(2, "calm", 2000) > 1.5 * drawn(2, "balanced", 2000), "calm doubles it");
});

// ── the service: moments, the level-up bubble, the draw ──

function makeClock(start) {
  let t = start;
  let pending = [];
  return {
    now: () => t,
    timers: {
      setTimeout: (fn, ms) => {
        const h = { fn, at: t + Math.max(0, ms || 0), unref() {} };
        pending.push(h);
        return h;
      },
      clearTimeout: (h) => { pending = pending.filter((p) => p !== h); },
    },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = pending.filter((p) => p.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        pending = pending.filter((p) => p !== due);
        t = due.at;
        due.fn();
      }
      t = end;
    },
    // The wall clock jumps (set by hand); the timers keep their turn.
    jump(ms) {
      t += ms;
      for (const p of pending) p.at += ms;
    },
  };
}

function fakeBubble() {
  const b = {
    visible: false,
    shown: [],
    resolve: null,
    getBubbleWindow: () => ({ isDestroyed: () => false, isVisible: () => b.visible }),
    showUpdateBubble(payload) {
      b.shown.push(payload);
      b.visible = true;
      return new Promise((resolve) => { b.resolve = resolve; });
    },
    hideUpdateBubble() { b.visible = false; },
    hideForPolicy() {
      const resolve = b.resolve;
      b.resolve = null;
      if (resolve) resolve({ source: "policy" });
      b.visible = false;
    },
  };
  return b;
}

function fakeLink(opts) {
  const link = {
    opts,
    running: false,
    sent: [],
    onlineIds: new Set(),
    async start() { link.running = true; return 23391; },
    stop() {
      for (const id of [...link.onlineIds]) link.down(id);
      link.running = false;
      return Promise.resolve();
    },
    dial() { return true; },
    invite() { return link.running; },
    cancelInvite() { return true; },
    answerInvite() { return true; },
    blockInvite() { return true; },
    send(id, message) {
      if (!link.running || !link.onlineIds.has(id)) return false;
      link.sent.push({ id, message });
      return true;
    },
    online() { return [...link.onlineIds]; },
    checkNow() {},
    removeFriend(id) { link.onlineIds.delete(id); return opts.store.remove(id); },
    up(id) { link.onlineIds.add(id); opts.emit("online", { id }); },
    down(id) { link.onlineIds.delete(id); opts.emit("offline", { id }); },
    emit(type, payload) { opts.emit(type, payload); },
  };
  return link;
}

function fakeDiscovery() {
  return { async start() {}, stop() { return Promise.resolve(); }, peers: () => [] };
}

// The visits module, as the service sees it: go() is what a draw does.
function fakeVisits(h) {
  return (options) => {
    h.visitOptions = options;
    return {
      go(id) {
        h.goes.push(id);
        return h.goResult;
      },
      // A throw at an outer edge asks the friend it goes to (phase C).
      throwTo(id, options) {
        h.throws.push([id, options]);
        return { ok: true };
      },
      withdrawThrow() { return false; },
      wallHit() { return false; },
      hatChanged() {},
      state: () => ({ away: h.away, guest: h.guest }),
      receive() {},
      friendOffline() {},
      recall() {},
      sendGuestHome() {},
      dispose() {},
    };
  };
}

// The ball game, as the service sees it: a rally that is on while h.rallyOn,
// and whose end the test reports through h.rallyOptions.onEnd.
function fakeRally(h) {
  return (options) => {
    h.rallyOptions = options;
    return {
      serve: () => ({ ok: true }),
      receive() {},
      cancel() { h.rallyOn = false; },
      active: () => h.rallyOn,
      state: () => (h.rallyOn ? { friendId: h.rallyWith, n: 3 } : null),
      record: () => 0,
      friendOffline() {},
      dispose() {},
    };
  };
}

function setup(t, { start = NOON, personality = "playful", lang = "en" } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawd-friendship-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = makeClock(start);
  const h = {
    clock,
    filePath: path.join(dir, "lan-friends.json"),
    config: { enabled: true, name: "Ana", visits: true, spontaneous: true },
    bubble: fakeBubble(),
    dnd: false,
    personality,
    wander: true,
    roll: 0,
    playResult: true,
    plays: [],
    goes: [],
    goResult: { ok: true },
    away: null,
    guest: null,
    visitOptions: null,
    link: null,
    throws: [],
    rallyOn: false,
    rallyWith: null,
    rallyOptions: null,
    rallies: [], // what onRallyEnd heard
  };
  h.service = createFriendsService({
    filePath: h.filePath,
    getConfig: () => ({ ...h.config }),
    getProfile: () => ({ name: "Ana", personality, mood: "content", look: {}, visits: true }),
    playSocial: (parts) => {
      h.plays.push(parts[0].key);
      return h.playResult;
    },
    bubble: {
      updateBubble: h.bubble, t: createTranslator(() => lang), getLang: () => lang, getDoNotDisturb: () => h.dnd,
    },
    onChange: () => {},
    visits: {
      pet: {},
      openGuest: () => null,
      canHost: () => true,
      canTravel: () => true,
      personality: () => h.personality,
      hasArt: () => true,
      canWander: () => h.wander,
    },
    ball: {
      pet: {},
      openBall: () => null,
      canPlay: () => true,
      canStart: () => true,
      getHostBounds: () => null,
      getWorkArea: () => null,
      outerSide: () => "right",
      personality: () => h.personality,
    },
    onRallyEnd: (result) => h.rallies.push(result),
    deps: {
      timers: clock.timers,
      now: clock.now,
      random: () => h.roll,
      createLink: (o) => {
        h.link = fakeLink(o);
        return h.link;
      },
      createDiscovery: fakeDiscovery,
      createVisits: fakeVisits(h),
      createRally: fakeRally(h),
      networkInterfaces: () => ({}),
    },
  });
  h.store = () => h.link.opts.store;
  // A friend online who takes visits (or not).
  h.befriend = (name, { online = true, visits = true, points = 0 } = {}) => {
    const { publicKey } = createIdentity();
    const id = identityId(publicKey);
    assert.ok(h.store().add({ id, name, publicKey, pairKey: "c2VjcmV0", points }));
    if (online) {
      h.link.up(id);
      h.link.emit("message", { id, message: { t: "profile", name, personality: "calm", mood: "content", look: {}, visits } });
    }
    return id;
  };
  h.say = (id, t) => h.link.emit("message", { id, message: { t } });
  h.mine = (id) => h.service.snapshot().friends.find((f) => f.id === id);
  t.after(() => h.service.dispose());
  return h;
}

test("waves that got there, parties together and finished visits make a friendship grow", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = h.befriend("Bia");
  assert.deepEqual(
    (({ level, counts, recordBall }) => ({ level, counts, recordBall }))(h.mine(bia)),
    { level: 0, counts: {}, recordBall: 0 },
  );

  h.say(bia, "wave"); // she waved and he greeted her: +1
  assert.deepEqual(await h.service.action({ op: "wave", id: bia }), { status: "ok" }); // ours got there: +1
  h.say(bia, "party"); // he partied along: +3
  h.visitOptions.onVisited(bia); // a visit, either way, is over: +3
  assert.equal(h.store().get(bia).points, 8);
  assert.deepEqual(h.mine(bia).counts, { wave: 2, party: 1, visit: 1 });
  assert.equal(h.store().get(bia).lastVisitAt, NOON, "the 45 minutes count from here");

  // A wave that never got there counts nothing; nor does a party he could not join.
  h.link.down(bia);
  assert.equal((await h.service.action({ op: "wave", id: bia })).status, "error");
  h.link.up(bia);
  h.playResult = false;
  h.clock.advance(61_000);
  h.say(bia, "party");
  h.say(bia, "wave");
  assert.equal(h.store().get(bia).points, 8);

  // Later phases: a stolen hat and a ball rally (task C5 wires them).
  assert.equal(h.service.noteMoment(bia, "hat"), true);
  assert.equal(h.service.noteMoment(bia, "ball"), true);
  assert.equal(h.service.noteMoment(bia, "nope"), false);
  assert.equal(h.service.noteMoment("ffffffffffffffff", "hat"), false);
  assert.equal(h.store().get(bia).points, 12);
  assert.equal(h.mine(bia).level, 1);

  // The best rally only goes up.
  assert.equal(h.service.noteBallRecord(bia, 7), true);
  h.service.noteBallRecord(bia, 3);
  assert.equal(h.mine(bia).recordBall, 7);
  h.service.noteBallRecord(bia, 9);
  assert.equal(h.mine(bia).recordBall, 9);
  for (const bad of [0, -1, 1.5, "12", null, 10_001]) assert.equal(h.service.noteBallRecord(bia, bad), false, String(bad));
  assert.equal(h.mine(bia).recordBall, 9);

  // 20 a day at most, then the next day goes on; all of it on disk.
  for (let i = 0; i < 10; i++) h.service.noteMoment(bia, "visit");
  assert.equal(h.store().get(bia).points, 20);
  h.clock.jump(DAY);
  h.service.noteMoment(bia, "visit");
  assert.equal(h.store().get(bia).points, 23);
  h.store().flush();
  const saved = JSON.parse(fs.readFileSync(h.filePath, "utf8")).friends.find((f) => f.id === bia);
  assert.equal(saved.points, 23);
  assert.equal(saved.recordBall, 9);
  assert.deepEqual(saved.today, { day: "2026-12-17", points: 3 });
  assert.equal(saved.counts.visit, 12);
});

test("a visit knows how good friends they are", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = h.befriend("Bia", { points: 35 });
  // The director asks the level by friendLevel (hug from 2, hatHeist from 1).
  assert.equal(h.visitOptions.friendLevel(bia), 2);
  h.store().update(bia, { points: 12 });
  assert.equal(h.visitOptions.friendLevel(bia), 1);
  h.store().update(bia, { points: 3 });
  assert.equal(h.visitOptions.friendLevel(bia), 0);
  assert.equal(h.visitOptions.friendLevel("ffffffffffffffff"), 0, "nobody we know");
  assert.equal("level" in h.visitOptions.getFriend(bia), false, "one way to ask it, not two");
});

test("a friendship that grows says so once, by name and level, never during Do Not Disturb", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = h.befriend("Bia", { points: 9 });
  h.say(bia, "wave"); // 10: Pals
  // The wave's own bubble first; the news waits for a free bubble.
  assert.deepEqual(h.bubble.shown.map((p) => p.title), ["⁨Bia⁩ waved at you"]);
  h.clock.advance(8000);
  const grew = h.bubble.shown.slice(1);
  assert.equal(grew.length, 1);
  assert.match(grew[0].title, /⁨Bia⁩/);
  assert.match(`${grew[0].title} ${grew[0].message}`, /Pals/);
  assert.equal(grew[0].requireAction, true, "held as a prompt, like a wave");

  // More points at the same level: nothing more to say.
  h.clock.advance(60_000);
  for (let i = 0; i < 5; i++) h.service.noteMoment(bia, "visit");
  h.clock.advance(60_000);
  assert.equal(h.bubble.shown.length, 2);

  // Do Not Disturb: the level grows, the bubble stays away, and never comes later.
  h.store().update(bia, { points: 28 });
  h.dnd = true;
  h.service.noteMoment(bia, "hat"); // 30: Friends
  h.clock.advance(60_000);
  h.dnd = false;
  h.clock.advance(60_000);
  assert.equal(h.bubble.shown.length, 2);
  assert.equal(h.mine(bia).level, 2);

  // Best friends, in Portuguese.
  const pt = setup(t, { lang: "pt-BR" });
  await pt.service.sync();
  const caio = pt.befriend("Caio", { points: 77 });
  pt.service.noteMoment(caio, "visit");
  assert.equal(pt.bubble.shown.length, 1);
  assert.match(`${pt.bubble.shown[0].title} ${pt.bubble.shown[0].message}`, /Melhores amigos/);
  assert.match(pt.bubble.shown[0].title, /⁨Caio⁩/);
});

test("every 10 minutes, now and then, he goes to see a friend on his own", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = h.befriend("Bia");
  h.befriend("Caio", { visits: false }); // takes no visits
  h.befriend("Dani", { online: false });
  h.clock.advance(10 * MIN - 1);
  assert.deepEqual(h.goes, []);
  h.clock.advance(1);
  assert.deepEqual(h.goes, [bia], "the only one online who takes visits");

  // Not when the roll says no.
  h.roll = 0.5;
  h.clock.advance(10 * MIN);
  assert.equal(h.goes.length, 1);
  h.roll = 0;

  // Not within 45 minutes of the last visit with her, whoever went where.
  h.visitOptions.onVisited(bia);
  h.clock.advance(40 * MIN);
  assert.equal(h.goes.length, 1);
  h.clock.advance(10 * MIN);
  assert.equal(h.goes.length, 2);
});

test("the draw stays still: Stay put, the switch off, visits off, a visit, an invitation, nobody online, at night", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = h.befriend("Bia");
  const tick = () => {
    const before = h.goes.length;
    h.clock.advance(10 * MIN);
    return h.goes.length > before;
  };
  const blocked = [
    ["Stay put", () => { h.wander = false; }, () => { h.wander = true; }],
    ["the switch off", () => { h.config.spontaneous = false; }, () => { h.config.spontaneous = true; }],
    ["visits off", () => { h.config.visits = false; }, () => { h.config.visits = true; }],
    ["someone away", () => { h.away = { friendId: bia, phase: "away" }; }, () => { h.away = null; }],
    ["a guest here", () => { h.guest = { friendId: bia, phase: "playing" }; }, () => { h.guest = null; }],
    ["an invitation to us", () => {
      h.link.emit("invite", { inviteId: "i1", name: "Nina", code: "123456" });
    }, () => { h.link.emit("invite-closed", { inviteId: "i1" }); }],
    ["nobody online", () => { h.link.down(bia); }, () => {
      h.link.up(bia);
      h.link.emit("message", { id: bia, message: { t: "profile", name: "Bia", personality: "calm", mood: "content", look: {}, visits: true } });
    }],
  ];
  for (const [why, on, off] of blocked) {
    on();
    assert.equal(tick(), false, why);
    off();
  }
  // Our own invitation, until it ends.
  assert.deepEqual(await h.service.action({ op: "invite-address", address: "192.168.0.50" }), { status: "ok" });
  assert.equal(tick(), false, "inviting");
  await h.service.action({ op: "cancel-invite" });

  // 11 at night to 7 in the morning: asleep.
  h.clock.jump(new Date(2026, 11, 16, 23, 5, 0).getTime() - h.clock.now());
  assert.equal(tick(), false, "23:15");
  h.clock.jump(new Date(2026, 11, 17, 6, 52, 0).getTime() - h.clock.now());
  assert.equal(tick(), true, "7:02");
  assert.deepEqual(h.goes, [bia]);
});

test("a visit nobody asked for that comes to nothing says nothing; one the person asked for still does", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = h.befriend("Bia");
  h.clock.advance(10 * MIN);
  assert.deepEqual(h.goes, [bia]);
  h.visitOptions.onRefused(bia, "busy");
  h.clock.advance(1000);
  assert.deepEqual(h.bubble.shown, [], "he simply stays home");

  assert.deepEqual(await h.service.action({ op: "visit", id: bia }), { status: "ok" });
  h.visitOptions.onRefused(bia, "busy");
  assert.equal(h.bubble.shown.length, 1);
  assert.match(h.bubble.shown[0].message, /⁨Bia⁩/);

  // A click on Visit that could not start (one is already asking) leaves the
  // one nobody asked for as it was: still quiet.
  h.clock.advance(10 * MIN);
  assert.equal(h.goes.length, 3);
  h.goResult = { ok: false, reason: "busy" };
  assert.equal((await h.service.action({ op: "visit", id: bia })).status, "error");
  h.visitOptions.onRefused(bia, "busy");
  assert.equal(h.bubble.shown.length, 1);
});

test("the news waits up to 30 s for a free bubble, and gives up the moment Do Not Disturb starts", () => {
  const t = createTranslator(() => "en");
  assert.equal(buildLevelUpBubble("Bia", 0, { t }), null, "acquaintances is where everyone starts");
  assert.equal(buildLevelUpBubble("Bia", 4, { t }), null);
  const b3 = buildLevelUpBubble("Bia\u202e", 3, { t });
  assert.equal(b3.title, "\u2068Bia\u2069 and your Clawd got closer");
  assert.equal(b3.message, "Friendship level: Best friends");

  // Busy all along: it gives up after 30 s, and never shows.
  const clock = makeClock(NOON);
  const busy = fakeBubble();
  busy.visible = true;
  const handle = showLevelUpBubble("Bia", 1, { updateBubble: busy, t, lang: "en", timers: clock.timers });
  clock.advance(60_000);
  busy.visible = false;
  clock.advance(60_000);
  assert.deepEqual(busy.shown, []);
  assert.equal(handle.isOpen(), false);

  // Do Not Disturb comes on while it waits: it never shows, even once both are over.
  let dnd = false;
  const waiting = fakeBubble();
  waiting.visible = true;
  showLevelUpBubble("Bia", 2, { updateBubble: waiting, t, lang: "en", timers: clock.timers, isQuiet: () => dnd });
  clock.advance(4000);
  dnd = true;
  clock.advance(2000);
  waiting.visible = false;
  dnd = false;
  clock.advance(60_000);
  assert.deepEqual(waiting.shown, []);

  // Free soon enough: it shows for 7 s, then goes; close() takes it away early.
  const free = fakeBubble();
  free.visible = true;
  const shown = showLevelUpBubble("Bia", 2, { updateBubble: free, t, lang: "en", timers: clock.timers });
  clock.advance(10_000);
  free.visible = false;
  clock.advance(2000);
  assert.equal(free.shown.length, 1);
  assert.equal(free.shown[0].message, "Friendship level: Friends");
  assert.equal(shown.isOpen(), true);
  clock.advance(7000);
  assert.equal(shown.isOpen(), false);
  assert.equal(free.visible, false);
});

// ── phase C, wired together (task C5) ──

test("a stolen hat and a ball rally make a friendship grow, and the rally's record is the saved one", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = h.befriend("Bia", { points: 5 });
  h.store().update(bia, { recordBall: 9 });

  // A hat changed heads with Bia (either side): +2.
  h.visitOptions.onHatTaken(bia);
  assert.equal(h.store().get(bia).points, 7);
  assert.deepEqual(h.mine(bia).counts, { hat: 1 });

  // A rally of 4 with her: +2, and the record stays 9, the saved one,
  // whatever the rally module kept in memory this session.
  h.rallyOptions.onEnd({ friendId: bia, n: 4, winner: "me", record: 4, newRecord: true });
  assert.equal(h.store().get(bia).points, 9);
  assert.deepEqual(h.mine(bia).counts, { hat: 1, ball: 1 });
  assert.equal(h.store().get(bia).recordBall, 9);
  const shown = h.bubble.shown.at(-1);
  assert.match(shown.message, /Your record together: 9\./);
  assert.doesNotMatch(shown.message, /New record/);
  assert.deepEqual(h.rallies, [{ friendId: bia, n: 4, winner: "me" }]);

  // A longer one beats it, and is saved.
  h.clock.advance(10_000);
  h.bubble.hideForPolicy();
  h.rallyOptions.onEnd({ friendId: bia, n: 12, winner: "friend", record: 12, newRecord: true });
  assert.equal(h.store().get(bia).recordBall, 12);
  assert.equal(h.store().get(bia).points, 11);
  assert.match(h.bubble.shown.at(-1).message, /New record together: 12!/);
  h.store().flush();
  const saved = JSON.parse(fs.readFileSync(h.filePath, "utf8")).friends.find((f) => f.id === bia);
  assert.deepEqual([saved.recordBall, saved.counts], [12, { hat: 1, ball: 2 }]);
});

test("a throw goes to the best friend online: most points, then the latest visit, then who came online first", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = h.befriend("Bia", { points: 4 });
  const caio = h.befriend("Caio", { points: 12 });
  const dani = h.befriend("Dani", { points: 12 });
  h.befriend("Edu", { points: 50, visits: false }); // takes no visits
  h.befriend("Fê", { points: 60, online: false });
  const THROW = { flight: 1, side: "right", speed: 2000, etaMs: 300, outer: true };
  const target = () => {
    h.throws.length = 0;
    h.service.noteThrow({ ...THROW });
    return h.throws.map(([id]) => id);
  };
  assert.deepEqual(target(), [caio], "a tie on points: who came online first");
  // The visit with Dani is the latest one (onVisited also gives her +3).
  h.store().update(dani, { lastVisitAt: NOON - 5 * MIN });
  h.store().update(caio, { lastVisitAt: NOON - 50 * MIN });
  assert.deepEqual(target(), [dani], "a tie on points: the latest visit");
  h.visitOptions.onVisited(bia); // Bia: 4 + 3, and now the latest visit
  assert.deepEqual(target(), [dani], "points come first");
  h.service.noteMoment(bia, "visit");
  h.service.noteMoment(bia, "visit"); // 13
  assert.deepEqual(target(), [bia]);
});

test("no visit on his own while a ball is in the air", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = h.befriend("Bia");
  h.rallyOn = true;
  h.rallyWith = bia;
  h.clock.advance(10 * MIN);
  assert.deepEqual(h.goes, [], "the draw waits for the rally to end");
  h.rallyOn = false;
  h.clock.advance(10 * MIN);
  assert.deepEqual(h.goes, [bia]);
});

test("a visit on his own that went ahead leaves no quiet mark behind for the next ask", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = h.befriend("Bia");
  h.clock.advance(10 * MIN);
  assert.deepEqual(h.goes, [bia]);
  // She said yes: he is on his way, then home again.
  h.away = { friendId: bia, phase: "leaving" };
  h.visitOptions.onChange();
  h.away = { friendId: bia, phase: "away" };
  h.visitOptions.onChange();
  h.away = null;
  h.visitOptions.onChange();
  // Whatever asks her next and comes to nothing was asked by someone.
  h.visitOptions.onRefused(bia, "busy");
  assert.equal(h.bubble.shown.length, 1, "the refusal is said");
  assert.match(h.bubble.shown[0].message, /⁨Bia⁩/);

  // One that is still waiting for its answer keeps its quiet.
  h.clock.advance(10 * MIN);
  assert.equal(h.goes.length, 2);
  h.away = { friendId: bia, phase: "asking" };
  h.visitOptions.onChange();
  h.away = null;
  h.visitOptions.onRefused(bia, "busy");
  h.clock.advance(10_000);
  assert.equal(h.bubble.shown.length, 1, "nobody asked for that one");
});

test("a friendship that grows while he is away at a friend's says so once he is home", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = h.befriend("Bia", { points: 9 });
  h.away = { friendId: bia, phase: "away" };
  h.service.noteMoment(bia, "hat"); // 11: Pals, heard in the box on the way home
  h.clock.advance(6000);
  assert.deepEqual(h.bubble.shown, [], "no bubble beside the box");
  h.away = { friendId: bia, phase: "returning" };
  h.clock.advance(2000);
  assert.deepEqual(h.bubble.shown, [], "nor while he climbs out");
  h.away = null;
  h.clock.advance(2000);
  assert.equal(h.bubble.shown.length, 1);
  assert.match(`${h.bubble.shown[0].title} ${h.bubble.shown[0].message}`, /Pals/);

  // Away past the 30 s it waits: the news is let go, the level stays.
  h.bubble.hideForPolicy();
  h.store().update(bia, { points: 29 });
  h.away = { friendId: bia, phase: "away" };
  h.service.noteMoment(bia, "visit"); // 32: Friends
  h.clock.advance(40_000);
  h.away = null;
  h.clock.advance(60_000);
  assert.equal(h.bubble.shown.length, 1);
  assert.equal(h.mine(bia).level, 2);
});
