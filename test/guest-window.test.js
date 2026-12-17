"use strict";

// The window a visiting friend's Clawd lives in (src/friends/guest-window.js),
// with fake windows, a fake screen and a fake clock: where it opens, how he
// walks round the host, what a click and the menu do, how he leaves, and that
// nothing is left behind.

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const path = require("node:path");
const { fileURLToPath } = require("node:url");
const themeLoader = require("../src/theme-loader");
const { createGuestWindow, facing } = require("../src/friends/guest-window");
const { cleanName } = require("../src/friends-name");
const { PET_TINT_CATALOG } = require("../src/pet-customization-catalog");

const ROOT = path.resolve(__dirname, "..");
themeLoader.init(path.join(ROOT, "src"));
const THEME = themeLoader.loadTheme("clawd", { strict: true });
const SVG_DIR = path.join(ROOT, "assets", "svg");
const PIECE_DIR = path.join(ROOT, "assets", "accessories");

// Timers that only move when the test says so. Between two timers every
// pending promise callback runs, as it would in the real event loop.
function fakeClock(start = 10_000) {
  let time = start;
  let nextId = 1;
  const pending = new Map();
  const add = (fn, ms, repeat) => {
    const id = nextId++;
    const delay = Math.max(0, Number(ms) || 0);
    pending.set(id, { fn, at: time + delay, every: Math.max(1, delay), repeat });
    return id;
  };
  const timers = {
    setTimeout: (fn, ms) => add(fn, ms, false),
    clearTimeout: (id) => { pending.delete(id); },
    setInterval: (fn, ms) => add(fn, ms, true),
    clearInterval: (id) => { pending.delete(id); },
  };
  const settle = async () => {
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  async function advance(ms) {
    const end = time + ms;
    await settle();
    for (;;) {
      let next = null;
      for (const [id, timer] of pending) {
        if (timer.at > end) continue;
        if (!next || timer.at < next.timer.at || (timer.at === next.timer.at && id < next.id)) next = { id, timer };
      }
      if (!next) break;
      time = Math.max(time, next.timer.at);
      if (next.timer.repeat) next.timer.at = time + next.timer.every;
      else pending.delete(next.id);
      next.timer.fn();
      await settle();
    }
    time = end;
    await settle();
  }
  return { timers, now: () => time, advance, settle, count: () => pending.size };
}

const DISPLAY_A = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const DISPLAY_B = { id: 2, bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 0, width: 1920, height: 1040 } };

function harness(t, {
  platform = "linux",
  host = { x: 800, y: 600, width: 200, height: 200 },
  displays = [DISPLAY_A],
  answers = true,
  random = () => 0.3,
  theme = THEME,
} = {}) {
  const clock = fakeClock();
  const wins = [];
  const menus = [];
  const sentHome = [];
  const lost = [];
  const state = { host: { ...host }, displays: [...displays], cursor: { x: -1, y: -1 }, area: undefined };

  class Window extends EventEmitter {
    constructor(options) {
      super();
      wins.push(this);
      this.options = options;
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      this.calls = [];
      this.sent = [];
      this.moves = [];
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = {};
      this.webContents.setWindowOpenHandler = (handler) => { this.openHandler = handler; };
      this.webContents.send = (channel, value) => {
        if (this.destroyed) throw new Error("sent to a destroyed window");
        this.sent.push([channel, value]);
        // The page settles every show it is asked for (B3: guest:shown).
        if (channel === "guest:show" && answers) queueMicrotask(() => this.page("guest:shown", { seq: value.seq }));
      };
    }
    // The guest page, sending to main as itself.
    page(channel, ...args) {
      if (this.destroyed) return;
      ipcMain.emit(channel, { sender: this.webContents, senderFrame: this.webContents.mainFrame }, ...args);
    }
    ready() { this.page("guest:ready"); }
    async loadFile(file) { this.file = file; }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.emit("closed");
    }
    isDestroyed() { return !!this.destroyed; }
    getBounds() { return { ...this.bounds }; }
    setBounds(value) {
      this.bounds = { x: value.x, y: value.y, width: value.width, height: value.height };
      this.moves.push({ ...this.bounds, at: clock.now() });
    }
    setPosition(x, y) { this.setBounds({ ...this.bounds, x, y }); }
    setTitle(value) { this.title = value; }
    setAlwaysOnTop(value) { this.calls.push(["setAlwaysOnTop", value]); }
    setOpacity(value) { this.calls.push(["setOpacity", value]); }
    setSkipTaskbar(value) { this.calls.push(["setSkipTaskbar", value]); }
    setIgnoreMouseEvents(ignore, options) { this.calls.push(["setIgnoreMouseEvents", ignore, options]); }
    setShape(rects) { this.calls.push(["setShape", rects]); }
    showInactive() { this.visible = true; this.calls.push(["showInactive"]); }
    hide() { this.visible = false; this.calls.push(["hide"]); }
    isHit() { return path.basename(this.options.webPreferences.preload) === "preload-guest-hit.js"; }
    show() { throw new Error("the guest window must never take the focus"); }
    focus() { throw new Error("the guest window must never take the focus"); }
    shows() { return this.sent.filter(([channel]) => channel === "guest:show").map(([, value]) => value); }
    lastShow() { return this.shows().at(-1); }
    wears() { return this.sent.filter(([channel]) => channel === "guest:wear").map(([, value]) => value); }
    ignoring() {
      const writes = this.calls.filter((call) => call[0] === "setIgnoreMouseEvents");
      return writes.length ? writes.at(-1)[1] : null;
    }
  }

  const ipcMain = new EventEmitter();
  const screen = new EventEmitter();
  screen.getAllDisplays = () => state.displays;
  state.cursorReads = 0;
  screen.getCursorScreenPoint = () => {
    state.cursorReads += 1;
    return { ...state.cursor };
  };
  screen.getDisplayMatching = (b) => state.displays.find((d) => b.x + b.width / 2 >= d.bounds.x && b.x + b.width / 2 < d.bounds.x + d.bounds.width) || state.displays[0];
  const Menu = {
    buildFromTemplate: (items) => Object.assign([...items], {
      popup: ({ window, callback }) => menus.push({ items, window, close: callback }),
    }),
  };
  const guest = createGuestWindow({
    BrowserWindow: Window,
    ipcMain,
    screen,
    Menu,
    t: (key) => key,
    getTheme: () => theme,
    getHostBounds: () => (state.host ? { ...state.host } : null),
    getWorkArea: (b) => {
      if (state.area !== undefined) return state.area;
      const display = state.displays.find((d) => b.x + b.width / 2 >= d.bounds.x && b.x + b.width / 2 < d.bounds.x + d.bounds.width);
      return display ? { ...display.workArea } : null;
    },
    timers: clock.timers,
    now: clock.now,
    random,
    platform,
    keepOutOfTaskbar: (w) => w.setSkipTaskbar(true),
    onSendHome: () => sentHome.push(clock.now()),
    onLost: (reason) => lost.push(reason),
  });
  t.after(() => guest.close());

  async function opened(look = { head: "top-hat" }, name = "Snow") {
    const result = guest.open({ look, name });
    const win = wins.at(-1);
    win.ready();
    assert.equal(await result, true, "the guest window opens");
    await clock.settle();
    return win;
  }
  const listeners = () => ["guest:ready", "guest:shown", "guest:click", "guest:menu", "guest:pointer"]
    .reduce((sum, channel) => sum + ipcMain.listenerCount(channel), 0);
  const screenListeners = () => screen.eventNames().length;
  const hits = () => wins.filter((w) => w.isHit());
  return { guest, clock, wins, hits, menus, sentHome, lost, state, ipcMain, screen, opened, listeners, screenListeners };
}

