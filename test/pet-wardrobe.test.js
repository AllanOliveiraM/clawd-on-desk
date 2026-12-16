"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { MILESTONES, MILESTONE_KINDS } = require("../src/companion-memories");
const {
  LOOK_SLOTS, MAX_NAME_LENGTH, MAX_OUTFITS, changeLook, getLook, isCleanWardrobePref, listWardrobe,
  newlyEarned, normalizeEarnedPieces, normalizePetOutfits, normalizePetWearables,
} = require("../src/pet-wardrobe");
const { getRewardFor, getUnlock, listUnlocks } = require("../src/pet-wearables");
const prefs = require("../src/prefs");
const { createSettingsController } = require("../src/settings-controller");
require("../src/settings-i18n");

function createWardrobe(t, seed = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawd-wardrobe-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const prefsPath = path.join(dir, "prefs.json");
  fs.writeFileSync(prefsPath, JSON.stringify({ version: prefs.CURRENT_VERSION, ...seed }));
  const controller = createSettingsController({ prefsPath });
  return { controller, prefsPath, look: () => getLook(controller.getSnapshot(), "clawd") };
}

test("a look changes in one commit, keeps the other slots and survives a restart", async (t) => {
  const { controller, prefsPath, look } = createWardrobe(t);
  const commits = [];
  controller.subscribe(({ changes }) => commits.push(Object.keys(changes).sort()));
  const wear = (patch) => controller.applyCommand("setPetLook", { themeId: "clawd", look: patch });

  assert.equal((await wear({ head: "beanie", neck: "scarf", back: "bat-wings", tint: "midnight" })).status, "ok");
  assert.deepEqual(commits, [["petAccessory", "petTint", "petWearables"]]);
  assert.equal((await wear({ eyes: "sunglasses", neck: "none" })).status, "ok");
  assert.deepEqual(look(), { head: "beanie", eyes: "sunglasses", back: "bat-wings", tint: "midnight" });
  assert.deepEqual(commits[1], ["petWearables"]);
  assert.equal((await wear({ eyes: "sunglasses", neck: "none" })).noop, true);
  assert.deepEqual(prefs.load(prefsPath).snapshot.petWearables, { clawd: { eyes: "sunglasses", back: "bat-wings" } });

  // Other themes keep their own hats.
  await controller.applyCommand("setPetLook", { themeId: "calico", look: { head: "top-hat" } });
  await wear(Object.fromEntries(LOOK_SLOTS.map((slot) => [slot, "none"])));
  assert.deepEqual(look(), {});
  assert.deepEqual(controller.get("petAccessory"), { calico: "top-hat" });
  assert.deepEqual(controller.get("petWearables"), {});
});

test("bad looks are refused whole", () => {
  for (const [themeId, patch] of [
    ["clawd", null], ["clawd", {}], ["clawd", []], ["", { head: "beanie" }], ["../x", { head: "beanie" }],
    ["clawd", { head: "beanie", shoes: "boots" }], ["clawd", { head: "scarf" }], ["clawd", { eyes: "constructor" }],
    ["clawd", { neck: 3 }], ["clawd", { constructor: "none" }],
  ]) {
    const result = changeLook({}, themeId, patch);
    assert.ok(result.error && !result.commit, JSON.stringify([themeId, patch]));
  }
});

test("an unearned piece cannot be put on, an earned or already worn one can", async (t) => {
  const { controller, look } = createWardrobe(t);
  const wear = (patch) => controller.applyCommand("setPetLook", { themeId: "clawd", look: patch });
  const refused = await wear({ head: "crown", neck: "scarf" });
  assert.equal(refused.status, "error");
  assert.equal(refused.locked, "crown");
  assert.deepEqual(look(), {});

  assert.equal((await controller.applyCommand("earnPetPieces", { ids: ["crown", "nope", "scarf"] })).status, "ok");
  assert.deepEqual(controller.get("petWardrobeEarned"), ["crown"]);
  assert.equal((await controller.applyCommand("earnPetPieces", { ids: ["crown"] })).noop, true);
  assert.equal((await wear({ head: "crown" })).status, "ok");
  assert.deepEqual(look(), { head: "crown" });

  const worn = { petWearables: { clawd: { back: "balloon" } } };
  assert.deepEqual(changeLook(worn, "clawd", { back: "balloon", eyes: "sunglasses" }).commit, {
    petWearables: { clawd: { eyes: "sunglasses", back: "balloon" } },
  });
});

