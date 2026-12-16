"use strict";

// Clawd Alive: source-slice checks for how main.js wires the companion arbiter
// into the existing idle machinery (same style as main-idle-activity-wiring).

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { it } = require("node:test");
const { createDisplayedVisualProjection } = require("../src/displayed-visual-projection");

const source = fs.readFileSync(path.join(__dirname, "..", "src", "main.js"), "utf8").replace(/\r\n/g, "\n");

function slice(startMarker, endMarker, from = 0) {
  const start = source.indexOf(startMarker, from);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `missing source between ${startMarker} and ${endMarker}`);
  return source.slice(start, end);
}

const COMPANION_KEYS = [
  "companionEnabled",
  "companionPersonality",
  "companionAutonomy",
  "companionInteractions",
  "companionMemory",
  "companionMischief",
];

function gateHarness() {
  const gateSource = slice("function canPlayIdleActivity() {", '\nconst _idleActivity = require("./idle-activity")');
  const ctx = {
    win: { isDestroyed: () => false, isVisible: () => true },
    doNotDisturb: false,
    lowPowerIdlePaused: false,
    idlePaused: false,
    menuOpen: false,
    _gravity: { isFalling: () => false },
    petWindowRuntime: {
      isDragLocked: () => false,
      isSettingsSizePreviewActive: () => false,
      isPetEffectivelyHidden: () => false,
    },
    _mini: { getMiniMode: () => false, getMiniTransitioning: () => false },
    anySessionInProgress: () => false,
    _perm: { hasVisiblePermissionBubbles: () => false },
    _state: { isSettingsPreviewVisual: () => false },
    pendingPermissions: [],
    getActiveTheme: () => ({ timings: { mouseSleepTimeout: 60000 } }),
    _companion: { sleepClockMs: (mouseStillMs) => mouseStillMs, sleepTimeoutMs: (baseMs) => baseMs },
    _tick: { _mouseStillSince: 1000 },
    Date: { now: () => 1000 },
  };
  const fns = vm.runInNewContext(`${gateSource}\n({ canPlayIdleActivity, isPetFreeForIdle });`, ctx);
  return { ctx, ...fns, gateSource };
}

it("canPlayIdleActivity delegates to isPetFreeForIdle", () => {
  const { ctx, canPlayIdleActivity, isPetFreeForIdle, gateSource } = gateHarness();
  assert.match(gateSource, /function canPlayIdleActivity\(\) \{\n\s+return isPetFreeForIdle\(\);\n\}/);
  assert.equal(canPlayIdleActivity(), true);
  assert.equal(isPetFreeForIdle(), true);
  for (const close of [
    (c) => { c.doNotDisturb = true; },
    (c) => { c._mini.getMiniTransitioning = () => true; },
    (c) => { c.anySessionInProgress = () => true; },
    (c) => { c._gravity.isFalling = () => true; },
    (c) => { c.Date.now = () => 61000; },
  ]) {
    const h = gateHarness();
    close(h.ctx);
    assert.equal(h.isPetFreeForIdle(), false);
    assert.equal(h.canPlayIdleActivity(), false);
  }
});

const companionSource = slice("// ── Clawd Alive companion", "// Convenience getters for mini state");

function companionHarness(prefs = {}) {
  const bridgeSyncs = [];
  const earnedChecks = [];
  const values = {
    freeRoam: false,
    idleActivities: false,
    companionEnabled: false,
    companionPersonality: "balanced",
    companionAutonomy: true,
    companionInteractions: true,
    companionMemory: true,
    ...prefs,
  };
  const subscriptions = new Map();
  const configureCalls = [];
  const hitSends = [];
  const nudges = [];
  const trackingPushes = [];
  let runtimeOptions = null;
  let storeOptions = null;
  const warnings = [];
  const runtime = {
    // JSON round-trip: objects built inside the vm context have a foreign prototype.
    configure: (config) => configureCalls.push(JSON.parse(JSON.stringify(config))),
    isAnimating: () => false,
    socialChecks: 0,
    checkSocial: () => { runtime.socialChecks += 1; },
    away: false,
    isAway: () => runtime.away,
  };
  const ctx = {
    require: (id) => {
      if (id === "./companion-runtime") {
        return { createCompanionRuntime: (options) => { runtimeOptions = options; return runtime; } };
      }
      if (id === "./user-presence") {
        return { createUserPresence: () => ({ sample: () => 1234 }) };
      }
      if (id === "./companion-geometry") return require("../src/companion-geometry");
      if (id === "./companion-store") {
        return { createCompanionStore: (options) => { storeOptions = options; return { kind: "store" }; } };
      }
      throw new Error(`unexpected require ${id}`);
    },
    syncPointerBridge: (enabled) => { bridgeSyncs.push(enabled); },
    // Wardrobe pieces the memories have earned, also defined outside this slice.
    syncEarnedPieces: (options) => { earnedChecks.push(JSON.parse(JSON.stringify(options || {}))); },
    path,
    app: { getPath: (name) => (name === "userData" ? "/user-data" : null) },
    screen: {
      getAllDisplays: () => [
        { id: 1, workArea: { x: 0, y: 0, width: 100, height: 100 } },
        { id: 2, workArea: { x: 100, y: 0, width: 50, height: 50 } },
      ],
    },
    _settingsController: {
      get: (key) => values[key],
      subscribeKey: (key, fn) => {
        assert.ok(!subscriptions.has(key), `duplicate subscription for ${key}`);
        subscriptions.set(key, fn);
      },
    },
    _roam: { isRoamAnimating: () => "roam-animating" },
    _state: { getCurrentState: () => "idle" },
    _tick: { restoreIdleVisual: () => "restored" },
    getActiveTheme: () => ({ name: "theme" }),
    isPetFreeForIdle: () => "free",
    isVisualGenerationCurrent: () => true,
    sendToRenderer: (...args) => { nudges.push(["render", ...args]); return null; },
    // Mood card push (spec 2026-11-04 §3), defined outside this slice.
    nudgeCompanionMood: (result) => { nudges.push(["nudge"]); return result; },
    sendToHitWin: (...args) => hitSends.push(JSON.parse(JSON.stringify(args))),
    console: { warn: (...args) => warnings.push(args.map(String).join(" ")) },
    process: { platform: process.platform },
    _cursorTrust: { enabled: "xwayland-flag", notePetHover() {} },
    pushCompanionPointerTracking: () => { trackingPushes.push(1); },
    // Declared next to sendToRenderer, outside this slice.
    checkCompanionSocial: null,
    queueMicrotask,
  };
  vm.runInNewContext(`${companionSource}\nthis._companionOut = _companion;\nthis._isPetGesturesEnabled = isPetGesturesEnabled;`, ctx);
  return {
    bridgeSyncs, earnedChecks, ctx, values, subscriptions, configureCalls, hitSends, nudges, runtime, runtimeOptions, storeOptions, trackingPushes,
    warnings, out: ctx._companionOut, isPetGesturesEnabled: ctx._isPetGesturesEnabled,
  };
}

