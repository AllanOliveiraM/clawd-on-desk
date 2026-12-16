"use strict";

// A hat that goes missing between friends (Clawd Amigos phase C, spec 6.4
// hatHeist and 7): in the visit the guest snatches the host's hat, gives it
// back most of the time, and sometimes goes home in it. Two Clawds on an
// in-memory line, with fake pets, fake guest windows and a fake clock; the
// hat each pet shows is what setHead was last given. Nothing of it ever
// reaches the preferences, and a lost line, a restart or 15 minutes always
// put each hat back on its own head (Review Focus 1).

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createVisits, createHatLoans, BORROW_MS, LEND_MS } = require("../src/friends/friends-visit");
const { SKITS, planVisit, resolveSkit } = require("../src/friends/friends-skits");
const { parseMessage } = require("../src/friends/friends-protocol");
const { facing } = require("../src/friends/guest-window");
const THEME = require("../themes/clawd/theme.json");

const A = "0a0a0a0a0a0a0a0a"; // the traveler
const B = "0b0b0b0b0b0b0b0b"; // the host
const C = "0c0c0c0c0c0c0c0c";
const LATENCY_MS = 5;
const OPEN_MS = 30;
const WALK_MS = 1500;
const MIN = 60_000;
// The host's random: below 0.6 the guest gives the hat back, above he keeps it.
const GIVES_BACK = 0.3;
const KEEPS_IT = 0.9;

function durationOf(key) {
  if (key === "walk") return WALK_MS;
  const anim = THEME.companionAnimations[key];
  return anim && anim.duration > 0 ? anim.duration : 3000;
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

// Timers move only when the test says so; now() is the wall clock, which a
// jump moves on its own (a PC that slept). Between two timers every pending
// promise callback runs, as in the real event loop.
function fakeClock() {
  let mono = 0;
  let wall = Date.UTC(2026, 11, 16, 15, 0, 0);
  let nextId = 1;
  const pending = new Map();
  const timersFor = (owner) => ({
    setTimeout: (fn, ms) => {
      const id = nextId++;
      pending.set(id, { fn, at: mono + Math.max(0, Number(ms) || 0), owner });
      return id;
    },
    clearTimeout: (id) => { pending.delete(id); },
  });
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
      next.timer.fn();
      await settle();
    }
    wall += end - mono;
    mono = end;
    await settle();
  }
  const count = (owner) => [...pending.values()].filter((timer) => timer.owner === owner).length;
  return { timersFor, advance, settle, now: () => wall, mono: () => mono, jump: (ms) => { wall += ms; }, count };
}

// The pet, as src/companion-runtime.js behaves for a visit (no work here).
function fakePet(clock) {
  const timers = clock.timersFor("pet");
  const pet = { plays: [], social: null, away: null };
  pet.playSocial = (parts, { onEnd } = {}) => {
    if (pet.social || pet.away) return false;
    const scene = { key: parts[0].key, at: clock.mono(), onEnd };
    pet.social = scene;
    pet.plays.push(scene);
    scene.timer = timers.setTimeout(() => end(scene, true), parts[0].loopMs || durationOf(parts[0].key));
    return true;
  };
  function end(scene, finished) {
    if (pet.social !== scene) return;
    pet.social = null;
    timers.clearTimeout(scene.timer);
    if (typeof scene.onEnd === "function") scene.onEnd(finished);
  }
  pet.stopSocial = () => {
    if (pet.social) end(pet.social, false);
  };
  pet.setSocial = () => {};
  pet.startAway = ({ onAway, onEnded } = {}) => {
    if (pet.social || pet.away) return false;
    const trip = { onEnded, phase: "in", timer: null };
    pet.away = trip;
    trip.timer = timers.setTimeout(() => {
      trip.phase = "away";
      onAway();
    }, durationOf("boxIn"));
    return true;
  };
  pet.endAway = () => {
    const trip = pet.away;
    if (!trip || trip.phase === "out") return;
    timers.clearTimeout(trip.timer);
    trip.phase = "out";
    trip.timer = timers.setTimeout(() => {
      pet.away = null;
      trip.onEnded("home");
    }, durationOf("boxOut"));
  };
  return pet;
}

