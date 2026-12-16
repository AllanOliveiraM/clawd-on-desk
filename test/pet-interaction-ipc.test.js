"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const {
  isTrustedMainFrameEvent,
  registerPetInteractionIpc,
} = require("../src/pet-interaction-ipc");

class FakeIpcMain {
  constructor() {
    this.listeners = new Map();
  }

  on(channel, listener) {
    this.listeners.set(channel, listener);
  }

  removeListener(channel, listener) {
    if (this.listeners.get(channel) === listener) this.listeners.delete(channel);
  }
  handle(channel, handler) { this.listeners.set(channel, handler); }
  removeHandler(channel) { this.listeners.delete(channel); }

  send(channel, ...args) {
    const listener = this.listeners.get(channel);
    assert.strictEqual(typeof listener, "function", `missing IPC listener ${channel}`);
    return listener({ sender: "sender-web-contents" }, ...args);
  }
}

function createHarness(overrides = {}) {
  const calls = [];
  const state = {
    miniMode: false,
    miniTransitioning: false,
    disableMiniMode: false,
    hasPetWindow: true,
    keepSizeAcrossDisplays: false,
    currentState: "idle",
    currentSvg: "idle.svg",
    petWindowBounds: { x: 10, y: 20, width: 120, height: 80 },
    currentPixelSize: { width: 90, height: 60 },
    effectivePixelSize: { width: 200, height: 200 },
    clampedBounds: { x: 12, y: 24, width: 90, height: 60 },
    focusableIds: [],
    statDirs: new Set(),
    statFiles: new Set(),
    openTerminalResult: { ok: true, terminal: "fake-term" },
    ...overrides.state,
  };
  const ipcMain = new FakeIpcMain();
  const runtime = registerPetInteractionIpc({
    ipcMain,
    showContextMenu: (event, options) => calls.push(["showContextMenu", event.sender, options]),
    moveWindowForDrag: () => calls.push(["moveWindowForDrag"]),
    setIdlePaused: (value) => calls.push(["setIdlePaused", value]),
    isMiniTransitioning: () => state.miniTransitioning,
    getCurrentState: () => state.currentState,
    getCurrentSvg: () => state.currentSvg,
    sendToRenderer: (...args) => calls.push(["sendToRenderer", ...args]),
    refreshIdleVisualAfterDrag: overrides.refreshIdleVisualAfterDrag,
    settleVisual: (event, payload) => calls.push(["settleVisual", event.sender, payload]),
    recoverVisiblePetAfterRendererLoad: (event) => calls.push(["recoverVisiblePetAfterRendererLoad", event.sender]),
    // Mirrors main: the runtime lock follows every setDragLocked the module asks for.
    setDragLocked: (value, delta) => { state.dragLocked = value; calls.push(["setDragLocked", value, ...(delta ? [delta] : [])]); },
    isDragLocked: overrides.isDragLocked || (() => state.dragLocked === true),
    onDragWatchdogStart: overrides.onDragWatchdogStart,
    onDragLockAcquired: overrides.onDragLockAcquired,
    setMouseOverPet: (value) => calls.push(["setMouseOverPet", value]),
    cancelRoam: Object.prototype.hasOwnProperty.call(overrides, "cancelRoam")
      ? overrides.cancelRoam
      : (() => calls.push(["cancelRoam"])),
    beginDragSnapshot: () => calls.push(["beginDragSnapshot"]),
    clearDragSnapshot: () => calls.push(["clearDragSnapshot"]),
    syncHitWin: () => calls.push(["syncHitWin"]),
    syncDisplayedVisualGeometry: () => calls.push(["syncDisplayedVisualGeometry"]),
    setAccessoryMirror: overrides.setAccessoryMirror
      || ((value) => calls.push(["setAccessoryMirror", value])),
    syncImeEditingPetDodge: () => calls.push(["syncImeEditingPetDodge"]),
    startGravityFall: overrides.startGravityFall,
    beginGravityDrag: overrides.beginGravityDrag,
    recordGravityDragSample: overrides.recordGravityDragSample,
    endGravityPress: overrides.endGravityPress,
    isGravityFalling: overrides.isGravityFalling,
    setGravityFallEndHandler: overrides.setGravityFallEndHandler,
    isMiniMode: () => state.miniMode,
    checkMiniModeSnap: overrides.checkMiniModeSnap
      ? () => overrides.checkMiniModeSnap({ calls, state })
      : (() => calls.push(["checkMiniModeSnap"])),
    hasPetWindow: () => state.hasPetWindow,
    getPetWindowBounds: () => state.petWindowBounds,
    getKeepSizeAcrossDisplays: () => state.keepSizeAcrossDisplays,
    getCurrentPixelSize: () => state.currentPixelSize,
    getEffectiveCurrentPixelSize: () =>
      state.keepSizeAcrossDisplays ? state.effectivePixelSize : state.currentPixelSize,
    computeDragEndBounds: (bounds, size) => {
      calls.push(["computeDragEndBounds", bounds, size]);
      return state.clampedBounds;
    },
    applyPetWindowBounds: overrides.applyPetWindowBounds
      || ((bounds) => calls.push(["applyPetWindowBounds", bounds])),
    flushRuntimeStateToPrefs: () => calls.push(["flushRuntimeStateToPrefs"]),
    reassertWinTopmost: () => calls.push(["reassertWinTopmost"]),
    scheduleHwndRecovery: () => calls.push(["scheduleHwndRecovery"]),
    repositionFloatingBubbles: () => calls.push(["repositionFloatingBubbles"]),
    exitMiniMode: () => calls.push(["exitMiniMode"]),
    getDisableMiniMode: () => state.disableMiniMode,
    getFocusableLocalHudSessionIds: () => state.focusableIds,
    focusLog: (message) => calls.push(["focusLog", message]),
    showDashboard: () => calls.push(["showDashboard"]),
    focusSession: (sessionId, options) => calls.push(["focusSession", sessionId, options]),
    setLowPowerIdlePaused: (value) => calls.push(["setLowPowerIdlePaused", value]),
    refreshLowPowerVisual: () => calls.push(["refreshLowPowerVisual"]),
    requestReleasedPoseFallback: overrides.requestReleasedPoseFallback,
    requestDragReaction: overrides.requestDragReaction,
    isReactionVisualActive: () => state.reactionVisualActive === true,
    revealSessionHud: () => calls.push(["revealSessionHud"]),
    statPath: async (p) => {
      calls.push(["statPath", p]);
      if (state.statDirs.has(p)) return { isDirectory: () => true };
      if (state.statFiles.has(p)) return { isDirectory: () => false };
      throw new Error(`ENOENT: ${p}`);
    },
    openTerminalAt: async (dir) => {
      calls.push(["openTerminalAt", dir]);
      return state.openTerminalResult;
    },
    dropLog: (message) => calls.push(["dropLog", message]),
    // Default to the enabled platforms so the suite behaves the same on a
    // macOS dev machine; the macOS-disabled path has its own explicit test.
    isMacPlatform: overrides.isMacPlatform != null ? overrides.isMacPlatform : false,
    ...(overrides.extra || {}),
  });
  return { ipcMain, runtime, calls, state };
}

function makeDropSender() {
  return { sent: [], send(channel) { this.sent.push(channel); } };
}

function sendDrop(ipcMain, paths, sender) {
  const listener = ipcMain.listeners.get("pet-drop-paths");
  assert.strictEqual(typeof listener, "function", "missing IPC listener pet-drop-paths");
  return listener({ sender }, paths);
}

test("accessory-mirror hands main the facing the renderer reported", () => {
  const seen = [];
  const { ipcMain } = createHarness({ setAccessoryMirror: (value) => seen.push(value) });
  const listener = ipcMain.listeners.get("accessory-mirror");
  assert.strictEqual(typeof listener, "function", "missing IPC listener accessory-mirror");

  // Registering the channel is not the contract — forwarding the payload is.
  listener({}, true);
  listener({}, false);
  listener({}, 1);
  assert.deepStrictEqual(seen, [true, false, true]);
});

test("pet interaction IPC registers owned channels and disposes them", () => {
  const { ipcMain, runtime } = createHarness();

  assert.deepStrictEqual([...ipcMain.listeners.keys()].sort(), [
    "accessory-mirror",
    "drag-end",
    "drag-lock",
    "drag-move",
    "end-drag-reaction",
    "exit-mini-mode",
    "focus-terminal",
    "low-power-idle-paused",
    "low-power-visual-refresh",
    "pause-cursor-polling",
    "pet-drop-paths",
    "pet-interaction:reveal-session-hud",
    "pet-visual-ready",
    "pet-visual-settled",
    "play-click-reaction",
    "released-pose-fallback",
    "resume-from-reaction",
    "show-context-menu",
    "start-drag-reaction",
  ]);

  runtime.dispose();

  assert.strictEqual(ipcMain.listeners.size, 0);
});

test("pet interaction IPC delegates the first rendered visual recovery signal", () => {
  const { ipcMain, calls } = createHarness();

  ipcMain.send("pet-visual-ready");

  assert.deepStrictEqual(calls.filter((c) => c[0] === "recoverVisiblePetAfterRendererLoad"), [
    ["recoverVisiblePetAfterRendererLoad", "sender-web-contents"],
  ]);
});

test("pet interaction IPC delegates renderer settlement with the sender intact", () => {
  const { ipcMain, calls } = createHarness();
  const payload = { visualGeneration: 7, outcome: "swapped" };

  ipcMain.send("pet-visual-settled", payload);

  assert.deepStrictEqual(calls.filter((c) => c[0] === "settleVisual"), [
    ["settleVisual", "sender-web-contents", payload],
  ]);
});

