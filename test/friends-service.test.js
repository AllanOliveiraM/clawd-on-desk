"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createFriendsService, listAddresses } = require("../src/friends/friends-service");
const { createIdentity, identityId } = require("../src/friends/friends-channel");
const { createFriendsLink } = require("../src/friends/friends-link");
const { parseMessage } = require("../src/friends/friends-protocol");
const { createTranslator } = require("../src/i18n");

const flush = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, ms = 4000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await sleep(10);
  }
}

// Timers a test moves by hand.
function makeClock(start = 1_000_000) {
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
    pending: () => pending.length,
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
  };
}

function fakeUpdateBubble() {
  const b = {
    visible: false,
    shown: [],
    hides: 0,
    resolve: null,
    getBubbleWindow: () => ({ isDestroyed: () => false, isVisible: () => b.visible }),
    policyOff: false,
    showUpdateBubble(payload) {
      if (b.resolve) b.settle({ action: payload.defaultAction, source: "closed" });
      if (b.policyOff) return Promise.resolve({ action: payload.defaultAction, source: "policy" });
      b.shown.push(payload);
      b.visible = true;
      return new Promise((resolve) => { b.resolve = resolve; });
    },
    settle(answer) {
      const resolve = b.resolve;
      b.resolve = null;
      if (resolve) resolve(answer);
    },
    click(action) {
      b.visible = false;
      b.settle({ action, source: "user" });
    },
    hideUpdateBubble() { b.visible = false; b.hides += 1; },
    hideForPolicy() {
      const current = b.shown[b.shown.length - 1];
      b.settle({ action: current && current.defaultAction, source: "policy" });
      b.hideUpdateBubble();
    },
  };
  return b;
}

// Like main.js's update bubble: told to hide, its window goes 250 ms later
// (src/update-bubble.js hideUpdateBubble); a new prompt cancels that.
function hideLikeTheRealBubble(h) {
  const b = h.bubble;
  const show = b.showUpdateBubble;
  let timer = null;
  const stop = () => {
    if (timer) h.clock.timers.clearTimeout(timer);
    timer = null;
  };
  b.hideUpdateBubble = () => {
    b.hides += 1;
    stop();
    timer = h.clock.timers.setTimeout(() => {
      timer = null;
      b.visible = false;
    }, 250);
  };
  b.showUpdateBubble = (payload) => {
    stop();
    return show(payload);
  };
}

function fakeLink(opts, hooks) {
  const link = {
    opts,
    running: false,
    port: null,
    starts: 0,
    stops: 0,
    sent: [],
    dials: [],
    invites: [],
    answers: [],
    cancels: 0,
    removed: [],
    onlineIds: new Set(),
    async start() {
      link.starts += 1;
      if (hooks.linkStart) await hooks.linkStart();
      await null;
      if (hooks.linkStartError) throw hooks.linkStartError;
      link.running = true;
      link.port = 23391;
      return link.port;
    },
    stop() {
      link.stops += 1;
      // Like the real link: every line ends, each friend goes offline.
      for (const id of [...link.onlineIds]) link.down(id);
      link.running = false;
      link.port = null;
      return hooks.hangStop ? new Promise(() => {}) : Promise.resolve();
    },
    dial(o) { link.dials.push({ ...o }); return link.running; },
    undial() { return true; },
    invite(o) {
      if (!link.running) return false;
      link.invites.push({ ...o });
      return true;
    },
    cancelInvite() { link.cancels += 1; return true; },
    answerInvite(inviteId, accept) { link.answers.push([inviteId, accept]); return true; },
    inviters: new Map(), // inviteId -> the inviter's id, as the real link knows it after the reveal
    blockedInvites: [],
    blockInvite(inviteId) {
      link.blockedInvites.push(inviteId);
      const id = link.inviters.get(inviteId);
      if (!id) return false;
      link.inviters.delete(inviteId);
      if (!opts.store.get(id)) opts.store.block(id); // like the link: never a friend from here
      return true;
    },
    send(id, message) {
      if (!link.running || !link.onlineIds.has(id)) return false;
      link.sent.push({ id, message });
      return true;
    },
    online() { return [...link.onlineIds]; },
    checks: 0,
    checkNow() {
      link.checks += 1;
      if (hooks.checkNow) hooks.checkNow();
    },
    removeFriend(id) {
      link.removed.push(id);
      link.onlineIds.delete(id);
      return opts.store.remove(id);
    },
    up(id) { link.onlineIds.add(id); opts.emit("online", { id }); },
    down(id) { link.onlineIds.delete(id); opts.emit("offline", { id }); },
    emit(type, payload) { opts.emit(type, payload); },
    messages(type) { return link.sent.filter((s) => s.message.t === type); },
  };
  return link;
}

function fakeDiscovery(opts, hooks) {
  const d = {
    opts,
    running: false,
    starts: 0,
    stops: 0,
    list: [],
    async start() {
      d.starts += 1;
      if (hooks.discoveryStartError) throw hooks.discoveryStartError;
      d.running = true;
    },
    stop() {
      d.stops += 1;
      d.running = false;
      return Promise.resolve();
    },
    peers() { return d.running ? d.list.map((p) => ({ ...p })) : []; },
    see(list) {
      d.list = list;
      opts.onChange();
    },
  };
  return d;
}

// The companion runtime, as a visit uses it: into the box (boxIn 2600 ms,
// then onAway), out of it (boxOut 2400 ms, then onEnded). `h.log` keeps the
// order of what the pet, the guest windows and the line did.
function fakeVisitPet(h) {
  const pet = { away: null };
  pet.startAway = (options = {}) => {
    h.log.push(["startAway"]);
    const trip = { onAway: options.onAway, onEnded: options.onEnded, timer: null };
    pet.away = trip;
    trip.timer = h.clock.timers.setTimeout(() => {
      trip.timer = null;
      if (pet.away === trip) trip.onAway();
    }, 2600);
    return true;
  };
  pet.endAway = () => {
    h.log.push(["endAway"]);
    const trip = pet.away;
    if (!trip) return;
    if (trip.timer) h.clock.timers.clearTimeout(trip.timer);
    trip.timer = h.clock.timers.setTimeout(() => {
      pet.away = null;
      trip.onEnded("home");
    }, 2400);
  };
  pet.playSocial = (parts) => {
    h.log.push(["playSocial", parts[0] && parts[0].key]);
    return false;
  };
  pet.stopSocial = () => h.log.push(["stopSocial"]);
  pet.setSocial = (on) => h.log.push(["setSocial", on]);
  return pet;
}

// A guest window (src/friends/guest-window.js) that opens when the test says
// so (arrive) and stays: the visit waits on it, so whatever ends it comes
// from the test.
function fakeVisitGuest(h, options) {
  const g = { options, friendId: options.friendId, worn: [], closed: false, look: null, arrive: null };
  g.open = (o) => {
    h.log.push(["guest-open", o.name]);
    g.look = o.look;
    g.openedSide = o.side;
    return new Promise((resolve) => { g.arrive = (ok = true) => resolve(ok); });
  };
  g.play = () => new Promise(() => {});
  g.walk = () => new Promise(() => {});
  g.flown = [];
  g.fly = (args) => {
    g.flown.push(args);
    return new Promise(() => {});
  };
  g.side = () => "right";
  g.wear = (look) => g.worn.push(look);
  g.leave = () => {
    h.log.push(["guest-leave"]);
    return new Promise(() => {});
  };
  g.close = () => {
    if (!g.closed) h.log.push(["guest-close"]);
    g.closed = true;
  };
  h.guests.push(g);
  return g;
}

// What a ball game needs from main.js: a pet that plays a scene for 1.5 s a
// part, a ball window that counts itself, and a screen.
function fakeBallHooks(h) {
  const pet = { scene: null };
  pet.playSocial = (parts, { onEnd } = {}) => {
    h.log.push(["ball-play", parts.map((p) => p.key).join("+")]);
    if (h.ballPetBusy || pet.scene) return false;
    const me = { onEnd, timer: null };
    pet.scene = me;
    me.timer = h.clock.timers.setTimeout(() => {
      if (pet.scene !== me) return;
      pet.scene = null;
      if (onEnd) onEnd(true);
    }, 1500 * parts.length);
    return true;
  };
  pet.stopSocial = () => {
    const me = pet.scene;
    if (!me) return;
    pet.scene = null;
    h.clock.timers.clearTimeout(me.timer);
    if (me.onEnd) me.onEnd(false);
  };
  pet.setSocial = (on) => h.log.push(["ball-social", on]);
  const ball = {
    windows: 0,
    opened: 0,
    show() {
      if (!ball.windows) ball.opened += 1;
      ball.windows = 1;
    },
    move() {},
    hide() {},
    close() { ball.windows = 0; },
    size: () => 60,
  };
  h.ballWindow = ball;
  h.ballPet = pet;
  return {
    pet,
    openBall: () => ball,
    canPlay: () => h.canPlayBall,
    canStart: () => h.canPlayBall && h.canStartBall, // as main's: no work and the rest, and free to start
    getHostBounds: () => ({ x: 900, y: 900, width: 90, height: 60 }),
    getWorkArea: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
    // What the service asks it with: the side the friend is on, or null.
    outerSide: (prefer) => {
      h.outerAsked.push(prefer);
      return prefer || "right";
    },
    personality: () => "balanced",
  };
}

function setup(t, { enabled = true, name = "Ana", lang = "en", visits = false, hats = false, ball = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawd-friends-service-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = makeClock();
  const hooks = {};
  const h = {
    dir,
    clock,
    hooks,
    filePath: path.join(dir, "lan-friends.json"),
    config: { enabled, name, visits: true },
    profile: { name, personality: "playful", mood: "content", look: {}, visits: true },
    plays: [], // scenes the runtime was free to answer (accepted, or refused with playResult false)
    playResult: true,
    asked: 0, // every playSocial call
    refused: 0, // refused because a friend's scene still plays
    scenePlaying: false,
    bubble: fakeUpdateBubble(),
    dnd: false,
    changes: 0,
    link: null,
    discovery: null,
    links: 0,
    log: [],
    guests: [],
    canHost: true,
    canTravel: true,
    hostAsks: [], // what canHost was asked: a guest here (true) or not yet
    heads: [], // what setHead was given: a hat between friends on our pet
    ownHat: "beanie",
    canPlayBall: true,
    canStartBall: true, // free for idle: awake, not paused, no click reaction
    dice: 0.99, // the ball game's dice: 0.99 never misses
    rallies: [], // what onRallyEnd heard
    outerAsked: [], // what the ball's outerSide hook was asked with
    visitOuterAsked: [], // what the visit's outerSide hook was asked with
    outerEdge: null,
  };
  h.pet = fakeVisitPet(h);
  h.service = createFriendsService({
    filePath: h.filePath,
    getConfig: () => ({ ...h.config }),
    getProfile: () => ({ ...h.profile }),
    playSocial: (parts, opts) => {
      h.asked += 1;
      if (h.playError) throw h.playError;
      // Like the runtime: a friend's scene that still plays is never cut.
      if (h.scenePlaying) {
        h.refused += 1;
        return false;
      }
      h.plays.push(parts);
      if (h.playResult) {
        h.scenePlaying = true;
        h.onEnd = opts && opts.onEnd;
      }
      return h.playResult;
    },
    bubble: {
      updateBubble: h.bubble, t: createTranslator(() => lang), getLang: () => lang, getDoNotDisturb: () => h.dnd,
    },
    onChange: () => { h.changes += 1; },
    visits: visits ? {
      pet: h.pet,
      openGuest: (options) => fakeVisitGuest(h, options),
      canHost: (guestHere) => {
        h.hostAsks.push(guestHere);
        return h.canHost;
      },
      canTravel: () => h.canTravel,
      // main's outer edge for a friend set on `prefer` (h.outerEdge overrides).
      outerSide: (prefer) => {
        h.visitOuterAsked.push(prefer);
        return h.outerEdge || prefer;
      },
      personality: () => "calm",
      hasArt: () => true,
      ...(hats ? { setHead: (value) => h.heads.push(value), ownHat: () => h.ownHat } : {}),
    } : undefined,
    ball: ball ? fakeBallHooks(h) : undefined,
    onRallyEnd: (result) => h.rallies.push(result),
    deps: {
      timers: clock.timers,
      now: clock.now,
      ...(ball ? { random: () => h.dice } : {}),
      createLink: (o) => {
        h.links += 1;
        h.link = fakeLink(o, hooks);
        // The order of what went out and when the line closed.
        const { send, stop } = h.link;
        h.link.send = (id, message) => {
          const sent = send(id, message);
          if (sent) h.log.push(["send", message.t]);
          return sent;
        };
        h.link.stop = () => {
          h.log.push(["link-stop"]);
          return stop();
        };
        return h.link;
      },
      createDiscovery: (o) => {
        h.discovery = fakeDiscovery(o, hooks);
        return h.discovery;
      },
      networkInterfaces: () => h.interfaces,
    },
  });
  h.interfaces = {
    lo: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
    eth0: [
      { family: "IPv4", internal: false, address: "192.168.0.5" },
      { family: "IPv6", internal: false, address: "fe80::5" },
    ],
  };
  // The friend's scene ran to its end.
  h.endScene = () => {
    const onEnd = h.onEnd;
    h.onEnd = null;
    h.scenePlaying = false;
    if (typeof onEnd === "function") onEnd(true);
  };
  h.store = () => h.link.opts.store;
  h.selfId = () => h.store().identity().id;
  t.after(() => h.service.dispose());
  return h;
}

// A friend whose id sorts above or below ours, when asked.
function newIdentity(h, side) {
  for (;;) {
    const identity = createIdentity();
    const id = identityId(identity.publicKey);
    if (!side || (side === "above" ? id > h.selfId() : id < h.selfId())) return { id, publicKey: identity.publicKey };
  }
}

function befriend(h, name, { side, address = null } = {}) {
  const { id, publicKey } = newIdentity(h, side);
  assert.ok(h.store().add({ id, name, publicKey, pairKey: "c2VjcmV0", address }));
  return { id, name };
}

const peer = (id, name, address = "192.168.0.40", port = 23390) => ({ id, name, address, port, lastSeen: 0 });

test("off by default: nothing loads, the snapshot is empty", (t) => {
  const h = setup(t, { enabled: false });
  assert.deepEqual(h.service.snapshot(), {
    enabled: false, port: null, addresses: [], nearby: [], friends: [], blocked: [],
    inviting: null, invite: null, inviteResult: null, incoming: null, error: null,
    visit: { away: null, guest: null, underWay: false }, rally: null,
  });
  assert.equal(h.link, null);
});

test("on and off ten times in a row ends at the last wish, with no port held", async (t) => {
  const h = setup(t, { enabled: false });
  // The first start is slow: every wish queues behind it.
  let release;
  h.hooks.linkStart = () => new Promise((resolve) => { release = resolve; });
  h.config.enabled = true;
  const calls = [h.service.sync()];
  await flush();
  for (let i = 1; i < 10; i += 1) {
    h.config.enabled = i % 2 === 0;
    calls.push(h.service.sync());
  }
  release();
  await Promise.all(calls);
  assert.equal(h.config.enabled, false);
  assert.equal(h.link.running, false, "the port is free");
  assert.equal(h.discovery.running, false);
  assert.equal(h.link.starts, 1, "the queued wishes in between did nothing");
  assert.equal(h.link.stops, 1);
  assert.equal(h.service.snapshot().enabled, false);
  assert.equal(h.service.snapshot().port, null);

  h.hooks.linkStart = null;
  const again = [];
  for (let i = 0; i < 10; i += 1) {
    h.config.enabled = i % 2 === 1;
    again.push(h.service.sync());
  }
  await Promise.all(again);
  assert.equal(h.link.running, true);
  assert.equal(h.discovery.running, true);
  assert.equal(h.links, 1, "one link for the life of the service");
  const snap = h.service.snapshot();
  assert.equal(snap.enabled, true);
  assert.equal(snap.port, 23391);
  assert.deepEqual(snap.addresses, ["192.168.0.5"]);
  assert.deepEqual(h.discovery.opts.getSelf(), { id: h.selfId(), name: "Ana", port: 23391 });
  h.config.name = "Bolinha";
  assert.equal(h.discovery.opts.getSelf().name, "Bolinha", "the name is read when it is sent");
  assert.equal(h.link.opts.getName(), "Bolinha");
});

test("nearby shows neither friends, blocked ids nor ourselves; the snapshot holds no keys or addresses", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const friend = befriend(h, "Bia", { address: "10.1.2.3:23390" });
  const blocked = newIdentity(h).id;
  h.store().block(blocked);
  const stranger = newIdentity(h).id;
  const changes = h.changes;
  h.discovery.see([
    peer(h.selfId(), "Me"),
    peer(friend.id, "Bia", "10.9.9.9"),
    peer(blocked, "Bad"),
    peer(stranger, "Cid", "10.8.8.8", 23392),
  ]);
  h.clock.advance(250);
  assert.ok(h.changes > changes, "a change in the neighborhood is told");
  const snap = h.service.snapshot();
  assert.deepEqual(snap.nearby, [{ id: stranger, name: "Cid" }]);
  assert.deepEqual(snap.friends.map((f) => f.id), [friend.id]);
  const text = JSON.stringify(snap);
  const record = h.store().get(friend.id);
  for (const secret of [record.publicKey, record.pairKey, "10.1.2.3", "10.9.9.9", "10.8.8.8"]) {
    assert.ok(!text.includes(secret), secret);
  }
});