// The guest window, as src/friends/guest-window.js behaves: wear() is his own
// look, wearHat() a hat that is not his, over it.
function fakeGuest(clock, { onSendHome }) {
  const timers = clock.timersFor("guest");
  const g = { acts: [], hats: [], worn: [], closed: false, ready: false, current: null, leaving: null, onSendHome };
  function act(key, ms, extra = {}) {
    return new Promise((resolve) => {
      if (g.closed || !g.ready || (g.leaving && !extra.internal)) {
        resolve(false);
        return;
      }
      if (g.current) g.current.end(false);
      const me = { key, at: clock.mono(), ...extra };
      me.end = (ok) => {
        if (me.done) return;
        me.done = true;
        timers.clearTimeout(me.timer);
        if (g.current === me) g.current = null;
        resolve(ok);
      };
      g.current = me;
      g.acts.push(me);
      me.timer = timers.setTimeout(() => me.end(true), ms);
    });
  }
  g.open = () => new Promise((resolve) => {
    timers.setTimeout(() => {
      g.ready = !g.closed;
      resolve(g.ready);
    }, OPEN_MS);
  });
  g.play = (key, { loopMs } = {}) => {
    const shown = facing(key, "left"); // he stands right of the host, facing him
    return act(shown, loopMs || durationOf(shown), { asked: key });
  };
  g.walk = (style, place) => act("walk", WALK_MS, { style, place });
  g.side = () => "right";
  g.wear = (look) => { g.worn.push(look); };
  g.wearHat = (id) => { g.hats.push({ id, at: clock.mono(), closed: g.closed }); };
  g.fly = () => Promise.resolve(false);
  g.leave = async ({ quick = false } = {}) => {
    if (g.leaving) return g.leaving;
    g.leaving = (async () => {
      if (g.current) g.current.end(false);
      if (!quick && (await act("boxIn", durationOf("boxIn"), { internal: true }))) {
        await act("boxLift", durationOf("boxLift"), { internal: true });
      }
      g.close();
    })();
    return g.leaving;
  };
  g.close = () => {
    if (g.closed) return;
    g.closed = true;
    g.ready = false;
    if (g.current) g.current.end(false);
  };
  g.windows = () => [];
  g.played = () => g.acts.map((entry) => entry.key);
  return g;
}

// Two Clawds (or three) on one line. Each pet shows `head` (null: his own
// hat, from `own`); the host's random decides whether the hat comes back.
// `manual` ones have no visits: the test speaks for them.
function world({
  ids = [A, B], manual = [], hats = true, skit = "hatHeist", hostRandom = KEEPS_IT, level = 1,
  own = { [A]: "beanie", [B]: "wizard-hat", [C]: "top-hat" }, personality = "balanced",
} = {}) {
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
    if (nodes[from].mute) return true; // it leaves, and gets lost on the way
    clock.timersFor("line").setTimeout(() => {
      const node = nodes[to];
      if (down.has(pair(from, to)) || !node.visits) return;
      node.visits.receive(from, { ...parsed });
    }, LATENCY_MS);
    return true;
  }
  ids.forEach((id, index) => {
    const node = {
      id, own: own[id], heads: [], guests: [], taken: [], loans: [], mute: false, level, personality, onHead: null,
    };
    node.head = () => (node.heads.length ? node.heads[node.heads.length - 1].value : null);
    // What his own pet shows on his head now.
    node.shows = () => (node.head() === null ? node.own : node.head());
    nodes[id] = node;
    if (manual.includes(id)) return;
    node.pet = fakePet(clock);
    const random = typeof hostRandom === "function" ? hostRandom(id) : (id === B ? () => hostRandom : seeded(index + 1));
    node.visits = createVisits({
      selfId: id,
      send: (to, message) => deliver(id, to, message),
      isOnline: (to) => !!nodes[to] && !down.has(pair(id, to)),
      getFriend: (friendId) => (ids.includes(friendId) && friendId !== id
        ? { name: `Clawd ${friendId.slice(0, 2)}`, look: { head: own[friendId], eyes: "sunglasses" }, personality: "balanced", visits: true }
        : null),
      pet: node.pet,
      openGuest: (options) => {
        const guest = fakeGuest(clock, options);
        node.guests.push(guest);
        return guest;
      },
      canHost: () => true,
      canTravel: () => true,
      timers: clock.timersFor(id),
      now: clock.now,
      random,
      personality: () => node.personality,
      hasArt: () => true,
      skit,
      setHead: hats === true || (Array.isArray(hats) && hats.includes(id)) ? (value) => {
        node.heads.push({ value, at: clock.mono() });
        if (node.onHead) node.onHead(value);
      } : undefined,
      ownHat: () => node.own,
      friendLevel: () => node.level,
      onHatTaken: (friendId) => node.taken.push(friendId),
      onHatLoan: (friendId, kind) => node.loans.push([friendId, kind]),
    });
  });
  return {
    clock, log, nodes,
    cut: (x, y) => down.add(pair(x, y)),
    sent: (from, t) => log.filter((m) => m.from === from && (!t || m.t === t)),
    say: (from, to, message) => nodes[to].visits.receive(from, { ...message }),
  };
}

async function until(w, ready, { step = 50, max = 300_000 } = {}) {
  for (let spent = 0; spent <= max; spent += step) {
    if (ready()) return true;
    await w.clock.advance(step);
  }
  return ready();
}