const center = (b) => b.x + b.width / 2;
// The hit window covers his body as drawn in his window, grown to whole pixels.
function assertOverBody(hit, w, show, what) {
  const body = show.body;
  const b = w.bounds;
  const want = { left: b.x + body.left * b.width, top: b.y + body.top * b.height, right: b.x + body.right * b.width, bottom: b.y + body.bottom * b.height };
  const got = hit.bounds;
  const ok = got.x <= want.left + 1e-6 && want.left - got.x < 1
    && got.y <= want.top + 1e-6 && want.top - got.y < 1
    && got.x + got.width >= want.right - 1e-6 && got.x + got.width - want.right < 1
    && got.y + got.height >= want.bottom - 1e-6 && got.y + got.height - want.bottom < 1;
  assert.ok(ok, `${what}: hit window ${JSON.stringify(got)} over body ${JSON.stringify(want)}`);
}
const inside = (b, area) => b.x >= area.x && b.x + b.width <= area.x + area.width;
const fileOf = (show) => show && show.file;

test("facing turns an @ key towards the other Clawd", () => {
  assert.equal(facing("greet@", "right"), "greet");
  assert.equal(facing("greet@", "left"), "greetLeft");
  assert.equal(facing("shy@", "right"), "shy");
  assert.equal(facing("shy@", "left"), "shyRight");
  assert.equal(facing("poke@", "right"), "pokeRight");
  assert.equal(facing("poke@", "left"), "pokeLeft");
  assert.equal(facing("pounce@", "right"), "pounceRight");
  assert.equal(facing("pounce@", "left"), "pounceLeft");
  assert.equal(facing("content", "left"), "content");
});

test("he opens on the side with more room, inside the work area, at the host's height, without focus or taskbar", async (t) => {
  const h = harness(t);
  const result = h.guest.open({ look: { head: "top-hat" }, name: "Snow" });
  assert.equal(h.wins.length, 1);
  const w = h.wins[0];
  const o = w.options;
  assert.equal(o.type, "toolbar", "a toolbar on Linux, like the pet");
  assert.equal(o.focusable, false);
  assert.equal(o.show, false);
  assert.equal(o.skipTaskbar, true);
  assert.equal(o.transparent, true);
  assert.equal(o.frame, false);
  assert.equal(o.resizable, false);
  assert.equal(o.hasShadow, false);
  assert.equal(o.webPreferences.sandbox, true);
  assert.equal(o.webPreferences.contextIsolation, true);
  assert.equal(o.webPreferences.nodeIntegration, false);
  assert.equal(path.basename(o.webPreferences.preload), "preload-guest.js");
  assert.equal(path.basename(w.file), "guest.html");
  assert.deepEqual(w.openHandler(), { action: "deny" });
  let prevented = false;
  w.webContents.emit("will-navigate", { preventDefault: () => { prevented = true; } }, "https://example.com/");
  assert.ok(prevented, "the page cannot navigate away");
  // Same size and height as the host; the host has 800 px on the left and
  // 920 px on the right, so he stands on the right.
  assert.equal(w.bounds.width, 200);
  assert.equal(w.bounds.height, 200);
  assert.equal(w.bounds.y, 600);
  assert.ok(center(w.bounds) > center(h.state.host), "on the right");
  assert.ok(inside(w.bounds, DISPLAY_A.workArea));
  assert.equal(w.visible, undefined, "nothing on screen before the page is ready");
  w.ready();
  assert.equal(await result, true);
  assert.ok(w.visible, "shown without activation");
  assert.ok(w.calls.some((call) => call[0] === "setSkipTaskbar" && call[1] === true), "kept out of the taskbar");
  assert.equal(h.guest.side(), "right");
  assert.equal(o.title, "Snow");
  // Only one guest at a time.
  assert.equal(await h.guest.open({ look: {}, name: "Other" }), false);
  assert.equal(h.wins.length, 1);

  // A host near the right edge: he comes in on the left.
  const h2 = harness(t, { host: { x: 1600, y: 300, width: 200, height: 200 } });
  const w2 = await h2.opened();
  assert.ok(center(w2.bounds) < center(h2.state.host), "on the left, where the room is");
  assert.equal(w2.bounds.y, 300);
  assert.ok(inside(w2.bounds, DISPLAY_A.workArea));
  assert.equal(h2.guest.side(), "left");

  // On macOS a panel, on Windows a plain window.
  const mac = harness(t, { platform: "darwin" });
  mac.guest.open({ look: {}, name: "Snow" });
  assert.equal(mac.wins[0].options.type, "panel");
  const win = harness(t, { platform: "win32" });
  win.guest.open({ look: {}, name: "Snow" });
  assert.equal(win.wins[0].options.type, undefined);
  assert.equal(win.wins[0].options.focusable, false);
});

