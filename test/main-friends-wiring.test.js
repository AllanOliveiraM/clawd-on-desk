"use strict";

// Clawd Amigos: source-slice checks for how main.js wires the friends service
// (same style as main-companion-wiring).

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { it } = require("node:test");
const { getLook } = require("../src/pet-wardrobe");
const { isolateName } = require("../src/friends-name");
const holidayAccessory = require("../src/holiday-accessory");
const themeLoader = require("../src/theme-loader");

themeLoader.init(path.join(__dirname, "..", "src"));
const THEME = themeLoader.loadTheme("clawd", { strict: true });

const source = fs.readFileSync(path.join(__dirname, "..", "src", "main.js"), "utf8").replace(/\r\n/g, "\n");

function slice(startMarker, endMarker, from = 0) {
  const start = source.indexOf(startMarker, from);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `missing source between ${startMarker} and ${endMarker}`);
  return source.slice(start, end);
}

const friendsSource = slice("// ── Clawd Amigos", "// ── Theme switching ──");

const SYNC_KEYS = ["lanFriendsEnabled", "companionEnabled", "lanFriendsName", "lanFriendsVisits"];
const PROFILE_KEYS = ["petAccessory", "petMouthAccessory", "petTint", "petWearables", "theme", "companionPersonality"];