test("a change of clothes sends one profile after 2 s of quiet, with the final look", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = befriend(h, "Bia");
  h.link.up(bia.id);
  assert.deepEqual(h.link.messages("profile").map((s) => s.message), [{
    t: "profile", name: "Ana", personality: "playful", mood: "content", look: {}, visits: true,
  }], "our profile at once");
  h.link.sent.length = 0;

  h.profile.look = { head: "cowboy-hat" };
  h.service.noteProfileChanged();
  h.clock.advance(1000);
  h.profile.look = { head: "party-hat", tint: "midnight" };
  h.service.noteProfileChanged();
  h.clock.advance(1999);
  assert.equal(h.link.messages("profile").length, 0);
  h.clock.advance(1);
  const sent = h.link.messages("profile");
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].message.look, { head: "party-hat", tint: "midnight" });
  assert.equal(h.clock.pending() > 0, true, "the 15 s check is still there");
});

test("a profile received is kept for the friend; a new name updates the stored friend", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = befriend(h, "Bia");
  const cid = befriend(h, "Cid");
  const ze = befriend(h, "Zé");
  h.link.up(ze.id);
  h.link.up(cid.id);
  h.link.emit("message", {
    id: cid.id,
    message: { t: "profile", name: "Cido", personality: "calm", mood: "tired", look: { head: "party-hat" }, visits: true },
  });
  assert.equal(h.store().get(cid.id).name, "Cido");
  assert.deepEqual(h.service.snapshot().friends, [
    { id: cid.id, name: "Cido", online: true, personality: "calm", mood: "tired", look: { head: "party-hat" }, visits: true, level: 0, counts: {}, recordBall: 0, side: null },
    { id: ze.id, name: "Zé", online: true, personality: null, mood: null, look: {}, visits: false, level: 0, counts: {}, recordBall: 0, side: null },
    { id: bia.id, name: "Bia", online: false, personality: null, mood: null, look: {}, visits: false, level: 0, counts: {}, recordBall: 0, side: null },
  ], "online first, then by name");
});

test("a wave received plays greet and shows '{name} waved', one bubble per friend per 30 s", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = befriend(h, "Bia");
  h.link.up(bia.id);
  const wave = () => h.link.emit("message", { id: bia.id, message: { t: "wave" } });

  wave();
  assert.deepEqual(h.plays, [[{ key: "greet" }]]);
  assert.equal(h.bubble.shown.length, 1);
  assert.ok(h.bubble.shown[0].title.includes("\u2068Bia\u2069"), h.bubble.shown[0].title);
  assert.deepEqual(h.bubble.shown[0].actions, []);
  h.endScene();
  h.clock.advance(10_000);
  assert.equal(h.bubble.visible, false, "it closes itself");

  wave(); // 10 s after the first
  assert.equal(h.plays.length, 2, "he greets again");
  assert.equal(h.bubble.shown.length, 1, "but no second bubble yet");
  h.endScene();
  h.clock.advance(20_000);
  wave();
  assert.equal(h.bubble.shown.length, 2);
  h.endScene();
  h.clock.advance(10_000);

  // The scene was refused (he is working): nothing else happens.
  h.playResult = false;
  h.clock.advance(31_000);
  wave();
  assert.equal(h.plays.length, 4);
  assert.equal(h.bubble.shown.length, 2);
});

test("waves stay calm: one greet per friend per 10 s, never over a scene already playing", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = befriend(h, "Bia");
  const cid = befriend(h, "Cid");
  h.link.up(bia.id);
  h.link.up(cid.id);
  const send = (id, type) => h.link.emit("message", { id, message: { t: type } });

  send(bia.id, "wave");
  assert.equal(h.plays.length, 1);
  for (let i = 0; i < 20; i += 1) send(bia.id, "wave"); // a burst while greet plays
  assert.equal(h.asked, 1, "Bia's burst never reaches the runtime: one greet per 10 s");
  send(cid.id, "wave");
  send(cid.id, "party");
  assert.equal(h.refused, 2, "the service asks the runtime, which keeps the playing scene");
  assert.equal(h.plays.length, 1, "the scene playing is never cut");
  h.endScene();

  h.clock.advance(5000);
  send(bia.id, "wave");
  assert.equal(h.plays.length, 1, "Bia waved less than 10 s ago");
  send(cid.id, "wave");
  assert.equal(h.plays.length, 2, "Cid's wave counts apart, and was not used up while the scene played");
  h.endScene();
  h.clock.advance(5000);
  send(bia.id, "wave");
  assert.equal(h.plays.length, 3);
  h.endScene();
  send(cid.id, "party");
  assert.equal(h.plays.length, 4, "a party that was skipped is not used up either");
  assert.deepEqual(h.plays[3], [{ key: "party" }]);

  // No clock of its own: however long the scene plays, the runtime says when
  // it is over, and the next wave plays then.
  h.clock.advance(60_000);
  send(bia.id, "wave");
  assert.equal(h.refused, 3);
  assert.equal(h.plays.length, 4);
  h.endScene();
  send(bia.id, "wave");
  assert.equal(h.plays.length, 5);
});

test("waving at a friend sends a wave, or says offline", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = befriend(h, "Bia");
  assert.deepEqual(await h.service.action({ op: "wave", id: bia.id }), { status: "error", message: "offline" });
  h.link.up(bia.id);
  assert.deepEqual(await h.service.action({ op: "wave", id: bia.id }), { status: "ok" });
  assert.deepEqual(h.link.messages("wave").map((s) => s.id), [bia.id]);

  // A double click sends one wave: at most one every 3 s per friend.
  const cid = befriend(h, "Cid");
  h.link.up(cid.id);
  h.clock.advance(1000);
  assert.deepEqual(await h.service.action({ op: "wave", id: bia.id }), { status: "error", message: "too-soon" });
  assert.deepEqual(await h.service.action({ op: "wave", id: cid.id }), { status: "ok" }, "another friend counts apart");
  h.clock.advance(2000);
  assert.deepEqual(await h.service.action({ op: "wave", id: bia.id }), { status: "ok" });
  assert.equal(h.link.messages("wave").length, 3);
});

test("a menu wave that did not get there says so in the bubble, at most once per 3 s", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = befriend(h, "Bia");
  const line = (name) => `\u2068${name}\u2069 didn't get your wave. Try again in a moment.`;
  hideLikeTheRealBubble(h);
  h.service.noteWaveFailed(bia.id, "Bia");
  assert.deepEqual(h.bubble.shown.map((p) => p.message), [line("Bia")]);
  h.clock.advance(2999);
  h.service.noteWaveFailed(bia.id, "Bia");
  assert.equal(h.bubble.shown.length, 1, "once per 3 s");
  // Its own line is still up and already says so: it stays. (Closing it to
  // show a new one would leave nothing: the window hides 250 ms later.)
  h.store().update(bia.id, { name: "Bia Nova" });
  h.clock.advance(1);
  h.service.noteWaveFailed(bia.id, "Bia");
  h.clock.advance(250);
  assert.deepEqual(h.bubble.shown.map((p) => p.message), [line("Bia")]);
  assert.deepEqual([h.bubble.visible, h.bubble.hides], [true, 0], "the warning is not erased");
  h.clock.advance(1750);
  assert.equal(h.bubble.hides, 1, "it goes by itself after 5 s");
  h.clock.advance(250);
  assert.equal(h.bubble.visible, false);
  // Gone: the next failure shows again, with the name the friend has now.
  h.service.noteWaveFailed(bia.id, "Bia");
  assert.deepEqual(h.bubble.shown.map((p) => p.message), [line("Bia"), line("Bia Nova")]);
  h.clock.advance(5250);
  assert.equal(h.bubble.visible, false);

  // Someone else's prompt on screen, or Do Not Disturb: nothing.
  h.bubble.visible = true;
  h.service.noteWaveFailed(bia.id, "Bia");
  h.bubble.visible = false;
  h.dnd = true;
  h.service.noteWaveFailed(bia.id, "Bia");
  assert.equal(h.bubble.shown.length, 2);
  h.dnd = false;
  // No longer a friend: the name the menu showed.
  h.store().remove(bia.id);
  h.service.noteWaveFailed(bia.id, "Bia");
  assert.equal(h.bubble.shown[2].message, line("Bia"));
  h.clock.advance(5250);
  h.service.noteWaveFailed("nope", undefined);
  assert.equal(h.bubble.shown[3].message, line("Clawd"));
  // Turned off meanwhile: it goes with the rest.
  h.config.enabled = false;
  await h.service.sync();
  h.clock.advance(250);
  assert.equal(h.bubble.visible, false);
});

test("noteParty sends party to everyone online; a party received plays at most once a minute per friend", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = befriend(h, "Bia");
  const cid = befriend(h, "Cid");
  befriend(h, "Dan"); // offline
  h.link.up(bia.id);
  h.link.up(cid.id);
  h.service.noteParty();
  assert.deepEqual(h.link.messages("party").map((s) => s.id).sort(), [bia.id, cid.id].sort());

  const party = (id) => h.link.emit("message", { id, message: { t: "party" } });
  party(bia.id);
  assert.deepEqual(h.plays, [[{ key: "party" }]]);
  h.endScene();
  h.clock.advance(30_000);
  party(bia.id);
  assert.equal(h.plays.length, 1, "not twice in a minute");
  party(cid.id);
  assert.equal(h.plays.length, 2, "another friend counts apart");
  h.endScene();
  h.clock.advance(30_000);
  party(bia.id);
  assert.equal(h.plays.length, 3);
  assert.equal(h.bubble.shown.length, 0, "no bubble for a party");
});