const idle = (node) => node.visits.state().away === null && node.visits.state().guest === null;
const heads = (node) => node.heads.map((entry) => entry.value);
const startOf = (list, key) => {
  const found = list.find((entry) => entry.key === key);
  assert.ok(found, `${key} was played`);
  return found.at;
};

// A visits B and the visit runs to its end.
async function wholeVisit(w, from = A, to = B) {
  assert.deepEqual(w.nodes[from].visits.go(to), { ok: true });
  assert.ok(await until(w, () => idle(w.nodes[from]) && idle(w.nodes[to]), { step: 200 }), "the visit ends");
  return w.sent(to, "visit-home").at(-1);
}

// ── the skit ──

test("hatHeist: the guest pounces, the hat changes heads, and 60% of the time it comes back", () => {
  const skit = SKITS.hatHeist;
  assert.equal(skit.level, 1);
  assert.equal(skit.swap, false, "the guest is always the one who snatches");
  const effects = (beats) => beats.map((b) => b.effect || null);
  const parts = (beats) => beats.map((b) => [b.host && (b.host.key || `walk ${b.host.walk}`), b.guest && (b.guest.key || `walk ${b.guest.walk} ${b.guest.to}`)]);
  const back = resolveSkit(skit, { host: { personality: "shy" }, guest: { personality: "shy" }, random: () => 0.59 });
  const kept = resolveSkit(skit, { host: { personality: "balanced" }, guest: { personality: "balanced" }, random: () => 0.6 });
  const common = [[null, "curious"], [null, "pounce@"], ["searchMouse", "content"], ["grumpy", "walk bouncy near"]];
  assert.deepEqual(parts(back), [...common, ["content", "greet@"]]);
  assert.deepEqual(effects(back), [null, null, "take-hat", null, "give-back"]);
  assert.deepEqual(parts(kept), [...common, ["grumpy", "content"]]);
  assert.deepEqual(effects(kept), [null, null, "take-hat", null, null]);
});

test("whenever the guest has the hat on, he plays something that shows it", () => {
  // The clawd theme hides every head piece in some animations (landCheer, party, the box ones).
  const theme = require("../themes/clawd/theme.json");
  const shown = (key) => {
    const file = theme.companionAnimations[key] && theme.companionAnimations[key].file;
    const anchor = file && theme.customization.accessories.files[file];
    return !!anchor && anchor.visibility !== "hidden";
  };
  for (const random of [() => 0.1, () => 0.9]) {
    const beats = resolveSkit(SKITS.hatHeist, { host: { personality: "balanced" }, guest: { personality: "balanced" }, random });
    let onHim = false;
    for (const b of beats) {
      if (b.effect === "take-hat") onHim = true;
      if (b.effect === "give-back") onHim = false;
      if (!onHim || !b.guest) continue;
      const keys = b.guest.walk ? ["walk" + b.guest.walk[0].toUpperCase() + b.guest.walk.slice(1)]
        : b.guest.key.endsWith("@") ? [facing(b.guest.key, "left"), facing(b.guest.key, "right")] : [b.guest.key];
      for (const key of keys) assert.ok(shown(key), `${key} hides the hat he just took`);
    }
  }
});

test("hatHeist is drawn only with a hat on the host's head and a level of 1 or more", () => {
  const rate = (opts, people = ["playful", "playful"], n = 400) => {
    let hit = 0;
    for (let seed = 1; seed <= n; seed++) {
      const ids = planVisit({
        host: { personality: people[0] }, guest: { personality: people[1] }, has: () => true, hour: 14,
        random: seeded(seed), ...opts,
      }).map((skit) => skit.id);
      if (ids.includes("hatHeist")) hit++;
    }
    return hit / n;
  };
  assert.equal(rate({ level: 0, hostHat: "wizard-hat" }), 0, "level 0");
  assert.equal(rate({ hostHat: "wizard-hat" }), 0, "no level given");
  assert.equal(rate({ level: 1, hostHat: null }), 0, "no hat");
  assert.equal(rate({ level: 3 }), 0, "no hat given");
  assert.ok(rate({ level: 1, hostHat: "wizard-hat" }) > 0.2);
  assert.ok(rate({ level: 2, hostHat: "party-hat" }, ["playful", "playful"]) > 1.5 * rate({ level: 2, hostHat: "party-hat" }, ["balanced", "balanced"]),
    "playful doubles it");
  assert.equal(rate({ level: 1, hostHat: "wizard-hat" }, ["playful", "playful"], 50) > 0, true);
  // Without its art it is never planned either.
  assert.equal(rate({ level: 1, hostHat: "wizard-hat", has: (key) => key !== "pounceLeft" }), 0);
});

