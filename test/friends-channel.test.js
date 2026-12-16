"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  createIdentity, identityId, randomNonce, commitOf,
  pairingCode, derivePairKey, createSession,
} = require("../src/friends/friends-channel");

function sessionKey() {
  return { pairKey: Buffer.alloc(32, 7).toString("base64"), nonceClient: randomNonce(), nonceServer: randomNonce() };
}

test("both ends reach the same code and key, a third one does not", () => {
  const a = createIdentity(), b = createIdentity(), eve = createIdentity();
  const [rA, rB] = [randomNonce(), randomNonce()];
  assert.match(pairingCode({ pubA: a.publicKey, pubB: b.publicKey, rA, rB }), /^\d{6}$/);
  assert.notEqual(pairingCode({ pubA: a.publicKey, pubB: eve.publicKey, rA, rB }), pairingCode({ pubA: a.publicKey, pubB: b.publicKey, rA, rB }));
  const ka = derivePairKey({ privateKey: a.privateKey, peerPublicKey: b.publicKey, rA, rB });
  assert.equal(ka, derivePairKey({ privateKey: b.privateKey, peerPublicKey: a.publicKey, rA, rB }));
  assert.notEqual(ka, derivePairKey({ privateKey: eve.privateKey, peerPublicKey: a.publicKey, rA, rB }));
});

test("frames open once, in order, at the right end only", () => {
  const key = sessionKey();
  const client = createSession({ ...key, role: "client" }), server = createSession({ ...key, role: "server" });
  const [one, two] = [client.seal({ t: "wave" }), client.seal({ t: "party" })];
  assert.ok(!one.includes("wave"));
  assert.equal(createSession({ ...key, role: "server" }).open(two), null, "skipped a frame");
  assert.deepEqual(server.open(one), { t: "wave" });
  assert.equal(server.open(one), null, "replayed");
  assert.equal(client.open(client.seal({ t: "ping" })), null, "reflected");
  const bent = Buffer.from(client.seal({ t: "ping" }), "base64"); bent[0] ^= 1;
  assert.equal(createSession({ ...key, role: "server" }).open(bent.toString("base64")), null);
  assert.equal(createSession({ ...key, nonceServer: randomNonce(), role: "server" }).open(one), null, "another session");
});

test("key encodings and identity id", () => {
  const a = createIdentity();
  assert.equal(Buffer.from(a.publicKey, "base64").length, 44);
  assert.equal(Buffer.from(randomNonce(), "base64").length, 32);
  const id = identityId(a.publicKey);
  assert.match(id, /^[0-9a-f]{16}$/);
  const expected = crypto.createHash("sha256").update(Buffer.from(a.publicKey, "base64")).digest("hex").slice(0, 16);
  assert.equal(id, expected);
  assert.notEqual(id, identityId(createIdentity().publicKey));
});

test("commitOf binds the key and the random value", () => {
  const a = createIdentity(), r = randomNonce();
  const c = commitOf(a.publicKey, r);
  assert.equal(Buffer.from(c, "base64").length, 32);
  assert.equal(c, commitOf(a.publicKey, r));
  assert.notEqual(c, commitOf(a.publicKey, randomNonce()));
  assert.notEqual(c, commitOf(createIdentity().publicKey, r));
});

test("pairing code keeps leading zeros", () => {
  const a = createIdentity(), b = createIdentity();
  const seen = new Set();
  for (let i = 0; i < 400; i++) {
    const code = pairingCode({ pubA: a.publicKey, pubB: b.publicKey, rA: randomNonce(), rB: randomNonce() });
    assert.match(code, /^\d{6}$/);
    seen.add(code[0]);
  }
  assert.ok(seen.has("0"), "a code starting with 0 shows up");
});

test("pairing code follows the spec formula", () => {
  const a = createIdentity(), b = createIdentity(), rA = randomNonce(), rB = randomNonce();
  const h = crypto.createHash("sha256")
    .update("clawd-code")
    .update(Buffer.from(a.publicKey, "base64")).update(Buffer.from(b.publicKey, "base64"))
    .update(Buffer.from(rA, "base64")).update(Buffer.from(rB, "base64")).digest();
  const expected = String(h.readUInt32BE(0) % 1_000_000).padStart(6, "0");
  assert.equal(pairingCode({ pubA: a.publicKey, pubB: b.publicKey, rA, rB }), expected);
});

test("pair key is 32 bytes and depends on the order of r values", () => {
  const a = createIdentity(), b = createIdentity(), rA = randomNonce(), rB = randomNonce();
  const k = derivePairKey({ privateKey: a.privateKey, peerPublicKey: b.publicKey, rA, rB });
  assert.equal(Buffer.from(k, "base64").length, 32);
  assert.notEqual(k, derivePairKey({ privateKey: a.privateKey, peerPublicKey: b.publicKey, rA: rB, rB: rA }));
});