test("invite-address takes an address, a port or a .local name, and refuses the rest", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const invite = (address) => h.service.action({ op: "invite-address", address });
  const cases = [
    ["192.168.0.12", { address: "192.168.0.12", port: 23390 }],
    ["192.168.0.12:23391", { address: "192.168.0.12", port: 23391 }],
    ["nome.local", { address: "nome.local", port: 23390 }],
    [" nome.local ", { address: "nome.local", port: 23390 }],
  ];
  for (const [address, expected] of cases) {
    h.link.invites.length = 0;
    assert.deepEqual(await invite(address), { status: "ok" }, address);
    assert.deepEqual(h.link.invites, [expected], address);
    await h.service.action({ op: "cancel-invite" });
  }
  h.link.invites.length = 0;
  for (const bad of [
    "http://x", "a b", "192.168.0.12:80", "192.168.0.12:1023", "192.168.0.12:65536", "", "host:", "[fe80::1",
    "x".repeat(254), "a/b", "a_b", 42, null, "192.168.0.12:2339x",
  ]) {
    assert.deepEqual(await invite(bad), { status: "error", message: "bad-address" }, String(bad));
  }
  // The line listens on IPv4 only: an IPv6 address could never answer.
  for (const v6 of ["[fe80::1]", "[fe80::1]:23392", "fe80::1", "::1", "[2001:db8::7]:23390"]) {
    assert.deepEqual(await invite(v6), { status: "error", message: "ipv6" }, v6);
  }
  assert.equal(h.link.invites.length, 0);
});

test("without a port every Clawd port is tried until one answers", async (t) => {
  const h = setup(t);
  await h.service.sync();
  await h.service.action({ op: "invite-address", address: "192.168.0.12" });
  for (const port of [23391, 23392, 23393, 23394]) {
    h.link.emit("invite-result", { status: "unreachable" });
    assert.equal(h.link.invites[h.link.invites.length - 1].port, port);
    assert.equal(h.service.snapshot().inviteResult, null, "not over yet");
  }
  h.link.emit("invite-result", { status: "unreachable" });
  assert.equal(h.link.invites.length, 5, "every port tried once");
  assert.deepEqual(h.service.snapshot().inviteResult, { status: "unreachable" });

  // The first answer that is not "unreachable" ends the search.
  h.link.invites.length = 0;
  await h.service.action({ op: "invite-address", address: "nome.local" });
  assert.equal(h.service.snapshot().inviteResult, null, "a new invitation clears the last result");
  h.link.emit("invite-code", { name: "Bia", code: "482913" });
  assert.deepEqual(h.service.snapshot().invite, { name: "Bia", code: "482913" });
  h.link.emit("invite-result", { status: "declined" });
  assert.equal(h.link.invites.length, 1);
  assert.equal(h.service.snapshot().invite, null);
  assert.deepEqual(h.service.snapshot().inviteResult, { status: "declined", name: "Bia" });
  h.clock.advance(10_000);
  assert.equal(h.service.snapshot().inviteResult, null, "the result shows for 10 s");

  await h.service.action({ op: "invite-address", address: "192.168.0.12:23390" });
  h.link.emit("invite-result", { status: "unreachable" });
  assert.equal(h.link.invites.length, 2, "a port given is the only one tried");
  assert.deepEqual(h.service.snapshot().inviteResult, { status: "unreachable" });

  // A Clawd that answers "busy" was found: the search stops there and says so.
  h.link.invites.length = 0;
  await h.service.action({ op: "invite-address", address: "192.168.0.12" });
  h.link.emit("invite-result", { status: "unreachable" });
  h.link.emit("invite-result", { status: "busy" });
  assert.deepEqual(h.link.invites.map((i) => i.port), [23390, 23391]);
  assert.deepEqual(h.service.snapshot().inviteResult, { status: "busy" });
});

test("inviting someone nearby, cancelling, and a result with a new friend", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const cid = newIdentity(h).id;
  const bia = befriend(h, "Bia");
  h.discovery.see([peer(cid, "Cid", "192.168.0.20", 23392), peer(bia.id, "Bia")]);
  assert.deepEqual(await h.service.action({ op: "invite", id: cid }), { status: "ok" });
  assert.deepEqual(h.link.invites, [{ address: "192.168.0.20", port: 23392 }]);
  assert.deepEqual(await h.service.action({ op: "invite", id: bia.id }), { status: "error", message: "not-nearby" });
  assert.deepEqual(await h.service.action({ op: "invite", id: "0123456789abcdef" }), { status: "error", message: "not-nearby" });

  h.link.emit("invite-code", { name: "Cid", code: "482913" });
  assert.deepEqual(await h.service.action({ op: "cancel-invite" }), { status: "ok" });
  assert.equal(h.link.cancels, 1);
  assert.equal(h.service.snapshot().invite, null);

  await h.service.action({ op: "invite", id: cid });
  h.link.emit("invite-result", { status: "busy" });
  assert.deepEqual(h.service.snapshot().inviteResult, { status: "busy", name: "Cid" }, "the name Nearby showed");
  await h.service.action({ op: "invite", id: cid });
  h.link.emit("invite-result", { status: "crossed" });
  assert.deepEqual(h.service.snapshot().inviteResult, { status: "crossed", name: "Cid" });
  h.link.emit("invite-result", { status: "accepted", friend: { id: cid, name: "Cid" } });
  assert.deepEqual(h.service.snapshot().inviteResult, { status: "accepted", name: "Cid" });
  assert.deepEqual(await h.service.action({ op: "nope" }), { status: "error", message: "unknown-op" });
  assert.deepEqual(await h.service.action(null), { status: "error", message: "unknown-op" });
});

test("from Invite to its end the snapshot says an invitation is out, and where it started", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const cid = newIdentity(h).id;
  h.discovery.see([peer(cid, "Cid", "192.168.0.20", 23392)]);
  assert.equal(h.service.snapshot().inviting, null);
  await h.service.action({ op: "invite", id: cid });
  assert.deepEqual(h.service.snapshot().inviting, { via: "nearby", id: cid });
  assert.equal(h.service.snapshot().invite, null, "no code yet");
  h.link.emit("invite-code", { name: "Cid", code: "482913" });
  assert.deepEqual(h.service.snapshot().inviting, { via: "nearby", id: cid }, "still out while the code shows");
  h.link.emit("invite-result", { status: "declined" });
  assert.equal(h.service.snapshot().inviting, null);

  // By address, without a port: out the whole time every port is tried.
  await h.service.action({ op: "invite-address", address: "100.64.0.9" });
  assert.deepEqual(h.service.snapshot().inviting, { via: "address" });
  h.link.emit("invite-result", { status: "unreachable" });
  assert.equal(h.link.invites.length, 3, "the next port");
  assert.deepEqual(h.service.snapshot().inviting, { via: "address" });
  assert.deepEqual(await h.service.action({ op: "cancel-invite" }), { status: "ok" });
  assert.equal(h.service.snapshot().inviting, null, "cancelled");

  // Refused before it starts: never out.
  assert.deepEqual(await h.service.action({ op: "invite-address", address: "nope nope" }), { status: "error", message: "bad-address" });
  assert.equal(h.service.snapshot().inviting, null);
  await h.service.action({ op: "invite", id: cid });
  h.link.running = false; // the line went down: the next invitation cannot start
  assert.deepEqual(await h.service.action({ op: "invite", id: cid }), { status: "error", message: "off" });
  assert.equal(h.service.snapshot().inviting, null);
  h.link.running = true;

  // Turning the network off ends it.
  await h.service.action({ op: "invite", id: cid });
  h.config.enabled = false;
  await h.service.sync();
  assert.equal(h.service.snapshot().inviting, null);
});

test("someone invites us: the bubble asks, it waits for a busy bubble, and a closed invite takes it away", async (t) => {
  const h = setup(t);
  await h.service.sync();
  h.link.emit("invite", { inviteId: "i1", name: "Bia", code: "482913" });
  assert.equal(h.bubble.shown.length, 1);
  assert.ok(h.bubble.shown[0].message.includes("482 913"));
  assert.deepEqual(h.service.snapshot().incoming, { inviteId: "i1", name: "Bia", code: "482913" });
  h.bubble.click("accept");
  await flush();
  assert.deepEqual(h.link.answers, [["i1", true]]);
  assert.equal(h.service.snapshot().incoming, null);

  // An update prompt is up: the invite waits, and goes when it is closed.
  h.bubble.visible = true;
  h.link.emit("invite", { inviteId: "i2", name: "Bia", code: "111111" });
  h.clock.advance(4000);
  assert.equal(h.bubble.shown.length, 1);
  assert.equal(h.service.snapshot().incoming.inviteId, "i2", "waiting, but already in the Settings tab");
  h.link.emit("invite-closed", { inviteId: "i2" });
  assert.equal(h.service.snapshot().incoming, null);
  h.bubble.visible = false;
  h.clock.advance(4000);
  assert.equal(h.bubble.shown.length, 1, "never shown after it closed");

  h.link.emit("invite", { inviteId: "i3", name: "Bia", code: "222222" });
  assert.equal(h.bubble.shown.length, 2);
  h.link.emit("invite-closed", { inviteId: "i9" });
  assert.equal(h.bubble.visible, true, "another invite's close leaves it");
  h.link.emit("invite-closed", { inviteId: "i3" });
  await flush();
  assert.equal(h.bubble.visible, false);
  assert.deepEqual(h.link.answers, [["i1", true]], "a closed invite is not answered");

  h.link.emit("invite", { inviteId: "i4", name: "Bia", code: "333333" });
  h.bubble.click("decline");
  await flush();
  assert.deepEqual(h.link.answers, [["i1", true], ["i4", false]]);
});

test("who dials: the lower id for a friend nearby, anyone for a stored address unseen for 10 s", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const low = befriend(h, "Lo", { side: "below" });
  const high = befriend(h, "Hi", { side: "above" });
  const far = befriend(h, "Far", { address: "[fe80::1]:23392" });
  const home = befriend(h, "Home", { side: "below", address: "10.0.0.7:23393" });
  h.clock.advance(1000); // dials come in passes, at most one per 250 ms: the start's pass is long done
  h.discovery.see([peer(low.id, "Lo", "192.168.0.30"), peer(high.id, "Hi", "192.168.0.31", 23391), peer(home.id, "Home")]);
  assert.deepEqual(h.link.dials, [{ id: high.id, address: "192.168.0.31", port: 23391 }]);

  h.clock.advance(15_000);
  assert.deepEqual(h.link.dials.slice(1), [{ id: far.id, address: "fe80::1", port: 23392 }],
    "unseen with an address: dialed; seen ones are not dialed twice");

  // Home leaves the neighborhood: after 10 s unseen its stored address is dialed.
  h.discovery.see([peer(low.id, "Lo", "192.168.0.30"), peer(high.id, "Hi", "192.168.0.31", 23391)]);
  h.clock.advance(15_000);
  assert.deepEqual(h.link.dials.slice(2), [{ id: home.id, address: "10.0.0.7", port: 23393 }]);
  h.link.up(low.id); // 30 s in, the lower id has dialed us: never dialed from here

  // Online friends are left alone; offline ones are dialed again.
  h.link.dials.length = 0;
  h.link.up(high.id);
  h.link.down(high.id);
  assert.deepEqual(h.link.dials, [{ id: high.id, address: "192.168.0.31", port: 23391 }]);
  h.link.up(high.id);
  h.clock.advance(60_000);
  assert.equal(h.link.dials.filter((d) => d.id === high.id).length, 1);
  assert.equal(h.link.dials.some((d) => d.id === low.id), false, "the lower id dials us");
});

test("seen for 30 s and still not online: the higher id dials too", async (t) => {
  const h = setup(t);
  await h.service.sync(); // the 15 s check runs at 15, 30, 45 s...
  const low = befriend(h, "Lo", { side: "below" }); // it should dial us
  const dials = () => h.link.dials.filter((d) => d.id === low.id);
  h.clock.advance(1000);
  h.discovery.see([peer(low.id, "Lo", "192.168.0.30")]);
  h.clock.advance(29_999);
  assert.equal(dials().length, 0, "for 30 s the lower id gets to dial first");
  h.clock.advance(15_000); // the first check after 30 s seen (a firewall one way, say)
  assert.deepEqual(dials(), [{ id: low.id, address: "192.168.0.30", port: 23390 }]);
  h.clock.advance(60_000);
  assert.equal(dials().length, 1, "once: the link keeps trying");

  // Online, then dropped: the wait starts over.
  h.link.up(low.id);
  h.clock.advance(1000);
  h.link.down(low.id);
  h.clock.advance(29_000);
  assert.equal(dials().length, 1, "the lower id gets to dial first again");
  h.clock.advance(15_000);
  assert.equal(dials().length, 2);
});

test("remove and block", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = befriend(h, "Bia");
  const cid = befriend(h, "Cid");
  const stranger = newIdentity(h).id;
  h.discovery.see([peer(stranger, "Eve")]);
  h.link.up(cid.id);
  h.link.emit("message", { id: cid.id, message: { t: "profile", name: "Cid", personality: "calm", mood: "tired", look: {}, visits: true } });

  assert.deepEqual(await h.service.action({ op: "remove", id: bia.id }), { status: "ok" });
  assert.deepEqual(h.link.removed, [bia.id]);
  assert.equal(h.store().get(bia.id), null);
  assert.deepEqual(await h.service.action({ op: "remove", id: bia.id }), { status: "error", message: "unknown" });

  assert.deepEqual(await h.service.action({ op: "block", id: cid.id }), { status: "ok" });
  assert.equal(h.store().isBlocked(cid.id), true);
  assert.equal(h.store().get(cid.id), null);
  assert.deepEqual(h.service.snapshot().friends, []);

  // A Nearby id comes from an announcement anyone can send: never blocked from there.
  const removed = h.link.removed.length;
  assert.deepEqual(await h.service.action({ op: "block", id: stranger }), { status: "error", message: "unknown" }, "a stranger nearby");
  assert.equal(h.store().isBlocked(stranger), false);
  assert.deepEqual(h.service.snapshot().nearby, [{ id: stranger, name: "Eve" }]);
  assert.equal(h.link.removed.length, removed, "nothing changed");
  assert.deepEqual(await h.service.action({ op: "block", id: "nope" }), { status: "error", message: "unknown" });

  // The other side unfriended us.
  const dan = befriend(h, "Dan");
  h.store().remove(dan.id);
  h.link.emit("friend-removed", { id: dan.id });
  assert.deepEqual(h.service.snapshot().friends, []);
});

