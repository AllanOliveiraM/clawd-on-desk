"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { findEyes, gazeOffset } = require("../src/pet-accessory-gaze");
const themeLoader = require("../src/theme-loader");

const ROOT = path.join(__dirname, "..");
const FRAME = { cx: 7.5, baseY: 6.5, width: 16 };

// Just enough of a document: the rects of a sprite, in order.
function docOf(markup) {
  const rects = [...markup.matchAll(/<rect\b([^>]*)>/g)].map(([, attributes]) => ({
    getAttribute: (name) => (new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes) || [])[1] ?? null,
  }));
  return { querySelectorAll: (selector) => (selector === "rect" ? rects : []) };
}
const matrix = (a, b, c, d, e, f) => ({ a, b, c, d, e, f });
const pair = findEyes(docOf('<rect x="4" y="8" width="1" height="2"/><rect x="10" y="8" width="1" height="2"/>'));
// Page pixels: the body at (40, 30), four pixels per unit.
const body = matrix(4, 0, 0, 4, 40, 30);
const look = (dx, dy) => matrix(4, 0, 0, 4, 40 + 4 * dx, 30 + 4 * dy);
const offsetFor = (eyes, bodyMatrix = body) => gazeOffset(pair, FRAME, { bodyMatrix, leftMatrix: eyes, rightMatrix: eyes });

test("the eyes are the pair, not brows, legs or a single peeking eye", () => {
  const brows = '<rect x="4" y="7" width="1" height="1"/><rect x="10" y="7" width="1" height="1"/>';
  const legs = '<rect x="5" y="11" width="1" height="4"/><rect x="11" y="11" width="1" height="4"/>';
  const eyes = '<g><rect x="4" y="8" width="1" height="2"/></g><g><rect x="10" y="8" width="1" height="2"/></g>';
  assert.deepEqual(findEyes(docOf(brows + legs + eyes)).left.center, { x: 4.5, y: 9 });
  assert.equal(findEyes(docOf(brows + legs)), null);
  assert.equal(findEyes(docOf('<rect x="10" y="8" width="1" height="2"/>')), null);
  assert.equal(findEyes(docOf("")), null);
  assert.equal(findEyes(null), null);
});

test("the glasses come along once the eyes have used up the lens", () => {
  assert.deepEqual(offsetFor(look(0, 0)), { x: 0, y: 0 });
  assert.deepEqual(offsetFor(look(0.5, -0.25)), { x: 0, y: 0 });
  assert.deepEqual(offsetFor(look(3, 0)), { x: 2.5, y: 0 });
  assert.deepEqual(offsetFor(look(-3, 2.25)), { x: -2.5, y: 2 });
  assert.deepEqual(offsetFor(look(50, 50)), { x: 3, y: 3.5 }, "never off his face for good");
});

test("a blink moves nothing, and the body's own turn is left out", () => {
  // scaleY(0.1) around the middle of the eyes.
  const blink = matrix(4, 0, 0, 0.4, 40, 30 + 4 * 9 * 0.9);
  const still = offsetFor(blink);
  assert.ok(Math.abs(still.x) < 1e-9 && Math.abs(still.y) < 1e-9);
  // Body and eyes mirrored and tilted together, eyes looking two units ahead.
  const turned = matrix(-3.9, 0.8, 0.8, 3.9, 120, 10);
  const eyes = { ...turned, e: turned.e + 2 * turned.a, f: turned.f + 2 * turned.b };
  const moved = offsetFor(eyes, turned);
  assert.ok(Math.abs(moved.x - 1.5) < 1e-9 && Math.abs(moved.y) < 1e-9, JSON.stringify(moved));
});

test("missing or collapsed matrices leave the glasses where the body puts them", () => {
  const none = { x: 0, y: 0 };
  assert.deepEqual(gazeOffset(null, FRAME, { bodyMatrix: body, leftMatrix: body, rightMatrix: body }), none);
  assert.deepEqual(gazeOffset(pair, FRAME, { bodyMatrix: body, leftMatrix: null, rightMatrix: body }), none);
  assert.deepEqual(offsetFor(look(3, 0), matrix(0, 0, 0, 0, 0, 0)), none);
});

test("nearly every animation that shows glasses has eyes to follow", () => {
  themeLoader.init(path.join(ROOT, "src"));
  const { files } = themeLoader.loadTheme("clawd", { strict: true }).customization.wearables.eyes;
  const without = Object.entries(files)
    .filter(([, descriptor]) => descriptor.visibility !== "hidden")
    .map(([file]) => file)
    .filter((file) => !findEyes(docOf(fs.readFileSync(path.join(ROOT, "assets/svg", file), "utf8"))));
  // Closed, squinting or spiral eyes in the middle of the face.
  assert.deepEqual(without.sort(), [
    "clawd-alive-fake-nap.svg", "clawd-alive-petting.svg", "clawd-dizzy.svg",
    "clawd-headphones-groove.svg", "clawd-mini-happy.svg", "clawd-react-drag.svg",
  ]);
});

test("the pet window loads the gaze before the renderer and uses it for the eyes slot only", () => {
  const html = fs.readFileSync(path.join(ROOT, "src/index.html"), "utf8");
  assert.ok(html.indexOf('src="pet-accessory-gaze.js"') > 0);
  assert.ok(html.indexOf('src="pet-accessory-gaze.js"') < html.indexOf('src="renderer.js"'));
  const renderer = fs.readFileSync(path.join(ROOT, "src/renderer.js"), "utf8");
  assert.match(renderer, /context\.slotName === "eyes" \? followGaze\(target, followTarget\.frame\) : followTarget\.frame/);
});
