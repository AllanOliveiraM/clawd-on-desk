"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const themeLoader = require("../src/theme-loader");
const accessoryLayout = require("../src/pet-accessory-layout");

const ROOT = path.join(__dirname, "..");
themeLoader.init(path.join(ROOT, "src"));

const VISIBLE_MOUTH_FILES = Object.freeze([
  "clawd-idle-follow.svg",
  "clawd-idle-yawn.svg",
  "clawd-idle-doze.svg",
  "clawd-working-thinking.svg",
  "clawd-working-typing.svg",
  "clawd-headphones-groove.svg",
  "clawd-notification.svg",
  "clawd-working-carrying.svg",
  "clawd-wake.svg",
  "clawd-dizzy.svg",
  "clawd-working-juggling.svg",
  "clawd-idle-look.svg",
  "clawd-alive-petting.svg",
  "clawd-alive-content.svg",
  "clawd-alive-tired.svg",
  "clawd-alive-shy.svg",
  "clawd-alive-grumpy.svg",
  "clawd-alive-curious.svg",
  "clawd-alive-greet.svg",
  "clawd-alive-catch.svg",
  "clawd-alive-catch-miss.svg",
  "clawd-alive-pounce-left.svg",
  "clawd-alive-pounce-right.svg",
  "clawd-alive-fake-nap.svg",
  "clawd-alive-boo.svg",
  "clawd-alive-poke-left.svg",
  "clawd-alive-poke-right.svg",
  "clawd-alive-reach-close.svg",
  "clawd-alive-wall-push-left.svg",
  "clawd-alive-wall-push-right.svg",
  "clawd-alive-wall-peek-left.svg",
  "clawd-alive-wall-peek-right.svg",
  "clawd-alive-sit-edge.svg",
  "clawd-alive-morning-stretch.svg",
  "clawd-alive-coffee.svg",
  "clawd-alive-night-sleepy.svg",
  "clawd-alive-welcome.svg",
  "clawd-alive-stretch-back.svg",
  "clawd-alive-toy-ball.svg",
  "clawd-alive-toy-yoyo.svg",
  "clawd-alive-toy-plane.svg",
  "clawd-alive-catch-high.svg",
  "clawd-alive-catch-body.svg",
  "clawd-alive-catch-low.svg",
  "clawd-alive-catch-left.svg",
  "clawd-alive-catch-right.svg",
  "clawd-alive-catch-miss-high.svg",
  "clawd-alive-catch-miss-body.svg",
  "clawd-alive-catch-miss-low.svg",
  "clawd-alive-catch-miss-left.svg",
  "clawd-alive-catch-miss-right.svg",
  "clawd-alive-pounce-strike-left.svg",
  "clawd-alive-pounce-strike-right.svg",
  "clawd-alive-greet-left.svg",
  "clawd-alive-shy-right.svg",
  "clawd-alive-reach-close-left.svg",
  "clawd-alive-sit-down.svg",
  "clawd-alive-stand-up.svg",
  "clawd-alive-fake-nap-in.svg",
  "clawd-alive-fake-nap-out.svg",
  "clawd-alive-petting-in.svg",
  "clawd-alive-petting-out.svg",
  "clawd-idle-reading.svg",
  "clawd-react-left.svg",
  "clawd-react-right.svg",
  "clawd-react-annoyed.svg",
  "clawd-react-double.svg",
  "clawd-react-double-jump.svg",
  // Clawd Alive work escalation: the cigarette follows the torso like typing.
  "clawd-alive-work-coffee.svg",
  "clawd-alive-work-dual.svg",
  "clawd-alive-work-trio.svg",
  "clawd-alive-work-control-room.svg",
  "clawd-alive-work-swamped.svg",
  "clawd-alive-juggle-laptops.svg",
  "clawd-alive-juggle-chaos.svg",
  // Searching the mouse: the cigarette follows the torso like the other moods.
  "clawd-alive-search-mouse.svg",
]);