test("blocked Clawds are listed by name and can be unblocked, which makes no friend", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = befriend(h, "Bia");
  const eve = newIdentity(h).id;
  h.discovery.see([peer(eve, "Eve")]);
  assert.deepEqual(h.service.snapshot().blocked, []);
  assert.deepEqual(await h.service.action({ op: "block", id: bia.id }), { status: "ok" });
  h.store().block(eve, "Eve");
  assert.deepEqual(h.service.snapshot().blocked, [{ id: eve, name: "Eve" }, { id: bia.id, name: "Bia" }], "newest first");
  h.discovery.see([peer(eve, "Eve"), peer(bia.id, "Bia")]);
  assert.deepEqual(h.service.snapshot().nearby, []);

  h.clock.advance(1000);
  const changes = h.changes;
  assert.deepEqual(await h.service.action({ op: "unblock", id: bia.id }), { status: "ok" });
  assert.ok(h.changes > changes, "the page hears of it");
  const snap = h.service.snapshot();
  assert.deepEqual(snap.blocked, [{ id: eve, name: "Eve" }]);
  assert.deepEqual(snap.friends, [], "not a friend again");
  assert.deepEqual(snap.nearby, [{ id: bia.id, name: "Bia" }], "seen nearby again, and can be invited");
  assert.equal(h.store().isBlocked(bia.id), false);
  assert.deepEqual(await h.service.action({ op: "unblock", id: bia.id }), { status: "error", message: "unknown" });
  assert.deepEqual(await h.service.action({ op: "unblock", id: "nope" }), { status: "error", message: "unknown" });
  assert.deepEqual(await h.service.action({ op: "unblock" }), { status: "error", message: "unknown" });

  // Off: the list is still the file's.
  h.config.enabled = false;
  await h.service.sync();
  assert.deepEqual(h.service.snapshot().blocked, [{ id: eve, name: "Eve" }]);
  assert.deepEqual(await h.service.action({ op: "unblock", id: eve }), { status: "error", message: "off" });
});

test("other message types reach on() handlers, and send() goes through the link", async (t) => {
  const h = setup(t);
  assert.equal(h.service.send("0123456789abcdef", { t: "visit-ask" }), false, "off");
  await h.service.sync();
  const bia = befriend(h, "Bia");
  h.link.up(bia.id);
  const got = [];
  const off = h.service.on("visit-ask", (id, message) => got.push([id, message]));
  h.service.on("visit-ask", () => { throw new Error("a broken handler breaks nothing"); });
  h.link.emit("message", { id: bia.id, message: { t: "visit-ask", visitId: "v1", mode: "box" } });
  assert.deepEqual(got, [[bia.id, { t: "visit-ask", visitId: "v1", mode: "box" }]]);
  off();
  h.link.emit("message", { id: bia.id, message: { t: "visit-ask", visitId: "v2", mode: "box" } });
  assert.equal(got.length, 1);
  assert.equal(h.service.send(bia.id, { t: "visit-yes", visitId: "v1" }), true);
  assert.deepEqual(h.link.messages("visit-yes").map((s) => s.id), [bia.id]);
});

test("an invite is never lost: bubbles off, pushed away, auto-closed, or answered from the tab", async (t) => {
  const h = setup(t);
  await h.service.sync();

  // Update bubbles turned off: no answer, it waits for the tab.
  h.bubble.policyOff = true;
  h.link.emit("invite", { inviteId: "p1", name: "Bia", code: "111111" });
  await flush();
  assert.deepEqual(h.link.answers, []);
  assert.deepEqual(h.service.snapshot().incoming, { inviteId: "p1", name: "Bia", code: "111111" });
  assert.deepEqual(await h.service.action({ op: "answer-invite", inviteId: "p1", accept: true }), { status: "ok" });
  assert.deepEqual(h.link.answers, [["p1", true]]);
  assert.equal(h.service.snapshot().incoming, null);
  assert.deepEqual(await h.service.action({ op: "answer-invite", inviteId: "p1", accept: true }), { status: "error", message: "gone" });
  assert.deepEqual(await h.service.action({ op: "answer-invite", inviteId: "zz", accept: false }), { status: "error", message: "gone" });
  h.bubble.policyOff = false;

  // Pushed away by an update prompt: no answer, and back once the bubble is free.
  h.link.emit("invite", { inviteId: "p2", name: "Bia", code: "222222" });
  assert.equal(h.bubble.shown.length, 1);
  h.bubble.showUpdateBubble({ title: "update", defaultAction: "later" });
  await flush();
  assert.deepEqual(h.link.answers, [["p1", true]]);
  assert.equal(h.service.snapshot().incoming.inviteId, "p2");
  h.clock.advance(4000);
  assert.equal(h.bubble.shown.length, 2, "still busy with the update");
  h.bubble.click("later");
  await flush();
  h.clock.advance(2000);
  assert.equal(h.bubble.shown.length, 3);
  assert.ok(h.bubble.shown[2].message.includes("222 222"), "the invite came back");

  // Answered from the tab while the bubble shows it: the bubble goes.
  const hides = h.bubble.hides;
  assert.deepEqual(await h.service.action({ op: "answer-invite", inviteId: "p2", accept: false }), { status: "ok" });
  await flush();
  assert.equal(h.bubble.hides, hides + 1);
  assert.equal(h.bubble.visible, false);
  assert.deepEqual(h.link.answers, [["p1", true], ["p2", false]]);

  // Auto-closed by the bubble policy: still no answer, until the link closes it.
  h.link.emit("invite", { inviteId: "p3", name: "Bia", code: "333333" });
  h.bubble.settle({ action: "decline", source: "autoClose" });
  await flush();
  h.clock.advance(10_000);
  assert.deepEqual(h.link.answers, [["p1", true], ["p2", false]]);
  assert.equal(h.service.snapshot().incoming.inviteId, "p3");
  h.link.emit("invite-closed", { inviteId: "p3" });
  assert.equal(h.service.snapshot().incoming, null);
});

test("during Do Not Disturb an invite waits in the tab, and its bubble shows once it ends", async (t) => {
  const h = setup(t);
  await h.service.sync();
  h.dnd = true;
  h.link.emit("invite", { inviteId: "d1", name: "Bia", code: "111111" });
  h.clock.advance(10_000);
  assert.equal(h.bubble.shown.length, 0, "no bubble while Do Not Disturb is on");
  assert.deepEqual(h.service.snapshot().incoming, { inviteId: "d1", name: "Bia", code: "111111" }, "the tab has it");
  h.dnd = false;
  h.clock.advance(2000);
  assert.equal(h.bubble.shown.length, 1, "shown once Do Not Disturb ends");
  assert.ok(h.bubble.shown[0].message.includes("111 111"));

  // Turned on while it is up: it goes away unanswered, and comes back after.
  h.dnd = true;
  h.clock.advance(2000);
  await flush();
  assert.equal(h.bubble.visible, false);
  assert.deepEqual(h.link.answers, []);
  assert.equal(h.service.snapshot().incoming.inviteId, "d1");
  h.dnd = false;
  h.clock.advance(2000);
  assert.equal(h.bubble.shown.length, 2);
  h.bubble.click("accept");
  await flush();
  assert.deepEqual(h.link.answers, [["d1", true]]);

  // Answered from the tab during Do Not Disturb; or closed by the link: never shown.
  h.dnd = true;
  h.link.emit("invite", { inviteId: "d2", name: "Bia", code: "222222" });
  assert.deepEqual(await h.service.action({ op: "answer-invite", inviteId: "d2", accept: false }), { status: "ok" });
  h.link.emit("invite", { inviteId: "d3", name: "Bia", code: "333333" });
  h.link.emit("invite-closed", { inviteId: "d3" });
  h.dnd = false;
  h.clock.advance(10_000);
  assert.equal(h.bubble.shown.length, 2);
  assert.deepEqual(h.link.answers, [["d1", true], ["d2", false]]);

  // A wave during Do Not Disturb shows no bubble either.
  const bia = befriend(h, "Bia");
  h.link.up(bia.id);
  h.dnd = true;
  h.link.emit("message", { id: bia.id, message: { t: "wave" } });
  assert.equal(h.bubble.shown.length, 2);
});

test("an invite can be blocked from the tab: its bubble goes and the inviter is blocked", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const eve = newIdentity(h).id;
  h.link.inviters.set("b1", eve);
  h.link.emit("invite", { inviteId: "b1", name: "Eve", code: "482913" });
  h.clock.advance(250); // the page heard of the invite
  assert.equal(h.bubble.visible, true);
  assert.deepEqual(await h.service.action({ op: "block-invite", inviteId: "nope" }), { status: "error", message: "gone" });
  assert.deepEqual(h.link.blockedInvites, [], "the link is asked only about the invite on screen");
  const changes = h.changes;
  assert.deepEqual(await h.service.action({ op: "block-invite", inviteId: "b1" }), { status: "ok" });
  await flush();
  assert.deepEqual(h.link.blockedInvites, ["b1"]);
  assert.deepEqual(h.link.answers, [], "blocking is the link's own no");
  assert.equal(h.service.snapshot().incoming, null);
  assert.equal(h.bubble.visible, false);
  assert.equal(h.store().isBlocked(eve), true);
  h.clock.advance(250);
  assert.ok(h.changes > changes, "the page hears of it");
  assert.deepEqual(await h.service.action({ op: "block-invite", inviteId: "b1" }), { status: "error", message: "gone" });

  // An invitation that shows a friend's key: answered, the friend and what it told us stay.
  const bia = befriend(h, "Bia");
  h.link.up(bia.id);
  h.link.emit("message", { id: bia.id, message: { t: "profile", name: "Bia", personality: "calm", mood: "tired", look: {}, visits: false } });
  h.link.inviters.set("b3", bia.id);
  h.link.emit("invite", { inviteId: "b3", name: "Spam Bot 3000", code: "222222" });
  assert.deepEqual(await h.service.action({ op: "block-invite", inviteId: "b3" }), { status: "ok" });
  assert.equal(h.store().isBlocked(bia.id), false);
  assert.deepEqual(h.service.snapshot().friends.map((f) => [f.name, f.online, f.personality]), [["Bia", true, "calm"]]);

  // Gone in the link meanwhile (it ran out as the box was open): says so.
  h.link.emit("invite", { inviteId: "b2", name: "Eve", code: "111111" });
  assert.deepEqual(await h.service.action({ op: "block-invite", inviteId: "b2" }), { status: "error", message: "gone" });
  assert.equal(h.service.snapshot().incoming, null);
});

test("a friend that comes back is dialed again, at most once each time", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const hi = befriend(h, "Hi", { side: "above", address: "192.168.0.31:23391" });
  const dials = () => h.link.dials.filter((d) => d.id === hi.id).length;
  const seen = (address = "192.168.0.31") => h.discovery.see([peer(hi.id, "Hi", address, 23391)]);
  h.clock.advance(1000); // dials come in passes, at most one per 250 ms
  seen();
  assert.equal(dials(), 1);
  h.link.up(hi.id);
  h.clock.advance(1000);
  h.link.down(hi.id);
  assert.equal(dials(), 2, "dropped: dialed again");

  // It leaves and comes back at its stored address.
  h.discovery.see([]);
  h.clock.advance(15_000);
  assert.equal(dials(), 2, "the stored address is the one already asked for");
  seen();
  assert.equal(dials(), 3, "seen again: dialed again");
  h.clock.advance(60_000);
  assert.equal(dials(), 3, "once is enough, the link keeps trying");

  // A new address while still seen.
  seen("192.168.0.32");
  assert.equal(dials(), 4);
  assert.deepEqual(h.link.dials[h.link.dials.length - 1], { id: hi.id, address: "192.168.0.32", port: 23391 });
  seen("192.168.0.32");
  assert.equal(dials(), 4);
});

test("waking up checks every line at once, then dials who went offline", async (t) => {
  const h = setup(t);
  h.service.noteResume(); // off: nothing to check
  await h.service.sync();
  const hi = befriend(h, "Hi", { side: "above" });
  const dials = () => h.link.dials.filter((d) => d.id === hi.id).length;
  h.discovery.see([peer(hi.id, "Hi", "192.168.0.31", 23391)]);
  h.clock.advance(1000);
  h.link.up(hi.id);
  assert.equal(dials(), 1);
  const order = [];
  h.hooks.checkNow = () => {
    order.push("check");
    h.link.down(hi.id); // its line died while this PC slept
  };
  const dial = h.link.dial;
  h.link.dial = (o) => { order.push("dial"); return dial(o); };
  h.discovery.see([peer(hi.id, "Hi", "192.168.0.31", 23391)]); // a pass just ran: the drop alone would wait 250 ms
  h.service.noteResume();
  assert.equal(h.link.checks, 1);
  assert.equal(dials(), 2, "dialed again at once");
  assert.deepEqual(order, ["check", "dial"]);
  assert.equal(h.service.snapshot().friends[0].online, false, "no ghost online");

  h.config.enabled = false;
  await h.service.sync();
  h.service.noteResume();
  assert.equal(h.link.checks, 1, "off: the link is left alone");
});

