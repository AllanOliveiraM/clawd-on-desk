"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

// The guest page in a real Electron window, at 100% and at 125% display scale:
// the SVG document's zoom would show up only at 125%.
for (const scale of [1, 1.25]) {
  test(`a visiting Clawd wears his clothes in a window of his own (display scale ${scale})`, { timeout: 90_000 }, (t) => {
    let executable;
    try { executable = require("electron"); } catch { /* Optional local dependency. */ }
    if (typeof executable !== "string" || !executable) return t.skip("Electron executable is not installed");
    if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      return t.skip("the guest page needs a display (CI can use xvfb-run)");
    }
    const env = { ...process.env, CLAWD_GUEST_SCALE: String(scale) };
    delete env.ELECTRON_RUN_AS_NODE;
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "clawd-guest-page-"));
    env.CLAWD_GUEST_SCRATCH = profile;
    const args = ["--disable-gpu", `--force-device-scale-factor=${scale}`, `--user-data-dir=${profile}`];
    if (process.platform === "linux") args.push("--no-sandbox");
    args.push(path.join(__dirname, "fixtures", "guest-page-electron.js"));
    let result;
    try {
      result = spawnSync(executable, args, { env, encoding: "utf8", windowsHide: true, timeout: 85_000 });
    } finally {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
    }
    // Killed by the timeout, Electron still exits 0: a fixture that hangs
    // (an error dialog, a wait that never ends) must not pass.
    assert.equal(result.signal, null, `the fixture was killed (${result.signal}) after ${85_000} ms\n${result.stderr || ""}`.slice(0, 4000));
    assert.equal(result.status, 0,
      [result.error && result.error.message, result.stdout, result.stderr].filter(Boolean).join("\n")
        || `Electron exited ${result.status}`);
  });
}