const HIDDEN_MOUTH_FILES = Object.freeze([
  "clawd-mini-crabwalk.svg",
  // Roam walk variants follow the crabwalk they replace.
  "clawd-alive-walk-bouncy.svg",
  "clawd-alive-walk-tired.svg",
  "clawd-alive-walk-curious.svg",
  "clawd-collapse-sleep.svg",
  // The dreamy collapse follows the collapse sprite it replaces.
  "clawd-alive-collapse-sleep-twitch.svg",
  // The work chaos tier hops and flips; its hat/cigarette sweep would widen the click area.
  "clawd-alive-work-chaos.svg",
  // Fetch: he leaves the frame and hauls objects in; a cigarette would float.
  "clawd-alive-fetch-exit-left.svg",
  "clawd-alive-fetch-exit-right.svg",
  "clawd-alive-fetch-cursor-left.svg",
  "clawd-alive-fetch-cursor-right.svg",
  "clawd-alive-fetch-duck-left.svg",
  "clawd-alive-fetch-duck-right.svg",
  "clawd-alive-fetch-enter-left.svg",
  "clawd-alive-fetch-enter-right.svg",
  "clawd-alive-fetch-bug-left.svg",
  "clawd-alive-fetch-bug-right.svg",
  "clawd-alive-fetch-box-left.svg",
  "clawd-alive-fetch-box-right.svg",
  "clawd-alive-fetch-sock-left.svg",
  "clawd-alive-fetch-sock-right.svg",
  // The party has its own hat and blows a candle out; the cheer hops fast.
  "clawd-alive-party.svg",
  "clawd-alive-land-cheer.svg",
  // Visits: he shrinks into a cardboard box (the mouth would float as a speck), and the box travels alone.
  "clawd-alive-box-in.svg",
  "clawd-alive-box-away.svg",
  "clawd-alive-box-out.svg",
  "clawd-alive-box-drop.svg",
  "clawd-alive-box-lift.svg",
  "clawd-working-sweeping.svg",
  "clawd-error.svg",
  "clawd-happy.svg",
  "clawd-designing.svg",
  "clawd-heart-eyes.svg",
  "clawd-working-building.svg",
  "clawd-idle-bubble.svg",
  "clawd-working-debugger.svg",
  "clawd-react-drag.svg",
  "clawd-sleeping.svg",
  // The dreamy sleep follows the sleeping sprite it replaces.
  "clawd-alive-sleep-twitch.svg",
  "clawd-mini-idle.svg",
  "clawd-mini-alert.svg",
  "clawd-mini-happy.svg",
  "clawd-mini-enter.svg",
  "clawd-mini-peek.svg",
  "clawd-mini-typing.svg",
  "clawd-mini-enter-sleep.svg",
  "clawd-mini-sleep.svg",
]);

const OPTIONAL_LIBRARY_FILES = Object.freeze([
  "clawd-about-hero.svg",
  "clawd-aegyo-shy.svg",
  "clawd-coffee-hand.svg",
  "clawd-coffee-head-flip.svg",
  "clawd-idle-collapse.svg",
  "clawd-idle-living.svg",
  "clawd-idle-low-battery.svg",
  "clawd-static-base.svg",
  "clawd-friends-ball.svg",
  "clawd-working-typing-boss.svg",
  "clawd-working-ultrathink.svg",
  "clawd-working-wizard.svg",
]);

test("mouth policy covers the approved 123 stock sprites exactly", () => {
  const theme = themeLoader.loadTheme("clawd", { strict: true });
  const files = theme.customization.mouthAccessories.files;
  const stockFiles = Object.fromEntries(
    Object.entries(files).filter(([file]) => (
      file !== "clawd-outlaw-bender.svg" && !OPTIONAL_LIBRARY_FILES.includes(file)
    ))
  );

  assert.strictEqual(theme._capabilities.mouthAccessories, true);
  assert.deepStrictEqual(
    new Set(Object.keys(stockFiles)),
    new Set([...VISIBLE_MOUTH_FILES, ...HIDDEN_MOUTH_FILES])
  );
  assert.strictEqual(Object.keys(stockFiles).length, 123);
  assert.deepStrictEqual(files["clawd-outlaw-bender.svg"], { visibility: "hidden" });
  assert.deepStrictEqual(
    files["clawd-working-typing-boss.svg"],
    { visibility: "hidden" },
    "the boss sprite already draws its own cigar and code smoke"
  );
  assert.deepStrictEqual(
    theme.customization.accessories.files["clawd-outlaw-bender.svg"],
    { visibility: "hidden" }
  );

  for (const file of VISIBLE_MOUTH_FILES) {
    assert.ok(files[file].staticFrame, `${file} must keep a static fallback`);
    assert.ok(files[file].followTarget, `${file} must follow its rendered animation anchor`);
    assert.notStrictEqual(files[file].visibility, "hidden", file);
  }
  for (const file of HIDDEN_MOUTH_FILES) {
    assert.deepStrictEqual(files[file], { visibility: "hidden" }, file);
  }
});

