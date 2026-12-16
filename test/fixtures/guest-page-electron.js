"use strict";

// The guest page (src/guest.html) in a real Electron window, with its own
// preload, driven over the guest:* channels the way the guest window drives
// it: the real Clawd theme, its attachments and five real pieces. Every check
// is made in page pixels; exits 0 when all of them pass.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow, net, protocol } = require("electron");

const ROOT = path.resolve(__dirname, "..", "..");
const SRC = path.join(ROOT, "src");
const themeLoader = require(path.join(SRC, "theme-loader"));
const { buildPetAccessorySlotsCandidate, resolvePetTintPayload } = require(path.join(SRC, "pet-customization-catalog"));
const { getAssetRectScreen } = require(path.join(SRC, "hit-geometry"));

const SCALE = Number(process.env.CLAWD_GUEST_SCALE) || 1;
const SCRATCH = process.env.CLAWD_GUEST_SCRATCH;
// CLAWD_GUEST_SHOTS=<folder> also saves what the page looks like.
const SHOTS = process.env.CLAWD_GUEST_SHOTS || "";
const SIZE = 200;
const SLOTS = ["back", "neck", "eyes", "head", "mouth"];
const LOOK = { head: "top-hat", mouth: "cigarette", eyes: "sunglasses", neck: "scarf", back: "angel-wings" };

themeLoader.init(SRC);
const theme = themeLoader.loadTheme("clawd", { strict: true });
const svgUrl = (file) => pathToFileURL(path.join(ROOT, "assets", "svg", file)).href;
const pieceUrl = (file) => pathToFileURL(path.join(ROOT, "assets", "accessories", file)).href;

// What main sends for a look: each slot's payload with its file URL, and the
// theme's attachments for that slot.
function dress(look) {
  const { payloads } = buildPetAccessorySlotsCandidate({ headId: look.head, mouthId: look.mouth, wearables: look }, theme);
  const attachments = {
    head: theme.customization.accessories,
    mouth: theme.customization.mouthAccessories,
    ...theme.customization.wearables,
  };
  return Object.fromEntries(SLOTS.map((slot) => {
    const payload = payloads[slot];
    if (payload.id === "none") return [slot, null];
    return [slot, { payload: { ...payload, assetUrl: pieceUrl(payload.assetFile) }, attachments: attachments[slot] }];
  }));
}

// The <object>'s box for a file, in fractions of the window, as the pet's own
// window places it.
function rectFor(file) {
  const rect = getAssetRectScreen(theme, { x: 0, y: 0, width: SIZE, height: SIZE }, "idle", file);
  return { left: rect.x / SIZE, top: rect.y / SIZE, width: rect.w / SIZE, height: rect.h / SIZE };
}

