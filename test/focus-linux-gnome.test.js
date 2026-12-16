"use strict";

// GNOME Wayland: Clawd's shell extension raises the window; without a raised
// window the X11 tools get their try, as before.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadFocusWithMock } = require("./helpers/load-focus-with-mock");

function loadLinuxFocus(raiser) {
  const commands = [];
  const logs = [];
  const missing = (cmd, args, options, cb) => {
    const done = typeof options === "function" ? options : cb;
    commands.push(cmd);
    if (done) done(Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: "ENOENT" }), "", "");
  };
  const { initFocus, cleanup } = loadFocusWithMock(missing, { platform: "linux" });
  const saved = process.env.XDG_SESSION_TYPE;
  process.env.XDG_SESSION_TYPE = "x11"; // keeps the KDE path out of the way
  const focus = initFocus({ focusLog: (msg) => logs.push(msg), gnomeWindowRaiser: raiser });
  return {
    focus, commands, logs,
    restore() {
      if (saved === undefined) delete process.env.XDG_SESSION_TYPE;
      else process.env.XDG_SESSION_TYPE = saved;
      cleanup();
    },
  };
}

describe("GNOME Wayland focus", () => {
  it("asks the extension for the window of the session", () => {
    const asked = [];
    const h = loadLinuxFocus({ canRaise: () => true, raise: (target, done) => { asked.push(target); done("raised"); } });
    try {
      h.focus.focusTerminalWindow({ sourcePid: 1234, cwd: "/home/a/proj", pidChain: [99, 1234] });
      assert.equal(asked.length, 1);
      assert.equal(asked[0].sourcePid, 1234);
      assert.equal(asked[0].cwd, "/home/a/proj");
      assert.deepEqual(asked[0].pidChain, [99, 1234]);
      assert.ok(h.logs.some((l) => l.includes("branch=linux-gnome reason=raised")), h.logs.join("\n"));
      assert.ok(!h.commands.includes("wmctrl"));
    } finally { h.restore(); }
  });

  it("falls back to the X11 tools when no window was raised or the extension is not there", () => {
    for (const raiser of [
      { canRaise: () => true, raise: (_target, done) => done("no-window") },
      { canRaise: () => false, raise: () => assert.fail("must not be asked") },
      undefined,
    ]) {
      const h = loadLinuxFocus(raiser);
      try {
        h.focus.focusTerminalWindow({ sourcePid: 1234, cwd: "/home/a/proj" });
        assert.ok(h.commands.includes("wmctrl"));
        assert.ok(h.logs.some((l) => l.includes("branch=linux-x11 reason=no-window-tool")), h.logs.join("\n"));
      } finally { h.restore(); }
    }
  });
});
