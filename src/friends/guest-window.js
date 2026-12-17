"use strict";

// A friend's Clawd on a visit (Clawd Amigos phase B, spec 6.2): the window
// beside the host's pet that shows him (src/guest.html), where it stands, how
// he walks round the host, what he plays and wears, what a click on him does,
// and how he leaves. The visit director (src/friends/friends-visit.js) drives
// it one beat at a time.
//
// createGuestWindow({ BrowserWindow, ipcMain, screen, Menu, t, getTheme,
//   getHostBounds, getWorkArea, timers, now, random, platform, onSendHome, onLost,
//   popupMenu?, getAlwaysOnTop?, keepOutOfTaskbar?, onShown?, onGeometryChanged?, loader? })
//
//   getHostBounds() is the host pet's window; getWorkArea(bounds) the work
//   area of the screen those bounds are on (or null). onLost(reason) says the
//   window went away on its own: "no-room" (no host, or no screen with room
//   for him beside it) or "gone" (the window or its page died). The window is
//   already closed when it is called. The optional ones: popupMenu(menu,
//   onClose) opens the menu from a focusable window on Windows, as the
//   companion pets do; onShown(win) and onGeometryChanged() are for the
//   macOS window levels (src/topmost-runtime.js).
//
//   open({ look, name, side }) -> Promise<boolean>: the window, empty, `near`
//     the host on `side` ("left" | "right": the side of the host's screen
//     the guest's own screen is on), or, with no side or no room there, on
//     the side with more room. True once the page is ready.
//   play(key, { loopMs }) -> Promise<boolean>: any companionAnimations key,
//     or an @ key turned towards the host (facing). True at its end (loopMs,
//     or the animation's duration), false when it was cut short or has no art.
//   walk(style, place) -> Promise<boolean>: "curious" | "bouncy" | "tired" to
//     "close" | "beside" | "near" | "far" (on the side he is on) or "behind"
//     (beside, on the other side). True once he is there.
//   side() -> "left" | "right": the side of the host he is on.
//   wear(look): the whole outfit and his body color, as normalizeLook
//     (src/pet-wardrobe.js) gives them.
//   wearHat(id | null): a hat that is not his (the host's, in hatHeist) over
//     his own look's head until wearHat(null); wear() keeps it on. Only a
//     head piece of the catalogue.
//   fly({ from, vx, vy, y }) -> Promise<boolean>: thrown from the friend's
//     screen (phase C): he comes in beyond the `from` edge ("left" | "right")
//     at height y (0 at the top, 1 on the host's floor line), flies and spins
//     as a throw does on the pet's own screen (src/gravity.js), lands on the
//     host's floor line, then plays landDizzy and landCheer. True once he
//     landed; false when he could not fly (no art, no host, leaving, closed).
//   leave({ quick }) -> Promise<void>: into the box, the box lifted away, the
//     window closed. Quick cuts what he is doing and is over within 4 s.
//   close(): the window goes now; every pending promise resolves false.
//   windows(): [{ win, getBodyRect, setDodgeFallback }] while he is on
//     screen, for getGuestPetWindows in src/topmost-runtime.js.
//
// The host is always in front: while his body overlaps the host's (going
// "behind", or the host dragged onto him) he is out of sight, his page fading
// him out, so he slips behind the host and never walks through him.
//
// Only his body takes the mouse. On Windows and macOS his window lets the
// mouse through and the page, which still hears forwarded moves, says when
// the pointer is on him. Linux forwards nothing, and under XWayland the
// cursor main can read is frozen away from the app's own windows, so there
// his window always lets the mouse through and a small hit window kept over
// his body takes the clicks, as the pet's own hit window does.

const path = require("node:path");
const { pathToFileURL } = require("node:url");
const themeLoader = require("../theme-loader");
const { getAssetRectScreen, fitViewBoxIntoRect, resolveViewBox } = require("../hit-geometry");
const { createHitboxRuntime, resolveHitBoxForSvg } = require("../state-hitbox-resolver");
const {
  buildPetAccessorySlotsCandidate, resolvePetTintPayload, isPetAccessoryId,
} = require("../pet-customization-catalog");
const { ENTER_MARGIN, LEAVE_MARGIN } = require("../companion-pet-hit");
const { IME_EDIT_PET_FADE_OPACITY } = require("../topmost-runtime");
const { keepOutOfTaskbar: keepOutOfTaskbarDefault } = require("../taskbar");
// His name as every friend's name is shown: cut after whole characters, with
// what draws nothing taken out.
const { cleanName } = require("../friends-name");
const { advanceThrow, getSpinTurnMs, getSpinRotation, FLIGHT } = require("../gravity");

const PAGE = path.join(__dirname, "..", "guest.html");
const PRELOAD = path.join(__dirname, "..", "preload-guest.js");
const HIT_PAGE = path.join(__dirname, "..", "guest-hit.html");
const HIT_PRELOAD = path.join(__dirname, "..", "preload-guest-hit.js");
// Every piece he wears comes from here, by its catalogue file name.
const PIECE_DIR = path.join(__dirname, "..", "..", "assets", "accessories");
const DISPLAY_EVENTS = ["display-added", "display-removed", "display-metrics-changed"];

// Where he stands beside the host: centre to centre, in window widths.
const PLACES = Object.freeze({ close: 0.62, beside: 0.8, near: 1.6, far: 3 });
const WALKS = Object.freeze({ curious: "walkCurious", bouncy: "walkBouncy", tired: "walkTired" });
// 160 px/s for a 200 px pet: a bigger pet walks faster.
const WALK_WIDTHS_PER_SECOND = 0.8;
const STEP_MS = 16;
// The page settles a show within 3 s (src/dressed-sprite.js); past this, the
// animation's clock starts whether the page said so or not.
const SHOWN_WAIT_MS = 3500;
const READY_WAIT_MS = 10_000;
// leave({ quick }) is over within 4 s, whatever the page does.
const QUICK_LEAVE_MS = 3900;
// An animation with neither a duration nor loopMs.
const DEFAULT_PLAY_MS = 3000;
const REACTION_MS = 2500;
// How often main checks the cursor against his body and the host's size.
const WATCH_MS = 100;
// With the box on there is nothing to react with; and these keep their last
// frame (CSS forwards), so no idle look is put over them.
const BOX_KEYS = new Set(["boxIn", "boxAway", "boxOut", "boxDrop", "boxLift"]);
const HOLD_KEYS = new Set(["boxIn", "boxAway", "boxDrop", "boxLift"]);
const SLOTS = Object.freeze(["back", "neck", "eyes", "head", "mouth"]);
const SAFE_SVG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.svg$/;
const SAFE_PIECE = /^[a-z][a-z0-9-]{0,63}\.svg$/;
// Thrown in, he always gets onto the screen, and no faster than a throw goes.
const FLY_MIN_SPEED = 600;
const FLY_MAX_SPEED = 3200;

