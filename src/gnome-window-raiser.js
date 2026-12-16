"use strict";

// Brings a session's window to the front on GNOME Wayland, where no app can
// raise another app's window: the optional GNOME Shell extension does it from
// inside the compositor (extensions/gnome-shell). Same private socket as the
// pointer bridge, one short connection per request.

const fs = require("node:fs");
const net = require("node:net");
const { defaultSocketPath } = require("./pointer-bridge");

const RAISE_SINCE_VERSION = 3;
const REPLY_TIMEOUT_MS = 1500;
const PROBE_INTERVAL_MS = 60 * 1000;
const MAX_ANCESTORS = 12;
const MAX_TITLES = 3;

// Terminals whose window belongs to a process outside the shell's ancestry.
const WINDOW_CLASS_BY_COMM = new Map([["ptyxis-agent", "org.gnome.Ptyxis"]]);

// The hook's chain may stop at the first process it knows; the window can
// belong to one further up.
function readAncestry(pid, readFile = (file) => fs.readFileSync(file, "utf8")) {
  const out = [];
  let current = pid;
  for (let i = 0; i < MAX_ANCESTORS && Number.isInteger(current) && current > 1; i += 1) {
    let text;
    try { text = String(readFile(`/proc/${current}/stat`)); } catch { break; }
    const open = text.indexOf("(");
    const close = text.lastIndexOf(")");
    if (open < 0 || close < open) break;
    out.push({ pid: current, comm: text.slice(open + 1, close) });
    current = Number(text.slice(close + 2).split(" ")[1]);
  }
  return out;
}

// Folder names, deepest first: an editor shows its workspace in the title, and
// the session may run in a subfolder of it.
function folderNames(cwd) {
  return String(cwd || "").split("/").filter(Boolean).reverse().slice(0, MAX_TITLES);
}

function buildRaiseRequest({ sourcePid, pidChain, cwd, sessionTitle } = {}, readFile) {
  const ancestry = readAncestry(Number(sourcePid), readFile);
  const pids = [sourcePid, ...(pidChain || []), ...ancestry.map((entry) => entry.pid)]
    .map(Number)
    .filter((pid, index, list) => Number.isInteger(pid) && pid > 1 && list.indexOf(pid) === index);
  return {
    pids,
    titles: [...folderNames(cwd), ...(sessionTitle ? [String(sessionTitle)] : [])],
    classes: ancestry.map((entry) => WINDOW_CLASS_BY_COMM.get(entry.comm)).filter(Boolean),
  };
}

// ASCII only, so a name never splits in the middle of a character on the way.
function encode(value) {
  return JSON.stringify(value).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function createGnomeWindowRaiser({
  supported = false,
  socketPath = defaultSocketPath(),
  connect = net.connect,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  readFile,
  onAvailabilityChange = () => {},
} = {}) {
  const usable = supported === true && !!socketPath;
  let version = null;
  let probeTimer = null;
  let disposed = false;
  let nextId = 1;

  const canRaise = () => version !== null && version >= RAISE_SINCE_VERSION;

  function noteVersion(next) {
    const before = canRaise();
    version = next;
    if (before !== canRaise()) onAvailabilityChange(canRaise());
  }

  // done(reply): the first line `accept` turns into a value, or null.
  function talk(request, accept, done) {
    let buffer = "";
    let settled = false;
    let socket = null;
    const finish = (reply) => {
      if (settled) return;
      settled = true;
      clearTimer(timer);
      if (socket) socket.destroy();
      done(reply);
    };
    const timer = setTimer(() => finish(null), REPLY_TIMEOUT_MS);
    if (timer && typeof timer.unref === "function") timer.unref();
    try {
      socket = connect(socketPath);
    } catch {
      finish(null);
      return;
    }
    socket.on("error", () => finish(null));
    socket.on("close", () => finish(null));
    socket.on("data", (chunk) => {
      buffer += String(chunk);
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        const reply = accept(line);
        if (reply !== undefined) {
          finish(reply);
          return;
        }
      }
    });
    if (request) socket.write(request);
  }

  function probe(done = () => {}) {
    if (!usable || disposed) return done(false);
    talk(null, (line) => {
      const match = /^v (\d+)$/.exec(line);
      // Extensions before version 2 send positions only.
      return match ? Number(match[1]) : 0;
    }, (reply) => {
      if (!disposed) noteVersion(reply);
      done(canRaise());
    });
  }

  function scheduleProbe() {
    if (disposed) return;
    probeTimer = setTimer(() => probe(scheduleProbe), PROBE_INTERVAL_MS);
    if (probeTimer && typeof probeTimer.unref === "function") probeTimer.unref();
  }

  return {
    start() {
      if (usable) probe(scheduleProbe);
    },
    probe,
    canRaise,
    // done(reason): "raised", "no-window" or "no-reply".
    raise(target, done = () => {}) {
      if (!canRaise()) return done("unavailable");
      const id = nextId;
      nextId = (nextId % 1e6) + 1;
      const reply = new RegExp(`^raised ${id} ([01])$`);
      talk(`raise ${id} ${encode(buildRaiseRequest(target, readFile))}\n`, (line) => {
        const match = reply.exec(line);
        return match ? match[1] === "1" : undefined;
      }, (raised) => {
        if (raised === null) probe();
        done(raised === null ? "no-reply" : raised ? "raised" : "no-window");
      });
    },
    dispose() {
      disposed = true;
      if (probeTimer !== null) clearTimer(probeTimer);
      probeTimer = null;
    },
  };
}

module.exports = { RAISE_SINCE_VERSION, buildRaiseRequest, createGnomeWindowRaiser, readAncestry };