it("companion is created with the shared gate, lazy mode and its own state file", () => {
  const h = companionHarness();
  assert.equal(h.out, h.runtime);
  assert.equal(h.runtimeOptions.canPlay, h.ctx.isPetFreeForIdle);
  // A friend's scene starts only through the idle gate, read at call time,
  // so it never cuts a click reaction (it only continues under the test gate).
  assert.equal(h.runtimeOptions.canStartSocial(), "free");
  h.ctx.isPetFreeForIdle = () => false;
  assert.equal(h.runtimeOptions.canStartSocial(), false);
  h.ctx.isPetFreeForIdle = () => "free";
  assert.equal(h.runtimeOptions.store.kind, "store");
  assert.equal(h.storeOptions.filePath, path.join("/user-data", "companion-state.json"));
  assert.equal(h.runtimeOptions.isRoamAnimating(), "roam-animating");
  assert.equal(h.runtimeOptions.getCurrentState(), "idle");
  assert.equal(h.runtimeOptions.restoreIdleVisual(), "restored");
  assert.deepEqual(h.runtimeOptions.getTheme(), { name: "theme" });

  // Mode is read at call time from the committed prefs, roam first.
  const mode = h.runtimeOptions.getIdleMode;
  assert.equal(mode(), "none");
  h.values.idleActivities = true;
  assert.equal(mode(), "activities");
  h.values.freeRoam = true;
  assert.equal(mode(), "roam");

  const workArea = h.runtimeOptions.getDisplayWorkArea;
  assert.deepEqual(workArea(2), { x: 100, y: 0, width: 50, height: 50 });
  assert.equal(workArea(99), null);
  h.ctx.screen.getAllDisplays = () => { throw new Error("not ready"); };
  assert.equal(workArea(1), null);
});

it("companion subscribes to all companion keys", () => {
  const h = companionHarness({ companionEnabled: true, companionPersonality: "shy", companionMemory: false });
  assert.deepEqual(h.configureCalls, [{
    enabled: true,
    personality: "shy",
    autonomy: true,
    interactions: true,
    memory: false,
    mischief: false,
  }]);
  assert.deepEqual([...h.subscriptions.keys()].sort(), [...COMPANION_KEYS].sort());
  for (const key of COMPANION_KEYS) {
    const snapshot = {
      companionEnabled: true,
      companionPersonality: "playful",
      companionAutonomy: false,
      companionInteractions: false,
      companionMemory: true,
      companionMischief: true,
    };
    h.subscriptions.get(key)(snapshot[key], snapshot);
    assert.deepEqual(h.configureCalls[h.configureCalls.length - 1], {
      enabled: true,
      personality: "playful",
      autonomy: false,
      interactions: false,
      memory: true,
      mischief: true,
    }, key);
  }
});

it("before-quit disposes companion", () => {
  const quit = slice('app.on("before-quit", (event) => {', "\n  });");
  const dispose = quit.indexOf("_companion.dispose();");
  const flush = quit.indexOf("flushRuntimeStateToPrefs();");
  assert.ok(dispose > 0, "missing _companion.dispose()");
  assert.ok(flush > dispose, "dispose must run before flushRuntimeStateToPrefs()");
  assert.ok(quit.indexOf("quitCleanupStarted = true;") < dispose, "dispose runs once, inside the cleanup guard");
});

