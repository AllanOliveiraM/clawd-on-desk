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
// A hat (phase C, spec 7): in hatHeist the guest takes the host's hat in our
// window and most of the time gives it back; else visit-home carries it and
// the traveler wears it at home for BORROW_MS, then sends hat-back. Either
// side sends hat-back when it calls the loan off; a lost line, a restart
// (nothing is kept) or LEND_MS put each hat back on its own head anyway.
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
// { side, vx, vy, y }; the host's guest flies in at the same height instead
// of the box dropping, by the outer edge on the side of the host's screen
// the traveler's is on (getFriend's side, through outerSide), or else by the
// edge across from the one he left by. No yes yet: visit-cancel, and he bounces as always (a late
// yes gets visit-cancel too). A thrown ask that comes to nothing is never a
// refusal: he just bounced.
//
// Between the wall and the box: the drag pose a hand throw leaves on him
// ends with the flight, and the pet is free again (idle no longer paused)
// a frame or two later, once the renderer answers. The box tries again
// every BOX_TRY_MS until then, BOX_WAIT_MS at most, and then gives up
// (visit-cancel). The caller hears once how it went (wallHit's afterWall):
// away (the box took his place) or not (he never left).
//
// createVisits({ send, isOnline, getFriend, pet, openGuest, canHost,
//   canTravel, timers, now, random, onChange, onRefused, onVisited, selfId,
//   personality, hasArt, skit, setHead, ownHat, friendLevel, onHatTaken,
//   onHatLoan, makeRoom })
//
//   send(friendId, message) -> boolean (false: not delivered).
//   isOnline(friendId) -> boolean.
//   getFriend(friendId) -> { name, look, personality, visits, side } | null:
//     side is the side of our screen his is on ("left" | "right"), or null
//     for either side. His window opens there, and thrown he flies in by
//     outerSide(side).
//   outerSide(side) -> "left" | "right": the edge of our screen a thrown
//     guest set on `side` flies in by: that one when no monitor of ours is
//     past it, else the other outer edge (main's outerSideFor, as the ball).
//     Asked only for a side that is set; without it, or with no clear
//     answer, the side itself.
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
//   setHead(value): what our own pet wears on his head over his own hat, in
//     memory only: a hat id, "none" (bare) or null (his own again). Without
//     it no hat ever changes heads here. ownHat() -> the hat our pet wears of
//     his own (the wardrobe's or the holiday's), or "none".
//   friendLevel(friendId) -> 0 to 3, how good friends we are (spec 7): the
//     host's level with his guest decides the skits they may play.
//   onHatTaken(friendId): a hat changed heads in hatHeist with this friend,
//     once per snatch on each side. onHatLoan(friendId, kind): "lent" (he
//     went home in our hat) or "borrowed" (we came home in his).
//   makeRoom(friendId): a friend's ask was heard and is about to get its
//     yes; whatever else holds our pet (a ball game) ends now, before it.
//     An ask answered no leaves it alone.
//
// -> { go(friendId): { ok, reason? },
//      throwTo(friendId, { flight, side, speed, etaMs }),
//      wallHit({ flight, side, vx, vy, y }, afterWall?), withdrawThrow(flight?), recall(),
//      sendGuestHome(), receive(friendId, message), friendOffline(friendId),
//      hatChanged(),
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
//     already said yes: he leaves through it. Then, never before wallHit
//     returns, afterWall(away) once: true when the box took his place, false
//     when the trip was given up before it did (the pet never got free, a
//     recall, the line lost, dispose). Either way it is time to drop what
//     stands at the wall: the box, or him.
//   withdrawThrow(flight): that flight is over without leaving (caught,
//     landed, replaced): its ask is taken back with visit-cancel. With no
//     flight, whichever thrown ask is waiting. True when there was one.
//   recall(): come home now (a click on the box, "Call back"): visit-recall,
//     then out of the box at home. Before the box closed it takes the ask
//     back (visit-cancel). True when it did something.
//   sendGuestHome(): the host's guest leaves now (his menu, "Send home").
//   receive(friendId, message): the visit-* messages and hat-back, as
//     parseMessage (src/friends/friends-protocol.js) gives them; anything
//     else is ignored.
//   hatChanged(): our own hat changed in the wardrobe: a hat away from its
//     head goes back now (the friend hears hat-back).
//   state() -> { away: { friendId, phase } | null,
//     guest: { friendId, phase, onScreen } | null }: onScreen once his
//     window has opened (expected, or with his window still opening, he is
//     under way but nobody is on screen yet).
//   dispose(): ends whatever is under way at once, telling the friend
//     (visit-cancel, visit-recall or visit-home), puts every hat back on its
//     own head (hat-back), and leaves no timer.