test("visual settlements trust only the render webContents main frame", () => {
  const mainFrame = { url: "file:///index.html" };
  const webContents = { mainFrame };
  assert.strictEqual(
    isTrustedMainFrameEvent({ sender: webContents, senderFrame: mainFrame }, webContents),
    true
  );
  assert.strictEqual(
    isTrustedMainFrameEvent({ sender: webContents, senderFrame: { ...mainFrame } }, webContents),
    false
  );
  assert.strictEqual(
    isTrustedMainFrameEvent({ sender: {}, senderFrame: mainFrame }, webContents),
    false
  );
  assert.strictEqual(isTrustedMainFrameEvent({ sender: webContents }, webContents), false);
  const destroyedFrameEvent = { sender: webContents };
  Object.defineProperty(destroyedFrameEvent, "senderFrame", {
    get() { throw new Error("frame destroyed"); },
  });
  assert.strictEqual(isTrustedMainFrameEvent(destroyedFrameEvent, webContents), false);
});

test("pet interaction IPC delegates pet-interaction:reveal-session-hud to revealSessionHud", () => {
  const { ipcMain, calls } = createHarness();
  ipcMain.send("pet-interaction:reveal-session-hud");
  assert.deepStrictEqual(calls.filter((c) => c[0] === "revealSessionHud"), [
    ["revealSessionHud"],
  ]);
});

// Clawd Alive test mode (spec 2026-11-04 §2): only a strict boolean shiftKey
// survives the IPC boundary; anything else reads as a plain right-click.
test("pet interaction IPC validates the context menu shiftKey", () => {
  const { ipcMain, calls } = createHarness();
  ipcMain.send("show-context-menu", { shiftKey: true });
  ipcMain.send("show-context-menu", { shiftKey: "true" });
  ipcMain.send("show-context-menu", { shiftKey: 1 });
  ipcMain.send("show-context-menu", null);
  ipcMain.send("show-context-menu", "shift");
  ipcMain.send("show-context-menu");
  assert.deepStrictEqual(calls.filter((c) => c[0] === "showContextMenu").map((c) => c[2]), [
    { shiftKey: true },
    { shiftKey: false },
    { shiftKey: false },
    { shiftKey: false },
    { shiftKey: false },
    { shiftKey: false },
  ]);
});

test("low-power-visual-refresh re-sends the current deep-sleep state (#1449)", () => {
  const { ipcMain, calls } = createHarness({
    state: { currentState: "sleeping", currentSvg: "cloudling-sleeping.svg" },
  });
  ipcMain.send("low-power-visual-refresh", { state: "sleeping", file: "cloudling-sleeping.svg" });
  assert.deepStrictEqual(calls, [["refreshLowPowerVisual"]]);
});

test("low-power-visual-refresh drops late or malformed requests and spares reactions (#1449)", () => {
  const { ipcMain, calls, state } = createHarness({
    state: { currentState: "sleeping", currentSvg: "cloudling-sleeping.svg" },
  });
  // The pet woke up (or the theme changed) before main saw the request.
  ipcMain.send("low-power-visual-refresh", { state: "collapsing", file: "cloudling-sleeping.svg" });
  ipcMain.send("low-power-visual-refresh", { state: "sleeping", file: "other-sleeping.svg" });
  ipcMain.send("low-power-visual-refresh", null);
  ipcMain.send("low-power-visual-refresh", { state: 1, file: "cloudling-sleeping.svg" });
  // Re-rendering would cancel a click/drag reaction in progress.
  state.reactionVisualActive = true;
  ipcMain.send("low-power-visual-refresh", { state: "sleeping", file: "cloudling-sleeping.svg" });
  state.reactionVisualActive = false;
  state.miniTransitioning = true;
  ipcMain.send("low-power-visual-refresh", { state: "sleeping", file: "cloudling-sleeping.svg" });
  assert.deepStrictEqual(calls, []);
});

test("pet interaction IPC delegates menu, drag move, reaction pause, and renderer relays", () => {
  const { ipcMain, calls, state } = createHarness();

  ipcMain.send("show-context-menu");
  ipcMain.send("drag-move");
  ipcMain.send("pause-cursor-polling");
  ipcMain.send("resume-from-reaction");
  ipcMain.send("low-power-idle-paused", true);
  ipcMain.send("low-power-idle-paused", false);
  state.miniTransitioning = true;
  ipcMain.send("resume-from-reaction");
  ipcMain.send("start-drag-reaction");
  ipcMain.send("end-drag-reaction");
  ipcMain.send("play-click-reaction", "click.svg", 900);

  assert.deepStrictEqual(calls, [
    ["showContextMenu", "sender-web-contents", { shiftKey: false }],
    ["moveWindowForDrag"],
    ["setIdlePaused", true],
    ["setIdlePaused", false],
    ["sendToRenderer", "state-change", "idle", "idle.svg", { resumeFromReaction: true }],
    ["setLowPowerIdlePaused", true],
    ["setLowPowerIdlePaused", false],
    ["setIdlePaused", false],
    ["sendToRenderer", "start-drag-reaction", null],
    ["sendToRenderer", "end-drag-reaction"],
    ["sendToRenderer", "play-click-reaction", "click.svg", 900],
  ]);
});

test("resume-from-reaction flags its state-change so main cannot drop it as a held-drag refresh", () => {
  let falling = true;
  let finishGravityFall;
  const harness = createHarness({
    isGravityFalling: () => falling,
    setGravityFallEndHandler: (handler) => { finishGravityFall = handler; },
  });
  const { ipcMain, calls, state } = harness;
  const stateChanges = () => calls.filter(([, channel]) => channel === "state-change");
  const dragLocked = () => calls.filter(([name]) => name === "setDragLocked").at(-1)[1];

  // Drag released in mid-air: end-drag-reaction is held for the fall.
  ipcMain.send("drag-end", true);
  ipcMain.send("end-drag-reaction");
  assert.deepStrictEqual(stateChanges(), []);

  // The falling pet is caught in place: the press takes the lock, the caught
  // fall releases the held end-drag-reaction, the renderer asks to resume.
  ipcMain.send("drag-lock", true);
  assert.strictEqual(dragLocked(), true);
  falling = false;
  finishGravityFall(false, null);
  state.currentState = "thinking";
  state.currentSvg = "think.svg";
  ipcMain.send("resume-from-reaction");

  assert.deepStrictEqual(stateChanges(), [
    ["sendToRenderer", "state-change", "thinking", "think.svg", { resumeFromReaction: true }],
  ]);
  assert.strictEqual(dragLocked(), true, "the resume arrives while the catching press still holds the lock");
});

test("resume-from-reaction from an earlier gesture is dropped once the holding press has started dragging", () => {
  // Catch, then drag at once: the new drag's start-drag-reaction reaches main
  // before the renderer's late resume. Its state-change would cancel the new
  // drag pose; this drag's own end sends a fresh resume.
  let falling = true;
  let finishGravityFall;
  const { ipcMain, calls } = createHarness({
    isGravityFalling: () => falling,
    setGravityFallEndHandler: (handler) => { finishGravityFall = handler; },
  });
  const stateChanges = () => calls.filter(([, channel]) => channel === "state-change");

  ipcMain.send("drag-end", true);
  ipcMain.send("end-drag-reaction");
  ipcMain.send("drag-lock", true);
  falling = false;
  finishGravityFall(false, null);
  ipcMain.send("start-drag-reaction", "left");
  ipcMain.send("resume-from-reaction", { fromDrag: true });

  assert.deepStrictEqual(stateChanges(), []);
  assert.ok(calls.some(([name, value]) => name === "setIdlePaused" && value === false), "cursor polling still resumes");

  ipcMain.send("drag-lock", false, undefined, 7);
  ipcMain.send("resume-from-reaction", { fromDrag: true });
  assert.deepStrictEqual(stateChanges(), [
    ["sendToRenderer", "state-change", "idle", "idle.svg", { resumeFromReaction: true }],
  ]);
});

test("a drag's late resume never lands its state on the box that took his place (thrown to a friend)", () => {
  // A hand throw through the wall: the drag pose ends with the flight, the
  // box takes his place once the pet is free, and a drag resume that comes
  // after that is the old gesture's: its idle would cut the box and bring
  // him home at once.
  let away = false;
  const { ipcMain, calls } = createHarness({ extra: { isPetAway: () => away } });
  const stateChanges = () => calls.filter(([, channel]) => channel === "state-change");
  const unpaused = () => calls.filter(([name, value]) => name === "setIdlePaused" && value === false).length;

  away = true;
  ipcMain.send("resume-from-reaction", { fromDrag: true });
  assert.deepStrictEqual(stateChanges(), [], "the box stays");
  assert.strictEqual(unpaused(), 1, "cursor polling still resumes");

  // A click reaction's resume is the click's own (a click on the box calls
  // him home anyway): delivered.
  ipcMain.send("resume-from-reaction");
  assert.deepStrictEqual(stateChanges(), [
    ["sendToRenderer", "state-change", "idle", "idle.svg", { resumeFromReaction: true }],
  ]);
  // Home again: a drag's resume delivers the state as always.
  away = false;
  ipcMain.send("resume-from-reaction", { fromDrag: true });
  assert.strictEqual(stateChanges().length, 2);
  // A broken hook is no box.
  const broken = createHarness({ extra: { isPetAway: () => { throw new Error("boom"); } } });
  broken.ipcMain.send("resume-from-reaction", { fromDrag: true });
  assert.strictEqual(broken.calls.filter(([, channel]) => channel === "state-change").length, 1);
});

test("a click reaction's resume is delivered even when a drag press holds the lock", () => {
  // Only a drag's late resume can replace a new drag pose, so only that one is
  // dropped. endReaction() sends its resume without the drag mark.
  const { ipcMain, calls } = createHarness();
  const stateChanges = () => calls.filter(([, channel]) => channel === "state-change");

  ipcMain.send("drag-lock", true, "mouse", 1);
  ipcMain.send("start-drag-reaction", "left");
  ipcMain.send("resume-from-reaction");
  ipcMain.send("resume-from-reaction", { fromDrag: "yes" });

  assert.deepStrictEqual(stateChanges(), [
    ["sendToRenderer", "state-change", "idle", "idle.svg", { resumeFromReaction: true }],
    ["sendToRenderer", "state-change", "idle", "idle.svg", { resumeFromReaction: true }],
  ]);
});

