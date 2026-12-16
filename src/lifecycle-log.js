"use strict";

// lifecycle-debug.log: when Clawd started, how the previous run ended, and what
// died in between. Crash reports only tell that something went wrong; this
// tells whether it was a quit, a logout, or a death nobody announced.

const fs = require("node:fs");
const { rotatedAppend } = require("./log-rotate");

const MAX_BYTES = 256 * 1024;
const LINE = /^\[([^\]]*)\] (start|end)\b ?(.*)$/;

// The last start or end line decides how the previous run went.
function describePreviousRun(text) {
  const lines = String(text || "").split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const match = LINE.exec(lines[i]);
    if (!match) continue;
    return match[2] === "end"
      ? match[3] || "unknown"
      : `unannounced (started ${match[1]}; crash, forced kill or power loss)`;
  }
  return "none";
}

function oneLine(value) {
  return String(value === undefined || value === null ? "" : value).replace(/\s+/g, " ").trim().slice(0, 400);
}

function createLifecycleLog({ filePath, now = () => new Date(), readFile = fs.readFileSync, append = rotatedAppend } = {}) {
  let ended = false;

  function write(kind, detail) {
    try {
      append(filePath, `[${now().toISOString()}] ${kind} ${oneLine(detail)}`.trimEnd() + "\n", MAX_BYTES);
    } catch {
      // A log must never be the thing that breaks the app.
    }
  }

  return {
    start(detail) {
      let previous = "none";
      try { previous = describePreviousRun(readFile(filePath, "utf8")); } catch {}
      write("start", `${oneLine(detail)} previous=${previous}`);
      return previous;
    },
    event(detail) { write("event", detail); },
    // First reason wins: a logout can interrupt a quit that already began.
    end(detail) {
      if (ended) return;
      ended = true;
      write("end", detail);
    },
  };
}

module.exports = { createLifecycleLog, describePreviousRun };
