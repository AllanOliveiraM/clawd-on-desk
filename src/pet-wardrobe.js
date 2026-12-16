"use strict";

// The wardrobe as the user handles it: a look is everything Clawd has on (one
// piece per slot plus the body color), an outfit is a saved look, and some
// pieces have to be earned first (src/companion-memories.js counts).

const {
  PET_ACCESSORY_CATALOG,
  PET_MOUTH_ACCESSORY_CATALOG,
  PET_TINT_CATALOG,
  getPetAccessoryIdForTheme,
  getPetMouthAccessoryIdForTheme,
  getPetTintIdForTheme,
  isPetAccessoryId,
  isPetMouthAccessoryId,
  isPetTintId,
} = require("./pet-customization-catalog");
const { BODY_FRAME, WEARABLE_PIECES, WEARABLE_SLOTS, getUnlock, getWearablesForTheme, isWearableId, listUnlocks, normalizeWearables } = require("./pet-wearables");

// In the order the wardrobe shows them.
const LOOK_SLOTS = Object.freeze(["head", "eyes", "neck", "back", "mouth", "tint"]);
const MAX_OUTFITS = 12;
const MAX_NAME_LENGTH = 24;
const THEME_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const OUTFIT_ID = /^[a-z0-9-]{1,40}$/;

const isPlainObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);

function isPieceOf(slot, id) {
  if (slot === "head") return isPetAccessoryId(id);
  if (slot === "mouth") return isPetMouthAccessoryId(id);
  if (slot === "tint") return isPetTintId(id);
  return isWearableId(slot, id);
}

// Known slots and pieces only, "none" left out.
function normalizeLook(value) {
  const out = {};
  if (!isPlainObject(value)) return out;
  for (const slot of LOOK_SLOTS) {
    if (value[slot] !== "none" && isPieceOf(slot, value[slot])) out[slot] = value[slot];
  }
  return out;
}