test("the friends' ball is only a ball: nothing is ever worn on it", () => {
  const theme = themeLoader.loadTheme("clawd", { strict: true });
  assert.deepStrictEqual(theme.customization.accessories.files["clawd-friends-ball.svg"], { visibility: "hidden" });
  assert.deepStrictEqual(theme.customization.mouthAccessories.files["clawd-friends-ball.svg"], { visibility: "hidden" });
  assert.deepStrictEqual(theme.fileViewBoxes["clawd-friends-ball.svg"], { x: 0, y: 0, width: 16, height: 16 });
});

test("the boss extra keeps its authored cigar and never receives a second cigarette", () => {
  const boss = fs.readFileSync(
    path.join(ROOT, "assets", "svg", "clawd-working-typing-boss.svg"),
    "utf8"
  );
  const theme = themeLoader.loadTheme("clawd", { strict: true });

  assert.match(boss, /id="cigarette-rotor"/);
  assert.match(boss, /id="codesmoke"/);
  assert.match(boss, /<g id="accessory-anchor" class="body-walk">/);
  assert.deepStrictEqual(
    theme.customization.mouthAccessories.files["clawd-working-typing-boss.svg"],
    { visibility: "hidden" }
  );
  assert.strictEqual(
    theme.customization.accessories.files["clawd-working-typing-boss.svg"]
      .followTarget.id,
    "accessory-anchor"
  );
});

test("optional animation-library SVGs never fall back to static moving accessories", () => {
  const theme = themeLoader.loadTheme("clawd", { strict: true });
  const head = theme.customization.accessories.files;
  const mouth = theme.customization.mouthAccessories.files;

  for (const [file, target] of Object.entries({
    "clawd-about-hero.svg": "master-group",
    "clawd-aegyo-shy.svg": "accessory-anchor",
    "clawd-coffee-hand.svg": "character-motion",
    "clawd-idle-living.svg": "torso",
    "clawd-idle-low-battery.svg": "accessory-anchor",
    "clawd-working-typing-boss.svg": "accessory-anchor",
    "clawd-working-ultrathink.svg": "accessory-anchor",
  })) {
    assert.strictEqual(head[file].followTarget.id, target, `${file} head target`);
  }
  for (const file of [
    "clawd-coffee-head-flip.svg",
    "clawd-idle-collapse.svg",
    "clawd-working-wizard.svg",
  ]) {
    assert.deepStrictEqual(head[file], { visibility: "hidden" }, `${file} head policy`);
  }
  assert.ok(head["clawd-static-base.svg"].staticFrame);
  assert.strictEqual(head["clawd-static-base.svg"].followTarget, undefined);

  for (const [file, target] of Object.entries({
    "clawd-about-hero.svg": "master-group",
    "clawd-coffee-hand.svg": "character-motion",
    "clawd-coffee-head-flip.svg": "body-color-group",
    "clawd-idle-living.svg": "torso",
    "clawd-idle-low-battery.svg": "accessory-anchor",
    "clawd-working-ultrathink.svg": "accessory-anchor",
    "clawd-working-wizard.svg": "body-color-group",
  })) {
    assert.strictEqual(mouth[file].followTarget.id, target, `${file} mouth target`);
  }
  assert.deepStrictEqual(mouth["clawd-aegyo-shy.svg"], { visibility: "hidden" });
  assert.deepStrictEqual(mouth["clawd-idle-collapse.svg"], { visibility: "hidden" });
  assert.deepStrictEqual(mouth["clawd-working-typing-boss.svg"], { visibility: "hidden" });
  assert.ok(mouth["clawd-static-base.svg"].staticFrame);
  assert.strictEqual(mouth["clawd-static-base.svg"].followTarget, undefined);
});