test("a start that issued no drag pose does not make the press a drag for the resume guard", () => {
  // A theme without a drag asset for the direction: main answers nothing, the
  // renderer never enters a drag pose, and the resume that follows (from the
  // click reaction still playing) must still deliver the state.
  const issued = [];
  const { ipcMain, calls } = createHarness({ requestDragReaction: (direction) => issued.push(direction) && null });
  const stateChanges = () => calls.filter(([, channel]) => channel === "state-change");

  ipcMain.send("drag-lock", true, "mouse", 1);
  ipcMain.send("start-drag-reaction", "left");
  ipcMain.send("resume-from-reaction", { fromDrag: true });

  assert.deepStrictEqual(issued, ["left"]);
  assert.deepStrictEqual(stateChanges(), [
    ["sendToRenderer", "state-change", "idle", "idle.svg", { resumeFromReaction: true }],
  ]);
});

test("resume-from-reaction still reaches a normal release and a later press that has not started dragging", () => {
  const { ipcMain, calls } = createHarness();
  const stateChanges = () => calls.filter(([, channel]) => channel === "state-change");
  const expected = ["sendToRenderer", "state-change", "idle", "idle.svg", { resumeFromReaction: true }];

  ipcMain.send("drag-lock", true, "mouse", 1);
  ipcMain.send("start-drag-reaction", "left");
  ipcMain.send("drag-lock", false, "mouse", 1);
  ipcMain.send("resume-from-reaction");
  ipcMain.send("drag-lock", true, "mouse", 2);
  ipcMain.send("resume-from-reaction");

  assert.deepStrictEqual(stateChanges(), [expected, expected]);
});

test("released-pose-fallback hands main only a file name", () => {
  const seen = [];
  const { ipcMain } = createHarness({ requestReleasedPoseFallback: (file) => seen.push(file) });

  ipcMain.send("released-pose-fallback", { file: "rest.svg", extra: 1 });
  ipcMain.send("released-pose-fallback", { file: 7 });
  ipcMain.send("released-pose-fallback", null);

  assert.deepStrictEqual(seen, ["rest.svg"]);
});

test("pet interaction IPC relays only supported drag directions", () => {
  const { ipcMain, calls } = createHarness();

  ipcMain.send("start-drag-reaction", "left");
  ipcMain.send("start-drag-reaction", "right");
  ipcMain.send("start-drag-reaction", "up");

  assert.deepStrictEqual(calls, [
    ["sendToRenderer", "start-drag-reaction", "left"],
    ["sendToRenderer", "start-drag-reaction", "right"],
    ["sendToRenderer", "start-drag-reaction", null],
  ]);
});

test("a quick drop reaches the lock owner before the snapshot is cleared, without another throw sample", () => {
  const h = createHarness({ recordGravityDragSample: () => assert.fail("unexpected sample") });
  h.ipcMain.send("drag-lock", true);
  h.calls.length = 0;
  h.ipcMain.send("drag-lock", false, undefined, undefined, { x: -60, y: 14 });
  assert.deepStrictEqual(h.calls.slice(0, 3), [
    ["setDragLocked", false, { x: -60, y: 14 }],
    ["clearDragSnapshot"],
    ["syncHitWin"],
  ]);
});

test("PR #1469 drag-lock forwards its fourth argument untouched as setDragLocked's release delta", () => {
  const { ipcMain, calls } = createHarness();
  const delta = { x: 70, y: -15 };
  ipcMain.send("drag-lock", false, "mouse", 7, delta);
  const unlock = calls.find((c) => c[0] === "setDragLocked" && c[1] === false);
  assert.strictEqual(unlock[2], delta);
});

test("the preload bridge carries the release delta into the drag-lock IPC (#1469)", () => {
  const sent = [];
  const exposed = {};
  const preload = fs.readFileSync(path.join(__dirname, "../src/preload-hit.js"), "utf8");
  vm.runInNewContext(preload, {
    // preload-hit.js only talks to Electron's preload API.
    require: (id) => (id === "electron" ? {
      contextBridge: { exposeInMainWorld: (name, value) => { exposed[name] = value; } },
      ipcRenderer: { send: (channel, ...args) => sent.push([channel, ...args]), sendSync: () => null },
      webUtils: {},
    } : require(id)),
    process: { argv: [], platform: "win32" },
  });
  const { ipcMain, calls } = createHarness();
  exposed.hitAPI.dragLock(false, "mouse", 7, { x: 70, y: -15 });
  assert.deepStrictEqual(sent.map(([channel]) => channel), ["drag-lock"]);
  ipcMain.send(...sent[0]);
  const unlock = calls.find((c) => c[0] === "setDragLocked" && c[1] === false);
  assert.deepStrictEqual({ ...unlock[2] }, { x: 70, y: -15 });
});

test("the preload bridge forwards the drag id on both sides of the forced release", () => {
  const sent = [];
  const listeners = new Map();
  const exposed = {};
  const preload = fs.readFileSync(path.join(__dirname, "../src/preload-hit.js"), "utf8");
  vm.runInNewContext(preload, {
    require: (id) => (id === "electron" ? {
      contextBridge: { exposeInMainWorld: (name, value) => { exposed[name] = value; } },
      ipcRenderer: {
        send: (channel, ...args) => sent.push([channel, ...args]),
        on: (channel, listener) => listeners.set(channel, listener),
        sendSync: () => null,
      },
      webUtils: {},
    } : require(id)),
    process: { argv: [], platform: "win32" },
  });
  exposed.hitAPI.dragLock(true, "mouse", 41);
  assert.deepStrictEqual(sent, [["drag-lock", true, "mouse", 41, undefined]]);
  const received = [];
  exposed.hitAPI.onForceDragRelease((dragId) => received.push(dragId));
  listeners.get("force-drag-release")({}, 41);
  assert.deepStrictEqual(received, [41]);
});

test("a drag id that is not a number reaches the watchdog as no id", () => {
  const started = [];
  const { ipcMain } = createHarness({ onDragWatchdogStart: (drag) => started.push(drag) });
  for (const dragId of [7, undefined, "7", NaN, Infinity]) {
    ipcMain.send("drag-lock", true, "mouse", dragId);
  }
  assert.deepStrictEqual(started, [
    { dragId: 7, pointerType: "mouse" },
    { dragId: null, pointerType: "mouse" },
    { dragId: null, pointerType: "mouse" },
    { dragId: null, pointerType: "mouse" },
    { dragId: null, pointerType: "mouse" },
  ]);
});

test("only a drag-lock acquisition asks main for a prompt tick", () => {
  const acquired = [];
  const { ipcMain } = createHarness({ onDragLockAcquired: () => acquired.push("acquired") });
  ipcMain.send("drag-lock", true);
  ipcMain.send("drag-lock", false);
  ipcMain.send("drag-end", true);
  assert.deepStrictEqual(acquired, ["acquired"]);
});

test("pet interaction IPC preserves drag lock lifecycle", () => {
  const { ipcMain, calls } = createHarness();

  ipcMain.send("drag-lock", true);
  ipcMain.send("drag-lock", false);

  assert.deepStrictEqual(calls, [
    ["setDragLocked", true],
    ["setMouseOverPet", true],
    ["cancelRoam"],
    ["beginDragSnapshot"],
    ["setDragLocked", false],
    ["clearDragSnapshot"],
    ["syncHitWin"],
    ["syncDisplayedVisualGeometry"],
    // #640: the dodge defers its hit-window click-through write while a drag
    // is in flight — releasing the lock must re-run the sync.
    ["syncImeEditingPetDodge"],
  ]);
});

test("gravity: the press catches a falling pet and its release lets a clicked pet fall again", () => {
  const harness = createHarness({
    beginGravityDrag: () => harness.calls.push(["beginGravityDrag"]),
    endGravityPress: () => harness.calls.push(["endGravityPress"]),
  });
  const { ipcMain, calls } = harness;

  // A click: drag-lock(true) then drag-lock(false), with no drag-end.
  ipcMain.send("drag-lock", true);
  ipcMain.send("drag-lock", false);

  const names = calls.map((c) => c[0]);
  assert.deepStrictEqual(names.filter((n) => n.includes("Gravity")), ["beginGravityDrag", "endGravityPress"]);
  // The release runs after the lock is down, so the new fall is not caught at once.
  const unlock = calls.findIndex((c) => c[0] === "setDragLocked" && c[1] === false);
  assert.ok(unlock >= 0 && names.indexOf("endGravityPress") > unlock);
});

test("gravity: every drag move records a throw sample after moving the window", () => {
  const harness = createHarness({
    recordGravityDragSample: () => harness.calls.push(["recordGravityDragSample"]),
  });
  const { ipcMain, calls } = harness;

  ipcMain.send("drag-move");
  ipcMain.send("drag-move");

  assert.deepStrictEqual(calls.map((c) => c[0]), [
    "moveWindowForDrag",
    "recordGravityDragSample",
    "moveWindowForDrag",
    "recordGravityDragSample",
  ]);
});

for (const landed of [true, false]) {
  test(`gravity: forwards the held end-drag-reaction once when the fall ${landed ? "lands" : "is interrupted"}`, () => {
    let falling = true;
    let finishGravityFall;
    const { ipcMain, calls } = createHarness({
      isGravityFalling: () => falling,
      setGravityFallEndHandler: (handler) => { finishGravityFall = handler; },
    });
    const forwarded = () => calls.filter(([name]) => name === "sendToRenderer");
    const endReaction = ["sendToRenderer", "end-drag-reaction"];

    ipcMain.send("end-drag-reaction");
    ipcMain.send("end-drag-reaction");
    assert.deepStrictEqual(forwarded(), []);

    falling = false;
    finishGravityFall(landed, landed ? { intensity: 0 } : null);
    assert.deepStrictEqual(forwarded(), [endReaction]);
    finishGravityFall(false, null);
    assert.deepStrictEqual(forwarded(), [endReaction]);

    ipcMain.send("end-drag-reaction");
    assert.deepStrictEqual(forwarded(), [endReaction, endReaction]);
  });
}

