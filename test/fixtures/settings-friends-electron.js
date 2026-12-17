"use strict";

// Settings → Friends in a real page: the real Settings shell (sidebar and
// content), tab script, styles, strings, shared controls, commands and
// preference file. Only the friends service in main is a stand-in: it
// reports a snapshot and records every action the page asks for.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow, nativeTheme } = require("electron");

const SRC = path.resolve(__dirname, "../../src");
const profile = process.env.CLAWD_FRIENDS_PROFILE;
const shots = process.env.CLAWD_FRIENDS_SHOTS || "";
const html = `<!doctype html><html><head><meta charset="utf-8"><base href="${pathToFileURL(SRC)}/">
<link rel="stylesheet" href="settings.css"></head>
<body><div class="app"><nav class="sidebar" id="sidebar"></nav><main id="content" class="content"></main></div>
<div class="toast-stack" id="toastStack"></div><div id="modalRoot"></div></body></html>`;

const BIA = "aaaaaaaaaaaaaaaa";
const CAIO = "bbbbbbbbbbbbbbbb";
const ZE = "cccccccccccccccc";
const FORMIGA = "1111111111111111";
const JORGE = "2222222222222222";
const SPAM = "4444444444444444";
const XSS = '<img src=x onerror="window.__pwned = true">';

// What the network reports in the screenshots: an invitation waiting, two
// Clawds nearby, three friends, one of them online in a hat and glasses (her
// screen on the left of this one, the others on either side), and a Clawd
// that was blocked.
const FULL = {
  enabled: true,
  port: 23390,
  addresses: ["192.168.0.12", "100.64.0.3"],
  nearby: [{ id: FORMIGA, name: "Dona Formiga" }, { id: JORGE, name: "Seu Jorge" }],
  friends: [
    {
      id: BIA, name: "Bia", online: true, personality: "playful", mood: "happy", look: { head: "cowboy-hat", eyes: "sunglasses" }, visits: true,
      level: 2, counts: { visit: 9, wave: 14 }, recordBall: 0, side: "left",
    },
    {
      id: CAIO, name: "Caio & Cia", online: false, personality: "calm", mood: null, look: { neck: "scarf", tint: "midnight" }, visits: false,
      level: 1, counts: { wave: 12 }, recordBall: 0, side: null,
    },
    { id: ZE, name: "Zé", online: false, personality: null, mood: null, look: {}, visits: false, level: 0, counts: {}, recordBall: 0, side: null },
  ],
  blocked: [{ id: SPAM, name: "Spam Bot 3000" }],
  invite: null,
  inviteResult: null,
  incoming: { inviteId: "dddddddddddddddd", name: "Nina", code: "482913" },
  error: null,
  visit: { away: null, guest: null, underWay: false },
  rally: null,
};
const OFF = {
  enabled: false, port: null, addresses: [], nearby: [], friends: [], blocked: [],
  inviting: null, invite: null, inviteResult: null, incoming: null, error: null,
  visit: { away: null, guest: null, underWay: false }, rally: null,
};

// Runs inside the page.
async function setup(SRC_DIR, prefsPath, shell, off) {
  const need = (file) => require(`${SRC_DIR}/${file}`);
  const { listWardrobe } = need("pet-wardrobe");
  const controller = need("settings-controller").createSettingsController({ prefsPath });
  for (const file of ["settings-size-slider", "settings-i18n", "settings-ui-core", "settings-icons", "settings-doll", "friends-name", "settings-tab-friends"]) need(file);
  const core = globalThis.ClawdSettingsCore;
  const page = { toasts: [], actions: [], results: {}, renders: 0, wardrobeCalls: 0, controller, core, snapshot: off };
  window.page = page;
  window.settingsAPI = {
    getWardrobe: async () => {
      page.wardrobeCalls += 1;
      return listWardrobe();
    },
    getFriends: async () => ({ status: "ok", snapshot: JSON.parse(JSON.stringify(page.snapshot)) }),
    friendsAction: async (payload) => {
      page.actions.push(JSON.parse(JSON.stringify(payload)));
      const result = page.results[payload.op] || { status: "ok" };
      // Like the service: a side that was set is in the next snapshot.
      if (payload.op === "set-side" && result.status === "ok") {
        page.snapshot = {
          ...page.snapshot,
          friends: page.snapshot.friends.map((friend) => (friend.id === payload.id ? { ...friend, side: payload.side } : friend)),
        };
      }
      return result;
    },
    command: (name, payload) => controller.applyCommand(name, payload),
    update: (key, value) => controller.applyUpdate(key, value),
  };
  core.state.snapshot = controller.getSnapshot();
  core.ops.showToast = (text, options) => page.toasts.push({ text, error: !!(options && options.error) });
  // The production shell: sidebar and content panels.
  (0, eval)(shell);
  globalThis.ClawdSettingsTabFriends.init(core);
  const tab = core.tabs.friends;
  const render = tab.render;
  tab.render = (...args) => {
    page.renders += 1;
    return render(...args);
  };
  core.tabs.pet = { render(panel) { panel.appendChild(document.createElement("h1")).textContent = "pet"; } };
  core.state.activeTab = "friends";
  // page.held: preference broadcasts kept back, so a command's reply can come first.
  page.held = null;
  controller.subscribe((event) => (page.held ? page.held.push(event) : core.ops.applyChanges(event)));
  page.release = () => {
    const held = page.held || [];
    page.held = null;
    for (const event of held) core.ops.applyChanges(event);
  };

  const t = (key) => core.helpers.t(key);
  page.t = t;
  page.settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 15));
  };
  page.$ = (selector, rootNode = document) => rootNode.querySelector(selector);
  page.$$ = (selector, rootNode = document) => [...rootNode.querySelectorAll(selector)];
  page.shown = (node) => !!node && node.isConnected && node.getClientRects().length > 0;
  page.switchOf = (key) => core.state.mountedControls.generalSwitches.get(key);
  // The service changed and main said so.
  page.push = async (patch) => {
    page.snapshot = { ...page.snapshot, ...patch };
    tab.applyFriendsChanged();
    await page.settle();
  };
  page.button = (rootNode, key) => {
    const label = t(key);
    const button = page.$$("button", rootNode).find((node) => node.textContent === label);
    if (!button) throw new Error(`no button "${label}"`);
    return button;
  };
  page.press = async (rootNode, key) => {
    page.button(rootNode, key).click();
    await page.settle();
  };
  page.row = (kind, id) => page.$(`.friends-${kind}-row[data-id="${id}"]`);
  page.names = (kind) => page.$$(`.friends-${kind}-row .friends-row-name`).map((node) => node.textContent);
  page.type = (input, text) => {
    input.focus();
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  page.enter = (input) => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  page.blur = (input) => {
    input.blur();
    // An unfocused offscreen window may not send blur by itself.
    input.dispatchEvent(new FocusEvent("blur"));
  };
  page.prefs = () => controller.getSnapshot();
  core.ops.requestRender({ sidebar: true, content: true });
  await page.settle();
}