test("he opens on the side of the host his screen is on when there is room there, else on the other side", async (t) => {
  // 800 px of room on the left, 920 on the right: on his own he takes the right.
  const left = harness(t);
  const opening = left.guest.open({ look: {}, name: "Snow", side: "left" });
  const w = left.wins[0];
  w.ready();
  assert.equal(await opening, true);
  assert.ok(center(w.bounds) < center(left.state.host), "on the left, as set");
  assert.equal(w.bounds.y, 600);
  assert.ok(inside(w.bounds, DISPLAY_A.workArea));
  assert.equal(left.guest.side(), "left");

  // Either side, or anything else: the side with more room, as before.
  for (const side of [null, undefined, "up", 3]) {
    const h = harness(t);
    const opened = h.guest.open({ look: {}, name: "Snow", side });
    h.wins[0].ready();
    assert.equal(await opened, true);
    assert.equal(h.guest.side(), "right", String(side));
  }

  // Set on the right, but the host stands against the right edge: no room
  // there, so he comes in on the left, as before.
  const tight = harness(t, { host: { x: 1700, y: 300, width: 200, height: 200 } });
  const opened = tight.guest.open({ look: {}, name: "Snow", side: "right" });
  tight.wins[0].ready();
  assert.equal(await opened, true);
  assert.ok(center(tight.wins[0].bounds) < center(tight.state.host), "on the left, where the room is");
  assert.ok(inside(tight.wins[0].bounds, DISPLAY_A.workArea));
  assert.equal(tight.guest.side(), "left");
  // ...and set on the left there, he is on the left anyway.
  const same = harness(t, { host: { x: 1700, y: 300, width: 200, height: 200 } });
  const there = same.guest.open({ look: {}, name: "Snow", side: "left" });
  same.wins[0].ready();
  assert.equal(await there, true);
  assert.equal(same.guest.side(), "left");
});

test("he walks to his place at 0.8 window widths a second, facing the way he goes", async (t) => {
  const h = harness(t);
  const w = await h.opened();
  const start = { ...w.bounds };
  const host = h.state.host;
  // beside: 0.8 window widths between the two centres.
  const walked = h.guest.walk("curious", "beside");
  await h.clock.settle();
  const walk = w.lastShow();
  assert.equal(fileOf(walk), "clawd-alive-walk-curious.svg");
  assert.equal(walk.mirror, true, "mirrored when he walks to the left");
  const target = center(host) + 0.8 * 200;
  const distance = center(start) - target;
  assert.ok(distance > 100, `a real walk (${distance} px)`);
  // 160 px/s for a 200 px pet.
  await h.clock.advance(500);
  assert.ok(Math.abs(center(w.bounds) - (center(start) - 80)) <= 2, `half a second in he is at ${center(w.bounds)}`);
  assert.equal(w.bounds.y, host.y);
  // The last step of the walk comes at most one frame (16 ms) late.
  await h.clock.advance(distance / 160 * 1000 - 500 + 20);
  assert.equal(await walked, true);
  assert.ok(Math.abs(center(w.bounds) - target) <= 2, `he stops at ${center(w.bounds)}, his place is ${target}`);
  // Arrived, he stands there in his idle look.
  await h.clock.advance(10);
  assert.equal(fileOf(w.lastShow()), THEME.states.idle[0]);
  assert.equal(w.lastShow().mirror, false);

  // Going away from the host is to the right: not mirrored.
  const back = h.guest.walk("bouncy", "far");
  await h.clock.settle();
  assert.equal(fileOf(w.lastShow()), "clawd-alive-walk-bouncy.svg");
  assert.equal(w.lastShow().mirror, false);
  await h.clock.advance(20_000);
  assert.equal(await back, true);
  assert.ok(Math.abs(center(w.bounds) - (center(host) + 3 * 200)) <= 2);

  // behind: beside on the other side of the host.
  const round = h.guest.walk("tired", "behind");
  await h.clock.advance(20_000);
  assert.equal(await round, true);
  assert.ok(Math.abs(center(w.bounds) - (center(host) - 0.8 * 200)) <= 2, `behind is ${center(w.bounds)}`);
  assert.equal(h.guest.side(), "left");
  // close: 0.62 window widths, on the side he is on.
  const near = h.guest.walk("curious", "close");
  await h.clock.advance(20_000);
  assert.equal(await near, true);
  assert.ok(Math.abs(center(w.bounds) - (center(host) - 0.62 * 200)) <= 2);
  assert.equal(await h.guest.walk("swim", "beside"), false, "an unknown walk does nothing");
  assert.equal(await h.guest.walk("curious", "upstairs"), false, "an unknown place does nothing");
});

test("going behind the host he slips out of sight behind him, never walking through him", async (t) => {
  const h = harness(t);
  const w = await h.opened();
  const host = h.state.host;
  const told = () => w.sent.filter(([channel]) => channel === "guest:behind").map(([, value]) => value);
  const hitOf = () => h.hits().filter((x) => !x.destroyed).at(-1);
  // Every step: where his window was, his body there, what the page was told
  // last, and whether his hit window was up.
  const steps = [];
  const setBounds = w.setBounds.bind(w);
  w.setBounds = (value) => {
    setBounds(value);
    queueMicrotask(() => {
      const show = w.lastShow();
      const b = w.bounds;
      const body = show && show.body
        ? { left: b.x + show.body.left * b.width, right: b.x + show.body.right * b.width }
        : null;
      const hit = hitOf();
      steps.push({ bounds: { ...b }, body, behind: told().at(-1) === true, hitUp: !!hit && hit.visible === true });
    });
  };
  const beside = h.guest.walk("curious", "beside");
  await h.clock.advance(20_000);
  assert.equal(await beside, true);
  assert.equal(told().some((value) => value === true), false, "beside the host he is in sight");
  assert.equal(hitOf().visible, true, "and his hit window takes his clicks");
  // Standing, he shows the theme's idle look, as the host does: the host's
  // body is that body box, in the host's window.
  await h.clock.advance(10);
  const idle = w.lastShow();
  assert.equal(fileOf(idle), THEME.states.idle[0]);
  assert.equal(idle.mirror, false);
  const hostBody = { left: host.x + idle.body.left * host.width, right: host.x + idle.body.right * host.width };
  const sideBefore = h.guest.side();
  steps.length = 0;

  const round = h.guest.walk("curious", "behind");
  await h.clock.advance(20_000);
  assert.equal(await round, true);
  assert.notEqual(h.guest.side(), sideBefore, "he went round to the other side");
  assert.ok(steps.length > 20, `a real walk (${steps.length} steps)`);
  // Halfway his window is right over the host's: he is out of sight there.
  const gap = (step) => Math.abs(center(step.bounds) - center(host));
  const halfway = steps.reduce((best, step) => (gap(step) < gap(best) ? step : best));
  assert.ok(gap(halfway) < 10, `a step went past the host (${center(halfway.bounds)})`);
  assert.equal(halfway.behind, true, "halfway he is behind the host");
  assert.equal(halfway.hitUp, false, "and the clicks there are the host's");
  // Out of sight exactly while his body overlaps the host's: one stretch,
  // around the host's middle, shorter than his window is wide, never at
  // either end of the walk.
  const hidden = steps.filter((step) => step.behind);
  assert.ok(hidden.length > 0 && hidden.length < steps.length, `${hidden.length} of ${steps.length} steps behind`);
  const first = steps.indexOf(hidden[0]);
  assert.deepEqual(steps.slice(first, first + hidden.length), hidden, "one stretch");
  assert.equal(steps[0].behind, false);
  assert.equal(steps.at(-1).behind, false);
  for (const step of hidden) assert.equal(step.hitUp, false, `no hit window at ${step.bounds.x}`);
  const span = [Math.min(...hidden.map((step) => center(step.bounds))), Math.max(...hidden.map((step) => center(step.bounds)))];
  assert.ok(span[0] < center(host) && span[1] > center(host), `hidden around the host's middle: ${span}`);
  assert.ok(span[1] - span[0] < w.bounds.width, `hidden only while the bodies overlap: ${span}`);
  // At every step: out of sight exactly when his body overlaps the host's.
  for (const step of steps) {
    const overlaps = !!step.body && step.body.left < hostBody.right && step.body.right > hostBody.left;
    assert.equal(step.behind, overlaps, `at ${step.bounds.x}: behind ${step.behind}, bodies overlap ${overlaps}`);
  }
  assert.equal(told().at(-1), false, "beside him again, in sight");
  assert.equal(hitOf().visible, true, "and his hit window is back");

  // The host dragged onto him while he stands: behind the host, and back in
  // sight once the host moves off.
  h.state.host = { ...host, x: w.bounds.x };
  await h.clock.advance(250);
  assert.equal(told().at(-1), true, "the host on top of him hides him");
  h.state.host = { ...host };
  await h.clock.advance(250);
  assert.equal(told().at(-1), false);
  // Each change is told once.
  const count = told().length;
  await h.clock.advance(1000);
  assert.equal(told().length, count, "nothing new, nothing sent");
  assert.ok(told().every((value, i, all) => i === 0 || value !== all[i - 1]), `told only when it changed: ${told()}`);
});

