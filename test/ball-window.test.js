"use strict";

// The ball's window in a ball game between friends (src/friends/ball-window.js),
// with fake windows: one at a time, 0.3 of the pet's width, never in the
// way of the mouse or the focus, out of the taskbar, and gone at the end.
// Also the page it shows (src/ball.html) and the ball's art.

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { createBallWindow } = require("../src/friends/ball-window");

const ROOT = path.resolve(__dirname, "..");
const SVG = path.join(ROOT, "assets", "svg", "clawd-friends-ball.svg");
const TOY_BALL = path.join(ROOT, "assets", "svg", "clawd-alive-toy-ball.svg");
const PAGE = path.join(ROOT, "src", "ball.html");

function harness({ platform = "linux", pet = { x: 800, y: 600, width: 200, height: 200 }, onTop = true } = {}) {
  const wins = [];
  const state = { pet, onTop };
  class Window extends EventEmitter {
    constructor(options) {
      super();
      wins.push(this);
      this.options = options;
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      this.calls = [];
      this.visible = false;
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = (handler) => { this.openHandler = handler; };
    }
    loadFile(file) {
      this.file = file;
      return Promise.resolve();
    }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.emit("closed");
    }
    isDestroyed() { return !!this.destroyed; }
    getBounds() { return { ...this.bounds }; }
    setBounds(value) {
      if (this.destroyed) throw new Error("moved a destroyed window");
      this.bounds = { ...value };
      this.calls.push(["setBounds", { ...value }]);
    }
    setIgnoreMouseEvents(ignore, options) { this.calls.push(["setIgnoreMouseEvents", ignore, options]); }
    setSkipTaskbar(value) { this.calls.push(["setSkipTaskbar", value]); }
    setAlwaysOnTop(...args) { this.calls.push(["setAlwaysOnTop", ...args]); }
    showInactive() {
      this.visible = true;
      this.calls.push(["showInactive"]);
      this.emit("show");
    }
    hide() {
      this.visible = false;
      this.calls.push(["hide"]);
    }
    isVisible() { return this.visible; }
    show() { throw new Error("the ball must never take the focus"); }
    focus() { throw new Error("the ball must never take the focus"); }
    ready() { this.emit("ready-to-show"); }
    ignoring() {
      const writes = this.calls.filter((c) => c[0] === "setIgnoreMouseEvents");
      return writes.length ? writes.at(-1)[1] : null;
    }
  }
  const shown = [];
  // Timers that run when the test flushes them.
  let queue = [];
  const timers = {
    setTimeout: (fn) => {
      const h = { fn };
      queue.push(h);
      return h;
    },
    clearTimeout: (h) => { queue = queue.filter((q) => q !== h); },
  };
  const flush = () => {
    const due = queue;
    queue = [];
    for (const h of due) h.fn();
  };
  const ball = createBallWindow({
    BrowserWindow: Window,
    getPetBounds: () => (state.pet ? { ...state.pet } : null),
    getAlwaysOnTop: () => state.onTop,
    keepOutOfTaskbar: (w) => w.setSkipTaskbar(true),
    onShown: (w) => shown.push(w),
    platform,
    timers,
  });
  const live = () => wins.filter((w) => !w.destroyed);
  return { ball, wins, live, state, shown, flush, timers };
}

