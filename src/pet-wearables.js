"use strict";

// The body part of the wardrobe: what Clawd can wear on his eyes, around his
// neck and on his back, plus the newer hats, and which theme files they fit.
//
// Every piece is drawn in "body space", the coordinates all of Clawd's sprites
// share: the torso is the box x 2..13, y 6..13, the eyes sit at y 8..10. One
// grid pixel of a piece is half a body unit, and its grid is centred on the
// body (x 7.5). The head slot's follow targets already map that space onto
// each animation, so a piece needs no per-animation frames of its own.

const BODY_FRAME = Object.freeze({ cx: 7.5, baseY: 6.5, width: 16 });
const PIXEL = 0.5;
const WEARABLE_SLOTS = Object.freeze(["eyes", "neck", "back"]);

// width / height: the drawing's pixel grid. bottom: body y of its lower edge.
// unlock: the memory milestone (src/companion-memories.js) that earns it.
function piece({ id, labelKey, width, height, bottom, unlock = null }) {
  return Object.freeze({
    id,
    labelKey,
    file: `${id}.svg`,
    viewBox: Object.freeze({ x: 0, y: 0, width, height }),
    widthScale: (width * PIXEL) / BODY_FRAME.width,
    offsetY: bottom - BODY_FRAME.baseY,
    themeWidthScales: null,
    unlock: unlock ? Object.freeze({ ...unlock }) : null,
  });
}

// Appended to the head catalog, which keeps the older hats and their ids.
const HEAD_PIECES = Object.freeze([
  piece({ id: "beanie", labelKey: "accessoryBeanie", width: 24, height: 11, bottom: 7.5 }),
  piece({ id: "headphones", labelKey: "accessoryHeadphones", width: 28, height: 14, bottom: 11.5 }),
  piece({ id: "flower", labelKey: "accessoryFlower", width: 22, height: 9, bottom: 7.5 }),
  piece({ id: "crown", labelKey: "accessoryCrown", width: 21, height: 10, bottom: 7, unlock: { kind: "days", level: 100 } }),
]);

const WEARABLE_PIECES = Object.freeze({
  eyes: Object.freeze([
    piece({ id: "round-glasses", labelKey: "accessoryRoundGlasses", width: 20, height: 8, bottom: 11 }),
    piece({ id: "sunglasses", labelKey: "accessorySunglasses", width: 22, height: 5, bottom: 10.5 }),
    piece({ id: "heart-glasses", labelKey: "accessoryHeartGlasses", width: 18, height: 7, bottom: 11 }),
    piece({ id: "eye-patch", labelKey: "accessoryEyePatch", width: 22, height: 10, bottom: 11 }),
    piece({ id: "aviators", labelKey: "accessoryAviators", width: 22, height: 8, bottom: 11, unlock: { kind: "throws", level: 100 } }),
  ]),
  neck: Object.freeze([
    piece({ id: "scarf", labelKey: "accessoryScarf", width: 26, height: 11, bottom: 15.5 }),
    piece({ id: "bow-tie", labelKey: "accessoryBowTie", width: 12, height: 6, bottom: 13.5 }),
    piece({ id: "tie", labelKey: "accessoryTie", width: 14, height: 10, bottom: 15 }),
    piece({ id: "bandana", labelKey: "accessoryBandana", width: 24, height: 8, bottom: 14.5 }),
    piece({ id: "gold-medal", labelKey: "accessoryGoldMedal", width: 16, height: 8, bottom: 14.5, unlock: { kind: "tasks", level: 100 } }),
  ]),
  back: Object.freeze([
    piece({ id: "hero-cape", labelKey: "accessoryHeroCape", width: 38, height: 17, bottom: 15.5, unlock: { kind: "tasks", level: 500 } }),
    piece({ id: "angel-wings", labelKey: "accessoryAngelWings", width: 48, height: 14, bottom: 13, unlock: { kind: "pets", level: 100 } }),
    piece({ id: "bat-wings", labelKey: "accessoryBatWings", width: 48, height: 14, bottom: 13 }),
    piece({ id: "balloon", labelKey: "accessoryBalloon", width: 50, height: 30, bottom: 10, unlock: { kind: "days", level: 30 } }),
  ]),
});

const PIECE_BY_SLOT = Object.freeze(Object.fromEntries(
  WEARABLE_SLOTS.map((slot) => [slot, new Map(WEARABLE_PIECES[slot].map((entry) => [entry.id, entry]))])
));
const UNLOCK_BY_ID = new Map(
  [...HEAD_PIECES, ...WEARABLE_SLOTS.flatMap((slot) => WEARABLE_PIECES[slot])]
    .filter((entry) => entry.unlock)
    .map((entry) => [entry.id, entry.unlock])
);

const isPlainObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);

function isWearableId(slot, id) {
  return WEARABLE_SLOTS.includes(slot) && typeof id === "string" && PIECE_BY_SLOT[slot].has(id);
}

// { eyes?, neck?, back? } with known pieces only; "none" is a missing key.
function normalizeWearables(value) {
  const out = {};
  if (!isPlainObject(value)) return out;
  for (const slot of WEARABLE_SLOTS) if (isWearableId(slot, value[slot])) out[slot] = value[slot];
  return out;
}