test("behind the host he takes no mouse on Windows and macOS either", async (t) => {
  const h = harness(t, { platform: "win32" });
  const w = await h.opened();
  const host = { ...h.state.host };
  h.guest.play("content", { loopMs: 60_000 });
  await h.clock.settle();
  const body = w.lastShow().body;
  h.state.cursor = {
    x: w.bounds.x + ((body.left + body.right) / 2) * w.bounds.width,
    y: w.bounds.y + ((body.top + body.bottom) / 2) * w.bounds.height,
  };
  w.page("guest:pointer", { onBody: true });
  await h.clock.advance(250);
  assert.equal(w.ignoring(), false, "on him: the window takes the mouse");
  h.state.host = { ...host, x: w.bounds.x };
  await h.clock.advance(250);
  assert.equal(w.sent.filter(([channel]) => channel === "guest:behind").at(-1)[1], true);
  assert.equal(w.ignoring(), true, "behind the host the mouse goes through him");
  h.state.host = host;
  await h.clock.advance(250);
  assert.equal(w.ignoring(), false, "in sight again, he takes it again");
});

test("a host who was dragged away is followed on the next walk", async (t) => {
  const h = harness(t);
  const w = await h.opened();
  h.state.host = { x: 300, y: 450, width: 200, height: 200 };
  const walked = h.guest.walk("curious", "beside");
  await h.clock.advance(30_000);
  assert.equal(await walked, true);
  assert.ok(Math.abs(center(w.bounds) - (400 + 160)) <= 2, `he went to ${center(w.bounds)}`);
  assert.equal(w.bounds.y, 450, "at the host's new height");
});

test("plays any animation, @ keys turned towards the host, and resolves at its end", async (t) => {
  const h = harness(t);
  const w = await h.opened();
  // He is on the right of the host, so the host is on his left.
  const greeted = h.guest.play("greet@");
  let done = null;
  greeted.then((value) => { done = value; });
  await h.clock.settle();
  assert.equal(fileOf(w.lastShow()), "clawd-alive-greet-left.svg");
  assert.equal(w.lastShow().mirror, false);
  await h.clock.advance(2499);
  assert.equal(done, null, "still greeting");
  await h.clock.advance(1);
  assert.equal(done, true);
  const napped = h.guest.play("fakeNap", { loopMs: 6000 });
  await h.clock.advance(5999);
  const napping = await Promise.race([napped, Promise.resolve("still")]);
  assert.equal(napping, "still");
  await h.clock.advance(1);
  assert.equal(await napped, true);
  const before = w.shows().length;
  assert.equal(await h.guest.play("noSuchThing"), false);
  assert.equal(await h.guest.play("constructor"), false);
  assert.equal(await h.guest.play("__proto__"), false);
  assert.equal(w.shows().length, before, "nothing shown for a key without art");
  // A box animation keeps its last frame: no idle over an empty box.
  const dropped = h.guest.play("boxDrop");
  await h.clock.advance(900);
  assert.equal(await dropped, true);
  await h.clock.advance(100);
  assert.equal(fileOf(w.lastShow()), "clawd-alive-box-drop.svg");
  assert.equal(await h.guest.fly({ from: { x: 0, y: 0 }, vx: 1, vy: 0 }), false, "no flight in from an edge that is not left or right");
});

test("everything he shows or wears comes from the app's own folders", async (t) => {
  const h = harness(t);
  const w = await h.opened({ head: "top-hat", eyes: "sunglasses", neck: "scarf", back: "angel-wings", mouth: "cigarette" });
  const [{ tint, ...slots }] = w.wears();
  assert.deepEqual(Object.keys(slots).sort(), ["back", "eyes", "head", "mouth", "neck"]);
  assert.deepEqual(tint, { id: "none", filter: "" }, "no tint: his own color");
  for (const [slot, entry] of Object.entries(slots)) {
    assert.ok(entry, `${slot} is worn`);
    const file = fileURLToPath(entry.payload.assetUrl);
    assert.equal(path.dirname(file), PIECE_DIR, `${slot} comes from the accessories folder`);
    assert.equal(path.basename(file), entry.payload.assetFile);
    assert.ok(entry.attachments && entry.attachments.files, `${slot} has the theme's attachments`);
  }
  assert.equal(slots.head.attachments, THEME.customization.accessories);
  assert.equal(slots.mouth.attachments, THEME.customization.mouthAccessories);
  assert.equal(slots.neck.attachments, THEME.customization.wearables.neck);
  for (const key of ["boxDrop", "boxOut", "greet@", "content"]) {
    const played = h.guest.play(key);
    await h.clock.advance(5000);
    await played;
  }
  h.ipcMain.emit("guest:click", { sender: w.webContents, senderFrame: w.webContents.mainFrame }, { side: "left" });
  await h.clock.advance(3000);
  for (const show of w.shows()) {
    assert.equal(path.dirname(fileURLToPath(show.url)), SVG_DIR, `${show.url} is in the theme's folder`);
    assert.equal(path.basename(fileURLToPath(show.url)), show.file);
    for (const key of ["left", "top", "width", "height"]) assert.ok(Number.isFinite(show.rect[key]));
  }
  // wear() replaces the whole outfit; a piece this version does not know is left off.
  h.guest.wear({ head: "space-helmet", eyes: "../../etc/passwd", tint: "gold" });
  const { tint: gold, ...bare } = w.wears().at(-1);
  assert.deepEqual(Object.values(bare), [null, null, null, null, null]);
  assert.equal(gold.id, "gold");
  h.guest.wear({ neck: "scarf" });
  const scarf = w.wears().at(-1);
  assert.equal(scarf.neck.payload.id, "scarf");
  assert.equal(scarf.head, null);
});