const { SKITS, planVisit, resolveSkit } = require("./friends-skits");
const { facing } = require("./guest-window");
const { isPetAccessoryId } = require("../pet-customization-catalog");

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
// At the wall, the box waits for the pet to be free (a hand throw's drag
// pose clears a frame or two after the flight): a try every frame, this
// long at most.
const BOX_TRY_MS = 16;
const BOX_WAIT_MS = 300;
// The flight a thrown visit-start carries, as the protocol checks it.
const THROW_MAX_SPEED = 10_000;
const VISIT_ID_RE = /^[a-z0-9-]{1,32}$/;
const ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
const ID_LENGTH = 12;
// A hat at a friend's (spec 7): the one who took it wears it this long at
// home, then gives it back; its owner waits this long at most.
const BORROW_MS = 10 * 60_000;
const LEND_MS = 15 * 60_000;
// While a hat is away the wall clock is looked at this often too: a PC that
// slept, or a clock set by hand, ends it on the next look.
const HAT_CHECK_MS = 30_000;

// A head piece of our own catalogue ("none" is no hat).
const isHat = (id) => typeof id === "string" && id !== "none" && isPetAccessoryId(id);

// The hats away from their heads after a visit, on one PC.
//
// createHatLoans({ setHead, send, timers, now })
//   setHead(value): our pet's head: a hat id, "none" or null (his own).
//   send(friendId, message) -> boolean.
// -> { lend(friendId), bringHome(friendId, hatId), giveBack(friendId?, { quiet }),
//      receive(friendId, message), friendOffline(friendId), state(), dispose() }
//
//   lend(friendId): he went home in our hat: ours stays off, LEND_MS at most.
//   bringHome(friendId, hatId) -> boolean: we came home in his hat, worn
//     BORROW_MS, then hat-back. Anything but a head piece of our catalogue is
//     ignored (false). A second friend's hat sends the first one's back.
//   giveBack(friendId?, { quiet }): the loans (with that friend only, if
//     given) end: each hat back on its own head, and the friend hears
//     hat-back unless quiet. True when one ended.
//   receive(friendId, message): his hat-back ends our loans with him.
//   friendOffline(friendId): the line is gone: each one wears his own.
//   state() -> { lent: friendId | null, borrowed: { friendId, hat } | null }
//   dispose(): giveBack(), and no timer left.
function createHatLoans({ setHead, send, timers, now = Date.now } = {}) {
  let lent = null; // { friendId, since }: our hat is on his head
  let borrowed = null; // { friendId, hat, since }: his hat is on ours
  let timer = null;

  function tell(friendId, message) {
    try {
      return send(friendId, message) === true;
    } catch {
      return false;
    }
  }

  function head() {
    try {
      setHead(borrowed ? borrowed.hat : lent ? "none" : null);
    } catch (err) {
      console.warn("Clawd friends: a hat could not change heads:", err && err.message ? err.message : err);
    }
  }

  // A clock set back, or one that cannot be read, ends it too.
  const over = (loan, max, at) => !(at - loan.since < max) || at < loan.since - CLOCK_BACK_MS;

  function schedule() {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
    if (!lent && !borrowed) return;
    const at = now();
    const waits = [HAT_CHECK_MS];
    if (borrowed) waits.push(borrowed.since + BORROW_MS - at);
    if (lent) waits.push(lent.since + LEND_MS - at);
    const wait = Math.min(...waits);
    timer = timers.setTimeout(check, Number.isFinite(wait) ? Math.max(0, wait) : HAT_CHECK_MS);
  }

  function check() {
    timer = null;
    const at = now();
    const ended = [];
    if (borrowed && over(borrowed, BORROW_MS, at)) {
      ended.push(borrowed.friendId);
      borrowed = null;
    }
    if (lent && over(lent, LEND_MS, at)) {
      ended.push(lent.friendId);
      lent = null;
    }
    if (ended.length) {
      head();
      for (const id of new Set(ended)) tell(id, { t: "hat-back" });
    }
    schedule();
  }

  function lend(friendId) {
    if (typeof friendId !== "string" || !friendId) return;
    lent = { friendId, since: now() };
    head();
    schedule();
  }

  function bringHome(friendId, hatId) {
    if (typeof friendId !== "string" || !friendId || !isHat(hatId)) return false;
    const before = borrowed;
    borrowed = { friendId, hat: hatId, since: now() };
    if (before && before.friendId !== friendId) tell(before.friendId, { t: "hat-back" });
    head();
    schedule();
    return true;
  }

  function giveBack(friendId = null, { quiet = false } = {}) {
    const mine = (loan) => !!loan && (friendId === null || loan.friendId === friendId);
    const ended = [];
    if (mine(borrowed)) {
      ended.push(borrowed.friendId);
      borrowed = null;
    }
    if (mine(lent)) {
      ended.push(lent.friendId);
      lent = null;
    }
    if (!ended.length) return false;
    head();
    if (!quiet) for (const id of new Set(ended)) tell(id, { t: "hat-back" });
    schedule();
    return true;
  }

  function receive(friendId, message) {
    if (message && message.t === "hat-back") giveBack(friendId, { quiet: true });
  }

  function friendOffline(friendId) {
    giveBack(friendId, { quiet: true });
  }

  function state() {
    return {
      lent: lent ? lent.friendId : null,
      borrowed: borrowed ? { friendId: borrowed.friendId, hat: borrowed.hat } : null,
    };
  }

  function dispose() {
    giveBack();
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  }

  return { lend, bringHome, giveBack, receive, friendOffline, state, dispose };
}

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