function harness(prefs = {}) {
  const values = {
    companionEnabled: true,
    companionPersonality: "curious",
    lanFriendsEnabled: false,
    lanFriendsName: "",
    lanFriendsVisits: true,
    lanFriendsSpontaneous: true,
    petAccessory: { clawd: "cowboy-hat" },
    petTint: { clawd: "midnight" },
    ...prefs,
  };
  const required = [];
  const subscriptions = new Map();
  const calls = [];
  let serviceOptions = null;
  const guests = []; // createGuestWindow options, one per window opened
  const balls = []; // createBallWindow options, one per controller made
  const service = {
    sync: () => { calls.push("sync"); return Promise.resolve(); },
    noteProfileChanged: () => calls.push("profile"),
    noteParty: () => calls.push("party"),
    noteResume: () => calls.push("resume"),
    noteHatChanged: () => calls.push("hat"),
    action: async (payload) => { calls.push(["action", payload]); return { status: "ok" }; },
  };
  const electron = { Menu: { kind: "Menu" } };
  const ctx = {
    require: (id) => {
      required.push(id);
      if (id === "./friends/friends-service") {
        return { createFriendsService: (options) => { serviceOptions = options; return service; } };
      }
      if (id === "./friends/ball-window") {
        return {
          createBallWindow: (options) => {
            const window = { options, kind: "ball-window" };
            balls.push(window);
            return window;
          },
        };
      }
      if (id === "./friends/friends-ball") return require("../src/friends/friends-ball");
      if (id === "./friends/guest-window") {
        return {
          createGuestWindow: (options) => {
            const window = { options, windows: () => [{ win: { kind: "guest" } }] };
            guests.push(window);
            return window;
          },
        };
      }
      if (id === "electron") return electron;
      throw new Error(`unexpected require ${id}`);
    },
    path,
    process: { platform: "linux", env: {} },
    app: { isPackaged: false, getPath: (name) => (name === "userData" ? "/user-data" : null) },
    getLook,
    isolateName,
    isQuitting: false,
    lang: "pt-BR",
    doNotDisturb: false,
    t: (key) => `t:${key}`,
    _updateBubble: { kind: "update-bubble" },
    rebuildAllMenus: () => calls.push("menus"),
    getActiveTheme: () => ({ ...THEME, _id: values.theme || "clawd" }),
    // What a visit asks of the pet: work (null: none) and whether idle is free.
    blockReason: null,
    petFree: true,
    getCompanionDebugBlockReason: () => ctx.blockReason,
    isPetFreeForIdle: () => ctx.petFree,
    readCompanionConfig: () => ({ enabled: values.companionEnabled === true, personality: values.companionPersonality }),
    away: false,
    _companion: {
      getMoodSnapshot: () => ({ label: "content" }),
      playSocial: (parts, opts) => { calls.push(["play", parts, opts]); return true; },
      stopSocial: () => calls.push("stopSocial"),
      setSocial: (on) => calls.push(["setSocial", on]),
      startAway: (opts) => { calls.push(["startAway", opts]); return true; },
      endAway: () => calls.push("endAway"),
      isAway: () => ctx.away,
    },
    // What the guest window is built with.
    BrowserWindow: { kind: "BrowserWindow" },
    ipcMain: { kind: "ipcMain" },
    screen: { kind: "screen" },
    themeLoader: { kind: "theme-loader" },
    keepOutOfTaskbar: () => {},
    getPetWindowBounds: () => ({ x: 100, y: 200, width: 200, height: 200 }),
    getNearestWorkArea: (x, y) => ({ near: [x, y] }),
    // A hat between friends: in memory, over the wardrobe (src/holiday-accessory.js).
    setHeadOverride: (value) => calls.push(["setHeadOverride", value]),
    holidayAccessoryRuntime: { refresh: (options) => calls.push(["refresh", options]) },
    getOwnPetAccessoryIdForTheme: (options) => holidayAccessory.getOwnPetAccessoryIdForTheme(options),
    // What the ball game asks of the pet and the screen.
    doNotDisturb: false,
    miniMode: false,
    permission: false,
    working: false,
    hidden: false,
    dragged: false,
    menuOpen: false,
    _mini: { getMiniMode: () => ctx.miniMode, getMiniTransitioning: () => false },
    _perm: { hasVisiblePermissionBubbles: () => ctx.permission },
    anySessionInProgress: () => ctx.working,
    win: { isDestroyed: () => false, isVisible: () => !ctx.hidden },
    petWindowRuntime: {
      isPetEffectivelyHidden: () => false,
      isSettingsSizePreviewActive: () => false,
      isDragLocked: () => ctx.dragged,
    },
    petState: "idle",
    _state: { isSettingsPreviewVisual: () => false, getCurrentState: () => ctx.petState },
    getPetAlwaysOnTopEffective: () => ctx.onTop,
    onTop: true,
    topmostRuntime: {
      refreshCompanionPet: (win) => calls.push(["refreshCompanionPet", win]),
      syncCompanionDodges: () => calls.push("syncCompanionDodges"),
    },
    _menu: { popupMenuFromOwner: (menu, onClose) => calls.push(["popupMenuFromOwner", menu, onClose]) },
    _friendsGuest: null,
    _settingsController: {
      get: (key) => values[key],
      getSnapshot: () => ({ ...values }),
      subscribeKey: (key, fn) => {
        assert.ok(!subscriptions.has(key), `duplicate subscription for ${key}`);
        subscriptions.set(key, fn);
      },
    },
    console: { warn() {} },
    settingsLoaded: false,
    broadcastSettingsWindow: (channel, payload) => calls.push(["settings", channel, payload]),
    dialog: { showMessageBox: async () => ({ response: 0 }) },
    getSettingsWindow: () => ({ kind: "settings-window" }),
  };
  ctx.settingsWindowRuntime = { isRendererLoaded: () => ctx.settingsLoaded === true };
  vm.runInNewContext(`${friendsSource}
this._syncFriends = syncFriends;
this._noteFriendsParty = noteFriendsParty;
this._noteFriendsResume = noteFriendsResume;
this._confirmFriendAction = confirmFriendAction;
this._noteFriendsPetClick = noteFriendsPetClick;
this._friendsOut = () => _friends;`, ctx);
  const fire = (key) => subscriptions.get(key)(values[key], { ...values });
  return {
    ctx, values, required, subscriptions, calls, service, fire, guests, balls,
    get options() { return serviceOptions; },
    sync: () => ctx._syncFriends(),
  };
}