test("his body color is the filter our own catalogue has for his tint id, and nothing else", async (t) => {
  const recipe = (id) => PET_TINT_CATALOG.find((entry) => entry.id === id).filter;
  const h = harness(t);
  const w = await h.opened({ head: "top-hat", tint: "gold" });
  assert.deepEqual(w.wears()[0].tint, { id: "gold", filter: recipe("gold") });
  assert.ok(recipe("gold"), "gold is a color");
  h.guest.wear({ tint: "mono" });
  assert.deepEqual(w.wears().at(-1).tint, { id: "mono", filter: recipe("mono") }, "a new look, a new color");
  // Anything that is not one of our tint ids is his own color: no CSS ever
  // comes from the network.
  for (const tint of ["neon", "hue-rotate(90deg)", "url(#x)", { id: "gold", filter: "url(#x)" }, ["gold"], 7, null, "__proto__", "none"]) {
    h.guest.wear({ tint });
    assert.deepEqual(w.wears().at(-1).tint, { id: "none", filter: "" }, JSON.stringify(tint));
  }
  // A host theme that cannot be tinted draws him in his own color, as it
  // draws the host.
  const plain = harness(t, { theme: { ...THEME, _capabilities: { ...THEME._capabilities, petTint: false } } });
  const p = await plain.opened({ tint: "gold" });
  assert.deepEqual(p.wears()[0].tint, { id: "none", filter: "" });
});

test("a hat that is not his sits over his own head until he takes it off; a new look keeps it", async (t) => {
  const h = harness(t);
  const w = await h.opened({ head: "top-hat", eyes: "sunglasses" });
  const head = () => w.wears().at(-1).head;
  assert.equal(head().payload.id, "top-hat");
  h.guest.wearHat("wizard-hat");
  assert.equal(head().payload.id, "wizard-hat", "the host's hat over his own");
  assert.equal(w.wears().at(-1).eyes.payload.id, "sunglasses", "the rest of his look stays");
  // The friend changes clothes in the middle of it: the hat he took stays on.
  h.guest.wear({ head: "beanie", neck: "scarf" });
  assert.equal(head().payload.id, "wizard-hat");
  assert.equal(w.wears().at(-1).neck.payload.id, "scarf");
  assert.equal(w.wears().at(-1).eyes, null);
  h.guest.wearHat(null);
  assert.equal(head().payload.id, "beanie", "taken off: his own again");
  // Only a piece this version knows, and never "none" over his own.
  for (const id of ["space-helmet", "../../etc/passwd", "none", 42]) {
    h.guest.wearHat(id);
    assert.equal(head().payload.id, "beanie", String(id));
  }
  h.guest.close();
  h.guest.wearHat("crown"); // gone: nothing is sent to a closed window
});

test("a click makes him react on that side, then he goes back to what he was doing", async (t) => {
  const h = harness(t);
  const w = await h.opened();
  const click = (side, win = w) => h.ipcMain.emit("guest:click", { sender: win.webContents, senderFrame: win.webContents.mainFrame }, { side });
  const curious = h.guest.play("curious");
  let done = null;
  curious.then((value) => { done = value; });
  await h.clock.advance(1000);
  click("left");
  await h.clock.settle();
  assert.equal(fileOf(w.lastShow()), "clawd-react-left.svg");
  click("right");
  await h.clock.settle();
  assert.equal(fileOf(w.lastShow()), "clawd-react-left.svg", "one reaction at a time");
  await h.clock.advance(2500);
  assert.equal(fileOf(w.lastShow()), "clawd-alive-curious.svg", "back to what he was playing");
  assert.equal(done, null, "the interrupted animation plays again in full");
  await h.clock.advance(4000);
  assert.equal(done, true);

  // In the middle of a walk he stops, reacts, and walks on to the same place.
  const walked = h.guest.walk("curious", "beside");
  await h.clock.advance(300);
  click("right");
  await h.clock.settle();
  const stopped = { ...w.bounds };
  assert.equal(fileOf(w.lastShow()), "clawd-react-right.svg");
  await h.clock.advance(2000);
  assert.deepEqual(w.bounds, stopped, "he stands still while he reacts");
  await h.clock.advance(500);
  assert.equal(fileOf(w.lastShow()), "clawd-alive-walk-curious.svg");
  await h.clock.advance(5000);
  assert.equal(await walked, true);
  assert.ok(Math.abs(center(w.bounds) - (center(h.state.host) + 160)) <= 2);

  // Standing, a click is a reaction and then idle again.
  await h.clock.advance(10);
  click("right");
  await h.clock.advance(2500);
  await h.clock.advance(10);
  assert.equal(fileOf(w.lastShow()), THEME.states.idle[0]);

  // Clicks from any other page, or on the box, do nothing.
  const count = w.shows().length;
  const stranger = new EventEmitter();
  stranger.mainFrame = {};
  h.ipcMain.emit("guest:click", { sender: stranger, senderFrame: stranger.mainFrame }, { side: "left" });
  h.ipcMain.emit("guest:click", { sender: w.webContents, senderFrame: {} }, { side: "left" });
  await h.clock.settle();
  assert.equal(w.shows().length, count);
  const box = h.guest.play("boxOut");
  await h.clock.advance(100);
  click("left");
  await h.clock.settle();
  assert.equal(fileOf(w.lastShow()), "clawd-alive-box-out.svg", "no reaction while the box is on");
  await h.clock.advance(2400);
  assert.equal(await box, true);
});

test("the menu sends him home, once", async (t) => {
  const h = harness(t);
  const w = await h.opened();
  w.page("guest:menu");
  assert.equal(h.menus.length, 1);
  const { items, window } = h.menus[0];
  assert.equal(window, w);
  const send = items.find((item) => item.label === "friendsGuestSendHome");
  assert.ok(send, items.map((item) => item.label).join());
  assert.ok(items.some((item) => item.label === "Snow" && item.enabled === false), "his name at the top");
  w.page("guest:menu");
  assert.equal(h.menus.length, 1, "one menu at a time");
  send.click();
  h.menus[0].close();
  w.page("guest:menu");
  h.menus[1].items.find((item) => item.label === "friendsGuestSendHome").click();
  assert.equal(h.sentHome.length, 1);
});

