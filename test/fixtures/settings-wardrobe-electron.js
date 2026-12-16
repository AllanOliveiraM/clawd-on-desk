"use strict";

// Settings → Wardrobe in a real page: the real tab script, styles, strings,
// shared controls, commands and preference file; only the shell is a stub.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow } = require("electron");

const SRC = path.resolve(__dirname, "../../src");
const profile = process.env.CLAWD_WARDROBE_PROFILE;
const html = `<!doctype html><html><head><meta charset="utf-8"><base href="${pathToFileURL(SRC)}/">
<link rel="stylesheet" href="settings.css"></head>
<body><div class="app"><aside class="sidebar"></aside><main id="content" class="content"></main></div></body></html>`;

// Runs inside the page.
async function setup(SRC_DIR, prefsPath) {
  const need = (file) => require(`${SRC_DIR}/${file}`);
  const { listWardrobe } = need("pet-wardrobe");
  const controller = need("settings-controller").createSettingsController({ prefsPath });
  for (const file of ["settings-size-slider", "settings-i18n", "settings-ui-core", "settings-doll", "settings-tab-wardrobe"]) need(file);
  const page = { toasts: [], renders: 0, controller, memories: { days: 43, tasks: 64, pets: 9, throws: 0, gifts: 0 } };
  window.page = page;
  window.settingsAPI = {
    getWardrobe: async () => listWardrobe(),
    getCompanionMood: async () => ({ status: "ok", snapshot: { memories: page.memories } }),
    command: (name, payload) => controller.applyCommand(name, payload),
  };
  const core = globalThis.ClawdSettingsCore;
  core.state.snapshot = controller.getSnapshot();
  core.ops.showToast = (text) => page.toasts.push(text);
  globalThis.ClawdSettingsTabWardrobe.init(core);
  const tab = core.tabs.wardrobe;
  page.tab = tab;
  page.settle = async () => {
    for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 15));
  };
  page.render = async () => {
    page.renders += 1;
    const content = document.getElementById("content");
    content.replaceChildren();
    tab.render(content);
    await page.settle();
  };
  controller.subscribe(({ changes, snapshot }) => {
    core.state.snapshot = snapshot;
    if (!tab.patchInPlace(changes)) void page.render();
  });
  page.$ = (selector) => document.querySelector(selector);
  page.$$ = (selector) => [...document.querySelectorAll(selector)];
  page.click = async (selector) => {
    const node = page.$(selector);
    if (!node) throw new Error(`nothing at ${selector}`);
    node.click();
    await page.settle();
  };
  page.button = (key) => {
    const label = core.helpers.t(key);
    const button = page.$$("button").find((node) => node.textContent === label);
    if (!button) throw new Error(`no button "${label}"`);
    button.click();
    return page.settle();
  };
  page.slot = (index) => page.click(`.wardrobe-slot:nth-child(${index})`);
  page.look = () => need("pet-wardrobe").getLook(controller.getSnapshot(), "clawd");
  // What the big Clawd is painted with right now.
  page.painted = () => page.$$(".wardrobe-stage-doll img").filter((img) => !img.hidden)
    .map((img) => img.getAttribute("src").split("/").pop().replace(".svg", ""));
  await page.render();
}

