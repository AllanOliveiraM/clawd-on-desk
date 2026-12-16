"use strict";

// A visit (Clawd Amigos phase B, spec 6.3): a Clawd goes to a friend's screen
// inside a cardboard box. Two state machines in one module, one for each end
// of the trip:
//
//   traveler  home -> asking -> leaving -> away -> returning -> home
//   host      free -> expecting -> playing -> leaving -> free
//
// The host's PC stages the whole visit: the guest window, the skits, both
// Clawds' parts. The traveler's PC only climbs into the box, waits with the
// closed box in his place, and climbs back out when the visit is over. The
// messages of a whole visit, in order (spec 5.4):
//
//   traveler -> host   visit-ask { visitId, mode: "box" }
//   host -> traveler   visit-yes { visitId }   (or visit-no { reason })
//   traveler -> host   visit-start { visitId } (the box closed over him)
//   host -> traveler   visit-home { visitId, skits, hat }  (the guest window is gone)
//
// Ending early: visit-cancel (either side, before visit-start) and
// visit-recall (the traveler, after it). Either one makes the host's guest
// climb into his box and float away at once; visit-home follows as usual.
//
// A friend whose ask came to nothing before visit-start is answered busy for
// the next 30 s, and no friend is heard more than 6 times in 10 minutes
// (ASK_REST_MS, ASKS_PER_WINDOW): those answers hold and open nothing.
//
// Thrown (phase C, spec 7): with gravity on, a strong throw at an outer edge
// of the screen asks as he leaves the hand (visit-ask mode "thrown"), and
// the wall decides. A yes already in: he goes through, the closed box takes
// his place at home (no boxIn) and visit-start carries his flight
// { side, vx, vy, y }; the host's guest flies in from the other edge at the
// same height instead of the box dropping. No yes yet: visit-cancel, and he
// bounces as always (a late yes gets visit-cancel too). A thrown ask that
// comes to nothing is never a refusal: he just bounced.
//
// createVisits({ send, isOnline, getFriend, pet, openGuest, canHost,
//   canTravel, timers, now, random, onChange, onRefused, onVisited, selfId,
//   personality, hasArt, skit })
//
//   send(friendId, message) -> boolean (false: not delivered).
//   isOnline(friendId) -> boolean.
//   getFriend(friendId) -> { name, look, personality, visits, level } | null;
//     level: our friendship level with him (0-3), for the skits he may play.
//   pet: { playSocial, stopSocial, setSocial, startAway, endAway }, the
//     companion runtime (its contract is above playSocial there).
//   openGuest({ friendId, onSendHome, onLost }) -> a guest window
//     (src/friends/guest-window.js) built with these two callbacks.
//   canHost() -> true, "off" (visits switched off) or anything else (busy:
//     the host never says why). Asked for every visit-ask and visit-start,
//     and every WATCH_MS while a guest is here: anything but true then sends
//     him home (work always wins). So it must not depend on the visit itself.
//   canTravel(mode) -> boolean, asked by go() ("box") and again when the yes
//     arrives; by throwTo() and again at the wall ("thrown"), while he is
//     still in the air.
//   timers { setTimeout, clearTimeout }, now() (wall clock, ms), random()
//     in [0, 1): the visit id, the skits and their roles.
//   onChange(): state() may have changed.
//   onRefused(friendId, reason): our ask came to nothing after go() said
//     ok, once per ask: the friend answered visit-no ("busy" or "off"), or
//     nobody answered within ASK_MS ("timeout"). Taking the ask back, a
//     crossed ask that gives way, or the friend going offline are no refusal.
//   onVisited(friendId): a visit that really happened (the box closed over
//     the traveler) is over, on either side, once per visit. dispose() is
//     not a visit over: nothing is told then.
//   selfId: our own friend id (or a function giving it). Two Clawds asking
//     each other at once: the ask of the lower id goes ahead. Without it
//     both asks are refused, and nobody vanishes.
//   personality() -> our own personality; hasArt(key) -> boolean, the
//     host's theme has that animation (the guest is drawn with it too).
//   skit: the id of a skit every visit here plays right after hello, in
//     place of the drawn ones (CLAWD_FRIENDS_SKIT, outside the packaged app,
//     to look at one skit). An unknown id is ignored.
//
// -> { go(friendId): { ok, reason? },
//      throwTo(friendId, { flight, side, speed, etaMs }),
//      wallHit({ flight, side, vx, vy, y }), withdrawThrow(flight?), recall(),
//      sendGuestHome(), receive(friendId, message), friendOffline(friendId),
//      state(), dispose() }
//
//   go() reasons: "busy" (a visit already under way, either side), "unknown",
//     "offline", "no-visits" (he does not take them), "cannot" (canTravel),
//     "off" (disposed).
//   throwTo(): the same, plus "slow" (under THROW_MIN_SPEED sideways) and
//     "side". flight is gravity's id for this flight, side the wall he flies
//     at, etaMs when he gets there: past twice that and a second the ask is
//     taken back. Before any check, a thrown ask still waiting for its wall
//     is taken back: that flight is over, whatever this one turns out to be.
//   wallHit(): he reached the wall (y: 0 at the top, 1 on the floor). true
//     only for the wall of the flight that asked, and only when the friend
//     already said yes: he leaves through it.
//   withdrawThrow(flight): that flight is over without leaving (caught,
//     landed, replaced): its ask is taken back with visit-cancel. With no
//     flight, whichever thrown ask is waiting. True when there was one.
//   recall(): come home now (a click on the box, "Call back"): visit-recall,
//     then out of the box at home. Before the box closed it takes the ask
//     back (visit-cancel). True when it did something.
//   sendGuestHome(): the host's guest leaves now (his menu, "Send home").
//   receive(friendId, message): the visit-* messages, as parseMessage
//     (src/friends/friends-protocol.js) gives them; anything else is ignored.
//   state() -> { away: { friendId, phase } | null,
//     guest: { friendId, phase, onScreen } | null }: onScreen once his
//     window has opened (expected, or with his window still opening, he is
//     under way but nobody is on screen yet).
//   dispose(): ends whatever is under way at once, telling the friend
//     (visit-cancel, visit-recall or visit-home), and leaves no timer.