// `@` keys turned towards the other Clawd (spec 6.4).
const SIDED = Object.freeze({
  "greet@": Object.freeze({ right: "greet", left: "greetLeft" }),
  "shy@": Object.freeze({ right: "shy", left: "shyRight" }),
  "poke@": Object.freeze({ right: "pokeRight", left: "pokeLeft" }),
  "pounce@": Object.freeze({ right: "pounceRight", left: "pounceLeft" }),
});

// The key for an @ animation played by a Clawd whose friend is on `side` of
// him. Any other key comes back as it is. For the host that side is
// guest.side(); for the guest, the other one.
function facing(key, side) {
  if (typeof key !== "string" || !Object.hasOwn(SIDED, key)) return key;
  return side === "left" ? SIDED[key].left : SIDED[key].right;
}

const otherSide = (side) => (side === "left" ? "right" : "left");
const centerX = (b) => b.x + b.width / 2;

function isRect(value) {
  return !!value && ["x", "y", "width", "height"].every((key) => Number.isFinite(value[key]))
    && value.width > 0 && value.height > 0;
}

function isInside(file, dir) {
  const relative = path.relative(dir, file);
  return !!relative && !relative.startsWith("..") && !path.isAbsolute(relative);
}

// His body in window fractions, from the theme's hit box for the file, laid
// out the way the page lays the art out; mirrored with him.
function bodyFor(theme, file, size, mirror) {
  const bounds = { x: 0, y: 0, width: size.width, height: size.height };
  const hitBox = resolveHitBoxForSvg(file, createHitboxRuntime(theme));
  const art = getAssetRectScreen(theme, bounds, "idle", file);
  const viewBox = resolveViewBox(theme, "idle", file);
  if (!hitBox || !art || !viewBox) return null;
  const drawn = fitViewBoxIntoRect(art, viewBox);
  const scale = drawn.w / viewBox.width;
  let left = (drawn.x + (hitBox.x - viewBox.x) * scale) / size.width;
  let right = (drawn.x + (hitBox.x - viewBox.x + hitBox.w) * scale) / size.width;
  const top = Math.max(0, (drawn.y + (hitBox.y - viewBox.y) * scale) / size.height);
  const bottom = Math.min(1, (drawn.y + (hitBox.y - viewBox.y + hitBox.h) * scale) / size.height);
  if (mirror) [left, right] = [1 - right, 1 - left];
  left = Math.max(0, left);
  right = Math.min(1, right);
  if (![left, right, top, bottom].every(Number.isFinite) || right <= left || bottom <= top) return null;
  return { left, top, right, bottom };
}

// Where the window goes for `place` on `side` of the host, or null when he
// would have to stand on the host to stay inside the work area. `exact` says
// that no screen edge pushed him in.
function spotOn(place, side, host, area, size) {
  if (area.width < size.width || area.height < size.height) return null;
  const sign = side === "left" ? -1 : 1;
  const wanted = centerX(host) + sign * PLACES[place] * size.width - size.width / 2;
  const x = Math.round(Math.min(area.x + area.width - size.width, Math.max(area.x, wanted)));
  const gap = (x + size.width / 2 - centerX(host)) * sign;
  if (gap < PLACES.close * size.width - 1) return null;
  return { x, y: Math.round(host.y), side, exact: Math.abs(x - wanted) < 1 };
}

// The place on the side asked for; else the same place on the other side;
// else as far as the screen lets him go, that side first.
function spotFor(place, side, host, area, size) {
  const here = spotOn(place, side, host, area, size);
  if (here && here.exact) return here;
  const there = spotOn(place, otherSide(side), host, area, size);
  if (there && there.exact) return there;
  return here || there;
}

// The drag pose of the host's theme: he flies in as the pet flies when thrown.
function dragFileOf(theme) {
  const entry = theme && theme.reactions && theme.reactions.drag;
  const file = entry && (entry.file || (Array.isArray(entry.files) ? entry.files[0] : null));
  return typeof file === "string" ? file : null;
}

// One frame of his flight onto the host's screen, as src/gravity.js flies a
// throw: he comes in from beyond the edge (no wall behind him and no floor
// until he is in), the far wall holds him a moment and sends him back at
// 20%, after 4 s he stops drifting, and he lands on the floor line.
function flightStep(s, ms, walls, floorY) {
  const flying = s.flying + ms;
  let { vx, vy } = s;
  if (s.holdMs > 0) {
    if (s.holdMs > ms) return { ...s, flying, holdMs: s.holdMs - ms, wall: null };
    vx = -vx * FLIGHT.wallRestitution;
  }
  if (flying >= FLIGHT.maxDriftMs && vx !== 0) {
    vx = 0;
    vy = Math.max(0, vy);
  }
  const room = s.entering ? { ...walls, minX: Math.min(walls.minX, s.x), maxX: Math.max(walls.maxX, s.x) } : walls;
  const next = advanceThrow({ x: s.x, y: s.y, vx, vy }, ms, room);
  const entering = s.entering && (next.x < walls.minX || next.x > walls.maxX);
  let { y } = next;
  let nextVy = next.vy;
  if (entering && y > floorY) {
    // Still coming in at the floor: he slides in along it.
    y = floorY;
    nextVy = 0;
  }
  const landed = !entering && ((nextVy >= 0 && y >= floorY) || flying >= FLIGHT.hardStopMs);
  const wall = entering || landed ? null : next.wall;
  return {
    x: next.x, y: landed ? floorY : y, vx: next.vx, vy: nextVy, entering, flying,
    holdMs: wall ? FLIGHT.wallImpactMs : 0, wall, landed,
  };
}