test("head pose policy keeps headphones hatless and limits western-hat-only overrides", () => {
  const theme = themeLoader.loadTheme("clawd", { strict: true });
  const base = theme.customization.accessories.files;
  const overrides = theme.customization.accessories.itemOverrides;
  const western = overrides["western-cowboy-hat"].files;

  assert.strictEqual(overrides["cowboy-hat"], undefined);
  assert.deepStrictEqual(base["clawd-error.svg"], { visibility: "hidden" });
  assert.deepStrictEqual(base["clawd-wake.svg"], { visibility: "hidden" });
  assert.ok(western["clawd-error.svg"].staticFrame);
  assert.ok(western["clawd-wake.svg"].staticFrame);
  assert.strictEqual(western["clawd-error.svg"].staticFrame.baseY, 10.5);
  assert.deepStrictEqual(
    base["clawd-headphones-groove.svg"],
    { visibility: "hidden" }
  );
  assert.strictEqual(western["clawd-headphones-groove.svg"], undefined);
  assert.ok(
    theme.customization.mouthAccessories.files["clawd-headphones-groove.svg"].followTarget,
    "hiding hats on the headphones sprite must not hide its cigarette slot"
  );

  for (const file of [
    "clawd-collapse-sleep.svg",
    "clawd-alive-collapse-sleep-twitch.svg",
    "clawd-sleeping.svg",
    "clawd-alive-sleep-twitch.svg",
  ]) {
    assert.deepStrictEqual(western[file], { visibility: "hidden" }, file);
  }
  // The building and carrying sprites hide every hat through the base rule,
  // so the western hat needs no override of its own for them.
  for (const file of ["clawd-working-carrying.svg", "clawd-working-building.svg"]) {
    assert.strictEqual(western[file], undefined, file);
    assert.deepStrictEqual(base[file], { visibility: "hidden" }, file);
  }
});

test("notification and wake anchors are named on the elements that own their motion", () => {
  const notification = fs.readFileSync(
    path.join(ROOT, "assets", "svg", "clawd-notification.svg"),
    "utf8"
  );
  const wake = fs.readFileSync(
    path.join(ROOT, "assets", "svg", "clawd-wake.svg"),
    "utf8"
  );
  const theme = themeLoader.loadTheme("clawd", { strict: true });
  const notificationDescriptor =
    theme.customization.mouthAccessories.files["clawd-notification.svg"];

  assert.match(
    notification,
    /<rect id="mouth-anchor-right" class="arm-l-balance" x="0" y="9" width="2" height="2"/
  );
  assert.deepStrictEqual(notificationDescriptor.followTarget, {
    id: "mouth-anchor-right",
    frame: { cx: 1, baseY: 11, width: 5 },
    normalizeReflection: "x",
  });
  assert.deepStrictEqual(notificationDescriptor.staticFrame, {
    cx: 13.5,
    baseY: 11,
    width: 5,
  });
  assert.match(
    wake,
    /<g id="accessory-anchor" class="once torso-shift">/
  );
});

test("the canonical cigarette frame reproduces the pinned standard-pose coordinates", () => {
  const layout = accessoryLayout.computeDynamicAccessoryLayout({
    matrix: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    mediaOffset: { x: 0, y: 0 },
    frame: { cx: 14, baseY: 13, width: 5 },
    accessory: { aspect: 5 / 9, widthScale: 1, offsetY: 0 },
    stageSize: { width: 100, height: 100 },
  });

  // The canonical SVG's paper begins at local (0.5, 7). After this frame it
  // lands at (12, 11), exactly matching PR #811's generated CIG fragment.
  assert.deepStrictEqual(layout.matrix, { a: 1, b: 0, c: 0, d: 1, e: 11.5, f: 4 });
  assert.strictEqual(layout.width, 5);
  assert.strictEqual(layout.height, 9);
});

test("every visible animated cigarette has a measured or authored hit envelope", () => {
  const theme = themeLoader.loadTheme("clawd", { strict: true });
  const files = theme.customization.mouthAccessories.files;
  const measured = require("../src/pet-accessory-hitbox")
    .BUILTIN_MOUTH_ACCESSORY_MOTION_PADDING.clawd;

  for (const file of VISIBLE_MOUTH_FILES) {
    assert.ok(
      measured[file] || files[file].hitBoxPadding,
      `${file} needs a native hit-window motion envelope`
    );
  }
  assert.ok(
    theme.customization.accessories.itemOverrides["western-cowboy-hat"].files["clawd-wake.svg"]
      .hitBoxPadding,
    "the newly visible wake western hat needs its own one-shot motion envelope"
  );
});