it("roam ctx isIdleActivityPlaying includes companion", () => {
  const roamCtx = slice("const _roamCtx = {", 'const _roam = require("./roam")');
  // The idle-activity line stays byte-identical; the companion beat gets its
  // own gate right next to it (both hold walks).
  assert.ok(roamCtx.includes("isIdleActivityPlaying: () => _idleActivity.isAnimating(),"));
  // Walks wait for any companion visual, petting session, queued welcome and
  // the short breather after them (holdsRoam), not only a playing visual.
  assert.ok(roamCtx.includes("isCompanionPlaying: () => _companion.holdsRoam(),"));
  assert.ok(roamCtx.includes("getRoamDelayMs: (isFirst, baseMs) => _companion.getRoamDelayMs(isFirst, baseMs),"));
  assert.ok(roamCtx.includes("pickPreferredTarget: (args) => _companion.pickRoamTarget(args),"));
  assert.ok(roamCtx.includes("onWalkFinished: (info) => nudgeCompanionMood(_companion.noteWalkFinished(info)),"));
  assert.ok(roamCtx.includes("pickWalkVisual: () => _companion.pickWalkVisual(),"));
  // R11: the rest spot compares real display ids, from the same nearest pick.
  assert.ok(roamCtx.includes("getNearestDisplayId,"));
  const helper = slice("function getNearestDisplayId(cx, cy) {", "\n}\n");
  assert.ok(helper.includes("findNearestDisplayId(screen.getAllDisplays(), cx, cy)"));
});

it("state ctx asks the companion for the dreamy sleep visual", () => {
  const stateCtx = slice("const _stateCtx = {", 'const _state = require("./state")');
  assert.ok(stateCtx.includes("pickSleepVisual: (state, options) => _companion.pickSleepVisual(state, options),"));
});

it("state ctx asks the companion for the work escalation visual", () => {
  const stateCtx = slice("const _stateCtx = {", 'const _state = require("./state")');
  assert.ok(stateCtx.includes("pickWorkVisual: (state, info) => _companion.pickWorkVisual(state, info),"));
});

it("idle activities, tick and settings IPC reach the companion", () => {
  const controller = slice('const _idleActivity = require("./idle-activity")', "\n});");
  assert.ok(controller.includes("chooser: (args) => nudgeCompanionMood(_companion.chooseIdleActivity(args)),"));
  const tickCtx = slice("const _tickCtx = {", 'const _tick = require("./tick")');
  assert.ok(tickCtx.includes("get companion() { return _companion; }"));
  const settingsIpc = slice("const settingsIpcRuntime = registerSettingsIpc({", "\n});");
  // A getter: registerSettingsIpc runs before the companion is constructed,
  // and the reset handler reads options.companionRuntime at call time.
  assert.ok(settingsIpc.includes("get companionRuntime() { return _companion; },"));
});

it("does not reuse the telegram companion name", () => {
  assert.ok(!companionSource.includes("telegramCompanion"));
});

// ── Task 9: petting / hover gestures and click / drag observation ──

it("petGesturesEnabled is companionEnabled && companionInteractions", () => {
  const cases = [
    [false, false, false],
    [false, true, false],
    [true, false, false],
    [true, true, true],
  ];
  for (const [enabled, interactions, expected] of cases) {
    const h = companionHarness({ companionEnabled: enabled, companionInteractions: interactions });
    assert.equal(h.isPetGesturesEnabled(), expected, `${enabled}/${interactions}`);
    assert.equal(h.isPetGesturesEnabled({ companionEnabled: enabled, companionInteractions: interactions }), expected);
  }
});

it("hit-state-sync carries petGesturesEnabled after load", () => {
  const sync = slice("function syncHitStateAfterLoad() {", "\n}");
  assert.ok(sync.includes("petGesturesEnabled: isPetGesturesEnabled(),"));
  // The existing fields stay.
  assert.ok(sync.includes("currentState: _state.getCurrentState(),"));
  assert.ok(sync.includes("miniMode: _mini.getMiniMode(),"));
  assert.ok(sync.includes("dndEnabled: doNotDisturb,"));
});

it("toggling either gesture pref pushes hit-state-sync, other companion keys do not", () => {
  const h = companionHarness();
  const snapshot = {
    companionEnabled: true,
    companionPersonality: "balanced",
    companionAutonomy: true,
    companionInteractions: true,
    companionMemory: true,
  };
  for (const key of ["companionPersonality", "companionAutonomy", "companionMemory"]) {
    h.subscriptions.get(key)(snapshot[key], snapshot);
  }
  assert.deepEqual(h.hitSends, []);
  assert.equal(h.trackingPushes.length, 0, "only the Alive toggle pushes pointer tracking");
  h.subscriptions.get("companionEnabled")(true, snapshot);
  assert.equal(h.trackingPushes.length, 1);
  h.subscriptions.get("companionInteractions")(false, { ...snapshot, companionInteractions: false });
  assert.deepEqual(h.hitSends, [
    ["hit-state-sync", { petGesturesEnabled: true, petHoverReports: false }],
    ["hit-state-sync", { petGesturesEnabled: false }],
  ]);
  // configure() still runs for every key.
  assert.equal(h.configureCalls.length, 1 + 5);
});

