"use strict";

// Remembers this install's identity keys, its friends and the ids it blocked.
// One small JSON file, written atomically. No electron dependency.

const nodeFs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { cleanName } = require("./friends-protocol");
const { cleanNameText } = require("../friends-name");
const { createIdentity, identityId } = require("./friends-channel");

const FILE_VERSION = 1;
const MAX_BYTES = 32 * 1024;
const MAX_FRIENDS = 24;
const MAX_BLOCKED = 200;
// The name each blocked id had, for the Settings list: kept for the newest
// ones only, so the file stays far below 32 KB with every name 24 emoji long.
const MAX_BLOCKED_NAMES = 50;
const MAX_COUNTS = 64;
const DEBOUNCE_MS = 5000;
const ID_RE = /^[0-9a-f]{16}$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const UPDATABLE = ["name", "address", "points", "counts", "lastVisitAt", "today", "recordBall", "side"];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function isObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isBase64(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 4096 && BASE64_RE.test(value);
}

function isCount(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function sanitizeCounts(value) {
  if (!isObject(value)) return null;
  const keys = Object.keys(value);
  if (keys.length > MAX_COUNTS) return null;
  const out = {};
  for (const key of keys) {
    if (!isCount(value[key]) || key.length > 64) return null;
    out[key] = value[key];
  }
  return out;
}

// Today's share of the daily points (src/friends/friends-friendship.js):
// { day: "2026-12-16", points }. Anything else is no day at all.
function sanitizeToday(value) {
  if (!isObject(value) || typeof value.day !== "string" || !DAY_RE.test(value.day) || !isCount(value.points)) return null;
  return { day: value.day, points: value.points };
}

// The side of this screen the friend's screen is on: "left", "right", or
// null for either side (the default). Set here only, never sent.
function cleanSide(value) {
  return value === "left" || value === "right" ? value : null;
}

function validId(id, publicKey) {
  if (typeof id !== "string" || !ID_RE.test(id)) return false;
  try { return identityId(publicKey) === id; } catch { return false; }
}

function validIdentity(raw) {
  if (!isObject(raw) || !isBase64(raw.publicKey) || !isBase64(raw.privateKey)) return false;
  try { identityId(raw.publicKey); return true; } catch { return false; }
}

// Returns a clean Friend, or null. Missing optional fields get their defaults;
// the phase C ones (today, recordBall) and side also replace junk, never drop
// a friend.
function normalizeFriend(raw, nowMs) {
  if (!isObject(raw) || !isBase64(raw.publicKey) || !isBase64(raw.pairKey)) return null;
  if (!validId(raw.id, raw.publicKey)) return null;
  const address = raw.address === undefined ? null : raw.address;
  if (address !== null && (typeof address !== "string" || address.length > 255)) return null;
  const addedAt = raw.addedAt === undefined ? nowMs : raw.addedAt;
  const points = raw.points === undefined ? 0 : raw.points;
  const lastVisitAt = raw.lastVisitAt === undefined ? null : raw.lastVisitAt;
  const counts = raw.counts === undefined ? {} : sanitizeCounts(raw.counts);
  if (!isCount(addedAt) || !isCount(points) || !counts) return null;
  if (lastVisitAt !== null && !isCount(lastVisitAt)) return null;
  return {
    id: raw.id,
    name: cleanName(raw.name),
    publicKey: raw.publicKey,
    pairKey: raw.pairKey,
    address,
    addedAt,
    points,
    counts,
    lastVisitAt,
    today: sanitizeToday(raw.today),
    recordBall: isCount(raw.recordBall) ? raw.recordBall : 0,
    side: cleanSide(raw.side),
  };
}

function copyFriend(friend) {
  return { ...friend, counts: { ...friend.counts }, today: friend.today ? { ...friend.today } : null };
}

function publicView(friend) {
  const { pairKey, ...rest } = copyFriend(friend); // eslint-disable-line no-unused-vars
  return rest;
}

function createFriendsStore(options = {}) {
  const {
    filePath,
    fs = nodeFs,
    now = Date.now,
    setTimeout: setTimer = setTimeout,
    clearTimeout: clearTimer = clearTimeout,
  } = options;

  let identity = null; // { publicKey, privateKey }
  let friends = []; // Friend[]
  let blocked = []; // oldest first
  // id -> its name when blocked. A file field of its own: phase A builds read
  // `blocked` as plain ids and leave anything else alone.
  let blockedNames = new Map();
  let readOnly = false;
  let dirty = false;
  let timer = null;

  function warn(message, error) {
    // Only the error code: messages may carry paths or data.
    console.warn(message, error && error.code ? error.code : "");
  }

  function quarantine() {
    try {
      fs.renameSync(filePath, `${filePath}.corrupt-${now()}`);
    } catch (error) {
      warn("Clawd: friends file could not be quarantined", error);
    }
  }

  function load() {
    if (!filePath) return;
    let text;
    try {
      if (fs.statSync(filePath).size > MAX_BYTES) {
        quarantine();
        return;
      }
      text = fs.readFileSync(filePath, "utf8");
    } catch (error) {
      if (!error || error.code !== "ENOENT") {
        // The file may be fine but unreadable right now: never overwrite it.
        readOnly = true;
        warn("Clawd: friends file could not be read", error);
      }
      return;
    }
    let raw;
    try {
      raw = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch {
      raw = null;
    }
    if (!isObject(raw) || !Number.isInteger(raw.version) || raw.version < 1) {
      quarantine();
      return;
    }
    if (raw.version > FILE_VERSION) {
      // Written by a newer build: never touch it.
      readOnly = true;
      return;
    }
    if (!validIdentity(raw.identity) || !Array.isArray(raw.friends) || !Array.isArray(raw.blocked)) {
      quarantine();
      return;
    }
    identity = { publicKey: raw.identity.publicKey, privateKey: raw.identity.privateKey };
    const seen = new Set();
    for (const item of raw.friends) {
      const friend = normalizeFriend(item, now());
      if (!friend || seen.has(friend.id) || friends.length >= MAX_FRIENDS) continue;
      seen.add(friend.id);
      friends.push(friend);
    }
    for (const id of raw.blocked) {
      if (typeof id === "string" && ID_RE.test(id) && !blocked.includes(id)) blocked.push(id);
    }
    blocked = blocked.slice(-MAX_BLOCKED);
    friends = friends.filter((f) => !blocked.includes(f.id));
    // A name that is missing or junk shows as "Clawd": never a reason to quarantine.
    if (isObject(raw.blockedNames)) {
      for (const id of blocked) {
        if (!Object.prototype.hasOwnProperty.call(raw.blockedNames, id)) continue;
        const name = cleanNameText(raw.blockedNames[id]);
        if (name) blockedNames.set(id, name);
      }
      trimBlockedNames();
    }
  }

  // Only the newest blocked ids keep a name.
  function trimBlockedNames() {
    const keep = new Set(blocked.slice(-MAX_BLOCKED_NAMES));
    for (const id of [...blockedNames.keys()]) if (!keep.has(id)) blockedNames.delete(id);
  }

  function clearTimer_() {
    if (timer) {
      clearTimer(timer);
      timer = null;
    }
  }

  function serialize() {
    return JSON.stringify({ version: FILE_VERSION, identity, friends, blocked, blockedNames: Object.fromEntries(blockedNames) });
  }

  // load() quarantines a file over MAX_BYTES, so none is ever written: the
  // names of the oldest blocks go first (they then show as "Clawd"), and if
  // that is not enough, null: the file on disk stays as it was.
  function fittingBody() {
    let body = serialize();
    if (Buffer.byteLength(body, "utf8") <= MAX_BYTES) return body;
    for (const id of blocked) {
      if (!blockedNames.delete(id)) continue;
      body = serialize();
      if (Buffer.byteLength(body, "utf8") <= MAX_BYTES) return body;
    }
    return null;
  }

  function flush() {
    clearTimer_();
    if (!dirty || !filePath) return;
    if (readOnly || !identity) {
      dirty = false;
      return;
    }
    const body = fittingBody();
    if (body === null) {
      // Still dirty: the next flush tries again, once something got smaller.
      warn("Clawd: friends not saved, the file would be over 32 KB");
      return;
    }
    const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(tmpPath, body, { encoding: "utf8", mode: 0o600, flag: "wx" });
      fs.renameSync(tmpPath, filePath);
      dirty = false;
    } catch (error) {
      try { fs.unlinkSync(tmpPath); } catch {}
      warn("Clawd: friends could not be saved", error);
    }
  }

  function saveNow() {
    dirty = true;
    flush();
  }

  function saveLater() {
    dirty = true;
    if (readOnly || timer) return;
    timer = setTimer(() => {
      timer = null;
      flush();
    }, DEBOUNCE_MS);
    if (timer && typeof timer.unref === "function") timer.unref();
  }

  function getIdentity() {
    if (!identity) {
      identity = createIdentity();
      saveNow();
    }
    return { id: identityId(identity.publicKey), publicKey: identity.publicKey, privateKey: identity.privateKey };
  }

  function list() {
    return friends.map(publicView);
  }

  function get(id) {
    const friend = friends.find((f) => f.id === id);
    return friend ? copyFriend(friend) : null;
  }

  function isBlocked(id) {
    return blocked.includes(id);
  }

  function add(raw) {
    const friend = normalizeFriend(raw, now());
    if (!friend || isBlocked(friend.id)) return false;
    const index = friends.findIndex((f) => f.id === friend.id);
    if (index === -1 && friends.length >= MAX_FRIENDS) return false;
    getIdentity();
    if (index === -1) friends.push(friend);
    else friends[index] = friend;
    saveNow();
    return true;
  }

  function update(id, patch) {
    const friend = friends.find((f) => f.id === id);
    if (!friend) return false;
    if (!isObject(patch)) return true;
    for (const key of UPDATABLE) {
      if (!(key in patch)) continue;
      const value = patch[key];
      if (key === "name") friend.name = cleanName(value);
      else if (key === "address" && (value === null || (typeof value === "string" && value.length <= 255))) friend.address = value;
      else if (key === "points" && isCount(value)) friend.points = value;
      else if (key === "counts") {
        const counts = sanitizeCounts(value);
        if (counts) friend.counts = counts;
      } else if (key === "lastVisitAt" && (value === null || isCount(value))) friend.lastVisitAt = value;
      else if (key === "today" && (value === null || sanitizeToday(value))) friend.today = sanitizeToday(value);
      else if (key === "recordBall" && isCount(value)) friend.recordBall = value;
      else if (key === "side" && (value === null || cleanSide(value))) friend.side = value;
    }
    saveLater();
    return true;
  }

  // A new pairing with a friend we already have: points, counts and dates stay.
  function rekey(id, args) {
    const friend = friends.find((f) => f.id === id);
    if (!friend || !isObject(args)) return false;
    const { publicKey, pairKey, name, address } = args;
    if (!isBase64(pairKey) || !validId(id, publicKey)) return false;
    if (address !== undefined && address !== null && (typeof address !== "string" || address.length > 255)) return false;
    friend.publicKey = publicKey;
    friend.pairKey = pairKey;
    if (name !== undefined) friend.name = cleanName(name);
    if (address !== undefined) friend.address = address;
    saveNow();
    return true;
  }

  function remove(id) {
    const index = friends.findIndex((f) => f.id === id);
    if (index === -1) return false;
    friends.splice(index, 1);
    saveNow();
    return true;
  }

  // `name`: what that Clawd was called, for the Settings list. A friend
  // blocked from its row keeps its own name when none is given.
  function block(id, name) {
    if (typeof id !== "string" || !ID_RE.test(id)) return false;
    getIdentity();
    const friend = friends.find((f) => f.id === id);
    const known = cleanNameText(name) || (friend ? friend.name : "");
    friends = friends.filter((f) => f.id !== id);
    blocked = blocked.filter((b) => b !== id);
    blocked.push(id);
    if (blocked.length > MAX_BLOCKED) blocked = blocked.slice(-MAX_BLOCKED);
    blockedNames.delete(id);
    if (known) blockedNames.set(id, known);
    trimBlockedNames();
    saveNow();
    return true;
  }

  // Unblocking never makes a friend again: that Clawd can be seen nearby and
  // invite again, nothing more. False when the id was not blocked.
  function unblock(id) {
    if (!isBlocked(id)) return false;
    blocked = blocked.filter((b) => b !== id);
    blockedNames.delete(id);
    saveNow();
    return true;
  }

  // Newest first, with the name each had ("Clawd" when none is known).
  function blockedList() {
    return blocked.map((id) => ({ id, name: cleanName(blockedNames.get(id)) })).reverse();
  }

  // True when the file must never be written: unreadable, or from a newer build.
  function isReadOnly() {
    return readOnly;
  }

  load();

  return {
    identity: getIdentity, list, get, add, update, rekey, remove, block, unblock, blockedList, isBlocked, flush, isReadOnly,
  };
}

module.exports = { createFriendsStore };