function cleanName(value) {
  return String(typeof value === "string" ? value : "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH);
}

function normalizePetOutfits(value, defaultsValue = {}) {
  if (!isPlainObject(value)) return defaultsValue;
  const out = {};
  for (const [themeId, list] of Object.entries(value)) {
    if (!THEME_ID.test(themeId) || !Array.isArray(list)) continue;
    const seen = new Set();
    const outfits = [];
    for (const entry of list) {
      if (outfits.length >= MAX_OUTFITS) break;
      if (!isPlainObject(entry) || typeof entry.id !== "string" || !OUTFIT_ID.test(entry.id) || seen.has(entry.id)) continue;
      const name = cleanName(entry.name);
      if (!name) continue;
      seen.add(entry.id);
      outfits.push({ id: entry.id, name, look: normalizeLook(entry.look) });
    }
    if (outfits.length) out[themeId] = outfits;
  }
  return out;
}

function normalizeEarnedPieces(value, defaultsValue = []) {
  if (!Array.isArray(value)) return defaultsValue;
  return [...new Set(value.filter((id) => typeof id === "string" && getUnlock(id)))];
}

function getLook(snapshot, themeId) {
  const prefs = snapshot || {};
  return normalizeLook({
    head: getPetAccessoryIdForTheme(prefs.petAccessory, themeId),
    mouth: getPetMouthAccessoryIdForTheme(prefs.petMouthAccessory, themeId),
    tint: getPetTintIdForTheme(prefs.petTint, themeId),
    ...getWearablesForTheme(prefs.petWearables, themeId),
  });
}

function withEntry(map, themeId, value) {
  const next = isPlainObject(map) ? { ...map } : {};
  if (value === null) delete next[themeId];
  else next[themeId] = value;
  return next;
}

// The preferences to commit for a look. `patch` names the slots to change; a
// slot set to "none" is taken off, a slot left out keeps what it has.
function changeLook(snapshot, themeId, patch) {
  if (typeof themeId !== "string" || !THEME_ID.test(themeId)) return { error: "a theme id is required" };
  if (!isPlainObject(patch) || !Object.keys(patch).length) return { error: "nothing to change" };
  const earned = new Set(normalizeEarnedPieces(snapshot && snapshot.petWardrobeEarned));
  const current = getLook(snapshot, themeId);
  const look = { ...current };
  for (const [slot, id] of Object.entries(patch)) {
    if (!LOOK_SLOTS.includes(slot)) return { error: `unknown slot "${slot}"` };
    if (id === "none") {
      delete look[slot];
      continue;
    }
    if (!isPieceOf(slot, id)) return { error: `unknown piece "${id}" for ${slot}` };
    if (getUnlock(id) && !earned.has(id) && current[slot] !== id) return { error: `"${id}" has not been earned yet`, locked: id };
    look[slot] = id;
  }
  const worn = Object.fromEntries(WEARABLE_SLOTS.filter((slot) => look[slot]).map((slot) => [slot, look[slot]]));
  // Only what differs: a commit repaints the pet for every key it names.
  const same = (a, b) => (a || "none") === (b || "none");
  const commit = {};
  if (!same(look.head, current.head)) commit.petAccessory = withEntry(snapshot.petAccessory, themeId, look.head || null);
  if (!same(look.mouth, current.mouth)) commit.petMouthAccessory = withEntry(snapshot.petMouthAccessory, themeId, look.mouth || null);
  if (!same(look.tint, current.tint)) commit.petTint = withEntry(snapshot.petTint, themeId, look.tint || null);
  if (!WEARABLE_SLOTS.every((slot) => same(look[slot], current[slot]))) {
    commit.petWearables = withEntry(snapshot.petWearables, themeId, Object.keys(worn).length ? worn : null);
  }
  return { commit };
}

function saveOutfit(snapshot, themeId, name, id) {
  if (typeof themeId !== "string" || !THEME_ID.test(themeId)) return { error: "a theme id is required" };
  const clean = cleanName(name);
  if (!clean) return { error: "a name is required" };
  const all = normalizePetOutfits(snapshot && snapshot.petOutfits);
  const list = all[themeId] || [];
  const look = getLook(snapshot, themeId);
  const same = list.findIndex((entry) => entry.name.toLocaleLowerCase() === clean.toLocaleLowerCase());
  if (same < 0 && list.length >= MAX_OUTFITS) return { error: `at most ${MAX_OUTFITS} outfits`, full: true };
  const next = same < 0
    ? [...list, { id, name: clean, look }]
    : list.map((entry, index) => (index === same ? { ...entry, look } : entry));
  return { commit: { petOutfits: { ...all, [themeId]: next } } };
}

function deleteOutfit(snapshot, themeId, id) {
  const all = normalizePetOutfits(snapshot && snapshot.petOutfits);
  const list = all[themeId] || [];
  if (!list.some((entry) => entry.id === id)) return { error: "no such outfit" };
  const next = list.filter((entry) => entry.id !== id);
  return { commit: { petOutfits: withEntry(all, themeId, next.length ? next : null) } };
}

function normalizePetWearables(value, defaultsValue = {}) {
  if (!isPlainObject(value)) return defaultsValue;
  const out = {};
  for (const [themeId, selection] of Object.entries(value)) {
    const worn = normalizeWearables(selection);
    if (THEME_ID.test(themeId) && Object.keys(worn).length) out[themeId] = worn;
  }
  return out;
}

const PREF_NORMALIZERS = {
  petWearables: normalizePetWearables,
  petOutfits: normalizePetOutfits,
  petWardrobeEarned: normalizeEarnedPieces,
};

// True when normalizing changes nothing, so a commit never stores junk.
function isCleanWardrobePref(key, value) {
  const normalize = PREF_NORMALIZERS[key];
  return !!normalize && JSON.stringify(normalize(value, null)) === JSON.stringify(value);
}

// Pieces the counts have reached that are not his yet.
function newlyEarned(memories, earned) {
  if (!isPlainObject(memories)) return [];
  const has = new Set(normalizeEarnedPieces(earned));
  return listUnlocks()
    .filter(({ id, kind, level }) => !has.has(id) && Number(memories[kind]) >= level)
    .map(({ id }) => id);
}

// Everything the Settings page needs to draw the wardrobe. `box`: where the
// piece goes in body units, for the preview.
function listWardrobe() {
  const bodyBox = (entry) => {
    const width = BODY_FRAME.width * ((entry.themeWidthScales && entry.themeWidthScales.clawd) || entry.widthScale);
    const height = width * (entry.viewBox.height / entry.viewBox.width);
    return { x: BODY_FRAME.cx - width / 2, y: BODY_FRAME.baseY + entry.offsetY - height, width, height };
  };
  const pieces = (slot, catalog, frame = null) => catalog.filter((entry) => entry.id !== "none").map((entry) => ({
    slot,
    id: entry.id,
    labelKey: entry.labelKey,
    file: entry.file,
    box: frame ? frame(entry) : bodyBox(entry),
    unlock: getUnlock(entry.id),
  }));
  // Clawd's mouth slot has its own frame (cx 14, baseY 13, width 5).
  const mouthBox = (entry) => {
    const width = 5 * entry.widthScale;
    const height = width * (entry.viewBox.height / entry.viewBox.width);
    return { x: 14 - width / 2, y: 13 + entry.offsetY - height, width, height };
  };
  return {
    slots: [...LOOK_SLOTS],
    maxOutfits: MAX_OUTFITS,
    maxNameLength: MAX_NAME_LENGTH,
    pieces: [
      ...pieces("head", PET_ACCESSORY_CATALOG),
      ...WEARABLE_SLOTS.flatMap((slot) => pieces(slot, WEARABLE_PIECES[slot])),
      ...pieces("mouth", PET_MOUTH_ACCESSORY_CATALOG, mouthBox),
    ],
    tints: PET_TINT_CATALOG.filter((entry) => entry.id !== "none").map(({ id, labelKey, filter }) => ({ id, labelKey, filter })),
  };
}

module.exports = {
  LOOK_SLOTS,
  MAX_NAME_LENGTH,
  MAX_OUTFITS,
  changeLook,
  deleteOutfit,
  getLook,
  isCleanWardrobePref,
  listWardrobe,
  newlyEarned,
  normalizeEarnedPieces,
  normalizeLook,
  normalizePetOutfits,
  normalizePetWearables,
  saveOutfit,
};