test("gravity: the first press after a squashed landing ends the squash in the renderer", () => {
  let finishGravityFall;
  const { ipcMain, calls } = createHarness({
    setGravityFallEndHandler: (handler) => { finishGravityFall = handler; },
  });
  const sent = () => calls.filter(([name]) => name === "sendToRenderer").map(([, channel]) => channel);
  const press = () => {
    ipcMain.send("drag-lock", true);
    ipcMain.send("drag-lock", false);
  };

  press();
  assert.deepStrictEqual(sent(), [], "no landing: nothing to end");

  finishGravityFall(true, { intensity: 0 });
  finishGravityFall(false, null);
  press();
  assert.deepStrictEqual(sent(), [], "too soft to squash, or caught mid-air: nothing to end");

  finishGravityFall(true, { intensity: 0.6 });
  press();
  press();
  assert.deepStrictEqual(sent(), ["gravity-landed", "gravity-squash-end"], "once, on the next press");
});

test("gravity: drag-end starts one fall with the registered end handler after refreshing the idle visual", () => {
  let finishGravityFall;
  const harness = createHarness({
    refreshIdleVisualAfterDrag: () => harness.calls.push(["refreshIdleVisualAfterDrag"]),
    startGravityFall: (handler) => harness.calls.push(["startGravityFall", handler]),
    setGravityFallEndHandler: (handler) => { finishGravityFall = handler; },
  });
  const { ipcMain, calls, state } = harness;
  const startedFalls = () => calls.filter(([name]) => name === "startGravityFall");

  ipcMain.send("drag-end");

  assert.strictEqual(typeof finishGravityFall, "function");
  assert.deepStrictEqual(startedFalls(), [["startGravityFall", finishGravityFall]]);
  const refresh = calls.findIndex(([name]) => name === "refreshIdleVisualAfterDrag");
  const start = calls.findIndex(([name]) => name === "startGravityFall");
  assert.ok(refresh >= 0 && refresh < start);

  state.miniMode = true;
  ipcMain.send("drag-end");
  assert.deepStrictEqual(startedFalls(), [["startGravityFall", finishGravityFall]]);
});

test("gravity: only a drag-end marked intentional lets the fall measure a throw", () => {
  const intents = [];
  const { ipcMain } = createHarness({
    startGravityFall: (_handler, intentional) => intents.push(intentional),
  });

  ipcMain.send("drag-end", true);
  ipcMain.send("drag-end", false);
  ipcMain.send("drag-end");
  ipcMain.send("drag-end", "true");

  assert.deepStrictEqual(intents, [true, false, false, false]);
});

test("pet interaction IPC requires the roam cancel dependency", () => {
  assert.throws(
    () => createHarness({ cancelRoam: null }),
    /registerPetInteractionIpc requires cancelRoam/,
  );
});

test("pet interaction IPC finalizes drag end and always clears drag state", () => {
  const { ipcMain, calls, state } = createHarness();

  ipcMain.send("drag-end");
  state.keepSizeAcrossDisplays = true;
  ipcMain.send("drag-end");

  assert.deepStrictEqual(calls, [
    ["checkMiniModeSnap"],
    ["computeDragEndBounds", state.petWindowBounds, state.currentPixelSize],
    ["applyPetWindowBounds", state.clampedBounds],
    ["flushRuntimeStateToPrefs"],
    ["reassertWinTopmost"],
    ["scheduleHwndRecovery"],
    ["syncHitWin"],
    ["syncDisplayedVisualGeometry"],
    ["repositionFloatingBubbles"],
    ["setDragLocked", false],
    ["clearDragSnapshot"],
    ["syncImeEditingPetDodge"],
    ["checkMiniModeSnap"],
    ["computeDragEndBounds", state.petWindowBounds, state.effectivePixelSize],
    ["applyPetWindowBounds", state.clampedBounds],
    ["flushRuntimeStateToPrefs"],
    ["reassertWinTopmost"],
    ["scheduleHwndRecovery"],
    ["syncHitWin"],
    ["syncDisplayedVisualGeometry"],
    ["repositionFloatingBubbles"],
    ["setDragLocked", false],
    ["clearDragSnapshot"],
    ["syncImeEditingPetDodge"],
  ]);
});

test("pet interaction IPC skips drag-end clamp when mini snap starts", () => {
  const { ipcMain, calls } = createHarness({
    checkMiniModeSnap: ({ calls, state }) => {
      calls.push(["checkMiniModeSnap"]);
      state.miniMode = true;
    },
  });

  ipcMain.send("drag-end");

  assert.deepStrictEqual(calls, [
    ["checkMiniModeSnap"],
    ["setDragLocked", false],
    ["clearDragSnapshot"],
    ["syncImeEditingPetDodge"],
  ]);
});

test("drag end refreshes the idle visual only after the final bounds are applied", () => {
  let calls;
  const harness = createHarness({
    refreshIdleVisualAfterDrag: () => calls.push(["refreshIdleVisualAfterDrag"]),
  });
  calls = harness.calls;
  harness.ipcMain.send("drag-lock", false);
  assert.ok(!calls.some(([name]) => name === "refreshIdleVisualAfterDrag"));
  harness.ipcMain.send("drag-end");
  const refreshIndex = calls.findIndex(([name]) => name === "refreshIdleVisualAfterDrag");
  assert.ok(refreshIndex > calls.findIndex(([name]) => name === "applyPetWindowBounds"));
  assert.strictEqual(calls.filter(([name]) => name === "refreshIdleVisualAfterDrag").length, 1);
});

test("drag end does not refresh an idle visual during mini entry or without a window", () => {
  for (const state of [{ miniMode: true }, { miniTransitioning: true }, { hasPetWindow: false }]) {
    let refreshed = false;
    const harness = createHarness({ state, refreshIdleVisualAfterDrag: () => { refreshed = true; } });
    harness.ipcMain.send("drag-end");
    assert.strictEqual(refreshed, false);
  }
  let refreshed = false;
  const harness = createHarness({
    checkMiniModeSnap: ({ state }) => { state.miniMode = true; },
    refreshIdleVisualAfterDrag: () => { refreshed = true; },
  });
  harness.ipcMain.send("drag-end");
  assert.strictEqual(refreshed, false);
});

test("pet interaction IPC does not persist when drag-end has no clamped bounds", () => {
  const { ipcMain, calls } = createHarness({
    state: { clampedBounds: null },
  });

  ipcMain.send("drag-end");

  assert.deepStrictEqual(calls, [
    ["checkMiniModeSnap"],
    ["computeDragEndBounds", { x: 10, y: 20, width: 120, height: 80 }, { width: 90, height: 60 }],
    ["reassertWinTopmost"],
    ["scheduleHwndRecovery"],
    ["syncHitWin"],
    ["syncDisplayedVisualGeometry"],
    ["repositionFloatingBubbles"],
    ["setDragLocked", false],
    ["clearDragSnapshot"],
    ["syncImeEditingPetDodge"],
  ]);
});

test("pet interaction IPC disables mini snap without skipping drag-end cleanup", () => {
  const { ipcMain, calls, state } = createHarness({
    state: { disableMiniMode: true },
  });

  ipcMain.send("drag-end");

  assert.deepStrictEqual(calls, [
    ["computeDragEndBounds", state.petWindowBounds, state.currentPixelSize],
    ["applyPetWindowBounds", state.clampedBounds],
    ["flushRuntimeStateToPrefs"],
    ["reassertWinTopmost"],
    ["scheduleHwndRecovery"],
    ["syncHitWin"],
    ["syncDisplayedVisualGeometry"],
    ["repositionFloatingBubbles"],
    ["setDragLocked", false],
    ["clearDragSnapshot"],
    ["syncImeEditingPetDodge"],
  ]);
});

test("pet interaction IPC still clears drag state when drag end has no live pet window", () => {
  const { ipcMain, calls } = createHarness({
    state: { hasPetWindow: false },
  });

  ipcMain.send("drag-end");

  assert.deepStrictEqual(calls, [
    ["checkMiniModeSnap"],
    ["setDragLocked", false],
    ["clearDragSnapshot"],
    ["syncImeEditingPetDodge"],
  ]);
});

test("pet interaction IPC gates exit-mini-mode on current mini state", () => {
  const { ipcMain, calls, state } = createHarness();

  ipcMain.send("exit-mini-mode");
  state.miniMode = true;
  ipcMain.send("exit-mini-mode");

  assert.deepStrictEqual(calls, [
    ["exitMiniMode"],
  ]);
});

test("pet interaction IPC preserves pet-body focus behavior", () => {
  const { ipcMain, calls, state } = createHarness();

  ipcMain.send("focus-terminal");
  state.focusableIds = ["single"];
  ipcMain.send("focus-terminal");
  state.focusableIds = ["one", "two"];
  ipcMain.send("focus-terminal");

  assert.deepStrictEqual(calls, [
    ["focusLog", "focus request source=pet-body sid=- focusableCount=0"],
    ["focusLog", "focus result branch=none reason=no-focusable-session source=pet-body"],
    ["focusLog", "focus request source=pet-body sid=- focusableCount=1"],
    ["focusSession", "single", { requestSource: "pet-body" }],
    ["focusLog", "focus request source=pet-body sid=- focusableCount=2"],
    ["focusLog", "focus result branch=none reason=multi-session-open-dashboard count=2"],
    ["showDashboard"],
  ]);
});