test("saved looks: same name replaces, the list is bounded, deleting cleans up", async (t) => {
  const { controller } = createWardrobe(t);
  const run = (command, payload) => controller.applyCommand(command, { themeId: "clawd", ...payload });
  const saved = () => controller.get("petOutfits").clawd || [];

  await run("setPetLook", { look: { eyes: "round-glasses" } });
  assert.equal((await run("savePetOutfit", { name: "  Dev \n noturno " })).status, "ok");
  assert.deepEqual(saved().map(({ name, look }) => ({ name, look })), [{ name: "Dev noturno", look: { eyes: "round-glasses" } }]);
  const { id } = saved()[0];
  await run("setPetLook", { look: { neck: "tie" } });
  await run("savePetOutfit", { name: "DEV NOTURNO" });
  assert.deepEqual(saved(), [{ id, name: "Dev noturno", look: { eyes: "round-glasses", neck: "tie" } }]);

  assert.equal((await run("savePetOutfit", { name: " \t " })).status, "error");
  await run("savePetOutfit", { name: "x".repeat(80) });
  assert.equal(saved()[1].name.length, MAX_NAME_LENGTH);
  for (let i = saved().length; i < MAX_OUTFITS; i++) assert.equal((await run("savePetOutfit", { name: `look ${i}` })).status, "ok");
  assert.equal((await run("savePetOutfit", { name: "one more" })).status, "error");
  assert.equal((await run("savePetOutfit", { name: "dev noturno" })).status, "ok", "a full list can still be updated");

  assert.equal((await run("deletePetOutfit", { id: "look-missing" })).status, "error");
  for (const outfit of saved()) assert.equal((await run("deletePetOutfit", { id: outfit.id })).status, "ok");
  assert.deepEqual(controller.get("petOutfits"), {});
});

test("junk in the preference file is dropped, and nothing writes it past the commands", async (t) => {
  assert.deepEqual(normalizePetWearables({
    clawd: { eyes: "sunglasses", neck: "none", back: "toString", head: "crown" }, "../evil": { eyes: "sunglasses" }, calico: [],
  }), { clawd: { eyes: "sunglasses" } });
  assert.deepEqual(normalizeEarnedPieces(["crown", "crown", "scarf", 4, "__proto__"]), ["crown"]);
  const outfit = { id: "look-1", name: "A", look: { head: "crown" } };
  assert.deepEqual(normalizePetOutfits({
    clawd: [outfit, outfit, { id: "BAD ID", name: "B" }, { id: "look-2", name: "  " }, null, { id: "look-3", name: "C", look: { head: "x", eyes: "none" } }],
    calico: "no",
  }), { clawd: [outfit, { id: "look-3", name: "C", look: {} }] });
  assert.equal(isCleanWardrobePref("petWearables", { clawd: { eyes: "nope" } }), false);
  assert.equal(isCleanWardrobePref("petOutfits", { clawd: [outfit] }), true);
  assert.equal(isCleanWardrobePref("petTint", {}), false);

  const { controller } = createWardrobe(t);
  for (const [key, value] of [["petWearables", { clawd: { back: "hero-cape" } }], ["petWardrobeEarned", ["crown"]], ["petOutfits", { clawd: [outfit] }]]) {
    const result = await controller.applyUpdate(key, value);
    assert.equal(result.status, "error", `${key} must go through its command`);
  }
});

test("what the memories earn is a milestone the bubble can announce", () => {
  for (const { id, kind, level } of listUnlocks()) {
    assert.ok(MILESTONE_KINDS.includes(kind), id);
    assert.ok(MILESTONES[kind].includes(level), `${id}: ${kind} ${level} is not a milestone`);
    assert.equal(getRewardFor(kind, level).id, id, "one piece per milestone");
  }
  assert.equal(getRewardFor("days", 7), null);
  assert.deepEqual(newlyEarned({ days: 43, tasks: 100, pets: 99 }, []).sort(), ["balloon", "gold-medal"]);
  assert.deepEqual(newlyEarned({ days: 43, tasks: 100 }, ["balloon"]), ["gold-medal"]);
  assert.deepEqual(newlyEarned(null, []), []);
});

test("the Settings listing has every piece placed, drawn and named in every language", () => {
  const { slots, pieces, tints } = listWardrobe();
  assert.deepEqual(slots, [...LOOK_SLOTS]);
  for (const piece of pieces) {
    assert.ok(slots.includes(piece.slot), piece.id);
    assert.ok(fs.existsSync(path.join(__dirname, "../assets/accessories", piece.file)), piece.file);
    assert.ok(Object.values(piece.box).every(Number.isFinite) && piece.box.width > 0 && piece.box.height > 0, piece.id);
    assert.deepEqual(piece.unlock, getUnlock(piece.id));
  }
  assert.equal(new Set(pieces.map((piece) => piece.id)).size, pieces.length);
  for (const [lang, strings] of Object.entries(globalThis.ClawdSettingsI18n.STRINGS)) {
    for (const { labelKey, id } of [...pieces, ...tints]) assert.ok(strings[labelKey], `${lang}: ${id}`);
  }
});