it("pet hover reports: on with Clawd Alive under XWayland only; Alive off forgets the hover", () => {
  const h = companionHarness();
  const hovers = [];
  h.ctx._cursorTrust = { enabled: true, notePetHover: (over) => hovers.push(over) };
  assert.equal(h.ctx.isPetHoverReportsEnabled({ companionEnabled: true }), true);
  assert.equal(h.ctx.isPetHoverReportsEnabled({ companionEnabled: false }), false);
  h.subscriptions.get("companionEnabled")(true, { companionEnabled: true, companionInteractions: false });
  h.subscriptions.get("companionEnabled")(false, { companionEnabled: false });
  assert.deepEqual(h.hitSends, [
    ["hit-state-sync", { petGesturesEnabled: false, petHoverReports: true }],
    ["hit-state-sync", { petGesturesEnabled: false, petHoverReports: false }],
  ]);
  assert.deepEqual(hovers, [false]);
  h.ctx._cursorTrust = { enabled: false, notePetHover() {} };
  assert.equal(h.ctx.isPetHoverReportsEnabled({ companionEnabled: true }), false, "outside XWayland");
  const sync = slice("function syncHitStateAfterLoad() {", "\n}");
  assert.ok(sync.includes("petHoverReports: isPetHoverReportsEnabled(),"));
  const registration = slice("registerPetInteractionIpc({", "registerPermissionIpc({");
  assert.ok(registration.includes("notePetHover: (over) => _cursorTrust.notePetHover(over),"));
  const trust = slice("// ── Clawd Alive: XWayland cursor trust", "const _tickCtx = {");
  assert.ok(trust.includes("pet: w === hitWin"));
});

it("pet interaction IPC reaches the companion and trusts only the hit window", () => {
  const registration = slice("registerPetInteractionIpc({", "registerPermissionIpc({");
  assert.ok(registration.includes(
    'handlePetGesture: (kind) => nudgeCompanionMood(\n      _companion.handleGesture(kind, kind === "hover-dwell" ? companionHoverInfo() : undefined)\n    ),',
  ));
  assert.ok(registration.includes("noteCompanionEvent: (kind) => nudgeCompanionMood(_companion.noteEvent(kind)),"));
  assert.ok(registration.includes("noteCompanionDragEnd: (spot) => nudgeCompanionMood(_companion.noteDragEnd(spot)),"));
  assert.ok(registration.includes("hitWebContents: () => (hitWin && !hitWin.isDestroyed() ? hitWin.webContents : null),"));
  assert.ok(registration.includes("isDragLocked: () => petWindowRuntime.isDragLocked(),"));
  assert.ok(registration.includes("getThemeReactions: () => {"));
  assert.ok(registration.includes("getDisplayNearestPoint: (point) => screen.getDisplayNearestPoint(point),"));
});

// ── Clawd Mischief (Task 4) ──

it("main wires companionMischief", () => {
  // Pref default is true; only a strict true turns it on.
  const on = companionHarness({ companionEnabled: true, companionMischief: true });
  assert.equal(on.configureCalls[0].mischief, true);
  for (const value of [false, undefined, "true", 1]) {
    const h = companionHarness({ companionEnabled: true, companionMischief: value });
    assert.equal(h.configureCalls[0].mischief, false, String(value));
  }
  // Toggling the key reconfigures without touching the hit window.
  const h = companionHarness({ companionEnabled: true, companionMischief: true });
  const snapshot = {
    companionEnabled: true,
    companionPersonality: "balanced",
    companionAutonomy: true,
    companionInteractions: true,
    companionMemory: true,
    companionMischief: false,
  };
  h.subscriptions.get("companionMischief")(false, snapshot);
  assert.equal(h.configureCalls[h.configureCalls.length - 1].mischief, false);
  assert.deepEqual(h.hitSends, []);
  // petGesturesEnabled ignores the mischief switch.
  assert.equal(h.isPetGesturesEnabled({ ...snapshot, companionMischief: false }), true);
  // The runtime gets the platform for the close-button corner.
  assert.equal(typeof h.runtimeOptions.getPlatform, "function");
  assert.equal(h.runtimeOptions.getPlatform(), process.platform);
});

// ── Polish: hover catch bucket / cursor side (Ruling P3) ──

it("companionHoverInfo reads the cursor once in viewBox units of the displayed pose", () => {
  const fnSource = slice("function companionHoverInfo() {", "\n}\n");
  const calls = [];
  const geometry = require("../src/companion-geometry");
  const ctx = {
    hoverInfoFromPointer: geometry.hoverInfoFromPointer,
    getPetWindowBounds: () => ({ x: 100, y: 200, width: 173, height: 173 }),
    screen: { getCursorScreenPoint: () => { calls.push("cursor"); return { x: 120, y: 330 }; } },
    _gravity: { isFalling: () => false },
    petWindowRuntime: {
      getAssetPointerPayload: (bounds, point) => {
        calls.push(["payload", bounds.x, point.x]);
        return { x: 1, y: 10, inside: true };
      },
    },
  };
  const companionHoverInfo = vm.runInNewContext(`${fnSource}\n}\ncompanionHoverInfo;`, ctx);
  assert.deepEqual(companionHoverInfo(), { bucket: "left", side: "left" });
  assert.deepEqual(calls, ["cursor", ["payload", 100, 120]]);
  ctx.petWindowRuntime.getAssetPointerPayload = () => null;
  assert.equal(companionHoverInfo(), null);
  ctx.screen.getCursorScreenPoint = () => { throw new Error("no screen"); };
  assert.equal(companionHoverInfo(), null);
});