it("with the preference off nothing under src/friends/ is ever loaded", async () => {
  for (const prefs of [{ lanFriendsEnabled: false }, { lanFriendsEnabled: true, companionEnabled: false }]) {
    const h = harness(prefs);
    await h.sync();
    for (const key of [...SYNC_KEYS, ...PROFILE_KEYS]) h.fire(key);
    h.ctx._noteFriendsParty();
    assert.deepEqual(h.required, [], JSON.stringify(prefs));
    assert.deepEqual(h.calls, []);
    assert.equal(h.ctx._friendsOut(), null);
  }
  // main.js requires friends code only lazily: the service when it starts,
  // the guest window when a friend's Clawd comes over.
  const lazy = slice("function ensureFriends() {", "\n}\n");
  const guest = slice("function openFriendsGuest(", "\n}\n");
  const ball = slice("function openFriendsBall(", "\n}\n");
  const all = source.match(/require\("\.\/friends\/[^"]+"\)/g) || [];
  assert.deepEqual(all, [
    'require("./friends/friends-service")', 'require("./friends/guest-window")',
    'require("./friends/ball-window")', 'require("./friends/friends-ball")',
  ]);
  assert.ok(lazy.includes('require("./friends/friends-service")'));
  assert.ok(guest.includes('require("./friends/guest-window")'));
  assert.ok(ball.includes('require("./friends/ball-window")'), "the ball window when a rally first needs one");
  assert.ok(/const friendsBallRules = \(\) => require\("\.\/friends\/friends-ball"\);/.test(source),
    "the ball's rules only when a rally asks where the pet is");
});

it("turning it on loads the service once, with its file, config, profile, scenes and bubble", async () => {
  const h = harness({ lanFriendsEnabled: true });
  await h.sync();
  await h.sync();
  assert.deepEqual(h.required, ["./friends/friends-service"]);
  assert.deepEqual(h.calls, ["sync", "sync"]);
  const o = h.options;
  assert.equal(o.filePath, path.join("/user-data", "lan-friends.json"));

  assert.deepEqual({ ...o.getConfig() }, { enabled: true, name: "Clawd", visits: true, spontaneous: true });
  h.values.lanFriendsName = "Bolinha";
  h.values.lanFriendsVisits = false;
  h.values.lanFriendsSpontaneous = false;
  assert.deepEqual({ ...o.getConfig() }, { enabled: true, name: "Bolinha", visits: false, spontaneous: false });
  h.values.lanFriendsSpontaneous = true;
  h.values.companionEnabled = false;
  assert.equal(o.getConfig().enabled, false, "needs Clawd Alive");
  h.values.companionEnabled = true;
  h.values.lanFriendsVisits = true;

  h.values.lanFriendsVisits = false;
  assert.deepEqual(JSON.parse(JSON.stringify(o.getProfile())), {
    name: "Bolinha", personality: "curious", mood: "content", look: { head: "cowboy-hat", tint: "midnight" }, visits: false,
  }, "visits switched off");
  h.values.lanFriendsVisits = true;
  assert.deepEqual(JSON.parse(JSON.stringify(o.getProfile())), {
    name: "Bolinha", personality: "curious", mood: "content", look: { head: "cowboy-hat", tint: "midnight" }, visits: true,
  }, "visits on, with the clawd theme");
  h.values.theme = "calico";
  assert.deepEqual(JSON.parse(JSON.stringify(o.getProfile())), {
    name: "Bolinha", personality: "curious", mood: "content", look: {}, visits: false,
  }, "another theme: no look and no visits");

  const onEnd = () => {};
  assert.equal(o.playSocial([{ key: "greet" }], { onEnd }), true);
  assert.deepEqual(h.calls[h.calls.length - 1], ["play", [{ key: "greet" }], { onEnd }]);

  assert.equal(o.bubble.updateBubble, h.ctx._updateBubble);
  assert.equal(o.bubble.t("x"), "t:x");
  assert.equal(o.bubble.getLang(), "pt-BR");
  h.ctx.lang = "es";
  assert.equal(o.bubble.getLang(), "es", "the language is read when the bubble shows");
  assert.equal(o.bubble.getDoNotDisturb(), false);
  h.ctx.doNotDisturb = true;
  assert.equal(o.bubble.getDoNotDisturb(), true, "Do Not Disturb is read live, so an invite can wait for its end");

  // The pet menu is built on every popup and the tray has no friends: no rebuild here.
  h.calls.length = 0;
  o.onChange();
  assert.deepEqual(h.calls, [], "no Settings window loaded: nobody to tell");
  h.ctx.settingsLoaded = true;
  o.onChange();
  assert.deepEqual(h.calls, [["settings", "settings:friends-changed", undefined]],
    "an open Settings page hears that something changed, and pulls the rest itself");
});

it("friends are told this Clawd takes visits: the switch on and the clawd theme", () => {
  assert.ok(/const HOSTS_VISITS = true;/.test(friendsSource), "phase B is on");
  for (const [theme, on, expected] of [["clawd", true, true], ["clawd", false, false], ["calico", true, false]]) {
    const h = harness({ lanFriendsEnabled: true, lanFriendsVisits: on, theme });
    h.sync();
    assert.equal(h.options.getProfile().visits, expected, `${theme} ${on}`);
  }
});

it("hosting asks the switch, work, the theme and, until a guest is here, a pet free for idle", () => {
  const h = harness({ lanFriendsEnabled: true });
  h.sync();
  const { canHost, canTravel } = h.options.visits;
  assert.equal(canHost(false), true);
  assert.equal(canHost(true), true);
  h.ctx.petFree = false; // the menu is open, a click reaction, the doze guard...
  assert.equal(canHost(false), false, "a new visit waits for idle");
  assert.equal(canHost(true), true, "one under way goes on: the host's menu must not end it");
  h.ctx.petFree = true;
  for (const reason of ["dnd", "mini", "permission", "agent-busy"]) {
    h.ctx.blockReason = reason;
    assert.equal(canHost(false), false, reason);
    assert.equal(canHost(true), false, `${reason}: work sends the guest home`);
  }
  h.ctx.blockReason = null;
  h.values.theme = "calico";
  assert.equal(canHost(true), false, "only the clawd theme hosts");
  h.values.theme = "clawd";
  h.values.lanFriendsVisits = false;
  assert.equal(canHost(false), "off", "visits switched off says so");
  assert.equal(canHost(true), "off");
  h.values.lanFriendsVisits = true;
  assert.equal(canHost(false), true);

  // Travelling: the same work and theme, a pet free for idle, and no switch:
  // "Accept visits" is about hosting.
  assert.equal(canTravel(), true);
  h.values.lanFriendsVisits = false;
  assert.equal(canTravel(), true);
  h.ctx.petFree = false;
  assert.equal(canTravel(), false);
  h.ctx.petFree = true;
  h.ctx.blockReason = "dnd";
  assert.equal(canTravel(), false);
  h.ctx.blockReason = null;
  h.values.theme = "calico";
  assert.equal(canTravel(), false);
  h.values.theme = "clawd";
  h.values.lanFriendsVisits = true;

  // Asleep (or dozing, waking...) with the doze guard saying free, as when
  // GNOME's idle time is short but nothing woke him: no new guest and no
  // trip, as the companion would refuse both scenes anyway. A guest already
  // here stays: only work sends him home.
  for (const state of ["yawning", "dozing", "sleeping", "waking", "working"]) {
    h.ctx.petState = state;
    assert.equal(canHost(false), false, `${state}: a new guest waits`);
    assert.equal(canHost(true), true, `${state}: one under way goes on`);
    assert.equal(canTravel("box"), false, `${state}: he stays home`);
  }
  h.ctx.petState = "idle";
  assert.deepEqual([canHost(false), canTravel("box")], [true, true]);
  // Free roam: a walk is "roam", and he is just as awake. The companion's
  // scene stops the walk when the guest, or the box, comes.
  h.ctx.petState = "roam";
  assert.deepEqual([canHost(false), canTravel("box")], [true, true], "mid-walk");
  h.ctx.petState = "idle";
});

it("a visit gets the pet, our personality and the clawd art; one skit by name only outside the package", () => {
  const h = harness({ lanFriendsEnabled: true });
  h.sync();
  const { visits } = h.options;
  const onAway = () => {};
  visits.pet.playSocial([{ key: "greet" }], { onEnd: onAway });
  visits.pet.stopSocial();
  visits.pet.setSocial(true);
  assert.equal(visits.pet.startAway({ thrown: false, onAway }), true);
  visits.pet.endAway();
  assert.deepEqual(h.calls, [
    "sync", ["play", [{ key: "greet" }], { onEnd: onAway }], "stopSocial", ["setSocial", true],
    ["startAway", { thrown: false, onAway }], "endAway",
  ]);
  assert.equal(visits.personality(), "curious");
  h.values.companionPersonality = "shy";
  assert.equal(visits.personality(), "shy", "read when the visit plans");
  assert.equal(visits.hasArt("boxDrop"), true);
  assert.equal(visits.hasArt("greetLeft"), true);
  assert.equal(visits.hasArt("nope"), false);
  assert.equal(visits.hasArt("constructor"), false);
  h.values.theme = "calico";
  assert.equal(visits.hasArt("boxDrop"), false);
  assert.equal(visits.skit, null);

  // He leaves on his own only when he may wander: roam or idle activities,
  // never "Stay put". Read live.
  assert.equal(visits.canWander(), false, "Stay put by default");
  h.values.freeRoam = true;
  assert.equal(visits.canWander(), true);
  h.values.freeRoam = false;
  h.values.idleActivities = true;
  assert.equal(visits.canWander(), true);
  h.values.idleActivities = false;
  assert.equal(visits.canWander(), false);

  // A thrown guest set on a side comes in by the edge the ball would use for
  // it: that side when it is outer, else the other outer edge.
  const one = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  h.ctx.screen.getAllDisplays = () => [one];
  h.ctx.getNearestWorkArea = () => ({ ...one.workArea });
  assert.equal(visits.outerSide("left"), "left");
  assert.equal(visits.outerSide("right"), "right");
  h.ctx.screen.getAllDisplays = () => [one, { bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 0, width: 1920, height: 1040 } }];
  assert.equal(visits.outerSide("right"), "left", "a monitor of ours past the right edge: in by the left");
  assert.equal(visits.outerSide("left"), "left");
  assert.equal(h.options.ball.outerSide("right"), "left", "the ball reads the same screen");

  const dev = harness({ lanFriendsEnabled: true });
  dev.ctx.process.env.CLAWD_FRIENDS_SKIT = "coffee";
  dev.sync();
  assert.equal(dev.options.visits.skit, "coffee");
  const packaged = harness({ lanFriendsEnabled: true });
  packaged.ctx.process.env.CLAWD_FRIENDS_SKIT = "coffee";
  packaged.ctx.app.isPackaged = true;
  packaged.sync();
  assert.equal(packaged.options.visits.skit, null, "never in the packaged app");
});

