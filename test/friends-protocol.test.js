"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  MAX_MESSAGE_BYTES, MULTICAST, PORTS, PROTOCOL_VERSION, WS_PATH,
  buildAnnouncement, cleanName, parseAnnouncement, parseMessage, sanitizeProfile,
} = require("../src/friends/friends-protocol");

test("an announcement survives the trip and nothing else is taken for one", () => {
  const self = { id: "00112233aabbccdd", name: "Clawd do Allan", port: 23390 };
  assert.deepEqual(parseAnnouncement(buildAnnouncement(self)), self);
  assert.deepEqual(parseAnnouncement(buildAnnouncement({ id: self.id, bye: true })), { id: self.id, bye: true });
  assert.ok(buildAnnouncement({ ...self, name: "🦀".repeat(24) }).length <= 300);
  for (const bad of ["", "{}", "[1]", "null", '{"clawd":1,"id":"x","port":23390}',
    '{"clawd":1,"id":"00112233aabbccdd","port":80}', "x".repeat(2000)]) {
    assert.equal(parseAnnouncement(Buffer.from(bad)), null, bad.slice(0, 40));
  }
});

test("announcements reject a wrong version, id case, port type and size", () => {
  const ok = { clawd: 1, id: "00112233aabbccdd", name: "A", port: 23390 };
  const parse = (o) => parseAnnouncement(Buffer.from(JSON.stringify(o)));
  assert.ok(parse(ok));
  assert.equal(parse({ ...ok, clawd: 2 }), null);
  assert.equal(parse({ ...ok, id: "00112233AABBCCDD" }), null);
  assert.equal(parse({ ...ok, port: 23390.5 }), null);
  assert.equal(parse({ ...ok, port: "23390" }), null);
  assert.equal(parse({ ...ok, port: 65536 }), null);
  assert.ok(parse({ ...ok, port: 1024 }) && parse({ ...ok, port: 65535 }));
  assert.equal(parse({ ...ok, name: "x".repeat(600) }), null); // over 512 bytes
});

test("a built announcement never cuts a code point in half", () => {
  // Many combining marks make the name huge in bytes yet short in code points.
  const name = "a" + "́".repeat(23);
  const buf = buildAnnouncement({ id: "00112233aabbccdd", name, port: 23390 });
  assert.ok(buf.length <= 300);
  assert.equal(JSON.parse(buf.toString()).name, name);
  const wide = "\u{10FFFF}".repeat(24); // 4 bytes each, JSON keeps them raw
  const out = buildAnnouncement({ id: "00112233aabbccdd", name: wide, port: 23390 });
  assert.ok(out.length <= 300);
  assert.ok(!out.toString("utf8").includes("�"));
});

test("names are short, visible and harmless", () => {
  assert.equal(cleanName("  Bob \n\u202e evil  "), "Bob evil");
  assert.equal(cleanName("<img src=x>"), "<img src=x>"); // text, the page never parses it
  assert.equal(cleanName(" \t "), "Clawd");
  assert.equal([...cleanName("🦀".repeat(40))].length, 24); // never half an emoji
  assert.equal(cleanName("a\u200bb\u0007c\u0085d\ufeffe"), "abc de"); // marks vanish, whitespace stays one space
  assert.equal(cleanName("\u200b\u202e"), "Clawd");
  assert.equal(cleanName(42), "Clawd");
  assert.equal(cleanName(null), "Clawd");
});

test("a profile keeps what this version knows", () => {
  assert.deepEqual(sanitizeProfile({ name: "Bob", personality: "shy", mood: "content", visits: 1,
    look: { head: "crown", eyes: "x-ray-specs", tint: "midnight" }, email: "x@y" }),
    { name: "Bob", personality: "shy", mood: "content", visits: false, look: { head: "crown", tint: "midnight" } });
  assert.equal(sanitizeProfile({ personality: "evil" }).personality, "balanced");
  assert.equal(sanitizeProfile({ mood: "furious" }).mood, "neutral");
  assert.equal(sanitizeProfile({}).mood, "neutral");
  assert.equal(sanitizeProfile({ visits: true }).visits, true);
  assert.equal(sanitizeProfile(null).name, "Clawd");
});

test("a profile message is the sanitized profile with its type", () => {
  assert.deepEqual(parseMessage({ t: "profile", name: "Bob", mood: "tired", extra: 1 }),
    { t: "profile", ...sanitizeProfile({ name: "Bob", mood: "tired" }) });
});