async function main() {
  assert.ok(profile && path.isAbsolute(profile), "the test runner must supply an isolated profile");
  app.setPath("userData", profile);
  await app.whenReady();
  const file = path.join(profile, "wardrobe.html");
  const prefsPath = path.join(profile, "prefs.json");
  fs.writeFileSync(file, html);
  fs.writeFileSync(prefsPath, JSON.stringify({ version: require("../../src/prefs").CURRENT_VERSION, companionEnabled: true }));
  const win = new BrowserWindow({
    show: false, width: 1040, height: 860, useContentSize: true,
    webPreferences: { nodeIntegration: true, contextIsolation: false, offscreen: true, backgroundThrottling: false },
  });
  await win.loadFile(file);
  const run = (fn, ...args) => win.webContents.executeJavaScript(`(${fn})(${args.map((arg) => JSON.stringify(arg)).join(",")})`);
  await run(setup, SRC, prefsPath);

  // Every category: all drawings load, every tile keeps its text inside.
  for (const size of [[1040, 860], [800, 640]]) {
    win.setContentSize(...size);
    for (let slot = 1; slot <= 6; slot++) {
      const seen = await run(async (index) => {
        await page.slot(index);
        const pictures = page.$$(".wardrobe-grid img").filter((img) => !img.hidden);
        await Promise.all(pictures.map((img) => img.decode().catch(() => {})));
        const content = page.$("#content");
        return {
          tiles: page.$$(".wardrobe-tile").length,
          broken: pictures.filter((img) => !img.naturalWidth).map((img) => img.src),
          spilling: page.$$(".wardrobe-tile").filter((tile) => tile.scrollWidth > tile.clientWidth + 1).map((tile) => tile.dataset.piece),
          sideways: content.scrollWidth - content.clientWidth,
        };
      }, slot);
      assert.ok(seen.tiles > 1, `slot ${slot} is empty`);
      assert.deepEqual([seen.broken, seen.spilling], [[], []], `slot ${slot} at ${size}`);
      assert.ok(seen.sideways <= 1, `slot ${slot} at ${size} scrolls sideways by ${seen.sideways}`);
    }
  }
  win.setContentSize(1040, 860);

  // Putting on, trying on, taking off.
  const dressed = await run(async () => {
    await page.slot(2);
    await page.click('[data-piece="sunglasses"]');
    const worn = [page.look(), page.painted(), page.$('[data-piece="sunglasses"]').getAttribute("aria-pressed")];
    page.$('[data-piece="eye-patch"]').dispatchEvent(new MouseEvent("mouseenter"));
    const trying = [page.look(), page.painted()];
    page.$('[data-piece="eye-patch"]').dispatchEvent(new MouseEvent("mouseleave"));
    const after = page.painted();
    await page.click('[data-piece="sunglasses"]');
    return { worn, trying, after, off: [page.look(), page.painted()] };
  });
  assert.deepEqual(dressed.worn, [{ eyes: "sunglasses" }, ["clawd-static-base", "sunglasses"], "true"]);
  assert.deepEqual(dressed.trying, [{ eyes: "sunglasses" }, ["clawd-static-base", "eye-patch"]], "trying on saves nothing");
  assert.deepEqual(dressed.after, ["clawd-static-base", "sunglasses"]);
  assert.deepEqual(dressed.off, [{}, ["clawd-static-base"]]);

  // A piece still to be earned says what it takes, and opens when it is his.
  const locked = await run(async () => {
    await page.slot(4);
    const tile = page.$('[data-piece="hero-cape"]');
    await page.click('[data-piece="hero-cape"]');
    const before = { look: page.look(), toasts: page.toasts.slice(), locked: tile.classList.contains("locked"), note: tile.querySelector(".wardrobe-tile-note").textContent };
    page.tab.applyCompanionMood({ memories: { ...page.memories, tasks: 499 } });
    const counted = tile.querySelector(".wardrobe-tile-note").textContent;
    await page.controller.applyCommand("earnPetPieces", { ids: ["hero-cape"] });
    await page.settle();
    const open = !tile.classList.contains("locked");
    await page.click('[data-piece="hero-cape"]');
    return { before, counted, open, look: page.look(), sameTile: tile.isConnected };
  });
  assert.deepEqual(locked.before.look, {});
  assert.equal(locked.before.locked, true);
  assert.match(locked.before.note, /64\/500/);
  assert.equal(locked.before.toasts.length, 1);
  assert.match(locked.counted, /499\/500/);
  assert.deepEqual([locked.open, locked.look, locked.sameTile], [true, { back: "hero-cape" }, true]);

  // He walks around while the user types a name: the page must not move.
  const typed = await run(async () => {
    const input = page.$(".wardrobe-save-name");
    input.value = "Super";
    const renders = page.renders;
    page.controller.applyBulk({ x: 120, y: 340, positionSaved: true });
    await page.settle();
    const kept = { same: input.isConnected, value: page.$(".wardrobe-save-name").value, renders: page.renders - renders };
    input.form.requestSubmit();
    await page.settle();
    return { kept, names: page.$$(".wardrobe-look .wardrobe-tile-name").map((node) => node.textContent), cleared: input.value };
  });
  assert.deepEqual(typed.kept, { same: true, value: "Super", renders: 0 });
  assert.deepEqual([typed.names, typed.cleared], [["Super"], ""]);

  // Undress, wear the saved look again, delete it.
  const looks = await run(async () => {
    await page.button("wardrobeUndress");
    const bare = page.look();
    await page.click(".wardrobe-look-wear");
    const again = page.look();
    await page.click(".wardrobe-look-remove");
    return { bare, again, left: page.$$(".wardrobe-look").length };
  });
  assert.deepEqual(looks, { bare: {}, again: { back: "hero-cape" }, left: 0 });

  const surprises = await run(async () => {
    const seen = [];
    for (let i = 0; i < 25; i++) {
      await page.button("wardrobeSurprise");
      seen.push(page.look());
    }
    return seen;
  });
  assert.ok(surprises.every((look) => Object.keys(look).length > 0), "never nothing at all");
  assert.ok(new Set(surprises.map((look) => JSON.stringify(look))).size > 5, "surprises should vary");
  for (const look of surprises) assert.ok(!["crown", "balloon", "angel-wings"].includes(look.head) && !["balloon", "angel-wings"].includes(look.back));

  const other = await run(async () => {
    page.controller.hydrate({ theme: "calico" });
    await page.settle();
    return { tiles: page.$$(".wardrobe-tile").length, notice: !!page.$(".wardrobe-other") };
  });
  assert.deepEqual(other, { tiles: 0, notice: true });
}

main().then(() => app.exit(0), (error) => {
  console.error(error && error.stack || error);
  app.exit(1);
});
