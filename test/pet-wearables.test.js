"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { resolveAccessoryDescriptor } = require("../src/pet-accessory-descriptor");
const { SLOT_NAMES } = require("../src/pet-accessory-state");
const { buildPetAccessorySlotsCandidate } = require("../src/pet-customization-catalog");
const {
  BODY_FRAME, HEAD_PIECES, PIXEL, WEARABLE_PIECES, WEARABLE_SLOTS,
  buildWearablePayloads, deriveWearableAttachments, normalizeWearableConfig,
} = require("../src/pet-wearables");
const themeLoader = require("../src/theme-loader");

const ROOT = path.join(__dirname, "..");
themeLoader.init(path.join(ROOT, "src"));
const clawd = themeLoader.loadTheme("clawd", { strict: true });

function svgOf(file) {
  for (const dir of ["themes/clawd/assets", "assets/svg"]) {
    const full = path.join(ROOT, dir, file);
    if (fs.existsSync(full)) return fs.readFileSync(full, "utf8");
  }
  return null;
}

test("only Clawd has the body for it", () => {
  assert.equal(clawd._capabilities.wearables, true);
  for (const id of ["calico", "cloudling"]) {
    const theme = themeLoader.loadTheme(id, { strict: true });
    assert.equal(theme._capabilities.wearables, false, id);
    assert.equal(theme.customization.wearables, null, id);
    assert.ok(Object.values(buildWearablePayloads({ eyes: "sunglasses" }, theme)).every((payload) => payload.id === "none"), id);
  }
});

test("a piece lands where it was drawn: half a body unit per pixel, centred on him", () => {
  for (const entry of [...HEAD_PIECES, ...WEARABLE_SLOTS.flatMap((slot) => WEARABLE_PIECES[slot])]) {
    const svg = fs.readFileSync(path.join(ROOT, "assets/accessories", entry.file), "utf8");
    const [, width, height] = svg.match(/viewBox="0 0 (\d+) (\d+)"/) || [];
    assert.deepEqual([Number(width), Number(height)], [entry.viewBox.width, entry.viewBox.height], entry.id);
    assert.equal(entry.widthScale * BODY_FRAME.width, entry.viewBox.width * PIXEL, entry.id);
  }
});

test("every animation either carries the pieces on a part that exists or hides them", () => {
  const attachments = clawd.customization.wearables;
  assert.deepEqual(Object.keys(attachments), [...WEARABLE_SLOTS]);
  const head = clawd.customization.accessories.files;
  // The cardboard box travels alone: no body on screen to carry anything.
  const boxOnly = ["clawd-alive-box-away.svg", "clawd-alive-box-drop.svg", "clawd-alive-box-lift.svg"];
  let carried = 0;
  for (const file of Object.keys(head)) {
    const descriptor = resolveAccessoryDescriptor({ attachments: attachments.neck, itemId: "scarf", file });
    assert.ok(descriptor, file);
    if (boxOnly.includes(file)) {
      assert.equal(descriptor.visibility, "hidden", file);
      continue;
    }
    if (descriptor.visibility === "hidden") continue;
    carried += 1;
    assert.match(svgOf(file), new RegExp(`id="${descriptor.followTarget.id}"`), file);
    // A hat's own rules stay with the hat.
    assert.deepEqual(Object.keys(descriptor).sort(), ["followTarget", "staticFrame"], file);
  }
  const bodies = Object.keys(head).length - boxOnly.length;
  assert.ok(carried >= bodies * 0.9, `${carried} of ${bodies}`);
  for (const file of Object.keys(require("../themes/clawd/theme.json").customization.wearables.follow)) {
    assert.ok(head[file], `${file} is not an animation of his`);
  }
});

test("glasses, scarf and cape come off for bed, wings and balloon stay", () => {
  const shown = (slot, itemId, file) => resolveAccessoryDescriptor({
    attachments: clawd.customization.wearables[slot], itemId, file,
  }).visibility !== "hidden";
  for (const file of ["clawd-sleeping.svg", "clawd-alive-sleep-twitch.svg"]) {
    assert.deepEqual(
      [shown("eyes", "sunglasses", file), shown("neck", "scarf", file), shown("back", "hero-cape", file), shown("back", "bat-wings", file)],
      [false, false, false, true], file
    );
  }
  assert.equal(shown("eyes", "sunglasses", "clawd-idle-follow.svg"), true);
});

test("payloads name every slot, and the candidate the pet window gets has all five", () => {
  const payloads = buildWearablePayloads({ eyes: "sunglasses", neck: "nope", back: "balloon" }, clawd);
  assert.deepEqual(Object.keys(payloads), [...WEARABLE_SLOTS]);
  assert.equal(payloads.eyes.assetFile, "sunglasses.svg");
  assert.equal(payloads.neck.id, "none");
  const candidate = buildPetAccessorySlotsCandidate({ headId: "beanie", mouthId: "none", wearables: { back: "balloon" } }, clawd);
  assert.deepEqual(Object.keys(candidate.payloads).sort(), [...SLOT_NAMES].sort());
  assert.deepEqual([candidate.payloads.head.id, candidate.payloads.back.id, candidate.payloads.eyes.id], ["beanie", "balloon", "none"]);
});

test("a theme's wearables block is checked", () => {
  assert.deepEqual(normalizeWearableConfig(undefined), { value: null, errors: [] });
  assert.deepEqual(normalizeWearableConfig({}).value, { follow: {}, hide: {} });
  for (const bad of [
    [], "x", { files: {} }, { follow: [] }, { follow: { "../a.svg": "torso" } }, { follow: { "a.svg": "to rso" } },
    { hide: { hat: [] } }, { hide: { eyes: "a.svg" } }, { hide: { scarf: [1] } },
  ]) {
    const result = normalizeWearableConfig(bad);
    assert.ok(result.errors.length && result.value === null, JSON.stringify(bad));
  }
  assert.equal(deriveWearableAttachments(null, { follow: {}, hide: {} }), null);
  assert.equal(deriveWearableAttachments({ files: {} }, null), null);
});

test("the pet window paints back, pet, neck, eyes, hat, in that order", () => {
  const html = fs.readFileSync(path.join(ROOT, "src/index.html"), "utf8");
  const order = ["pet-media-layer", "pet-wear-back-layer", "pet-wear-neck-layer", "pet-wear-eyes-layer", "pet-accessory-layer", "pet-mouth-accessory-layer"];
  const at = order.map((id) => html.indexOf(`id="${id}"`));
  assert.ok(at.every((index) => index > 0));
  assert.deepEqual([...at].sort((a, b) => a - b), at);
  for (const slot of WEARABLE_SLOTS) assert.ok(html.includes(`id="clawd-wear-${slot}"`), slot);
});