test("a visit draws it with our hat and the friend's level, never while a hat is away", async () => {
  const drawn = async (opts, visits = 12) => {
    let count = 0;
    for (let seed = 1; seed <= visits; seed++) {
      const w = world({ skit: null, hostRandom: (id) => seeded(seed * 7 + id.charCodeAt(1)), personality: "playful", ...opts });
      const home = await wholeVisit(w);
      if (home.skits.includes("hatHeist")) count++;
    }
    return count;
  };
  assert.ok(await drawn({}) > 0, "level 1, with a hat");
  assert.equal(await drawn({ level: 0 }), 0, "level 0");
  assert.equal(await drawn({ own: { [A]: "beanie", [B]: "none" } }), 0, "no hat on the host");
});

// ── the hat changes heads in the visit ──

test("take-hat moves the host's hat onto the guest in the beat he shows it off; give-back undoes it in the next", async () => {
  const w = world({ hostRandom: GIVES_BACK });
  const a = w.nodes[A];
  const b = w.nodes[B];
  const home = await wholeVisit(w);
  const guest = b.guests[0];

  assert.deepEqual(heads(b), ["none", null], "bare, then his own hat again");
  assert.deepEqual(guest.hats.map((h) => h.id), ["wizard-hat", null]);
  // The same beat: the host searches bare-headed while the guest stands there in his hat.
  const took = b.heads[0].at;
  assert.equal(guest.hats[0].at, took);
  assert.equal(startOf(b.pet.plays, "searchMouse"), took);
  assert.equal(startOf(guest.acts, "content"), took);
  assert.ok(startOf(guest.acts, "pounceLeft") < took, "after the pounce");
  // Given back as the host calms down and the guest greets him.
  const gave = b.heads[1].at;
  assert.equal(guest.hats[1].at, gave);
  assert.equal(startOf(b.pet.plays, "content"), gave);
  assert.equal(guest.acts.find((act) => act.asked === "greet@" && act.at > took).at, gave);

  assert.deepEqual(home.skits, ["hello", "hatHeist"]);
  assert.equal(home.hat, null);
  assert.deepEqual(heads(a), [], "the traveler never wore anything else");
  assert.deepEqual([b.taken, a.taken], [[A], [B]], "one snatch, told once on each side");
  assert.deepEqual([b.loans, a.loans], [[], []]);
  assert.deepEqual(w.sent(A, "hat-back").concat(w.sent(B, "hat-back")), []);
  assert.equal(w.clock.count(A) + w.clock.count(B), 0, "no timer left");
});

test("40% of the time he goes home in it: worn 10 min at home, then hat-back, and each has his own", async () => {
  const w = world({ hostRandom: KEEPS_IT });
  const a = w.nodes[A];
  const b = w.nodes[B];
  const home = await wholeVisit(w);
  const guest = b.guests[0];

  assert.equal(home.hat, "wizard-hat");
  assert.deepEqual(guest.hats.map((h) => h.id), ["wizard-hat"], "he leaves in it");
  assert.deepEqual(guest.played().slice(-2), ["boxIn", "boxLift"]);
  assert.deepEqual(heads(b), ["none"]);
  assert.deepEqual(heads(a), ["wizard-hat"], "the traveler comes out of his box in it");
  assert.ok(a.heads[0].at < w.log.at(-1).at + 100, "as soon as he hears visit-home");
  assert.deepEqual([b.loans, a.loans], [[[A, "lent"]], [[B, "borrowed"]]]);
  assert.deepEqual([b.taken, a.taken], [[A], [B]]);

  const since = a.heads[0].at;
  await w.clock.advance(since + BORROW_MS - 1 - w.clock.mono());
  assert.deepEqual(w.sent(A, "hat-back"), [], "not before 10 min");
  assert.deepEqual([heads(a), heads(b)], [["wizard-hat"], ["none"]]);
  await w.clock.advance(1);
  assert.equal(w.sent(A, "hat-back").length, 1, "hat-back at 10 min");
  assert.deepEqual(heads(a), ["wizard-hat", null]);
  await w.clock.advance(LATENCY_MS);
  assert.deepEqual(heads(b), ["none", null], "the owner has his own again");
  assert.deepEqual(w.sent(B, "hat-back"), [], "hat-back is not answered");
  assert.equal(w.clock.count(A) + w.clock.count(B), 0, "no timer left");
});

