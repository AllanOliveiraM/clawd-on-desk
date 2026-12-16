"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createLinuxSessionEndGuard, readProcess } = require("../src/linux-session-end");

// /proc/<pid>/stat: the comm may hold spaces and parentheses.
const stat = (pid, state, startTime) =>
  `${pid} (clawd-on (desk) x) ${state} 1 1 1 0 -1 4194560 1 0 0 0 1 1 0 0 20 0 1 0 ${startTime} 1000 10`;

function harness(overrides = {}) {
  const procs = new Map([
    [101, { cmdline: "/opt/Clawd on Desk/clawd-on-desk\0--type=zygote\0--no-zygote-sandbox\0", stat: stat(101, "S", 500) }],
    [102, { cmdline: "/opt/Clawd on Desk/clawd-on-desk\0--type=zygote\0", stat: stat(102, "S", 501) }],
    [103, { cmdline: "/proc/self/exe\0--type=utility\0", stat: stat(103, "S", 502) }],
  ]);
  const app = new EventEmitter();
  const calls = [];
  const clock = { now: 1000 };
  const readFile = (file) => {
    if (file === "/proc/42/task/42/children") return [...procs.keys()].join(" ") + " ";
    const match = /^\/proc\/(\d+)\/(stat|cmdline)$/.exec(file);
    const entry = match && procs.get(Number(match[1]));
    if (!entry) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return entry[match[2]];
  };
  const h = { procs, app, calls, clock, onSleep: () => {} };
  h.guard = createLinuxSessionEndGuard({
    app,
    platform: "linux",
    pid: 42,
    readFile,
    now: () => clock.now,
    sleep: (ms) => { clock.now += ms; h.onSleep(); },
    saveState: (reason) => calls.push(["save", reason]),
    endProcess: () => calls.push(["end"]),
    log: (message) => calls.push(["log", message]),
    ...overrides,
  });
  h.names = () => calls.map(([name]) => name);
  h.childGone = (details) => app.emit("child-process-gone", {}, { type: "Utility", reason: "killed", exitCode: 15, ...details });
  h.renderGone = (details) => app.emit("render-process-gone", {}, {}, { reason: "clean-exit", exitCode: 0, ...details });
  return h;
}

describe("linux session end guard", () => {
  it("saves and ends the process when a child's death comes with a dead zygote", () => {
    const h = harness();
    assert.equal(h.guard.arm(), true);
    h.procs.get(101).stat = stat(101, "Z", 500);
    h.childGone();
    assert.deepEqual(h.names(), ["log", "save", "end"]);
    assert.match(h.calls[0][1], /zygote/);
  });

  it("works from the renderer event alone, whichever Chromium reports first", () => {
    const h = harness();
    h.guard.arm();
    h.procs.delete(102);
    h.renderGone();
    assert.deepEqual(h.names(), ["log", "save", "end"]);
  });

  it("acts once even though every child reports its death", () => {
    const h = harness();
    h.guard.arm();
    h.procs.clear();
    h.childGone();
    h.renderGone();
    h.renderGone();
    assert.deepEqual(h.names(), ["log", "save", "end"]);
  });

  it("gives the zygote a moment when the child beat it to the exit", () => {
    const h = harness();
    h.guard.arm();
    let naps = 0;
    h.onSleep = () => { if (++naps === 3) h.procs.delete(101); };
    h.childGone();
    assert.deepEqual(h.names(), ["log", "save", "end"]);
    assert.ok(h.clock.now - 1000 <= 50);
  });

  it("leaves a lone child alone: the wait is short and nothing is saved or ended", () => {
    const h = harness();
    h.guard.arm();
    h.childGone();
    assert.deepEqual(h.names(), []);
    assert.ok(h.clock.now - 1000 <= 60, `waited ${h.clock.now - 1000} ms`);
  });

  it("does not wait for a crash, which says nothing about the session", () => {
    const h = harness();
    h.guard.arm();
    h.renderGone({ reason: "crashed", exitCode: 139 });
    h.childGone({ reason: "oom", exitCode: 9 });
    assert.equal(h.clock.now, 1000);
    assert.deepEqual(h.names(), []);
  });

  it("is not fooled by a reused pid", () => {
    const h = harness();
    h.guard.arm();
    h.procs.get(101).stat = stat(101, "S", 999);
    h.childGone();
    assert.deepEqual(h.names(), ["log", "save", "end"]);
  });

  it("stays out of a normal quit, where renderers leave on their own", () => {
    const h = harness({ isQuitting: () => true });
    h.guard.arm();
    h.renderGone();
    assert.equal(h.clock.now, 1000);
    assert.deepEqual(h.names(), []);
  });

  it("still ends a normal quit that the session end overtakes", () => {
    const h = harness({ isQuitting: () => true });
    h.guard.arm();
    h.procs.clear();
    h.renderGone();
    assert.deepEqual(h.names(), ["log", "save", "end"]);
  });

  it("ends the process even when saving or logging throws", () => {
    const ended = [];
    const h = harness({
      saveState: () => { throw new Error("disk full"); },
      log: () => { throw new Error("disk full"); },
      endProcess: () => ended.push("end"),
    });
    h.guard.arm();
    h.procs.clear();
    h.childGone();
    assert.deepEqual(ended, ["end"]);
  });

  it("does nothing on other platforms, without /proc, or without zygotes", () => {
    for (const overrides of [
      { platform: "darwin" },
      { platform: "win32" },
      { readFile: () => { throw new Error("no /proc"); } },
      { readFile: (file) => (file.endsWith("children") ? "103 " : "/proc/self/exe\0--type=utility\0") },
    ]) {
      const h = harness(overrides);
      assert.equal(h.guard.arm(), false);
      h.procs.clear();
      h.childGone();
      assert.deepEqual(h.names(), []);
      assert.equal(h.app.listenerCount("child-process-gone"), 0);
    }
  });

  it("reads state and start time past a comm with spaces and parentheses", () => {
    assert.deepEqual(readProcess(7, () => stat(7, "Z", 12345)), { state: "Z", startTime: "12345" });
    assert.equal(readProcess(7, () => { throw new Error("gone"); }), null);
    assert.equal(readProcess(7, () => "garbage"), null);
  });
});