// His whole flight: one turn as he comes in (src/gravity.js's pace, done by
// the landing), 90° against the far wall and upright again as he falls.
function createFlight(start, walls, floorY) {
  let state = { ...start, entering: true, flying: 0, holdMs: 0, wall: null, landed: false };
  let predicted = FLIGHT.hardStopMs;
  for (let probe = state; probe.flying < FLIGHT.hardStopMs;) {
    probe = flightStep(probe, FLIGHT.frameMs, walls, floorY);
    if (probe.landed) {
      predicted = probe.flying;
      break;
    }
  }
  const turnMs = Math.min(getSpinTurnMs({ x: start.vx, y: start.vy }), predicted / FLIGHT.spinDoneAtLanding);
  let spin = turnMs >= FLIGHT.spinMinTurnMs ? { direction: start.vx < 0 ? -1 : 1, turnMs } : null;
  let rotation = 0;
  let righting = false;
  return {
    step(ms) {
      state = flightStep(state, ms, walls, floorY);
      if (state.landed) {
        rotation = 0;
      } else if (state.wall) {
        spin = null;
        righting = true;
        rotation = state.wall === "left" ? -90 : 90;
      } else if (spin) {
        const progress = state.flying / spin.turnMs;
        rotation = progress >= 1 ? 0 : getSpinRotation(spin.direction, progress);
        if (progress >= 1) spin = null;
      } else if (righting && state.holdMs <= 0) {
        const correction = (FLIGHT.selfRightingSpeed * ms) / 1000;
        rotation = Math.abs(rotation) <= correction ? 0 : rotation - Math.sign(rotation) * correction;
        righting = rotation !== 0;
      }
      return { x: state.x, y: state.y, rotation, landed: state.landed };
    },
  };
}