it("a hat between friends goes on our pet in memory only, and our own hat is the wardrobe's (or the holiday's)", () => {
  const h = harness({ lanFriendsEnabled: true, petAccessory: { clawd: "wizard-hat", calico: "top-hat" } });
  h.sync();
  const { visits } = h.options;
  h.calls.length = 0;
  visits.setHead("crown");
  visits.setHead("none");
  visits.setHead(null);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [
    ["setHeadOverride", "crown"], ["refresh", { force: true }],
    ["setHeadOverride", "none"], ["refresh", { force: true }],
    ["setHeadOverride", null], ["refresh", { force: true }],
  ], "the override, then the pet repainted from it");
  assert.equal(visits.ownHat(), "wizard-hat", "the clawd theme's hat, whatever theme is on");
  h.values.petAccessory = {};
  assert.equal(visits.ownHat(), "none");
  h.values.holidayAccessoryEnabled = { clawd: true };
  const holiday = holidayAccessory.getHolidayAccessoryForDate(new Date());
  assert.equal(visits.ownHat(), holiday ? holiday.accessoryId : "none", "a holiday hat is his too");
});

it("the guest window stands beside our pet, as a companion does; a window lost while quitting is no lost visit", () => {
  const h = harness({ lanFriendsEnabled: true });
  h.sync();
  assert.deepEqual(h.guests, []);
  const told = [];
  const window = h.options.visits.openGuest({
    friendId: "a".repeat(16), onSendHome: () => told.push("home"), onLost: (reason) => told.push(reason),
  });
  assert.equal(h.guests.length, 1);
  assert.equal(window, h.guests[0]);
  assert.equal(h.ctx._friendsGuest, window, "topmost-runtime finds it");
  assert.deepEqual(h.required, ["./friends/friends-service", "./friends/guest-window", "electron"]);
  const o = window.options;
  assert.equal(o.BrowserWindow, h.ctx.BrowserWindow);
  assert.equal(o.ipcMain, h.ctx.ipcMain);
  assert.equal(o.screen, h.ctx.screen);
  assert.equal(o.Menu, h.ctx.require("electron").Menu);
  assert.equal(o.loader, h.ctx.themeLoader);
  assert.equal(o.keepOutOfTaskbar, h.ctx.keepOutOfTaskbar);
  assert.equal(o.t("x"), "t:x");
  assert.equal(o.getTheme()._id, "clawd");
  assert.deepEqual(o.getHostBounds(), { x: 100, y: 200, width: 200, height: 200 });
  assert.deepEqual(o.getWorkArea({ x: 100, y: 200, width: 200, height: 100 }), { near: [200, 250] }, "the screen his centre is on");
  assert.equal(o.getAlwaysOnTop(), true);
  h.ctx.onTop = false;
  assert.equal(o.getAlwaysOnTop(), false, "read live");
  const onClose = () => {};
  o.popupMenu({ kind: "menu" }, onClose);
  o.onShown({ kind: "win" });
  o.onGeometryChanged();
  assert.deepEqual(h.calls.slice(-3), [
    ["popupMenuFromOwner", { kind: "menu" }, onClose], ["refreshCompanionPet", { kind: "win" }], "syncCompanionDodges",
  ]);
  o.onSendHome();
  o.onLost("gone");
  h.ctx.isQuitting = true;
  o.onLost("gone");
  assert.deepEqual(told, ["home", "gone"], "Electron closing windows on quit is not a visit lost");

  const topmost = slice("const topmostRuntime = createTopmostRuntime({", "\n});\n");
  assert.ok(topmost.includes("getGuestPetWindows: () => _friendsGuest?.windows() || [],"));
  assert.ok(source.indexOf("let _friendsGuest = null;") < source.indexOf("const topmostRuntime = createTopmostRuntime({"),
    "declared before anything can read it");
});

