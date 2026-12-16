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

// A frozen wire vector. alive-1.7.0.15 shipped this format and installed
// Clawds speak it: the labels ("clawd-friends/1 pair", "clawd-friends/1 c2s",
// "clawd-friends/1 s2c", "clawd-code"), the salt order (rA ‖ rB for the pair
// key, nonceClient ‖ nonceServer for the session keys), the IV (4 zero bytes ‖
// the frame counter as 8 bytes, big-endian, counted per direction) and a frame
// as AES-256-GCM body ‖ 16-byte tag. If this test fails, the wire changed:
// never edit these literals to make it pass. Everything is reached through
// what friends-channel.js exports; the session keys and IVs are proven by
// opening the channel's own frames with them.
test("the wire format alive.15 shipped stays byte for byte", () => {
  const hex = (b64) => Buffer.from(b64, "base64").toString("hex");
  const b64 = (h) => Buffer.from(h, "hex").toString("base64");
  const run = (start) => Buffer.from(Array.from({ length: 32 }, (_, i) => (start + i) & 0xff));
  const PKCS8_X25519 = Buffer.from("302e020100300506032b656e04220420", "hex");
  const privateKey = (start) => Buffer.concat([PKCS8_X25519, run(start)]).toString("base64");
  const publicOf = (priv) => crypto.createPublicKey(crypto.createPrivateKey({
    key: Buffer.from(priv, "base64"), format: "der", type: "pkcs8",
  })).export({ format: "der", type: "spki" }).toString("base64");

  // Inputs: the inviter A and the invitee B, from fixed 32-byte values.
  const privA = privateKey(0x01);
  const privB = privateKey(0x41);
  const pubA = publicOf(privA);
  const pubB = publicOf(privB);
  const rA = run(0x81).toString("base64");
  const rB = run(0xa1).toString("base64");
  const nonceClient = run(0xc1).toString("base64");
  const nonceServer = run(0xe1).toString("base64");

  const V = {
    pubA: "302a300506032b656e03210007a37cbc142093c8b755dc1b10e86cb426374ad16aa853ed0bdfc0b2b86d1c7c",
    pubB: "302a300506032b656e03210064b101b1d0be5a8704bd078f9895001fc03e8e9f9522f188dd128d9846d48466",
    idA: "ef1f7d8ef0ab699b",
    idB: "32d3a8cce675a205",
    commitA: "07ce35ad721269ec311a283141bf7ab3818f1ceeee5867e56645112d70d4bba6",
    code: "964337",
    pairKey: "f6e45d3714b19c90edc8beb1e98a7c144a7fa51f824f349d813cda840f5aeb95",
    c2s: "95edc95075b7569244f1e8e93f9638bcf16dfbcb72c635ef0c957318ca6c28e6",
    s2c: "c6e202430a6be75b97940f0b387640ad180bfd4ec4213d8ea33174ee95e015fc",
    iv: {
      c2s: ["000000000000000000000000", "000000000000000000000001"],
      s2c: ["000000000000000000000000", "000000000000000000000001"],
    },
    // Client to server {"t":"wave"} then {"t":"party"}; server to client {"t":"ping"} then {"t":"pong"}.
    sealed: {
      c2s: ["6dc19f3b3f71b6da72d75f53c8c41e4a52695fa59cf8ce0f4f9bc11c",
        "444d0d86ee38d9c5a1477fe73afe9e173b166df5374d45bd87a0abddf6"],
      s2c: ["6497c639b84dd27b7020b1d66ed1a9580a9dc5fe52ba7f6694503e7c",
        "60f899c569e9c3cfc4de7f640eede6cb4dc4d8187876d3e84c6e96f8"],
    },
  };
  const messages = { c2s: [{ t: "wave" }, { t: "party" }], s2c: [{ t: "ping" }, { t: "pong" }] };

  assert.deepEqual([hex(pubA), hex(pubB)], [V.pubA, V.pubB]);
  assert.deepEqual([identityId(pubA), identityId(pubB)], [V.idA, V.idB]);
  assert.equal(hex(commitOf(pubA, rA)), V.commitA);
  assert.equal(pairingCode({ pubA, pubB, rA, rB }), V.code);
  const pairKey = derivePairKey({ privateKey: privA, peerPublicKey: pubB, rA, rB });
  assert.equal(hex(pairKey), V.pairKey);
  assert.equal(hex(derivePairKey({ privateKey: privB, peerPublicKey: pubA, rA, rB })), V.pairKey, "both ends");

  // The session keys follow the documented formula...
  const salt = Buffer.concat([Buffer.from(nonceClient, "base64"), Buffer.from(nonceServer, "base64")]);
  for (const dir of ["c2s", "s2c"]) {
    const key = Buffer.from(crypto.hkdfSync("sha256", Buffer.from(pairKey, "base64"), salt, `clawd-friends/1 ${dir}`, 32));
    assert.equal(key.toString("hex"), V[dir], dir);
  }

  // ...and the channel's frames are exactly those keys and IVs at work.
  const ends = {
    c2s: [createSession({ pairKey, nonceClient, nonceServer, role: "client" }),
      createSession({ pairKey, nonceClient, nonceServer, role: "server" })],
    s2c: [createSession({ pairKey, nonceClient, nonceServer, role: "server" }),
      createSession({ pairKey, nonceClient, nonceServer, role: "client" })],
  };
  for (const dir of ["c2s", "s2c"]) {
    const [sender, receiver] = ends[dir];
    for (const n of [0, 1]) {
      const frame = sender.seal(messages[dir][n]);
      assert.equal(hex(frame), V.sealed[dir][n], `${dir} frame ${n}`);
      const raw = Buffer.from(frame, "base64");
      const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(V[dir], "hex"), Buffer.from(V.iv[dir][n], "hex"));
      decipher.setAuthTag(raw.subarray(raw.length - 16));
      const plain = Buffer.concat([decipher.update(raw.subarray(0, raw.length - 16)), decipher.final()]).toString("utf8");
      assert.equal(plain, JSON.stringify(messages[dir][n]), `${dir} frame ${n} opens with its key and IV`);
      assert.deepEqual(receiver.open(b64(V.sealed[dir][n])), messages[dir][n], `${dir} frame ${n} opens at the other end`);
    }
  }
});