test("prefs, saved looks and earned pieces stay byte for byte the same, and a restart forgets the hat", async (t) => {
  const prefs = require("../src/prefs");
  const { createSettingsController } = require("../src/settings-controller");
  const holiday = require("../src/holiday-accessory");
  const { getLook } = require("../src/pet-wardrobe");
  t.after(() => holiday.setHeadOverride(null));
  const theme = { _id: "clawd", _builtin: true, _capabilities: { accessories: true } };

  // One real side at a time: the override lives in the module, as in one app.
  for (const real of [B, A]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawd-hat-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const prefsPath = path.join(dir, "clawd-prefs.json");
    const mine = real === B ? "wizard-hat" : "beanie";
    fs.writeFileSync(prefsPath, JSON.stringify({
      version: prefs.CURRENT_VERSION,
      petAccessory: { clawd: mine, calico: "top-hat" },
      petWearables: { clawd: { eyes: "sunglasses" } },
      petOutfits: { clawd: [{ id: "o1", name: "Domingo", look: { head: mine, neck: "scarf" } }] },
      petWardrobeEarned: ["crown"],
      holidayAccessoryEnabled: { clawd: false },
    }));
    const controller = createSettingsController({ prefsPath });
    await controller.persist();
    const bytes = fs.readFileSync(prefsPath);
    const before = JSON.parse(JSON.stringify(controller.getSnapshot()));
    const commits = [];
    controller.subscribe(({ changes }) => commits.push(Object.keys(changes)));
    const shown = [];
    const runtime = holiday.createHolidayAccessoryRuntime({
      getSettingsSnapshot: () => controller.getSnapshot(),
      getActiveTheme: () => theme,
      sendToRenderer: (channel, candidate) => shown.push(candidate.payloads.head.id),
      onAccessoryChange: () => true,
      setTimeout: () => null,
      clearTimeout: () => {},
      logWarn: () => {},
    });
    runtime.refresh({ force: true });

    const w = world({ hostRandom: KEEPS_IT });
    // This side's pet: the real override and the real refresh, as main.js does.
    w.nodes[real].onHead = (value) => {
      holiday.setHeadOverride(value);
      runtime.refresh({ force: true });
    };
    const wornNow = () => holiday.getEffectivePetAccessoryIdForTheme({
      petAccessory: controller.get("petAccessory"), holidayAccessoryEnabled: controller.get("holidayAccessoryEnabled"), themeId: "clawd",
    });

    await wholeVisit(w);
    const away = real === B ? "none" : "wizard-hat";
    assert.equal(wornNow(), away, `${real}: the pet shows the loan`);
    assert.equal(shown.at(-1), away);
    assert.equal(holiday.getEffectivePetAccessoryIdForTheme({ petAccessory: controller.get("petAccessory"), themeId: "calico" }), "top-hat",
      "another theme keeps its own hat");
    assert.deepEqual(getLook(controller.getSnapshot(), "clawd"), { head: mine, eyes: "sunglasses" }, "the wardrobe still says his own");

    // A restart in the middle of it: a fresh app has nothing of the loan.
    const file = require.resolve("../src/holiday-accessory");
    const cached = require.cache[file];
    delete require.cache[file];
    try {
      const fresh = require("../src/holiday-accessory");
      assert.notEqual(fresh, holiday);
      const reloaded = prefs.load(prefsPath).snapshot;
      assert.equal(fresh.getEffectivePetAccessoryIdForTheme({ petAccessory: reloaded.petAccessory, themeId: "clawd" }), mine,
        `${real}: after a restart he wears his own`);
    } finally {
      require.cache[file] = cached;
    }

    await w.clock.advance(BORROW_MS + LATENCY_MS);
    assert.equal(wornNow(), mine, `${real}: his own again`);
    assert.equal(shown.at(-1), mine);
    assert.deepEqual(shown, [mine, away, mine]);

    await controller.persist();
    assert.deepEqual(commits, [], "nothing was committed");
    assert.ok(fs.readFileSync(prefsPath).equals(bytes), "the prefs file is byte for byte the same");
    const after = controller.getSnapshot();
    for (const key of ["petAccessory", "petOutfits", "petWardrobeEarned", "petWearables", "holidayAccessoryEnabled"]) {
      assert.deepEqual(after[key], before[key], key);
    }
    controller.dispose && controller.dispose();
  }
});

// ── every hat goes home (Review Focus 1) ──

test("a lost line: each one wears his own again at once, with nobody to tell", async () => {
  for (const who of ["both", "traveler", "host"]) {
    const w = world({ hostRandom: KEEPS_IT });
    const a = w.nodes[A];
    const b = w.nodes[B];
    await wholeVisit(w);
    w.cut(A, B);
    if (who !== "host") a.visits.friendOffline(B);
    if (who !== "traveler") b.visits.friendOffline(A);
    if (who !== "host") assert.deepEqual(heads(a), ["wizard-hat", null], who);
    if (who !== "traveler") assert.deepEqual(heads(b), ["none", null], who);
    await w.clock.advance(LEND_MS + MIN);
    assert.equal(a.head(), null, who);
    assert.equal(b.head(), null, who);
    assert.equal(w.clock.count(A) + w.clock.count(B), 0, `${who}: no timer left`);
  }
});