async function until(check, what, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Reads until `ok` holds: what the page does after a guest:* message.
async function eventually(read, ok, what, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(value)}`);
    await sleep(20);
  }
}
const near = (a, b) => !!a && !!b && Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1;
const fmt = (point) => (point ? `${point.x.toFixed(2)},${point.y.toFixed(2)}` : "nowhere");

// ---- runs inside the page ----

function installProbe() {
  const stage = document.getElementById("guest-stage");
  const frames = (count = 1) => new Promise((resolve) => {
    let left = count;
    const step = () => (--left <= 0 ? resolve() : requestAnimationFrame(step));
    requestAnimationFrame(step);
  });
  const shown = (el) => {
    if (!el || !el.isConnected) return false;
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    return style.display !== "none" && style.visibility === "visible" && Number(style.opacity) > 0
      && box.width > 0 && box.height > 0;
  };
  const bodies = () => [...stage.querySelectorAll("object")].filter(shown);
  const body = () => {
    const list = bodies();
    return list.length === 1 ? list[0] : null;
  };
  const piece = (slot) => stage.querySelector(`[data-slot="${slot}"]`);
  const center = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  const fileOf = (el) => String(el.data || "").replace(/[?#].*$/, "").replace(/^.*\//, "");
  window.probe = { stage, frames, shown, bodies, body, piece, center, fileOf };
}

// Freezes the body's animations, then says where each piece is, where
// computeDynamicAccessoryLayout puts it with the follow target's matrix, and,
// for pieces on #torso, where the torso as drawn says it belongs.
async function measure({ slots, visual }) {
  const { stage, frames, shown, body, piece, center } = window.probe;
  const media = body();
  if (!media) return { error: `${window.probe.bodies().length} bodies shown` };
  const doc = media.contentDocument;
  for (const animation of doc.getAnimations()) animation.pause();
  await frames(3);
  const width = stage.clientWidth;
  const height = stage.clientHeight;
  const offset = { x: visual.rect.left * width, y: visual.rect.top * height };
  const out = { width, height, dpr: window.devicePixelRatio, body: center(media.getBoundingClientRect()), slots: {} };
  for (const slot of Object.keys(slots)) {
    const entry = slots[slot];
    const el = piece(slot);
    const seen = { shown: shown(el), actual: shown(el) ? center(el.getBoundingClientRect()) : null, expected: null, torso: null };
    out.slots[slot] = seen;
    if (!entry) continue;
    const descriptor = window.petAccessoryDescriptor.resolveAccessoryDescriptor({
      attachments: entry.attachments, itemId: entry.payload.id, file: visual.file,
    });
    const follow = descriptor && descriptor.visibility !== "hidden" ? descriptor.followTarget : null;
    const target = follow && doc.getElementById(follow.id);
    if (!target) continue;
    const at = (frame) => {
      const layout = window.petAccessoryLayout.computeDynamicAccessoryLayout({
        mediaOffset: offset,
        matrix: target.getCTM(),
        frame,
        accessory: entry.payload,
        normalizeReflection: follow.normalizeReflection,
        stageSize: { width, height },
      });
      return layout && center(layout.bounds);
    };
    let frame = follow.frame;
    if (slot === "eyes") {
      // Glasses go where his eyes look, as on the pet.
      seen.still = at(frame);
      const eyes = window.petAccessoryGaze.findEyes(doc);
      const moved = window.petAccessoryGaze.gazeOffset(eyes, frame, {
        bodyMatrix: target.getCTM(),
        leftMatrix: eyes.left.element.getCTM(),
        rightMatrix: eyes.right.element.getCTM(),
      });
      frame = { ...frame, cx: frame.cx + moved.x, baseY: frame.baseY + moved.y };
    }
    seen.expected = at(frame);
    if (follow.id === "torso" && slot !== "eyes") {
      const box = target.getBBox();
      const drawn = target.getBoundingClientRect();
      const pieceHeight = (frame.width * entry.payload.widthScale) / entry.payload.aspect;
      const local = { x: frame.cx, y: frame.baseY + entry.payload.offsetY - pieceHeight / 2 };
      seen.torso = {
        x: offset.x + drawn.left + ((local.x - box.x) * drawn.width) / box.width,
        y: offset.y + drawn.top + ((local.y - box.y) * drawn.height) / box.height,
      };
    }
  }
  return out;
}

// Each frame: the bodies on screen, and where the cigarette is.
function startSampler() {
  const log = [];
  const mouth = [];
  window.probe.log = log;
  window.probe.mouth = mouth;
  window.probe.sampling = true;
  const step = () => {
    if (!window.probe.sampling) return;
    const piece = window.probe.piece("mouth");
    mouth.push(window.probe.shown(piece) ? window.probe.center(piece.getBoundingClientRect()).x : null);
    log.push(window.probe.bodies().map((el) => {
      let loaded = false;
      try {
        const doc = el.contentDocument;
        loaded = !!doc && doc.readyState === "complete" && !!doc.querySelector("svg *");
      } catch {}
      return { file: window.probe.fileOf(el), loaded };
    }));
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function stopSampler() {
  window.probe.sampling = false;
  return { log: window.probe.log, mouth: window.probe.mouth, objects: window.probe.stage.querySelectorAll("object").length };
}

// ---- main process ----

// Art served late on purpose, so that a swap spans several frames: a file
// under <scratch>/slow/<ms>/ arrives <ms> later.
function slowUrl(ms, file) {
  const dir = path.join(SCRATCH, "slow", String(ms));
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, "assets", "svg", file), path.join(dir, file));
  return pathToFileURL(path.join(dir, file)).href;
}

async function main() {
  await app.whenReady();
  protocol.handle("file", async (request) => {
    const late = /\/slow\/(\d+)\//.exec(new URL(request.url).pathname);
    if (late) await sleep(Number(late[1]));
    return net.fetch(request, { bypassCustomProtocolHandlers: true });
  });
  const win = new BrowserWindow({
    show: false,
    width: SIZE,
    height: SIZE,
    useContentSize: true,
    transparent: true,
    frame: false,
    webPreferences: {
      preload: path.join(SRC, "preload-guest.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Offscreen rendering keeps painting, and so animation frames, at full
      // rate in a window nobody sees.
      offscreen: true,
      backgroundThrottling: false,
    },
  });
  const sent = [];
  win.webContents.on("ipc-message", (_event, channel, ...args) => sent.push({ channel, args }));
  const run = (fn, ...args) => win.webContents.executeJavaScript(`(${fn})(${args.map((arg) => JSON.stringify(arg)).join(",")})`);
  const shownSeq = (seq) => sent.some((entry) => entry.channel === "guest:shown" && entry.args[0] && entry.args[0].seq === seq);
  let seq = 0;
  const visualFor = (file, { mirror = false, url = svgUrl(file), body } = {}) => ({
    seq: ++seq, url, file, rect: rectFor(file), mirror, ...(body !== undefined ? { body } : {}),
  });
  const shot = async (name) => {
    if (SHOTS) fs.writeFileSync(path.join(SHOTS, `guest-${name}-${SCALE}x.png`), (await win.webContents.capturePage()).toPNG());
  };
  const show = async (file, options) => {
    const visual = visualFor(file, options);
    win.webContents.send("guest:show", visual);
    await until(() => shownSeq(visual.seq), `guest:shown ${visual.seq} (${file})`);
    return visual;
  };

  await win.loadFile(path.join(SRC, "guest.html"));
  await until(() => sent.some((entry) => entry.channel === "guest:ready"), "guest:ready");
  await run(installProbe);

  // The page reaches main only through the guest channels: no require, no
  // other channel, and what it sends is checked before it leaves.
  const isolation = await run(() => ({
    require: typeof require,
    process: typeof process,
    module: typeof module,
    electronAPI: typeof window.electronAPI,
    ipcRenderer: typeof window.ipcRenderer,
    api: Object.keys(window.guest).sort(),
    csp: (document.querySelector('meta[http-equiv="Content-Security-Policy"]') || {}).content || "",
  }));
  assert.deepEqual(isolation, {
    require: "undefined",
    process: "undefined",
    module: "undefined",
    electronAPI: "undefined",
    ipcRenderer: "undefined",
    api: ["click", "menu", "onBehind", "onRotation", "onShow", "onWear", "pointer", "ready", "shown"],
    csp: isolation.csp,
  });
  assert.match(isolation.csp, /default-src 'none'/);
  assert.equal(sent.filter((entry) => entry.channel === "guest:ready").length, 1, "ready once");
  sent.length = 0;
  await run(() => {
    window.guest.click("up");
    window.guest.click({ side: "left" });
    window.guest.click("left");
    window.guest.shown("1");
    window.guest.shown(-1);
    window.guest.shown(7);
    window.guest.pointer("yes");
    window.guest.pointer({ onBody: true });
    window.guest.pointer(true);
    window.guest.menu("anything");
  });
  await until(() => sent.some((entry) => entry.channel === "guest:menu"), "guest:menu");
  assert.deepEqual(sent, [
    { channel: "guest:click", args: [{ side: "left" }] },
    { channel: "guest:shown", args: [{ seq: 7 }] },
    { channel: "guest:pointer", args: [{ onBody: true }] },
    { channel: "guest:menu", args: [] },
  ]);

  // Dressed in five pieces, each one sits where the pet's own layout puts it
  // on #torso, and where the torso as drawn says it belongs.
  const slots = dress(LOOK);
  win.webContents.send("guest:wear", slots);
  const idle = await show("clawd-idle-follow.svg");
  const straight = await run(measure, { slots, visual: idle });
  await shot("dressed");
  assert.equal(straight.error, undefined, straight.error);
  assert.ok(Math.abs(straight.dpr - SCALE) < 0.01, `devicePixelRatio ${straight.dpr}`);
  for (const slot of SLOTS) {
    const seen = straight.slots[slot];
    assert.ok(seen.shown, `${slot} is worn`);
    assert.ok(near(seen.actual, seen.expected), `${slot} at ${fmt(seen.actual)}, the layout says ${fmt(seen.expected)}`);
    if (slot !== "eyes") assert.ok(near(seen.actual, seen.torso), `${slot} at ${fmt(seen.actual)}, the torso says ${fmt(seen.torso)}`);
  }

  // Facing left, the whole stage is mirrored with the clothes on it.
  const facingLeft = await show("clawd-idle-follow.svg", { mirror: true });
  const mirrored = await run(measure, { slots, visual: facingLeft });
  await shot("facing-left");
  assert.equal(mirrored.error, undefined, mirrored.error);
  const flip = (point) => point && { x: mirrored.width - point.x, y: point.y };
  for (const slot of SLOTS) {
    const seen = mirrored.slots[slot];
    assert.ok(seen.shown, `${slot} is worn facing left`);
    assert.ok(near(seen.actual, flip(seen.expected)), `${slot} facing left at ${fmt(seen.actual)}, the layout says ${fmt(flip(seen.expected))}`);
    if (slot !== "eyes") assert.ok(near(seen.actual, flip(seen.torso)), `${slot} facing left at ${fmt(seen.actual)}, the torso says ${fmt(flip(seen.torso))}`);
  }
  assert.ok(straight.slots.mouth.actual.x > straight.slots.neck.actual.x + 5, "facing right, the cigarette is on his right");
  assert.ok(mirrored.slots.mouth.actual.x < mirrored.slots.neck.actual.x - 5, "facing left, it is on his left");

  // A new animation never leaves an empty frame: the new <object> takes the
  // old one's place only once it has loaded, and he turns round with it, not
  // before.
  await run(startSampler);
  await show("clawd-react-left.svg", { url: slowUrl(200, "clawd-react-left.svg") });
  await sleep(100);
  const swap = await run(stopSampler);
  assert.ok(swap.log.length >= 10, `only ${swap.log.length} frames sampled`);
  assert.ok(swap.log.some((frame) => frame.some((entry) => entry.file === "clawd-idle-follow.svg")), "the old animation stays on while the new one loads");
  swap.log.forEach((frame, index) => {
    assert.ok(frame.some((entry) => entry.loaded), `frame ${index} of the swap shows no loaded body: ${JSON.stringify(frame)}`);
    if (frame.length === 1 && frame[0].file === "clawd-idle-follow.svg") {
      assert.ok(Math.abs(swap.mouth[index] - mirrored.slots.mouth.actual.x) < 1, `frame ${index}: he turned round before the new animation loaded`);
    }
  });
  assert.deepEqual(swap.log.at(-1), [{ file: "clawd-react-left.svg", loaded: true }]);
  assert.equal(swap.objects, 1, "the old <object> is gone");

  // A second show before the first has loaded wins: the first is never seen
  // and never reported.
  await run(startSampler);
  // The first would arrive long before the second.
  const lost = visualFor("clawd-idle-follow.svg", { url: slowUrl(20, "clawd-idle-follow.svg") });
  const won = visualFor("clawd-react-right.svg", { url: slowUrl(200, "clawd-react-right.svg") });
  win.webContents.send("guest:show", lost);
  win.webContents.send("guest:show", won);
  await until(() => shownSeq(won.seq), "the second show");
  await sleep(300);
  const race = await run(stopSampler);
  assert.equal(shownSeq(lost.seq), false, "the overtaken show is not reported");
  race.log.forEach((frame, index) => {
    assert.ok(frame.some((entry) => entry.loaded), `frame ${index} of the race shows no loaded body`);
    for (const entry of frame) assert.notEqual(entry.file, "clawd-idle-follow.svg", `frame ${index} shows the overtaken animation`);
  });
  assert.deepEqual(race.log.at(-1), [{ file: "clawd-react-right.svg", loaded: true }]);
  assert.equal(race.objects, 1);

  // `hidden` takes a piece off for that file only.
  const asleep = await run(measure, { slots, visual: await show("clawd-sleeping.svg") });
  assert.equal(asleep.error, undefined, asleep.error);
  await shot("asleep");
  for (const slot of ["eyes", "neck", "mouth"]) assert.equal(asleep.slots[slot].shown, false, `${slot} is off while he sleeps`);
  for (const slot of ["head", "back"]) {
    const seen = asleep.slots[slot];
    assert.ok(near(seen.actual, seen.expected), `${slot} asleep at ${fmt(seen.actual)}, the layout says ${fmt(seen.expected)}`);
  }
  const away = await run(measure, { slots, visual: await show("clawd-alive-box-away.svg") });
  assert.equal(away.error, undefined, away.error);
  for (const slot of SLOTS) assert.equal(away.slots[slot].shown, false, `${slot} is off while he is in the box`);

  // A torso scaled to nothing takes the clothes with it: no full-size piece
  // over an empty box.
  const art = path.join(SCRATCH, "art");
  fs.mkdirSync(art, { recursive: true });
  const flatFile = path.join(art, "clawd-idle-follow.svg");
  const source = fs.readFileSync(path.join(ROOT, "assets", "svg", "clawd-idle-follow.svg"), "utf8");
  assert.ok(source.includes('<rect id="torso"'));
  fs.writeFileSync(flatFile, source.replace('<rect id="torso"', '<rect id="torso" transform="scale(0)"'));
  const flat = await run(measure, { slots, visual: await show("clawd-idle-follow.svg", { url: pathToFileURL(flatFile).href }) });
  assert.equal(flat.error, undefined, flat.error);
  for (const slot of SLOTS) assert.equal(flat.slots[slot].shown, false, `${slot} goes with a torso scaled to nothing`);

  // Glasses follow his eyes when they look away from the middle of his face.
  const lookingFile = path.join(art, "looking", "clawd-idle-follow.svg");
  fs.mkdirSync(path.dirname(lookingFile), { recursive: true });
  assert.ok(source.includes('<g id="eyes-js" fill="#000000">'));
  fs.writeFileSync(lookingFile, source.replace('<g id="eyes-js" fill="#000000">', '<g id="eyes-js" fill="#000000" transform="translate(2 1)">'));
  const looking = await run(measure, { slots, visual: await show("clawd-idle-follow.svg", { url: pathToFileURL(lookingFile).href }) });
  assert.equal(looking.error, undefined, looking.error);
  const glasses = looking.slots.eyes;
  assert.ok(near(glasses.actual, glasses.expected), `glasses at ${fmt(glasses.actual)}, his eyes say ${fmt(glasses.expected)}`);
  assert.ok(glasses.actual.x - glasses.still.x > 4 && glasses.actual.y - glasses.still.y > 1,
    `glasses at ${fmt(glasses.actual)} did not move with his eyes from ${fmt(glasses.still)}`);

  // A piece this version does not have (Review Focus 4): he comes without it,
  // and nothing waits for it.
  const broken = dress(LOOK);
  broken.head = {
    payload: { ...broken.head.payload, id: "space-helmet", assetFile: "space-helmet.svg", assetUrl: pieceUrl("space-helmet.svg") },
    attachments: broken.head.attachments,
  };
  broken.mouth = { payload: { ...broken.mouth.payload, id: "pipe", assetFile: null, assetUrl: null }, attachments: broken.mouth.attachments };
  win.webContents.send("guest:wear", broken);
  const asked = Date.now();
  const bare = await show("clawd-idle-follow.svg");
  assert.ok(Date.now() - asked < 2000, `a missing piece held the show up for ${Date.now() - asked} ms`);
  const partly = await run(measure, { slots: broken, visual: bare });
  assert.equal(partly.error, undefined, partly.error);
  for (const slot of ["head", "mouth"]) assert.equal(partly.slots[slot].shown, false, `the missing ${slot} piece stays off`);
  for (const slot of ["back", "neck", "eyes"]) {
    const seen = partly.slots[slot];
    assert.ok(near(seen.actual, seen.expected), `${slot} without the missing pieces at ${fmt(seen.actual)}, the layout says ${fmt(seen.expected)}`);
  }

  // His body color: the filter main took from our own catalogue for his tint
  // id goes on his body only, as on the pet and in the Friends tab, stays on
  // through new animations and comes off with a look without it. A filter
  // made of anything but the catalogue's own functions is never applied.
  const gold = resolvePetTintPayload("gold", theme);
  assert.ok(gold.id === "gold" && gold.filter, "the clawd theme takes a tint");
  const filters = () => run(() => ({
    bodies: [...window.probe.stage.querySelectorAll("object")].map((el) => getComputedStyle(el).filter),
    pieces: ["back", "neck", "eyes", "head", "mouth"].map((slot) => getComputedStyle(window.probe.piece(slot)).filter),
  }));
  const bodiesAre = (filter) => (seen) => seen.bodies.length === 1 && seen.bodies[0] === filter;
  win.webContents.send("guest:wear", { ...slots, tint: gold });
  await show("clawd-idle-follow.svg");
  const tinted = await eventually(filters, bodiesAre(gold.filter), "the gold body");
  assert.deepEqual(tinted.pieces, ["none", "none", "none", "none", "none"], "the clothes keep their own colors");
  await shot("tinted");
  await show("clawd-react-left.svg");
  await eventually(filters, bodiesAre(gold.filter), "the gold body in a new animation");
  win.webContents.send("guest:wear", slots);
  await eventually(filters, bodiesAre("none"), "his own color again");
  for (const filter of ["url(#x)", "blur(4px)", "hue-rotate(90deg) url(x)", "var(--tint)", "hue-rotate(90deg);color:red", 7]) {
    win.webContents.send("guest:wear", { ...slots, tint: gold });
    await eventually(filters, bodiesAre(gold.filter), "gold again");
    win.webContents.send("guest:wear", { ...slots, tint: { id: "gold", filter } });
    await eventually(filters, bodiesAre("none"), `no filter for ${JSON.stringify(filter)}`);
  }
  await show("clawd-idle-follow.svg");

  // Rotation turns the whole stage about the window's middle, clothes and all.
  win.webContents.send("guest:wear", slots);
  const upright = await show("clawd-idle-follow.svg");
  const before = await run(measure, { slots, visual: upright });
  assert.equal(before.error, undefined, before.error);
  win.webContents.send("guest:rotation", 90);
  await run(() => window.probe.frames(3));
  await shot("turned");
  const turned = await run(() => Object.fromEntries(["body", "head", "neck"].map((name) => {
    const el = name === "body" ? window.probe.body() : window.probe.piece(name);
    return [name, el && window.probe.center(el.getBoundingClientRect())];
  })));
  const middle = { x: before.width / 2, y: before.height / 2 };
  const quarter = (point) => ({ x: middle.x - (point.y - middle.y), y: middle.y + (point.x - middle.x) });
  assert.ok(near(turned.body, quarter(before.body)), `body turned to ${fmt(turned.body)}, expected ${fmt(quarter(before.body))}`);
  for (const slot of ["head", "neck"]) {
    const expected = quarter(before.slots[slot].actual);
    assert.ok(near(turned[slot], expected), `${slot} turned to ${fmt(turned[slot])}, expected ${fmt(expected)}`);
  }
  win.webContents.send("guest:rotation", 0);
  await run(() => window.probe.frames(3));
  const back = await run(() => window.probe.center(window.probe.piece("head").getBoundingClientRect()));
  assert.ok(near(back, before.slots.head.actual), "rotation 0 stands him up again");

  // A click says which side was clicked; a right click asks for the menu
  // instead of Chromium's own; a file dropped on him is not opened.
  sent.length = 0;
  const prevented = await run(() => {
    const fire = (type, clientX, button) => document.body.dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, clientX, clientY: 100, button,
    }));
    fire("click", 20, 0);
    fire("click", 180, 0);
    const drop = (type) => !document.body.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true }));
    return { menu: !fire("contextmenu", 100, 2), dragover: drop("dragover"), drop: drop("drop") };
  });
  await until(() => sent.some((entry) => entry.channel === "guest:menu"), "guest:menu from a right click");
  assert.deepEqual(prevented, { menu: true, dragover: true, drop: true }, "no default menu, and a dropped file opens nothing");
  assert.deepEqual(sent, [
    { channel: "guest:click", args: [{ side: "left" }] },
    { channel: "guest:click", args: [{ side: "right" }] },
    { channel: "guest:menu", args: [] },
  ]);

  // With his body known, only his body counts: the page says when the
  // pointer is on him (main then lets the window take the mouse), and a click
  // or a right click anywhere else in the window is nobody's.
  await show("clawd-idle-follow.svg", { body: { left: 0.25, top: 0.6, right: 0.75, bottom: 0.95 } });
  sent.length = 0;
  const pointed = await run(() => {
    const fire = (type, clientX, clientY, button = 0, target = document.body) => target.dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, clientX, clientY, button,
    }));
    fire("mousemove", 10, 10);
    fire("mousemove", 90, 150);
    fire("mousemove", 92, 151);
    // Inside the margin a pointer that is on him stays on him.
    fire("mousemove", 100, 108);
    fire("mousemove", 100, 60);
    fire("click", 10, 10);
    const menu = !fire("contextmenu", 10, 10, 2);
    fire("mousemove", 140, 180);
    fire("click", 90, 150);
    fire("click", 140, 180);
    fire("contextmenu", 140, 180, 2);
    document.documentElement.dispatchEvent(new MouseEvent("mouseleave"));
    return { menu };
  });
  await until(() => sent.filter((entry) => entry.channel === "guest:pointer").length >= 4, "the pointer reports");
  assert.equal(pointed.menu, true, "no default menu off his body either");
  assert.deepEqual(sent, [
    { channel: "guest:pointer", args: [{ onBody: true }] },
    { channel: "guest:pointer", args: [{ onBody: false }] },
    { channel: "guest:pointer", args: [{ onBody: true }] },
    { channel: "guest:click", args: [{ side: "left" }] },
    { channel: "guest:click", args: [{ side: "right" }] },
    { channel: "guest:menu", args: [] },
    { channel: "guest:pointer", args: [{ onBody: false }] },
  ]);
  // A body that makes no sense is no body: the whole window counts, as before.
  await show("clawd-idle-follow.svg", { body: { left: 0.9, top: 0.2, right: 0.1, bottom: Infinity } });
  sent.length = 0;
  await run(() => document.body.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 5, clientY: 5, button: 0 })));
  await until(() => sent.some((entry) => entry.channel === "guest:click"), "a click with no body");

  // Behind the host he fades out of sight, and the pointer is never on him
  // there. Anything but a boolean changes nothing.
  await show("clawd-idle-follow.svg", { body: { left: 0.25, top: 0.6, right: 0.75, bottom: 0.95 } });
  const sight = async (value) => {
    win.webContents.send("guest:behind", value);
    await run(() => new Promise((resolve) => setTimeout(resolve, 250)));
    return run(() => {
      const stage = document.getElementById("guest-stage");
      const style = getComputedStyle(stage);
      const el = document.elementFromPoint(100, 160);
      return { opacity: style.opacity, visibility: style.visibility, hit: !!el && stage.contains(el) };
    });
  };
  assert.deepEqual(await sight(false), { opacity: "1", visibility: "visible", hit: true }, "in sight");
  sent.length = 0;
  await run(() => document.body.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, clientX: 100, clientY: 160 })));
  assert.deepEqual(await sight(true), { opacity: "0", visibility: "hidden", hit: false }, "behind the host");
  for (const nonsense of ["false", 0, null, { behind: false }]) {
    assert.deepEqual(await sight(nonsense), { opacity: "0", visibility: "hidden", hit: false }, `ignored: ${JSON.stringify(nonsense)}`);
  }
  await run(() => {
    const fire = (type, clientX, button = 0) => document.body.dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, clientX, clientY: 160, button,
    }));
    fire("mousemove", 100);
    fire("click", 100);
    fire("contextmenu", 100, 2);
  });
  await run(() => new Promise((resolve) => setTimeout(resolve, 100)));
  assert.deepEqual(sent, [
    { channel: "guest:pointer", args: [{ onBody: true }] },
    { channel: "guest:pointer", args: [{ onBody: false }] },
  ], "going behind the host takes the pointer off him, and nothing there is his");
  assert.deepEqual(await sight(false), { opacity: "1", visibility: "visible", hit: true }, "in sight again");
  sent.length = 0;
  await run(() => document.body.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 100, clientY: 160, button: 0 })));
  await until(() => sent.some((entry) => entry.channel === "guest:click"), "a click on him in sight");

  // One requestAnimationFrame for every piece, and none once nothing is worn.
  const loop = await run(async ({ slots: worn, visual, slow }) => {
    const root = document.createElement("div");
    root.style.position = "absolute";
    root.style.inset = "0";
    document.body.appendChild(root);
    let calls = 0;
    const sprite = window.dressedSprite.createDressedSprite({
      root,
      layout: window.petAccessoryLayout,
      descriptors: window.petAccessoryDescriptor,
      gaze: window.petAccessoryGaze,
      raf: (callback) => {
        calls += 1;
        return requestAnimationFrame(callback);
      },
    });
    sprite.wear(worn);
    await sprite.show(visual);
    await window.probe.frames(2);
    calls = 0;
    await window.probe.frames(20);
    const dressed = calls;
    sprite.wear({});
    await window.probe.frames(3);
    calls = 0;
    await window.probe.frames(10);
    const undressed = calls;
    // An overtaken show settles too, without reaching the screen.
    const overtaken = sprite.show({ ...visual, url: slow });
    await sprite.show({ ...visual });
    const overtakenSettled = await Promise.race([overtaken.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 1000))]);
    const pending = sprite.show({ ...visual });
    sprite.dispose();
    const settled = await Promise.race([pending.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 1000))]);
    const leftover = root.childElementCount;
    root.remove();
    return { dressed, undressed, overtakenSettled, settled, leftover };
  }, { slots, visual: visualFor("clawd-idle-follow.svg"), slow: slowUrl(300, "clawd-react-left.svg") });
  assert.ok(loop.dressed >= 10 && loop.dressed <= 21, `${loop.dressed} animation frames requested in 20 frames`);
  assert.equal(loop.undressed, 0, "the loop stops when nothing is worn");
  assert.equal(loop.overtakenSettled, true, "an overtaken show settles");
  assert.equal(loop.settled, true, "dispose settles a pending show");
  assert.equal(loop.leftover, 0, "dispose leaves nothing behind");

  win.destroy();
}

main().then(() => app.exit(0), (error) => {
  console.error(error && error.stack || error);
  app.exit(1);
});