function getWearablesForTheme(selections, themeId) {
  if (!isPlainObject(selections) || typeof themeId !== "string" || !Object.hasOwn(selections, themeId)) return {};
  return normalizeWearables(selections[themeId]);
}

function areWearablesSupportedForTheme(theme) {
  return !!(theme && theme._capabilities && theme._capabilities.wearables === true);
}

const NONE = Object.freeze({ id: "none", assetFile: null, aspect: 1, widthScale: 1, offsetY: 0 });

// Renderer payloads by slot, in the shape the head and mouth slots use.
function buildWearablePayloads(wearables, theme = null) {
  const worn = areWearablesSupportedForTheme(theme) ? normalizeWearables(wearables) : {};
  return Object.fromEntries(WEARABLE_SLOTS.map((slot) => {
    const entry = worn[slot] && PIECE_BY_SLOT[slot].get(worn[slot]);
    return [slot, entry ? {
      id: entry.id,
      assetFile: entry.file,
      aspect: entry.viewBox.width / entry.viewBox.height,
      widthScale: entry.widthScale,
      offsetY: entry.offsetY,
    } : NONE];
  }));
}

// ---- theme side ----

const SAFE_TARGET = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;
const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;

// customization.wearables: {
//   follow: { file: elementId }   files that hide hats but still show the body
//   hide: { slot or piece id: [files] }   poses where a piece comes off
// }
function normalizeWearableConfig(value, pathName = "customization.wearables") {
  if (value === undefined) return { value: null, errors: [] };
  if (!isPlainObject(value)) return { value: null, errors: [`${pathName} must be an object`] };
  const errors = [];
  for (const key of Object.keys(value)) {
    if (key !== "follow" && key !== "hide") errors.push(`${pathName}.${key} is not supported`);
  }
  const follow = {};
  if (value.follow !== undefined && !isPlainObject(value.follow)) errors.push(`${pathName}.follow must be an object`);
  else {
    for (const [file, id] of Object.entries(value.follow || {})) {
      if (!SAFE_FILE.test(file) || typeof id !== "string" || !SAFE_TARGET.test(id)) {
        errors.push(`${pathName}.follow["${file}"] must map a file name to an element id`);
      } else follow[file] = id;
    }
  }
  const hide = {};
  if (value.hide !== undefined && !isPlainObject(value.hide)) errors.push(`${pathName}.hide must be an object`);
  else {
    for (const [key, files] of Object.entries(value.hide || {})) {
      const known = WEARABLE_SLOTS.includes(key) || WEARABLE_SLOTS.some((slot) => isWearableId(slot, key));
      if (!known) errors.push(`${pathName}.hide.${key} is neither a slot nor a piece`);
      else if (!Array.isArray(files) || files.some((file) => typeof file !== "string" || !SAFE_FILE.test(file))) {
        errors.push(`${pathName}.hide.${key} must be a list of file names`);
      } else hide[key] = [...files];
    }
  }
  return { value: errors.length ? null : { follow, hide }, errors };
}

// Attachments per wearable slot, derived from the head slot's: same element,
// same frame. A hat's own rules (hidden behind a helmet, behind the pet, its
// item overrides, unmirrored art) do not apply to the rest of the body.
function deriveWearableAttachments(headAttachments, config) {
  if (!headAttachments || !config) return null;
  const base = {};
  for (const [file, descriptor] of Object.entries(headAttachments.files || {})) {
    const target = descriptor && descriptor.followTarget;
    if (target) base[file] = { staticFrame: { ...descriptor.staticFrame }, followTarget: { id: target.id, frame: { ...target.frame } } };
    else if (config.follow[file]) {
      base[file] = { staticFrame: { ...BODY_FRAME }, followTarget: { id: config.follow[file], frame: { ...BODY_FRAME } } };
    } else base[file] = { visibility: "hidden" };
  }
  const hidden = (files) => Object.fromEntries((files || []).map((file) => [file, { visibility: "hidden" }]));
  return Object.fromEntries(WEARABLE_SLOTS.map((slot) => {
    const itemOverrides = {};
    for (const key of Object.keys(config.hide)) {
      if (isWearableId(slot, key)) itemOverrides[key] = { files: hidden(config.hide[key]) };
    }
    return [slot, { files: { ...base, ...hidden(config.hide[slot]) }, itemOverrides }];
  }));
}

module.exports = {
  BODY_FRAME,
  HEAD_PIECES,
  PIXEL,
  WEARABLE_PIECES,
  WEARABLE_SLOTS,
  areWearablesSupportedForTheme,
  buildWearablePayloads,
  deriveWearableAttachments,
  getUnlock: (id) => UNLOCK_BY_ID.get(id) || null,
  getWearablesForTheme,
  isWearableId,
  // { slot, id } of the piece a milestone earns, or null.
  getRewardFor(kind, level) {
    for (const [id, unlock] of UNLOCK_BY_ID) {
      if (unlock.kind !== kind || unlock.level !== level) continue;
      return { slot: WEARABLE_SLOTS.find((slot) => PIECE_BY_SLOT[slot].has(id)) || "head", id };
    }
    return null;
  },
  listUnlocks: () => [...UNLOCK_BY_ID].map(([id, unlock]) => ({ id, ...unlock })),
  normalizeWearableConfig,
  normalizeWearables,
};