test("Clawd lists its long-lived animations as object-channel SVGs", () => {
  const theme = themeLoader.loadTheme("clawd", { strict: true });
  assert.deepStrictEqual(theme.rendering.objectChannelFiles, [
    "clawd-outlaw-bender.svg",
    "clawd-collapse-sleep.svg",
    "clawd-sleeping.svg",
    "clawd-working-thinking.svg",
    "clawd-idle-follow.svg",
    "clawd-idle-doze.svg",
    "clawd-idle-look.svg",
    "clawd-idle-reading.svg",
    "clawd-idle-bubble.svg",
    "clawd-idle-yawn.svg",
    "clawd-working-debugger.svg",
    "clawd-working-juggling.svg",
    "clawd-working-sweeping.svg",
    "clawd-headphones-groove.svg",
    "clawd-designing.svg",
    "clawd-heart-eyes.svg",
    "clawd-mini-idle.svg",
    "clawd-mini-sleep.svg",
    "clawd-mini-peek.svg",
    "clawd-mini-crabwalk.svg",
    "clawd-working-typing.svg",
    "clawd-mini-typing.svg",
    "clawd-working-building.svg",
    "clawd-alive-petting.svg",
    "clawd-alive-content.svg",
    "clawd-alive-tired.svg",
    "clawd-alive-shy.svg",
    "clawd-alive-grumpy.svg",
    "clawd-alive-curious.svg",
    "clawd-alive-greet.svg",
    "clawd-alive-catch.svg",
    "clawd-alive-catch-miss.svg",
    "clawd-alive-pounce-left.svg",
    "clawd-alive-pounce-right.svg",
    "clawd-alive-fake-nap.svg",
    "clawd-alive-boo.svg",
    "clawd-alive-poke-left.svg",
    "clawd-alive-poke-right.svg",
    "clawd-alive-reach-close.svg",
    "clawd-alive-wall-push-left.svg",
    "clawd-alive-wall-push-right.svg",
    "clawd-alive-wall-peek-left.svg",
    "clawd-alive-wall-peek-right.svg",
    "clawd-alive-sit-edge.svg",
    "clawd-alive-morning-stretch.svg",
    "clawd-alive-coffee.svg",
    "clawd-alive-night-sleepy.svg",
    "clawd-alive-welcome.svg",
    "clawd-alive-stretch-back.svg",
    "clawd-alive-toy-ball.svg",
    "clawd-alive-toy-yoyo.svg",
    "clawd-alive-toy-plane.svg",
    "clawd-alive-catch-high.svg",
    "clawd-alive-catch-body.svg",
    "clawd-alive-catch-low.svg",
    "clawd-alive-catch-left.svg",
    "clawd-alive-catch-right.svg",
    "clawd-alive-catch-miss-high.svg",
    "clawd-alive-catch-miss-body.svg",
    "clawd-alive-catch-miss-low.svg",
    "clawd-alive-catch-miss-left.svg",
    "clawd-alive-catch-miss-right.svg",
    "clawd-alive-pounce-strike-left.svg",
    "clawd-alive-pounce-strike-right.svg",
    "clawd-alive-greet-left.svg",
    "clawd-alive-shy-right.svg",
    "clawd-alive-reach-close-left.svg",
    "clawd-alive-walk-bouncy.svg",
    "clawd-alive-walk-tired.svg",
    "clawd-alive-walk-curious.svg",
    "clawd-alive-sit-down.svg",
    "clawd-alive-stand-up.svg",
    "clawd-alive-fake-nap-in.svg",
    "clawd-alive-fake-nap-out.svg",
    "clawd-alive-petting-in.svg",
    "clawd-alive-petting-out.svg",
    "clawd-alive-sleep-twitch.svg",
    "clawd-alive-collapse-sleep-twitch.svg",
    "clawd-alive-work-coffee.svg",
    "clawd-alive-work-dual.svg",
    "clawd-alive-work-trio.svg",
    "clawd-alive-work-control-room.svg",
    "clawd-alive-work-swamped.svg",
    "clawd-alive-work-chaos.svg",
    "clawd-alive-juggle-laptops.svg",
    "clawd-alive-juggle-chaos.svg",
    "clawd-alive-fetch-exit-left.svg",
    "clawd-alive-fetch-exit-right.svg",
    "clawd-alive-fetch-cursor-left.svg",
    "clawd-alive-fetch-cursor-right.svg",
    "clawd-alive-fetch-duck-left.svg",
    "clawd-alive-fetch-duck-right.svg",
    "clawd-alive-fetch-enter-left.svg",
    "clawd-alive-fetch-enter-right.svg",
    "clawd-alive-fetch-bug-left.svg",
    "clawd-alive-fetch-bug-right.svg",
    "clawd-alive-fetch-box-left.svg",
    "clawd-alive-fetch-box-right.svg",
    "clawd-alive-fetch-sock-left.svg",
    "clawd-alive-fetch-sock-right.svg",
    "clawd-alive-search-mouse.svg",
    "clawd-alive-party.svg",
    "clawd-alive-land-cheer.svg",
    "clawd-alive-box-in.svg",
    "clawd-alive-box-away.svg",
    "clawd-alive-box-out.svg",
    "clawd-alive-box-drop.svg",
    "clawd-alive-box-lift.svg",
  ]);
});