test("his name in the menu is cleaned as friends' names are, and an & in it stays an &", async (t) => {
  const nameIn = async (platform, name) => {
    const h = harness(t, { platform });
    const w = await h.opened({}, name);
    w.page("guest:menu");
    assert.equal(h.menus.length, 1, platform);
    const [first] = h.menus[0].items;
    assert.equal(first.enabled, false);
    return first.label;
  };
  // Outside macOS a lone & marks an access key: it is doubled, as the tray menu does.
  assert.equal(await nameIn("linux", "Tom & Jerry"), "Tom && Jerry");
  assert.equal(await nameIn("win32", "Tom & Jerry"), "Tom && Jerry");
  assert.equal(await nameIn("darwin", "Tom & Jerry"), "Tom & Jerry");
  // Cut after 24 whole characters, never in the middle of an emoji; marks
  // that draw nothing (bidi overrides, zero-width spaces) are gone.
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  for (const name of ["a".repeat(39) + "\u{1F600}", "\u{1F600}".repeat(30), "\u202eSnow\u200b  Ball", "   "]) {
    const label = await nameIn("linux", name);
    assert.equal(label, cleanName(name).replace(/&/g, "&&"), JSON.stringify(name));
    assert.ok(!lone.test(label), `half an emoji in ${JSON.stringify(label)}`);
  }
});

test("leave({ quick: true }) puts him in the box and lifts it away within 4 s", async (t) => {
  for (const answers of [true, false]) {
    const h = harness(t, { answers });
    const result = h.guest.open({ look: {}, name: "Snow" });
    const w = h.wins[0];
    w.ready();
    assert.equal(await result, true);
    const nap = h.guest.play("fakeNap", { loopMs: 6000 });
    await h.clock.advance(500);
    let gone = false;
    const left = h.guest.leave({ quick: true }).then(() => { gone = true; });
    assert.equal(await nap, false, "what he was doing is cut short");
    await h.clock.settle();
    assert.equal(fileOf(w.lastShow()), "clawd-alive-box-in.svg");
    assert.equal(await h.guest.play("content"), false, "nothing new once he is leaving");
    await h.clock.advance(3999);
    if (answers) assert.ok(w.shows().some((show) => show.file === "clawd-alive-box-lift.svg"), "the box is lifted away");
    await h.clock.advance(1);
    await left;
    assert.ok(gone, "gone within 4 s");
    assert.ok(w.destroyed);
    if (answers) assert.equal(h.hits().length, 1, "he had a hit window");
    assert.ok(h.wins.every((x) => x.destroyed), "no hit window left");
    assert.equal(h.clock.count(), 0, "no timer left");
    assert.equal(h.listeners(), 0);
    assert.equal(h.lost.length, 0, "leaving is not getting lost");
  }

  // Without hurry he finishes what he is doing first.
  const h = harness(t);
  const w = await h.opened();
  const greet = h.guest.play("greet@");
  const left = h.guest.leave();
  await h.clock.advance(2000);
  assert.equal(fileOf(w.lastShow()), "clawd-alive-greet-left.svg");
  await h.clock.advance(500);
  assert.equal(await greet, true);
  await h.clock.settle();
  assert.equal(fileOf(w.lastShow()), "clawd-alive-box-in.svg");
  await h.clock.advance(2600 + 1100);
  await left;
  assert.ok(w.destroyed);
});

test("close() in the middle of anything resolves false and leaves no window, timer or listener", async (t) => {
  // Each case returns { pending } so that awaiting the case does not wait for the promise.
  const cases = {
    open: async (h) => ({ pending: h.guest.open({ look: {}, name: "Snow" }) }),
    play: async (h) => { await h.opened(); return { pending: h.guest.play("fakeNap", { loopMs: 6000 }) }; },
    walk: async (h) => {
      await h.opened();
      const pending = h.guest.walk("tired", "beside");
      await h.clock.advance(200);
      return { pending };
    },
    "waiting walk": async (h) => { await h.opened(); return { pending: h.guest.walk("tired", "beside") }; },
    "shown play": async (h) => {
      await h.opened();
      const pending = h.guest.play("content");
      await h.clock.settle();
      assert.equal(h.hits().length, 1, "a hit window to close");
      return { pending };
    },
    reaction: async (h) => {
      const w = await h.opened();
      const pending = h.guest.play("content");
      await h.clock.advance(100);
      w.page("guest:click", { side: "left" });
      await h.clock.advance(100);
      return { pending };
    },
    leave: async (h) => {
      await h.opened();
      const pending = h.guest.leave({ quick: false }).then(() => false);
      await h.clock.advance(1000);
      return { pending };
    },
  };
  for (const [name, start] of Object.entries(cases)) {
    const h = harness(t, { answers: name !== "waiting walk" });
    const { pending } = await start(h);
    h.guest.close();
    assert.equal(await pending, false, `${name} resolves false`);
    assert.ok(h.wins.every((w) => w.destroyed), `${name}: no window left`);
    assert.equal(h.clock.count(), 0, `${name}: no timer left`);
    assert.equal(h.listeners(), 0, `${name}: no ipc listener left`);
    assert.equal(h.screenListeners(), 0, `${name}: no screen listener left`);
    assert.equal(h.lost.length, 0, `${name}: closing is not getting lost`);
    assert.equal(await h.guest.play("content"), false, `${name}: nothing plays after close`);
    h.guest.close();
  }
});

test("a page that never says it is ready gives up, and a window that dies is reported lost", async (t) => {
  const h = harness(t);
  const result = h.guest.open({ look: {}, name: "Snow" });
  await h.clock.advance(15_000);
  assert.equal(await result, false);
  assert.ok(h.wins[0].destroyed);
  assert.equal(h.clock.count(), 0);

  const h2 = harness(t);
  const w = await h2.opened();
  const playing = h2.guest.play("content");
  w.destroy();
  assert.equal(await playing, false);
  assert.deepEqual(h2.lost, ["gone"]);
  assert.ok(h2.wins.every((x) => x.destroyed), "the hit window goes with him");
  assert.equal(h2.clock.count(), 0);
  assert.equal(h2.listeners(), 0);
});