function createGuestWindow({
  BrowserWindow, ipcMain, screen, Menu, t = (key) => key, getTheme, getHostBounds, getWorkArea,
  timers = globalThis, now = Date.now, random = Math.random, platform = process.platform,
  onSendHome = () => {}, onLost = () => {},
  popupMenu = null, getAlwaysOnTop = () => true, keepOutOfTaskbar = keepOutOfTaskbarDefault,
  onShown = () => {}, onGeometryChanged = () => {}, loader = themeLoader,
} = {}) {
  let win = null; // the window, while he is here
  let ready = false; // the page said guest:ready
  let onScreen = false; // the window was shown
  let opening = null; // { resolve, timer } until the page is ready
  let size = null; // the size the window was asked to be (the host's)
  let bounds = null; // where it was asked to be
  let look = {};
  let hat = null; // a hat that is not his own, over his look's head
  let name = "Clawd";
  let home = { place: "near", side: "right" }; // where his last walk took him
  let lastSide = "right";
  let current = null; // the play or walk going on
  let reaction = null; // { timer } while he reacts to a click
  let leaving = null; // { quick, promise, resolve, timer }
  let restTimer = null;
  let idleWaiters = [];
  let seq = 0;
  let pending = null; // { seq, visual, resolve, timer }: the show the page has not settled
  let requested = null; // the visual last sent
  let shown = null; // the visual the page last settled
  let ignoringMouse = null;
  let wantsMouse = false;
  let dodgeFallback = false;
  let watchTimer = null;
  let reassertTimer = null;
  let observing = false;
  let menuOpen = false;
  let sentHome = false;
  // Linux only: the hit window over his body, the rect it was given, its shape.
  const usesHitWindow = platform === "linux";
  let hitWin = null;
  let hitRect = null;
  let hitShape = null;
  let hitShown = false;
  // The host's body (window fractions) for the theme and host size it was
  // worked out for; whether he is behind the host, and what the page last heard.
  let hostBodyMemo = null;
  let behind = false;
  let behindSent = null;

  const alive = () => !!win && !win.isDestroyed();

  function warn(what, err) {
    console.warn(`Clawd: guest window ${what}:`, err && err.message ? err.message : err);
  }

  function readHost() {
    let host = null;
    try { host = getHostBounds(); } catch (err) { warn("could not read the host", err); }
    if (!isRect(host)) return null;
    return { x: Math.round(host.x), y: Math.round(host.y), width: Math.round(host.width), height: Math.round(host.height) };
  }

  function readArea(host) {
    let area = null;
    try {
      area = typeof getWorkArea === "function" ? getWorkArea(host) : screen.getDisplayMatching(host).workArea;
    } catch (err) {
      warn("could not read the work area", err);
    }
    return isRect(area) ? area : null;
  }

  function onSomeScreen(b) {
    let displays = [];
    try { displays = screen.getAllDisplays() || []; } catch {}
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    return displays.some((display) => display && isRect(display.bounds)
      && x >= display.bounds.x && x < display.bounds.x + display.bounds.width
      && y >= display.bounds.y && y < display.bounds.y + display.bounds.height);
  }

  // ---- the art ----

  // A file of the host's own theme, as a file: URL, only from its asset folders.
  function svgUrl(theme, file) {
    if (!theme || typeof file !== "string" || !SAFE_SVG.test(file)) return null;
    let resolved = null;
    try { resolved = loader.createThemeContext(theme).resolveAssetPath(file); } catch { return null; }
    const roots = [theme._assetsDir, typeof theme._themeDir === "string" ? path.join(theme._themeDir, "assets") : null]
      .filter((root) => typeof root === "string" && root);
    if (typeof resolved !== "string" || !roots.some((root) => isInside(resolved, root))) return null;
    return pathToFileURL(resolved).href;
  }

  function animationOf(theme, key) {
    const table = theme && theme.companionAnimations;
    if (typeof key !== "string" || !table || !Object.hasOwn(table, key)) return null;
    const entry = table[key];
    const files = entry && Array.isArray(entry.files) ? entry.files.filter((file) => typeof file === "string") : [];
    if (!files.length) return null;
    const file = files[Math.min(files.length - 1, Math.floor(random() * files.length))];
    return { file, duration: Number(entry.duration) };
  }

  function visualOf(theme, file, mirror, key) {
    const url = svgUrl(theme, file);
    if (!url || !size) return null;
    const art = getAssetRectScreen(theme, { x: 0, y: 0, width: size.width, height: size.height }, "idle", file);
    if (!art || ![art.x, art.y, art.w, art.h].every(Number.isFinite) || art.w <= 0 || art.h <= 0) return null;
    return {
      key,
      file,
      url,
      mirror: !!mirror,
      rect: { left: art.x / size.width, top: art.y / size.height, width: art.w / size.width, height: art.h / size.height },
      body: bodyFor(theme, file, size, !!mirror),
    };
  }

  // Asks the page for a visual; resolves once the page settled it (guest:shown,
  // which also comes when the art failed to load), or after SHOWN_WAIT_MS.
  function display(visual) {
    if (pending) settle(false);
    if (!alive() || !ready) return Promise.resolve(false);
    const id = ++seq;
    const entry = { ...visual, seq: id };
    requested = entry;
    return new Promise((resolve) => {
      pending = { seq: id, visual: entry, resolve, timer: timers.setTimeout(() => settle(true), SHOWN_WAIT_MS) };
      sendShow(entry);
    });
  }

  function sendShow(entry) {
    try {
      win.webContents.send("guest:show", {
        seq: entry.seq, url: entry.url, file: entry.file, rect: entry.rect, mirror: entry.mirror, body: entry.body,
      });
    } catch (err) {
      warn("could not show an animation", err);
    }
  }

  function settle(seen) {
    const request = pending;
    if (!request) return;
    pending = null;
    timers.clearTimeout(request.timer);
    if (seen) {
      shown = request.visual;
      if (!shown.body) setWantsMouse(false);
      syncHit();
      syncBehind();
    }
    request.resolve(seen);
  }

  // ---- what he wears ----

  function slotsFor(theme, worn) {
    const pick = (slot) => (typeof worn[slot] === "string" ? worn[slot] : undefined);
    const { payloads } = buildPetAccessorySlotsCandidate({
      headId: pick("head"),
      mouthId: pick("mouth"),
      wearables: { eyes: pick("eyes"), neck: pick("neck"), back: pick("back") },
    }, theme);
    const custom = (theme && theme.customization) || {};
    const wearables = custom.wearables || {};
    const attachments = {
      head: custom.accessories || null,
      mouth: custom.mouthAccessories || null,
      eyes: wearables.eyes || null,
      neck: wearables.neck || null,
      back: wearables.back || null,
    };
    return Object.fromEntries(SLOTS.map((slot) => {
      const payload = payloads[slot];
      if (!payload || payload.id === "none" || typeof payload.assetFile !== "string" || !SAFE_PIECE.test(payload.assetFile)) {
        return [slot, null];
      }
      const file = path.join(PIECE_DIR, payload.assetFile);
      if (!isInside(file, PIECE_DIR)) return [slot, null];
      return [slot, { payload: { ...payload, assetUrl: pathToFileURL(file).href }, attachments: attachments[slot] }];
    }));
  }

  // His body color: the filter our own catalogue has for his tint id, as the
  // host's theme draws the host's (none when it takes no tint). Nothing from
  // the network ever becomes CSS: an id we do not know is his own color.
  function tintFor(theme, worn) {
    return resolvePetTintPayload(typeof worn.tint === "string" ? worn.tint : "none", theme);
  }

  function sendWear() {
    if (!alive() || !ready) return;
    try {
      const theme = getTheme();
      const worn = hat ? { ...look, head: hat } : look;
      win.webContents.send("guest:wear", { ...slotsFor(theme, worn), tint: tintFor(theme, look) });
    } catch (err) {
      warn("could not dress him", err);
    }
  }

  function wear(next) {
    look = next && typeof next === "object" ? { ...next } : {};
    sendWear();
  }

  function wearHat(id) {
    hat = typeof id === "string" && id !== "none" && isPetAccessoryId(id) ? id : null;
    sendWear();
  }

  // ---- where he stands ----

  function moveTo(x, y, nextSize = size) {
    size = { width: nextSize.width, height: nextSize.height };
    bounds = { x: Math.round(x), y: Math.round(y), width: size.width, height: size.height };
    if (alive()) win.setBounds(bounds);
    syncHit();
    syncBehind();
  }

  // The host's body on screen: the theme's body box for his idle look, laid
  // out in his window as the pet lays it out.
  function hostBodyOnScreen(host) {
    const theme = getTheme();
    if (!hostBodyMemo || hostBodyMemo.theme !== theme
      || hostBodyMemo.width !== host.width || hostBodyMemo.height !== host.height) {
      const file = idleFile(theme);
      let body = null;
      try {
        body = file ? bodyFor(theme, file, { width: host.width, height: host.height }, false) : null;
      } catch (err) {
        warn("could not find the host's body", err);
      }
      hostBodyMemo = { theme, width: host.width, height: host.height, body };
    }
    const body = hostBodyMemo.body;
    if (!body) return null;
    return {
      left: host.x + body.left * host.width,
      right: host.x + body.right * host.width,
      top: host.y + body.top * host.height,
      bottom: host.y + body.bottom * host.height,
    };
  }

  // Whether his body is behind the host's: the two body boxes overlap.
  function behindNow() {
    const mine = bodyOnScreen();
    const host = mine && readHost();
    const theirs = host && hostBodyOnScreen(host);
    if (!theirs) return false;
    return mine.x < theirs.right && mine.x + mine.width > theirs.left
      && mine.y < theirs.bottom && mine.y + mine.height > theirs.top;
  }

  // Tells the page, only when it changed: after every move of his, every new
  // animation (another body), and, from the watch, every move of the host's.
  function syncBehind() {
    if (!alive() || !ready) return;
    const next = behindNow();
    if (next !== behind) {
      behind = next;
      syncHit();
      updateMouse();
    }
    if (behindSent === behind) return;
    behindSent = behind;
    try {
      win.webContents.send("guest:behind", behind);
    } catch (err) {
      warn("could not hide him behind the host", err);
    }
  }

  function side() {
    const host = readHost();
    if (host && bounds) lastSide = centerX(bounds) >= centerX(host) ? "right" : "left";
    return lastSide;
  }

  // Keeps him the host's size, on a screen, with room beside the host. After a
  // new host size or a lost monitor he is put at his place on the host's
  // screen (a walk under way is then over). False, with the window closed and
  // onLost called, when there is nowhere for him.
  function fit() {
    if (!alive()) return false;
    const host = readHost();
    const area = host && readArea(host);
    if (!host || !area) return lose("no-room");
    const nextSize = { width: host.width, height: host.height };
    if (!spotFor("close", side(), host, area, nextSize)) return lose("no-room");
    const resized = nextSize.width !== size.width || nextSize.height !== size.height;
    if (!resized && onSomeScreen(bounds)) return true;
    const walking = current && current.kind === "walk" ? current : null;
    const goal = walking ? walking.goal : { place: home.place, side: side() };
    const spot = spotFor(goal.place, goal.side, host, area, nextSize);
    if (!spot) return lose("no-room");
    moveTo(spot.x, spot.y, nextSize);
    if (walking) {
      home = { place: goal.place, side: spot.side };
      walking.end(true);
    }
    try { onGeometryChanged(); } catch (err) { warn("could not report a move", err); }
    return true;
  }

  function lose(reason) {
    if (!win) return false;
    const wasOpen = !opening;
    teardown();
    if (wasOpen) {
      try { onLost(reason); } catch (err) { warn("could not report him lost", err); }
    }
    return false;
  }

  // ---- what he does ----

  function checkIdle() {
    if (current || reaction) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  function whenIdle() {
    if (!current && !reaction) return Promise.resolve();
    return new Promise((resolve) => idleWaiters.push(resolve));
  }

  // One thing at a time: a new part ends the one before (the director never
  // overlaps them), and waits for a reaction to a click to finish.
  function begin(act) {
    if (current) current.end(false);
    cancelRest();
    current = act;
    if (!reaction) act.run();
  }

  function activity(kind, key, resolve, extra) {
    const act = { kind, key, token: 0, timer: null, done: false, ...extra };
    act.stop = () => {
      act.token += 1;
      if (act.timer !== null) {
        timers.clearTimeout(act.timer);
        timers.clearInterval(act.timer);
      }
      act.timer = null;
    };
    act.pause = act.stop;
    act.end = (ok) => {
      if (act.done) return;
      act.done = true;
      act.stop();
      if (current === act) current = null;
      resolve(ok);
      if (ok) restSoon();
      checkIdle();
    };
    return act;
  }

  function startPlay(key, loopMs, internal) {
    if (!alive() || !ready || (leaving && !internal)) return Promise.resolve(false);
    if (!internal && !fit()) return Promise.resolve(false);
    const theme = getTheme();
    const resolved = typeof key === "string" && key.endsWith("@") ? facing(key, otherSide(side())) : key;
    const animation = animationOf(theme, resolved);
    const visual = animation && visualOf(theme, animation.file, false, resolved);
    if (!visual) return Promise.resolve(false);
    let ms = DEFAULT_PLAY_MS;
    if (Number.isFinite(loopMs) && loopMs > 0) ms = loopMs;
    else if (animation.duration > 0) ms = animation.duration;
    return new Promise((resolve) => {
      const act = activity("play", resolved, resolve, { internal: !!internal });
      // After a reaction to a click it plays again from the start.
      act.run = () => {
        const token = ++act.token;
        display(visual).then(() => {
          if (act.done || act.token !== token) return;
          act.timer = timers.setTimeout(() => act.end(true), ms);
        });
      };
      begin(act);
    });
  }

  function play(key, { loopMs } = {}) {
    return startPlay(key, loopMs, false);
  }

  function walk(style, place) {
    if (!alive() || !ready || leaving) return Promise.resolve(false);
    if (!Object.hasOwn(WALKS, style) || !(Object.hasOwn(PLACES, place) || place === "behind")) return Promise.resolve(false);
    if (!fit()) return Promise.resolve(false);
    const theme = getTheme();
    const animation = animationOf(theme, WALKS[style]);
    if (!animation) return Promise.resolve(false);
    const host = readHost();
    const area = host && readArea(host);
    const now0 = side();
    const goal = place === "behind" ? { place: "beside", side: otherSide(now0) } : { place, side: now0 };
    const spot = host && area ? spotFor(goal.place, goal.side, host, area, size) : null;
    if (!spot) {
      lose("no-room");
      return Promise.resolve(false);
    }
    goal.side = spot.side;
    return new Promise((resolve) => {
      const act = activity("walk", WALKS[style], resolve, { goal, facingLeft: null });
      // From wherever he is to the spot; after a reaction he walks on from there.
      act.run = () => {
        const token = ++act.token;
        const from = { x: bounds.x, y: bounds.y };
        const dx = spot.x - from.x;
        const dy = spot.y - from.y;
        const distance = Math.hypot(dx, dy);
        if (distance < 0.5) {
          home = { ...goal };
          act.end(true);
          return;
        }
        if (dx !== 0 || act.facingLeft === null) act.facingLeft = dx < 0;
        const visual = visualOf(getTheme(), animation.file, act.facingLeft, WALKS[style]);
        if (!visual) {
          act.end(false);
          return;
        }
        display(visual).then(() => {
          if (act.done || act.token !== token) return;
          const duration = distance / ((WALK_WIDTHS_PER_SECOND * size.width) / 1000);
          const startedAt = now();
          act.timer = timers.setInterval(() => {
            if (act.done || act.token !== token) return;
            const progress = Math.min(1, Math.max(0, (now() - startedAt) / duration));
            moveTo(from.x + dx * progress, from.y + dy * progress);
            if (progress < 1) return;
            home = { ...goal };
            act.end(true);
            try { onGeometryChanged(); } catch (err) { warn("could not report a move", err); }
          }, STEP_MS);
        });
      };
      begin(act);
    });
  }

  function idleFile(theme) {
    const files = theme && theme.states && theme.states.idle;
    return Array.isArray(files) && typeof files[0] === "string" ? files[0] : null;
  }

  function cancelRest() {
    if (restTimer !== null) timers.clearTimeout(restTimer);
    restTimer = null;
  }

  // After a part, unless the next one comes at once, he stands in his idle
  // look; the box keeps its last frame.
  function restSoon() {
    cancelRest();
    if (alive()) restTimer = timers.setTimeout(rest, 0);
  }

  function rest() {
    restTimer = null;
    if (!alive() || !ready || current || reaction || leaving) return;
    if (requested && HOLD_KEYS.has(requested.key)) return;
    if (requested && requested.key === "idle" && !requested.mirror) return;
    const theme = getTheme();
    const file = idleFile(theme);
    const visual = file && visualOf(theme, file, false, "idle");
    if (visual) display(visual);
  }

  // A click on him: the reaction of that side, then back to what he was
  // doing. Not while the box is on or he is leaving, and one at a time.
  function react(clicked) {
    if (!alive() || !ready || reaction || leaving) return;
    if (current && current.kind === "fly") return; // nothing to react with in the air
    const doing = current ? current.key : requested && requested.key;
    if (doing && BOX_KEYS.has(doing)) return;
    const theme = getTheme();
    const reactions = theme && theme.reactions;
    const entry = reactions && reactions[clicked === "left" ? "clickLeft" : "clickRight"];
    const file = entry && (entry.file || (Array.isArray(entry.files) ? entry.files[0] : null));
    const visual = file && visualOf(theme, file, false, "react");
    if (!visual) return;
    const ms = Number(entry.duration) > 0 ? Number(entry.duration) : REACTION_MS;
    cancelRest();
    if (current) current.pause();
    const mine = { timer: null };
    reaction = mine;
    display(visual).then(() => {
      if (reaction !== mine) return;
      mine.timer = timers.setTimeout(() => endReaction(mine), ms);
    });
  }

  function endReaction(mine) {
    if (reaction !== mine) return;
    dropReaction();
    if (current) current.run();
    else {
      restSoon();
      checkIdle();
    }
  }

  function dropReaction() {
    if (!reaction) return;
    if (reaction.timer !== null) timers.clearTimeout(reaction.timer);
    reaction = null;
  }

  function leave({ quick = false } = {}) {
    if (!alive() || !ready) {
      teardown();
      return Promise.resolve();
    }
    if (leaving) {
      if (quick) hurry();
      return leaving.promise;
    }
    let done;
    const promise = new Promise((resolve) => { done = resolve; });
    leaving = { quick: false, promise, resolve: done, timer: null };
    if (quick) hurry();
    (async () => {
      await whenIdle();
      if (!alive()) return;
      if (await startPlay("boxIn", undefined, true)) await startPlay("boxLift", undefined, true);
      teardown();
    })().catch((err) => {
      warn("could not leave", err);
      teardown();
    });
    return promise;
  }

  function hurry() {
    if (!leaving || leaving.quick) return;
    leaving.quick = true;
    leaving.timer = timers.setTimeout(teardown, QUICK_LEAVE_MS);
    dropReaction();
    if (current && !current.internal) current.end(false);
    checkIdle();
  }

  // ---- the mouse ----

  function bodyIn(b) {
    const body = shown.body;
    return {
      x: b.x + body.left * b.width,
      y: b.y + body.top * b.height,
      width: (body.right - body.left) * b.width,
      height: (body.bottom - body.top) * b.height,
    };
  }

  // The body in screen coordinates, or null before the first animation.
  function bodyOnScreen() {
    if (!alive() || !shown || !shown.body) return null;
    return bodyIn(win.getBounds());
  }

  function setIgnoring(ignore, force = false) {
    if (!alive() || (!force && ignoringMouse === ignore)) return;
    win.setIgnoreMouseEvents(ignore, { forward: true });
    // Written after the native call: a failed one is tried again next time.
    ignoringMouse = ignore;
  }

  // Only his body takes the mouse; everywhere else in the window it goes
  // through to whatever is behind. On Linux the hit window takes it instead.
  function updateMouse() {
    setIgnoring(usesHitWindow || dodgeFallback || behind || !wantsMouse);
  }

  function setWantsMouse(on) {
    wantsMouse = !!on && !!bodyOnScreen();
    updateMouse();
  }

  // A window that walks moves under a still pointer, and Windows can lose the
  // page's mouseleave, so main also checks the cursor itself, with the page's
  // margins (not on Linux, where the hit window takes the clicks).
  function judgeCursor() {
    const rect = bodyOnScreen();
    if (!rect) {
      setWantsMouse(false);
      return;
    }
    let point = null;
    try { point = screen.getCursorScreenPoint(); } catch { return; }
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    const margin = wantsMouse ? LEAVE_MARGIN : ENTER_MARGIN;
    setWantsMouse(point.x >= rect.x - margin && point.x <= rect.x + rect.width + margin
      && point.y >= rect.y - margin && point.y <= rect.y + rect.height + margin);
  }

  function watch() {
    if (!alive() || !ready) return;
    const host = readHost();
    if (host && size && (host.width !== size.width || host.height !== size.height) && !fit()) return;
    syncBehind();
    if (!usesHitWindow) judgeCursor();
  }

  // Native moves and resizes reset a Linux window's input region; the
  // click-through is put back once they are done, as for the pet's window.
  function reassertSoon() {
    if (reassertTimer !== null || !alive() || ignoringMouse !== true) return;
    reassertTimer = timers.setTimeout(() => {
      reassertTimer = null;
      if (alive() && ignoringMouse === true) setIgnoring(true, true);
    }, 0);
  }

  // ---- the Linux hit window ----

  // His body on screen in whole pixels, from where his window was put.
  function hitRectNow() {
    if (!alive() || !bounds || !shown || !shown.body) return null;
    const body = bodyIn(bounds);
    const x = Math.floor(body.x);
    const y = Math.floor(body.y);
    const width = Math.max(1, Math.ceil(body.x + body.width) - x);
    const height = Math.max(1, Math.ceil(body.y + body.height) - y);
    return { x, y, width, height };
  }

  function createHitWindow(rect) {
    let h;
    try {
      h = new BrowserWindow({
        ...rect, title: name, show: false, frame: false, transparent: true, skipTaskbar: true,
        alwaysOnTop: !!getAlwaysOnTop(), focusable: false, hasShadow: false, resizable: false,
        fullscreenable: false, maximizable: false, minimizable: false, autoHideMenuBar: true,
        type: "toolbar",
        webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, preload: HIT_PRELOAD },
      });
    } catch (err) {
      warn("could not create its hit window", err);
      return null;
    }
    h.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    h.webContents.on("will-navigate", (event) => event.preventDefault());
    // A hit window that dies on its own comes back with the next move or animation.
    const forget = () => {
      if (hitWin !== h) return;
      hitWin = null;
      hitRect = null;
      hitShape = null;
      hitShown = false;
      if (!h.isDestroyed()) h.destroy();
    };
    h.on("closed", forget);
    h.webContents.on("render-process-gone", forget);
    h.loadFile(HIT_PAGE).catch((err) => {
      if (hitWin === h) warn("could not load its hit window", err);
    });
    return h;
  }

  // Keeps the hit window exactly over his body: after every animation (a new
  // file's body, facing either way), every step of a walk and every move.
  function syncHit() {
    if (!usesHitWindow || !alive() || !onScreen) return;
    // Behind the host, the clicks there are the host's.
    const rect = behind ? null : hitRectNow();
    if (!rect) {
      if (hitWin && hitShown && !hitWin.isDestroyed()) hitWin.hide();
      hitShown = false;
      return;
    }
    if (!hitWin || hitWin.isDestroyed()) {
      hitWin = createHitWindow(rect);
      hitRect = null;
      hitShape = null;
      hitShown = false;
      if (!hitWin) return;
    }
    try {
      if (!hitRect || hitRect.x !== rect.x || hitRect.y !== rect.y || hitRect.width !== rect.width || hitRect.height !== rect.height) {
        hitWin.setBounds(rect);
        hitRect = rect;
      }
      // A native hit region the size of the window, as on the pet's hit window.
      if (!hitShape || hitShape.width !== rect.width || hitShape.height !== rect.height) {
        hitWin.setShape([{ x: 0, y: 0, width: rect.width, height: rect.height }]);
        hitShape = { width: rect.width, height: rect.height };
      }
      if (!hitShown) {
        hitWin.showInactive();
        hitShown = true;
        keepOutOfTaskbar(hitWin);
      }
    } catch (err) {
      warn("could not move its hit window", err);
    }
  }

  function closeHitWindow() {
    const h = hitWin;
    hitWin = null;
    hitRect = null;
    hitShape = null;
    hitShown = false;
    try {
      if (h && !h.isDestroyed()) h.destroy();
    } catch (err) {
      warn("could not close its hit window", err);
    }
  }

  function setDodgeFallback(on) {
    dodgeFallback = !!on;
    if (alive()) win.setOpacity(on ? IME_EDIT_PET_FADE_OPACITY : 1);
    updateMouse();
  }

  function windows() {
    if (!alive() || !onScreen) return [];
    return [{ win, getBodyRect: () => bodyOnScreen(), setDodgeFallback }];
  }

  // ---- the menu ----

  function sendHome() {
    if (sentHome) return;
    sentHome = true;
    try { onSendHome(); } catch (err) { warn("could not send him home", err); }
  }

  // His name comes from the network: outside macOS a lone "&" would mark an
  // access key, so it is doubled, as in the tray menu (src/menu.js).
  function menuText(text) {
    return platform === "darwin" ? text : text.replace(/&/g, "&&");
  }

  function openMenu() {
    if (!alive() || !ready || menuOpen) return;
    menuOpen = true;
    const onClose = () => { menuOpen = false; };
    try {
      const menu = Menu.buildFromTemplate([
        { label: menuText(name), enabled: false },
        { label: t("friendsGuestSendHome"), click: sendHome },
      ]);
      if (platform === "win32" && typeof popupMenu === "function") {
        // On Windows a menu from an app that is not in front stays open when
        // the user clicks elsewhere, so it opens from a focusable window.
        if (!popupMenu(menu, onClose)) menuOpen = false;
      } else {
        menu.popup({ window: win, callback: onClose });
      }
    } catch (err) {
      menuOpen = false;
      warn("could not open the menu", err);
    }
  }

  // ---- the page ----

  function fromPage(event) {
    return alive() && !!event && event.sender === win.webContents && event.senderFrame === event.sender.mainFrame;
  }

  // A click or a right click comes from his page or, on Linux, his hit window.
  function fromHim(event) {
    if (fromPage(event)) return true;
    return alive() && !!event && !!hitWin && !hitWin.isDestroyed()
      && event.sender === hitWin.webContents && event.senderFrame === event.sender.mainFrame;
  }

  function onReady(event) {
    if (!fromPage(event)) return;
    ready = true;
    // A new page starts empty and with the pointer outside him.
    wantsMouse = false;
    shown = null;
    setIgnoring(true, true);
    sendWear();
    if (requested) sendShow(requested);
    behindSent = null; // a new page shows him
    syncBehind();
    if (!onScreen) {
      onScreen = true;
      win.showInactive();
      try { keepOutOfTaskbar(win); } catch (err) { warn("could not stay out of the taskbar", err); }
      watchTimer = timers.setInterval(watch, WATCH_MS);
      try { onShown(win); } catch (err) { warn("could not report the window", err); }
    }
    syncHit();
    if (opening) {
      const { resolve, timer } = opening;
      opening = null;
      timers.clearTimeout(timer);
      resolve(true);
    }
  }

  function onShownMessage(event, value) {
    if (!fromPage(event) || !value || !Number.isSafeInteger(value.seq)) return;
    if (pending && value.seq === pending.seq) settle(true);
  }

  function onClick(event, value) {
    if (!fromHim(event) || !value || (value.side !== "left" && value.side !== "right")) return;
    react(value.side);
  }

  function onMenu(event) {
    if (fromHim(event)) openMenu();
  }

  function onPointer(event, value) {
    if (usesHitWindow || !fromPage(event) || !value || typeof value.onBody !== "boolean") return;
    setWantsMouse(value.onBody);
  }

  function onDisplays() {
    if (alive() && ready) fit();
  }

  function observe(active) {
    if (observing === active) return;
    observing = active;
    const method = active ? "on" : "removeListener";
    ipcMain[method]("guest:ready", onReady);
    ipcMain[method]("guest:shown", onShownMessage);
    ipcMain[method]("guest:click", onClick);
    ipcMain[method]("guest:menu", onMenu);
    ipcMain[method]("guest:pointer", onPointer);
    for (const event of DISPLAY_EVENTS) screen[method](event, onDisplays);
  }

  // ---- the window ----

  function open({ look: worn = {}, name: who, side: from = null } = {}) {
    if (win) return Promise.resolve(false);
    const theme = typeof getTheme === "function" ? getTheme() : null;
    const host = readHost();
    const area = host && readArea(host);
    if (!theme || !host || !area) return Promise.resolve(false);
    const nextSize = { width: host.width, height: host.height };
    // The side his screen is on; else the one with more room. spotFor goes
    // to the other side when there is no room for `near` on this one.
    let preferred = from === "left" || from === "right" ? from : null;
    if (!preferred) {
      const roomLeft = host.x - area.x;
      const roomRight = area.x + area.width - (host.x + host.width);
      preferred = roomRight > roomLeft ? "right" : "left";
      if (roomRight === roomLeft) preferred = random() < 0.5 ? "left" : "right";
    }
    const spot = spotFor("near", preferred, host, area, nextSize);
    if (!spot) return Promise.resolve(false);

    look = worn && typeof worn === "object" ? { ...worn } : {};
    name = cleanName(who);
    home = { place: "near", side: spot.side };
    lastSide = spot.side;
    size = nextSize;
    bounds = { x: spot.x, y: spot.y, width: size.width, height: size.height };
    ready = false;
    onScreen = false;
    requested = null;
    shown = null;
    ignoringMouse = null;
    wantsMouse = false;
    dodgeFallback = false;
    menuOpen = false;
    sentHome = false;

    let w;
    try {
      w = new BrowserWindow({
        ...bounds, title: name, show: false, frame: false, transparent: true, skipTaskbar: true,
        alwaysOnTop: !!getAlwaysOnTop(), focusable: false, hasShadow: false, resizable: false,
        fullscreenable: false, maximizable: false, minimizable: false, autoHideMenuBar: true,
        ...(platform === "linux" ? { type: "toolbar" } : {}),
        ...(platform === "darwin" ? { type: "panel", roundedCorners: false } : {}),
        webPreferences: {
          sandbox: true, nodeIntegration: false, contextIsolation: true, preload: PRELOAD,
          // Main keeps his clock; the page still has to paint him on time.
          backgroundThrottling: false,
        },
      });
    } catch (err) {
      warn("could not be created", err);
      return Promise.resolve(false);
    }
    win = w;
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    w.webContents.on("will-navigate", (event) => event.preventDefault());
    w.webContents.on("render-process-gone", () => {
      if (win === w) lose("gone");
    });
    w.on("closed", () => {
      if (win === w) lose("gone");
    });
    if (platform === "linux") for (const event of ["move", "resize", "show"]) w.on(event, reassertSoon);
    observe(true);
    const result = new Promise((resolve) => {
      opening = { resolve, timer: timers.setTimeout(() => teardown(), READY_WAIT_MS) };
    });
    w.loadFile(PAGE).catch((err) => {
      if (win !== w || !opening) return;
      warn("could not load", err);
      teardown();
    });
    return result;
  }

  // Everything goes: the window, every timer and listener; whatever was
  // waiting resolves false.
  function teardown() {
    const w = win;
    if (!w) return;
    win = null;
    ready = false;
    observe(false);
    if (opening) {
      const { resolve, timer } = opening;
      opening = null;
      timers.clearTimeout(timer);
      resolve(false);
    }
    if (current) current.end(false);
    dropReaction();
    cancelRest();
    if (pending) settle(false);
    if (watchTimer !== null) timers.clearInterval(watchTimer);
    watchTimer = null;
    if (reassertTimer !== null) timers.clearTimeout(reassertTimer);
    reassertTimer = null;
    if (leaving) {
      const { resolve, timer } = leaving;
      leaving = null;
      timers.clearTimeout(timer);
      resolve();
    }
    checkIdle();
    closeHitWindow();
    onScreen = false;
    requested = null;
    shown = null;
    behind = false;
    behindSent = null;
    try {
      if (!w.isDestroyed()) w.destroy();
    } catch (err) {
      warn("could not be closed", err);
    }
  }

  function close() {
    teardown();
  }

  // ---- thrown in (phase C) ----

  let rotationSent = 0;
  function sendRotation(degrees) {
    const rounded = Math.round(degrees * 10) / 10;
    if (rounded === rotationSent || !alive()) return;
    rotationSent = rounded;
    try {
      win.webContents.send("guest:rotation", rounded);
    } catch (err) {
      warn("could not turn him", err);
    }
  }

  function fly({ from, vx, vy, y } = {}) {
    if (!alive() || !ready || leaving || (from !== "left" && from !== "right")) return Promise.resolve(false);
    const host = readHost();
    const area = host && readArea(host);
    const theme = getTheme();
    const file = dragFileOf(theme);
    if (!host || !area || !file || area.width < host.width || area.height < host.height) return Promise.resolve(false);
    const nextSize = { width: host.width, height: host.height };
    size = nextSize;
    const visual = visualOf(theme, file, false, "fly");
    if (!visual) return Promise.resolve(false);
    const body = visual.body || { left: 0, right: 1 };
    // His body stops at the screen's edges, as the pet's does.
    const walls = {
      minX: area.x - body.left * nextSize.width,
      maxX: area.x + area.width - body.right * nextSize.width,
      minY: area.y,
    };
    const floorY = Math.max(walls.minY, host.y);
    const inward = from === "left" ? 1 : -1;
    const speed = Math.min(FLY_MAX_SPEED, Math.max(FLY_MIN_SPEED, Math.abs(Number(vx)) || 0));
    const height = Number.isFinite(y) ? Math.min(1, Math.max(0, y)) : 0.5;
    const start = {
      // Just beyond the edge: his body out of sight, on its way in.
      x: from === "left" ? area.x - body.right * nextSize.width : area.x + area.width - body.left * nextSize.width,
      y: walls.minY + height * (floorY - walls.minY),
      vx: inward * speed,
      vy: Number.isFinite(vy) ? Math.min(FLY_MAX_SPEED, Math.max(-FLY_MAX_SPEED, vy)) : 0,
    };
    return new Promise((resolve) => {
      const act = activity("fly", "fly", resolve);
      const stop = act.stop;
      // However it ends, he is upright again.
      act.stop = () => {
        stop();
        sendRotation(0);
      };
      act.pause = act.stop;
      act.run = () => {
        const token = ++act.token;
        moveTo(start.x, start.y, nextSize);
        display(visual).then(() => {
          if (act.done || act.token !== token) return;
          const flight = createFlight(start, walls, floorY);
          let last = now();
          act.timer = timers.setInterval(() => {
            if (act.done || act.token !== token) return;
            const at = now();
            const frame = flight.step(Math.min(FLIGHT.maxFrameMs, Math.max(0, at - last)));
            last = at;
            moveTo(frame.x, frame.y);
            sendRotation(frame.rotation);
            if (!frame.landed) return;
            home = { place: home.place, side: side() };
            act.end(true);
            try { onGeometryChanged(); } catch (err) { warn("could not report a move", err); }
          }, STEP_MS);
        });
      };
      begin(act);
    }).then(async (landed) => {
      if (!landed) return false;
      await startPlay("landDizzy", undefined, false);
      await startPlay("landCheer", undefined, false);
      return true;
    });
  }

  return { open, play, walk, side, wear, wearHat, fly, leave, close, windows };
}

module.exports = { createGuestWindow, facing, PLACES };
