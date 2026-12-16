"use strict";

// Linux: leave cleanly when the desktop session ends.
//
// On logout, shutdown or restart, systemd stops the app's scope: every process
// in it gets SIGTERM at the same moment. Chromium's zygotes die at once, and
// without them the browser process can never start a child again. It tries to
// bring the GPU process back, fails six times within a few milliseconds and
// aborts ("GPU process isn't usable. Goodbye."). The quit that the same SIGTERM
// asked for never gets its turn on the main thread, so nothing is saved, and
// Ubuntu greets the user at the next login with a crash report.
//
// What was measured (Electron 41, systemd scope stopped 3-4 times per variant):
//   - a SIGTERM listener never runs before the abort;
//   - app.exit() and process.exit() return to Chromium's loop, which aborts;
//   - lifting Chromium's GPU crash limit trades the abort for an endless loop;
//   - child-process-gone / render-process-gone do arrive first, with the
//     zygotes already dead.
//
// So the save and the end both happen inside that event. A dead zygote is the
// proof that no recovery is possible; a child that dies alone is left to the
// usual recovery paths.

const fs = require("node:fs");

const ZYGOTE_FLAG = "--type=zygote";
const SIGTERM_EXIT = 15;
// Processes that got SIGTERM together can still die a few ms apart.
const ZYGOTE_WAIT_MS = 50;
const ZYGOTE_POLL_MS = 2;

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// null when the process is gone. The comm field may hold spaces and
// parentheses, so fields are counted from the last ")".
function readProcess(pid, readFile) {
  let text;
  try {
    text = readFile(`/proc/${pid}/stat`);
  } catch {
    return null;
  }
  const end = String(text).lastIndexOf(")");
  if (end < 0) return null;
  const fields = String(text).slice(end + 2).trim().split(/\s+/);
  // state is field 3 and starttime field 22 of the whole line.
  return fields.length > 19 ? { state: fields[0], startTime: fields[19] } : null;
}

function findZygotes(pid, readFile) {
  let children;
  try {
    children = String(readFile(`/proc/${pid}/task/${pid}/children`)).trim().split(/\s+/).map(Number);
  } catch {
    return [];
  }
  const zygotes = [];
  for (const child of children) {
    if (!Number.isInteger(child) || child <= 0) continue;
    try {
      if (!String(readFile(`/proc/${child}/cmdline`)).split("\0").includes(ZYGOTE_FLAG)) continue;
    } catch {
      continue;
    }
    const info = readProcess(child, readFile);
    if (info) zygotes.push({ pid: child, startTime: info.startTime });
  }
  return zygotes;
}

function createLinuxSessionEndGuard({
  app,
  platform = process.platform,
  pid = process.pid,
  readFile = (file) => fs.readFileSync(file, "utf8"),
  now = () => performance.now(),
  sleep = sleepSync,
  isQuitting = () => false,
  saveState = () => {},
  // No core dump and no way back into Chromium's loop. Everything worth keeping
  // was saved by then, and the children are already gone.
  endProcess = () => process.kill(process.pid, "SIGKILL"),
  log = () => {},
} = {}) {
  let zygotes = [];
  let ended = false;

  function zygoteDied() {
    return zygotes.some((zygote) => {
      const info = readProcess(zygote.pid, readFile);
      return !info || info.state === "Z" || info.state === "X" || info.startTime !== zygote.startTime;
    });
  }

  function waitForZygoteDeath() {
    const deadline = now() + ZYGOTE_WAIT_MS;
    while (now() < deadline) {
      sleep(ZYGOTE_POLL_MS);
      if (zygoteDied()) return true;
    }
    return false;
  }

  function check(what, details) {
    if (ended) return;
    const reason = details && details.reason;
    const exitCode = details && details.exitCode;
    // Renderers answer SIGTERM with a clean exit; other children report the
    // signal. During a normal quit a clean exit is expected, so no wait then.
    const looksTerminated = (reason === "killed" && exitCode === SIGTERM_EXIT)
      || (reason === "clean-exit" && !isQuitting());
    if (!zygoteDied() && !(looksTerminated && waitForZygoteDeath())) return;
    ended = true;
    const summary = `${what} reason=${reason} exitCode=${exitCode}`;
    try { log(`session ended: Chromium's zygote is gone (${summary})`); } catch {}
    try { saveState(summary); } catch {}
    endProcess();
  }

  return {
    // Call once the app is ready. Returns whether the guard is active.
    arm() {
      if (platform !== "linux" || zygotes.length) return zygotes.length > 0;
      zygotes = findZygotes(pid, readFile);
      if (!zygotes.length) return false;
      app.on("child-process-gone", (_event, details) => check(`child=${details && details.type}`, details));
      app.on("render-process-gone", (_event, _contents, details) => check("child=renderer", details));
      return true;
    },
  };
}

module.exports = { createLinuxSessionEndGuard, findZygotes, readProcess };