it("the first click on the box calls him home, and the session HUD still shows", async () => {
  const h = harness({ lanFriendsEnabled: true });
  h.ctx._noteFriendsPetClick();
  assert.deepEqual(h.calls, [], "the network never started: nothing to call");
  await h.sync();
  h.ctx._noteFriendsPetClick();
  assert.deepEqual(h.calls, ["sync"], "at home: a click is a click");
  h.ctx.away = true;
  h.ctx._noteFriendsPetClick();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), ["sync", ["action", { op: "recall" }]]);
  h.service.action = () => { throw new Error("sync"); };
  h.ctx._noteFriendsPetClick();
  h.service.action = () => Promise.reject(new Error("async"));
  h.ctx._noteFriendsPetClick();
  await new Promise((resolve) => setImmediate(resolve));

  const reveal = slice("    revealSessionHud: () => {", "\n    },\n");
  assert.ok(reveal.indexOf("_sessionHud.revealFromPet();") >= 0);
  assert.ok(reveal.indexOf("noteFriendsPetClick();") > reveal.indexOf("_sessionHud.revealFromPet();"),
    "the HUD first, then the call home");
});

it("removing and blocking a friend are asked in a native box over Settings", async () => {
  const h = harness();
  const boxes = [];
  const answers = [1, 0, 1, 1];
  h.ctx.dialog = { showMessageBox: async (win, options) => { boxes.push([win, options]); return { response: answers.shift() }; } };
  h.ctx.t = (key) => ({
    cancel: "Cancel",
    friendsRemove: "Remove",
    friendsRemoveConfirm: "Remove {name}?",
    friendsRemoveDetail: "You can invite it again later.",
    friendsBlock: "Block",
    friendsBlockConfirm: "Block {name}?",
    friendsBlockDetail: "It cannot invite your Clawd again.",
    friendsBlockInviteDetail: "It won't show up nearby anymore.",
  })[key] || key;
  assert.equal(await h.ctx._confirmFriendAction("remove", "Bia $& Cia"), true);
  assert.equal(await h.ctx._confirmFriendAction("block", "Zé"), false);
  assert.equal(await h.ctx._confirmFriendAction("wave", "Zé"), false, "anything else is never confirmed");
  assert.equal(await h.ctx._confirmFriendAction("block-invite", "Nina"), true);
  assert.deepEqual(JSON.parse(JSON.stringify(boxes.map(([win, options]) => [win, options]))), [
    [{ kind: "settings-window" }, {
      type: "question", message: "Remove \u2068Bia $& Cia\u2069?", detail: "You can invite it again later.",
      buttons: ["Cancel", "Remove"], defaultId: 0, cancelId: 0,
    }],
    [{ kind: "settings-window" }, {
      type: "warning", message: "Block \u2068Zé\u2069?", detail: "It cannot invite your Clawd again.",
      buttons: ["Cancel", "Block"], defaultId: 0, cancelId: 0,
    }],
    [{ kind: "settings-window" }, {
      type: "warning", message: "Block \u2068Nina\u2069?", detail: "It won't show up nearby anymore.",
      buttons: ["Cancel", "Block"], defaultId: 0, cancelId: 0,
    }],
  ]);
  assert.deepEqual(h.required, [], "asking loads nothing");
});