const { SKITS, planVisit, resolveSkit } = require("./friends-skits");
const { facing } = require("./guest-window");

// No answer to an ask, or no visit-start after a yes: give up.
const ASK_MS = 10_000;
const EXPECT_MS = 10_000;
// Skits on the host: checked before each one, never in the middle.
const SCENES_MAX_MS = 120_000;
// From visit-start, a host never keeps a guest longer: the skits (120 s, plus
// the last one) and the boxes fit well inside, and it ends before the
// traveler's own 240 s in the box (AWAY_MAX_MS in src/companion-scenes.js).
const HOST_MAX_MS = 200_000;
// From the yes, the traveler's runtime comes out of the box on its own after
// 240 s of boxAway (plus boxIn and boxOut); past this only a clock that
// jumped, or a lost callback, can have kept him.
const TRAVELER_MAX_MS = 270_000;
// Out of the box (boxIn may still finish, then boxOut): this is plenty.
const RETURN_MAX_MS = 10_000;
// The guest's way out: the quick one cuts what he is doing (guest-window
// takes at most 3.9 s); the normal one is boxIn and boxLift.
const QUICK_LEAVE_MS = 4_000;
const LEAVE_MAX_MS = 10_000;
// How often a visit under way checks the clock and canHost().
const WATCH_MS = 500;
// A clock set back by more than this is a jump too.
const CLOCK_BACK_MS = 2_000;
// A friend's asks, each friend on his own: after an ask of his that never
// reached visit-start (taken back, run out, the line lost), his next ones are
// answered busy for ASK_REST_MS; and no more than ASKS_PER_WINDOW are heard
// in ASK_WINDOW_MS. Those answers hold nothing and open nothing, so a client
// that asks and cancels in a loop cannot keep the host's pet from its sleep,
// its roam and its own visits.
const ASK_REST_MS = 30_000;
const ASK_WINDOW_MS = 600_000;
const ASKS_PER_WINDOW = 6;
const MAX_SKITS = 8;
// A throw goes to a friend from this sideways speed (px/s) up.
const THROW_MIN_SPEED = 900;
// A thrown ask waits for its wall twice the time it should take, plus this.
const THROW_LATE_MS = 1000;
// The flight a thrown visit-start carries, as the protocol checks it.
const THROW_MAX_SPEED = 10_000;
const VISIT_ID_RE = /^[a-z0-9-]{1,32}$/;
const ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
const ID_LENGTH = 12;

// Whom a throw goes to when several friends could catch him: the most
// friendship points, then the latest visit, then the first online.
// friends: [{ id, points, lastVisitAt }] in online order -> an id or null.
function pickThrowTarget(friends) {
  if (!Array.isArray(friends)) return null;
  const num = (value, none) => (typeof value === "number" && Number.isFinite(value) ? value : none);
  let best = null;
  for (const friend of friends) {
    if (!friend || typeof friend.id !== "string" || !friend.id) continue;
    const next = { id: friend.id, points: num(friend.points, 0), last: num(friend.lastVisitAt, -Infinity) };
    if (!best || next.points > best.points || (next.points === best.points && next.last > best.last)) best = next;
  }
  return best ? best.id : null;
}

