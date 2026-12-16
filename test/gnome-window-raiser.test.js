"use strict";

const { describe, it, test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { buildRaiseRequest, createGnomeWindowRaiser, readAncestry } = require("../src/gnome-window-raiser");

const EXTENSION = path.join(__dirname, "..", "extensions", "gnome-shell", "clawd-pointer@clawd-on-desk");
const loadPicker = () => import(`data:text/javascript,${encodeURIComponent(
  fs.readFileSync(path.join(EXTENSION, "windowPicker.js"), "utf8"))}`);

const PROC = {
  900: "900 (claude) S 800 1",
  800: "800 (zsh) S 700 1",
  700: "700 (ptyxis-agent) S 600 1",
  600: "600 (my (odd) name) S 1 1",
};
const readFile = (file) => {
  const pid = /^\/proc\/(\d+)\/stat$/.exec(file)[1];
  if (!PROC[pid]) throw new Error("ENOENT");
  return PROC[pid];
};

function harness({ greeting = "v 3\n", reply = (id) => `raised ${id} 1\n`, refuse = false, ...options } = {}) {
  const sockets = [];
  const timers = [];
  const h = { sockets, timers, changes: [], greeting, reply, refuse };
  h.raiser = createGnomeWindowRaiser({
    supported: true,
    socketPath: "/run/clawd-pointer.sock",
    readFile,
    onAvailabilityChange: (on) => h.changes.push(on),
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer; },
    clearTimer: (timer) => { if (timer) timer.cleared = true; },
    connect: () => {
      const socket = new EventEmitter();
      Object.assign(socket, { sent: [], destroyed: false, destroy() { this.destroyed = true; } });
      socket.write = (text) => {
        socket.sent.push(text);
        const id = /^raise (\d+) /.exec(text)[1];
        if (h.reply) socket.emit("data", `5 5 0\n${h.reply(id)}`);
      };
      sockets.push(socket);
      queueMicrotask(() => {
        if (h.refuse) socket.emit("error", new Error("ECONNREFUSED"));
        else socket.emit("data", h.greeting);
      });
      return socket;
    },
    ...options,
  });
  h.settle = () => new Promise((resolve) => setImmediate(resolve));
  h.fire = (ms) => { const timer = timers.find((t) => t.ms === ms && !t.cleared); timer.cleared = true; timer.fn(); };
  return h;
}

describe("GNOME window raiser", () => {
  it("is available once an extension that can raise answers, and asks it", async () => {
    const h = harness();
    assert.equal(h.raiser.canRaise(), false);
    h.raiser.start();
    await h.settle();
    assert.equal(h.raiser.canRaise(), true);
    assert.deepEqual(h.changes, [true]);
    const reasons = [];
    h.raiser.raise({ sourcePid: 800, pidChain: [900, 800], cwd: "/home/a/proj" }, (r) => reasons.push(r));
    assert.deepEqual(reasons, ["raised"]);
    const sent = h.sockets.at(-1).sent[0];
    assert.match(sent, /^raise 1 \{.*\}\n$/);
    assert.deepEqual(JSON.parse(sent.replace(/^raise 1 /, "")).pids, [800, 900, 700, 600]);
    assert.ok(h.sockets.every((s) => s.destroyed), "no connection stays open");
  });

  it("stays unavailable with an older extension, none at all, or another desktop", async () => {
    for (const options of [{ greeting: "v 2\n" }, { greeting: "10 10 0\n" }, { refuse: true }, { supported: false }]) {
      const h = harness(options);
      h.raiser.start();
      await h.settle();
      assert.equal(h.raiser.canRaise(), false, JSON.stringify(options));
      const reasons = [];
      h.raiser.raise({ sourcePid: 800 }, (r) => reasons.push(r));
      assert.deepEqual(reasons, ["unavailable"]);
    }
  });

  it("tells a window it could not find from an extension that went away", async () => {
    const h = harness({ reply: (id) => `raised ${id} 0\n` });
    h.raiser.start();
    await h.settle();
    const reasons = [];
    h.raiser.raise({ sourcePid: 800 }, (r) => reasons.push(r));
    h.reply = null;
    h.raiser.raise({ sourcePid: 800 }, (r) => reasons.push(r));
    h.refuse = true;
    h.fire(1500);
    await h.settle();
    assert.deepEqual(reasons, ["no-window", "no-reply"]);
    assert.equal(h.raiser.canRaise(), false, "the missing answer triggers a new look");
    assert.deepEqual(h.changes, [true, false]);
  });

  it("looks again every minute until disposed", async () => {
    const h = harness({ refuse: true });
    h.raiser.start();
    await h.settle();
    h.refuse = false;
    h.fire(60 * 1000);
    await h.settle();
    assert.equal(h.raiser.canRaise(), true);
    h.raiser.dispose();
    assert.ok(h.timers.filter((t) => t.ms === 60 * 1000).every((t) => t.cleared));
  });
});

describe("raise request", () => {
  it("walks past the process the hook stopped at", () => {
    assert.deepEqual(readAncestry(900, readFile).map((e) => e.comm), ["claude", "zsh", "ptyxis-agent", "my (odd) name"]);
    assert.deepEqual(readAncestry(NaN, readFile), []);
  });

  it("names the folders deepest first and the app of an agent-hosted terminal", () => {
    const request = buildRaiseRequest({ sourcePid: 800, cwd: "/home/ana/área/proj", sessionTitle: "Fix it" }, readFile);
    assert.deepEqual(request.titles, ["proj", "área", "ana", "Fix it"]);
    assert.deepEqual(request.classes, ["org.gnome.Ptyxis"]);
  });

  it("goes over the wire as ASCII", async () => {
    const h = harness();
    h.raiser.start();
    await h.settle();
    h.raiser.raise({ sourcePid: 800, cwd: "/home/área" });
    const sent = h.sockets.at(-1).sent[0];
    assert.match(sent, /^[\x00-\x7e]+$/);
    assert.deepEqual(JSON.parse(sent.replace(/^raise 1 /, "")).titles, ["área", "home"]);
  });
});

test("the extension picks the editor window that shows the session's folder", async () => {
  const { pickWindow } = await loadPicker();
  const w = (pid, title, userTime = 0, wmClass = "Code") => ({ pid, title, userTime, wmClass });
  const windows = [
    w(10, "main.ts - proj-docs - Visual Studio Code", 9),
    w(10, "index.js - proj - Visual Studio Code", 3),
    w(10, "other - Visual Studio Code", 20),
    w(11, "~ : zsh", 50, "org.gnome.Ptyxis"),
  ];
  const pick = (request) => pickWindow(windows, request)?.title ?? null;
  assert.equal(pick({ pids: [99, 10], titles: ["proj", "proj-docs"] }), windows[1].title, "a whole segment wins over a mention");
  assert.equal(pick({ pids: [10], titles: ["nowhere", "proj-docs"] }), windows[0].title, "the parent folder is next");
  assert.equal(pick({ pids: [10], titles: ["nowhere"] }), windows[2].title, "else the one used last");
  assert.equal(pick({ pids: [99], titles: [], classes: ["org.gnome.ptyxis"] }), windows[3].title, "else the app");
  assert.equal(pick({ pids: [99], titles: ["proj"] }), null, "a title alone raises nothing");
  for (const bad of [null, "x", { pids: "10" }, { pids: [1, -5, 2.5] }, { titles: [{}] }]) assert.equal(pick(bad), null);
});