test("a ball window: transparent, 0.3 of the pet's width, never focusable, never in the way of the mouse", () => {
  const { ball, wins, shown } = harness();
  assert.equal(ball.count(), 0, "nothing until a rally needs it");
  ball.show({ x: 1000, y: 500 });
  assert.equal(wins.length, 1);
  const [w] = wins;
  const o = w.options;
  assert.equal(o.width, 60, "0.3 of a 200 px pet");
  assert.equal(o.height, 60);
  assert.deepEqual([o.x, o.y], [970, 470], "centred on the point");
  assert.equal(o.transparent, true);
  assert.equal(o.frame, false);
  assert.equal(o.focusable, false);
  assert.equal(o.skipTaskbar, true);
  assert.equal(o.show, false, "shown once its page is drawn");
  assert.equal(o.hasShadow, false);
  assert.equal(o.resizable, false);
  assert.equal(o.alwaysOnTop, true);
  assert.equal(o.type, "toolbar", "like the pet on Linux");
  assert.equal(o.webPreferences.sandbox, true);
  assert.equal(o.webPreferences.nodeIntegration, false);
  assert.equal(o.webPreferences.contextIsolation, true);
  assert.equal(o.webPreferences.preload, undefined, "the page needs nothing from main");
  assert.equal(path.basename(w.file), "ball.html");
  assert.equal(w.ignoring(), true, "the mouse goes through it from the start");
  assert.deepEqual(w.openHandler(), { action: "deny" });
  const navigation = { prevented: false, preventDefault() { this.prevented = true; } };
  w.webContents.emit("will-navigate", navigation);
  assert.equal(navigation.prevented, true);
  assert.equal(w.visible, false);
  w.ready();
  assert.equal(w.visible, true);
  assert.deepEqual(shown, [w]);
  assert.ok(w.calls.some((c) => c[0] === "setSkipTaskbar" && c[1] === true), "kept out of the taskbar");
  assert.equal(ball.size(), 60);
});

test("one window for the whole rally: moved, hidden while the ball is away, shown again, closed at the end", () => {
  const { ball, wins, live } = harness();
  ball.show({ x: 1000, y: 500 });
  wins[0].ready();
  ball.move({ x: 1100.4, y: 450.6 });
  assert.deepEqual(wins[0].bounds, { x: 1070, y: 421, width: 60, height: 60 }, "whole pixels, centred");
  ball.hide();
  assert.equal(wins[0].visible, false);
  ball.show({ x: 10, y: 20 });
  ball.show({ x: 30, y: 40 });
  assert.equal(wins.length, 1, "never a second ball");
  assert.equal(wins[0].visible, true);
  assert.deepEqual(wins[0].bounds, { x: 0, y: 10, width: 60, height: 60 });
  assert.equal(ball.count(), 1);
  ball.close();
  assert.equal(ball.count(), 0);
  assert.deepEqual(live(), [], "no window left");
  ball.move({ x: 1, y: 1 });
  ball.hide();
  ball.close();
  assert.equal(wins.length, 1, "moving or hiding after the end makes nothing");
  // The next rally makes a new one, sized for the pet as it is then.
  const h = harness({ pet: { x: 0, y: 0, width: 300, height: 300 } });
  h.ball.show({ x: 0, y: 0 });
  assert.equal(h.wins[0].options.width, 90);
  h.ball.close();
  h.ball.show({ x: 0, y: 0 });
  assert.equal(h.wins.length, 2);
  assert.equal(h.live().length, 1);
});

test("shown before its page is ready, it waits; hidden meanwhile, it stays hidden", () => {
  const { ball, wins } = harness();
  ball.show({ x: 100, y: 100 });
  ball.hide();
  wins[0].ready();
  assert.equal(wins[0].visible, false);
  ball.show({ x: 100, y: 100 });
  assert.equal(wins[0].visible, true);
});