// ── Mood card push (spec 2026-11-04 §3) ──

it("companion visuals and pref changes nudge the mood card feed", () => {
  const h = companionHarness({ companionEnabled: true });
  h.runtimeOptions.sendToRenderer("state-change", "idle", "beat.svg");
  assert.deepEqual(h.nudges, [["render", "state-change", "idle", "beat.svg"], ["nudge"]]);
  h.nudges.length = 0;
  h.subscriptions.get("companionPersonality")("shy", { companionEnabled: true, companionPersonality: "shy" });
  assert.deepEqual(h.nudges, [["nudge"]]);
});

it("wardrobe pieces are checked at startup, on every nudge and before a milestone bubble", () => {
  const h = companionHarness({ companionEnabled: true });
  assert.deepEqual(h.earnedChecks, [{ force: true }]);
  const nudge = slice("function nudgeCompanionMood(result) {", "\n}\n");
  assert.ok(nudge.includes("syncEarnedPieces();"));
  const milestone = slice("  onMilestone: (milestone) => {", "\n  },\n");
  assert.ok(milestone.indexOf("syncEarnedPieces({ force: true });") < milestone.indexOf("showMilestoneBubble("));
  assert.ok(milestone.indexOf("syncEarnedPieces({ force: true });") >= 0);
});

it("the mood feed is gated on a loaded Settings window and companionEnabled", () => {
  const feed = slice("// Clawd Alive mood card (spec 2026-11-04 §3)", "const _menuCtx = {");
  assert.match(feed, /isOpen: \(\) => settingsWindowRuntime\.isRendererLoaded\(\)\n\s+&& _settingsController\.get\("companionEnabled"\) === true,/);
  assert.match(feed, /send: \(snapshot\) => settingsWindowRuntime\.sendCompanionMood\(snapshot\),/);
  assert.ok(!/setInterval/.test(feed), "no polling");
  const quit = slice('app.on("before-quit", (event) => {', "\n  });");
  assert.ok(quit.includes("companionMoodFeed.dispose();"));
});

it("the test-mode menu info feature-checks the runtime debug API", () => {
  const info = slice("function getCompanionTestMenuInfo() {", "\n}\n");
  assert.ok(info.includes('typeof _companion.debugCatalog === "function"'));
  assert.ok(info.includes('typeof _companion.debugPlay === "function"'));
  assert.ok(info.includes('if (!companionEnabled) return { companionEnabled: false };'));
});

it("the runtime gets the test-mode gate reasons and the roam interrupt", () => {
  function harness() {
    const h = companionHarness({ companionEnabled: true });
    Object.assign(h.ctx, {
      doNotDisturb: false,
      _mini: { getMiniMode: () => false, getMiniTransitioning: () => false },
      _perm: { hasVisiblePermissionBubbles: () => false },
      anySessionInProgress: () => false,
      win: { isDestroyed: () => false, isVisible: () => true },
      _gravity: { isFalling: () => false },
      petWindowRuntime: {
        isDragLocked: () => false, isSettingsSizePreviewActive: () => false, isPetEffectivelyHidden: () => false,
      },
      menuOpen: true, // the item is clicked from the menu itself
      idlePaused: true,
    });
    h.ctx._state.isSettingsPreviewVisual = () => false;
    return h;
  }
  assert.equal(harness().runtimeOptions.getDebugBlockReason(), null);
  for (const [close, expected] of [
    [(c) => { c.doNotDisturb = true; }, "dnd"],
    [(c) => { c._mini.getMiniTransitioning = () => true; }, "mini"],
    [(c) => { c._perm.hasVisiblePermissionBubbles = () => true; }, "permission"],
    [(c) => { c.anySessionInProgress = () => true; }, "agent-busy"],
    [(c) => { c.petWindowRuntime.isDragLocked = () => true; }, "agent-busy"],
    [(c) => { c._gravity.isFalling = () => true; }, "agent-busy"],
    [(c) => { c.win.isVisible = () => false; }, "agent-busy"],
  ]) {
    const h = harness();
    close(h.ctx);
    assert.equal(h.runtimeOptions.getDebugBlockReason(), expected);
  }
  // Clawd Amigos: away after a throw, his box drops to the floor where he
  // left the screen; that fall does not call him home (a drag still does).
  const away = harness();
  away.runtime.away = true;
  away.ctx._gravity.isFalling = () => true;
  assert.equal(away.runtimeOptions.getDebugBlockReason(), null);
  away.ctx.petWindowRuntime.isDragLocked = () => true;
  assert.equal(away.runtimeOptions.getDebugBlockReason(), "agent-busy");
  const h = harness();
  let cancels = 0;
  h.ctx._roam.cancelRoam = () => { cancels += 1; };
  h.runtimeOptions.interruptRoam();
  assert.equal(cancels, 1);
});