test("a friend asleep for an hour, with no stored address, is dialed when it shows up again", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const hi = befriend(h, "Hi", { side: "above" });
  const dials = () => h.link.dials.filter((d) => d.id === hi.id).length;
  const seen = () => h.discovery.see([peer(hi.id, "Hi", "192.168.0.31", 23391)]);
  h.clock.advance(1000); // dials come in passes, at most one per 250 ms
  seen();
  h.link.up(hi.id);
  h.clock.advance(1000);
  h.link.down(hi.id); // asleep: the line times out
  assert.equal(dials(), 2);
  h.discovery.see([]); // 95 s later the search forgets it
  h.clock.advance(3_600_000);
  assert.equal(dials(), 2, "nothing to dial while it is away");
  seen();
  assert.equal(dials(), 3);
});

test("a burst of neighbor events dials in one pass: at once after a quiet 250 ms, else when they are up", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const hi = befriend(h, "Hi", { side: "above" });
  const dials = () => h.link.dials.filter((d) => d.id === hi.id);
  const at = (n) => [peer(hi.id, "Hi", `192.168.0.${n}`, 23391)];
  h.clock.advance(1000);
  h.discovery.see(at(40));
  assert.deepEqual(dials().map((d) => d.address), ["192.168.0.40"], "the last pass is old: at once");

  // Ten events in the same tick, the friend moving each time: one pass, with the last place.
  for (let n = 41; n <= 50; n += 1) h.discovery.see(at(n));
  assert.equal(dials().length, 1, "the burst waits");
  h.clock.advance(249);
  assert.equal(dials().length, 1);
  h.clock.advance(1);
  assert.deepEqual(dials().map((d) => d.address), ["192.168.0.40", "192.168.0.50"], "one pass for ten events");
  h.clock.advance(1000);
  assert.equal(dials().length, 2, "and nothing after");

  // Going offline is one of those events too.
  h.link.up(hi.id);
  h.clock.advance(1000);
  h.link.down(hi.id);
  assert.equal(dials().length, 3, "a drop after a quiet spell is dialed at once");
});

test("main hears of a change only when the snapshot changes, at most every 250 ms", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = befriend(h, "Bia");
  h.link.up(bia.id);
  h.clock.advance(1000);
  const base = h.changes;
  const profile = (mood) => h.link.emit("message", {
    id: bia.id, message: { t: "profile", name: "Bia", personality: "calm", mood, look: {}, visits: true },
  });
  profile("content");
  assert.equal(h.changes, base + 1, "the first change is told at once");
  for (let i = 0; i < 5; i += 1) profile("content");
  h.clock.advance(300);
  assert.equal(h.changes, base + 1, "the same profile again changes nothing");
  profile("tired");
  assert.equal(h.changes, base + 2);
  profile("grumpy");
  profile("neutral");
  assert.equal(h.changes, base + 2, "a burst waits");
  h.clock.advance(250);
  assert.equal(h.changes, base + 3, "and is told once");
  assert.equal(h.service.snapshot().friends[0].mood, "neutral");
});

test("an offline friend shows no mood and no visits; addresses leave virtual networks out", async (t) => {
  const h = setup(t);
  h.interfaces = {
    docker0: [{ family: "IPv4", internal: false, address: "172.17.0.1" }],
    "br-1a2b": [{ family: "IPv4", internal: false, address: "172.18.0.1" }],
    veth9: [{ family: "IPv4", internal: false, address: "10.200.0.1" }],
    virbr0: [{ family: "IPv4", internal: false, address: "192.168.122.1" }],
    lo: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
    zt0: [{ family: "IPv4", internal: false, address: "10.147.0.3" }],
    tailscale0: [{ family: "IPv4", internal: false, address: "100.101.1.2" }],
    weird: [{ family: "IPv4", internal: false, address: "172.17.5.5" }],
    wlp2s0: [{ family: "IPv4", internal: false, address: "192.168.1.9" }],
    eth0: [{ family: "IPv4", internal: false, address: "192.168.0.5" }],
  };
  await h.service.sync();
  assert.deepEqual(h.service.snapshot().addresses, ["192.168.1.9", "192.168.0.5", "100.101.1.2", "10.147.0.3"]);

  const bia = befriend(h, "Bia");
  h.link.up(bia.id);
  h.link.emit("message", { id: bia.id, message: { t: "profile", name: "Bia", personality: "calm", mood: "tired", look: { head: "party-hat" }, visits: true } });
  h.link.down(bia.id);
  assert.deepEqual(h.service.snapshot().friends, [
    { id: bia.id, name: "Bia", online: false, personality: "calm", mood: null, look: { head: "party-hat" }, visits: false, level: 0, counts: {}, recordBall: 0, side: null },
  ]);
});

test("addresses keep Windows adapters whose names only start like loopback", () => {
  assert.deepEqual(listAddresses({
    "Local Area Connection": [{ family: "IPv4", internal: false, address: "192.168.0.20" }],
    "Local Area Connection 2": [{ family: "IPv4", internal: false, address: "10.0.0.7" }],
    "Loopback Pseudo-Interface 1": [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
    lo0: [{ family: "IPv4", internal: false, address: "127.94.0.1" }],
    lo: [{ family: "IPv4", internal: false, address: "127.0.0.2" }],
    "Wi-Fi": [{ family: "IPv4", internal: false, address: "192.168.0.21" }],
  }), ["192.168.0.21", "192.168.0.20", "10.0.0.7"]);
  // A LAN numbered like Docker's bridge is heard nearby, but never offered to type.
  assert.deepEqual(listAddresses({
    eth0: [{ family: "IPv4", internal: false, address: "172.17.5.10", netmask: "255.255.255.0" }],
    "Wi-Fi": [{ family: "IPv4", internal: false, address: "192.168.0.21", netmask: "255.255.255.0" }],
  }), ["192.168.0.21"]);
});

test("a file that must not be touched keeps the network off", async (t) => {
  const h = setup(t);
  fs.writeFileSync(h.filePath, JSON.stringify({ version: 99 }));
  await h.service.sync();
  assert.equal(h.link === null || h.link.starts === 0, true);
  const snap = h.service.snapshot();
  assert.equal(snap.enabled, false);
  assert.equal(snap.error, "read-only");
  h.config.enabled = false;
  await h.service.sync();
  assert.equal(h.service.snapshot().error, null);
});

test("no free port leaves everything stopped and says so", async (t) => {
  const h = setup(t);
  const warnings = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args.join(" ")));
  h.hooks.linkStartError = Object.assign(new Error("listen EADDRINUSE 0.0.0.0:23394"), { code: "EADDRINUSE" });
  await h.service.sync();
  const snap = h.service.snapshot();
  assert.equal(snap.enabled, false);
  assert.equal(snap.error, "no-port");
  assert.equal(snap.port, null);
  assert.equal(h.discovery === null || h.discovery.starts === 0, true, "the search never started");
  assert.deepEqual(await h.service.action({ op: "invite-address", address: "192.168.0.12" }), { status: "error", message: "off" });
  assert.ok(warnings.every((w) => !w.includes("0.0.0.0")), "the error message is not logged");

  h.hooks.linkStartError = null;
  await h.service.sync();
  assert.equal(h.service.snapshot().enabled, true);
  assert.equal(h.service.snapshot().error, null);

  // The search alone failing leaves the line up (friends by address still work).
  h.config.enabled = false;
  await h.service.sync();
  h.hooks.discoveryStartError = Object.assign(new Error("bind"), { code: "EADDRINUSE" });
  h.config.enabled = true;
  await h.service.sync();
  assert.equal(h.service.snapshot().enabled, true);
  assert.equal(h.link.running, true);
});

test("dispose stops everything, says bye, clears every timer and ends in under 500 ms", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = befriend(h, "Bia");
  h.link.up(bia.id);
  h.link.emit("message", { id: bia.id, message: { t: "wave" } }); // a bubble with its timer
  h.service.noteProfileChanged(); // a 2 s timer
  await h.service.action({ op: "invite-address", address: "192.168.0.12:23390" });
  h.link.emit("invite-result", { status: "declined" }); // a 10 s timer
  h.bubble.visible = true;
  h.link.emit("invite", { inviteId: "i1", name: "Bia", code: "482913" }); // a 2 s retry
  assert.ok(h.clock.pending() >= 4);
  h.hooks.hangStop = true; // a socket that never closes

  const changes = h.changes;
  const started = Date.now();
  const first = h.service.dispose();
  const second = h.service.dispose();
  await Promise.all([first, second]);
  assert.ok(Date.now() - started < 500, `${Date.now() - started} ms`);
  assert.equal(h.link.stops, 1, "the link says bye to every friend");
  assert.equal(h.discovery.stops, 1, "and the search says bye too");
  assert.equal(h.clock.pending(), 0, "every timer cleared");
  assert.equal(h.changes, changes, "nobody is told about a service that is gone");

  h.hooks.hangStop = false;
  await h.service.sync();
  assert.equal(h.link.starts, 1, "a disposed service never starts again");
  h.link.emit("message", { id: bia.id, message: { t: "wave" } });
  assert.equal(h.asked, 1, "late events are ignored");
});

test("no name, address or code is ever logged", async (t) => {
  const lines = [];
  for (const method of ["log", "warn", "error", "info", "debug"]) {
    t.mock.method(console, method, (...args) => lines.push(args.map(String).join(" ")));
  }
  const h = setup(t, { name: "SecretAna" });
  h.hooks.discoveryStartError = Object.assign(new Error("bind 10.7.7.7 failed"), { code: "EADDRINUSE" });
  await h.service.sync();
  const bia = befriend(h, "SecretBia", { address: "10.6.6.6:23390" });
  h.link.up(bia.id);
  h.link.emit("message", { id: bia.id, message: { t: "wave" } });
  h.link.emit("invite", { inviteId: "i1", name: "SecretCid", code: "482913" });
  h.link.emit("invite-code", { name: "SecretDan", code: "135790" });
  h.link.emit("invite-result", { status: "declined" });
  await h.service.action({ op: "invite-address", address: "10.5.5.5" });
  h.playError = new Error("SecretBia 10.6.6.6");
  h.clock.advance(60_000);
  h.link.emit("message", { id: bia.id, message: { t: "party" } });
  h.link.emit("message", { id: bia.id, message: { t: "profile", name: "SecretBiaToo", personality: "calm", mood: "tired", look: {}, visits: true } });
  await h.service.dispose();
  for (const line of lines) {
    for (const secret of ["Secret", "10.7.7.7", "10.6.6.6", "10.5.5.5", "482913", "482 913", "135790", bia.id]) {
      assert.ok(!line.includes(secret), line);
    }
  }
});

// The real line and file on 127.0.0.1; only the multicast search is faked.
// ── visits (phase B): the service runs src/friends/friends-visit.js ──

const OK = { status: "ok" };
const profileOf = (name, extra = {}) => ({ t: "profile", name, personality: "playful", mood: "content", look: {}, visits: true, ...extra });

// A friend online whose profile says it takes visits.
function onlineFriend(h, name, extra = {}) {
  const friend = befriend(h, name);
  h.link.up(friend.id);
  h.link.emit("message", { id: friend.id, message: profileOf(name, extra) });
  return friend;
}

// Our Clawd at the friend's: asked, said yes, and the box closed over him.
async function travelTo(h, friend) {
  assert.deepEqual(await h.service.action({ op: "visit", id: friend.id }), OK);
  const ask = h.link.messages("visit-ask").pop().message;
  h.link.emit("message", { id: friend.id, message: { t: "visit-yes", visitId: ask.visitId } });
  h.clock.advance(2600);
  assert.equal(h.link.messages("visit-start").length, 1, "the box closed: visit-start");
  return ask.visitId;
}

// The friend's Clawd here: it asked, we said yes, its box closed.
function receive(h, friend, visitId = "v1") {
  h.link.emit("message", { id: friend.id, message: { t: "visit-ask", visitId, mode: "box" } });
  assert.equal(h.link.messages("visit-yes").length, 1, "we said yes");
  h.link.emit("message", { id: friend.id, message: { t: "visit-start", visitId } });
  assert.equal(h.guests.length, 1, "his window opened");
  return h.guests[0];
}

