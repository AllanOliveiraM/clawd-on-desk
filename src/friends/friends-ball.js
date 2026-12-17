"use strict";

// The ball game between two friends (Clawd Amigos phase C, spec 7, "Bola
// entre telas"): each Clawd stays on his own screen, and the ball leaves one
// screen by its outer edge and comes into the other's. The rules and the
// ball's path live here; its window is src/friends/ball-window.js, and the
// service (src/friends/friends-service.js) keeps one rally at a time.
//
// The messages of a rally (spec 5.4), A serving to B:
//
//   A -> B  ball { rally, n: 1, y, speed }   the ball left A's screen
//   B -> A  ball { rally, n: 2, y, speed }   B caught it and poked it back
//   ...
//   B -> A  ball-end { rally, n }            B missed ball n: A won, n touches
//
// `n` is the number of the touch that sent the ball, `y` (0 at the top of the
// work area, 1 at its bottom) where it left the sender's screen and so where
// it comes into the receiver's (each side works it out on its own screen:
// nothing from the network is a position), and `speed` (0 slow, 1 fast) how
// long it flies. A ball-end whose n is the ball we are waiting on is a miss,
// and scores; any other ball-end calls the rally off with no score. So a side
// that calls it off says the last ball it sent while it waits, and one past
// the last ball it got while the ball is on its side: neither can be read as
// a miss, even when it crosses a ball on its way.
//
// createRally({ send, pet, ball, getHostBounds, getWorkArea, outerSide,
//   random, timers, now, onEnd, canPlay, canStart, personality, onRefused,
//   onChange })
//
//   send(friendId, message) -> boolean.
//   pet: { playSocial(parts, { onEnd }), stopSocial(), setSocial(on),
//     duration?(key) }, the companion runtime (see playSocial there).
//   ball: { show(point), move(point), hide(), close(), size() }: the ball's
//     window by its centre (src/friends/ball-window.js). show() makes it.
//   getHostBounds() -> the pet's body on screen (bodyOnScreen below);
//   getWorkArea() -> the work area it is on; outerSide(friendId) -> "left" |
//   "right", the edge the ball leaves and comes in by in a rally with that
//   friend (outerSideFor below, with the side his screen is on).
//   random() in [0, 1): the rally id, the heights, the speeds and the misses.
//   timers { setTimeout, clearTimeout }, now() (ms).
//   onEnd({ friendId, n, winner }): a rally that ended with a score, once,
//     after its ball window is gone: n touches, winner "me" (the friend
//     missed) or "friend". The pair's record is not kept here: the service
//     saves it with the friend (recordBall) and shows it.
//   canPlay() -> boolean: the pet may play (no work, not mini, not hidden).
//     Asked every WATCH_MS during a rally: false calls it off.
//   canStart() -> boolean: and nothing else is on (a visit, an invitation);
//     asked before a serve and when a friend's serve comes. Default canPlay.
//   personality() -> ours, for the chance to miss.
//   onRefused(friendId): our serve came to nothing (the friend could not
//     play, or never answered), once.
//   onChange(): state() may have changed.
//
// -> { serve(friendId): { ok, reason? }, receive(friendId, message),
//      cancel(): boolean, active(), state(): { friendId, n } | null,
//      friendOffline(friendId), dispose() }
//
//   serve() reasons: "playing" (a rally is on), "unknown", "cannot", "off".

const { resolveHorizontalEdgeContext } = require("../display-edge");
const { getAssetRectScreen, fitViewBoxIntoRect, resolveViewBox } = require("../hit-geometry");