test("the owner waits 15 minutes at most, and a clock that jumped ends it on the next look", async () => {
  // A traveler whose hat-back never arrives (an old version, a line that drops it).
  const w = world({ hostRandom: KEEPS_IT });
  const a = w.nodes[A];
  const b = w.nodes[B];
  await wholeVisit(w);
  a.mute = true;
  const since = w.sent(B, "visit-home")[0].at; // lent as he went home
  await w.clock.advance(since + LEND_MS - 1 - w.clock.mono());
  assert.equal(b.head(), "none", "still bare just before 15 min");
  assert.equal(a.head(), null, "the traveler gave it back long ago (10 min)");
  await w.clock.advance(1);
  assert.equal(b.head(), null, "his own again at 15 min");
  assert.equal(w.clock.count(B), 0);

  // A PC that slept an hour with the hat away: both look at the wall clock.
  const v = world({ hostRandom: KEEPS_IT });
  await wholeVisit(v);
  assert.deepEqual([v.nodes[A].head(), v.nodes[B].head()], ["wizard-hat", "none"]);
  v.clock.jump(60 * MIN);
  await v.clock.advance(30_000);
  assert.deepEqual([v.nodes[A].head(), v.nodes[B].head()], [null, null]);

  // And one set back by an hour: no hat stays away longer for it.
  const u = world({ hostRandom: KEEPS_IT });
  await wholeVisit(u);
  u.clock.jump(-60 * MIN);
  await u.clock.advance(30_000);
  assert.deepEqual([u.nodes[A].head(), u.nodes[B].head()], [null, null]);
});

test("a new hat from the wardrobe while one is away calls the loan off on that side", async () => {
  // The host picks another hat: his new one shows and the friend takes the old one off.
  const w = world({ hostRandom: KEEPS_IT });
  await wholeVisit(w);
  const a = w.nodes[A];
  const b = w.nodes[B];
  b.visits.hatChanged(); // nothing changed for him: the loan goes on
  a.visits.hatChanged();
  assert.deepEqual([heads(a), heads(b)], [["wizard-hat"], ["none"]]);
  assert.deepEqual(w.sent(A, "hat-back").concat(w.sent(B, "hat-back")), []);
  b.own = "top-hat";
  b.visits.hatChanged();
  assert.deepEqual(heads(b), ["none", null]);
  assert.equal(b.shows(), "top-hat");
  await w.clock.advance(LATENCY_MS);
  assert.deepEqual(heads(a), ["wizard-hat", null], "hat-back takes it off the friend too");

  // The traveler picks his own hat: he takes the friend's off and gives it back.
  const v = world({ hostRandom: KEEPS_IT });
  await wholeVisit(v);
  v.nodes[A].own = "none";
  v.nodes[A].visits.hatChanged();
  assert.deepEqual(heads(v.nodes[A]), ["wizard-hat", null]);
  assert.equal(v.sent(A, "hat-back").length, 1);
  await v.clock.advance(LATENCY_MS);
  assert.deepEqual(heads(v.nodes[B]), ["none", null]);
  assert.equal(v.clock.count(A) + v.clock.count(B), 0);

  // In the visit itself: his hat is back on his head at once, and stays there.
  const u = world({ hostRandom: KEEPS_IT });
  const host = u.nodes[B];
  assert.deepEqual(u.nodes[A].visits.go(B), { ok: true });
  assert.ok(await until(u, () => host.heads.length === 1));
  host.own = "party-hat";
  host.visits.hatChanged();
  assert.deepEqual(heads(host), ["none", null]);
  assert.deepEqual(host.guests[0].hats.map((h) => h.id), ["wizard-hat", null]);
  assert.ok(await until(u, () => idle(u.nodes[A]) && idle(host)));
  assert.equal(u.sent(B, "visit-home")[0].hat, null, "he goes home without it");
  assert.deepEqual(heads(host), ["none", null]);
  assert.deepEqual(heads(u.nodes[A]), []);
});

test("a visit cut short leaves no hat behind", async () => {
  for (const how of ["send-home", "recall", "offline"]) {
    const w = world({ hostRandom: KEEPS_IT });
    const a = w.nodes[A];
    const b = w.nodes[B];
    assert.deepEqual(a.visits.go(B), { ok: true });
    // He has the hat and walks off with it, the skit not over yet.
    assert.ok(await until(w, () => b.heads.length === 1));
    await w.clock.advance(4000);
    if (how === "send-home") b.visits.sendGuestHome();
    else if (how === "recall") a.visits.recall();
    else {
      w.cut(A, B);
      a.visits.friendOffline(B);
      b.visits.friendOffline(A);
    }
    assert.ok(await until(w, () => idle(a) && idle(b)), how);
    assert.deepEqual(heads(b), ["none", null], `${how}: the host has his own`);
    assert.deepEqual(heads(a), [], `${how}: the traveler never wore it`);
    assert.equal(b.guests[0].hats.at(-1).id, null, `${how}: taken off before he leaves`);
    const home = w.sent(B, "visit-home")[0];
    if (home) assert.equal(home.hat, null, how);
    assert.equal(w.clock.count(A) + w.clock.count(B), 0, how);
  }
});