test("pet drop opens a terminal at a dropped directory and pings the hit window (#459)", async () => {
  const { ipcMain, calls, state } = createHarness();
  state.statDirs.add("/proj/dir");
  const sender = makeDropSender();

  await sendDrop(ipcMain, ["/proj/dir"], sender);

  assert.deepStrictEqual(
    calls.filter((c) => c[0] === "openTerminalAt"),
    [["openTerminalAt", "/proj/dir"]],
  );
  assert.deepStrictEqual(sender.sent, ["pet-drop-accepted"]);
});

test("pet drop resolves a dropped file to its parent directory", async () => {
  const { ipcMain, calls, state } = createHarness();
  state.statFiles.add("/proj/dir/file.txt");
  const sender = makeDropSender();

  await sendDrop(ipcMain, ["/proj/dir/file.txt"], sender);

  assert.deepStrictEqual(
    calls.filter((c) => c[0] === "openTerminalAt"),
    [["openTerminalAt", "/proj/dir"]],
  );
  assert.deepStrictEqual(sender.sent, ["pet-drop-accepted"]);
});

test("pet drop takes the first usable path only", async () => {
  const { ipcMain, calls, state } = createHarness();
  state.statDirs.add("/first");
  state.statDirs.add("/second");
  const sender = makeDropSender();

  await sendDrop(ipcMain, [null, "", "/first", "/second"], sender);

  assert.deepStrictEqual(
    calls.filter((c) => c[0] === "openTerminalAt"),
    [["openTerminalAt", "/first"]],
  );
});

test("pet drop is disabled on macOS: no stat, no terminal, no accept ping", async () => {
  const { ipcMain, calls, state } = createHarness({ isMacPlatform: true });
  state.statDirs.add("/proj/dir");
  const sender = makeDropSender();

  await sendDrop(ipcMain, ["/proj/dir"], sender);

  assert.deepStrictEqual(calls.filter((c) => c[0] === "statPath"), []);
  assert.deepStrictEqual(calls.filter((c) => c[0] === "openTerminalAt"), []);
  assert.deepStrictEqual(sender.sent, []);
  const logs = calls.filter((c) => c[0] === "dropLog").map((c) => c[1]);
  assert.ok(logs.some((m) => m.includes("disabled on macOS")), logs.join("; "));
});

test("pet drop is ignored in mini mode and during mini transitions", async () => {
  for (const stateOverride of [{ miniMode: true }, { miniTransitioning: true }]) {
    const { ipcMain, calls, state } = createHarness({ state: stateOverride });
    state.statDirs.add("/proj");
    const sender = makeDropSender();

    await sendDrop(ipcMain, ["/proj"], sender);

    assert.deepStrictEqual(calls.filter((c) => c[0] === "statPath"), []);
    assert.deepStrictEqual(calls.filter((c) => c[0] === "openTerminalAt"), []);
    assert.deepStrictEqual(sender.sent, []);
  }
});

test("pet drop ignores invalid payloads and failed stats without launching", async () => {
  const { ipcMain, calls } = createHarness();
  const sender = makeDropSender();

  await sendDrop(ipcMain, "not-an-array", sender);
  await sendDrop(ipcMain, [], sender);
  await sendDrop(ipcMain, [123, "", null], sender);
  await sendDrop(ipcMain, ["/missing"], sender);

  assert.deepStrictEqual(calls.filter((c) => c[0] === "openTerminalAt"), []);
  assert.deepStrictEqual(sender.sent, []);
  const logs = calls.filter((c) => c[0] === "dropLog").map((c) => c[1]);
  assert.ok(logs.some((m) => m.includes("stat failed") && m.includes("/missing")), logs.join("; "));
});

test("pet drop does not ping the hit window when the terminal launch fails", async () => {
  const { ipcMain, calls, state } = createHarness({
    state: { openTerminalResult: { ok: false, message: "no terminal" } },
  });
  state.statDirs.add("/proj");
  const sender = makeDropSender();

  await sendDrop(ipcMain, ["/proj"], sender);

  assert.deepStrictEqual(
    calls.filter((c) => c[0] === "openTerminalAt"),
    [["openTerminalAt", "/proj"]],
  );
  assert.deepStrictEqual(sender.sent, []);
  const logs = calls.filter((c) => c[0] === "dropLog").map((c) => c[1]);
  assert.ok(logs.some((m) => m.includes("launch failed") && m.includes("no terminal")), logs.join("; "));
});

// ── Clawd Alive: gestures and companion observations (Task 9) ──

function companionHarness({ extra = {}, state = {}, checkMiniModeSnap } = {}) {
  const companion = [];
  const clock = { now: 10_000 };
  const flags = { dragLocked: false };
  const harness = createHarness({
    state,
    checkMiniModeSnap,
    extra: {
      handlePetGesture: (kind) => companion.push(["gesture", kind]),
      noteCompanionEvent: (kind) => companion.push(["event", kind]),
      noteCompanionDragEnd: (spot) => companion.push(["dragEnd", spot]),
      isDragLocked: () => flags.dragLocked,
      getThemeReactions: () => ({
        double: { files: ["flail-a.svg", "flail-b.svg"], duration: 3500 },
        annoyed: { file: "annoyed.svg", duration: 3500 },
        clickLeft: { file: "left.svg" },
        clickRight: { file: "right.svg" },
      }),
      getDisplayNearestPoint: (point) => {
        companion.push(["displayFor", point]);
        return { id: 7, workArea: { x: 0, y: 0, width: 1000, height: 500 } };
      },
      now: () => clock.now,
      ...extra,
    },
  });
  return { ...harness, companion, clock, flags };
}

test("gesture rejects unknown kinds", () => {
  const h = companionHarness();
  for (const kind of ["pet-start", "pet-continue", "pet-end", "hover-dwell"]) {
    h.ipcMain.send("pet-interaction:gesture", kind);
  }
  for (const kind of ["pet", "click", "", null, undefined, 1, { kind: "pet-start" }, "PET-START", "toString"]) {
    h.ipcMain.send("pet-interaction:gesture", kind);
  }
  assert.deepStrictEqual(h.companion, [
    ["gesture", "pet-start"],
    ["gesture", "pet-continue"],
    ["gesture", "pet-end"],
    ["gesture", "hover-dwell"],
  ]);
});

test("hover-move accepted by the IPC enum", () => {
  const h = companionHarness();
  h.ipcMain.send("pet-interaction:gesture", "hover-move");
  h.ipcMain.send("pet-interaction:gesture", "HOVER-MOVE");
  h.ipcMain.send("pet-interaction:gesture", "hover-moved");
  assert.deepStrictEqual(h.companion, [["gesture", "hover-move"]]);
  // Same gates as every gesture.
  h.state.miniMode = true;
  h.ipcMain.send("pet-interaction:gesture", "hover-move");
  assert.deepStrictEqual(h.companion, [["gesture", "hover-move"]]);
});

test("gesture ignored in mini, transition and drag lock", () => {
  const h = companionHarness();
  h.state.miniMode = true;
  h.ipcMain.send("pet-interaction:gesture", "pet-start");
  h.state.miniMode = false;
  h.state.miniTransitioning = true;
  h.ipcMain.send("pet-interaction:gesture", "pet-start");
  h.state.miniTransitioning = false;
  h.flags.dragLocked = true;
  h.ipcMain.send("pet-interaction:gesture", "pet-start");
  h.flags.dragLocked = false;
  assert.deepStrictEqual(h.companion, []);
  h.ipcMain.send("pet-interaction:gesture", "pet-start");
  assert.deepStrictEqual(h.companion, [["gesture", "pet-start"]]);

  // Without an isDragLocked getter the module falls back to its own view of
  // the drag-lock IPC it already handles.
  const local = companionHarness({ extra: { isDragLocked: undefined } });
  local.ipcMain.send("drag-lock", true);
  local.ipcMain.send("pet-interaction:gesture", "hover-dwell");
  local.ipcMain.send("drag-lock", false);
  local.ipcMain.send("pet-interaction:gesture", "hover-dwell");
  assert.deepStrictEqual(local.companion.filter((c) => c[0] === "gesture"), [["gesture", "hover-dwell"]]);
});

test("gesture ignored from untrusted sender", () => {
  const mainFrame = { name: "hit-main-frame" };
  const hitWc = { mainFrame };
  for (const option of [hitWc, () => hitWc]) {
    const h = companionHarness({ extra: { hitWebContents: option } });
    const listener = h.ipcMain.listeners.get("pet-interaction:gesture");
    listener({ sender: { mainFrame } , senderFrame: mainFrame }, "pet-start");
    listener({ sender: hitWc, senderFrame: { name: "iframe" } }, "pet-start");
    listener({ sender: "sender-web-contents" }, "pet-start");
    listener({ sender: hitWc, senderFrame: mainFrame }, "pet-end");
    assert.deepStrictEqual(h.companion, [["gesture", "pet-end"]]);
  }
  // A getter that has no live hit window rejects everything.
  const gone = companionHarness({ extra: { hitWebContents: () => null } });
  gone.ipcMain.listeners.get("pet-interaction:gesture")({ sender: hitWc, senderFrame: mainFrame }, "pet-start");
  assert.deepStrictEqual(gone.companion, []);
});

test("pet hover reports reach notePetHover from the hit window only, in any mode", () => {
  const hovers = [];
  const mainFrame = { name: "hit-main-frame" };
  const hitWc = { mainFrame };
  const h = companionHarness({ extra: { notePetHover: (over) => hovers.push(over), hitWebContents: hitWc } });
  const listener = h.ipcMain.listeners.get("pet-interaction:gesture");
  listener({ sender: hitWc, senderFrame: mainFrame }, "pointer-enter");
  listener({ sender: "other" }, "pointer-leave");
  // A leave must land even in mini or under the drag lock.
  h.state.miniMode = true;
  h.flags.dragLocked = true;
  listener({ sender: hitWc, senderFrame: mainFrame }, "pointer-leave");
  assert.deepStrictEqual(hovers, [true, false]);
  assert.deepStrictEqual(h.companion, [], "hover reports are not gestures");
  // Without notePetHover the kinds are just unknown gestures.
  const plain = companionHarness();
  plain.ipcMain.send("pet-interaction:gesture", "pointer-enter");
  assert.deepStrictEqual(plain.companion, []);
  // notePetHover alone registers the channel.
  const only = createHarness({ extra: { notePetHover: (over) => hovers.push(over) } });
  only.ipcMain.send("pet-interaction:gesture", "pointer-enter");
  assert.deepStrictEqual(hovers, [true, false, true]);
});