test("Linux: the mouse is let through again whenever the window moves or shows", () => {
  const { ball, wins, flush } = harness();
  ball.show({ x: 100, y: 100 });
  const w = wins[0];
  const writes = () => w.calls.filter((c) => c[0] === "setIgnoreMouseEvents").length;
  const before = writes();
  w.ready();
  flush();
  assert.equal(writes(), before + 1, "after it shows");
  w.emit("move");
  w.emit("move");
  flush();
  assert.equal(writes(), before + 2, "after it moves, once per turn");
  assert.ok(w.calls.filter((c) => c[0] === "setIgnoreMouseEvents").every((c) => c[1] === true));
  const mac = harness({ platform: "darwin" });
  mac.ball.show({ x: 1, y: 1 });
  assert.equal(mac.wins[0].options.type, "panel");
  const win = harness({ platform: "win32", onTop: false });
  win.ball.show({ x: 1, y: 1 });
  assert.equal(win.wins[0].options.type, undefined);
  assert.equal(win.wins[0].options.alwaysOnTop, false, "follows the pet's setting");
  win.wins[0].ready();
  assert.equal(win.wins[0].calls.some((c) => c[0] === "setAlwaysOnTop"), false);
  const top = harness({ platform: "win32" });
  top.ball.show({ x: 1, y: 1 });
  top.wins[0].ready();
  assert.deepEqual(top.wins[0].calls.filter((c) => c[0] === "setAlwaysOnTop"), [["setAlwaysOnTop", true, "pop-up-menu"]],
    "the pet's level, so it is drawn over him");
});

test("closing cancels a pending Linux mouse check: nothing runs after the end", () => {
  const { ball, wins, flush } = harness();
  ball.show({ x: 100, y: 100 });
  wins[0].ready();
  wins[0].emit("move");
  ball.close();
  const writes = wins[0].calls.filter((c) => c[0] === "setIgnoreMouseEvents").length;
  flush();
  assert.equal(wins[0].calls.filter((c) => c[0] === "setIgnoreMouseEvents").length, writes);
});

test("a window that dies on its own is forgotten; the next show makes another", () => {
  const { ball, wins } = harness();
  ball.show({ x: 1, y: 1 });
  wins[0].destroy();
  assert.equal(ball.count(), 0);
  ball.move({ x: 2, y: 2 });
  ball.show({ x: 3, y: 3 });
  assert.equal(wins.length, 2);
  // No pet to size it by: no window at all.
  const none = harness({ pet: null });
  none.ball.show({ x: 1, y: 1 });
  assert.deepEqual([none.wins.length, none.ball.count()], [0, 0]);
});

test("the ball's page: one picture, no script, nothing from outside", () => {
  const html = fs.readFileSync(PAGE, "utf8");
  const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html);
  assert.ok(csp, "a content security policy");
  assert.match(csp[1], /default-src 'none'/);
  assert.match(csp[1], /img-src file:/);
  assert.doesNotMatch(csp[1], /script-src/);
  assert.doesNotMatch(html, /<script/i);
  assert.match(html, /<img src="\.\.\/assets\/svg\/clawd-friends-ball\.svg"/);
});

test("the ball's art: 16x16, crisp, the toy ball's colours, nothing but shapes", () => {
  const svg = fs.readFileSync(SVG, "utf8");
  assert.match(svg, /^<svg [^>]*viewBox="0 0 16 16"/);
  assert.match(svg, /width="16" height="16"/);
  assert.match(svg, /shape-rendering="crispEdges"/);
  assert.doesNotMatch(svg, /<script|<image|<foreignObject|@font-face|font-family|<text|href=|url\(/i);
  const colours = (text) => new Set((text.match(/#[0-9A-Fa-f]{6}/g) || []).map((c) => c.toUpperCase()));
  const toy = fs.readFileSync(TOY_BALL, "utf8");
  const ballColours = ["#4FC3F7", "#0288D1", "#E1F5FE"];
  for (const colour of ballColours) assert.ok(colours(toy).has(colour), `the toy ball has ${colour}`);
  assert.deepEqual([...colours(svg)].sort(), [...ballColours].sort(), "the same blues, nothing else");
  // Every rect on whole pixels, inside the 16x16 box.
  const rects = [...svg.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)"/g)].map((m) => m.slice(1).map(Number));
  assert.ok(rects.length >= 5);
  for (const [x, y, w, h] of rects) assert.ok(x >= 0 && y >= 0 && x + w <= 16 && y + h <= 16, `${x} ${y} ${w} ${h}`);
});
