#!/usr/bin/env node
"use strict";

// Starts a packaged (or source) Linux build in an empty home, then ends it the
// way a logout does: SIGTERM to every process of the app at once. Chromium used
// to abort there (src/linux-session-end.js). Needs a display; use xvfb-run.
//
//   xvfb-run -a node scripts/smoke-linux-session-end.js --executable <path> [-- extra app args]

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const START_TIMEOUT_MS = 60 * 1000;
const END_TIMEOUT_MS = 15 * 1000;
const SETTLE_MS = 4000; // windows loaded, GPU process up

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseArgs(argv) {
  const split = argv.indexOf("--");
  const own = split < 0 ? argv : argv.slice(0, split);
  const at = own.indexOf("--executable");
  const executable = at >= 0 ? own[at + 1] : null;
  if (!executable) throw new Error("--executable <path> is required");
  return { executable: path.resolve(executable), appArgs: split < 0 ? [] : argv.slice(split + 1) };
}

// Parents after their children, the order in which a logout hurts most.
function listTree(root) {
  const children = new Map();
  for (const name of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${name}/stat`, "utf8");
      const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(Number(name));
    } catch { /* gone meanwhile */ }
  }
  const out = [];
  (function visit(pid) {
    for (const child of children.get(pid) || []) visit(child);
    out.push(pid);
  })(root);
  return out;
}

async function main() {
  const { executable, appArgs } = parseArgs(process.argv.slice(2));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "clawd-smoke-"));
  const config = path.join(home, ".config");
  fs.mkdirSync(config);
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: config, XDG_SESSION_TYPE: "x11" };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.WAYLAND_DISPLAY;

  const child = spawn(executable, [...appArgs, "--ozone-platform=x11"], { env, cwd: home, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  const fail = (message) => {
    try { for (const pid of listTree(child.pid)) process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    throw new Error(`${message}\n--- app output\n${output.slice(-4000)}`);
  };

  try {
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (!output.includes("state server listening")) {
      if (child.exitCode !== null || child.signalCode !== null) fail("the app ended before it started listening");
      if (Date.now() > deadline) fail("the app did not start listening in time");
      await wait(100);
    }
    await wait(SETTLE_MS);

    const pids = listTree(child.pid);
    if (pids.length < 4) fail(`expected Chromium's process tree, found ${pids.length} process(es)`);
    for (const pid of pids) {
      try { process.kill(pid, "SIGTERM"); } catch { /* gone */ }
    }
    const result = await Promise.race([exited, wait(END_TIMEOUT_MS).then(() => null)]);
    if (!result) fail("the app outlived the session");
    if (["SIGTRAP", "SIGABRT", "SIGSEGV", "SIGILL"].includes(result.signal) || /:FATAL:/.test(output)) {
      fail(`the app crashed (${result.signal || result.code})`);
    }
    const log = fs.readFileSync(path.join(config, "clawd-on-desk", "lifecycle-debug.log"), "utf8");
    if (!/\] end (session-end|quit)\b/.test(log)) fail(`no end line in the lifecycle log:\n${log}`);
    console.log(`Session end smoke passed: ${pids.length} processes, ${result.signal || `exit ${result.code}`}`);
    console.log(log.trim().split("\n").pop());
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch((err) => {
  console.error(err.message);
  // Job logs need a GitHub login; annotations can be read by anyone.
  if (process.env.GITHUB_ACTIONS === "true") {
    const text = err.message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
    console.log(`::error title=Session end smoke::${text}`);
  }
  process.exit(1);
});