// What sticks out: sideways scroll, and any text cut at its box.
function measure() {
  const content = page.$("#content");
  const clipped = page.$$("#content .friends button, #content .friends .row-label, #content .friends .row-desc, #content .friends p, #content .friends .settings-status-text")
    .filter((node) => page.shown(node) && node.scrollWidth > node.clientWidth + 1)
    .map((node) => `${node.className}: ${node.textContent}`);
  const outside = page.$$("#content .friends *")
    .filter((node) => page.shown(node))
    .filter((node) => node.getBoundingClientRect().right > content.getBoundingClientRect().right + 1)
    .map((node) => node.className || node.tagName);
  return { sideways: content.scrollWidth - content.clientWidth, clipped, outside };
}

async function main() {
  assert.ok(profile && path.isAbsolute(profile), "the test runner must supply an isolated profile");
  app.setPath("userData", profile);
  await app.whenReady();
  const file = path.join(profile, "friends.html");
  const prefsPath = path.join(profile, "prefs.json");
  fs.writeFileSync(file, html);
  fs.writeFileSync(prefsPath, JSON.stringify({ version: require("../../src/prefs").CURRENT_VERSION, companionEnabled: true }));
  const win = new BrowserWindow({
    show: false, width: 1040, height: 860, useContentSize: true,
    webPreferences: { nodeIntegration: true, contextIsolation: false, offscreen: true, backgroundThrottling: false },
  });
  await win.loadFile(file);
  const run = (fn, ...args) => win.webContents.executeJavaScript(`(${fn})(${args.map((arg) => JSON.stringify(arg)).join(",")})`);
  const rendererSource = fs.readFileSync(path.join(SRC, "settings-renderer.js"), "utf8");
  const shell = rendererSource.slice(0, rendererSource.indexOf("globalThis.ClawdSettingsTabGeneral.init(core);"));
  await run(setup, SRC, prefsPath, shell, OFF);

  // Off: the switch and what travels, nothing else.
  const off = await run(async () => {
    const control = page.switchOf("lanFriendsEnabled");
    return {
      title: page.$("#content h1").textContent,
      sidebar: page.$$(".sidebar-item-label").map((node) => node.textContent),
      selected: page.$('.sidebar-item[aria-selected="true"] .sidebar-item-label').textContent,
      checked: control.element.getAttribute("aria-checked"),
      disabled: control.element.getAttribute("aria-disabled"),
      travels: page.shown(page.$(".friends-privacy")),
      travelsText: page.$(".friends-privacy").textContent,
      body: page.shown(page.$(".friends-body")),
      alive: page.shown(page.$(".friends-needs-alive")),
      rows: page.$$("#content .friends .row").filter((row) => page.shown(row)).length,
    };
  });
  assert.equal(off.title, "Friends");
  assert.equal(off.sidebar.indexOf("Friends"), off.sidebar.indexOf("Wardrobe") + 1, "right after the wardrobe");
  assert.equal(off.selected, "Friends");
  assert.deepEqual([off.checked, off.disabled, off.travels, off.body, off.alive, off.rows], ["false", "false", true, false, false, 2]);
  assert.match(off.travelsText, /name/);
  assert.match(off.travelsText, /window titles/);

  // Without Clawd Alive: says so, cannot be turned on, and leads to Pet.
  await run(async () => {
    await page.controller.applyUpdate("companionEnabled", false);
    await page.settle();
  });
  if (shots) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    fs.writeFileSync(path.join(shots, "friends-page-no-alive.png"), (await win.webContents.capturePage()).toPNG());
  }
  const alive = await run(async () => {
    const control = page.switchOf("lanFriendsEnabled");
    control.element.click();
    await page.settle();
    const seen = {
      disabled: control.element.getAttribute("aria-disabled"),
      pref: page.prefs().lanFriendsEnabled,
      line: page.shown(page.$(".friends-needs-alive")),
      text: page.$(".friends-needs-alive").textContent,
      renders: page.renders,
    };
    await page.press(page.$(".friends-needs-alive"), "friendsOpenPet");
    seen.tab = page.core.state.activeTab;
    page.core.ops.selectTab("friends");
    await page.settle();
    await page.controller.applyUpdate("companionEnabled", true);
    await page.settle();
    seen.back = { disabled: page.switchOf("lanFriendsEnabled").element.getAttribute("aria-disabled"), line: page.shown(page.$(".friends-needs-alive")) };
    return seen;
  });
  assert.deepEqual([alive.disabled, alive.pref, alive.line, alive.renders], ["true", false, true, 1], "patched in place, never rebuilt");
  assert.match(alive.text, /Clawd Alive/);
  assert.equal(alive.tab, "pet");
  assert.deepEqual(alive.back, { disabled: "false", line: false });

  // On: the switch writes the preference, the page asks main for the rest.
  const on = await run(async (full) => {
    const renders = page.renders;
    page.switchOf("lanFriendsEnabled").element.click();
    await page.settle();
    await page.push(full);
    const bia = page.row("friend", "aaaaaaaaaaaaaaaa");
    const caio = page.row("friend", "bbbbbbbbbbbbbbbb");
    const pictures = page.$$(".friends-doll img", bia).filter((img) => !img.hidden);
    await Promise.all(pictures.map((img) => img.decode().catch(() => {})));
    return {
      pref: page.prefs().lanFriendsEnabled,
      body: page.shown(page.$(".friends-body")),
      renders: page.renders - renders,
      sections: page.$$(".friends-body .section-title").filter((node) => page.shown(node)).map((node) => node.textContent),
      nearby: page.names("nearby"),
      // Invite only: a Nearby id comes from an announcement anyone can send.
      nearbyButtons: page.$$("button", page.row("nearby", "1111111111111111")).filter((node) => page.shown(node)).map((node) => node.textContent),
      friends: page.names("friend"),
      blocked: page.names("blocked"),
      blockedButtons: page.$$("button", page.row("blocked", "4444444444444444")).map((node) => node.textContent),
      presence: [bia, caio].map((row) => page.$(".settings-status-text", row).textContent),
      levels: page.$$(".friends-friend-row").map((row) => {
        const line = page.$(".friends-level", row);
        return line && page.shown(line) ? line.textContent : null;
      }),
      // The level sits under the name, above Online / Offline.
      levelOrder: [...page.$(".friends-row-text", bia).children]
        .map((node) => ["friends-row-name", "friends-level", "friends-presence"].find((name) => node.classList.contains(name))),
      wave: [bia, caio].map((row) => page.button(row, "friendsWave").disabled),
      visit: [bia, caio].map((row) => page.button(row, "friendsVisit").disabled),
      visitLabel: page.button(bia, "friendsVisit").getAttribute("aria-label"),
      ball: [bia, caio].map((row) => page.button(row, "friendsBall").disabled),
      ballLabel: page.button(bia, "friendsBall").getAttribute("aria-label"),
      buttons: page.$$("button", bia).map((node) => node.textContent),
      // The side of this screen each friend's is on: a choice of three under the row.
      sides: page.$$(".friends-friend-row").map((row) => {
        const group = page.$('[role="radiogroup"]', row);
        const label = page.$(".friends-side-label", row);
        const named = group && document.getElementById(group.getAttribute("aria-labelledby"));
        return {
          shown: page.shown(group) && page.shown(label),
          label: label && label.textContent,
          named: named === label,
          options: page.$$('[role="radio"]', group).map((node) => node.textContent),
          checked: page.$$('[role="radio"][aria-checked="true"]', group).map((node) => node.textContent),
          disabled: page.$$('[role="radio"]', group).some((node) => node.disabled),
          below: !!label && label.getBoundingClientRect().top >= page.$(".friends-row-actions", row).getBoundingClientRect().bottom - 1,
        };
      }),
      painted: pictures.map((img) => img.getAttribute("src").split("/").pop().replace(".svg", "")),
      broken: pictures.filter((img) => !img.naturalWidth).map((img) => img.src),
      incoming: page.$(".friends-incoming .friends-card-title").textContent,
      code: page.$(".friends-incoming .friends-code").textContent,
      incomingButtons: page.$$("button", page.$(".friends-incoming")).map((node) => node.textContent),
      incomingBlockLabel: page.button(page.$(".friends-incoming"), "friendsBlock").getAttribute("aria-label"),
      visits: (() => {
        const meta = page.switchOf("lanFriendsVisits");
        const row = meta && meta.element.closest(".row");
        return meta ? {
          shown: page.shown(meta.element),
          checked: meta.element.getAttribute("aria-checked"),
          disabled: meta.element.getAttribute("aria-disabled"),
          text: row ? row.textContent : "",
        } : null;
      })(),
      spontaneous: (() => {
        const meta = page.switchOf("lanFriendsSpontaneous");
        const row = meta && meta.element.closest(".row");
        const visitsRow = page.switchOf("lanFriendsVisits").element.closest(".row");
        return meta ? {
          shown: page.shown(meta.element),
          checked: meta.element.getAttribute("aria-checked"),
          disabled: meta.element.getAttribute("aria-disabled"),
          text: row ? row.textContent : "",
          afterVisits: !!row && visitsRow.nextElementSibling === row,
        } : null;
      })(),
      visitLine: page.shown(page.$(".friends-visit")),
      myClawdRows: page.$$(".friends-name-row").length,
      here: page.$(".friends-here").textContent,
    };
  }, FULL);
  assert.equal(on.pref, true);
  assert.equal(on.body, true);
  assert.equal(on.renders, 0, "turning it on is patched in place");
  assert.deepEqual(on.sections, ["My Clawd", "Nearby", "Friends", "Blocked", "Connect by address"]);
  assert.deepEqual(on.nearby, ["Dona Formiga", "Seu Jorge"]);
  assert.deepEqual(on.nearbyButtons, ["Invite"], "no Block on someone nearby");
  assert.deepEqual(on.friends, ["Bia", "Caio & Cia", "Zé"]);
  assert.deepEqual(on.blocked, ["Spam Bot 3000"]);
  assert.deepEqual(on.blockedButtons, ["Unblock"]);
  assert.deepEqual(on.presence, ["Online", "Offline"]);
  assert.deepEqual(on.levels, ["Friendship: Friends", "Friendship: Pals", "Friendship: Acquaintances"]);
  assert.deepEqual(on.levelOrder, ["friends-row-name", "friends-level", "friends-presence"]);
  assert.deepEqual(on.wave, [false, true], "no waving at someone offline");
  assert.deepEqual(on.visit, [false, true], "a visit to someone online who takes visits, none to someone offline");
  assert.equal(on.visitLabel, "Visit \u2068Bia\u2069");
  assert.deepEqual(on.ball, [false, true], "a ball game with someone online, none with someone offline");
  assert.equal(on.ballLabel, "Play ball with \u2068Bia\u2069");
  assert.deepEqual(on.buttons, ["Wave", "Visit", "Play ball", "Remove", "Block", "Left", "Either", "Right"]);
  assert.deepEqual(on.sides.map((side) => side.label), ["\u2068Bia\u2069’s screen", "\u2068Caio & Cia\u2069’s screen", "\u2068Zé\u2069’s screen"]);
  assert.deepEqual(on.sides.map((side) => side.checked), [["Left"], ["Either"], ["Either"]], "Bia on the left, the others on either side");
  for (const side of on.sides) {
    assert.deepEqual([side.shown, side.named, side.options, side.disabled, side.below], [true, true, ["Left", "Either", "Right"], false, true],
      `${side.label}: shown, named by its title, offline friends too, on a line of its own`);
  }
  assert.deepEqual(on.painted, ["clawd-static-base", "sunglasses", "cowboy-hat"], "the friend's own look, from the shared doll");
  assert.deepEqual(on.broken, []);
  // A name inside a sentence is set apart (U+2068 ... U+2069); alone, it is not.
  assert.equal(on.incoming, "\u2068Nina\u2069 wants to be friends with your Clawd");
  assert.equal(on.code, "482 913");
  assert.deepEqual(on.incomingButtons, ["Accept", "Not now", "Block"]);
  assert.equal(on.incomingBlockLabel, "Block \u2068Nina\u2069");
  assert.deepEqual(on.visits, { shown: true, checked: "true", disabled: "false", text: on.visits && on.visits.text },
    "Accept visits, on by default, in My Clawd");
  assert.match(on.visits.text, /^Accept visits/);
  assert.match(on.visits.text, /box/);
  assert.deepEqual(on.spontaneous, {
    shown: true, checked: "true", disabled: "false", text: on.spontaneous && on.spontaneous.text, afterVisits: true,
  }, "Visit friends on his own, on by default, right after Accept visits");
  assert.match(on.spontaneous.text, /^Visit friends on his own/);
  assert.match(on.spontaneous.text, /Stay put/);
  assert.equal(on.visitLine, false, "no visit under way: no visit line");
  assert.equal(on.myClawdRows, 1, "My Clawd keeps the name");
  assert.equal(on.here, "This computer: 192.168.0.12, 100.64.0.3");

  // Both sizes: nothing scrolls sideways, nothing is cut.
  for (const [width, height] of [[1040, 860], [800, 640]]) {
    win.setContentSize(width, height);
    await run(async () => {
      await page.settle();
      await Promise.all(page.$$("img").map((img) => img.decode().catch(() => {})));
    });
    const seen = await run(measure);
    assert.ok(seen.sideways <= 1, `${width}x${height} scrolls sideways by ${seen.sideways}`);
    assert.deepEqual([seen.clipped, seen.outside], [[], []], `${width}x${height}`);
    if (shots) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      fs.writeFileSync(path.join(shots, `friends-page-${width}x${height}.png`), (await win.webContents.capturePage()).toPNG());
      if (height === 640) {
        await run(async () => {
          page.$("#content").scrollTop = page.$("#content").scrollHeight;
          await page.settle();
        });
        await new Promise((resolve) => setTimeout(resolve, 200));
        fs.writeFileSync(path.join(shots, `friends-page-${width}x${height}-bottom.png`), (await win.webContents.capturePage()).toPNG());
        await run(async () => { page.$("#content").scrollTop = 0; });
      } else {
        nativeTheme.themeSource = "light";
        await new Promise((resolve) => setTimeout(resolve, 300));
        fs.writeFileSync(path.join(shots, `friends-page-${width}x${height}-light.png`), (await win.webContents.capturePage()).toPNG());
        nativeTheme.themeSource = "system";
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }
  win.setContentSize(1040, 860);

  // Invitations: answered here, sent from Nearby, shown with their code.
  const invites = await run(async () => {
    const incoming = page.$(".friends-incoming");
    await page.press(incoming, "friendsAccept");
    await page.press(incoming, "friendsDecline");
    await page.press(incoming, "friendsBlock");
    await page.press(page.row("nearby", "1111111111111111"), "friendsInvite");
    await page.push({ incoming: null, invite: { name: "Dona Formiga", code: "105377" } });
    const card = page.$(".friends-invite");
    const seen = {
      incoming: !!page.$(".friends-incoming"),
      title: page.$(".friends-card-title", card).textContent,
      code: page.$(".friends-code", card).textContent,
      hint: page.$(".friends-card-hint", card).textContent,
    };
    await page.press(card, "friendsCancel");
    await page.push({ invite: null, inviteResult: { status: "crossed" } });
    seen.result = page.$(".friends-result").textContent;
    seen.tone = page.$(".friends-result").classList.contains("off");
    await page.push({ inviteResult: { status: "busy", name: "Dona Formiga" } });
    seen.busy = page.$(".friends-result") && page.$(".friends-result").textContent;
    seen.busyTone = !!page.$(".friends-result") && page.$(".friends-result").classList.contains("warn");
    await page.push({ inviteResult: { status: "accepted", name: "Dona Formiga" } });
    seen.accepted = page.$(".friends-result").textContent;
    await page.push({ inviteResult: null });
    seen.gone = !!page.$(".friends-result");
    seen.actions = page.actions.splice(0);
    return seen;
  });
  assert.equal(invites.incoming, false);
  assert.equal(invites.title, "Inviting \u2068Dona Formiga\u2069");
  assert.equal(invites.code, "105 377");
  assert.match(invites.hint, /code/);
  assert.match(invites.result, /same time/);
  assert.equal(invites.tone, true, "crossing is neutral, not an error");
  assert.equal(invites.busy, "\u2068Dona Formiga\u2069 can’t take an invitation right now. Try again in a few minutes.");
  assert.equal(invites.busyTone, true, "busy is a warning, like unreachable");
  assert.match(invites.accepted, /^\u2068Dona Formiga\u2069 /);
  assert.equal(invites.gone, false);
  assert.deepEqual(invites.actions, [
    { op: "answer-invite", inviteId: "dddddddddddddddd", accept: true },
    { op: "answer-invite", inviteId: "dddddddddddddddd", accept: false },
    { op: "block-invite", inviteId: "dddddddddddddddd" },
    { op: "invite", id: "1111111111111111" },
    { op: "cancel-invite" },
  ]);

  // Inviting: until the code comes, the row it started from says so, with
  // Cancel; every other Invite waits, since one invitation goes out at a time.
  const inviting = await run(async () => {
    const formiga = page.row("nearby", "1111111111111111");
    const jorge = page.row("nearby", "2222222222222222");
    const form = page.$(".friends-address");
    const send = page.button(form, "friendsInvite");
    const invite = page.button(formiga, "friendsInvite");
    invite.focus();
    invite.click();
    await page.push({ inviting: { via: "nearby", id: "1111111111111111" }, incoming: { inviteId: "dddddddddddddddd", name: "Nina", code: "482913" } });
    const waiting = page.$(".friends-waiting", formiga);
    return {
      waiting: page.shown(waiting),
      text: waiting && page.$(".settings-status-text", waiting).textContent,
      invite: page.shown(invite),
      others: [page.button(jorge, "friendsInvite").disabled, send.disabled],
      focused: !!waiting && document.activeElement === page.button(waiting, "friendsCancel"),
      elsewhere: page.$$(".friends-waiting").filter((node) => page.shown(node)).length,
    };
  });
  assert.deepEqual(inviting, {
    waiting: true, text: "Inviting…", invite: false, others: [true, true], focused: true, elsewhere: 1,
  });
  for (const [width, height] of [[800, 640], [1040, 860]]) {
    win.setContentSize(width, height);
    await run(async () => page.settle());
    const seen = await run(measure);
    assert.ok(seen.sideways <= 1, `inviting at ${width}x${height} scrolls sideways by ${seen.sideways}`);
    assert.deepEqual([seen.clipped, seen.outside], [[], []], `inviting at ${width}x${height}`);
  }
  if (shots) {
    // Tall enough for all of it: the invitation to us, "Inviting…" and Blocked.
    win.setContentSize(1040, 1500);
    await run(async () => page.settle());
    await new Promise((resolve) => setTimeout(resolve, 200));
    fs.writeFileSync(path.join(shots, "friends-page-inviting.png"), (await win.webContents.capturePage()).toPNG());
    win.setContentSize(1040, 860);
  }
  const sent = await run(async () => {
    const formiga = page.row("nearby", "1111111111111111");
    const jorge = page.row("nearby", "2222222222222222");
    const form = page.$(".friends-address");
    const send = page.button(form, "friendsInvite");
    const invite = page.button(formiga, "friendsInvite");
    const waiting = page.$(".friends-waiting", formiga);
    await page.press(waiting, "friendsCancel");
    // The code came: its card takes over, the row's Invite is back but waits.
    await page.push({ incoming: null, invite: { name: "Dona Formiga", code: "105377" } });
    const seen = {
      coded: [page.shown(waiting), page.shown(invite), invite.disabled, !!page.$(".friends-invite")],
      cardFocused: document.activeElement === page.button(page.$(".friends-invite"), "friendsCancel"),
    };
    await page.push({ inviting: null, invite: null, inviteResult: { status: "declined" } });
    seen.over = [invite.disabled, page.button(jorge, "friendsInvite").disabled, send.disabled, page.shown(waiting)];

    // From the address: the form says so; Enter there sends nothing more.
    const input = page.$(".friends-address-input");
    page.type(input, "100.64.0.9");
    input.form.requestSubmit();
    await page.settle();
    await page.push({ inviting: { via: "address" }, inviteResult: null });
    const there = page.$(".friends-waiting", form);
    seen.address = {
      waiting: page.shown(there),
      send: page.shown(send),
      nearby: [invite.disabled, page.button(jorge, "friendsInvite").disabled],
      rows: page.$$(".friends-nearby .friends-waiting").filter((node) => page.shown(node)).length,
    };
    input.focus();
    input.form.requestSubmit();
    await page.settle();
    await page.press(there, "friendsCancel");
    await page.push({ inviting: null });
    seen.back = [page.shown(there), page.shown(send), send.disabled, invite.disabled];
    seen.actions = page.actions.splice(0);
    input.value = "";
    return seen;
  });
  assert.deepEqual(sent.coded, [false, true, true, true]);
  assert.equal(sent.cardFocused, true, "the keyboard moves on to the card's Cancel");
  assert.deepEqual(sent.over, [false, false, false, false]);
  assert.deepEqual(sent.address, { waiting: true, send: false, nearby: [true, true], rows: 0 });
  assert.deepEqual(sent.back, [false, true, false, false]);
  assert.deepEqual(sent.actions, [
    { op: "invite", id: "1111111111111111" },
    { op: "cancel-invite" },
    { op: "invite-address", address: "100.64.0.9" },
    { op: "cancel-invite" },
  ]);

  // Invitations to us are patched in place by inviteId: whatever else
  // changes, a card keeps its node, the keyboard and the code being read.
  const cards = await run(async () => {
    const NINA = { inviteId: "dddddddddddddddd", name: "Nina", code: "482913" };
    const EVE = { inviteId: "eeeeeeeeeeeeeeee", name: "Eve", code: "111111" };
    await page.push({ incoming: NINA });
    const card = page.$(".friends-incoming");
    const accept = page.button(card, "friendsAccept");
    accept.focus();
    await page.push({ inviteResult: { status: "declined" } });
    await page.push({ inviting: { via: "address" }, inviteResult: null });
    await page.push({ invite: { name: "Dona Formiga", code: "105377" } });
    await page.push({ incoming: { ...NINA } });
    const seen = { kept: page.$(".friends-incoming") === card, focused: document.activeElement === accept };
    // Several at once: a new card joins, an ended one goes, the rest stay.
    await page.push({ incoming: [NINA, EVE] });
    const both = page.$$(".friends-incoming");
    seen.both = [both.length, both[0] === card, document.activeElement === accept, page.$(".friends-code", both[1]).textContent];
    page.button(both[1], "friendsDecline").focus();
    await page.push({ incoming: [EVE] });
    seen.ended = [page.$$(".friends-incoming").length, page.$(".friends-incoming") === both[1], card.isConnected,
      document.activeElement === page.button(both[1], "friendsDecline")];
    await page.press(both[1], "friendsAccept");
    seen.actions = page.actions.splice(0);
    await page.push({ incoming: null, invite: null, inviting: null });
    seen.none = page.$$(".friends-incoming, .friends-invite").length;
    return seen;
  });
  assert.deepEqual(cards, {
    kept: true,
    focused: true,
    both: [2, true, true, "111 111"],
    ended: [1, true, false, true],
    actions: [{ op: "answer-invite", inviteId: "eeeeeeeeeeeeeeee", accept: true }],
    none: 0,
  });

  // Waving, removing, blocking: the page asks; main confirms in a native box.
  const people = await run(async () => {
    const bia = page.row("friend", "aaaaaaaaaaaaaaaa");
    await page.press(bia, "friendsWave");
    const waved = page.toasts.splice(0);
    page.results.wave = { status: "error", message: "too-soon" };
    await page.press(bia, "friendsWave");
    const soon = page.toasts.splice(0);
    page.results.remove = { status: "cancel" };
    await page.press(page.row("friend", "bbbbbbbbbbbbbbbb"), "friendsRemove");
    const cancelled = page.toasts.splice(0);
    page.results.block = { status: "error", message: "unknown" };
    await page.press(page.row("friend", "cccccccccccccccc"), "friendsBlock");
    const failed = page.toasts.splice(0);
    return {
      waved, soon, cancelled, failed,
      modal: page.$("#modalRoot").childElementCount,
      waveLabel: page.button(bia, "friendsWave").getAttribute("aria-label"),
      actions: page.actions.splice(0),
    };
  });
  assert.deepEqual(people.waved, [{ text: "You waved at \u2068Bia\u2069.", error: false }]);
  assert.deepEqual(people.soon, [{ text: "Wait a little.", error: false }]);
  assert.deepEqual(people.cancelled, [], "a cancelled confirmation says nothing");
  assert.equal(people.failed.length, 1);
  assert.equal(people.failed[0].error, true);
  assert.equal(people.modal, 0, "no confirmation in the page: main asks");
  assert.equal(people.waveLabel, "Wave at \u2068Bia\u2069");
  assert.deepEqual(people.actions, [
    { op: "wave", id: "aaaaaaaaaaaaaaaa" },
    { op: "wave", id: "aaaaaaaaaaaaaaaa" },
    { op: "remove", id: "bbbbbbbbbbbbbbbb" },
    { op: "block", id: "cccccccccccccccc" },
  ]);

  // Visits: Visit on a friend's row; while one is under way the page says
  // who is where, with Call back or Send home, and no other Visit.
  const visits = await run(async () => {
    const bia = page.row("friend", "aaaaaaaaaaaaaaaa");
    const visit = page.button(bia, "friendsVisit");
    await page.press(bia, "friendsVisit");
    const seen = { ok: page.toasts.splice(0) };
    seen.failed = [];
    for (const message of ["cannot", "no-visits", "busy", "offline"]) {
      page.results.visit = { status: "error", message };
      await page.press(bia, "friendsVisit");
      seen.failed.push(...page.toasts.splice(0));
    }
    delete page.results.visit;

    await page.push({ visit: { away: "Bia", guest: null } });
    const line = page.$(".friends-visit");
    seen.away = {
      shown: page.shown(line),
      text: page.$(".friends-visit-text", line).textContent,
      buttons: page.$$("button", line).filter((node) => page.shown(node)).map((node) => node.textContent),
      visit: visit.disabled,
      kept: page.row("friend", "aaaaaaaaaaaaaaaa") === bia,
    };
    await page.press(line, "friendsCallBack");
    await page.push({ visit: { away: null, guest: "Caio & Cia" } });
    seen.guest = {
      same: page.$(".friends-visit") === line,
      text: page.$(".friends-visit-text", line).textContent,
      buttons: page.$$("button", line).filter((node) => page.shown(node)).map((node) => node.textContent),
      visit: visit.disabled,
    };
    await page.press(line, "friendsSendHome");
    seen.actions = page.actions.splice(0);
    seen.toasts = page.toasts.splice(0);
    return seen;
  });
  assert.deepEqual(visits.ok, [], "the visit line says it, no toast");
  assert.deepEqual(visits.failed, [
    { text: "Your Clawd is busy right now. Try again in a moment.", error: true },
    { text: "That friend doesn’t take visits right now.", error: true },
    { text: "A visit is already under way.", error: true },
    { text: "That friend is offline right now.", error: true },
  ]);
  assert.deepEqual(visits.away, {
    shown: true, text: "Your Clawd is visiting \u2068Bia\u2069.", buttons: ["Call back"], visit: true, kept: true,
  });
  assert.deepEqual(visits.guest, {
    same: true, text: "\u2068Caio & Cia\u2069 is visiting your Clawd.", buttons: ["Send home"], visit: true,
  });
  assert.deepEqual(visits.toasts, []);
  assert.deepEqual(visits.actions, [
    { op: "visit", id: "aaaaaaaaaaaaaaaa" },
    { op: "visit", id: "aaaaaaaaaaaaaaaa" },
    { op: "visit", id: "aaaaaaaaaaaaaaaa" },
    { op: "visit", id: "aaaaaaaaaaaaaaaa" },
    { op: "visit", id: "aaaaaaaaaaaaaaaa" },
    { op: "recall" },
    { op: "send-home" },
  ]);
  for (const [width, height] of [[800, 640], [1040, 860]]) {
    win.setContentSize(width, height);
    await run(async () => page.settle());
    const seen = await run(measure);
    assert.ok(seen.sideways <= 1, `visiting at ${width}x${height} scrolls sideways by ${seen.sideways}`);
    assert.deepEqual([seen.clipped, seen.outside], [[], []], `visiting at ${width}x${height}`);
  }
  if (shots) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    fs.writeFileSync(path.join(shots, "friends-page-visit.png"), (await win.webContents.capturePage()).toPNG());
  }
  const over = await run(async () => {
    const visit = () => page.button(page.row("friend", "aaaaaaaaaaaaaaaa"), "friendsVisit").disabled;
    // He climbs back out of his box at home: nobody to call back, but no
    // new visit before he is out (it would only say "already under way").
    await page.push({ visit: { away: null, guest: null, underWay: true } });
    const returning = { line: page.shown(page.$(".friends-visit")), visit: visit() };
    await page.push({ visit: { away: null, guest: null, underWay: false } });
    const seen = {
      returning,
      line: page.shown(page.$(".friends-visit")),
      visit: visit(),
    };
    // The switch writes the preference, like the others. Without "Accept
    // visits" he never goes on his own either: that switch waits.
    const control = page.switchOf("lanFriendsVisits");
    const spontaneous = page.switchOf("lanFriendsSpontaneous");
    control.element.click();
    await page.settle();
    seen.off = page.prefs().lanFriendsVisits;
    seen.spontaneousOff = spontaneous.element.getAttribute("aria-disabled");
    control.element.click();
    await page.settle();
    seen.on = page.prefs().lanFriendsVisits;
    seen.spontaneousOn = spontaneous.element.getAttribute("aria-disabled");
    spontaneous.element.click();
    await page.settle();
    seen.spontaneous = [page.prefs().lanFriendsSpontaneous, spontaneous.element.getAttribute("aria-checked")];
    spontaneous.element.click();
    await page.settle();
    seen.spontaneous.push(page.prefs().lanFriendsSpontaneous);
    return seen;
  });
  assert.deepEqual(over, {
    returning: { line: false, visit: true }, line: false, visit: false, off: false, on: true,
    spontaneousOff: "true", spontaneousOn: "false", spontaneous: [false, "false", true],
  });

  // Play ball: on a friend's row; while a game is on (with anyone), no other
  // game and no visit; a visit under way greys it too.
  const ball = await run(async () => {
    const bia = page.row("friend", "aaaaaaaaaaaaaaaa");
    const button = () => page.button(bia, "friendsBall");
    const visit = () => page.button(bia, "friendsVisit").disabled;
    await page.press(bia, "friendsBall");
    const seen = { ok: page.toasts.splice(0) };
    seen.failed = [];
    for (const message of ["playing", "inviting", "busy", "cannot", "offline"]) {
      page.results.ball = { status: "error", message };
      await page.press(bia, "friendsBall");
      seen.failed.push(...page.toasts.splice(0));
    }
    delete page.results.ball;
    await page.push({ rally: { friend: "Bia", n: 3 } });
    seen.playing = { ball: button().disabled, visit: visit() };
    await page.push({ rally: null });
    seen.after = { ball: button().disabled, visit: visit() };
    await page.push({ visit: { away: "Bia", guest: null, underWay: true } });
    seen.visiting = button().disabled;
    await page.push({ visit: { away: null, guest: null, underWay: false } });
    seen.actions = page.actions.splice(0);
    return seen;
  });
  assert.deepEqual(ball.ok, [], "the ball says it went: no toast");
  assert.deepEqual(ball.failed, [
    { text: "A ball game is already on.", error: true },
    { text: "Finish the invitation first.", error: true },
    { text: "A visit is already under way.", error: true },
    { text: "Your Clawd is busy right now. Try again in a moment.", error: true },
    { text: "That friend is offline right now.", error: true },
  ]);
  assert.deepEqual(ball.playing, { ball: true, visit: true });
  assert.deepEqual(ball.after, { ball: false, visit: false });
  assert.equal(ball.visiting, true);
  assert.deepEqual(ball.actions, Array(6).fill({ op: "ball", id: "aaaaaaaaaaaaaaaa" }));

  // The side of this screen a friend's is on: chosen in the row, asked of
  // main, patched in place; a failure puts the choice back.
  const sides = await run(async () => {
    const bia = page.row("friend", "aaaaaaaaaaaaaaaa");
    const caio = page.row("friend", "bbbbbbbbbbbbbbbb");
    const ze = page.row("friend", "cccccccccccccccc");
    const checked = (row) => page.$$('[role="radio"][aria-checked="true"]', row).map((node) => node.textContent);
    const seen = {};
    const renders = page.renders;
    await page.press(caio, "friendsSideRight");
    seen.caio = { checked: checked(caio), kept: page.row("friend", "bbbbbbbbbbbbbbbb") === caio, toasts: page.toasts.splice(0) };
    // By keyboard: from Left, the arrow moves to Either, and the keys stay there.
    const left = page.button(bia, "friendsSideLeft");
    left.focus();
    left.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    await page.settle();
    seen.bia = {
      checked: checked(bia),
      focused: document.activeElement === page.button(bia, "friendsSideEither"),
      tabStops: page.$$('[role="radio"]', bia).map((node) => node.tabIndex),
    };
    // Main says no: the choice goes back, and a toast says why.
    page.results["set-side"] = { status: "error", message: "unknown" };
    await page.press(ze, "friendsSideLeft");
    seen.failed = { checked: checked(ze), toasts: page.toasts.splice(0) };
    delete page.results["set-side"];
    // Set from elsewhere (main's snapshot changed): the row follows.
    await page.push({ friends: page.snapshot.friends.map((friend) => (friend.id === "cccccccccccccccc" ? { ...friend, side: "right" } : friend)) });
    seen.pushed = checked(ze);
    seen.renders = page.renders - renders;
    seen.actions = page.actions.splice(0);
    return seen;
  });
  assert.deepEqual(sides.caio, { checked: ["Right"], kept: true, toasts: [] }, "no toast: the choice says it");
  assert.deepEqual(sides.bia, { checked: ["Either"], focused: true, tabStops: [-1, 0, -1] });
  assert.deepEqual(sides.failed, { checked: ["Either"], toasts: [{ text: "That Clawd is no longer on the list.", error: true }] });
  assert.deepEqual(sides.pushed, ["Right"]);
  assert.equal(sides.renders, 0, "patched in place, never rebuilt");
  assert.deepEqual(sides.actions, [
    { op: "set-side", id: CAIO, side: "right" },
    { op: "set-side", id: BIA, side: null },
    { op: "set-side", id: ZE, side: "left" },
  ]);
  if (shots) {
    // The friends list, Bia back on the left and Caio on either side.
    await run(async (full) => {
      await page.push({ friends: full.friends });
      page.$(".friends-list").scrollIntoView({ block: "start" });
      await page.settle();
    }, FULL);
    await new Promise((resolve) => setTimeout(resolve, 200));
    fs.writeFileSync(path.join(shots, "friends-page-sides.png"), (await win.webContents.capturePage()).toPNG());
    await run(async () => { page.$("#content").scrollTop = 0; });
  }

  // Unblocking: asked of main, no box; the section goes when the list is empty.
  const unblock = await run(async () => {
    const row = page.row("blocked", "4444444444444444");
    const seen = { label: page.button(row, "friendsUnblock").getAttribute("aria-label") };
    page.results.unblock = { status: "error", message: "unknown" };
    await page.press(row, "friendsUnblock");
    seen.failed = page.toasts.splice(0);
    delete page.results.unblock;
    await page.press(row, "friendsUnblock");
    seen.toasts = page.toasts.splice(0);
    seen.actions = page.actions.splice(0);
    await page.push({ blocked: [{ id: "5555555555555555", name: "Eve" }, { id: "4444444444444444", name: "Spam Bot 3000" }] });
    seen.kept = page.row("blocked", "4444444444444444") === row;
    seen.names = page.names("blocked");
    await page.push({ blocked: [] });
    seen.shown = page.shown(page.$(".friends-blocked"));
    seen.sections = page.$$(".friends-body .section-title").filter((node) => page.shown(node)).map((node) => node.textContent);
    await page.push({ blocked: [{ id: "4444444444444444", name: "Spam Bot 3000" }] });
    seen.back = page.shown(page.$(".friends-blocked"));
    return seen;
  });
  assert.equal(unblock.label, "Unblock \u2068Spam Bot 3000\u2069");
  assert.equal(unblock.failed.length, 1);
  assert.equal(unblock.failed[0].error, true);
  assert.deepEqual(unblock.toasts, []);
  assert.deepEqual(unblock.actions, [{ op: "unblock", id: "4444444444444444" }, { op: "unblock", id: "4444444444444444" }]);
  assert.equal(unblock.kept, true, "rows are patched in place");
  assert.deepEqual(unblock.names, ["Eve", "Spam Bot 3000"]);
  assert.equal(unblock.shown, false, "no Blocked section while nobody is blocked");
  assert.deepEqual(unblock.sections, ["My Clawd", "Nearby", "Friends", "Connect by address"]);
  assert.equal(unblock.back, true);

  // Names from the network are text, never markup.
  const xss = await run(async (name) => {
    const snapshot = page.snapshot;
    await page.push({
      nearby: [...snapshot.nearby, { id: "3333333333333333", name }],
      friends: [...snapshot.friends, { id: "eeeeeeeeeeeeeeee", name, online: true, look: {} }],
      incoming: { inviteId: "ffffffffffffffff", name, code: "123456" },
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    return {
      nearby: page.$(".friends-nearby-row[data-id='3333333333333333'] .friends-row-name").textContent,
      friend: page.$(".friends-friend-row[data-id='eeeeeeeeeeeeeeee'] .friends-row-name").textContent,
      incoming: page.$(".friends-incoming .friends-card-title").textContent,
      planted: page.$$('img[src="x"]').length + page.$$("#content img").filter((img) => !img.closest(".wardrobe-doll")).length,
      pwned: window.__pwned === true,
    };
  }, XSS);
  assert.equal(xss.nearby, XSS);
  assert.equal(xss.friend, XSS);
  assert.ok(xss.incoming.startsWith(`\u2068${XSS.slice(0, 24)}\u2069 `), "as text, cut like any name");
  assert.deepEqual([xss.planted, xss.pwned], [0, false]);

  // Typing an address while the network and the pet keep changing.
  const address = await run(async () => {
    await page.push({ incoming: null });
    const input = page.$(".friends-address-input");
    page.type(input, "100.64.0.9");
    const renders = page.renders;
    await page.push({ friends: page.snapshot.friends.map((friend) => ({ ...friend, online: true })), addresses: ["192.168.0.12"], port: 23391 });
    page.controller.applyBulk({ x: 120, y: 340, positionSaved: true });
    await page.settle();
    const kept = {
      same: page.$(".friends-address-input") === input,
      value: input.value,
      focused: document.activeElement === input,
      renders: page.renders - renders,
      here: page.$(".friends-here").textContent,
    };
    page.results["invite-address"] = { status: "error", message: "bad-address" };
    input.form.requestSubmit();
    await page.settle();
    const bad = { value: input.value, toasts: page.toasts.splice(0) };
    page.results["invite-address"] = { status: "error", message: "ipv6" };
    input.form.requestSubmit();
    await page.settle();
    const ipv6 = page.toasts.splice(0);
    delete page.results["invite-address"];
    input.form.requestSubmit();
    await page.settle();
    return { kept, bad, ipv6, cleared: input.value, actions: page.actions.splice(0) };
  });
  assert.deepEqual(address.kept, { same: true, value: "100.64.0.9", focused: true, renders: 0, here: "This computer: 192.168.0.12:23391" });
  assert.equal(address.bad.value, "100.64.0.9");
  assert.equal(address.bad.toasts.length, 1);
  assert.equal(address.bad.toasts[0].error, true);
  assert.match(address.bad.toasts[0].text, /address/);
  assert.deepEqual(address.ipv6, [{ text: "Use the IPv4 address of the other computer.", error: true }]);
  assert.equal(address.cleared, "");
  assert.deepEqual(address.actions, [
    { op: "invite-address", address: "100.64.0.9" },
    { op: "invite-address", address: "100.64.0.9" },
    { op: "invite-address", address: "100.64.0.9" },
  ]);

  // The name other Clawds see: saved on Enter and on blur, through the command.
  const name = await run(async () => {
    const input = page.$(".friends-name-input");
    const before = { placeholder: input.placeholder, max: input.maxLength, value: input.value };
    page.type(input, "🦀".repeat(30));
    const crabs = { points: [...input.value].length, units: input.value.length };
    page.type(input, "a".repeat(30));
    const letters = input.value.length;
    page.type(input, "  Bo  linha ");
    await page.controller.applyCommand("setLanFriendsName", "Outro");
    await page.settle();
    const typing = { value: input.value, focused: document.activeElement === input, pref: page.prefs().lanFriendsName };
    page.enter(input);
    await page.settle();
    const entered = { pref: page.prefs().lanFriendsName, value: input.value };
    page.type(input, "Nina");
    page.blur(input);
    await page.settle();
    const blurred = { pref: page.prefs().lanFriendsName, value: input.value };

    // The command's reply first, the preference's broadcast later.
    page.held = [];
    page.type(input, "  Zé  da Silva ");
    page.enter(input);
    await page.settle();
    const replyFirst = { value: input.value, focused: document.activeElement === input, pref: page.prefs().lanFriendsName };
    page.release();
    await page.settle();
    replyFirst.after = input.value;
    // The broadcast first, the reply later.
    const command = window.settingsAPI.command;
    let answer;
    const gate = new Promise((resolve) => { answer = resolve; });
    window.settingsAPI.command = async (...args) => {
      const result = await command(...args);
      await gate;
      return result;
    };
    page.type(input, " Ana  Lu ");
    page.enter(input);
    await page.settle();
    const broadcastFirst = { value: input.value, pref: page.prefs().lanFriendsName };
    answer();
    await page.settle();
    broadcastFirst.after = input.value;
    window.settingsAPI.command = command;
    page.blur(input);
    await page.settle();

    await page.controller.applyCommand("setLanFriendsName", "");
    await page.settle();
    return { before, crabs, letters, typing, entered, blurred, replyFirst, broadcastFirst, outside: input.value };
  });
  assert.deepEqual(name.before, { placeholder: "Clawd", max: -1, value: "" }, "no cap in UTF-16 units");
  assert.deepEqual(name.crabs, { points: 24, units: 48 }, "24 emoji fit, as the name is cleaned");
  assert.equal(name.letters, 24);
  assert.deepEqual(name.typing, { value: "  Bo  linha ", focused: true, pref: "Outro" }, "a change from outside never overwrites typing");
  assert.deepEqual(name.entered, { pref: "Bo linha", value: "Bo linha" });
  assert.deepEqual(name.blurred, { pref: "Nina", value: "Nina" });
  assert.deepEqual(name.replyFirst, { value: "Zé da Silva", focused: true, pref: "Zé da Silva", after: "Zé da Silva" },
    "the reply's cleaned name, before the broadcast");
  assert.deepEqual(name.broadcastFirst, { value: " Ana  Lu ", pref: "Ana Lu", after: "Ana Lu" }, "typing kept until the reply");
  assert.equal(name.outside, "", "unfocused, it follows the preference");

  // A network that could not start says why instead of showing lists.
  const failing = await run(async () => {
    await page.push({ error: "no-port", enabled: false });
    const seen = {
      error: page.$(".friends-error").textContent,
      shown: page.shown(page.$(".friends-error")),
      lists: page.$$(".friends-nearby, .friends-list, .friends-blocked, .friends-address-section, .friends-invites").filter((node) => page.shown(node)).length,
      name: page.shown(page.$(".friends-name-input")),
    };
    await page.push({ error: null, enabled: true });
    seen.after = [page.shown(page.$(".friends-error")), page.shown(page.$(".friends-list"))];
    return seen;
  });
  assert.equal(failing.shown, true);
  assert.match(failing.error, /port/);
  assert.equal(failing.lists, 0);
  assert.equal(failing.name, true);
  assert.deepEqual(failing.after, [false, true]);

  // Turning it off hides everything but the switch; another language rebuilds.
  const last = await run(async () => {
    const renders = page.renders;
    page.switchOf("lanFriendsEnabled").element.click();
    await page.settle();
    const seen = { pref: page.prefs().lanFriendsEnabled, body: page.shown(page.$(".friends-body")), renders: page.renders - renders };
    await page.controller.applyUpdate("lang", "pt-BR");
    await page.settle();
    seen.title = page.$("#content h1").textContent;
    seen.rebuilt = page.renders - renders;
    seen.wardrobeCalls = page.wardrobeCalls;
    return seen;
  });
  assert.deepEqual(last, { pref: false, body: false, renders: 0, title: "Amigos", rebuilt: 1, wardrobeCalls: 1 });

  // The owner's language runs longer: still nothing cut at the small size.
  win.setContentSize(800, 640);
  const portuguese = await run(async (full) => {
    page.switchOf("lanFriendsEnabled").element.click();
    await page.settle();
    await page.push({ ...full, incoming: { inviteId: "dddddddddddddddd", name: "Nina", code: "482913" } });
    await Promise.all(page.$$("img").map((img) => img.decode().catch(() => {})));
    return {
      sections: page.$$(".friends-body .section-title").filter((node) => page.shown(node)).map((node) => node.textContent),
      incoming: page.$(".friends-incoming .friends-card-title").textContent,
      incomingButtons: page.$$("button", page.$(".friends-incoming")).map((node) => node.textContent),
      buttons: page.$$("button", page.row("friend", "aaaaaaaaaaaaaaaa")).map((node) => node.textContent),
      sides: page.$$(".friends-side-label").map((node) => node.textContent),
      levels: page.$$(".friends-level").map((node) => node.textContent),
      spontaneous: page.switchOf("lanFriendsSpontaneous").element.closest(".row").querySelector(".row-label").textContent,
    };
  }, FULL);
  assert.deepEqual(portuguese.sections, ["Meu Clawd", "Por perto", "Amigos", "Bloqueados", "Conectar por endereço"]);
  assert.equal(portuguese.incoming, "\u2068Nina\u2069 quer ser amigo do seu Clawd");
  assert.deepEqual(portuguese.incomingButtons, ["Aceitar", "Agora não", "Bloquear"]);
  assert.deepEqual(portuguese.buttons, ["Acenar", "Visitar", "Jogar bola", "Remover", "Bloquear", "Esquerda", "Tanto faz", "Direita"]);
  assert.deepEqual(portuguese.sides, ["Tela de \u2068Bia\u2069", "Tela de \u2068Caio & Cia\u2069", "Tela de \u2068Zé\u2069"]);
  assert.deepEqual(portuguese.levels, ["Amizade: Amigos", "Amizade: Colegas", "Amizade: Conhecidos"]);
  assert.equal(portuguese.spontaneous, "Visitar amigos por conta própria");
  const fits = await run(measure);
  assert.ok(fits.sideways <= 1, `pt-BR scrolls sideways by ${fits.sideways}`);
  assert.deepEqual([fits.clipped, fits.outside], [[], []], "pt-BR at 800x640");
  if (shots) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    fs.writeFileSync(path.join(shots, "friends-page-800x640-pt-BR.png"), (await win.webContents.capturePage()).toPNG());
    await run(async () => {
      page.$(".friends-list").scrollIntoView({ block: "start" });
      await page.settle();
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    fs.writeFileSync(path.join(shots, "friends-page-800x640-pt-BR-sides.png"), (await win.webContents.capturePage()).toPNG());
  }
}

main().then(() => app.exit(0), (error) => {
  console.error(error && error.stack || error);
  app.exit(1);
});