// The arc of a throw: at least this far over the higher end, more for a long one.
const LIFT_MIN_PX = 60;
const LIFT_PER_PX = 0.2;
// A miss: 2%, 6 points more each touch, at most 70%; then the personality.
const MISS_FIRST = 0.02;
const MISS_STEP = 0.06;
const MISS_MAX = 0.7;
const MISS_BY_PERSONALITY = Object.freeze({ playful: -0.03, shy: 0.03 });
// Waiting for the ball to come back (or for its end): spec "6 s sem resposta".
const ANSWER_MS = 6000;
// A friend's serves, each friend on his own (as a friend's visit asks in
// friends-visit.js): after a rally he served ends, however it ended, his next
// serves are turned down for SERVE_REST_MS; and no more than
// SERVES_PER_WINDOW of his are heard in SERVE_WINDOW_MS. A turned-down serve
// holds nothing and opens nothing, so a friend who serves again the moment
// each rally ends cannot keep our pet catching.
const SERVE_REST_MS = 20_000;
const SERVE_WINDOW_MS = 600_000;
const SERVES_PER_WINDOW = 6;
// A clock set back by more than this ends a rest, or a window entry, too.
const CLOCK_BACK_MS = 2_000;
const WATCH_MS = 500;
const FRAME_MS = 16;
// A frame moves a flight on by the time since the last frame, never back
// (a clock set back) and by this much at most (a clock set forward, a PC
// that slept): the wall clock's jumps neither freeze the ball, and the pet
// held for the game, nor throw it to its end.
const FRAME_MAX_MS = 250;
// Edge to pet (or pet to edge) at speed 0 and at speed 1.
const FLY_SLOW_MS = 1300;
const FLY_FAST_MS = 650;
// The first jab of a poke, and the little toss from his paws to it.
const POKE_HIT_MS = 550;
// A missed ball bounces off him and falls off the screen.
const DROP_MS = 700;
// Where the ball leaves (and comes in): never at the very top or bottom.
const Y_MIN = 0.15;
const Y_MAX = 0.85;
// Faster each touch.
const SPEED_FIRST = 0.25;
const SPEED_STEP = 0.075;
const SPEED_JITTER = 0.1;
// Dragged farther than this many body widths while a ball flies in, he is
// not where it lands.
const MOVED_BODIES = 1;
const RALLY_ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
const RALLY_ID_LENGTH = 12;
const RALLY_ID_RE = /^[a-z0-9-]{1,32}$/;
const MAX_N = 10000;
// The clawd art, in viewBox units: the body (torso, arms, legs) and where
// each catch holds the ball (catch-high's paw tip, the hug a little low so
// his eyes show over it, the clap).
const BODY_UNITS = Object.freeze({ x: 0, y: 6, width: 15, height: 10 });
const CATCH_AT = Object.freeze({
  high: Object.freeze({ x: 11 / 15, y: -0.15 }),
  body: Object.freeze({ x: 0.5, y: 0.5 }),
  low: Object.freeze({ x: 0.5, y: 0.8 }),
});
const CATCH_KEYS = Object.freeze({ high: "catchHigh", body: "catchBody", low: "catchLow" });
const MISS_KEYS = Object.freeze({ high: "catchMissHigh", body: "catchMissBody", low: "catchMissLow" });
// `poke@` turned to the edge the ball goes out by.
const POKE_KEYS = Object.freeze({ left: "pokeLeft", right: "pokeRight" });
// The clawd theme's lengths, for a pet that cannot say.
const DEFAULT_MS = Object.freeze({ catchHigh: 1400, catchBody: 1600, catchLow: 1600, pokeLeft: 2000, pokeRight: 2000 });

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round3 = (v) => Math.round(v * 1000) / 1000;

function isRect(value) {
  return !!value && ["x", "y", "width", "height"].every((key) => Number.isFinite(value[key]))
    && value.width > 0 && value.height > 0;
}

// A parabola from `from` to `to` in `ms`: across at an even pace, its top at
// least 60 px over the higher end. path(t) is exactly `from` at 0 (and
// before) and exactly `to` at ms (and after).
function pathTo({ from, to, ms }) {
  const a = { x: from.x, y: from.y };
  const b = { x: to.x, y: to.y };
  const total = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const lift = Math.max(LIFT_MIN_PX, Math.abs(b.x - a.x) * LIFT_PER_PX);
  const peak = Math.min(a.y, b.y) - lift;
  const up = Math.sqrt(a.y - peak);
  const down = Math.sqrt(b.y - peak);
  const top = up / (up + down); // the share of the way at which it is highest
  const k = (up + down) ** 2;
  return (t) => {
    if (!(t > 0)) return { ...a };
    if (t >= total) return { ...b };
    const s = t / total;
    return { x: a.x + (b.x - a.x) * s, y: peak + k * (s - top) ** 2 };
  };
}