it("the tick trusts the cursor only through the XWayland window check", () => {
  const tickCtx = slice("const _tickCtx = {", 'const _tick = require("./tick")');
  // Feature off: no trust function at all (tick's trusted path, no window list).
  assert.ok(tickCtx.includes("get isCursorTrusted() { return getCompanionCursorTrustCheck(); },"));
  const trust = slice("// ── Clawd Alive: XWayland cursor trust", "const _tickCtx = {");
  assert.match(trust, /enabled: require\("\.\/linux-ozone"\)\.isXWaylandSession\(\{/);
  assert.match(trust, /ozonePlatform: app\.commandLine\.getSwitchValue\("ozone-platform"\),/);
  assert.ok(!/setInterval|setTimeout/.test(trust), "no polling");
  assert.equal(companionHarness().runtimeOptions.xwayland, "xwayland-flag");

  // Window list and leave reports, run against fakes.
  let left = 0;
  const handlers = new Map();
  const mk = (name, bounds, extra = {}) => ({
    name, id: name, webContents: { id: name }, isDestroyed: () => false, isVisible: () => true, isMinimized: () => false,
    getBounds: () => bounds, ...extra,
  });
  const render = mk("render", { x: 0, y: 0, width: 500, height: 500 });
  const hit = mk("hit", { x: 200, y: 200, width: 100, height: 100 });
  const settings = mk("settings", { x: 900, y: 0, width: 400, height: 600 });
  const dashboard = mk("dashboard", { x: 1400, y: 0, width: 400, height: 600 });
  const hud = mk("hud", { x: 600, y: 700, width: 200, height: 50 });
  const hidden = mk("hidden", { x: 0, y: 0, width: 9, height: 9 }, { isVisible: () => false });
  let trustOptions = null;
  const ctx = {
    require: (id) => {
      if (id === "./cursor-trust") {
        return { createCursorTrust: (options) => { trustOptions = options; return { enabled: true, notePointerLeft: () => { left += 1; } }; } };
      }
      if (id === "./linux-ozone") return { isXWaylandSession: () => true };
      if (id === "./pointer-bridge") return { createPointerBridge: () => ({ getPoint: () => null, isShiftHeld: () => false, setActive() {} }) };
      if (id === "./gnome-pointer-extension") return { createGnomePointerExtension: () => ({}) };
      throw new Error(id);
    },
    path,
    __dirname: "/app/src",
    process: { platform: "linux", env: {} },
    app: { commandLine: { getSwitchValue: () => "x11" } },
    BrowserWindow: { getAllWindows: () => [render, hit, settings, dashboard, hud, hidden] },
    win: render,
    hitWin: hit,
    settingsWindowRuntime: { getWindow: () => settings },
    // The Dashboard page lives in a view: its window has no webContents.
    _dashboard: { getWindow: () => dashboard, getWebContents: () => dashboard.webContents },
    ipcMain: { on: (channel, fn) => handlers.set(channel, fn) },
    _settingsController: { get: (key) => (key === "companionEnabled" ? prefs.companionEnabled : undefined) },
  };
  const prefs = { companionEnabled: false };
  vm.runInNewContext(trust, ctx);
  const listed = trustOptions.getWindows().map((w) => [w.id, w.bounds.x, w.pinned, w.pet]);
  assert.deepEqual(JSON.parse(JSON.stringify(listed)),
    [["hit", 200, false, true], ["settings", 900, true, false], ["dashboard", 1400, true, false], ["hud", 600, false, false]]);
  const onLeft = handlers.get("companion:pointer-left");
  onLeft({ sender: hud.webContents });
  onLeft({ sender: { id: "settings" } });
  onLeft(null);
  assert.equal(left, 0, "only the Settings / Dashboard renderers are heard");
  onLeft({ sender: settings.webContents });
  onLeft({ sender: dashboard.webContents });
  assert.equal(left, 2);

  // F5: the trust check exists only with the feature on.
  assert.equal(ctx.getCompanionCursorTrustCheck(), undefined);
  prefs.companionEnabled = true;
  assert.equal(typeof ctx.getCompanionCursorTrustCheck(), "function");

  // F5: Settings / Dashboard learn whether to report pointer leave.
  const sent = [];
  settings.webContents.send = (...args) => sent.push(["settings", ...args]);
  dashboard.webContents.send = (...args) => sent.push(["dashboard", ...args]);
  ctx.pushCompanionPointerTracking();
  prefs.companionEnabled = false;
  ctx.pushCompanionPointerTracking();
  assert.deepEqual(sent, [
    ["settings", "companion:pointer-tracking", true], ["dashboard", "companion:pointer-tracking", true],
    ["settings", "companion:pointer-tracking", false], ["dashboard", "companion:pointer-tracking", false],
  ]);
});

it("pointer tracking is pushed on Settings / Dashboard load and on the Alive toggle", () => {
  const settingsOpts = slice("const settingsWindowRuntime = createSettingsWindowRuntime({", "\n});\n");
  assert.ok(settingsOpts.includes("onRendererLoaded: () => pushCompanionPointerTracking(),"));
  const dashboardOpts = slice('const _dashboard = require("./dashboard")({', "\n});\n");
  assert.ok(dashboardOpts.includes("onPageLoaded: () => pushCompanionPointerTracking(),"));
  const subscribe = slice("for (const key of COMPANION_PREF_KEYS) {", "\n  }\n");
  assert.match(subscribe, /if \(key === "companionEnabled"\) \{\n\s+pushCompanionPointerTracking\(\);/);
});

// F3 / F4: Alive off re-applies the current state only when a companion file
// (dreamy sleep or work ladder) is on screen, and never under DND.
function aliveOffHarness({ sleepShown = false, workShown = false, dnd = false, state = "sleeping" } = {}) {
  const fnSource = slice("function dropCompanionVisualsAfterDisable() {", "\n}\n") + "\n}\n";
  const applied = [];
  const ctx = {
    doNotDisturb: dnd,
    console: { warn() {} },
    _state: {
      dropSleepVariant: () => sleepShown,
      dropWorkVariant: () => workShown,
      getCurrentState: () => state,
      getSvgOverride: (s) => `override:${s}`,
      applyState: (s, svg) => applied.push([s, svg]),
    },
  };
  vm.runInNewContext(`${fnSource}\ndropCompanionVisualsAfterDisable();`, ctx);
  return applied;
}

it("Alive off re-applies only a state that shows a companion file, never under DND", () => {
  assert.deepEqual(aliveOffHarness({}), [], "nothing companion on screen");
  assert.deepEqual(aliveOffHarness({ sleepShown: true }), [["sleeping", "override:sleeping"]]);
  assert.deepEqual(aliveOffHarness({ workShown: true, state: "juggling" }), [["juggling", "override:juggling"]]);
  assert.deepEqual(aliveOffHarness({ sleepShown: true, dnd: true }), []);
  assert.deepEqual(aliveOffHarness({ workShown: true, dnd: true, state: "working" }), []);
  const block = slice('if (key === "companionEnabled" && snapshot && snapshot.companionEnabled !== true) {', "\n      }\n");
  assert.ok(block.includes("dropCompanionVisualsAfterDisable();"));
});

// Runs the real wrapper from main.js: the arbiter reads visualGeneration from
// what this returns, and drops the playback when it gets nothing back.
it("the companion's sendToRenderer hands the visual request back to the arbiter", () => {
  const options = slice('require("./companion-runtime").createCompanionRuntime({', "getIdleMode:");
  const start = options.indexOf("sendToRenderer: (...args) =>");
  assert.ok(start >= 0, "companion sendToRenderer option not found");
  const wrapperSource = options.slice(start + "sendToRenderer: ".length).trim().replace(/,$/, "");
  const request = { visualGeneration: 7 };
  const calls = [];
  const wrapper = vm.runInNewContext(`(${wrapperSource})`, {
    sendToRenderer: (...args) => {
      calls.push(args);
      return request;
    },
    nudgeCompanionMood: (result) => {
      calls.push("nudge");
      return result;
    },
  });
  assert.equal(wrapper("state-change", "idle", "x.svg"), request);
  assert.deepEqual(calls, [["state-change", "idle", "x.svg"], "nudge"]);
});

// Runs the real request path with a real projection: every request that
// requestDisplayedVisual registers asks the companion to check a friend's
// scene, whoever asked for it (a state change, a click or drag reaction, the
// companion's own send), so work or a reaction ends the scene in the same
// turn instead of at the next tick (the tick stays as the fallback).
it("every visual request main registers asks the companion to check a friend's scene, once", () => {
  const requestSource = slice("let checkCompanionSocial = null;", "\nfunction sendToHitWin(");
  const theme = {
    _id: "test",
    states: { idle: ["rest.svg"], working: ["work.svg"] },
    reactions: { drag: { file: "held.svg", fileLeft: "left.svg" } },
  };
  const current = { name: "idle", file: "rest.svg" };
  const log = [];
  const ctx = {
    isWin: true, doNotDisturb: false, pendingPermissions: [], roamHeadingLeft: false, petOnRightSide: false,
    companionPets: { sync() {}, scheduleSync() {} },
    getActiveTheme: () => theme,
    collectRequiredAssetFiles: () => ["rest.svg", "work.svg", "held.svg", "left.svg", "click.svg"],
    _state: {
      getCurrentState: () => current.name, getCurrentSvg: () => current.file,
      isSettingsPreviewVisual: () => false, resolveHitBoxForSvg: () => ({ width: 100, height: 100 }),
    },
    petWindowRuntime: { isDragLocked: () => true, isPetEffectivelyHidden: () => false },
    _mini: { getMiniMode: () => false, getMiniEdge: () => "right", getMiniTransitioning: () => false },
    themeRuntime: { isReloadInProgress: () => false },
    syncPetScreenSide: () => {},
    inferVisualSource: () => "state",
    resolveMirroredFile: (_theme, file) => file,
    isVisualMirrored: () => false,
    sendRawToRenderer: (channel) => { log.push(channel); return true; },
    displayedVisualProjection: createDisplayedVisualProjection({ setTimeout: () => 1, clearTimeout() {} }),
  };
  const setCheck = vm.runInNewContext(`${requestSource}\n(fn) => { checkCompanionSocial = fn; }`, ctx);

  // Before the companion exists: no check, nothing thrown.
  assert.ok(ctx.sendToRenderer("state-change", "idle", "rest.svg"));
  assert.deepEqual(log, ["state-change"]);

  setCheck(() => log.push("check"));
  for (const [label, ask, channel] of [
    ["a state change", () => ctx.sendToRenderer("state-change", "working", "work.svg"), "state-change"],
    ["the companion's own send", () => ctx.sendToRenderer("state-change", "idle", "beat.svg", { onLogicalSettlement() {} }), "state-change"],
    ["a click reaction", () => ctx.requestClickReaction("click.svg", 500), "play-click-reaction"],
    ["a drag reaction", () => ctx.requestDragReaction("left"), "start-drag-reaction"],
  ]) {
    log.length = 0;
    const request = ask();
    assert.ok(request && Number.isSafeInteger(request.visualGeneration), `${label}: the request goes back to the caller`);
    assert.deepEqual(log, [channel, "check"], `${label}: one check, after the request is registered`);
  }

  log.length = 0;
  ctx.requestDragReaction("left"); // the same pose again: nothing new registered
  ctx.sendToRenderer("state-change", "idle", "rest.svg"); // a routine refresh under the held pose is dropped
  assert.equal(ctx.requestClickReaction("unknown.svg", 500), null);
  assert.equal(ctx.sendToRenderer("state-change", "idle", "../bad.svg"), null);
  ctx.sendToRenderer("pet-hidden-change", true);
  assert.deepEqual(log, ["start-drag-reaction", "pet-hidden-change"], "no request registered, no check");
});

it("the companion's check runs a microtask after the request, and a failure only warns", async () => {
  const h = companionHarness();
  assert.equal(typeof h.ctx.checkCompanionSocial, "function", "assigned once the companion exists");
  h.ctx.checkCompanionSocial();
  assert.equal(h.runtime.socialChecks, 0, "not inside the sender's own call: its request is its playing attempt by then");
  await null;
  assert.equal(h.runtime.socialChecks, 1);

  h.runtime.checkSocial = () => { throw new Error("boom"); };
  h.ctx.checkCompanionSocial();
  await null;
  assert.equal(h.warnings.length, 1);
  assert.ok(h.warnings[0].includes("boom"), h.warnings[0]);

  // Declared before requestDisplayedVisual (no temporal dead zone there),
  // assigned only after _companion is created.
  const declared = source.indexOf("let checkCompanionSocial = null;");
  assert.ok(declared >= 0 && declared < source.indexOf("function requestDisplayedVisual("));
  const created = source.indexOf('const _companion = require("./companion-runtime").createCompanionRuntime({');
  const assigned = source.indexOf("checkCompanionSocial = () =>");
  assert.ok(created >= 0 && assigned > created, "assigned after _companion exists");
});

it("roam and the idle-activity gate read the companion's sleep clock", () => {
  const roamCtx = slice("getUnattendedMs: () => {", "isSizePreviewActive:");
  assert.ok(roamCtx.includes("_companion.sleepClockMs("));
  assert.ok(roamCtx.includes("_companion.sleepTimeoutMs("));
  const gate = slice("function canPlayIdleActivity() {", '\nconst _idleActivity = require("./idle-activity")');
  assert.ok(gate.includes("_companion.sleepClockMs("));
  assert.ok(gate.includes("_companion.sleepTimeoutMs("));
});

it("the runtime reads real idle time from the presence service, and only Linux enables it", () => {
  const { runtimeOptions } = companionHarness();
  assert.equal(runtimeOptions.getSystemIdleMs(), 1234);
  assert.ok(companionSource.includes('createUserPresence({ enabled: process.platform === "linux" })'));
});

it("the real pointer only runs with Clawd Alive under XWayland, and wins the trust check", () => {
  const bridge = slice("// Optional GNOME Shell extension", "const _cursorTrust = ");
  assert.ok(bridge.includes("_pointerBridge.setActive(_cursorTrust.enabled && enabled);"));
  assert.ok(source.includes("_companion.configure(readCompanionConfig());\nsyncEarnedPieces({ force: true });\nsyncPointerBridge();"));
  assert.ok(source.includes('return _pointerBridge.getPoint() !== null || _cursorTrust.isTrusted(point);'));
  const h = companionHarness();
  h.subscriptions.get("companionEnabled")(false, { companionEnabled: false });
  assert.equal(h.bridgeSyncs.at(-1), false);
  h.subscriptions.get("companionEnabled")(true, { companionEnabled: true });
  assert.equal(h.bridgeSyncs.at(-1), true);
});

it("the pet menu also counts the shift key the extension saw", () => {
  const line = source.split("\n").find((l) => l.includes("showContextMenu: (_event, options) =>"));
  assert.ok(line, "show-context-menu wiring not found");
  const handler = line.trim().replace(/^showContextMenu: /, "").replace(/,$/, "");
  const run = (held, options) => {
    let got = null;
    const fn = vm.runInNewContext(`(${handler})`, {
      showPetContextMenu: (o) => { got = o; },
      _pointerBridge: { isShiftHeld: () => held },
    });
    fn({}, options);
    return got;
  };
  assert.equal(run(true, { shiftKey: false }).shiftKey, true);
  assert.equal(run(false, { shiftKey: true }).shiftKey, true);
  assert.equal(run(false, { shiftKey: false }).shiftKey, false);
  assert.equal(run(true, undefined).shiftKey, true);
});

it("the hardware acceleration switch applies on Windows and Linux", () => {
  assert.ok(source.includes("const _hardwareAccelerationDisabledAtStartup = (isWin || isLinux)\n"));
});