test("a new host size or a lost monitor puts him back beside the host on the right screen, or he is lost", async (t) => {
  // The host is resized in Settings: the guest takes the new size at the
  // same place, inside the work area.
  const h = harness(t);
  const w = await h.opened();
  const beside = h.guest.walk("curious", "beside");
  await h.clock.advance(5000);
  assert.equal(await beside, true);
  h.state.host = { x: 760, y: 520, width: 280, height: 280 };
  await h.clock.advance(1000);
  assert.equal(w.bounds.width, 280);
  assert.equal(w.bounds.height, 280);
  assert.equal(w.bounds.y, 520);
  assert.ok(Math.abs(center(w.bounds) - (900 + 0.8 * 280)) <= 2, `beside the bigger host: ${center(w.bounds)}`);
  assert.ok(inside(w.bounds, DISPLAY_A.workArea));
  assert.deepEqual(h.lost, []);

  // The monitor he stands on goes away; the host was moved to the other one.
  const h2 = harness(t, { displays: [DISPLAY_A, DISPLAY_B], host: { x: 2200, y: 500, width: 200, height: 200 } });
  const w2 = await h2.opened();
  assert.ok(w2.bounds.x >= DISPLAY_B.workArea.x);
  h2.state.displays = [DISPLAY_A];
  h2.state.host = { x: 1500, y: 500, width: 200, height: 200 };
  h2.screen.emit("display-removed", {}, DISPLAY_B);
  await h2.clock.settle();
  assert.ok(inside(w2.bounds, DISPLAY_A.workArea), `back on a screen: ${JSON.stringify(w2.bounds)}`);
  assert.equal(w2.bounds.y, 500);
  assert.ok(Math.abs(center(w2.bounds) - center(h2.state.host)) >= 0.62 * 200 - 2, "beside the host, not on him");
  assert.deepEqual(h2.lost, []);

  // A monitor goes away mid-walk: he is put where he was going.
  const h3 = harness(t, { displays: [DISPLAY_A, DISPLAY_B], host: { x: 2200, y: 500, width: 200, height: 200 } });
  const w3 = await h3.opened();
  const walking = h3.guest.walk("tired", "far");
  await h3.clock.advance(300);
  h3.state.displays = [DISPLAY_A];
  h3.state.host = { x: 600, y: 500, width: 200, height: 200 };
  h3.screen.emit("display-removed", {}, DISPLAY_B);
  assert.equal(await walking, true);
  assert.ok(inside(w3.bounds, DISPLAY_A.workArea));

  // Nowhere to stand: he is lost, once, and nothing is left.
  const h4 = harness(t);
  await h4.opened();
  const playing = h4.guest.play("content");
  h4.state.area = { x: 0, y: 0, width: 150, height: 1040 };
  h4.screen.emit("display-metrics-changed", {}, DISPLAY_A, ["workArea"]);
  assert.equal(await playing, false);
  assert.deepEqual(h4.lost, ["no-room"]);
  assert.ok(h4.wins.every((x) => x.destroyed));
  assert.equal(h4.clock.count(), 0);
  assert.equal(h4.listeners(), 0);
  assert.equal(h4.screenListeners(), 0);

  // No host any more (the pet's window is gone): lost as well.
  const h5 = harness(t);
  await h5.opened();
  h5.state.host = null;
  assert.equal(await h5.guest.walk("curious", "beside"), false);
  assert.deepEqual(h5.lost, ["no-room"]);
});

test("only his body takes the mouse: the rest of the window lets clicks through", async (t) => {
  // Linux: his window never takes the mouse (a hit window over his body does),
  // and main does not need the cursor, which XWayland may not report.
  const h = harness(t);
  const w = await h.opened();
  assert.equal(w.ignoring(), true, "click-through from the start");
  assert.deepEqual(w.calls.find((call) => call[0] === "setIgnoreMouseEvents")[2], { forward: true });
  const played = h.guest.play("content");
  await h.clock.settle();
  const body = w.lastShow().body;
  assert.ok(body && body.left > 0 && body.right < 1 && body.top > 0 && body.bottom <= 1, JSON.stringify(body));
  h.state.cursor = {
    x: w.bounds.x + ((body.left + body.right) / 2) * w.bounds.width,
    y: w.bounds.y + ((body.top + body.bottom) / 2) * w.bounds.height,
  };
  w.page("guest:pointer", { onBody: true });
  await h.clock.advance(300);
  assert.equal(w.ignoring(), true, "his own window still lets the mouse through");
  assert.equal(h.state.cursorReads, 0, "no cursor polling on Linux");
  // Native moves reset the input region on Linux; it is put back.
  w.calls.length = 0;
  w.emit("move");
  await h.clock.advance(10);
  assert.deepEqual(w.calls, [["setIgnoreMouseEvents", true, { forward: true }]]);
  await h.clock.advance(4000);
  await played;

  // Where the page hears forwarded moves, it says when the pointer is on him.
  const mac = harness(t, { platform: "darwin" });
  const m = await mac.opened();
  m.page("guest:pointer", { onBody: true });
  assert.equal(m.ignoring(), true, "no body on screen yet: nothing to catch the mouse for");
  const shown = mac.guest.play("content");
  await mac.clock.settle();
  m.page("guest:pointer", { onBody: true });
  assert.equal(m.ignoring(), false);
  m.page("guest:pointer", { onBody: false });
  assert.equal(m.ignoring(), true);
  const stranger = new EventEmitter();
  stranger.mainFrame = {};
  mac.ipcMain.emit("guest:pointer", { sender: stranger, senderFrame: stranger.mainFrame }, { onBody: true });
  assert.equal(m.ignoring(), true, "another page cannot take the mouse");
  m.page("guest:pointer", { onBody: "yes" });
  assert.equal(m.ignoring(), true);
  await mac.clock.advance(4000);
  await shown;
  assert.equal(mac.hits().length, 0, "no hit window off Linux");
  const win = harness(t, { platform: "win32" });
  await win.opened();
  const winPlay = win.guest.play("content");
  await win.clock.advance(4000);
  await winPlay;
  assert.equal(win.hits().length, 0, "no hit window off Linux");
});