// The chance he misses ball n: 2%, 6 points more each touch, at most 70%;
// playful 3 points less, shy 3 more.
function missChance(n, personality) {
  const touches = Number.isFinite(n) ? n : 1;
  const base = Math.min(MISS_MAX, MISS_FIRST + MISS_STEP * (touches - 1));
  const shift = Object.hasOwn(MISS_BY_PERSONALITY, personality) ? MISS_BY_PERSONALITY[personality] : 0;
  return clamp(base + shift, 0, 1);
}

// How a ball that comes in at height y (0..1 of the work area) is caught.
function catchFor(y) {
  if (y < 1 / 3) return "high";
  return y < 2 / 3 ? "body" : "low";
}

// The edge the ball leaves and comes in by: one with no other monitor past
// it, so the ball never flies onto the person's own second screen. `prefer`
// is the side of this screen the friend's is on ("left" or "right"): that
// edge when it is free. Otherwise (either side, or a monitor of ours past
// that edge) the free one; with both (or neither) free, the one with more
// room beside the pet.
function outerSideFor({ displays, workArea, body, prefer = null }) {
  if (!isRect(workArea)) return "right";
  const middle = isRect(body) ? body.x + body.width / 2 : workArea.x + workArea.width / 2;
  const roomLeft = middle - workArea.x;
  const roomRight = workArea.x + workArea.width - middle;
  const roomier = roomLeft > roomRight ? "left" : "right";
  let edge = null;
  try {
    const yMid = isRect(body) ? body.y + body.height / 2 : workArea.y + workArea.height / 2;
    edge = resolveHorizontalEdgeContext({ displays: Array.isArray(displays) ? displays : [], workArea, yMid });
  } catch {
    edge = null;
  }
  const leftFree = !(edge && edge.left && edge.left.hasAdjacentDisplay);
  const rightFree = !(edge && edge.right && edge.right.hasAdjacentDisplay);
  if (prefer === "left" && leftFree) return "left";
  if (prefer === "right" && rightFree) return "right";
  if (leftFree && !rightFree) return "left";
  if (rightFree && !leftFree) return "right";
  return roomier;
}

// The pet's body on screen (the clawd art's torso, arms and legs) for a pet
// window at `bounds`, laid out the way the renderer lays out the idle art.
function bodyOnScreen(theme, bounds) {
  if (!theme || !isRect(bounds)) return null;
  try {
    const idle = theme.states && Array.isArray(theme.states.idle) ? theme.states.idle[0] : null;
    const art = getAssetRectScreen(theme, bounds, "idle", idle);
    const viewBox = resolveViewBox(theme, "idle", idle);
    if (!art || !viewBox) return null;
    const drawn = fitViewBoxIntoRect(art, viewBox);
    const scale = drawn.w / viewBox.width;
    const body = {
      x: drawn.x + (BODY_UNITS.x - viewBox.x) * scale,
      y: drawn.y + (BODY_UNITS.y - viewBox.y) * scale,
      width: BODY_UNITS.width * scale,
      height: BODY_UNITS.height * scale,
    };
    return isRect(body) ? body : null;
  } catch {
    return null;
  }
}