it("the menu and the Settings page read the service when asked, never creating it", () => {
  const menuCtx = slice("const _menuCtx = {", "\n};\n");
  assert.ok(menuCtx.includes("get friends() { return _friends; },"));
  const ipc = slice("const settingsIpcRuntime = registerSettingsIpc({", "\n});\n");
  assert.ok(ipc.includes("get friends() { return _friends; },"));
  assert.ok(ipc.includes("confirmFriendAction,"));
});

it("prefs and the look reach the service; a quitting app starts nothing", async () => {
  const h = harness({ lanFriendsEnabled: true });
  await h.sync();
  assert.deepEqual([...h.subscriptions.keys()].sort(), [...SYNC_KEYS, ...PROFILE_KEYS, "holidayAccessoryEnabled"].sort());
  for (const key of SYNC_KEYS) {
    h.calls.length = 0;
    h.fire(key);
    const expected = key === "lanFriendsName" || key === "lanFriendsVisits" ? ["sync", "profile"] : ["sync"];
    assert.deepEqual(h.calls, expected, key);
  }
  for (const key of PROFILE_KEYS) {
    h.calls.length = 0;
    h.fire(key);
    // A hat changed in the wardrobe calls off a hat between friends.
    assert.deepEqual(h.calls, key === "petAccessory" ? ["profile", "hat"] : ["profile"], key);
  }
  // The holiday hat on or off changes the hat he wears of his own too.
  h.calls.length = 0;
  h.fire("holidayAccessoryEnabled");
  assert.deepEqual(h.calls, ["hat"]);
  h.calls.length = 0;
  h.ctx._noteFriendsParty();
  assert.deepEqual(h.calls, ["party"]);

  const quitting = harness({ lanFriendsEnabled: true });
  quitting.ctx.isQuitting = true;
  await quitting.sync();
  assert.deepEqual(quitting.required, []);
});