test("a visit that ends after the hat was his to keep, but cut short: still no hat leaves", async () => {
  const w = world({ hostRandom: KEEPS_IT });
  const b = w.nodes[B];
  assert.deepEqual(w.nodes[A].visits.go(B), { ok: true });
  // The last beat of hatHeist is over: he is climbing into his box, in the hat.
  assert.ok(await until(w, () => b.guests.length === 1 && b.guests[0].played().includes("boxIn"), { step: 10 }));
  b.visits.sendGuestHome();
  assert.ok(await until(w, () => idle(w.nodes[A]) && idle(b)));
  assert.equal(w.sent(B, "visit-home")[0].hat, null);
  assert.deepEqual(heads(b), ["none", null]);
});

// ── what the traveler accepts ──

test("a hat the traveler's catalogue does not know is ignored", async () => {
  for (const hat of ["space-helmet", "../../etc/passwd", "constructor", 42, "", null, { id: "crown" }]) {
    assert.equal(parseMessage({ t: "visit-home", visitId: "abc", skits: [], hat }).hat, null, `${String(hat)} never gets past the line`);
  }
  // "none" is in the catalogue (no hat): it gets past the line, and is no hat to wear.
  for (const hat of ["space-helmet", "none", "__proto__", 42, { id: "crown" }]) {
    const w = world({ manual: [B] });
    const a = w.nodes[A];
    assert.deepEqual(a.visits.go(B), { ok: true });
    const visitId = w.sent(A, "visit-ask")[0].visitId;
    w.say(B, A, { t: "visit-yes", visitId });
    assert.ok(await until(w, () => w.sent(A, "visit-start").length === 1));
    w.say(B, A, { t: "visit-home", visitId, skits: ["hello"], hat });
    assert.ok(await until(w, () => idle(a)));
    assert.deepEqual(heads(a), [], String(hat));
    assert.deepEqual(a.loans, []);
    assert.deepEqual(w.sent(A, "hat-back"), [], `${String(hat)}: no hat, nothing to give back`);
  }
});

test("a hat on a visit-home without hatHeist in its skits is not worn: it goes straight back", async () => {
  // A friend's build that sends a hat it never snatched in a skit: our Clawd
  // never comes home in it, and its owner gets it back at once.
  const w = world({ manual: [B] });
  const a = w.nodes[A];
  assert.deepEqual(a.visits.go(B), { ok: true });
  const visitId = w.sent(A, "visit-ask")[0].visitId;
  w.say(B, A, { t: "visit-yes", visitId });
  assert.ok(await until(w, () => w.sent(A, "visit-start").length === 1));
  w.say(B, A, { t: "visit-home", visitId, skits: ["hello", "coffee"], hat: "crown" });
  assert.ok(await until(w, () => idle(a)));
  assert.deepEqual(heads(a), [], "he comes home in his own hat");
  assert.deepEqual(a.loans, [], "no bubble about a borrowed hat");
  assert.deepEqual(a.taken, []);
  assert.equal(w.sent(A, "hat-back").length, 1, "the owner hears hat-back at once");
});

test("a hat on a visit-home we are not waiting for goes straight back", async () => {
  const w = world({ manual: [B] });
  const a = w.nodes[A];
  w.say(B, A, { t: "visit-home", visitId: "old-visit", skits: ["hello", "hatHeist"], hat: "crown" });
  await w.clock.advance(100);
  assert.deepEqual(heads(a), []);
  assert.deepEqual(a.taken, [], "no trip of ours: no snatch counted");
  assert.equal(w.sent(A, "hat-back").length, 1);
});

test("a visit-home before the trip started (still asking, or climbing in) puts no hat on him and counts nothing", async () => {
  // A friend that answers our ask with visit-home and a hat, with no yes and
  // no visit: the hat goes straight back, and no snatch, loan or bubble.
  for (const when of ["asking", "leaving"]) {
    const w = world({ manual: [B] });
    const a = w.nodes[A];
    assert.deepEqual(a.visits.go(B), { ok: true });
    const visitId = w.sent(A, "visit-ask")[0].visitId;
    if (when === "leaving") {
      w.say(B, A, { t: "visit-yes", visitId }); // he climbs into the box: no visit-start yet
      assert.equal(a.visits.state().away.phase, "leaving");
    }
    w.say(B, A, { t: "visit-home", visitId, skits: ["hello", "hatHeist"], hat: "crown" });
    await w.clock.advance(100);
    assert.deepEqual(heads(a), [], `${when}: his own hat`);
    assert.deepEqual([a.taken, a.loans], [[], []], `${when}: no hat moment, no bubble`);
    assert.equal(w.sent(A, "hat-back").length, 1, `${when}: the hat goes straight back`);
  }
});