test("throwing companion getters are logged once per getter", () => {
  const boom = () => { throw new Error("boom"); };
  const logs = [];
  const h = companionHarness({ extra: { isCompanionEnabled: boom, hitWebContents: boom, companionLog: (m) => logs.push(m) } });
  for (let i = 0; i < 3; i += 1) {
    h.ipcMain.send("play-click-reaction", "left.svg", 2500);
    h.ipcMain.send("pet-interaction:gesture", "pet-start");
  }
  assert.deepStrictEqual(h.companion, []);
  assert.equal(logs.length, 2, logs.join("; "));
  assert.ok(logs.some((m) => m.includes("isCompanionEnabled")), logs.join("; "));
  assert.ok(logs.some((m) => m.includes("hitWebContents")), logs.join("; "));
});

test("click reaction notes click vs clickBurst", () => {
  const h = companionHarness();
  h.ipcMain.send("play-click-reaction", "left.svg", 2500);
  h.ipcMain.send("play-click-reaction", "annoyed.svg", 3500);
  h.ipcMain.send("play-click-reaction", "flail-b.svg", 3500);
  h.ipcMain.send("play-click-reaction", "right.svg", 2500);
  assert.deepStrictEqual(h.companion, [
    ["event", "click"],
    ["event", "clickBurst"],
    ["event", "clickBurst"],
    ["event", "click"],
  ]);
  // What plays is untouched.
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === "sendToRenderer"), [
    ["sendToRenderer", "play-click-reaction", "left.svg", 2500],
    ["sendToRenderer", "play-click-reaction", "annoyed.svg", 3500],
    ["sendToRenderer", "play-click-reaction", "flail-b.svg", 3500],
    ["sendToRenderer", "play-click-reaction", "right.svg", 2500],
  ]);

  // A theme with the single-file double form.
  const single = companionHarness({ extra: { getThemeReactions: () => ({ double: { file: "flail.svg" } }) } });
  single.ipcMain.send("play-click-reaction", "flail.svg", 3500);
  assert.deepStrictEqual(single.companion, [["event", "clickBurst"]]);
  // A throwing observer never blocks the reaction.
  const boom = companionHarness({ extra: { noteCompanionEvent: () => { throw new Error("boom"); } } });
  boom.ipcMain.send("play-click-reaction", "left.svg", 2500);
  assert.deepStrictEqual(boom.calls.filter((c) => c[0] === "sendToRenderer").length, 1);
});

test("long drag notes dragLong and reports relative drop", () => {
  const h = companionHarness({ state: { clampedBounds: { x: 200, y: 100, width: 100, height: 100 } } });
  h.ipcMain.send("drag-lock", true);
  h.clock.now += 1500;
  h.ipcMain.send("drag-lock", false);
  h.ipcMain.send("drag-end");
  // Exactly 1500 ms is not long.
  assert.deepStrictEqual(h.companion.filter((c) => c[0] === "event"), [["event", "drag"]]);

  h.ipcMain.send("drag-lock", true);
  h.clock.now += 1501;
  h.ipcMain.send("drag-lock", false);
  h.ipcMain.send("drag-end");
  assert.deepStrictEqual(h.companion.filter((c) => c[0] === "event"), [["event", "drag"], ["event", "dragLong"]]);

  // drag-end without the paired drag-lock(false) still measures from the lock.
  h.ipcMain.send("drag-lock", true);
  h.clock.now += 2000;
  h.ipcMain.send("drag-end");
  assert.deepStrictEqual(h.companion.filter((c) => c[0] === "event").length, 3);
  assert.deepStrictEqual(h.companion.filter((c) => c[0] === "event")[2], ["event", "dragLong"]);

  // Final pet center (250,150) on the 1000x500 work area of display 7.
  const ends = h.companion.filter((c) => c[0] === "dragEnd");
  assert.strictEqual(ends.length, 3);
  assert.deepStrictEqual(ends[0], ["dragEnd", { displayId: 7, x: 0.25, y: 0.3 }]);
  assert.deepStrictEqual(h.companion.find((c) => c[0] === "displayFor"), ["displayFor", { x: 250, y: 150 }]);

  // A plain lock/unlock without drag-end (a click) notes nothing.
  const click = companionHarness();
  click.ipcMain.send("drag-lock", true);
  click.ipcMain.send("drag-lock", false);
  assert.deepStrictEqual(click.companion, []);
});

test("rest spot is clamped to the work area and skipped without a display", () => {
  const h = companionHarness({ state: { clampedBounds: { x: 950, y: -80, width: 100, height: 100 } } });
  h.ipcMain.send("drag-end");
  assert.deepStrictEqual(h.companion.find((c) => c[0] === "dragEnd"), ["dragEnd", { displayId: 7, x: 1, y: 0 }]);

  // No clamped bounds: the live bounds are used.
  const live = companionHarness({ state: { clampedBounds: null, petWindowBounds: { x: 0, y: 0, width: 100, height: 50 } } });
  live.ipcMain.send("drag-end");
  assert.deepStrictEqual(live.companion.find((c) => c[0] === "dragEnd"), ["dragEnd", { displayId: 7, x: 0.05, y: 0.05 }]);

  const none = companionHarness({ extra: { getDisplayNearestPoint: () => null } });
  none.ipcMain.send("drag-end");
  assert.deepStrictEqual(none.companion, [["event", "drag"]]);
  const zero = companionHarness({ extra: { getDisplayNearestPoint: () => ({ id: 1, workArea: { x: 0, y: 0, width: 0, height: 0 } }) } });
  zero.ipcMain.send("drag-end");
  assert.deepStrictEqual(zero.companion, [["event", "drag"]]);
  const boom = companionHarness({ extra: { noteCompanionDragEnd: () => { throw new Error("boom"); } } });
  boom.ipcMain.send("drag-end");
  assert.ok(boom.calls.some((c) => c[0] === "repositionFloatingBubbles"));
  assert.ok(boom.calls.some((c) => c[0] === "setDragLocked" && c[1] === false));
});

test("drop in mini mode records no rest spot", () => {
  // Already in mini.
  const mini = companionHarness({ state: { miniMode: true } });
  mini.ipcMain.send("drag-end");
  assert.deepStrictEqual(mini.companion.filter((c) => c[0] === "dragEnd"), []);

  // The drop snapped into mini.
  const snap = companionHarness({ checkMiniModeSnap: ({ state }) => { state.miniTransitioning = true; } });
  snap.ipcMain.send("drag-end");
  assert.deepStrictEqual(snap.companion, [["event", "drag"]]);
  assert.ok(!snap.calls.some((c) => c[0] === "applyPetWindowBounds"));
});

test("missing companion options keep existing behavior", () => {
  const plain = createHarness();
  const withCompanion = companionHarness();
  // No gesture channel without a handler.
  assert.strictEqual(plain.ipcMain.listeners.has("pet-interaction:gesture"), false);
  assert.strictEqual(withCompanion.ipcMain.listeners.has("pet-interaction:gesture"), true);
  for (const h of [plain, withCompanion]) {
    h.ipcMain.send("drag-lock", true);
    h.ipcMain.send("drag-lock", false);
    h.ipcMain.send("drag-end");
    h.ipcMain.send("play-click-reaction", "annoyed.svg", 3500);
  }
  // The existing side effects are byte-identical with or without the companion.
  assert.deepStrictEqual(withCompanion.calls, plain.calls);
  assert.strictEqual(plain.calls.length > 0, true);

  withCompanion.runtime.dispose();
  assert.strictEqual(withCompanion.ipcMain.listeners.size, 0);
});

test("companion click/drag observers do no work while the feature is off", () => {
  let enabled = false;
  let themeLookups = 0;
  const h = companionHarness({
    state: { clampedBounds: { x: 200, y: 100, width: 100, height: 100 } },
    extra: {
      isCompanionEnabled: () => enabled,
      getThemeReactions: () => { themeLookups += 1; return { annoyed: { file: "annoyed.svg" } }; },
    },
  });
  h.ipcMain.send("play-click-reaction", "annoyed.svg", 3500);
  h.ipcMain.send("drag-lock", true);
  h.ipcMain.send("drag-lock", false);
  h.ipcMain.send("drag-end");
  assert.deepStrictEqual(h.companion, [], "no event, no display lookup, no rest spot");
  assert.equal(themeLookups, 0);
  // The reaction and the drag-end clamp still happen as before.
  assert.equal(h.calls.filter((c) => c[0] === "sendToRenderer" && c[1] === "play-click-reaction").length, 1);

  enabled = true;
  h.ipcMain.send("play-click-reaction", "annoyed.svg", 3500);
  h.ipcMain.send("drag-end");
  assert.deepStrictEqual(h.companion.map((c) => c[0]), ["event", "event", "displayFor", "dragEnd"]);
  assert.equal(themeLookups, 1);
});

// ── gap-hunting ──

test("drag duration boundary: 1500 ms is a drag, 1501 ms is a dragLong", () => {
  for (const [ms, expected] of [[1499, "drag"], [1500, "drag"], [1501, "dragLong"], [60_000, "dragLong"]]) {
    const h = companionHarness();
    h.ipcMain.send("drag-lock", true);
    h.clock.now += ms;
    h.ipcMain.send("drag-end");
    assert.deepStrictEqual(h.companion.filter((c) => c[0] === "event"), [["event", expected]], `${ms} ms`);
  }
});