// Gravity's id of a flight, or null.
const flightOf = (value) => (Number.isSafeInteger(value) ? value : null);

// A flight as visit-start carries it: { side, vx, vy, y }, or null.
function flyOf(value) {
  if (!value || typeof value !== "object") return null;
  const { side, vx, vy, y } = value;
  if (side !== "left" && side !== "right") return null;
  if (![vx, vy, y].every(Number.isFinite)) return null;
  if (Math.abs(vx) > THROW_MAX_SPEED || Math.abs(vy) > THROW_MAX_SPEED || y < 0 || y > 1) return null;
  return { side, vx, vy, y };
}

function createVisits({
  send,
  isOnline = () => true,
  getFriend = () => null,
  pet,
  openGuest,
  canHost = () => false,
  canTravel = () => false,
  timers,
  now = Date.now,
  random,
  onChange = () => {},
  onRefused = () => {},
  onVisited = () => {},
  selfId = null,
  personality = () => "balanced",
  hasArt = () => true,
  skit = null,
} = {}) {
  const onlySkit = typeof skit === "string" && skit !== "hello" && Object.hasOwn(SKITS, skit) ? SKITS[skit] : null;
  // The traveler's side: { friendId, visitId, mode, phase, started, timer,
  // leftAt, returnedAt }; thrown also { flight, side, yes, fly, boxing }.
  let trip = null;
  let host = null; // the host's side: see onAsk
  let disposed = false;
  let watchTimer = null;
  const askLog = new Map(); // friend id -> { heard: [when], restSince: when | null }

  // ── small helpers ──

  function warn(what, err) {
    console.warn(`Clawd friends: a visit ${what}:`, err && err.message ? err.message : err);
  }

  function later(fn, ms) {
    return timers.setTimeout(fn, ms);
  }

  function cancel(handle) {
    if (handle !== null && handle !== undefined) timers.clearTimeout(handle);
    return null;
  }

  function tell(friendId, message) {
    try {
      return send(friendId, message) === true;
    } catch (err) {
      warn(`could not send ${message.t}`, err);
      return false;
    }
  }

  function changed() {
    try {
      onChange();
    } catch (err) {
      warn("could not report a change", err);
    }
  }

  // After the trip is over: whatever the report does, the visit is done.
  function refused(friendId, reason) {
    try {
      onRefused(friendId, reason);
    } catch (err) {
      warn("could not report a refusal", err);
    }
  }

  function visited(friendId) {
    try {
      onVisited(friendId);
    } catch (err) {
      warn("could not report a visit", err);
    }
  }

  function valueOf(fn) {
    try {
      return fn();
    } catch {
      return undefined;
    }
  }

  const yes = (fn) => valueOf(fn) === true;

  function petDoes(what, ...args) {
    try {
      return pet[what](...args);
    } catch (err) {
      warn(`could not ${what}`, err);
      return undefined;
    }
  }

  function friendOf(friendId) {
    const friend = valueOf(() => getFriend(friendId));
    return friend && typeof friend === "object" ? friend : null;
  }

  function ownId() {
    const value = typeof selfId === "function" ? valueOf(selfId) : selfId;
    return typeof value === "string" && value ? value : null;
  }

  function newVisitId() {
    let id = "";
    for (let i = 0; i < ID_LENGTH; i++) {
      const roll = Number(random());
      const index = Number.isFinite(roll) ? Math.floor(roll * ID_CHARS.length) : 0;
      id += ID_CHARS[Math.min(ID_CHARS.length - 1, Math.max(0, index))];
    }
    return id;
  }

  // true, "off" or "busy".
  function hostAnswer() {
    const can = valueOf(canHost);
    if (can === true) return true;
    return can === "off" ? "off" : "busy";
  }

  const fail = (reason) => ({ ok: false, reason });
  const ran = (since, at, max) => at - since > max || at < since - CLOCK_BACK_MS;
  // A guest window promise that never rejects: true or false.
  function settled(fn) {
    try {
      return Promise.resolve(fn()).then((ok) => ok === true, () => false);
    } catch {
      return Promise.resolve(false);
    }
  }

  // ── the watch: the clock, and work on the host's PC ──

  function watched() {
    return !disposed && ((trip && trip.phase !== "asking") || (host && host.phase !== "expecting"));
  }

  function watchSoon() {
    if (watchTimer === null && watched()) watchTimer = later(watch, WATCH_MS);
  }

  function unwatchIfIdle() {
    if (!watched()) watchTimer = cancel(watchTimer);
  }

  function watch() {
    watchTimer = null;
    if (disposed) return;
    const at = now();
    const t = trip;
    if (t && t.phase === "returning" && ran(t.returnedAt, at, RETURN_MAX_MS)) endTrip(t);
    else if (t && (t.phase === "leaving" || t.phase === "away") && ran(t.leftAt, at, TRAVELER_MAX_MS)) comeHome(t, true);
    const v = host;
    if (v && (v.phase === "playing" || v.phase === "leaving")) {
      if (ran(v.startedAt, at, HOST_MAX_MS) || hostAnswer() !== true) interrupt(v);
    }
    watchSoon();
  }

  // ── the traveler ──

  function go(friendId) {
    if (disposed) return fail("off");
    if (trip || host) return fail("busy");
    if (typeof friendId !== "string" || !friendId) return fail("unknown");
    const friend = friendOf(friendId);
    if (!friend) return fail("unknown");
    if (!yes(() => isOnline(friendId))) return fail("offline");
    if (friend.visits === false) return fail("no-visits");
    if (!yes(() => canTravel("box"))) return fail("cannot");
    const t = {
      friendId, visitId: newVisitId(), mode: "box", phase: "asking", started: false, timer: null, leftAt: null, returnedAt: null,
    };
    trip = t;
    t.timer = later(() => {
      t.timer = null;
      if (trip !== t || t.phase !== "asking") return;
      tell(friendId, { t: "visit-cancel", visitId: t.visitId });
      endTrip(t);
      refused(friendId, "timeout");
    }, ASK_MS);
    if (!tell(friendId, { t: "visit-ask", visitId: t.visitId, mode: "box" })) {
      endTrip(t);
      return fail("offline");
    }
    changed();
    return { ok: true };
  }

  function endTrip(t) {
    if (trip !== t) return;
    trip = null;
    t.timer = cancel(t.timer);
    unwatchIfIdle();
    changed();
    if (t.started) visited(t.friendId);
  }

  // ── thrown (phase C) ──

  // A thrown ask still waiting for its wall, of `flight` (any when absent).
  function withdrawThrow(flight) {
    const t = trip;
    if (disposed || !t || t.mode !== "thrown" || t.phase !== "asking") return false;
    if (flight !== undefined && flightOf(flight) !== t.flight) return false;
    tell(t.friendId, { t: "visit-cancel", visitId: t.visitId });
    endTrip(t);
    return true;
  }

  function throwTo(friendId, { flight, side, speed, etaMs } = {}) {
    if (disposed) return fail("off");
    // A new release: the flight of any ask still waiting is over.
    withdrawThrow();
    if (side !== "left" && side !== "right") return fail("side");
    if (!(Number(speed) >= THROW_MIN_SPEED)) return fail("slow");
    if (trip || host) return fail("busy");
    if (typeof friendId !== "string" || !friendId) return fail("unknown");
    const friend = friendOf(friendId);
    if (!friend) return fail("unknown");
    if (!yes(() => isOnline(friendId))) return fail("offline");
    if (friend.visits === false) return fail("no-visits");
    if (!yes(() => canTravel("thrown"))) return fail("cannot");
    const t = {
      friendId, visitId: newVisitId(), mode: "thrown", phase: "asking", started: false, timer: null, leftAt: null,
      returnedAt: null, flight: flightOf(flight), side, yes: false, fly: null, boxing: false,
    };
    trip = t;
    const eta = Number.isFinite(etaMs) && etaMs >= 0 ? etaMs : ASK_MS;
    // No wall by then: he was caught, or landed. Nothing to tell anyone here.
    t.timer = later(() => {
      t.timer = null;
      if (trip !== t || t.phase !== "asking") return;
      tell(friendId, { t: "visit-cancel", visitId: t.visitId });
      endTrip(t);
    }, Math.min(ASK_MS, 2 * eta + THROW_LATE_MS));
    if (!tell(friendId, { t: "visit-ask", visitId: t.visitId, mode: "thrown" })) {
      endTrip(t);
      return fail("offline");
    }
    changed();
    return { ok: true };
  }

  function wallHit(info) {
    const t = trip;
    if (disposed || !t || t.mode !== "thrown" || t.phase !== "asking") return false;
    t.timer = cancel(t.timer);
    const fly = flyOf(info);
    const sameFlight = !!info && typeof info === "object" && flightOf(info.flight) === t.flight;
    if (!t.yes || !fly || !sameFlight || fly.side !== t.side || !yes(() => canTravel("thrown"))) {
      // Too late, or not the wall of the flight that asked: he bounces as
      // always, and the friend stops waiting (a yes still on its way gets
      // visit-cancel too).
      tell(t.friendId, { t: "visit-cancel", visitId: t.visitId });
      endTrip(t);
      return false;
    }
    t.phase = "leaving";
    t.leftAt = now();
    t.fly = fly;
    t.boxing = true;
    changed();
    // The flight ends right after this answer; then the closed box takes his
    // place (thrown: no boxIn, he is already gone).
    t.timer = later(() => {
      t.timer = null;
      t.boxing = false;
      boxUp(t);
    }, 0);
    watchSoon();
    return true;
  }

  function boxUp(t) {
    if (trip !== t || t.phase !== "leaving") return;
    const started = petDoes("startAway", {
      thrown: true,
      onAway: () => tripAway(t),
      onEnded: (reason) => tripEnded(t, reason),
    }) === true;
    if (trip !== t || started) return;
    tell(t.friendId, { t: "visit-cancel", visitId: t.visitId });
    endTrip(t);
  }

  // Out of the box, at home: boxIn finishes first if he is still climbing in.
  // `tellHost`: the friend does not know yet (a recall, a jumped clock).
  function comeHome(t, tellHost) {
    if (trip !== t || (t.phase !== "leaving" && t.phase !== "away")) return;
    if (tellHost) tell(t.friendId, { t: t.started ? "visit-recall" : "visit-cancel", visitId: t.visitId });
    t.timer = cancel(t.timer);
    // Thrown, between the wall and the box: there is no box to climb out of.
    if (t.boxing) {
      endTrip(t);
      return;
    }
    t.phase = "returning";
    t.returnedAt = now();
    changed();
    // The runtime may end the trip right here (onEnded) when he cannot climb out.
    petDoes("endAway");
    if (trip === t) watchSoon();
  }

  function onYes(friendId, visitId) {
    const t = trip;
    if (!t || t.friendId !== friendId || t.visitId !== visitId) {
      // A yes to an ask we no longer make (it ran out, was taken back or gave
      // way to a crossed one): the host can stop waiting.
      tell(friendId, { t: "visit-cancel", visitId });
      return;
    }
    if (t.phase !== "asking") return;
    if (t.mode === "thrown") {
      // The wall decides (wallHit); the ask's own timer still runs.
      t.yes = true;
      return;
    }
    t.timer = cancel(t.timer);
    if (!yes(() => canTravel("box"))) {
      tell(friendId, { t: "visit-cancel", visitId });
      endTrip(t);
      return;
    }
    // The state first: onAway, and onEnded for a refused send, may come
    // before startAway returns.
    t.phase = "leaving";
    t.leftAt = now();
    changed();
    const started = petDoes("startAway", {
      thrown: false,
      onAway: () => tripAway(t),
      onEnded: (reason) => tripEnded(t, reason),
    }) === true;
    if (trip !== t) return;
    if (!started) {
      tell(friendId, { t: "visit-cancel", visitId });
      endTrip(t);
      return;
    }
    watchSoon();
  }

  // The box closed over him: he is away, and the friend may open the window.
  function tripAway(t) {
    if (trip !== t || t.phase !== "leaving") return;
    t.phase = "away";
    t.started = true;
    changed();
    const start = { t: "visit-start", visitId: t.visitId };
    if (t.fly) start.fly = { ...t.fly };
    if (tell(t.friendId, start)) return;
    // Nobody to tell: out again, once the runtime is done starting this part.
    t.timer = later(() => {
      t.timer = null;
      comeHome(t, false);
    }, 0);
  }

  // The runtime's word that he is home: "home" (we asked), "timeout" (240 s
  // in the box: nothing more to say) or "called" (work, a permission, a click
  // took his screen: the host lets the guest go).
  function tripEnded(t, reason) {
    if (trip !== t) return;
    if (reason === "called" && (t.phase === "leaving" || t.phase === "away")) {
      tell(t.friendId, { t: t.started ? "visit-recall" : "visit-cancel", visitId: t.visitId });
    }
    endTrip(t);
  }

  function recall() {
    const t = trip;
    if (disposed || !t) return false;
    if (t.phase === "asking") {
      tell(t.friendId, { t: "visit-cancel", visitId: t.visitId });
      endTrip(t);
      return true;
    }
    if (t.phase !== "leaving" && t.phase !== "away") return false;
    comeHome(t, true);
    return true;
  }

  // ── the host ──

  // Whether this ask of the friend's is heard at all (ASK_REST_MS,
  // ASKS_PER_WINDOW); one that is counts towards the window.
  function askHeard(friendId) {
    const at = now();
    const entry = askLog.get(friendId) || { heard: [], restSince: null };
    if (entry.restSince !== null && ran(entry.restSince, at, ASK_REST_MS)) entry.restSince = null;
    entry.heard = entry.heard.filter((since) => !ran(since, at, ASK_WINDOW_MS));
    const heard = entry.restSince === null && entry.heard.length < ASKS_PER_WINDOW;
    if (heard) entry.heard.push(at);
    if (entry.restSince === null && !entry.heard.length) askLog.delete(friendId);
    else askLog.set(friendId, entry);
    return heard;
  }

  // The friend's ask came to nothing before visit-start: he waits a while.
  function restAsks(friendId) {
    const entry = askLog.get(friendId) || { heard: [], restSince: null };
    entry.restSince = now();
    askLog.set(friendId, entry);
  }

  function onAsk(friendId, visitId, mode) {
    const no = (reason) => tell(friendId, { t: "visit-no", visitId, reason });
    if (!askHeard(friendId)) {
      no("busy");
      return;
    }
    const t = trip;
    if (t && t.phase === "asking" && t.friendId === friendId) {
      // Both asked at once: the ask of the lower id goes ahead.
      const own = ownId();
      if (!own || own < friendId) {
        no("busy");
        return;
      }
      endTrip(t); // ours gives way: the friend answers it busy
    }
    if (trip || host || !friendOf(friendId)) {
      no("busy");
      return;
    }
    const answer = hostAnswer();
    if (answer !== true) {
      no(answer);
      return;
    }
    const v = {
      friendId, visitId, mode, fly: null, phase: "expecting", started: false, timer: null, guard: null, quick: false,
      startedAt: null, guest: null, onScreen: false, people: null, plan: [], skitIndex: 0, scenesAt: null, skits: [],
      beats: [], beatIndex: 0, beat: 0, hostPart: null,
    };
    host = v;
    petDoes("setSocial", true);
    v.timer = later(() => {
      v.timer = null;
      if (host !== v || v.phase !== "expecting") return;
      tell(friendId, { t: "visit-cancel", visitId });
      endHost(v);
    }, EXPECT_MS);
    if (!tell(friendId, { t: "visit-yes", visitId })) {
      endHost(v);
      return;
    }
    changed();
  }

  function onStart(friendId, visitId, flight) {
    const v = host;
    if (!v || v.friendId !== friendId || v.visitId !== visitId) {
      // A traveler nobody here waits for (we gave up, or started over): back
      // out of his box at home.
      tell(friendId, { t: "visit-home", visitId, skits: [], hat: null });
      return;
    }
    if (v.phase !== "expecting") return;
    const fly = v.mode === "thrown" ? flyOf(flight) : null;
    // He left the friend's screen by one edge: he comes in by the other.
    if (fly) v.fly = { from: fly.side === "right" ? "left" : "right", vx: fly.vx, vy: fly.vy, y: fly.y };
    v.timer = cancel(v.timer);
    v.phase = "playing";
    v.started = true;
    v.startedAt = now();
    changed();
    if (hostAnswer() !== true) {
      endHost(v);
      return;
    }
    watchSoon();
    stage(v).catch((err) => {
      warn("could not be staged", err);
      endHost(v);
    });
  }

  const live = (v) => !disposed && host === v && v.phase === "playing";

  // The box drops, he climbs out, the skits, and the normal way out.
  // Thrown, he flies in instead (the box if the flight cannot happen).
  async function stage(v) {
    const friend = friendOf(v.friendId) || {};
    let guest = null;
    try {
      guest = openGuest({
        friendId: v.friendId,
        onSendHome: () => interrupt(v),
        // The window went away on its own (no room beside the host, a crash).
        onLost: () => endHost(v),
      });
    } catch (err) {
      warn("could not open the guest window", err);
    }
    if (!guest || typeof guest.open !== "function") {
      endHost(v);
      return;
    }
    v.guest = guest;
    const opened = await settled(() => guest.open({ look: friend.look || {}, name: friend.name }));
    if (!live(v)) return;
    if (!opened) {
      endHost(v);
      return;
    }
    // Only now is there someone on screen to send home.
    v.onScreen = true;
    changed();
    let flew = false;
    if (v.fly) {
      flew = await settled(() => guest.fly({ ...v.fly }));
      if (!live(v)) return;
    }
    if (!flew) {
      await settled(() => guest.play("boxDrop"));
      if (!live(v)) return;
      await settled(() => guest.play("boxOut"));
      if (!live(v)) return;
    }
    v.people = {
      host: { personality: valueOf(personality) || "balanced" },
      guest: { personality: friend.personality || "balanced" },
    };
    v.level = Number.isInteger(friend.level) ? friend.level : 0;
    v.plan = plan(v);
    nextSkit(v);
  }

  function plan(v) {
    let skits = [];
    try {
      skits = planVisit({
        ...v.people,
        has: (key) => yes(() => hasArt(key)),
        hour: new Date(now()).getHours(),
        level: v.level || 0,
        hostHat: null,
        random,
      });
    } catch (err) {
      warn("could not be planned", err);
    }
    if (!Array.isArray(skits)) return [];
    if (onlySkit && skits.length) return [skits[0], onlySkit];
    return skits.slice(0, MAX_SKITS);
  }

  function nextSkit(v) {
    if (!live(v)) return;
    const at = now();
    if (v.scenesAt === null) v.scenesAt = at;
    if (v.skitIndex >= v.plan.length || ran(v.scenesAt, at, SCENES_MAX_MS)) {
      leave(v, false);
      return;
    }
    const skit = v.plan[v.skitIndex++];
    let beats = [];
    try {
      beats = resolveSkit(skit, { ...v.people, random });
    } catch (err) {
      warn("could not cast a skit", err);
    }
    v.skits.push(skit.id);
    v.beats = Array.isArray(beats) ? beats : [];
    v.beatIndex = 0;
    nextBeat(v);
  }

  // Both parts of a beat start together; the next beat starts the moment the
  // later one ends (no idle look of the host's theme in between).
  function nextBeat(v) {
    if (!live(v)) return;
    if (v.beatIndex >= v.beats.length) {
      nextSkit(v);
      return;
    }
    const beat = v.beats[v.beatIndex++] || {};
    const token = ++v.beat;
    let open = 2;
    const partEnded = () => {
      if (!live(v) || v.beat !== token) return;
      open -= 1;
      if (open === 0) nextBeat(v);
    };
    hostPart(v, beat.host, partEnded);
    if (!live(v) || v.beat !== token) return;
    guestPart(v, beat.guest).then(partEnded).catch((err) => {
      warn("lost its thread", err);
      interrupt(v);
    });
  }

  function guestSide(v) {
    return valueOf(() => v.guest.side()) === "left" ? "left" : "right";
  }

  function hostPart(v, part, done) {
    // He stands still: no part, or a walk (the host's pet keeps his place).
    if (!part || typeof part.key !== "string") {
      done();
      return;
    }
    const key = facing(part.key, guestSide(v));
    const spec = Number.isFinite(part.loopMs) ? { key, loopMs: part.loopMs } : { key, once: true };
    const mine = { ended: false };
    v.hostPart = mine;
    const onEnd = (finished) => {
      if (mine.ended) return;
      mine.ended = true;
      if (v.hostPart === mine) v.hostPart = null;
      if (!live(v)) return;
      if (finished) done();
      // Cut short: work, a click, anything else took his screen.
      else interrupt(v);
    };
    const accepted = petDoes("playSocial", [spec], { onEnd }) === true;
    if (accepted || mine.ended) return;
    mine.ended = true;
    if (v.hostPart === mine) v.hostPart = null;
    if (!live(v)) return;
    // Refused: work (the guest goes), or a moment he cannot play, such as
    // another friend's wave (he stands still for this beat).
    if (hostAnswer() !== true) interrupt(v);
    else done();
  }

  function guestPart(v, part) {
    if (!part) return Promise.resolve(true);
    const guest = v.guest;
    if (part.walk) return settled(() => guest.walk(part.walk, part.to));
    return settled(() => guest.play(part.key, Number.isFinite(part.loopMs) ? { loopMs: part.loopMs } : {}));
  }

  // Our own part only: never another friend's scene.
  function stopHostPart(v) {
    const part = v.hostPart;
    if (!part) return;
    v.hostPart = null;
    part.ended = true;
    petDoes("stopSocial");
  }

  // Into the box and away; endHost (and visit-home) once the window is gone.
  function leave(v, quick) {
    v.phase = "leaving";
    v.beat += 1; // whatever still plays no longer moves the visit on
    v.quick = quick;
    stopHostPart(v);
    changed();
    const guest = v.guest;
    if (!guest) {
      endHost(v);
      return;
    }
    v.guard = later(() => {
      v.guard = null;
      endHost(v);
    }, quick ? QUICK_LEAVE_MS : LEAVE_MAX_MS);
    settled(() => guest.leave({ quick })).then(() => endHost(v));
  }

  // Now: a recall, work, a friend gone, "Send home", a jumped clock.
  function interrupt(v) {
    if (disposed || host !== v) return;
    if (v.phase === "playing") {
      leave(v, true);
      return;
    }
    if (v.phase !== "leaving" || v.quick) return;
    v.quick = true;
    v.guard = cancel(v.guard);
    v.guard = later(() => {
      v.guard = null;
      endHost(v);
    }, QUICK_LEAVE_MS);
    settled(() => v.guest.leave({ quick: true }));
  }

  // Every way out of hosting: the window closed, the pet free again, and the
  // traveler told (visit-home once he started, else `untilStart`).
  function closeHost(v, untilStart = null) {
    v.phase = "done";
    v.beat += 1;
    v.timer = cancel(v.timer);
    v.guard = cancel(v.guard);
    stopHostPart(v);
    if (v.guest) {
      try {
        v.guest.close();
      } catch (err) {
        warn("could not close the guest window", err);
      }
    }
    petDoes("setSocial", false);
    if (v.started) {
      tell(v.friendId, { t: "visit-home", visitId: v.visitId, skits: v.skits.slice(0, MAX_SKITS), hat: null });
    } else if (untilStart) {
      tell(v.friendId, { t: untilStart, visitId: v.visitId });
    }
  }

  function endHost(v) {
    if (host !== v) return;
    host = null;
    if (!v.started) restAsks(v.friendId);
    closeHost(v);
    unwatchIfIdle();
    changed();
    if (v.started) visited(v.friendId);
  }

  function sendGuestHome() {
    const v = host;
    if (disposed || !v) return false;
    if (v.phase === "expecting") {
      tell(v.friendId, { t: "visit-cancel", visitId: v.visitId });
      endHost(v);
      return true;
    }
    if (v.phase === "leaving" && v.quick) return false;
    interrupt(v);
    return true;
  }

  // ── what friends tell us ──

  // visit-cancel / visit-recall: whoever sent it is done with this visit.
  function onEnding(friendId, visitId) {
    const v = host;
    if (v && v.friendId === friendId && v.visitId === visitId) {
      if (v.phase === "expecting") endHost(v);
      else interrupt(v);
      return;
    }
    const t = trip;
    if (!t || t.friendId !== friendId || t.visitId !== visitId) return;
    if (t.phase === "asking") endTrip(t);
    else comeHome(t, false);
  }

  function onHome(friendId, visitId) {
    const t = trip;
    if (t && t.friendId === friendId && t.visitId === visitId) comeHome(t, false);
  }

  function onNo(friendId, visitId, reason) {
    const t = trip;
    if (!t || t.friendId !== friendId || t.visitId !== visitId || t.phase !== "asking") return;
    endTrip(t);
    // A thrown one just bounces, as always.
    if (t.mode !== "thrown") refused(friendId, reason === "off" ? "off" : "busy");
  }

  function receive(friendId, message) {
    if (disposed || typeof friendId !== "string" || !friendId) return;
    if (!message || typeof message !== "object") return;
    const { visitId } = message;
    if (typeof visitId !== "string" || !VISIT_ID_RE.test(visitId)) return;
    switch (message.t) {
      case "visit-ask":
        if (message.mode === "box" || message.mode === "thrown") onAsk(friendId, visitId, message.mode);
        return;
      case "visit-yes":
        onYes(friendId, visitId);
        return;
      case "visit-no":
        onNo(friendId, visitId, message.reason);
        return;
      case "visit-start":
        onStart(friendId, visitId, message.fly);
        return;
      case "visit-cancel":
      case "visit-recall":
        onEnding(friendId, visitId);
        return;
      case "visit-home":
        onHome(friendId, visitId);
        return;
      default:
    }
  }

  // The line to a friend is gone: no more news from him, either way.
  function friendOffline(friendId) {
    if (disposed) return;
    const t = trip;
    if (t && t.friendId === friendId) {
      if (t.phase === "asking") endTrip(t);
      else comeHome(t, false);
    }
    const v = host;
    if (v && v.friendId === friendId) {
      if (v.phase === "expecting") endHost(v);
      else interrupt(v);
    }
  }

  function state() {
    return {
      away: trip ? { friendId: trip.friendId, phase: trip.phase } : null,
      guest: host ? { friendId: host.friendId, phase: host.phase, onScreen: host.onScreen } : null,
    };
  }

  // Everything ends now, and the friend is told: the app quits, or the
  // network is switched off.
  function dispose() {
    if (disposed) return;
    const t = trip;
    const v = host;
    disposed = true;
    trip = null;
    host = null;
    askLog.clear();
    watchTimer = cancel(watchTimer);
    if (t) {
      t.timer = cancel(t.timer);
      if (t.phase === "asking") tell(t.friendId, { t: "visit-cancel", visitId: t.visitId });
      if (t.phase === "leaving" || t.phase === "away") {
        tell(t.friendId, { t: t.started ? "visit-recall" : "visit-cancel", visitId: t.visitId });
        petDoes("endAway");
      }
    }
    if (v) closeHost(v, "visit-cancel");
    if (t || v) changed();
  }

  return { go, throwTo, wallHit, withdrawThrow, recall, sendGuestHome, receive, friendOffline, state, dispose };
}

module.exports = {
  createVisits, pickThrowTarget, ASK_MS, EXPECT_MS, SCENES_MAX_MS, HOST_MAX_MS, TRAVELER_MAX_MS, WATCH_MS, THROW_MIN_SPEED,
};
