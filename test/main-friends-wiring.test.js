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
    petAccessory: { clawd: "cowboy-hat" },
    petTint: { clawd: "midnight" },
    ...prefs,
  };
  const required = [];
  const subscriptions = new Map();
  const calls = [];
  let serviceOptions = null;
  const service = {
    sync: () => { calls.push("sync"); return Promise.resolve(); },
    noteProfileChanged: () => calls.push("profile"),
    noteParty: () => calls.push("party"),
    noteResume: () => calls.push("resume"),
  };
  const ctx = {
    require: (id) => {
      required.push(id);
      if (id === "./friends/friends-service") {
        return { createFriendsService: (options) => { serviceOptions = options; return service; } };
      }
      throw new Error(`unexpected require ${id}`);
    },
    path,
    app: { getPath: (name) => (name === "userData" ? "/user-data" : null) },
    getLook,
    isolateName,
    isQuitting: false,
    lang: "pt-BR",
    doNotDisturb: false,
    t: (key) => `t:${key}`,
    _updateBubble: { kind: "update-bubble" },
    rebuildAllMenus: () => calls.push("menus"),
    getActiveTheme: () => ({ _id: values.theme || "clawd" }),
    _companion: {
      getMoodSnapshot: () => ({ label: "content" }),
      playSocial: (parts, opts) => { calls.push(["play", parts, opts]); return true; },
    },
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
this._friendsOut = () => _friends;`, ctx);
  const fire = (key) => subscriptions.get(key)(values[key], { ...values });
  return {
    ctx, values, required, subscriptions, calls, service, fire,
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
  // main.js requires friends code in one place only: the lazy start.
  const lazy = slice("function ensureFriends() {", "\n}\n");
  const all = source.match(/require\("\.\/friends\/[^"]+"\)/g) || [];
  assert.deepEqual(all, ['require("./friends/friends-service")']);
  assert.ok(lazy.includes('require("./friends/friends-service")'));
});

it("turning it on loads the service once, with its file, config, profile, scenes and bubble", async () => {
  const h = harness({ lanFriendsEnabled: true });
  await h.sync();
  await h.sync();
  assert.deepEqual(h.required, ["./friends/friends-service"]);
  assert.deepEqual(h.calls, ["sync", "sync"]);
  const o = h.options;
  assert.equal(o.filePath, path.join("/user-data", "lan-friends.json"));

  assert.deepEqual({ ...o.getConfig() }, { enabled: true, name: "Clawd", visits: true });
  h.values.lanFriendsName = "Bolinha";
  h.values.lanFriendsVisits = false;
  assert.deepEqual({ ...o.getConfig() }, { enabled: true, name: "Bolinha", visits: false });
  h.values.companionEnabled = false;
  assert.equal(o.getConfig().enabled, false, "needs Clawd Alive");
  h.values.companionEnabled = true;
  h.values.lanFriendsVisits = true;

  assert.deepEqual(JSON.parse(JSON.stringify(o.getProfile())), {
    name: "Bolinha", personality: "curious", mood: "content", look: { head: "cowboy-hat", tint: "midnight" }, visits: false,
  }, "this version hosts no visits, whatever the preference says");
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

it("this version tells friends it hosts no visits", () => {
  assert.ok(/const HOSTS_VISITS = false;/.test(friendsSource), "one switch for phase B");
  for (const theme of ["clawd", "calico"]) {
    const h = harness({ lanFriendsEnabled: true, lanFriendsVisits: true, theme });
    h.sync();
    assert.equal(h.options.getProfile().visits, false, theme);
  }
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
  assert.deepEqual([...h.subscriptions.keys()].sort(), [...SYNC_KEYS, ...PROFILE_KEYS].sort());
  for (const key of SYNC_KEYS) {
    h.calls.length = 0;
    h.fire(key);
    const expected = key === "lanFriendsName" || key === "lanFriendsVisits" ? ["sync", "profile"] : ["sync"];
    assert.deepEqual(h.calls, expected, key);
  }
  for (const key of PROFILE_KEYS) {
    h.calls.length = 0;
    h.fire(key);
    assert.deepEqual(h.calls, ["profile"], key);
  }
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