test("on Linux a small hit window over his body takes his clicks and follows him everywhere", async (t) => {
  const h = harness(t);
  const w = await h.opened();
  assert.equal(h.hits().length, 0, "nothing to catch before he is on screen");
  const played = h.guest.play("content");
  await h.clock.settle();
  assert.equal(h.hits().length, 1);
  const [hit] = h.hits();
  const o = hit.options;
  assert.equal(o.type, "toolbar");
  assert.equal(o.focusable, false);
  assert.equal(o.transparent, true);
  assert.equal(o.frame, false);
  assert.equal(o.skipTaskbar, true);
  assert.equal(o.show, false);
  assert.equal(o.alwaysOnTop, true);
  assert.equal(o.webPreferences.sandbox, true);
  assert.equal(o.webPreferences.contextIsolation, true);
  assert.equal(o.webPreferences.nodeIntegration, false);
  assert.equal(path.basename(hit.file), "guest-hit.html", "a blank local page");
  assert.deepEqual(hit.openHandler(), { action: "deny" });
  let prevented = false;
  hit.webContents.emit("will-navigate", { preventDefault: () => { prevented = true; } }, "file:///etc/passwd");
  assert.ok(prevented);
  assert.ok(hit.visible, "shown without activation");
  assert.ok(hit.calls.some((call) => call[0] === "setSkipTaskbar" && call[1] === true), "kept out of the taskbar");
  assertOverBody(hit, w, w.lastShow(), "after the first animation");
  const shape = hit.calls.filter((call) => call[0] === "setShape").at(-1)[1];
  assert.deepEqual(shape, [{ x: 0, y: 0, width: hit.bounds.width, height: hit.bounds.height }]);

  // A click on it is a click on him, on that half of him.
  hit.page("guest:click", { side: "left" });
  await h.clock.settle();
  assert.equal(fileOf(w.lastShow()), "clawd-react-left.svg");
  // A right click opens his menu.
  hit.page("guest:menu");
  assert.equal(h.menus.length, 1);
  h.menus[0].items.find((item) => item.label === "friendsGuestSendHome").click();
  assert.deepEqual(h.sentHome.length, 1);
  h.menus[0].close();
  await h.clock.advance(2500 + 3500);
  assert.equal(await played, true);

  // Every step of a walk.
  const walked = h.guest.walk("curious", "beside");
  await h.clock.advance(300);
  assert.ok(w.moves.length > 3);
  assertOverBody(hit, w, w.lastShow(), "in the middle of a walk");
  await h.clock.advance(5000);
  assert.equal(await walked, true);
  assertOverBody(hit, w, w.lastShow(), "at the end of a walk");

  // A new host size puts him, and the hit window, at the new place.
  h.state.host = { x: 760, y: 520, width: 280, height: 280 };
  await h.clock.advance(200);
  assert.equal(w.bounds.width, 280);
  assertOverBody(hit, w, w.lastShow(), "after a new host size");
  assert.deepEqual(hit.calls.filter((call) => call[0] === "setShape").at(-1)[1], [{ x: 0, y: 0, width: hit.bounds.width, height: hit.bounds.height }]);
  assert.equal(h.hits().length, 1, "the same hit window all along");

  // One that dies on its own comes back with his next move.
  hit.destroy();
  const again = h.guest.walk("bouncy", "near");
  await h.clock.advance(5000);
  assert.equal(await again, true);
  const live = h.hits().filter((x) => !x.destroyed);
  assert.equal(live.length, 1);
  assertOverBody(live[0], w, w.lastShow(), "a new hit window");
  assert.deepEqual(h.lost, [], "a lost hit window is not a lost guest");

  // Other pages cannot click through his hit window's channels.
  const stranger = new EventEmitter();
  stranger.mainFrame = {};
  const count = w.shows().length;
  h.ipcMain.emit("guest:click", { sender: stranger, senderFrame: stranger.mainFrame }, { side: "left" });
  h.ipcMain.emit("guest:click", { sender: live[0].webContents, senderFrame: {} }, { side: "left" });
  await h.clock.settle();
  assert.equal(w.shows().length, count);

  h.guest.close();
  assert.ok(h.wins.every((x) => x.destroyed), "his window and the hit window are gone");
});

test("on Linux the hit window turns round with him", async (t) => {
  const theme = { ...THEME, fileHitBoxes: { ...THEME.fileHitBoxes, "clawd-alive-walk-curious.svg": { x: -1, y: 5, w: 8, h: 12 } } };
  const h = harness(t, { theme });
  const w = await h.opened();
  const toLeft = h.guest.walk("curious", "beside");
  await h.clock.advance(200);
  const [hit] = h.hits();
  assert.equal(w.lastShow().mirror, true);
  assertOverBody(hit, w, w.lastShow(), "facing left");
  assert.ok(center(hit.bounds) > center(w.bounds), "his off-centre body is on the right when he faces left");
  await h.clock.advance(5000);
  await toLeft;
  const toRight = h.guest.walk("curious", "far");
  await h.clock.advance(200);
  assert.equal(w.lastShow().mirror, false);
  assertOverBody(hit, w, w.lastShow(), "facing right");
  assert.ok(center(hit.bounds) < center(w.bounds), "and on the left when he faces right");
  await h.clock.advance(20_000);
  await toRight;
});

test("his body is mirrored with him when he faces left", async (t) => {
  // A walk whose body sits off-centre, so that mirroring shows.
  const theme = { ...THEME, fileHitBoxes: { ...THEME.fileHitBoxes, "clawd-alive-walk-curious.svg": { x: -1, y: 5, w: 8, h: 12 } } };
  const h = harness(t, { platform: "darwin", theme });
  const w = await h.opened();
  const toLeft = h.guest.walk("curious", "beside");
  await h.clock.settle();
  const left = w.lastShow();
  await h.clock.advance(5000);
  assert.equal(await toLeft, true);
  const toRight = h.guest.walk("curious", "far");
  await h.clock.settle();
  const right = w.lastShow();
  await h.clock.advance(20_000);
  assert.equal(await toRight, true);
  assert.equal(left.mirror, true);
  assert.equal(right.mirror, false);
  assert.ok(right.body.right < 0.55, `off-centre to start with: ${JSON.stringify(right.body)}`);
  assert.ok(Math.abs(left.body.left - (1 - right.body.right)) < 1e-9);
  assert.ok(Math.abs(left.body.right - (1 - right.body.left)) < 1e-9);
  assert.equal(left.body.top, right.body.top);
  assert.equal(left.body.bottom, right.body.bottom);
});

test("the guest is a companion pet for the window levels while he is on screen", async (t) => {
  const h = harness(t, { platform: "darwin" });
  assert.deepEqual(h.guest.windows(), []);
  const w = await h.opened();
  const [entry] = h.guest.windows();
  assert.equal(entry.win, w);
  assert.equal(entry.getBodyRect(), null, "no body before the first animation");
  const played = h.guest.play("content");
  await h.clock.settle();
  const rect = entry.getBodyRect();
  assert.ok(rect.x >= w.bounds.x && rect.x + rect.width <= w.bounds.x + w.bounds.width);
  entry.setDodgeFallback(true);
  assert.ok(w.calls.some((call) => call[0] === "setOpacity" && call[1] < 1));
  w.page("guest:pointer", { onBody: true });
  assert.equal(w.ignoring(), true, "stepping back lets every click through");
  entry.setDodgeFallback(false);
  assert.equal(w.calls.filter((call) => call[0] === "setOpacity").at(-1)[1], 1);
  assert.equal(w.ignoring(), false);
  await h.clock.advance(4000);
  await played;
  h.guest.close();
  assert.deepEqual(h.guest.windows(), []);
});
