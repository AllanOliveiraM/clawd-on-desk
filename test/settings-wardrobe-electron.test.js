"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

test("the wardrobe page dresses him through the real commands", { timeout: 60_000 }, (t) => {
  let executable;
  try { executable = require("electron"); } catch { /* Optional local dependency. */ }
  if (typeof executable !== "string" || !executable) return t.skip("Electron executable is not installed");
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return t.skip("the wardrobe page needs a display (CI can use xvfb-run)");
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "clawd-wardrobe-page-"));
  env.CLAWD_WARDROBE_PROFILE = profile;
  const args = ["--disable-gpu"];
  if (process.platform === "linux") args.push("--no-sandbox");
  args.push(path.join(__dirname, "fixtures", "settings-wardrobe-electron.js"));
  let result;
  try {
    result = spawnSync(executable, args, { env, encoding: "utf8", windowsHide: true, timeout: 55_000 });
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
  assert.equal(result.status, 0,
    [result.error && result.error.message, result.stdout, result.stderr].filter(Boolean).join("\n")
      || `Electron exited ${result.status}`);
});