test("time held before the first move counts toward dragLong", () => {
  const h = companionHarness();
  h.ipcMain.send("drag-lock", true);
  h.clock.now += 1400; // held still, then the first move arrives
  h.ipcMain.send("drag-move");
  h.clock.now += 200;
  h.ipcMain.send("drag-end");
  assert.deepStrictEqual(h.companion.filter((c) => c[0] === "event"), [["event", "dragLong"]]);
});

test("a clock that went backwards reads as a plain drag", () => {
  const h = companionHarness();
  h.ipcMain.send("drag-lock", true);
  h.clock.now -= 60_000;
  h.ipcMain.send("drag-end");
  assert.deepStrictEqual(h.companion.filter((c) => c[0] === "event"), [["event", "drag"]]);
});

test("a long click-hold does not leak its duration into the next drag", () => {
  const h = companionHarness();
  h.ipcMain.send("drag-lock", true);
  h.clock.now += 5000;
  h.ipcMain.send("drag-lock", false); // a long press with no drag-end
  h.clock.now += 100;
  h.ipcMain.send("drag-lock", true);
  h.clock.now += 100;
  h.ipcMain.send("drag-end");
  assert.deepStrictEqual(h.companion.filter((c) => c[0] === "event"), [["event", "drag"]]);
});

test("the duration is consumed by one drag-end", () => {
  const h = companionHarness();
  h.ipcMain.send("drag-lock", true);
  h.clock.now += 5000;
  h.ipcMain.send("drag-end");
  h.ipcMain.send("drag-end");
  assert.deepStrictEqual(h.companion.filter((c) => c[0] === "event"), [["event", "dragLong"], ["event", "drag"]]);
});

test("a hit window getter that is null, destroyed or throwing drops the gesture without throwing", () => {
  const mainFrame = { name: "hit-main-frame" };
  const live = { mainFrame };
  const destroyed = { get mainFrame() { throw new Error("Object has been destroyed"); } };
  for (const getter of [() => null, () => undefined, () => destroyed, () => { throw new Error("boom"); }]) {
    const h = companionHarness({ extra: { hitWebContents: getter } });
    const listener = h.ipcMain.listeners.get("pet-interaction:gesture");
    for (const sender of [live, destroyed, null]) {
      assert.doesNotThrow(() => listener({ sender, senderFrame: mainFrame }, "pet-start"));
    }
    assert.deepStrictEqual(h.companion, []);
  }
});

test("show-context-menu forwards shiftKey only for a strict boolean true", () => {
  const h = createHarness();
  const payloads = [
    [{ shiftKey: true }, true],
    [{ shiftKey: "true" }, false],
    [{ shiftKey: 1 }, false],
    [{ shiftKey: false }, false],
    [{}, false],
    [undefined, false],
    [null, false],
    ["shift", false],
    [true, false],
    [[true], false],
  ];
  for (const [payload] of payloads) h.ipcMain.send("show-context-menu", payload);
  const got = h.calls.filter((c) => c[0] === "showContextMenu").map((c) => c[2].shiftKey);
  assert.deepStrictEqual(got, payloads.map(([, expected]) => expected));
});

test("throwing companion observers never break the drag-end clamp, persist and cleanup", () => {
  const boom = () => { throw new Error("boom"); };
  const logs = [];
  const h = companionHarness({
    extra: {
      noteCompanionEvent: boom,
      noteCompanionDragEnd: boom,
      companionLog: (m) => logs.push(m),
    },
  });
  h.ipcMain.send("drag-lock", true);
  assert.doesNotThrow(() => h.ipcMain.send("drag-end"));
  const names = h.calls.map((c) => c[0]);
  for (const expected of ["applyPetWindowBounds", "flushRuntimeStateToPrefs", "reassertWinTopmost", "syncHitWin"]) {
    assert.ok(names.includes(expected), expected);
  }
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === "setDragLocked").map((c) => c[1]), [true, false]);
  assert.ok(logs.length >= 2, logs.join("; "));

  const display = companionHarness({ extra: { getDisplayNearestPoint: boom } });
  display.ipcMain.send("drag-lock", true);
  assert.doesNotThrow(() => display.ipcMain.send("drag-end"));
  assert.ok(display.calls.some((c) => c[0] === "flushRuntimeStateToPrefs"));
  assert.deepStrictEqual(display.calls.filter((c) => c[0] === "setDragLocked").map((c) => c[1]), [true, false]);
});

// A forced release (Windows drag watchdog, theme reload mid-drag) lets a live
// hit window finish the gesture through drag-end; when it cannot, main
// finishes the gesture the same way on its behalf, once.
function createFallbackHarness(overrides = {}) {
  let falling = false;
  let finishGravityFall;
  const harness = createHarness({
    isGravityFalling: () => falling,
    startGravityFall: () => {
      falling = true;
      return true;
    },
    setGravityFallEndHandler: (handler) => { finishGravityFall = handler; },
    ...overrides,
  });
  const channels = () => harness.calls
    .filter(([name]) => name === "sendToRenderer")
    .map(([, channel]) => channel);
  return {
    ...harness,
    channels,
    land: () => { falling = false; finishGravityFall(true, null); },
  };
}

test("a gesture main finishes on the hit window's behalf: a live window ends the pose only after landing", () => {
  const h = createFallbackHarness();
  h.ipcMain.send("drag-lock", true, "mouse", 7);
  h.ipcMain.send("drag-end", true);
  assert.deepStrictEqual(h.channels(), [], "the pose is held while the pet falls");
  h.ipcMain.send("end-drag-reaction");
  h.land();
  assert.deepStrictEqual(h.channels(), ["end-drag-reaction"]);
});

test("a gesture main finishes on the hit window's behalf: main clamps, saves, falls, ends the pose after landing", () => {
  const h = createFallbackHarness();
  h.ipcMain.send("drag-lock", true, "mouse", 7);
  const before = h.calls.length;
  h.runtime.finishDragGestureOnBehalf();

  assert.deepStrictEqual(h.calls.slice(before), [
    ["checkMiniModeSnap"],
    ["computeDragEndBounds", h.state.petWindowBounds, h.state.currentPixelSize],
    ["applyPetWindowBounds", h.state.clampedBounds],
    ["flushRuntimeStateToPrefs"],
    ["reassertWinTopmost"],
    ["scheduleHwndRecovery"],
    ["syncHitWin"],
    ["syncDisplayedVisualGeometry"],
    ["repositionFloatingBubbles"],
    ["setDragLocked", false],
    ["clearDragSnapshot"],
    ["syncImeEditingPetDodge"],
  ]);
  assert.deepStrictEqual(h.channels(), [], "the pose is held while the pet falls");
  h.land();
  assert.deepStrictEqual(h.channels(), ["end-drag-reaction"]);
});

test("a gesture main finishes on the hit window's behalf: with no fall, the pose ends right away", () => {
  const h = createFallbackHarness({ startGravityFall: () => false });
  h.ipcMain.send("drag-lock", true, "mouse", 7);
  h.runtime.finishDragGestureOnBehalf();
  assert.deepStrictEqual(h.channels(), ["end-drag-reaction"]);
  h.land();
  assert.deepStrictEqual(h.channels(), ["end-drag-reaction"], "nothing is left to end later");
});

test("a gesture main finishes on the hit window's behalf: the hit window's own drag-end cannot finish it twice", () => {
  const h = createFallbackHarness();
  h.ipcMain.send("drag-lock", true, "mouse", 7);
  h.runtime.finishDragGestureOnBehalf();
  h.land();
  const before = h.calls.length;
  // The hit window's own stop path: drag-lock(false, dragId) then drag-end.
  h.ipcMain.send("drag-lock", false, undefined, 7);
  h.ipcMain.send("drag-end", false);
  const names = h.calls.slice(before).map(([name]) => name);
  for (const onceOnly of ["checkMiniModeSnap", "computeDragEndBounds", "flushRuntimeStateToPrefs", "startGravityFall"]) {
    assert.ok(!names.includes(onceOnly), `${onceOnly} must not run a second time`);
  }
  assert.deepStrictEqual(h.channels().slice(-1), ["end-drag-reaction"], "the pose ends once");
  assert.ok(!names.includes("sendToRenderer"), "no second pose end");
});

test("a gesture main finishes on the hit window's behalf: drag-lock(false, dragId) records the gesture the hit window closed", () => {
  const h = createFallbackHarness();
  h.ipcMain.send("drag-lock", true, "mouse", 7);
  // The live window answers the forced release for drag 7.
  h.ipcMain.send("drag-lock", false, undefined, 7);
  h.ipcMain.send("drag-end", false);
  h.land();
  assert.equal(h.runtime.hitWindowClosedDrag(7), true);
  assert.equal(h.runtime.hitWindowClosedDrag(8), false);
});

test("a late drag-lock(false) for a gesture main already finished does not let the pet fall again", () => {
  // Gravity's end of press lets a pet caught in mid-air fall again. The lock
  // the hit window releases after main's own finish belongs to a gesture that
  // already dropped, so that release must not start a second fall.
  const h = createFallbackHarness({ endGravityPress: () => h.calls.push(["endGravityPress"]) });
  h.ipcMain.send("drag-lock", true, "mouse", 7);
  h.runtime.finishDragGestureOnBehalf();
  const before = h.calls.length;
  h.ipcMain.send("drag-lock", false, undefined, 7);
  h.ipcMain.send("drag-end", false);
  const names = h.calls.slice(before).map(([name]) => name);
  assert.ok(!names.includes("endGravityPress"), "no second fall");
  for (const kept of ["setDragLocked", "clearDragSnapshot", "syncHitWin", "syncImeEditingPetDodge"]) {
    assert.ok(names.includes(kept), `${kept} still runs`);
  }

  // A press that took the lock since owns a live gesture: its release still
  // ends the press, and lets a pet caught in mid-air fall again.
  h.ipcMain.send("drag-lock", true, "mouse", 8);
  const pressBefore = h.calls.length;
  h.ipcMain.send("drag-lock", false, undefined, 8);
  assert.equal(h.calls.slice(pressBefore).filter(([name]) => name === "endGravityPress").length, 1);

  // Without main's finish, the hit window's own release ends the press as before.
  const live = createFallbackHarness({ endGravityPress: () => live.calls.push(["endGravityPress"]) });
  live.ipcMain.send("drag-lock", true, "mouse", 7);
  const liveBefore = live.calls.length;
  live.ipcMain.send("drag-lock", false, undefined, 7);
  assert.equal(live.calls.slice(liveBefore).filter(([name]) => name === "endGravityPress").length, 1);
});

