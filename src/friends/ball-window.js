"use strict";

// The ball of a ball game between friends (src/friends/friends-ball.js): one
// small transparent window, 0.3 of the pet's width, that only ever shows the
// ball (src/ball.html). It never takes the mouse or the focus and stays out
// of the taskbar. show() makes it, the first time in a rally; hide() hides it
// while the ball is on the friend's screen; close() destroys it at the end.
//
// createBallWindow({ BrowserWindow, getPetBounds, getAlwaysOnTop?,
//   keepOutOfTaskbar?, onShown?, platform?, timers? })
//
//   getPetBounds() -> the pet's window, read when the window is made (its
//     size follows the pet's). onShown(win): the window just showed (the
//     macOS window levels).
//
// -> { show(point), move(point), hide(), close(), size(), count(), windows() }
//
//   Points are the ball's centre on screen. size() is the window's side in
//   px (0 with no window and no pet). count() is 0 or 1.

const path = require("node:path");
const { keepOutOfTaskbar: keepOutOfTaskbarDefault } = require("../taskbar");

const PAGE = path.join(__dirname, "..", "ball.html");
const SIZE_RATIO = 0.3;
const MIN_SIZE = 8;
// Windows: the pet's own level (src/topmost-runtime.js), so the ball in his
// paws is drawn over him, never under.
const WIN_TOPMOST_LEVEL = "pop-up-menu";

function isRect(value) {
  return !!value && ["x", "y", "width", "height"].every((key) => Number.isFinite(value[key]))
    && value.width > 0 && value.height > 0;
}

function createBallWindow({
  BrowserWindow,
  getPetBounds,
  getAlwaysOnTop = () => true,
  keepOutOfTaskbar = keepOutOfTaskbarDefault,
  onShown = () => {},
  platform = process.platform,
  timers = { setTimeout, clearTimeout },
} = {}) {
  let win = null;
  let side = 0; // the window's width and height
  let ready = false; // its page is drawn: it may show
  let wanted = false; // shown, as far as the rally knows
  let reassertTimer = null;

  function warn(what, err) {
    console.warn(`Clawd friends: the ball window ${what}:`, err && err.message ? err.message : err);
  }

  const alive = () => !!win && !win.isDestroyed();

  function sizeFromPet() {
    let pet = null;
    try {
      pet = getPetBounds();
    } catch {
      pet = null;
    }
    return isRect(pet) ? Math.max(MIN_SIZE, Math.round(pet.width * SIZE_RATIO)) : 0;
  }

  function rectAt(point, s) {
    return { x: Math.round(point.x - s / 2), y: Math.round(point.y - s / 2), width: s, height: s };
  }

  function letMouseThrough() {
    if (!alive()) return;
    try {
      win.setIgnoreMouseEvents(true);
    } catch (err) {
      warn("could not let the mouse through", err);
    }
  }

  // Some Linux window managers forget it when a window moves or shows.
  function reassertSoon() {
    if (reassertTimer !== null || !alive()) return;
    reassertTimer = timers.setTimeout(() => {
      reassertTimer = null;
      letMouseThrough();
    }, 0);
  }

  function reveal() {
    if (!alive() || !ready || !wanted || win.isVisible()) return;
    try {
      win.showInactive();
      if (platform === "win32" && getAlwaysOnTop() !== false) win.setAlwaysOnTop(true, WIN_TOPMOST_LEVEL);
      keepOutOfTaskbar(win);
      onShown(win);
    } catch (err) {
      warn("could not show", err);
    }
  }

  function forget(w) {
    if (win !== w) return;
    win = null;
    side = 0;
    ready = false;
    wanted = false;
    if (reassertTimer !== null) timers.clearTimeout(reassertTimer);
    reassertTimer = null;
  }

  function create(point) {
    const s = sizeFromPet();
    if (!s) return false;
    let w;
    try {
      w = new BrowserWindow({
        ...rectAt(point, s), show: false, frame: false, transparent: true, skipTaskbar: true,
        alwaysOnTop: getAlwaysOnTop() !== false, focusable: false, hasShadow: false, resizable: false,
        fullscreenable: false, maximizable: false, minimizable: false, autoHideMenuBar: true, title: "",
        ...(platform === "linux" ? { type: "toolbar" } : {}),
        ...(platform === "darwin" ? { type: "panel", roundedCorners: false } : {}),
        webPreferences: {
          sandbox: true, nodeIntegration: false, contextIsolation: true,
          // It moves every frame: the page must keep painting.
          backgroundThrottling: false,
        },
      });
    } catch (err) {
      warn("could not be made", err);
      return false;
    }
    win = w;
    side = s;
    ready = false;
    letMouseThrough();
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    w.webContents.on("will-navigate", (event) => event.preventDefault());
    w.webContents.on("render-process-gone", () => {
      if (win !== w) return;
      forget(w);
      try {
        if (!w.isDestroyed()) w.destroy();
      } catch {}
    });
    w.on("closed", () => forget(w));
    if (platform === "linux") for (const event of ["move", "resize", "show"]) w.on(event, reassertSoon);
    w.once("ready-to-show", () => {
      if (win !== w) return;
      ready = true;
      reveal();
    });
    w.loadFile(PAGE).catch((err) => {
      if (win === w) warn("could not load", err);
    });
    return true;
  }

  function show(point) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    if (!alive() && !create(point)) return;
    wanted = true;
    move(point);
    reveal();
  }

  function move(point) {
    if (!alive() || !point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    try {
      win.setBounds(rectAt(point, side));
    } catch (err) {
      warn("could not move", err);
    }
  }

  function hide() {
    wanted = false;
    if (!alive()) return;
    try {
      if (win.isVisible()) win.hide();
    } catch (err) {
      warn("could not hide", err);
    }
  }

  function close() {
    const w = win;
    forget(w);
    try {
      if (w && !w.isDestroyed()) w.destroy();
    } catch (err) {
      warn("could not be closed", err);
    }
  }

  return {
    show,
    move,
    hide,
    close,
    size: () => (alive() ? side : sizeFromPet()),
    count: () => (alive() ? 1 : 0),
    windows: () => (alive() ? [win] : []),
  };
}

module.exports = { createBallWindow, SIZE_RATIO };