// The side of the host's screen a friend's is on ("left" | "right"), or null.
const sideOf = (friend) => (friend && (friend.side === "left" || friend.side === "right") ? friend.side : null);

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
  setHead = null,
  ownHat = () => "none",
  friendLevel = () => 0,
  onHatTaken = () => {},
  onHatLoan = () => {},
  makeRoom = () => {},
  outerSide = (side) => side,
} = {}) {
  const onlySkit = typeof skit === "string" && skit !== "hello" && Object.hasOwn(SKITS, skit) ? SKITS[skit] : null;
  // The traveler's side: { friendId, visitId, mode, phase, started, timer,
  // leftAt, returnedAt, homeHeard }; thrown also { flight, side, yes, fly,
  // boxing, afterWall }.
  let trip = null;
  let host = null; // the host's side: see onAsk
  let disposed = false;
  let watchTimer = null;
  const askLog = new Map(); // friend id -> { heard: [when], restSince: when | null }
  const hats = typeof setHead === "function";
  let worn = null; // what our pet's head was last given: null is his own hat
  let ownAtLoan = null; // our own hat when the hat now away left, or came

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

  // The edge a thrown guest set on `side` comes in by (outerSide above).
  function inEdge(side) {
    const edge = valueOf(() => outerSide(side));
    return edge === "left" || edge === "right" ? edge : side;
  }

  // ── hats ──

  function headTo(value) {
    if (!hats || value === worn) return;
    worn = value;
    try {
      setHead(value);
    } catch (err) {
      warn("could not change hats", err);
    }
  }

  const loans = createHatLoans({ setHead: headTo, send: (id, message) => tell(id, message), timers, now });

  function say(fn, ...args) {
    try {
      fn(...args);
    } catch (err) {
      warn("could not tell about a hat", err);
    }
  }

  function ownHatId() {
    const id = valueOf(ownHat);
    return isHat(id) ? id : "none";
  }

  // Our own hat, ours to lose: on our own head, with no hat away or borrowed.
  function hatToTake() {
    if (!hats || worn !== null) return null;
    const away = loans.state();
    if (away.lent || away.borrowed) return null;
    const id = ownHatId();
    return id === "none" ? null : id;
  }

  function levelOf(friendId) {
    const level = Number(valueOf(() => friendLevel(friendId)));
    return Number.isFinite(level) ? level : 0;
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
    leftWall(t, false);
    changed();
    if (t.started) visited(t.friendId);
  }

  // The wall he went through is settled: the box took his place (away), or
  // the trip is over before it did. Once.
  function leftWall(t, away) {
    const fn = t.afterWall;
    if (typeof fn !== "function") return;
    t.afterWall = null;
    try {
      fn(away === true);
    } catch (err) {
      warn("could not settle the wall", err);
    }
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
      returnedAt: null, flight: flightOf(flight), side, yes: false, fly: null, boxing: false, afterWall: null,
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

  function wallHit(info, afterWall) {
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
    t.afterWall = typeof afterWall === "function" ? afterWall : null;
    changed();
    // The flight ends right after this answer (and with it the drag pose);
    // then the closed box takes his place (thrown: no boxIn, he is already
    // gone).
    t.timer = later(() => {
      t.timer = null;
      boxUp(t, 0);
    }, 0);
    watchSoon();
    return true;
  }

  // `waited`: ms since the first try. While the pet is not free yet (the
  // renderer has not let go of the drag pose) the box tries again.
  function boxUp(t, waited) {
    if (trip !== t || t.phase !== "leaving") return;
    t.boxing = false;
    const started = petDoes("startAway", {
      thrown: true,
      onAway: () => tripAway(t),
      onEnded: (reason) => tripEnded(t, reason),
    }) === true;
    if (trip !== t) return;
    if (started) {
      leftWall(t, true);
      return;
    }
    if (waited < BOX_WAIT_MS) {
      t.boxing = true;
      const next = Math.min(BOX_TRY_MS, BOX_WAIT_MS - waited);
      t.timer = later(() => {
        t.timer = null;
        boxUp(t, waited + next);
      }, next);
      return;
    }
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
    try {
      makeRoom(friendId);
    } catch (err) {
      warn("could not make room for a guest", err);
    }
    const v = {
      friendId, visitId, mode, fly: null, phase: "expecting", started: false, timer: null, guard: null, quick: false,
      startedAt: null, guest: null, onScreen: false, people: null, plan: [], skitIndex: 0, scenesAt: null, skits: [],
      beats: [], beatIndex: 0, beat: 0, hostPart: null, skit: null, hat: null,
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
    // He comes in by the outer edge on the side his screen is on (never
    // through a seam of our own monitors); with either side, by the one
    // across from the edge he left the friend's screen by, as before.
    if (fly) {
      const side = sideOf(friendOf(friendId));
      const from = side ? inEdge(side) : (fly.side === "right" ? "left" : "right");
      v.fly = { from, vx: fly.vx, vy: fly.vy, y: fly.y };
    }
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
    const opened = await settled(() => guest.open({ look: friend.look || {}, name: friend.name, side: sideOf(friend) }));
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
        level: levelOf(v.friendId),
        hostHat: hatToTake(),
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
    // A hat skit is told only once the hat changed heads: the friend counts it.
    if (!skit.hat) v.skits.push(skit.id);
    v.skit = skit;
    v.beats = Array.isArray(beats) ? beats : [];
    v.beatIndex = 0;
    nextBeat(v);
  }

  // Both parts of a beat start together; the next beat starts the moment the
  // later one ends (no idle look of the host's theme in between).
  function nextBeat(v) {
    if (!live(v)) return;
    if (v.beatIndex >= v.beats.length) {
      // The skit is over and he still has the hat: he goes home in it.
      if (v.hat) v.hat.kept = true;
      nextSkit(v);
      return;
    }
    const beat = v.beats[v.beatIndex++] || {};
    const token = ++v.beat;
    if (beat.effect === "take-hat") takeHat(v);
    else if (beat.effect === "give-back") returnHat(v);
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

  // hatHeist, as its beat starts: the host's hat off his head and onto the
  // guest's, in our window. Nothing without a hat of our own to lose.
  function takeHat(v) {
    const guest = v.guest;
    if (v.hat || !guest || typeof guest.wearHat !== "function") return;
    const hat = hatToTake();
    if (!hat) return;
    v.hat = { id: hat, kept: false };
    headTo("none");
    try {
      guest.wearHat(hat);
    } catch (err) {
      warn("could not put the hat on the guest", err);
    }
    if (v.skit) v.skits.push(v.skit.id);
    say(onHatTaken, v.friendId);
  }

  // The host's hat back on his own head (give-back, or a visit cut short).
  function returnHat(v) {
    if (!v.hat) return;
    v.hat = null;
    headTo(null);
    try {
      if (v.guest && typeof v.guest.wearHat === "function") v.guest.wearHat(null);
    } catch (err) {
      warn("could not take the hat off the guest", err);
    }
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
    if (quick) returnHat(v); // a visit cut short leaves no hat behind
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
    returnHat(v);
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
    // He goes home in our hat only from a whole visit: anything cut short
    // (or the app quitting) leaves it here.
    const hat = v.hat && v.hat.kept && !v.quick && !disposed ? v.hat.id : null;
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
      const told = tell(v.friendId, { t: "visit-home", visitId: v.visitId, skits: v.skits.slice(0, MAX_SKITS), hat });
      if (hat && told) {
        v.hat = null;
        loans.lend(v.friendId);
        ownAtLoan = hat;
        say(onHatLoan, v.friendId, "lent");
      }
    } else if (untilStart) {
      tell(v.friendId, { t: untilStart, visitId: v.visitId });
    }
    if (v.hat) {
      v.hat = null;
      headTo(null); // the window is gone, and the hat with it: back on his head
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

  function onHome(friendId, visitId, message) {
    const t = trip;
    const ours = !!t && t.friendId === friendId && t.visitId === visitId;
    const hat = isHat(message.hat) ? message.hat : null;
    const heist = Array.isArray(message.skits) && message.skits.includes("hatHeist");
    // Only a visit that started (the box closed over him) can have played a
    // heist: before that, a hat goes straight back and nothing is counted.
    if (ours && t.started && !t.homeHeard) {
      t.homeHeard = true;
      if (heist) say(onHatTaken, friendId);
      // Only a hat he snatched in hatHeist comes home on his head; any other
      // goes straight back, so its owner is not left bare-headed.
      if (hat && heist) wearFriendsHat(friendId, hat);
      else if (hat) tell(friendId, { t: "hat-back" });
    } else if (hat) {
      tell(friendId, { t: "hat-back" }); // for a trip that is over: straight back
    }
    if (ours) comeHome(t, false);
  }

  // He climbs out of his box in the friend's hat. One we cannot wear goes
  // straight back, so its owner is not left bare-headed.
  function wearFriendsHat(friendId, hat) {
    const away = loans.state();
    const before = away.lent || away.borrowed;
    if (!hats || !loans.bringHome(friendId, hat)) {
      tell(friendId, { t: "hat-back" });
      return;
    }
    if (!before) ownAtLoan = ownHatId();
    say(onHatLoan, friendId, "borrowed");
  }

  // Our own hat changed in the wardrobe: whatever hat is away from its head
  // goes back now. The same hat as when it left changes nothing (another
  // theme's hat, say).
  function hatChanged() {
    if (disposed || !hats) return;
    const own = ownHatId();
    const v = host;
    if (v && v.hat && v.hat.id !== own) returnHat(v);
    const away = loans.state();
    if ((away.lent || away.borrowed) && own !== ownAtLoan) loans.giveBack();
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
    if (message.t === "hat-back") {
      loans.receive(friendId, message);
      return;
    }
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
        onHome(friendId, visitId, message);
        return;
      default:
    }
  }

  // The line to a friend is gone: no more news from him, either way.
  function friendOffline(friendId) {
    if (disposed) return;
    loans.friendOffline(friendId);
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
      leftWall(t, false);
    }
    if (v) closeHost(v, "visit-cancel");
    loans.dispose(); // every hat back on its own head, and the friend told
    if (t || v) changed();
  }

  return { go, throwTo, wallHit, withdrawThrow, recall, sendGuestHome, receive, friendOffline, hatChanged, state, dispose };
}

module.exports = {
  createVisits, createHatLoans, pickThrowTarget, ASK_MS, EXPECT_MS, SCENES_MAX_MS, HOST_MAX_MS, TRAVELER_MAX_MS, WATCH_MS,
  THROW_MIN_SPEED, BORROW_MS, LEND_MS,
};