function createRally({
  send,
  pet,
  ball,
  getHostBounds,
  getWorkArea,
  outerSide,
  random = Math.random,
  timers = { setTimeout, clearTimeout },
  now = Date.now,
  onEnd = () => {},
  canPlay = () => true,
  canStart = null,
  personality = () => "balanced",
  onRefused = () => {},
  onChange = () => {},
} = {}) {
  let game = null; // { friendId, rallyId, phase, sent, got, timer, frame, flight, scene, aim, ballAt, result, served }
  let disposed = false;
  let watchTimer = null;
  const serveLog = new Map(); // friend id -> { heard: [when], restSince: when | null }

  // ── small helpers ──

  function warn(what, err) {
    console.warn(`Clawd friends: the ball ${what}:`, err && err.message ? err.message : err);
  }

  function valueOf(fn) {
    try {
      return fn();
    } catch {
      return undefined;
    }
  }

  const yes = (fn) => typeof fn === "function" && valueOf(fn) === true;

  function later(fn, ms) {
    return timers.setTimeout(fn, ms);
  }

  function cancelTimer(handle) {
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

  function petDoes(what, ...args) {
    try {
      return pet && typeof pet[what] === "function" ? pet[what](...args) : undefined;
    } catch (err) {
      warn(`could not ${what}`, err);
      return undefined;
    }
  }

  function ballDoes(what, ...args) {
    try {
      return ball && typeof ball[what] === "function" ? ball[what](...args) : undefined;
    } catch (err) {
      warn(`window could not ${what}`, err);
      return undefined;
    }
  }

  function rnd() {
    const roll = Number(valueOf(random));
    return Number.isFinite(roll) ? clamp(roll, 0, 0.999999) : 0.5;
  }

  function newRallyId() {
    let id = "";
    for (let i = 0; i < RALLY_ID_LENGTH; i++) id += RALLY_ID_CHARS[Math.floor(rnd() * RALLY_ID_CHARS.length)];
    return id;
  }

  const startable = () => (typeof canStart === "function" ? yes(canStart) : yes(canPlay));
  const body = () => {
    const value = valueOf(getHostBounds);
    return isRect(value) ? value : null;
  };
  const area = () => {
    const value = valueOf(getWorkArea);
    return isRect(value) ? value : null;
  };
  // The edge with the friend of rally g, asked each time: he may be dragged
  // to another monitor between two balls.
  const side = (g) => (valueOf(() => outerSide(g.friendId)) === "left" ? "left" : "right");
  const half = () => {
    const size = Number(ballDoes("size"));
    return Number.isFinite(size) && size > 0 ? size / 2 : 0;
  };
  function durationOf(key) {
    const ms = Number(petDoes("duration", key));
    if (Number.isFinite(ms) && ms > 0) return ms;
    return DEFAULT_MS[key] || 1500;
  }

  // ── where the ball goes ──

  function catchPoint(b, kind) {
    const at = CATCH_AT[kind] || CATCH_AT.body;
    return { x: b.x + b.width * at.x, y: b.y + b.height * at.y };
  }

  // Beside him, on the side it goes out by, where the poke's jab lands.
  function pokePoint(b, s) {
    return { x: s === "left" ? b.x - b.width * 0.2 : b.x + b.width * 1.2, y: b.y + b.height * 0.4 };
  }

  // Just past the outer edge, at height y of the work area.
  function edgePoint(a, s, y) {
    return { x: s === "left" ? a.x - half() : a.x + a.width + half(), y: a.y + a.height * y };
  }

  const flyMs = (speed) => FLY_SLOW_MS - (FLY_SLOW_MS - FLY_FAST_MS) * clamp(speed, 0, 1);

  function speedFor(n) {
    const base = Math.min(1, SPEED_FIRST + SPEED_STEP * (n - 1));
    return round3(clamp(base + (rnd() - 0.5) * SPEED_JITTER, 0.05, 1));
  }

  // Never above the top of the screen: a high arc flattens there.
  function topOfScreen() {
    const a = area();
    return a ? a.y + half() : -Infinity;
  }

  const place = (point, top = topOfScreen()) => ({ x: point.x, y: Math.max(top, point.y) });

  // The ball along a path, one frame at a time; `done` once it is there.
  // A new flight, or the end of the rally, drops the old one. The screen is
  // read once a flight, never once a frame. Its time only goes forward
  // (FRAME_MAX_MS).
  function fly(g, from, to, ms, done) {
    const token = ++g.flight;
    g.frame = cancelTimer(g.frame);
    const path = pathTo({ from, to, ms });
    const top = topOfScreen();
    let last = Number(valueOf(now));
    let t = 0;
    const step = () => {
      g.frame = null;
      if (game !== g || g.flight !== token) return;
      const at = Number(valueOf(now));
      const since = at - last;
      last = at;
      t += Number.isFinite(since) ? clamp(since, 0, FRAME_MAX_MS) : FRAME_MS;
      ballDoes("move", place(path(Math.min(t, ms)), top));
      if (t >= ms) {
        done();
        return;
      }
      g.frame = later(step, FRAME_MS);
    };
    step();
  }

  // ── the pet ──

  // Our scene, kept so only our own part is ever stopped. `cut` runs when it
  // ends before its time (work, a drag, a click).
  function play(g, keys, cut) {
    const mine = { ended: false };
    g.scene = mine;
    const parts = keys.map((key) => ({ key, once: true }));
    const accepted = petDoes("playSocial", parts, {
      onEnd: (finished) => {
        if (mine.ended) return;
        mine.ended = true;
        if (g.scene === mine) g.scene = null;
        if (!finished && cut && game === g) cut();
      },
    }) === true;
    if (!accepted && !mine.ended) {
      mine.ended = true;
      if (g.scene === mine) g.scene = null;
    }
    return accepted;
  }

  function stopScene(g) {
    const mine = g.scene;
    if (!mine || mine.ended) return;
    g.scene = null;
    mine.ended = true;
    petDoes("stopSocial");
  }

  // ── the watch: work and the rest that takes the pet away ──

  function watch() {
    watchTimer = null;
    const g = game;
    if (!g || disposed) return;
    // A miss already said: its end comes with the ball's fall.
    if (g.phase !== "drop" && !yes(canPlay)) {
      callOff(g);
      return;
    }
    watchTimer = later(watch, WATCH_MS);
  }

  function watchSoon() {
    if (watchTimer === null && game && !disposed) watchTimer = later(watch, WATCH_MS);
  }

  // ── a rally from start to end ──

  function newGame(friendId, rallyId, phase) {
    return {
      friendId, rallyId, phase, sent: 0, got: 0, timer: null, frame: null, flight: 0,
      scene: null, aim: null, ballAt: null, result: null, served: false,
    };
  }

  // ── a friend's serves: the budget ──

  const ran = (since, at, max) => at - since > max || at < since - CLOCK_BACK_MS;

  // Whether this serve of the friend's is heard at all (SERVE_REST_MS,
  // SERVES_PER_WINDOW); one that is counts towards the window.
  function serveHeard(friendId) {
    const at = Number(valueOf(now));
    if (!Number.isFinite(at)) return false;
    const entry = serveLog.get(friendId) || { heard: [], restSince: null };
    if (entry.restSince !== null && ran(entry.restSince, at, SERVE_REST_MS)) entry.restSince = null;
    entry.heard = entry.heard.filter((since) => !ran(since, at, SERVE_WINDOW_MS));
    const heard = entry.restSince === null && entry.heard.length < SERVES_PER_WINDOW;
    if (heard) entry.heard.push(at);
    if (entry.restSince === null && !entry.heard.length) serveLog.delete(friendId);
    else serveLog.set(friendId, entry);
    return heard;
  }

  // A rally the friend served is over: his next serve waits a while.
  function restServes(friendId) {
    const at = Number(valueOf(now));
    const entry = serveLog.get(friendId) || { heard: [], restSince: null };
    entry.restSince = Number.isFinite(at) ? at : null;
    serveLog.set(friendId, entry);
  }

  function begin(g) {
    game = g;
    petDoes("setSocial", true);
    watchSoon();
  }

  // Every way out: the ball window gone, the pet let go, the score told.
  function finish(g, result) {
    if (game !== g) return;
    game = null;
    g.flight += 1;
    g.timer = cancelTimer(g.timer);
    g.frame = cancelTimer(g.frame);
    if (!result) stopScene(g);
    ballDoes("close");
    petDoes("setSocial", false);
    watchTimer = cancelTimer(watchTimer);
    if (g.served) restServes(g.friendId);
    if (result) {
      try {
        onEnd({ friendId: g.friendId, n: result.n, winner: result.winner });
      } catch (err) {
        warn("could not report its end", err);
      }
    }
    changed();
  }

  // The n that calls the rally off without a score (see the top), or 0 when
  // the friend never heard of it.
  function offCount(g) {
    if (g.sent === 0 && g.got === 0) return 0;
    return g.got > g.sent ? Math.min(MAX_N, g.got + 1) : g.sent;
  }

  // Ended with no score: work, a visit, Cancel, a friend who stopped answering.
  function callOff(g) {
    if (game !== g) return;
    if (g.phase === "drop") {
      finish(g, g.result); // the miss was already said
      return;
    }
    const n = offCount(g);
    if (n) tell(g.friendId, { t: "ball-end", rally: g.rallyId, n });
    finish(g, null);
  }

  // Our serve never got played: the friend could not, or never answered.
  function refusedIfServed(g) {
    if (g.got !== 0 || g.sent !== 1) return;
    try {
      onRefused(g.friendId);
    } catch (err) {
      warn("could not report a refusal", err);
    }
  }

  // The scene was cut before the jab (a drag, a click): out it goes now,
  // unless what cut it took the pet for good.
  function cutBeforeLaunch(g) {
    if (game !== g || (g.phase !== "serve" && g.phase !== "catch")) return;
    if (!yes(canPlay)) {
      callOff(g);
      return;
    }
    launch(g);
  }

  function serve(friendId) {
    if (disposed) return { ok: false, reason: "off" };
    if (game) return { ok: false, reason: "playing" };
    if (typeof friendId !== "string" || !friendId) return { ok: false, reason: "unknown" };
    const b = body();
    if (!startable() || !b || !area()) return { ok: false, reason: "cannot" };
    const g = newGame(friendId, newRallyId(), "serve");
    const s = side(g);
    let begun = false;
    game = g;
    // He pokes it out of his paw towards the edge it leaves by. A scene
    // refused, or ended before playSocial returned, serves nothing.
    if (!play(g, [POKE_KEYS[s]], () => {
      if (begun) cutBeforeLaunch(g);
    }) || !g.scene) {
      if (game === g) game = null;
      return { ok: false, reason: "cannot" };
    }
    begun = true;
    begin(g);
    g.ballAt = pokePoint(b, s);
    ballDoes("show", place(g.ballAt));
    g.timer = later(() => {
      g.timer = null;
      launch(g);
    }, POKE_HIT_MS);
    changed();
    return { ok: true };
  }

  // Off his paw and out by the edge; the friend hears of it as it leaves.
  function launch(g) {
    if (game !== g || (g.phase !== "serve" && g.phase !== "catch")) return;
    g.timer = cancelTimer(g.timer);
    const a = area();
    const b = body();
    if (!a) {
      callOff(g);
      return;
    }
    const s = side(g);
    const n = g.got + 1;
    const y = round3(Y_MIN + (Y_MAX - Y_MIN) * rnd());
    const speed = speedFor(n);
    const from = g.ballAt || (b ? pokePoint(b, s) : edgePoint(a, s, y));
    g.phase = "out";
    ballDoes("show", place(from));
    fly(g, from, edgePoint(a, s, y), flyMs(speed), () => {
      ballDoes("hide");
      g.phase = "wait";
      g.sent = n;
      g.ballAt = null;
      if (!tell(g.friendId, { t: "ball", rally: g.rallyId, n, y, speed })) {
        finish(g, null);
        return;
      }
      g.timer = later(() => {
        g.timer = null;
        if (game !== g || g.phase !== "wait") return;
        callOff(g);
        refusedIfServed(g);
      }, ANSWER_MS);
      changed();
    });
  }

  // In by our edge, at the height it left the friend's, to where he catches
  // it. Aimed once: dragging him now moves the next ball, not this one.
  function comeIn(g, y, speed) {
    const a = area();
    const b = body();
    if (!a || !b) {
      callOff(g);
      return;
    }
    const kind = catchFor(y);
    const target = catchPoint(b, kind);
    const from = edgePoint(a, side(g), y);
    g.phase = "in";
    g.aim = { kind, target, width: b.width };
    ballDoes("show", place(from));
    fly(g, from, target, flyMs(speed), () => arrive(g));
    changed();
  }

  function arrive(g) {
    if (game !== g || g.phase !== "in") return;
    const { kind, target, width } = g.aim;
    const b = body();
    const at = b ? catchPoint(b, kind) : null;
    const there = !!at && Math.hypot(at.x - target.x, at.y - target.y) <= width * MOVED_BODIES;
    const miss = !there || rnd() < missChance(g.got, valueOf(personality));
    if (!miss) {
      const catchKey = CATCH_KEYS[kind];
      g.phase = "catch";
      g.ballAt = target;
      if (play(g, [catchKey, POKE_KEYS[side(g)]], () => cutBeforeLaunch(g))) {
        if (game !== g || g.phase !== "catch") return; // cut at once: already launched
        // He holds it, tosses it beside him, and pokes it away.
        g.timer = later(() => {
          g.timer = null;
          toss(g);
        }, durationOf(catchKey));
        return;
      }
      if (game !== g) return;
      // He could not take it after all (his menu, a drag): it falls.
    }
    drop(g, kind, target);
  }

  function toss(g) {
    if (game !== g || g.phase !== "catch") return;
    const b = body();
    const to = b ? pokePoint(b, side(g)) : g.ballAt;
    const from = g.ballAt;
    fly(g, from, to, POKE_HIT_MS, () => {
      g.ballAt = to;
      launch(g);
    });
  }

  // He missed ball n: the friend won. The ball bounces off him and falls
  // off the bottom of the screen, then the rally ends.
  function drop(g, kind, from) {
    const n = g.got;
    g.phase = "drop";
    g.result = { n, winner: "friend" };
    tell(g.friendId, { t: "ball-end", rally: g.rallyId, n });
    play(g, [MISS_KEYS[kind] || MISS_KEYS.body, "grumpy"], null);
    const a = area();
    const b = body();
    const inward = side(g) === "left" ? 1 : -1;
    const to = a
      ? { x: from.x + inward * (b ? b.width : 60), y: a.y + a.height + half() * 2 }
      : from;
    changed();
    fly(g, from, to, DROP_MS, () => finish(g, g.result));
  }

  // The friend missed our ball: we won. He cheers.
  // The friend missed: our last poke may still be playing (fast balls late
  // in a rally), and the cheer must not be refused for it.
  function won(g, n) {
    stopScene(g);
    finish(g, { n, winner: "me" });
    petDoes("playSocial", [{ key: "landCheer", once: true }], {});
  }

  // ── what the friend tells us ──

  function onBall(friendId, message) {
    const { rally, n, y, speed } = message;
    const g = game;
    if (g && g.friendId === friendId && g.rallyId === rally) {
      if (g.phase !== "wait" || n !== g.sent + 1) return; // out of turn: ignored
      g.timer = cancelTimer(g.timer);
      g.got = n;
      comeIn(g, y, speed);
      return;
    }
    // A ball we cannot play: one rally at a time, a friend who served too
    // often (serveHeard), a pet that cannot, or a rally we no longer know.
    // Its sender hears it is off, and no score.
    if (g || disposed || n !== 1 || !serveHeard(friendId) || !startable() || !body() || !area()) {
      if (!disposed) tell(friendId, { t: "ball-end", rally, n: Math.min(MAX_N, n + 1) });
      return;
    }
    const fresh = newGame(friendId, rally, "in");
    fresh.got = 1;
    fresh.served = true;
    begin(fresh);
    comeIn(fresh, y, speed);
  }

  function onBallEnd(friendId, message) {
    const g = game;
    if (!g || g.friendId !== friendId || g.rallyId !== message.rally) return;
    if (g.phase === "drop") return; // we missed: our own end comes with the fall
    if (g.phase === "wait" && message.n === g.sent) {
      won(g, message.n);
      return;
    }
    // The friend called it off: nothing to tell him.
    finish(g, null);
    refusedIfServed(g);
  }

  const isUnit = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
  const isCount = (v) => Number.isInteger(v) && v >= 1 && v <= MAX_N;

  function receive(friendId, message) {
    if (disposed || typeof friendId !== "string" || !friendId) return;
    if (!message || typeof message !== "object") return;
    if (typeof message.rally !== "string" || !RALLY_ID_RE.test(message.rally) || !isCount(message.n)) return;
    if (message.t === "ball") {
      if (isUnit(message.y) && isUnit(message.speed)) onBall(friendId, message);
    } else if (message.t === "ball-end") {
      onBallEnd(friendId, message);
    }
  }

  // ── for the service ──

  function cancel() {
    const g = game;
    if (!g) return false;
    callOff(g);
    return true;
  }

  // The line to the friend is gone: nobody to tell.
  function friendOffline(friendId) {
    const g = game;
    if (!g || g.friendId !== friendId) return;
    finish(g, g.phase === "drop" ? g.result : null);
  }

  function state() {
    return game ? { friendId: game.friendId, n: Math.max(game.sent, game.got) } : null;
  }

  function dispose() {
    if (disposed) return;
    const g = game;
    if (g) callOff(g);
    disposed = true;
    watchTimer = cancelTimer(watchTimer);
    serveLog.clear();
  }

  return {
    serve,
    receive,
    cancel,
    active: () => game !== null,
    state,
    friendOffline,
    dispose,
  };
}

module.exports = {
  pathTo,
  missChance,
  catchFor,
  outerSideFor,
  bodyOnScreen,
  createRally,
  ANSWER_MS,
  WATCH_MS,
  POKE_HIT_MS,
};