test("messages: known types only, known fields only", () => {
  assert.deepEqual(parseMessage({ t: "wave", extra: 1 }), { t: "wave" });
  assert.deepEqual(parseMessage({ t: "visit-no", visitId: "v-1", reason: "busy" }), { t: "visit-no", visitId: "v-1", reason: "busy" });
  assert.equal(parseMessage({ t: "visit-no", visitId: "v-1", reason: "because" }).reason, "busy");
  assert.equal(parseMessage({ t: "visit-no", visitId: "v-1", reason: "off" }).reason, "off");
  for (const bad of [null, [], {}, { t: "constructor" }, { t: "visit-ask", visitId: 3, mode: "box" }, { t: "ball", rally: "r", n: 1, y: 2, speed: 0.5 }]) {
    assert.equal(parseMessage(bad), null, JSON.stringify(bad));
  }
});

test("prototype keys are not message types", () => {
  for (const t of ["constructor", "toString", "hasOwnProperty", "valueOf"]) {
    assert.equal(parseMessage({ t }), null, t);
  }
  assert.equal(parseMessage(JSON.parse('{"t":"__proto__"}')), null);
  assert.equal(parseMessage(JSON.parse('{"__proto__":{"t":"wave"}}')), null);
});

test("every plain type parses to just its type", () => {
  for (const t of ["ping", "pong", "bye", "unfriend", "wave", "party", "hat-back"]) {
    assert.deepEqual(parseMessage({ t, junk: "x" }), { t });
  }
});

test("visit messages keep only valid ids and modes", () => {
  assert.deepEqual(parseMessage({ t: "visit-ask", visitId: "abc-1", mode: "thrown", x: 1 }), { t: "visit-ask", visitId: "abc-1", mode: "thrown" });
  assert.equal(parseMessage({ t: "visit-ask", visitId: "abc-1", mode: "fly" }), null);
  for (const t of ["visit-yes", "visit-start", "visit-cancel", "visit-recall", "visit-no"]) {
    assert.equal(parseMessage({ t, visitId: "UPPER" }), null, t);
    assert.equal(parseMessage({ t, visitId: "x".repeat(33) }), null, t);
    assert.equal(parseMessage({ t, visitId: "" }), null, t);
    assert.equal(parseMessage({ t, visitId: "ok-1" }).visitId, "ok-1", t);
  }
});

test("visit-home validates skits and falls back to no hat", () => {
  const base = { t: "visit-home", visitId: "v1", skits: ["nap", "dance2"] };
  assert.deepEqual(parseMessage({ ...base, hat: "crown" }), { ...base, hat: "crown" });
  assert.equal(parseMessage({ ...base, hat: "not-a-hat" }).hat, null);
  assert.equal(parseMessage({ ...base, hat: 7 }).hat, null);
  assert.equal(parseMessage(base).hat, null);
  assert.equal(parseMessage({ ...base, skits: ["Nap"] }), null);
  assert.equal(parseMessage({ ...base, skits: "nap" }), null);
  assert.equal(parseMessage({ ...base, skits: Array(9).fill("nap") }), null);
  assert.equal(parseMessage({ ...base, skits: Array(8).fill("nap") }).skits.length, 8);
});

test("ball messages bound their numbers", () => {
  const ball = { t: "ball", rally: "r-1", n: 3, y: 0.5, speed: 1 };
  assert.deepEqual(parseMessage({ ...ball, z: 1 }), ball);
  for (const patch of [{ n: 0 }, { n: 10001 }, { n: 1.5 }, { y: -0.1 }, { y: NaN }, { speed: 1.1 }, { speed: "1" }, { rally: "R" }]) {
    assert.equal(parseMessage({ ...ball, ...patch }), null, JSON.stringify(patch));
  }
  assert.deepEqual(parseMessage({ t: "ball-end", rally: "r-1", n: 10000, q: 1 }), { t: "ball-end", rally: "r-1", n: 10000 });
  assert.equal(parseMessage({ t: "ball-end", rally: "r-1" }), null);
});

test("constants match the spec", () => {
  assert.equal(PROTOCOL_VERSION, 1);
  assert.deepEqual({ ...MULTICAST }, { group: "239.255.71.77", port: 23395 });
  assert.deepEqual([...PORTS], [23390, 23391, 23392, 23393, 23394]);
  assert.equal(WS_PATH, "/clawd-friends");
  assert.equal(MAX_MESSAGE_BYTES, 4096);
});