test("Clawd caps its long-lived object-channel animations to 24 discrete steps per second", () => {
  const theme = themeLoader.loadTheme("clawd", { strict: true });
  assert.deepStrictEqual(theme.rendering.discreteSampling, {
    "clawd-working-thinking.svg": 24,
    "clawd-idle-follow.svg": 24,
    "clawd-idle-doze.svg": 24,
    "clawd-idle-look.svg": 24,
    "clawd-idle-reading.svg": 24,
    "clawd-idle-bubble.svg": 24,
    "clawd-idle-yawn.svg": 24,
    "clawd-collapse-sleep.svg": 24,
    "clawd-sleeping.svg": 24,
    "clawd-working-debugger.svg": 24,
    "clawd-working-juggling.svg": 24,
    "clawd-working-sweeping.svg": 24,
    "clawd-headphones-groove.svg": 24,
    "clawd-designing.svg": 24,
    "clawd-heart-eyes.svg": 24,
    "clawd-mini-idle.svg": 24,
    "clawd-mini-sleep.svg": 24,
    "clawd-mini-peek.svg": 24,
    "clawd-mini-crabwalk.svg": 24,
    "clawd-outlaw-bender.svg": 24,
    "clawd-working-typing.svg": 24,
    "clawd-mini-typing.svg": 24,
    "clawd-working-building.svg": 24,
    "clawd-alive-petting.svg": 24,
    "clawd-alive-content.svg": 24,
    "clawd-alive-tired.svg": 24,
    "clawd-alive-shy.svg": 24,
    "clawd-alive-grumpy.svg": 24,
    "clawd-alive-curious.svg": 24,
    "clawd-alive-greet.svg": 24,
    "clawd-alive-catch.svg": 24,
    "clawd-alive-catch-miss.svg": 24,
    "clawd-alive-pounce-left.svg": 24,
    "clawd-alive-pounce-right.svg": 24,
    "clawd-alive-fake-nap.svg": 24,
    "clawd-alive-boo.svg": 24,
    "clawd-alive-poke-left.svg": 24,
    "clawd-alive-poke-right.svg": 24,
    "clawd-alive-reach-close.svg": 24,
    "clawd-alive-wall-push-left.svg": 24,
    "clawd-alive-wall-push-right.svg": 24,
    "clawd-alive-wall-peek-left.svg": 24,
    "clawd-alive-wall-peek-right.svg": 24,
    "clawd-alive-sit-edge.svg": 24,
    "clawd-alive-morning-stretch.svg": 24,
    "clawd-alive-coffee.svg": 24,
    "clawd-alive-night-sleepy.svg": 24,
    "clawd-alive-welcome.svg": 24,
    "clawd-alive-stretch-back.svg": 24,
    "clawd-alive-toy-ball.svg": 24,
    "clawd-alive-toy-yoyo.svg": 24,
    "clawd-alive-toy-plane.svg": 24,
    "clawd-alive-catch-high.svg": 24,
    "clawd-alive-catch-body.svg": 24,
    "clawd-alive-catch-low.svg": 24,
    "clawd-alive-catch-left.svg": 24,
    "clawd-alive-catch-right.svg": 24,
    "clawd-alive-catch-miss-high.svg": 24,
    "clawd-alive-catch-miss-body.svg": 24,
    "clawd-alive-catch-miss-low.svg": 24,
    "clawd-alive-catch-miss-left.svg": 24,
    "clawd-alive-catch-miss-right.svg": 24,
    "clawd-alive-pounce-strike-left.svg": 24,
    "clawd-alive-pounce-strike-right.svg": 24,
    "clawd-alive-greet-left.svg": 24,
    "clawd-alive-shy-right.svg": 24,
    "clawd-alive-reach-close-left.svg": 24,
    "clawd-alive-walk-bouncy.svg": 24,
    "clawd-alive-walk-tired.svg": 24,
    "clawd-alive-walk-curious.svg": 24,
    "clawd-alive-sit-down.svg": 24,
    "clawd-alive-stand-up.svg": 24,
    "clawd-alive-fake-nap-in.svg": 24,
    "clawd-alive-fake-nap-out.svg": 24,
    "clawd-alive-petting-in.svg": 24,
    "clawd-alive-petting-out.svg": 24,
    "clawd-alive-sleep-twitch.svg": 24,
    "clawd-alive-collapse-sleep-twitch.svg": 24,
    "clawd-alive-work-coffee.svg": 24,
    "clawd-alive-work-dual.svg": 24,
    "clawd-alive-work-trio.svg": 24,
    "clawd-alive-work-control-room.svg": 24,
    "clawd-alive-work-swamped.svg": 24,
    "clawd-alive-work-chaos.svg": 24,
    "clawd-alive-juggle-laptops.svg": 24,
    "clawd-alive-juggle-chaos.svg": 24,
    "clawd-alive-fetch-exit-left.svg": 24,
    "clawd-alive-fetch-exit-right.svg": 24,
    "clawd-alive-fetch-cursor-left.svg": 24,
    "clawd-alive-fetch-cursor-right.svg": 24,
    "clawd-alive-fetch-duck-left.svg": 24,
    "clawd-alive-fetch-duck-right.svg": 24,
    "clawd-alive-fetch-enter-left.svg": 24,
    "clawd-alive-fetch-enter-right.svg": 24,
    "clawd-alive-fetch-bug-left.svg": 24,
    "clawd-alive-fetch-bug-right.svg": 24,
    "clawd-alive-fetch-box-left.svg": 24,
    "clawd-alive-fetch-box-right.svg": 24,
    "clawd-alive-fetch-sock-left.svg": 24,
    "clawd-alive-fetch-sock-right.svg": 24,
    "clawd-alive-search-mouse.svg": 24,
    "clawd-alive-party.svg": 24,
    "clawd-alive-land-cheer.svg": 24,
    "clawd-alive-box-in.svg": 24,
    "clawd-alive-box-away.svg": 24,
    "clawd-alive-box-out.svg": 24,
    "clawd-alive-box-drop.svg": 24,
    "clawd-alive-box-lift.svg": 24,
  });
});

test("bender uses the one-unit anti-crop viewBox and its measured face-plant hitbox", () => {
  const theme = themeLoader.loadTheme("clawd", { strict: true });
  assert.deepStrictEqual(theme.idleEasterEggs, [{
    file: "clawd-outlaw-bender.svg",
    duration: 15000,
    chance: 0.5,
    cooldownMs: 1800000,
    requiresAccessories: { head: "western-cowboy-hat", mouth: "cigarette" },
  }]);
  assert.deepStrictEqual(theme.fileViewBoxes["clawd-outlaw-bender.svg"], {
    x: -15,
    y: -25,
    width: 45,
    height: 46,
  });
  assert.deepStrictEqual(theme.fileHitBoxes["clawd-outlaw-bender.svg"], {
    x: -1,
    y: 1,
    w: 27,
    h: 20,
  });
});
