"use strict";

const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createLifecycleLog, describePreviousRun } = require("../src/lifecycle-log");

const dirs = [];
afterEach(() => { while (dirs.length) fs.rmSync(dirs.pop(), { recursive: true, force: true }); });
function tmpLog() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawd-lifecycle-"));
  dirs.push(dir);
  return path.join(dir, "lifecycle-debug.log");
}
const at = () => new Date("2026-12-16T10:00:00.000Z");

describe("lifecycle log", () => {
  it("tells the next run how the previous one ended", () => {
    const filePath = tmpLog();
    const first = createLifecycleLog({ filePath, now: at });
    assert.equal(first.start("version=1"), "none");
    first.event("renderer gone\nreason=crashed");
    first.end("session-end child=GPU");
    const second = createLifecycleLog({ filePath, now: at });
    assert.equal(second.start("version=1"), "session-end child=GPU");
    assert.deepEqual(fs.readFileSync(filePath, "utf8").trim().split("\n"), [
      "[2026-12-16T10:00:00.000Z] start version=1 previous=none",
      "[2026-12-16T10:00:00.000Z] event renderer gone reason=crashed",
      "[2026-12-16T10:00:00.000Z] end session-end child=GPU",
      "[2026-12-16T10:00:00.000Z] start version=1 previous=session-end child=GPU",
    ]);
  });

  it("calls a run without an end line unannounced, with its start time", () => {
    assert.match(describePreviousRun("[T1] start v\n[T2] event x\n"), /^unannounced \(started T1;/);
    assert.equal(describePreviousRun("[T1] start v\n[T2] end quit\n"), "quit");
    assert.equal(describePreviousRun("noise\n"), "none");
  });

  it("writes one end line, the first reason", () => {
    const filePath = tmpLog();
    const log = createLifecycleLog({ filePath, now: at });
    log.end("quit");
    log.end("session-end");
    assert.equal(fs.readFileSync(filePath, "utf8"), "[2026-12-16T10:00:00.000Z] end quit\n");
  });

  it("never throws when the disk does", () => {
    const boom = () => { throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }); };
    const log = createLifecycleLog({ filePath: "/x", append: boom, readFile: boom });
    assert.equal(log.start("v"), "none");
    log.event("e");
    log.end("quit");
  });
});