it("a PC that wakes up has the service check its friends at once; quitting stops listening", async () => {
  const off = harness();
  off.ctx._noteFriendsResume();
  assert.deepEqual([off.required, off.calls], [[], []], "off and never started: nothing is loaded");
  const h = harness({ lanFriendsEnabled: true });
  await h.sync();
  h.calls.length = 0;
  h.ctx._noteFriendsResume();
  assert.deepEqual(h.calls, ["resume"]);

  const subscribe = 'powerMonitor.on("resume", noteFriendsResume);';
  assert.equal(source.split(subscribe).length - 1, 1, "subscribed once");
  const ready = slice("  app.whenReady().then(async () => {", "\n  });\n");
  assert.ok(ready.includes(subscribe), "once the app is ready");
  const quit = slice('app.on("before-quit", (event) => {', "\n  });");
  assert.ok(quit.includes('powerMonitor.removeListener("resume", noteFriendsResume);'));
});

it("the first window starts it, a milestone throws a party, and quitting waits for it", () => {
  const create = slice("function createWindow() {", "\n}\n");
  assert.ok(create.indexOf("void syncFriends();") > create.indexOf("enqueueMobilePreviewReconcile("));
  const milestone = slice("  onMilestone: (milestone) => {", "\n  },\n");
  assert.ok(milestone.includes("noteFriendsParty();"));
  // The drain runs before the bubble and the companion are torn down.
  const quit = slice('app.on("before-quit", (event) => {', "\n  });");
  assert.ok(quit.indexOf("drainRemoteSshAndFeishuBeforeQuit()") < quit.indexOf("_updateBubble.cleanup();"));
  assert.ok(quit.indexOf("drainRemoteSshAndFeishuBeforeQuit()") < quit.indexOf("_companion.dispose();"));
});