test("visit, call back and send home from the snapshot's visit, by name", async (t) => {
  const h = setup(t, { visits: true });
  await h.service.sync();
  assert.deepEqual(h.service.snapshot().visit, { away: null, guest: null, underWay: false });
  const bia = onlineFriend(h, "Bia");
  const cid = onlineFriend(h, "Cid", { visits: false });
  assert.equal(h.service.canVisit(), true, "free, nobody away, nobody here");

  assert.deepEqual(await h.service.action({ op: "visit", id: cid.id }), { status: "error", message: "no-visits" });
  assert.deepEqual(await h.service.action({ op: "visit", id: "nope" }), { status: "error", message: "unknown" });
  h.canTravel = false;
  assert.equal(h.service.canVisit(), false, "the pet is not free");
  assert.deepEqual(await h.service.action({ op: "visit", id: bia.id }), { status: "error", message: "cannot" });
  h.canTravel = true;
  assert.equal(h.link.messages("visit-ask").length, 0);

  await travelTo(h, bia);
  assert.deepEqual(h.service.snapshot().visit, { away: "Bia", guest: null, underWay: true });
  assert.equal(h.service.canVisit(), false, "one visit at a time");
  assert.deepEqual(await h.service.action({ op: "visit", id: bia.id }), { status: "error", message: "busy" });
  assert.deepEqual(await h.service.action({ op: "send-home" }), OK, "nobody here: nothing to do");
  assert.deepEqual(await h.service.action({ op: "recall" }), OK);
  assert.deepEqual(h.link.messages("visit-recall").map((s) => s.id), [bia.id]);
  assert.deepEqual(h.log.slice(-2), [["send", "visit-recall"], ["endAway"]], "the friend hears first, then he climbs out");
  // Climbing out at home: nobody to call back, but the trip is not over yet.
  assert.deepEqual(h.service.snapshot().visit, { away: null, guest: null, underWay: true }, "climbing out at home");
  assert.equal(h.service.canVisit(), false, "not before he is out of the box");
  h.clock.advance(2400);
  assert.equal(h.pet.away, null);
  assert.deepEqual(h.service.snapshot().visit, { away: null, guest: null, underWay: false }, "out of the box");

  // Bia comes over; Send home makes her climb into her box at once.
  const guest = receive(h, bia, "v2");
  assert.deepEqual(h.log.filter((e) => e[0] === "guest-open"), [["guest-open", "Bia"]]);
  guest.arrive();
  await flush();
  assert.deepEqual(h.service.snapshot().visit, { away: null, guest: "Bia", underWay: true });
  assert.equal(h.service.canVisit(), false);
  assert.deepEqual(await h.service.action({ op: "send-home" }), OK);
  assert.deepEqual(h.log.slice(-1), [["guest-leave"]]);
  h.clock.advance(4000);
  assert.equal(guest.closed, true);
  assert.deepEqual(h.link.messages("visit-home").map((s) => s.message.visitId), ["v2"]);
  assert.deepEqual(h.service.snapshot().visit, { away: null, guest: null, underWay: false });
  assert.deepEqual(await h.service.action({ op: "recall" }), OK, "nobody away: nothing to do");

  // Without the visit hooks (or with the network off) there are no visits.
  const plain = setup(t);
  await plain.service.sync();
  const dan = onlineFriend(plain, "Dan");
  assert.deepEqual(await plain.service.action({ op: "visit", id: dan.id }), { status: "error", message: "off" });
  assert.equal(plain.service.canVisit(), false);
  h.config.enabled = false;
  await h.service.sync();
  assert.deepEqual(await h.service.action({ op: "visit", id: bia.id }), { status: "error", message: "off" });
  assert.equal(h.service.canVisit(), false);
});

