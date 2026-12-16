"use strict";

// Keys, the pairing code and sealed frames for Clawd friends. Pure crypto, no
// I/O. Keys and values are base64 strings; bad arguments are programmer errors
// and throw TypeError, except open(), which never throws.

const crypto = require("node:crypto");

const PUBLIC_KEY_BYTES = 44; // X25519 SPKI DER
const PRIVATE_KEY_BYTES = 48; // X25519 PKCS8 DER
const RANDOM_BYTES = 32;
const TAG_BYTES = 16;
const MAX_FRAME_CHARS = 8 * 1024;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const LABEL_PAIR = "clawd-friends/1 pair";
const LABEL_C2S = "clawd-friends/1 c2s";
const LABEL_S2C = "clawd-friends/1 s2c";
const LABEL_CODE = "clawd-code";

// Strict base64 (Buffer.from alone would skip bad characters) of an exact size.
function decode(value, bytes, what) {
  if (typeof value !== "string" || !BASE64_RE.test(value)) throw new TypeError(`${what} must be base64`);
  const buf = Buffer.from(value, "base64");
  if (buf.length !== bytes) throw new TypeError(`${what} must be ${bytes} bytes`);
  return buf;
}

function publicBytes(value, what) {
  const buf = decode(value, PUBLIC_KEY_BYTES, what);
  try {
    if (crypto.createPublicKey({ key: buf, format: "der", type: "spki" }).asymmetricKeyType !== "x25519") throw new Error();
  } catch {
    throw new TypeError(`${what} must be an X25519 public key`);
  }
  return buf;
}

function privateBytes(value, what) {
  const buf = decode(value, PRIVATE_KEY_BYTES, what);
  try {
    if (crypto.createPrivateKey({ key: buf, format: "der", type: "pkcs8" }).asymmetricKeyType !== "x25519") throw new Error();
  } catch {
    throw new TypeError(`${what} must be an X25519 private key`);
  }
  return buf;
}

function randomBytes(value, what) {
  return decode(value, RANDOM_BYTES, what);
}

function requireObject(value, what) {
  if (!value || typeof value !== "object") throw new TypeError(`${what} must be an object`);
  return value;
}

function sha256(...parts) {
  const hash = crypto.createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest();
}

function hkdf(ikm, salt, info) {
  return Buffer.from(crypto.hkdfSync("sha256", ikm, salt, info, 32));
}

function createIdentity() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
  return {
    publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
  };
}

function identityId(publicKey) {
  return sha256(publicBytes(publicKey, "publicKey")).toString("hex").slice(0, 16);
}

function randomNonce() {
  return crypto.randomBytes(RANDOM_BYTES).toString("base64");
}

function commitOf(publicKey, r) {
  return sha256(publicBytes(publicKey, "publicKey"), randomBytes(r, "r")).toString("base64");
}

function pairingCode(args) {
  const { pubA, pubB, rA, rB } = requireObject(args, "pairingCode arguments");
  const digest = sha256(
    LABEL_CODE,
    publicBytes(pubA, "pubA"), publicBytes(pubB, "pubB"),
    randomBytes(rA, "rA"), randomBytes(rB, "rB"),
  );
  return String(digest.readUInt32BE(0) % 1_000_000).padStart(6, "0");
}

// rA/rB are always in inviter/invitee order, so both ends get the same key.
function derivePairKey(args) {
  const { privateKey, peerPublicKey, rA, rB } = requireObject(args, "derivePairKey arguments");
  const priv = crypto.createPrivateKey({ key: privateBytes(privateKey, "privateKey"), format: "der", type: "pkcs8" });
  const pub = crypto.createPublicKey({ key: publicBytes(peerPublicKey, "peerPublicKey"), format: "der", type: "spki" });
  const shared = crypto.diffieHellman({ privateKey: priv, publicKey: pub });
  const salt = Buffer.concat([randomBytes(rA, "rA"), randomBytes(rB, "rB")]);
  return hkdf(shared, salt, LABEL_PAIR).toString("base64");
}

function ivFor(counter) {
  const iv = Buffer.alloc(12);
  iv.writeBigUInt64BE(BigInt(counter), 4);
  return iv;
}

function createSession(args) {
  const { pairKey, nonceClient, nonceServer, role } = requireObject(args, "createSession arguments");
  if (role !== "client" && role !== "server") throw new TypeError("role must be client or server");
  const ikm = decode(pairKey, 32, "pairKey");
  const salt = Buffer.concat([randomBytes(nonceClient, "nonceClient"), randomBytes(nonceServer, "nonceServer")]);
  const c2s = hkdf(ikm, salt, LABEL_C2S);
  const s2c = hkdf(ikm, salt, LABEL_S2C);
  const sealKey = role === "client" ? c2s : s2c;
  const openKey = role === "client" ? s2c : c2s;
  let sent = 0;
  let received = 0;
  let broken = false;

  function seal(message) {
    if (!message || typeof message !== "object" || Array.isArray(message)) throw new TypeError("message must be an object");
    // Stringify first: a throw here must not use up a frame number.
    const text = JSON.stringify(message);
    if (typeof text !== "string") throw new TypeError("message must turn into JSON");
    const cipher = crypto.createCipheriv("aes-256-gcm", sealKey, ivFor(sent++));
    const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return Buffer.concat([body, cipher.getAuthTag()]).toString("base64");
  }

  function open(frame) {
    if (broken) return null;
    try {
      if (typeof frame !== "string" || frame.length > MAX_FRAME_CHARS || !BASE64_RE.test(frame)) throw new Error("frame");
      const raw = Buffer.from(frame, "base64");
      if (raw.length < TAG_BYTES) throw new Error("short");
      const decipher = crypto.createDecipheriv("aes-256-gcm", openKey, ivFor(received));
      decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
      const plain = Buffer.concat([decipher.update(raw.subarray(0, raw.length - TAG_BYTES)), decipher.final()]);
      const message = JSON.parse(plain.toString("utf8"));
      if (!message || typeof message !== "object" || Array.isArray(message)) throw new Error("shape");
      received += 1;
      return message;
    } catch {
      // One bad frame means the stream is out of step or tampered with.
      broken = true;
      return null;
    }
  }

  return { seal, open };
}

module.exports = { createIdentity, identityId, randomNonce, commitOf, pairingCode, derivePairKey, createSession };
