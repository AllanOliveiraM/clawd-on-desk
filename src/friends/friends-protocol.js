"use strict";

// The words two Clawds may exchange. Nothing here trusts the network: every
// parser returns a fresh copy with known fields only, or null.

const { PERSONALITY_IDS } = require("../companion-model");
const { normalizeLook } = require("../pet-wardrobe");
const { isPetAccessoryId } = require("../pet-customization-catalog");

const PROTOCOL_VERSION = 1;
const MULTICAST = Object.freeze({ group: "239.255.71.77", port: 23395 });
const PORTS = Object.freeze([23390, 23391, 23392, 23393, 23394]);
const WS_PATH = "/clawd-friends";
const MAX_MESSAGE_BYTES = 4096;
const MAX_ANNOUNCEMENT_BYTES = 300;
const MAX_INCOMING_ANNOUNCEMENT_BYTES = 512;
const MAX_NAME_CODE_POINTS = 24;
const DEFAULT_NAME = "Clawd";

// Same list as LABELS in src/companion-model.js (not exported there).
const MOOD_LABELS = ["tired", "grumpy", "content", "neutral"];

const ID_RE = /^[a-z0-9-]{1,32}$/;
const SKIT_RE = /^[a-z][a-zA-Z0-9]{0,31}$/;
const PEER_ID_RE = /^[0-9a-f]{16}$/;
// C0/C1 controls, then bidi and other invisible format marks.
const CONTROLS_RE = /[\u0000-\u001f\u007f-\u009f]/g;
const FORMAT_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;

function cleanName(value) {
  if (typeof value !== "string") return DEFAULT_NAME;
  // Whitespace (tab, newline, NEL...) is a space; other controls and marks vanish.
  const text = value.replace(/[\s\u0085]+/g, " ").replace(CONTROLS_RE, "").replace(FORMAT_RE, "")
    .replace(/ +/g, " ").trim();
  const name = Array.from(text).slice(0, MAX_NAME_CODE_POINTS).join("").trim();
  return name || DEFAULT_NAME;
}

function buildAnnouncement(info) {
  if (info.bye) {
    return Buffer.from(JSON.stringify({ clawd: PROTOCOL_VERSION, id: info.id, bye: true }));
  }
  const points = Array.from(cleanName(info.name));
  for (;;) {
    const buf = Buffer.from(JSON.stringify({
      clawd: PROTOCOL_VERSION, id: info.id, name: points.join("") || DEFAULT_NAME, port: info.port,
    }));
    if (buf.length <= MAX_ANNOUNCEMENT_BYTES || points.length === 0) return buf;
    points.pop(); // whole code points only, never half an emoji
  }
}

function parseAnnouncement(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_INCOMING_ANNOUNCEMENT_BYTES) return null;
  let raw;
  try { raw = JSON.parse(buffer.toString("utf8")); } catch { return null; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.clawd !== PROTOCOL_VERSION) return null;
  if (typeof raw.id !== "string" || !PEER_ID_RE.test(raw.id)) return null;
  if (raw.bye === true) return { id: raw.id, bye: true };
  if (!Number.isInteger(raw.port) || raw.port < 1024 || raw.port > 65535) return null;
  return { id: raw.id, name: cleanName(raw.name), port: raw.port };
}

function sanitizeProfile(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    name: cleanName(src.name),
    personality: PERSONALITY_IDS.includes(src.personality) ? src.personality : "balanced",
    mood: MOOD_LABELS.includes(src.mood) ? src.mood : "neutral",
    look: normalizeLook(src.look),
    visits: src.visits === true,
  };
}

const isId = (v) => typeof v === "string" && ID_RE.test(v);
const isUnit = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
const isCount = (v) => Number.isInteger(v) && v >= 1 && v <= 10000;

// Each parser gets the raw object and returns the clean message, or null.
const none = () => ({});
const withVisitId = (raw) => (isId(raw.visitId) ? { visitId: raw.visitId } : null);

const PARSERS = new Map([
  ["profile", (raw) => sanitizeProfile(raw)],
  ["ping", none], ["pong", none], ["bye", none], ["unfriend", none],
  ["wave", none], ["party", none], ["hat-back", none],
  ["visit-ask", (raw) => (isId(raw.visitId) && (raw.mode === "box" || raw.mode === "thrown")
    ? { visitId: raw.visitId, mode: raw.mode } : null)],
  ["visit-yes", withVisitId],
  ["visit-no", (raw) => (isId(raw.visitId)
    ? { visitId: raw.visitId, reason: raw.reason === "off" ? "off" : "busy" } : null)],
  ["visit-start", withVisitId],
  ["visit-cancel", withVisitId],
  ["visit-recall", withVisitId],
  ["visit-home", (raw) => {
    if (!isId(raw.visitId)) return null;
    if (!Array.isArray(raw.skits) || raw.skits.length > 8) return null;
    if (!raw.skits.every((s) => typeof s === "string" && SKIT_RE.test(s))) return null;
    const hat = isPetAccessoryId(raw.hat) ? raw.hat : null;
    return { visitId: raw.visitId, skits: raw.skits.slice(), hat };
  }],
  ["ball", (raw) => (isId(raw.rally) && isCount(raw.n) && isUnit(raw.y) && isUnit(raw.speed)
    ? { rally: raw.rally, n: raw.n, y: raw.y, speed: raw.speed } : null)],
  ["ball-end", (raw) => (isId(raw.rally) && isCount(raw.n) ? { rally: raw.rally, n: raw.n } : null)],
]);

function parseMessage(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const type = raw.t;
  // A Map has no prototype keys: "constructor" or "__proto__" are just unknown.
  if (typeof type !== "string" || !PARSERS.has(type)) return null;
  const fields = PARSERS.get(type)(raw);
  return fields ? { t: type, ...fields } : null;
}

module.exports = {
  PROTOCOL_VERSION,
  MULTICAST,
  PORTS,
  WS_PATH,
  MAX_MESSAGE_BYTES,
  cleanName,
  buildAnnouncement,
  parseAnnouncement,
  sanitizeProfile,
  parseMessage,
};