it("quitting waits for the friends to hear bye, and a failed dispose never blocks it", async () => {
  const drainSource = slice("function drainRemoteSshAndFeishuBeforeQuit() {", "\n}\n") + "\n}\n";
  const load = (friends) => {
    const ctx = {
      settingsIpcRuntime: { dispose() {} },
      _remoteSshRuntime: null,
      stopFeishuApprovalClient() {},
      settleDrainWithin: (drain) => drain,
      feishuApprovalCloseDrains: new Set(),
      _friends: friends,
      console: { error() {}, warn() {} },
      Promise,
    };
    vm.runInNewContext(`${drainSource}\nthis.result = drainRemoteSshAndFeishuBeforeQuit;`, ctx);
    return ctx.result;
  };
  await load(null)();

  let release;
  let disposed = 0;
  const drain = load({ dispose: () => { disposed += 1; return new Promise((resolve) => { release = resolve; }); } })();
  let settled = false;
  drain.then(() => { settled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(disposed, 1);
  assert.equal(settled, false, "waits for the friends service");
  release();
  await drain;

  await load({ dispose: () => Promise.reject(Object.assign(new Error("x"), { code: "EX" })) })();
  // A dispose that throws at once never blocks the quit either.
  await load({ dispose: () => { throw new Error("sync"); } })();
});

it("a ball game gets the pet, one ball window controller, the pet's body and screen, and stops for work but not for a drag", () => {
  const h = harness({ lanFriendsEnabled: true });
  h.sync();
  const { ball } = h.options;
  assert.ok(ball, "the service gets the ball hooks");
  const onEnd = () => {};
  ball.pet.playSocial([{ key: "catchHigh", once: true }], { onEnd });
  ball.pet.stopSocial();
  ball.pet.setSocial(true);
  assert.deepEqual(h.calls, ["sync", ["play", [{ key: "catchHigh", once: true }], { onEnd }], "stopSocial", ["setSocial", true]]);
  assert.equal(ball.pet.duration("catchHigh"), 1400, "the theme's own lengths");
  assert.equal(ball.pet.duration("pokeRight"), 2000);
  assert.equal(ball.pet.duration("nope"), null);
  assert.equal(ball.pet.duration("constructor"), null);
  assert.equal(ball.personality(), "curious");

  assert.deepEqual(h.balls, [], "no ball window until a rally needs one");
  const first = ball.openBall();
  assert.equal(ball.openBall(), first, "one controller: it makes and closes its window itself");
  assert.equal(h.balls.length, 1);
  const o = first.options;
  assert.equal(o.BrowserWindow, h.ctx.BrowserWindow);
  assert.deepEqual(o.getPetBounds(), { x: 100, y: 200, width: 200, height: 200 });
  assert.equal(o.getAlwaysOnTop(), true);
  assert.equal(o.keepOutOfTaskbar, h.ctx.keepOutOfTaskbar);

  // His body, from the clawd layout, inside his window; the screen he is on.
  const body = ball.getHostBounds();
  assert.ok(body.x > 100 && body.x + body.width < 300 && body.y > 200 && body.y + body.height <= 400, JSON.stringify(body));
  assert.deepEqual(ball.getWorkArea(), { near: [200, 300] });
  h.ctx.screen.getAllDisplays = () => [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
  h.ctx.getNearestWorkArea = () => ({ x: 0, y: 0, width: 1920, height: 1040 });
  assert.equal(ball.outerSide(), "right", "the side with more room");
  assert.equal(ball.outerSide(null), "right", "a friend on either side: the same");
  // A friend on the left of this screen: out by the left edge, an outer one.
  assert.equal(ball.outerSide("left"), "left");
  // With a monitor of ours past the left edge, the ball never flies onto it.
  h.ctx.screen.getAllDisplays = () => [
    { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
    { bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, workArea: { x: -1920, y: 0, width: 1920, height: 1040 } },
  ];
  assert.equal(ball.outerSide("left"), "right");

  assert.equal(ball.canPlay(), true);
  for (const [key, label] of [["doNotDisturb", "dnd"], ["miniMode", "mini"], ["permission", "permission"], ["working", "work"], ["hidden", "hidden"]]) {
    h.ctx[key] = true;
    assert.equal(ball.canPlay(), false, label);
    h.ctx[key] = false;
  }
  h.ctx.dragged = true;
  assert.equal(ball.canPlay(), true, "a drag moves the next ball's target, it does not end the game");
  h.ctx.dragged = false;

  // A new rally (a serve, ours or the friend's) also needs a pet that can
  // start a scene now, as a guest does: awake, idle, nothing paused.
  assert.equal(ball.canStart(), true);
  h.ctx.petFree = false; // asleep, idle paused, low power, a click reaction...
  assert.equal(ball.canStart(), false);
  assert.equal(ball.canPlay(), true, "a rally under way goes on");
  h.ctx.petFree = true;
  for (const state of ["yawning", "dozing", "sleeping", "waking", "working"]) {
    h.ctx.petState = state;
    assert.equal(ball.canStart(), false, `${state}: only awake`);
  }
  h.ctx.petState = "roam";
  assert.equal(ball.canStart(), true, "mid-walk in Free roam: awake");
  h.ctx.petState = "idle";
  h.ctx.working = true;
  assert.equal(ball.canStart(), false, "work blocks it too");
  h.ctx.working = false;
  h.values.theme = "calico";
  assert.equal(ball.canPlay(), false, "only the clawd theme catches");
  assert.equal(ball.pet.duration("catchHigh"), null);
});