test("a gesture main finishes on the hit window's behalf: a second finish for the same press finishes nothing", () => {
  const h = createFallbackHarness();
  h.ipcMain.send("drag-lock", true, "mouse", 7);
  assert.equal(h.runtime.finishDragGestureOnBehalf(), true);
  const before = h.calls.length;
  // The crash recovery calls without arguments; a repeated call is harmless.
  assert.equal(h.runtime.finishDragGestureOnBehalf(), false);
  assert.equal(h.runtime.finishDragGestureOnBehalf(7, h.runtime.currentDragLockHolderPress()), false);
  const names = h.calls.slice(before).map(([name]) => name);
  for (const onceOnly of ["checkMiniModeSnap", "flushRuntimeStateToPrefs", "sendToRenderer"]) {
    assert.ok(!names.includes(onceOnly), `${onceOnly} must not run a second time`);
  }
  // After a new press the finish on behalf is live again.
  h.ipcMain.send("drag-lock", true, "mouse", 8);
  assert.equal(h.runtime.finishDragGestureOnBehalf(8, h.runtime.currentDragLockHolderPress()), true);
});

test("a drag-end while already in mini mode runs no snap, whatever the mini setting", () => {
  // The guard before the snap is what keeps a mini pet in place; without it
  // the snap would run on a pet that is already mini.
  for (const disableMiniMode of [false, true]) {
    const h = createHarness({ state: { miniMode: true, disableMiniMode } });
    h.ipcMain.send("drag-end", true);
    const names = h.calls.map(([name]) => name);
    assert.ok(!names.includes("checkMiniModeSnap"), `checkMiniModeSnap with disableMiniMode=${disableMiniMode}`);
    assert.ok(!names.includes("flushRuntimeStateToPrefs"), "no clamp or save in mini");
  }
});

test("a gesture main finishes on the hit window's behalf: a finish that throws still ends the pose and frees the lock", () => {
  const h = createFallbackHarness({
    startGravityFall: () => false,
    applyPetWindowBounds: () => { throw new Error("window gone"); },
  });
  h.ipcMain.send("drag-lock", true, "mouse", 7);
  const before = h.calls.length;
  // The caller (main's fallback timer, the crash recovery) logs the error.
  assert.throws(() => h.runtime.finishDragGestureOnBehalf(), /window gone/);
  const names = h.calls.slice(before).map(([name]) => name);
  assert.ok(names.includes("sendToRenderer"), "the drag pose does not stay behind");
  for (const freed of ["setDragLocked", "clearDragSnapshot"]) {
    assert.ok(names.includes(freed), `${freed} still runs`);
  }
});

test("a drag-end main skips for a finished press does not swallow a later unpaired drag-end", () => {
  const h = createFallbackHarness();
  h.ipcMain.send("drag-lock", true, "mouse", 7);
  h.runtime.finishDragGestureOnBehalf();
  h.land();
  const before = h.calls.length;
  h.ipcMain.send("drag-lock", false, undefined, 7);
  h.ipcMain.send("drag-end", false);
  assert.ok(
    !h.calls.slice(before).some(([name]) => name === "flushRuntimeStateToPrefs"),
    "the late drag-end of the finished gesture finishes nothing",
  );
  // A drag-end with no press of its own is a gesture of its own.
  h.ipcMain.send("drag-end", true);
  assert.equal(
    h.calls.slice(before).filter(([name]) => name === "flushRuntimeStateToPrefs").length,
    1,
    "the unpaired drag-end finishes normally",
  );
});

test("a hit window reply that arrives after main finished the gesture is harmless", () => {
  // While the pet falls, a late end-drag-reaction keeps the pose held; the
  // landing still ends it exactly once.
  const falling = createFallbackHarness();
  falling.ipcMain.send("drag-lock", true, "mouse", 7);
  falling.runtime.finishDragGestureOnBehalf();
  const before = falling.calls.length;
  falling.ipcMain.send("end-drag-reaction");
  falling.land();
  assert.deepStrictEqual(falling.channels().slice(-1), ["end-drag-reaction"], "the pose ends once, after landing");
  assert.equal(falling.calls.slice(before).filter(([name]) => name === "sendToRenderer").length, 1);

  // With no fall the pose has already ended: a late end-drag-reaction repeats
  // the message, which the renderer ignores (nothing is being dragged), and
  // a late drag-end runs no clamp, save or fall.
  const landed = createFallbackHarness({ startGravityFall: () => false });
  landed.ipcMain.send("drag-lock", true, "mouse", 7);
  landed.runtime.finishDragGestureOnBehalf();
  const landedBefore = landed.calls.length;
  landed.ipcMain.send("drag-lock", false, undefined, 7);
  landed.ipcMain.send("end-drag-reaction");
  landed.ipcMain.send("drag-end", false);
  const names = landed.calls.slice(landedBefore).map(([name]) => name);
  assert.deepStrictEqual(names.filter((n) => n === "sendToRenderer"), ["sendToRenderer"], "the repeated pose end is the only renderer message");
  for (const skipped of ["checkMiniModeSnap", "computeDragEndBounds", "flushRuntimeStateToPrefs", "startGravityFall"]) {
    assert.ok(!names.includes(skipped), `${skipped} must not run for the late reply`);
  }
  const lockWrites = landed.calls.slice(landedBefore).filter(([name]) => name === "setDragLocked");
  assert.ok(lockWrites.length >= 1 && lockWrites.every(([, value]) => value === false), "the late reply only re-frees the lock");
});

// ── Clawd Alive × gravity ──

function gravityCompanionHarness(overrides = {}) {
  let falling = false;
  let finishGravityFall;
  const h = companionHarness({
    state: { clampedBounds: { x: 200, y: 100, width: 100, height: 100 } },
    extra: {
      isGravityFalling: () => falling,
      startGravityFall: () => { falling = true; return true; },
      setGravityFallEndHandler: (handler) => { finishGravityFall = handler; },
      ...overrides,
    },
  });
  return {
    ...h,
    end: (landed, landing = null) => { falling = false; finishGravityFall(landed, landing); },
    spots: () => h.companion.filter((c) => c[0] === "dragEnd").map((c) => c[1]),
  };
}

test("with gravity on, the rest spot is where the pet lands, not where it was let go", () => {
  const h = gravityCompanionHarness();
  h.ipcMain.send("drag-lock", true, "mouse", 1);
  h.ipcMain.send("drag-lock", false, undefined, 1);
  h.ipcMain.send("drag-end", true);
  assert.deepStrictEqual(h.spots(), [], "nothing is recorded in mid-air");
  h.state.petWindowBounds = { x: 400, y: 400, width: 100, height: 100 };
  h.end(true);
  assert.deepStrictEqual(h.spots(), [{ displayId: 7, x: 0.45, y: 0.9 }]);
  // A later fall with no drag behind it (gravity switched on, send to display)
  // is not a place the user chose.
  h.end(true);
  assert.equal(h.spots().length, 1);
});

test("every landing is reported once, with how hard it was and whether he was thrown", () => {
  const landings = [];
  const h = gravityCompanionHarness({ noteCompanionLanding: (landing) => landings.push(landing) });
  h.ipcMain.send("drag-lock", true, "mouse", 1);
  h.ipcMain.send("drag-end", true);
  h.end(true);
  assert.deepStrictEqual(landings, [], "a landing without details is nothing to react to");
  h.ipcMain.send("drag-lock", true, "mouse", 2);
  h.ipcMain.send("drag-end", true);
  h.end(true, { intensity: 0.7, thrown: true });
  assert.deepStrictEqual(landings, [{ intensity: 0.7, thrown: true }]);
  const off = gravityCompanionHarness({ isCompanionEnabled: () => false, noteCompanionLanding: (landing) => landings.push(landing) });
  off.ipcMain.send("drag-end", true);
  off.end(true, { intensity: 0.7, thrown: true });
  assert.equal(landings.length, 1);
});

test("a fall caught by a new drag records no rest spot for the first drop", () => {
  const h = gravityCompanionHarness();
  h.ipcMain.send("drag-lock", true, "mouse", 1);
  h.ipcMain.send("drag-end", true);
  h.ipcMain.send("drag-lock", true, "mouse", 2);
  h.end(true);
  assert.deepStrictEqual(h.spots(), []);
});

test("a fall that ends without landing records no rest spot", () => {
  const h = gravityCompanionHarness();
  h.ipcMain.send("drag-lock", true, "mouse", 1);
  h.ipcMain.send("drag-end", true);
  h.end(false);
  h.end(true);
  assert.deepStrictEqual(h.spots(), []);
});

test("a drag main finishes on the hit window's behalf is one mood event", () => {
  const h = gravityCompanionHarness({ startGravityFall: () => false });
  h.ipcMain.send("drag-lock", true, "mouse", 7);
  h.clock.now += 2000;
  h.runtime.finishDragGestureOnBehalf();
  h.ipcMain.send("drag-lock", false, undefined, 7);
  h.ipcMain.send("drag-end", false);
  assert.deepStrictEqual(h.companion.filter((c) => c[0] === "event"), [["event", "dragLong"]]);
  assert.equal(h.spots().length, 1);
});