test("no hats without setHead: the skit plays, nothing changes heads, and a hat sent along goes back", async () => {
  const w = world({ hats: false, hostRandom: KEEPS_IT });
  const home = await wholeVisit(w);
  assert.deepEqual(w.nodes[B].guests[0].hats, []);
  assert.deepEqual(home.skits, ["hello"], "nothing was snatched");
  assert.equal(home.hat, null);
  assert.deepEqual([w.nodes[A].taken, w.nodes[B].taken], [[], []]);

  // A traveler that cannot wear it: his owner has it back right away.
  const v = world({ hats: [B], hostRandom: KEEPS_IT });
  assert.equal((await wholeVisit(v)).hat, "wizard-hat");
  assert.equal(v.sent(A, "hat-back").length, 1);
  await v.clock.advance(LATENCY_MS);
  assert.deepEqual(heads(v.nodes[B]), ["none", null]);
  assert.deepEqual(v.nodes[A].loans, []);
  assert.equal(v.clock.count(A) + v.clock.count(B), 0);
});

test("a host whose hat is away (or who wears a friend's) has nothing to snatch", async () => {
  // B lent his hat to A; A, still in it, comes again with hatHeist forced: nothing moves.
  const w = world({ hostRandom: KEEPS_IT });
  await wholeVisit(w);
  const b = w.nodes[B];
  const home = await wholeVisit(w);
  assert.deepEqual(home.skits, ["hello"], "nothing was snatched");
  assert.equal(home.hat, null);
  assert.deepEqual(b.guests[1].hats, []);
  assert.deepEqual(heads(b), ["none"], "still bare: his hat is at A's");
  assert.deepEqual(b.taken, [A]);

  // A went home in C's hat; then B visits A: A wears C's, he has nothing of his own to lose.
  const v = world({ ids: [A, B, C], hostRandom: () => () => KEEPS_IT });
  await wholeVisit(v, A, C);
  assert.equal(v.nodes[A].head(), "top-hat");
  const second = await wholeVisit(v, B, A);
  assert.deepEqual(v.nodes[A].guests[0].hats, []);
  assert.deepEqual(heads(v.nodes[A]), ["top-hat"], "still C's hat, untouched");
  assert.deepEqual(second.skits, ["hello"]);
  assert.deepEqual(v.nodes[A].taken, [C], "only the snatch he was in");
});

test("coming home in a second friend's hat gives the first one back", () => {
  const clock = fakeClock();
  const set = [];
  const sent = [];
  const loans = createHatLoans({
    setHead: (value) => set.push(value), send: (id, message) => { sent.push([id, message.t]); return true; },
    timers: clock.timersFor("loans"), now: clock.now,
  });
  assert.equal(loans.bringHome(B, "crown"), true);
  assert.equal(loans.bringHome(C, "halo"), true);
  assert.deepEqual(set, ["crown", "halo"]);
  assert.deepEqual(sent, [[B, "hat-back"]]);
  assert.deepEqual(loans.state(), { lent: null, borrowed: { friendId: C, hat: "halo" } });
  assert.equal(loans.bringHome(C, "nope"), false);
  assert.equal(loans.bringHome(C, "none"), false);
  loans.lend(A);
  assert.deepEqual(set.at(-1), "halo", "a borrowed hat shows over a bare head");
  loans.receive(C, { t: "hat-back" });
  assert.deepEqual(set.at(-1), "none", "C's hat gone: bare while ours is at A's");
  loans.friendOffline(A);
  assert.equal(set.at(-1), null);
  assert.deepEqual(loans.state(), { lent: null, borrowed: null });
  assert.equal(clock.count("loans"), 0);
  loans.lend(A);
  loans.dispose();
  assert.equal(set.at(-1), null, "dispose puts every hat back");
  assert.deepEqual(sent.at(-1), [A, "hat-back"]);
  assert.equal(clock.count("loans"), 0);
});

test("dispose() mid-loan puts each hat back and tells the friend", async () => {
  const w = world({ hostRandom: KEEPS_IT });
  await wholeVisit(w);
  w.nodes[A].visits.dispose();
  assert.equal(w.nodes[A].head(), null);
  assert.equal(w.sent(A, "hat-back").length, 1);
  await w.clock.advance(LATENCY_MS);
  assert.equal(w.nodes[B].head(), null, "the friend heard it before the line closed");
  w.nodes[B].visits.dispose();
  assert.equal(w.clock.count(A) + w.clock.count(B), 0);
});