test("a friend is our guest only once her window has opened; Visit is off from her ask on", async (t) => {
  const h = setup(t, { visits: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  h.link.emit("message", { id: bia.id, message: { t: "visit-ask", visitId: "v1", mode: "box" } });
  assert.equal(h.link.messages("visit-yes").length, 1);
  assert.deepEqual(h.service.snapshot().visit, { away: null, guest: null, underWay: true }, "expected, not here yet");
  assert.equal(h.service.canVisit(), false, "no visit of our own meanwhile");
  assert.deepEqual(await h.service.action({ op: "visit", id: bia.id }), { status: "error", message: "busy" });
  h.link.emit("message", { id: bia.id, message: { t: "visit-start", visitId: "v1" } });
  assert.equal(h.guests.length, 1);
  await flush();
  assert.deepEqual(h.service.snapshot().visit, { away: null, guest: null, underWay: true }, "her window is still opening");
  h.clock.advance(1000);
  const changes = h.changes;
  h.guests[0].arrive();
  await flush();
  h.clock.advance(1000);
  assert.deepEqual(h.service.snapshot().visit, { away: null, guest: "Bia", underWay: true }, "here she is");
  assert.ok(h.changes > changes, "the menu and the Friends tab hear of it");
  assert.equal(h.service.canVisit(), false);

  // A window that does not open: she was never here.
  h.link.emit("message", { id: bia.id, message: { t: "visit-recall", visitId: "v1" } });
  h.clock.advance(4000);
  assert.equal(h.guests[0].closed, true);
  const other = onlineFriend(h, "Cid");
  h.link.emit("message", { id: other.id, message: { t: "visit-ask", visitId: "c1", mode: "box" } });
  h.link.emit("message", { id: other.id, message: { t: "visit-start", visitId: "c1" } });
  assert.equal(h.guests.length, 2);
  h.guests[1].arrive(false);
  await flush();
  assert.deepEqual(h.service.snapshot().visit, { away: null, guest: null, underWay: false });
});

test("canHost is asked whether a guest is here: free for idle only matters before one comes", async (t) => {
  const h = setup(t, { visits: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  h.canHost = "off";
  h.link.emit("message", { id: bia.id, message: { t: "visit-ask", visitId: "v1", mode: "box" } });
  assert.deepEqual(h.link.messages("visit-no").map((s) => s.message), [{ t: "visit-no", visitId: "v1", reason: "off" }]);
  h.canHost = false;
  h.link.emit("message", { id: bia.id, message: { t: "visit-ask", visitId: "v2", mode: "box" } });
  assert.deepEqual(h.link.messages("visit-no").map((s) => s.message.reason), ["off", "busy"]);
  assert.deepEqual(h.hostAsks, [false, false]);
  h.canHost = true;
  receive(h, bia, "v3");
  h.hostAsks.length = 0;
  h.clock.advance(1000);
  assert.ok(h.hostAsks.length >= 2 && h.hostAsks.every((here) => here === true), JSON.stringify(h.hostAsks));
  assert.equal(h.guests[0].closed, false);
});

test("visit messages reach the visit, and a friend going offline ends it", async (t) => {
  const h = setup(t, { visits: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  const got = [];
  h.service.on("visit-ask", (id, message) => got.push([id, message.visitId]));
  const guest = receive(h, bia);
  assert.deepEqual(got, [[bia.id, "v1"]], "on() handlers still hear them");
  h.link.down(bia.id);
  assert.deepEqual(h.log.slice(-1), [["guest-leave"]], "her line is gone: she leaves at once");
  h.clock.advance(4000);
  assert.equal(guest.closed, true);
  assert.deepEqual(h.service.snapshot().visit, { away: null, guest: null, underWay: false });

  h.link.up(bia.id);
  await travelTo(h, bia);
  h.link.down(bia.id);
  assert.deepEqual(h.log.slice(-1), [["endAway"]], "nobody to stay with: he comes home");
  assert.deepEqual(h.service.snapshot().visit, { away: null, guest: null, underWay: true }, "still climbing out");
});

test("switching the network off brings everyone home before the line closes", async (t) => {
  const away = setup(t, { visits: true });
  await away.service.sync();
  const bia = onlineFriend(away, "Bia");
  await travelTo(away, bia);
  away.log.length = 0;
  away.config.enabled = false;
  await away.service.sync();
  assert.deepEqual(away.log, [["send", "visit-recall"], ["endAway"], ["link-stop"]]);
  assert.deepEqual(away.service.snapshot().visit, { away: null, guest: null, underWay: false }, "off: no visit to show");

  const host = setup(t, { visits: true });
  await host.service.sync();
  const cid = onlineFriend(host, "Cid");
  const guest = receive(host, cid);
  host.log.length = 0;
  host.config.enabled = false;
  await host.service.sync();
  assert.deepEqual(host.log, [["guest-close"], ["setSocial", false], ["send", "visit-home"], ["link-stop"]]);
  assert.equal(guest.closed, true);

  // On again: a new session takes visits again.
  host.config.enabled = true;
  await host.service.sync();
  host.link.up(cid.id);
  host.link.emit("message", { id: cid.id, message: profileOf("Cid") });
  host.link.emit("message", { id: cid.id, message: { t: "visit-ask", visitId: "v9", mode: "box" } });
  assert.equal(host.link.messages("visit-yes").pop().message.visitId, "v9");
});

test("quitting during a visit sends visit-recall or visit-home before bye", async (t) => {
  const away = setup(t, { visits: true });
  await away.service.sync();
  const bia = onlineFriend(away, "Bia");
  await travelTo(away, bia);
  away.log.length = 0;
  const changes = away.changes;
  await away.service.dispose();
  assert.deepEqual(away.log, [["send", "visit-recall"], ["endAway"], ["link-stop"]]);
  assert.equal(away.changes, changes, "nobody is told about a service that is gone");

  const host = setup(t, { visits: true });
  await host.service.sync();
  const cid = onlineFriend(host, "Cid");
  receive(host, cid);
  host.log.length = 0;
  await host.service.dispose();
  assert.deepEqual(host.log, [["guest-close"], ["setSocial", false], ["send", "visit-home"], ["link-stop"]]);
  assert.equal(host.clock.pending(), 0, "no visit timer left");
});

test("a visit refused later, or an ask nobody answers, says so once in the bubble, never over Do Not Disturb", async (t) => {
  const h = setup(t, { visits: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  const line = (name) => `\u2068${name}\u2069 can't take a visit right now.`;
  const ask = async () => {
    assert.deepEqual(await h.service.action({ op: "visit", id: bia.id }), OK);
    return h.link.messages("visit-ask").pop().message.visitId;
  };
  const no = (visitId, reason) => h.link.emit("message", { id: bia.id, message: { t: "visit-no", visitId, reason } });

  let visitId = await ask();
  no(visitId, "busy");
  assert.deepEqual(h.bubble.shown.map((p) => p.message), [line("Bia")]);
  assert.deepEqual(h.service.snapshot().visit, { away: null, guest: null, underWay: false });
  no(visitId, "busy");
  assert.equal(h.bubble.shown.length, 1, "once");
  h.clock.advance(5000);
  assert.equal(h.bubble.visible, false, "it goes by itself");

  visitId = await ask();
  no(visitId, "off");
  assert.equal(h.bubble.shown.length, 2);
  assert.equal(h.bubble.shown[1].message, line("Bia"));
  h.clock.advance(5000);

  // Nobody answers: 10 s, then the same line.
  await ask();
  h.clock.advance(9999);
  assert.equal(h.bubble.shown.length, 2);
  h.clock.advance(1);
  assert.equal(h.bubble.shown.length, 3);
  h.clock.advance(5000);

  // Do Not Disturb, or someone else's prompt on screen: nothing, and nothing later.
  h.dnd = true;
  no(await ask(), "busy");
  h.dnd = false;
  h.bubble.visible = true;
  no(await ask(), "busy");
  h.bubble.visible = false;
  h.clock.advance(20_000);
  assert.equal(h.bubble.shown.length, 3);

  // A yes is no refusal; nor is calling him back while asking.
  h.link.emit("message", { id: bia.id, message: { t: "visit-yes", visitId: await ask() } });
  h.clock.advance(2600);
  await h.service.action({ op: "recall" });
  h.clock.advance(2400);
  await ask();
  await h.service.action({ op: "recall" });
  h.clock.advance(20_000);
  assert.equal(h.bubble.shown.length, 3);

  // Turned off with the line still up: it goes with the rest.
  no(await ask(), "busy");
  assert.equal(h.bubble.shown.length, 4);
  assert.equal(h.bubble.visible, true);
  h.config.enabled = false;
  await h.service.sync();
  assert.equal(h.bubble.visible, false);
});

test("the guest's change of clothes reaches the window he is in", async (t) => {
  const h = setup(t, { visits: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia", { look: { head: "cowboy-hat" } });
  const cid = onlineFriend(h, "Cid");
  const guest = receive(h, bia);
  assert.deepEqual(guest.look, { head: "cowboy-hat" }, "she comes as she is");
  h.link.emit("message", { id: bia.id, message: profileOf("Bia", { look: { head: "party-hat", eyes: "sunglasses" } }) });
  h.link.emit("message", { id: cid.id, message: profileOf("Cid", { look: { head: "crown" } }) });
  assert.deepEqual(guest.worn, [{ head: "party-hat", eyes: "sunglasses" }], "hers only");
  h.service.action({ op: "send-home" });
  h.clock.advance(4000);
  h.link.emit("message", { id: bia.id, message: profileOf("Bia", { look: {} }) });
  assert.equal(guest.worn.length, 1, "gone home: nothing more to wear here");
});

test("a hat between friends: home in hers, hat-back, a new hat of our own, and one line in the bubble", async (t) => {
  const h = setup(t, { visits: true, hats: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  const home = async (hat) => {
    assert.deepEqual(await h.service.action({ op: "visit", id: bia.id }), OK);
    const { visitId } = h.link.messages("visit-ask").pop().message;
    h.link.emit("message", { id: bia.id, message: { t: "visit-yes", visitId } });
    h.clock.advance(2600);
    assert.equal(h.link.messages("visit-start").pop().message.visitId, visitId, "the box closed: visit-start");
    h.link.emit("message", { id: bia.id, message: { t: "visit-home", visitId, skits: ["hello", "hatHeist"], hat } });
    h.clock.advance(2400);
    assert.equal(h.pet.away, null);
  };

  await home("crown");
  assert.deepEqual(h.heads, ["crown"], "he comes out of his box in her hat");
  assert.deepEqual(h.bubble.shown.map((p) => p.message), ["Your Clawd came home in \u2068Bia\u2069's hat. He'll give it back soon."]);
  h.clock.advance(5000);
  assert.equal(h.bubble.visible, false, "it goes by itself");
  // hat-back from her: no visitId, and it still reaches the visits.
  h.link.emit("message", { id: bia.id, message: { t: "hat-back" } });
  assert.deepEqual(h.heads, ["crown", null]);
  assert.equal(h.link.messages("hat-back").length, 0, "not answered");

  // A new hat of our own in the wardrobe calls it off, and she hears hat-back.
  await home("halo");
  assert.equal(h.heads.at(-1), "halo");
  h.service.noteHatChanged();
  assert.equal(h.heads.at(-1), "halo", "the same hat of our own: nothing to call off");
  h.ownHat = "top-hat";
  h.service.noteHatChanged();
  assert.equal(h.heads.at(-1), null);
  assert.deepEqual(h.link.messages("hat-back").map((s) => s.id), [bia.id]);

  // Do Not Disturb: the hat, but no line.
  h.dnd = true;
  const shown = h.bubble.shown.length;
  await home("crown");
  assert.equal(h.heads.at(-1), "crown");
  assert.equal(h.bubble.shown.length, shown);
  h.dnd = false;

  // Turning the network off: every hat goes home, and she is told first.
  h.config.enabled = false;
  await h.service.sync();
  assert.equal(h.heads.at(-1), null);
  assert.equal(h.link.messages("hat-back").length, 2);
  assert.equal(h.service.noteHatChanged(), undefined, "off: nothing to do");
});

test("no party goes out while he is away", async (t) => {
  const h = setup(t, { visits: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  onlineFriend(h, "Cid");
  await travelTo(h, bia);
  h.service.noteParty();
  assert.equal(h.link.messages("party").length, 0);
  await h.service.action({ op: "recall" });
  h.clock.advance(2400);
  h.service.noteParty();
  assert.equal(h.link.messages("party").length, 2, "home again: everyone online hears it");
});

// Two services joined by an in-memory line: what one sends the other gets,
// parsed as the real link parses it, when the test pumps.
function joinServices(a, b) {
  const queue = [];
  const log = [];
  for (const [from, to] of [[a, b], [b, a]]) {
    const send = from.link.send;
    from.link.send = (id, message) => {
      const sent = send(id, message);
      if (sent && id === to.selfId()) {
        log.push([from.name, message.t, message.reason]);
        queue.push(() => to.link.emit("message", {
          id: from.selfId(), message: parseMessage(JSON.parse(JSON.stringify(message))),
        }));
      }
      return sent;
    };
  }
  return { log, pump: () => { while (queue.length) queue.shift()(); } };
}

test("two Clawds asking each other at once: the lower id goes, the other hears busy, nobody vanishes", async (t) => {
  const ana = setup(t, { visits: true, name: "Ana" });
  const bia = setup(t, { visits: true, name: "Bia" });
  ana.name = "Ana";
  bia.name = "Bia";
  await ana.service.sync();
  await bia.service.sync();
  for (const [h, other] of [[ana, bia], [bia, ana]]) {
    const { id, publicKey } = other.store().identity();
    assert.ok(h.store().add({ id, name: other.name, publicKey, pairKey: "c2VjcmV0" }));
  }
  const line = joinServices(ana, bia);
  ana.link.up(bia.selfId());
  bia.link.up(ana.selfId());
  line.pump();
  line.log.length = 0;
  const [low, high] = ana.selfId() < bia.selfId() ? [ana, bia] : [bia, ana];

  assert.deepEqual(await low.service.action({ op: "visit", id: high.selfId() }), OK);
  assert.deepEqual(await high.service.action({ op: "visit", id: low.selfId() }), OK);
  line.pump();
  low.clock.advance(2600);
  line.pump();
  assert.deepEqual(line.log, [
    [low.name, "visit-ask", undefined],
    [high.name, "visit-ask", undefined],
    [high.name, "visit-yes", undefined],
    [low.name, "visit-no", "busy"],
    [low.name, "visit-start", undefined],
  ]);
  assert.deepEqual(low.service.snapshot().visit, { away: high.name, guest: null, underWay: true }, "the lower id travels");
  assert.equal(high.guests.length, 1);
  high.guests[0].arrive();
  await flush();
  assert.deepEqual(high.service.snapshot().visit, { away: null, guest: low.name, underWay: true }, "the other hosts him");
  assert.deepEqual([low.bubble.shown.length, high.bubble.shown.length], [0, 0], "a crossed ask that gave way is no refusal");
  assert.equal(high.guests.length, 1);
  assert.deepEqual(high.log.filter((e) => e[0] === "startAway"), [], "the other never climbed into a box");
});

test("two real Clawds: invite by address, become friends, swap profiles and wave", async (t) => {
  const made = [];
  const make = (name, personality) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawd-friends-real-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const c = { name, plays: [], bubble: fakeUpdateBubble(), discovery: null, config: { enabled: true, name, visits: true } };
    c.service = createFriendsService({
      filePath: path.join(dir, "lan-friends.json"),
      getConfig: () => ({ ...c.config }),
      getProfile: () => ({ name, personality, mood: "content", look: { head: "party-hat" }, visits: true }),
      playSocial: (parts) => { c.plays.push(parts); return true; },
      bubble: { updateBubble: c.bubble, t: createTranslator(() => "pt-BR"), getLang: () => "pt-BR" },
      onChange: () => {},
      deps: {
        createLink: (o) => { c.link = createFriendsLink(o); return c.link; },
        createDiscovery: (o) => { c.discovery = fakeDiscovery(o, {}); return c.discovery; },
      },
    });
    t.after(() => c.service.dispose());
    made.push(c);
    return c;
  };
  const ana = make("Ana", "playful");
  const bia = make("Bia", "calm");
  await ana.service.sync();
  await bia.service.sync();
  if (!ana.service.snapshot().port || !bia.service.snapshot().port) {
    t.skip("no free Clawd port on this machine right now");
    return;
  }

  assert.deepEqual(await ana.service.action({ op: "invite-address", address: `127.0.0.1:${bia.service.snapshot().port}` }), { status: "ok" });
  await waitFor(() => bia.bubble.shown.length === 1 && ana.service.snapshot().invite !== null);
  const { code } = ana.service.snapshot().invite;
  assert.match(code, /^\d{6}$/);
  assert.ok(bia.bubble.shown[0].message.includes(`${code.slice(0, 3)} ${code.slice(3)}`), "the same code on both screens");
  bia.bubble.click("accept");

  await waitFor(() => (ana.service.snapshot().inviteResult || {}).status === "accepted");
  await waitFor(() => ana.service.snapshot().friends.some((f) => f.online && f.personality === "calm"));
  await waitFor(() => bia.service.snapshot().friends.some((f) => f.online && f.personality === "playful"));
  const biaId = ana.service.snapshot().friends[0].id;
  const anaId = bia.service.snapshot().friends[0].id;
  assert.deepEqual(ana.service.snapshot().friends[0], {
    id: biaId, name: "Bia", online: true, personality: "calm", mood: "content", look: { head: "party-hat" }, visits: true, level: 0, counts: {}, recordBall: 0, side: null,
  });

  assert.deepEqual(await ana.service.action({ op: "wave", id: biaId }), { status: "ok" });
  await waitFor(() => bia.plays.length === 1);
  assert.deepEqual(bia.plays[0], [{ key: "greet" }]);
  await waitFor(() => bia.bubble.shown.length === 2);
  assert.ok(bia.bubble.shown[1].title.includes("Ana"), bia.bubble.shown[1].title);

  // Ana quits: the bye reaches Bia at once, and Ana is done well within 500 ms.
  const started = Date.now();
  await ana.service.dispose();
  assert.ok(Date.now() - started < 500);
  await waitFor(() => bia.service.snapshot().friends.every((f) => f.id !== anaId || !f.online), 1000);

  // Bia on and off ten times: ends off, the link idle.
  const calls = [];
  for (let i = 0; i < 10; i += 1) {
    bia.config.enabled = i % 2 === 1 ? false : true;
    calls.push(bia.service.sync());
  }
  await Promise.all(calls);
  assert.equal(bia.service.snapshot().enabled, false);
  assert.equal(bia.service.snapshot().port, null);
  assert.equal(made.length, 2);
});

// ── the ball game (phase C) ──

const ballFrom = (h, friend, message) => h.link.emit("message", { id: friend.id, message: { t: "ball", y: 0.5, speed: 0.5, ...message } });
const ballEndFrom = (h, friend, message) => h.link.emit("message", { id: friend.id, message: { t: "ball-end", ...message } });
// Steps the clock until `cond` holds.
function until(h, cond, ms = 60_000) {
  for (let i = 0; i < ms / 16 && !cond(); i++) h.clock.advance(16);
  assert.ok(cond(), "never happened");
}

test("Play ball: one rally at a time, never with a visit or an invitation, and the snapshot says it", async (t) => {
  const h = setup(t, { visits: true, ball: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  const cid = onlineFriend(h, "Cid");
  const offline = befriend(h, "Zé");
  assert.equal(h.service.snapshot().rally, null);
  assert.equal(h.service.canPlayBall(), true);
  assert.deepEqual(await h.service.action({ op: "ball", id: "nope" }), { status: "error", message: "unknown" });
  assert.deepEqual(await h.service.action({ op: "ball", id: offline.id }), { status: "error", message: "offline" });
  h.canPlayBall = false; // mini, hidden, work...
  assert.equal(h.service.canPlayBall(), false);
  assert.deepEqual(await h.service.action({ op: "ball", id: bia.id }), { status: "error", message: "cannot" });
  h.canPlayBall = true;
  assert.equal(h.link.messages("ball").length, 0);

  assert.deepEqual(await h.service.action({ op: "ball", id: bia.id }), OK);
  assert.deepEqual(h.service.snapshot().rally, { friend: "Bia", n: 0 });
  assert.equal(h.service.canPlayBall(), false, "one rally at a time");
  assert.equal(h.service.canVisit(), false, "no visit during a rally");
  assert.deepEqual(await h.service.action({ op: "ball", id: cid.id }), { status: "error", message: "playing" });
  assert.deepEqual(await h.service.action({ op: "visit", id: cid.id }), { status: "error", message: "playing" });
  until(h, () => h.link.messages("ball").length === 1);
  assert.deepEqual(h.link.messages("ball").map((s) => [s.id, s.message.n]), [[bia.id, 1]]);
  assert.deepEqual(h.service.snapshot().rally, { friend: "Bia", n: 1 });
  assert.equal(h.ballWindow.windows, 1);
  // Bia missed it: we won.
  ballEndFrom(h, bia, { rally: h.link.messages("ball")[0].message.rally, n: 1 });
  assert.equal(h.service.snapshot().rally, null);
  assert.equal(h.ballWindow.windows, 0, "no ball left");
  assert.deepEqual(h.rallies, [{ friendId: bia.id, n: 1, winner: "me" }], "C5 counts it");
  h.clock.advance(5000);
  assert.equal(h.service.canPlayBall(), true);

  // A visit under way, or an invitation open: no ball.
  await travelTo(h, bia);
  assert.equal(h.service.canPlayBall(), false);
  assert.deepEqual(await h.service.action({ op: "ball", id: cid.id }), { status: "error", message: "busy" });
  assert.deepEqual(await h.service.action({ op: "recall" }), OK);
  h.clock.advance(2400);
  assert.equal(h.service.canPlayBall(), true);
  h.link.emit("invite", { inviteId: "i1", name: "Eva", code: "123456" });
  assert.equal(h.service.canPlayBall(), false);
  assert.deepEqual(await h.service.action({ op: "ball", id: cid.id }), { status: "error", message: "inviting" });
  // A serve from a friend meanwhile is turned down, no score.
  ballFrom(h, cid, { rally: "rc", n: 1 });
  assert.deepEqual(h.link.messages("ball-end").map((s) => [s.id, s.message]), [[cid.id, { t: "ball-end", rally: "rc", n: 2 }]]);
  assert.equal(h.service.snapshot().rally, null);

  // Without the ball hooks there is no ball game.
  const plain = setup(t);
  await plain.service.sync();
  const dan = onlineFriend(plain, "Dan");
  assert.deepEqual(await plain.service.action({ op: "ball", id: dan.id }), { status: "error", message: "off" });
  assert.equal(plain.service.canPlayBall(), false);
  assert.equal(plain.service.snapshot().rally, null);
});

test("a friend's serve starts a rally here; a visit asked for midway ends it with no score and goes ahead", async (t) => {
  const h = setup(t, { visits: true, ball: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  const cid = onlineFriend(h, "Cid");
  ballFrom(h, bia, { rally: "r1", n: 1 });
  assert.deepEqual(h.service.snapshot().rally, { friend: "Bia", n: 1 });
  assert.equal(h.ballWindow.windows, 1);
  until(h, () => h.link.messages("ball").length === 1);
  assert.deepEqual(h.link.messages("ball")[0].message.n, 2, "caught and sent back");
  // Cid asks to visit: the rally ends (Bia hears it is off), the visit goes on.
  h.link.emit("message", { id: cid.id, message: { t: "visit-ask", visitId: "v1", mode: "box" } });
  assert.deepEqual(h.link.messages("ball-end").map((s) => [s.id, s.message.n]), [[bia.id, 2]], "the last ball we sent: no score");
  assert.equal(h.service.snapshot().rally, null);
  assert.equal(h.ballWindow.windows, 0);
  assert.deepEqual(h.rallies, []);
  assert.equal(h.link.messages("visit-yes").length, 1, "the visit goes ahead");
  // While the guest is here, a serve is turned down.
  ballFrom(h, bia, { rally: "r2", n: 1 });
  assert.deepEqual(h.link.messages("ball-end").map((s) => s.message.rally), ["r1", "r2"]);
  assert.equal(h.service.snapshot().rally, null);
});

test("a visit asked for midway that is turned down leaves the rally on", async (t) => {
  const h = setup(t, { visits: true, ball: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  const cid = onlineFriend(h, "Cid");
  ballFrom(h, bia, { rally: "r1", n: 1 });
  until(h, () => h.link.messages("ball").length === 1);
  const ask = (visitId) => h.link.emit("message", { id: cid.id, message: { t: "visit-ask", visitId, mode: "box" } });
  const stillOn = (label) => {
    assert.deepEqual(h.service.snapshot().rally, { friend: "Bia", n: 2 }, label);
    assert.deepEqual(h.link.messages("ball-end"), [], label);
    assert.equal(h.ballWindow.windows, 1, label);
  };
  // Busy (the pet is not free for a new guest): a no, and the game goes on.
  h.canHost = false;
  ask("v1");
  assert.deepEqual(h.link.messages("visit-no").map((s) => s.message.reason), ["busy"]);
  stillOn("busy");
  // Visits switched off: "off", and the game goes on.
  h.canHost = "off";
  ask("v2");
  assert.deepEqual(h.link.messages("visit-no").map((s) => s.message.reason), ["busy", "off"]);
  stillOn("off");
  // Cid asked too often (6 heard in 10 minutes): not even heard, and the
  // game goes on.
  h.canHost = false;
  for (let i = 3; i <= 6; i++) ask(`v${i}`);
  h.canHost = true;
  ask("v7");
  assert.equal(h.link.messages("visit-no").length, 7);
  assert.equal(h.link.messages("visit-yes").length, 0);
  stillOn("asked too often");
  // An ask that is accepted ends it, with no score, before the yes.
  const dan = onlineFriend(h, "Dan");
  h.link.emit("message", { id: dan.id, message: { t: "visit-ask", visitId: "d1", mode: "box" } });
  assert.deepEqual(h.link.messages("ball-end").map((s) => [s.id, s.message.n]), [[bia.id, 2]]);
  assert.equal(h.service.snapshot().rally, null);
  assert.deepEqual(h.link.messages("visit-yes").map((s) => s.id), [dan.id]);
  assert.deepEqual(h.rallies, []);
});

test("hosting and travelling wait for the rally to end", async (t) => {
  const h = setup(t, { visits: true, ball: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  ballFrom(h, bia, { rally: "r1", n: 1 });
  assert.equal(h.service.snapshot().rally.n, 1);
  // A visit-start for a visit nobody asked about, or our own trip: nothing starts.
  assert.deepEqual(await h.service.action({ op: "visit", id: bia.id }), { status: "error", message: "playing" });
  assert.equal(h.link.messages("visit-ask").length, 0);
});

test("a friend going offline ends the rally with no score and no ball left; so does switching off or quitting", async (t) => {
  const h = setup(t, { ball: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  ballFrom(h, bia, { rally: "r1", n: 1 });
  h.link.down(bia.id);
  assert.equal(h.service.snapshot().rally, null);
  assert.equal(h.ballWindow.windows, 0);
  assert.deepEqual([h.rallies, h.link.messages("ball-end")], [[], []], "nobody to tell");

  h.link.up(bia.id);
  h.link.emit("message", { id: bia.id, message: profileOf("Bia") });
  h.clock.advance(20_001); // her serves rest 20 s after a rally of hers
  ballFrom(h, bia, { rally: "r2", n: 1 });
  h.log.length = 0;
  h.config.enabled = false;
  await h.service.sync();
  assert.deepEqual(h.log.filter((e) => e[0] === "send" || e[0] === "link-stop"), [["send", "ball-end"], ["link-stop"]],
    "Bia hears it before the line closes");
  assert.equal(h.ballWindow.windows, 0);
  assert.equal(h.service.snapshot().rally, null);

  const q = setup(t, { ball: true });
  await q.service.sync();
  const cid = onlineFriend(q, "Cid");
  ballFrom(q, cid, { rally: "r3", n: 1 });
  q.log.length = 0;
  await q.service.dispose();
  assert.deepEqual(q.log.filter((e) => e[0] === "send" || e[0] === "link-stop"), [["send", "ball-end"], ["link-stop"]]);
  assert.equal(q.ballWindow.windows, 0);
});

test("the end of a rally shows the score and the record in the bubble, never during Do Not Disturb", async (t) => {
  const h = setup(t, { ball: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  // We return her serve; she misses our ball 2.
  ballFrom(h, bia, { rally: "r1", n: 1 });
  until(h, () => h.link.messages("ball").length === 1);
  ballEndFrom(h, bia, { rally: "r1", n: 2 });
  assert.deepEqual(h.rallies, [{ friendId: bia.id, n: 2, winner: "me" }]);
  const shown = h.bubble.shown.at(-1);
  assert.equal(shown.title, "Ball game with \u2068Bia\u2069");
  assert.equal(shown.message, "\u2068Bia\u2069 missed the ball. Touches: 2.\nNew record together: 2!");
  h.clock.advance(20_001); // the bubble is gone, and her serves have rested
  h.bubble.visible = false;
  h.bubble.settle({ action: "dismiss", source: "policy" });

  // We miss her serve: she won. Same pair, the record stays.
  h.dice = 0;
  ballFrom(h, bia, { rally: "r2", n: 1 });
  until(h, () => h.link.messages("ball-end").length === 1);
  assert.deepEqual(h.link.messages("ball-end")[0].message, { t: "ball-end", rally: "r2", n: 1 });
  until(h, () => h.rallies.length === 2);
  assert.deepEqual(h.rallies[1], { friendId: bia.id, n: 1, winner: "friend" });
  assert.equal(h.ballWindow.windows, 0);
  const lost = h.bubble.shown.at(-1);
  assert.equal(lost.message, "Your Clawd missed the ball. Touches: 1.\nYour record together: 2.");
  h.clock.advance(20_001);
  h.bubble.visible = false;
  h.bubble.settle({ action: "dismiss", source: "policy" });

  // Do Not Disturb: the rally counts, the bubble stays away.
  h.dice = 0.99;
  h.dnd = true;
  const count = h.bubble.shown.length;
  ballFrom(h, bia, { rally: "r3", n: 1 });
  until(h, () => h.link.messages("ball").length === 2);
  ballEndFrom(h, bia, { rally: "r3", n: 2 });
  assert.equal(h.rallies.length, 3);
  assert.equal(h.bubble.shown.length, count);
});

test("a serve the friend cannot play says so once in the bubble", async (t) => {
  const h = setup(t, { ball: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  assert.deepEqual(await h.service.action({ op: "ball", id: bia.id }), OK);
  until(h, () => h.link.messages("ball").length === 1);
  const { rally } = h.link.messages("ball")[0].message;
  ballEndFrom(h, bia, { rally, n: 2 }); // she could not play
  assert.equal(h.service.snapshot().rally, null);
  assert.deepEqual(h.rallies, [], "no score");
  assert.equal(h.bubble.shown.at(-1).message, "\u2068Bia\u2069 can't play ball right now.");
});

test("ball messages also reach on() handlers; a removed friend's rally ends", async (t) => {
  const h = setup(t, { ball: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  const got = [];
  h.service.on("ball", (id, message) => got.push([id, message.n]));
  ballFrom(h, bia, { rally: "r1", n: 1 });
  assert.deepEqual(got, [[bia.id, 1]]);
  assert.deepEqual(await h.service.action({ op: "remove", id: bia.id }), OK);
  assert.equal(h.service.snapshot().rally, null);
  assert.equal(h.ballWindow.windows, 0);
});

test("a Clawd who cannot start a scene now (asleep, paused) turns a serve down: no score, no ball", async (t) => {
  const h = setup(t, { ball: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  h.canStartBall = false; // asleep: work does not hold him, but he would only drop the ball
  assert.equal(h.service.canPlayBall(), false);
  assert.deepEqual(await h.service.action({ op: "ball", id: bia.id }), { status: "error", message: "cannot" });
  ballFrom(h, bia, { rally: "r1", n: 1 });
  assert.deepEqual(h.link.messages("ball-end").map((s) => [s.id, s.message]), [[bia.id, { t: "ball-end", rally: "r1", n: 2 }]],
    "turned down, never a miss");
  h.clock.advance(10_000);
  assert.deepEqual([h.rallies, h.ballWindow.opened, h.service.snapshot().rally], [[], 0, null]);
  assert.equal(h.bubble.shown.length, 0, "no score bubble");

  // Once a rally is on, only work and the rest end it: a moment he could not
  // start something new (his menu, a click) does not.
  h.canStartBall = true;
  ballFrom(h, bia, { rally: "r2", n: 1 });
  assert.deepEqual(h.service.snapshot().rally, { friend: "Bia", n: 1 });
  h.canStartBall = false;
  until(h, () => h.link.messages("ball").length === 1);
  assert.deepEqual(h.service.snapshot().rally, { friend: "Bia", n: 2 }, "the rally goes on");
  h.canPlayBall = false; // work
  h.clock.advance(600);
  assert.equal(h.service.snapshot().rally, null);
});

// ── the side of the screen a friend is on (alive-1.7.0.18) ──

test("set-side keeps the side of our screen a friend is on, here only; a friend removed and invited again is on either side", async (t) => {
  const h = setup(t);
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  const cidKey = createIdentity().publicKey;
  const cid = { id: identityId(cidKey), name: "Cid" };
  assert.ok(h.store().add({ ...cid, publicKey: cidKey, pairKey: "c2VjcmV0" }));
  const sent = h.link.sent.length;
  const changes = h.changes;
  assert.deepEqual(h.service.snapshot().friends.map((f) => [f.name, f.side]), [["Bia", null], ["Cid", null]], "either side by default");
  assert.deepEqual(await h.service.action({ op: "set-side", id: bia.id, side: "left" }), OK);
  assert.deepEqual(await h.service.action({ op: "set-side", id: cid.id, side: "right" }), OK, "offline friends too");
  assert.deepEqual(h.service.snapshot().friends.map((f) => [f.name, f.side]), [["Bia", "left"], ["Cid", "right"]]);
  assert.equal(h.store().get(bia.id).side, "left", "kept with the friend");
  h.clock.advance(300);
  assert.ok(h.changes > changes, "the page hears of it");
  assert.equal(h.link.sent.length, sent, "nothing goes out: each computer sets its own");

  // Only left, right or either (null); only for a friend.
  for (const side of ["up", "", 0, undefined, "LEFT", {}]) {
    assert.deepEqual(await h.service.action({ op: "set-side", id: bia.id, side }), { status: "error", message: "bad-side" }, String(side));
  }
  assert.deepEqual(await h.service.action({ op: "set-side", id: "nope", side: "left" }), { status: "error", message: "unknown" });
  const stranger = newIdentity(h).id;
  h.discovery.see([peer(stranger, "Eve")]);
  assert.deepEqual(await h.service.action({ op: "set-side", id: stranger, side: "left" }), { status: "error", message: "unknown" }, "someone nearby is no friend");
  assert.equal(h.store().get(bia.id).side, "left", "nothing changed");
  assert.deepEqual(await h.service.action({ op: "set-side", id: bia.id, side: null }), OK);
  assert.equal(h.service.snapshot().friends.find((f) => f.id === bia.id).side, null);

  // Removed, then friends again: a new friendship starts on either side.
  assert.deepEqual(await h.service.action({ op: "remove", id: cid.id }), OK);
  assert.ok(h.store().add({ ...cid, publicKey: cidKey, pairKey: "bmV3a2V5", address: null }), "invited again (the link saves him so)");
  h.link.emit("friend-added", { id: cid.id });
  assert.equal(h.service.snapshot().friends.find((f) => f.id === cid.id).side, null);

  // With the network off there is nothing to set.
  h.config.enabled = false;
  await h.service.sync();
  assert.deepEqual(await h.service.action({ op: "set-side", id: bia.id, side: "left" }), { status: "error", message: "off" });
});

test("the ball goes out by the side the friend is on, asked for that friend each time", async (t) => {
  const h = setup(t, { ball: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  const cid = onlineFriend(h, "Cid");
  await h.service.action({ op: "set-side", id: bia.id, side: "left" });
  assert.deepEqual(await h.service.action({ op: "ball", id: bia.id }), OK);
  until(h, () => h.link.messages("ball").length === 1);
  assert.ok(h.outerAsked.length > 0 && h.outerAsked.every((side) => side === "left"), `Bia: ${h.outerAsked}`);
  ballEndFrom(h, bia, { rally: h.link.messages("ball")[0].message.rally, n: 1 });
  h.clock.advance(5000);
  // Cid's serve comes in by the edge of the side he is on: either here.
  h.outerAsked.length = 0;
  ballFrom(h, cid, { rally: "rc", n: 1 });
  until(h, () => h.link.messages("ball").length === 2);
  assert.ok(h.outerAsked.length > 0 && h.outerAsked.every((side) => side === null), `Cid: ${h.outerAsked}`);
});

test("a visiting friend's window opens on the side of our screen he is on", async (t) => {
  const h = setup(t, { visits: true });
  await h.service.sync();
  const bia = onlineFriend(h, "Bia");
  await h.service.action({ op: "set-side", id: bia.id, side: "right" });
  const guest = receive(h, bia);
  await flush();
  assert.equal(guest.openedSide, "right");
  assert.deepEqual(await h.service.action({ op: "send-home" }), OK);

  const other = setup(t, { visits: true });
  await other.service.sync();
  const cid = onlineFriend(other, "Cid");
  const either = receive(other, cid);
  await flush();
  assert.equal(either.openedSide, null, "either side: left to the room, as before");
});

test("a thrown friend set on a side flies in by the edge main picks for that side", async (t) => {
  for (const [set, outerEdge, from] of [["right", "left", "left"], ["right", null, "right"], [null, "right", "left"]]) {
    const h = setup(t, { visits: true });
    await h.service.sync();
    const bia = onlineFriend(h, "Bia");
    if (set) await h.service.action({ op: "set-side", id: bia.id, side: set });
    h.outerEdge = outerEdge; // "left": a monitor of ours is past the right edge
    h.link.emit("message", { id: bia.id, message: { t: "visit-ask", visitId: "v1", mode: "thrown" } });
    assert.equal(h.link.messages("visit-yes").length, 1);
    h.link.emit("message", { id: bia.id, message: { t: "visit-start", visitId: "v1", fly: { side: "right", vx: 2600, vy: 0, y: 0.5 } } });
    const [guest] = h.guests;
    assert.equal(guest.openedSide, set);
    guest.arrive(true);
    await flush();
    assert.deepEqual(guest.flown.map((f) => f.from), [from], `${set}/${outerEdge}`);
    assert.deepEqual(h.visitOuterAsked, set ? [set] : [], "asked only for a side that is set");
  }
});
