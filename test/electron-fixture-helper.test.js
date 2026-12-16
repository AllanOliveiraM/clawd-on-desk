"use strict";

// The check every Electron fixture test makes on how its fixture ended.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { assertFixtureFinished } = require("./helpers/electron-fixture");

const ok = { status: 0, signal: null, stdout: "", stderr: "" };

test("a fixture that ran to its end passes; one that failed, crashed or hung does not", () => {
  assertFixtureFinished(ok);
  assert.throws(() => assertFixtureFinished({ ...ok, status: 1, stderr: "AssertionError: nope" }), /nope/);
  assert.throws(() => assertFixtureFinished({ ...ok, status: null, signal: "SIGSEGV" }), /SIGSEGV/);
  // What spawnSync gives for a fixture its timeout killed: Electron answers
  // SIGTERM by quitting with 0, so only the error says it never finished.
  const timedOut = Object.assign(new Error("spawnSync electron ETIMEDOUT"), { code: "ETIMEDOUT" });
  assert.throws(() => assertFixtureFinished({ ...ok, error: timedOut }), /ETIMEDOUT/);
  const missing = Object.assign(new Error("spawnSync electron ENOENT"), { code: "ENOENT" });
  assert.throws(() => assertFixtureFinished({ ...ok, status: null, error: missing }), /ENOENT/);
});

test("a real Electron that never quits is caught when its timeout ends it", { timeout: 60_000 }, (t) => {
  let executable;
  try { executable = require("electron"); } catch { /* Optional local dependency. */ }
  if (typeof executable !== "string" || !executable) return t.skip("Electron executable is not installed");
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return t.skip("Electron needs a display (CI can use xvfb-run)");
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "clawd-never-quits-"));
  const args = ["--disable-gpu", `--user-data-dir=${profile}`];
  if (process.platform === "linux") args.push("--no-sandbox");
  args.push(path.join(__dirname, "fixtures", "electron-never-quits.js"));
  let result;
  try {
    result = spawnSync(executable, args, { env, encoding: "utf8", windowsHide: true, timeout: 4000 });
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
  assert.throws(() => assertFixtureFinished(result), /ETIMEDOUT/, JSON.stringify({ status: result.status, signal: result.signal }));
});