test("a failed open shuts the session for good", () => {
  const key = sessionKey();
  const client = createSession({ ...key, role: "client" }), server = createSession({ ...key, role: "server" });
  const good = client.seal({ t: "wave" });
  assert.equal(server.open("not base64 !!"), null);
  assert.equal(server.open(good), null, "refused after a failure");
});

test("open never throws and rejects odd input", () => {
  const key = sessionKey();
  const mk = () => createSession({ ...key, role: "server" });
  for (const bad of [undefined, null, 5, {}, "", "AAAA", "%%%"]) assert.equal(mk().open(bad), null);
});

test("oversize frames are refused before decoding", () => {
  const key = sessionKey();
  const client = createSession({ ...key, role: "client" }), server = createSession({ ...key, role: "server" });
  const frame = client.seal({ t: "wave" });
  assert.equal(server.open("A".repeat(8 * 1024 + 1)), null);
  assert.equal(server.open(frame), null, "oversize counted as a failure");
});

test("seal and open round trip both ways, JSON that is not an object is refused", () => {
  const key = sessionKey();
  const client = createSession({ ...key, role: "client" }), server = createSession({ ...key, role: "server" });
  assert.deepEqual(client.open(server.seal({ t: "pong", n: 1 })), { t: "pong", n: 1 });
  assert.deepEqual(server.open(client.seal({ t: "ping" })), { t: "ping" });
  // Craft a valid frame holding a non-object, built with the same keys.
  const c2 = createSession({ ...key, role: "client" });
  const s2 = createSession({ ...key, role: "server" });
  assert.throws(() => c2.seal("text"), TypeError);
  assert.throws(() => c2.seal([1]), TypeError);
  assert.deepEqual(s2.open(c2.seal({ ok: true })), { ok: true });
});

test("a valid frame carrying a non-object is refused", () => {
  const key = sessionKey();
  const pk = Buffer.from(key.pairKey, "base64");
  const salt = Buffer.concat([Buffer.from(key.nonceClient, "base64"), Buffer.from(key.nonceServer, "base64")]);
  const c2s = Buffer.from(crypto.hkdfSync("sha256", pk, salt, "clawd-friends/1 c2s", 32));
  const iv = Buffer.concat([Buffer.alloc(4), Buffer.alloc(8)]);
  const cipher = crypto.createCipheriv("aes-256-gcm", c2s, iv);
  const frame = Buffer.concat([cipher.update("[1,2]"), cipher.final(), cipher.getAuthTag()]).toString("base64");
  assert.equal(createSession({ ...key, role: "server" }).open(frame), null);
});

test("bad inputs throw TypeError", () => {
  const a = createIdentity(), r = randomNonce();
  assert.throws(() => identityId("nope"), TypeError);
  assert.throws(() => identityId(5), TypeError);
  assert.throws(() => commitOf(a.publicKey, "AAAA"), TypeError);
  assert.throws(() => commitOf(a.privateKey, r), TypeError);
  assert.throws(() => pairingCode({ pubA: a.publicKey, pubB: undefined, rA: r, rB: r }), TypeError);
  assert.throws(() => derivePairKey({ privateKey: a.publicKey, peerPublicKey: a.publicKey, rA: r, rB: r }), TypeError);
  assert.throws(() => derivePairKey({ privateKey: a.privateKey, peerPublicKey: a.publicKey, rA: r }), TypeError);
  const key = sessionKey();
  assert.throws(() => createSession({ ...key, role: "other" }), TypeError);
  assert.throws(() => createSession({ ...key, pairKey: "AAAA", role: "client" }), TypeError);
  assert.throws(() => createSession({ ...key, nonceClient: 3, role: "client" }), TypeError);
  assert.throws(() => createSession(null), TypeError);
});

test("a seal that fails does not use up a frame number", () => {
  const key = sessionKey();
  const client = createSession({ ...key, role: "client" }), server = createSession({ ...key, role: "server" });
  const loop = { t: "wave" }; loop.self = loop;
  assert.throws(() => client.seal(loop));
  assert.throws(() => client.seal({ t: "wave", n: 1n }));
  assert.deepEqual(server.open(client.seal({ t: "wave" })), { t: "wave" });
});

test("a message that turns into no JSON at all does not use up a frame number", () => {
  const key = sessionKey();
  const client = createSession({ ...key, role: "client" }), server = createSession({ ...key, role: "server" });
  assert.throws(() => client.seal({ toJSON: () => undefined }), TypeError);
  assert.deepEqual(server.open(client.seal({ t: "wave" })), { t: "wave" });
});
