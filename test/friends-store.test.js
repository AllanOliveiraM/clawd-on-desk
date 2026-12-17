"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createFriendsStore } = require("../src/friends/friends-store");
const { createIdentity, identityId } = require("../src/friends/friends-channel");
const { POINTS } = require("../src/friends/friends-friendship");

function tmpFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawd-friends-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "sub", "friends.json");
}

function makeFriend(extra = {}) {
  const { publicKey } = createIdentity();
  return { id: identityId(publicKey), name: "Pip", publicKey, pairKey: "c2VjcmV0", address: "192.168.0.7:5000", ...extra };
}

function fakeTimers() {
  const timers = [];
  return {
    timers,
    setTimeout: (fn, ms) => { const h = { fn, ms, cleared: false }; timers.push(h); return h; },
    clearTimeout: (h) => { h.cleared = true; },
  };
}

test("identity is created once and survives a reload", (t) => {
  const file = tmpFile(t);
  const a = createFriendsStore({ filePath: file }).identity();
  assert.equal(a.id, identityId(a.publicKey));
  assert.match(a.id, /^[0-9a-f]{16}$/);
  const store = createFriendsStore({ filePath: file });
  assert.deepEqual(store.identity(), a);
  assert.deepEqual(store.identity(), a);
});

test("the file is 0600 and written through a rename", (t) => {
  const file = tmpFile(t);
  const store = createFriendsStore({ filePath: file });
  store.identity();
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(store.add(makeFriend()));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["friends.json"]);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).version, 1);
});

test("junk is quarantined, not fatal", (t) => {
  const file = tmpFile(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{{{");
  const store = createFriendsStore({ filePath: file, now: () => 1234 });
  assert.deepEqual(store.list(), []);
  assert.match(store.identity().id, /^[0-9a-f]{16}$/);
  assert.equal(fs.readFileSync(`${file}.corrupt-1234`, "utf8"), "{{{");
});

test("a file over 32 KB is quarantined", (t) => {
  const file = tmpFile(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, " ".repeat(32 * 1024 + 1));
  const store = createFriendsStore({ filePath: file, now: () => 9 });
  assert.deepEqual(store.list(), []);
  assert.ok(fs.existsSync(`${file}.corrupt-9`));
});

test("24 friends at most", (t) => {
  const store = createFriendsStore({ filePath: tmpFile(t) });
  for (let i = 0; i < 24; i++) assert.equal(store.add(makeFriend()), true);
  assert.equal(store.add(makeFriend()), false);
  assert.equal(store.list().length, 24);
});

test("a removed friend is forgotten, a blocked one is remembered", (t) => {
  const file = tmpFile(t);
  const store = createFriendsStore({ filePath: file });
  const a = makeFriend();
  const b = makeFriend();
  store.add(a);
  store.add(b);
  assert.equal(store.remove(a.id), true);
  assert.equal(store.get(a.id), null);
  assert.equal(store.isBlocked(a.id), false);
  store.block(b.id);
  const again = createFriendsStore({ filePath: file });
  assert.equal(again.isBlocked(b.id), true);
  assert.equal(again.get(b.id), null);
  assert.equal(again.add(b), false);
});

test("a blocked id keeps the name it had, newest first, until it is unblocked", (t) => {
  const file = tmpFile(t);
  const store = createFriendsStore({ filePath: file });
  const pip = makeFriend({ name: "Pip" });
  store.add(pip);
  const EVE = "0123456789abcdef";
  const NOBODY = "1123456789abcdef";
  assert.equal(store.block(pip.id), true, "a friend: its own name");
  assert.equal(store.block(EVE, "  Eve \u202e "), true, "a stranger: the name it gave, cleaned");
  assert.equal(store.block(NOBODY), true, "nothing known");
  const expected = [{ id: NOBODY, name: "Clawd" }, { id: EVE, name: "Eve" }, { id: pip.id, name: "Pip" }];
  assert.deepEqual(store.blockedList(), expected);

  // Phase A builds read the same file: the ids stay a plain list.
  const body = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(body.blocked, [pip.id, EVE, NOBODY]);
  const again = createFriendsStore({ filePath: file });
  assert.deepEqual(again.blockedList(), expected, "kept across a restart");

  assert.equal(again.unblock(EVE), true);
  assert.equal(again.isBlocked(EVE), false);
  assert.equal(again.unblock(EVE), false, "no longer blocked");
  assert.equal(again.unblock("nope"), false);
  assert.equal(again.unblock(pip.id), true);
  assert.equal(again.get(pip.id), null, "unblocking never makes a friend again");
  assert.deepEqual(createFriendsStore({ filePath: file }).blockedList(), [{ id: NOBODY, name: "Clawd" }]);

  // Blocked again later, it shows the name it has then.
  again.block(EVE, "Eva");
  assert.deepEqual(again.blockedList()[0], { id: EVE, name: "Eva" });
});

test("a phase A file has blocked ids without names; junk names are left out", (t) => {
  const file = tmpFile(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const ids = ["0123456789abcdef", "1123456789abcdef", "2123456789abcdef"];
  fs.writeFileSync(file, JSON.stringify({
    version: 1, identity: createIdentity(), friends: [], blocked: ids,
    blockedNames: { [ids[1]]: 7, [ids[2]]: "\u202e  ", ffffffffffffffff: "Ghost" },
  }));
  const store = createFriendsStore({ filePath: file });
  assert.deepEqual(store.blockedList().map((b) => b.name), ["Clawd", "Clawd", "Clawd"]);
  assert.equal(fs.existsSync(file), true, "never quarantined for a name");
  fs.writeFileSync(file, JSON.stringify({ version: 1, identity: createIdentity(), friends: [], blocked: ids, blockedNames: [] }));
  assert.equal(createFriendsStore({ filePath: file }).blockedList().length, 3);
});

test("names are kept for the 50 newest blocks only, so the file stays small", (t) => {
  const file = tmpFile(t);
  const store = createFriendsStore({ filePath: file });
  const ids = Array.from({ length: 200 }, (_, i) => i.toString(16).padStart(16, "0"));
  for (const id of ids) store.block(id, "🦀".repeat(24));
  const list = store.blockedList();
  assert.equal(list.length, 200);
  assert.equal(list.filter((b) => b.name !== "Clawd").length, 50);
  assert.deepEqual(list.slice(0, 50).map((b) => b.id), ids.slice(-50).reverse());
  for (let i = 0; i < 24; i++) store.add(makeFriend({ name: "🦀".repeat(24), address: "x".repeat(255) }));
  assert.ok(fs.statSync(file).size < 32 * 1024, `${fs.statSync(file).size} bytes`);
  assert.equal(createFriendsStore({ filePath: file }).blockedList().filter((b) => b.name !== "Clawd").length, 50);
});

test("list never leaks keys, get returns the pair key", (t) => {
  const store = createFriendsStore({ filePath: tmpFile(t) });
  const f = makeFriend();
  store.add(f);
  store.identity();
  const text = JSON.stringify(store.list());
  assert.ok(!text.includes("pairKey"));
  assert.ok(!text.includes("privateKey"));
  assert.equal(store.get(f.id).pairKey, f.pairKey);
});

test("add fills defaults and validates", (t) => {
  const store = createFriendsStore({ filePath: tmpFile(t), now: () => 77 });
  const f = makeFriend({ name: "  Pip\n" });
  assert.equal(store.add(f), true);
  const got = store.get(f.id);
  assert.equal(got.name, "Pip");
  assert.equal(got.addedAt, 77);
  assert.equal(got.points, 0);
  assert.deepEqual(got.counts, {});
  assert.equal(got.lastVisitAt, null);
  assert.equal(store.add({ ...makeFriend(), id: "0123456789abcdef" }), false);
  assert.equal(store.add({ ...makeFriend(), pairKey: "not base64!" }), false);
  assert.equal(store.add({ ...makeFriend(), address: 5 }), false);
  assert.equal(store.add(null), false);
  assert.equal(store.add({ ...makeFriend(), address: null }), true);
});

test("re-adding replaces the friend", (t) => {
  const store = createFriendsStore({ filePath: tmpFile(t) });
  const f = makeFriend();
  store.add(f);
  assert.equal(store.add({ ...f, pairKey: "bmV3" }), true);
  assert.equal(store.list().length, 1);
  assert.equal(store.get(f.id).pairKey, "bmV3");
});

test("rekey gives a friend a new pair key and keeps the rest", (t) => {
  const file = tmpFile(t);
  const store = createFriendsStore({ filePath: file, now: () => 1000 });
  const f = makeFriend();
  store.add(f);
  store.update(f.id, { points: 42, counts: { wave: 3 }, lastVisitAt: 7 });
  const before = store.get(f.id);
  assert.equal(store.rekey(f.id, { publicKey: f.publicKey, pairKey: "bmV3", name: " New\nname ", address: "10.0.0.2:23390" }), true);
  const got = createFriendsStore({ filePath: file }).get(f.id); // written at once
  assert.deepEqual(got, { ...before, pairKey: "bmV3", name: "New name", address: "10.0.0.2:23390" });
  assert.equal(store.rekey(f.id, { publicKey: f.publicKey, pairKey: "b3RoZXI=" }), true);
  assert.equal(store.get(f.id).address, "10.0.0.2:23390", "no address given: kept");
  assert.equal(store.get(f.id).name, "New name", "no name given: kept");

  const other = makeFriend();
  assert.equal(store.rekey(other.id, { publicKey: other.publicKey, pairKey: "bmV3" }), false, "not a friend");
  assert.equal(store.rekey(f.id, { publicKey: other.publicKey, pairKey: "bmV3" }), false, "key of another id");
  assert.equal(store.rekey(f.id, { publicKey: f.publicKey, pairKey: "not base64!" }), false);
  assert.equal(store.rekey(f.id, { publicKey: f.publicKey, pairKey: "bmV3", address: 5 }), false);
  assert.equal(store.rekey(f.id), false);
  assert.equal(store.get(f.id).pairKey, "b3RoZXI=");
});

test("update changes only the allowed fields", (t) => {
  const store = createFriendsStore({ filePath: tmpFile(t) });
  const f = makeFriend();
  store.add(f);
  assert.equal(store.update(f.id, { name: "Bo", points: 3, counts: { hi: 2 }, lastVisitAt: 5, pairKey: "x", id: "y" }), true);
  const got = store.get(f.id);
  assert.equal(got.name, "Bo");
  assert.equal(got.points, 3);
  assert.deepEqual(got.counts, { hi: 2 });
  assert.equal(got.lastVisitAt, 5);
  assert.equal(got.pairKey, f.pairKey);
  assert.equal(got.id, f.id);
  assert.equal(store.update("ffffffffffffffff", { name: "x" }), false);
});

test("update debounces: one write after 5 s", (t) => {
  const file = tmpFile(t);
  const timers = fakeTimers();
  const store = createFriendsStore({ filePath: file, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  const f = makeFriend();
  store.add(f);
  const writes = [];
  const origRename = fs.renameSync;
  t.mock.method(fs, "renameSync", (...args) => { writes.push(args); return origRename(...args); });
  store.update(f.id, { points: 1 });
  store.update(f.id, { points: 2 });
  assert.equal(writes.length, 0);
  const live = timers.timers.filter((h) => !h.cleared);
  assert.equal(live.length, 1);
  assert.equal(live[0].ms, 5000);
  live[0].fn();
  assert.equal(writes.length, 1);
  assert.equal(createFriendsStore({ filePath: file }).get(f.id).points, 2);
});

test("flush writes pending changes now", (t) => {
  const file = tmpFile(t);
  const timers = fakeTimers();
  const store = createFriendsStore({ filePath: file, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  const f = makeFriend();
  store.add(f);
  store.update(f.id, { points: 9 });
  store.flush();
  assert.equal(createFriendsStore({ filePath: file }).get(f.id).points, 9);
  assert.ok(timers.timers.every((h) => h.cleared));
});

test("a file from a newer version is left untouched", (t) => {
  const file = tmpFile(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = JSON.stringify({ version: 2, whatever: true });
  fs.writeFileSync(file, body);
  const store = createFriendsStore({ filePath: file });
  assert.deepEqual(store.list(), []);
  assert.match(store.identity().id, /^[0-9a-f]{16}$/);
  store.add(makeFriend());
  store.block("0123456789abcdef");
  store.flush();
  assert.equal(fs.readFileSync(file, "utf8"), body);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["friends.json"]);
});

test("an invalid friend in a good file is dropped, the rest kept", (t) => {
  const file = tmpFile(t);
  const id = createIdentity();
  const good = makeFriend();
  const full = (f) => ({ ...f, addedAt: 1, points: 0, counts: {}, lastVisitAt: null });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    identity: id,
    friends: [full(good), full({ ...makeFriend(), id: "0123456789abcdef" }), "nope", full({ ...makeFriend(), pairKey: 5 })],
    blocked: ["0123456789abcdef", 7],
  }));
  const store = createFriendsStore({ filePath: file });
  assert.deepEqual(store.list().map((f) => f.id), [good.id]);
  assert.equal(store.isBlocked("0123456789abcdef"), true);
  assert.equal(store.identity().publicKey, id.publicKey);
});

test("an invalid identity makes the file junk", (t) => {
  const file = tmpFile(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, identity: { publicKey: "x", privateKey: "y" }, friends: [], blocked: [] }));
  const store = createFriendsStore({ filePath: file, now: () => 5 });
  assert.ok(fs.existsSync(`${file}.corrupt-5`));
  assert.match(store.identity().id, /^[0-9a-f]{16}$/);
});

test("at most 200 blocked ids, oldest dropped", (t) => {
  const store = createFriendsStore({ filePath: tmpFile(t) });
  const ids = Array.from({ length: 201 }, (_, i) => i.toString(16).padStart(16, "0"));
  for (const id of ids) store.block(id);
  assert.equal(store.isBlocked(ids[0]), false);
  assert.equal(store.isBlocked(ids[200]), true);
  assert.equal(store.isBlocked(ids[1]), true);
});

test("a write failure warns without leaking anything", (t) => {
  const file = tmpFile(t);
  const warnings = [];
  t.mock.method(console, "warn", (...a) => warnings.push(a.join(" ")));
  const store = createFriendsStore({ filePath: file });
  const f = makeFriend({ name: "SecretName" });
  t.mock.method(fs, "renameSync", () => { throw new Error("disk full"); });
  assert.doesNotThrow(() => store.add(f));
  assert.ok(warnings.length >= 1);
  for (const w of warnings) {
    assert.ok(!w.includes("SecretName") && !w.includes(f.publicKey) && !w.includes(f.pairKey) && !w.includes("192.168"));
  }
});

test("an unreadable file is never overwritten", (t) => {
  const file = tmpFile(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = JSON.stringify({ version: 1, identity: createIdentity(), friends: [], blocked: [] });
  fs.writeFileSync(file, body);
  t.mock.method(console, "warn", () => {});
  const orig = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (...args) => {
    if (args[0] === file) throw Object.assign(new Error("denied"), { code: "EACCES" });
    return orig(...args);
  });
  const store = createFriendsStore({ filePath: file });
  store.identity();
  store.add(makeFriend());
  store.block("0123456789abcdef");
  store.flush();
  assert.equal(orig(file, "utf8"), body);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["friends.json"]);
});

test("a failed write is retried on the next flush", (t) => {
  const file = tmpFile(t);
  t.mock.method(console, "warn", () => {});
  const store = createFriendsStore({ filePath: file });
  const orig = fs.renameSync;
  let fail = true;
  t.mock.method(fs, "renameSync", (...a) => { if (fail) throw new Error("x"); return orig(...a); });
  store.identity();
  assert.equal(fs.existsSync(file), false);
  fail = false;
  store.flush();
  assert.equal(fs.existsSync(file), true);
});

test("isReadOnly is true only for a newer or unreadable file", (t) => {
  assert.equal(createFriendsStore({ filePath: tmpFile(t) }).isReadOnly(), false, "no file yet");

  const junk = tmpFile(t);
  fs.mkdirSync(path.dirname(junk), { recursive: true });
  fs.writeFileSync(junk, "{nope");
  assert.equal(createFriendsStore({ filePath: junk }).isReadOnly(), false, "junk is quarantined, then written anew");

  const newer = tmpFile(t);
  fs.mkdirSync(path.dirname(newer), { recursive: true });
  fs.writeFileSync(newer, JSON.stringify({ version: 2 }));
  assert.equal(createFriendsStore({ filePath: newer }).isReadOnly(), true, "written by a newer build");

  const locked = tmpFile(t);
  fs.mkdirSync(path.dirname(locked), { recursive: true });
  fs.writeFileSync(locked, JSON.stringify({ version: 1, identity: createIdentity(), friends: [], blocked: [] }));
  t.mock.method(console, "warn", () => {});
  const orig = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (...args) => {
    if (args[0] === locked) throw Object.assign(new Error("denied"), { code: "EACCES" });
    return orig(...args);
  });
  assert.equal(createFriendsStore({ filePath: locked }).isReadOnly(), true, "unreadable");
});

// ── phase C: friendship fields ──

test("today and the best rally are kept, and junk in them never costs a friend", (t) => {
  const file = tmpFile(t);
  const store = createFriendsStore({ filePath: file });
  const f = makeFriend();
  store.add(f);
  assert.deepEqual([store.get(f.id).today, store.get(f.id).recordBall], [null, 0], "defaults");
  assert.equal(store.update(f.id, { today: { day: "2026-12-16", points: 7 }, recordBall: 12 }), true);
  store.flush();
  const again = createFriendsStore({ filePath: file });
  assert.deepEqual(again.get(f.id).today, { day: "2026-12-16", points: 7 });
  assert.equal(again.get(f.id).recordBall, 12);
  assert.deepEqual(again.list()[0].today, { day: "2026-12-16", points: 7 });

  // Bad values are ignored by update, and read as the defaults from a file.
  store.update(f.id, { today: { day: "yesterday", points: 1 }, recordBall: -3 });
  assert.deepEqual([store.get(f.id).today, store.get(f.id).recordBall], [{ day: "2026-12-16", points: 7 }, 12]);
  store.update(f.id, { today: null });
  assert.equal(store.get(f.id).today, null);
  const copy = store.get(f.id);
  copy.counts.wave = 99;
  assert.equal(store.get(f.id).counts.wave, undefined, "get hands out copies");

  const junk = tmpFile(t);
  fs.mkdirSync(path.dirname(junk), { recursive: true });
  const g = makeFriend();
  fs.writeFileSync(junk, JSON.stringify({
    version: 1, identity: createIdentity(), blocked: [],
    friends: [{ ...g, today: { day: 5, points: "x" }, recordBall: "lots" }],
  }));
  const read = createFriendsStore({ filePath: junk }).get(g.id);
  assert.ok(read, "the friend is kept");
  assert.deepEqual([read.today, read.recordBall], [null, 0]);
});

// ── the side of the screen a friend is on (alive-1.7.0.18) ──

test("the side a friend's screen is on is kept; anything else is either side, and never costs a friend", (t) => {
  const file = tmpFile(t);
  const store = createFriendsStore({ filePath: file });
  const f = makeFriend();
  store.add(f);
  assert.equal(store.get(f.id).side, null, "either side by default");
  assert.equal(store.list()[0].side, null);
  assert.equal(store.update(f.id, { side: "left" }), true);
  assert.equal(store.get(f.id).side, "left");
  store.flush();
  assert.equal(createFriendsStore({ filePath: file }).get(f.id).side, "left", "saved");

  // Only left, right or either: anything else leaves it as it was.
  for (const junk of ["up", "LEFT", 1, {}, [], undefined, ""]) store.update(f.id, { side: junk });
  assert.equal(store.get(f.id).side, "left");
  store.update(f.id, { side: "right" });
  assert.equal(store.get(f.id).side, "right");
  store.update(f.id, { side: null });
  assert.equal(store.get(f.id).side, null);

  // From a file: junk is either side, and the friend is kept.
  const junkFile = tmpFile(t);
  fs.mkdirSync(path.dirname(junkFile), { recursive: true });
  const [g, h, k] = [makeFriend(), makeFriend(), makeFriend()];
  fs.writeFileSync(junkFile, JSON.stringify({
    version: 1, identity: createIdentity(), blocked: [],
    friends: [{ ...g, side: "middle" }, { ...h, side: 7 }, { ...k, side: "right" }],
  }));
  const read = createFriendsStore({ filePath: junkFile });
  assert.deepEqual(read.list().map((x) => x.side), [null, null, "right"]);
});

test("a friend paired again keeps his side; one removed and invited again is back to either side", (t) => {
  const file = tmpFile(t);
  const store = createFriendsStore({ filePath: file });
  const f = makeFriend();
  store.add(f);
  store.update(f.id, { side: "left" });
  // A new pairing with a friend we still have: points, dates and side stay.
  assert.ok(store.rekey(f.id, { publicKey: f.publicKey, pairKey: "bmV3a2V5", name: "Pip" }));
  assert.equal(store.get(f.id).side, "left");
  assert.ok(store.remove(f.id));
  assert.ok(store.add(f), "invited again");
  assert.equal(store.get(f.id).side, null, "a new friendship starts on either side");
  store.flush();
  assert.equal(createFriendsStore({ filePath: file }).get(f.id).side, null);
});

// The worst case: 24 friends with the longest names (lone surrogates, 6 bytes
// each in JSON) and addresses, real pair keys, every friendship field full
// (a count for every kind of moment phase C has: visit, party, hat, ball,
// wave; the ball record at its most), each on a side of the screen
// ("right", the longest), and 200 blocks, the newest 50 with such names.
// Nothing else is kept per friend: the hat on loan and the rally live in
// memory only.
function worstCase(t) {
  const file = tmpFile(t);
  const store = createFriendsStore({ filePath: file });
  const NAME = "\ud800".repeat(24);
  const ids = Array.from({ length: 200 }, (_, i) => i.toString(16).padStart(16, "0"));
  for (const id of ids) store.block(id, NAME);
  const friends = [];
  for (let i = 0; i < 24; i++) {
    const f = makeFriend({ name: NAME, address: "x".repeat(255), pairKey: require("crypto").randomBytes(32).toString("base64") });
    assert.ok(store.add(f));
    friends.push(f.id);
  }
  const BIG = 999_999_999;
  for (const id of friends) {
    store.update(id, {
      points: BIG,
      counts: Object.fromEntries(Object.keys(POINTS).map((kind) => [kind, BIG])),
      lastVisitAt: 9_999_999_999_999,
      today: { day: "2026-12-16", points: 20 },
      recordBall: 10_000,
      side: "right",
    });
  }
  return { file, store, ids, friends };
}

test("the worst case still fits in 32 KB, and the file reads back whole", (t) => {
  const { file, store, friends } = worstCase(t);
  store.flush();
  const size = fs.statSync(file).size;
  assert.ok(size <= 32 * 1024, `${size} bytes`);
  assert.deepEqual(Object.keys(store.get(friends[0]).counts).sort(), ["ball", "hat", "party", "visit", "wave"]);
  t.diagnostic(`worst case: ${size} bytes of ${32 * 1024}`);
  const again = createFriendsStore({ filePath: file });
  assert.equal(again.list().length, 24);
  assert.equal(again.blockedList().length, 200);
  assert.equal(again.get(friends[0]).recordBall, 10_000);
  assert.equal(again.get(friends[0]).side, "right");
  assert.equal(again.blockedList().filter((b) => b.name !== "Clawd").length, 50, "no name had to go");
  assert.ok(fs.existsSync(file), "never quarantined");
});

test("a file that would pass 32 KB drops the names of the oldest blocks first, then is not written at all", (t) => {
  const { file, store, ids, friends } = worstCase(t);
  store.flush();
  const warns = [];
  t.mock.method(console, "warn", (...args) => warns.push(args.join(" ")));
  // Counts of kinds a later build might add: 2.5 KB more than the worst case.
  const extra = {};
  for (let i = 0; i < 4; i++) extra[`kind${i}`.padEnd(20, "x")] = 999_999_999;
  for (const id of friends) store.update(id, { counts: { ...store.get(id).counts, ...extra } });
  store.flush();
  const size = fs.statSync(file).size;
  assert.ok(size <= 32 * 1024, `${size} bytes`);
  const again = createFriendsStore({ filePath: file });
  assert.equal(again.list().length, 24);
  const named = again.blockedList().filter((b) => b.name !== "Clawd").map((b) => b.id);
  assert.ok(named.length < 50 && named.length > 0, String(named.length));
  assert.deepEqual(named, ids.slice(-named.length).reverse(), "the newest blocks keep their names");
  assert.deepEqual(warns, []);

  // Too big even with no names left: the file on disk stays as it was.
  const before = fs.readFileSync(file, "utf8");
  const huge = {};
  for (let i = 0; i < 60; i++) huge[`k${i}`.padEnd(60, "y")] = 999_999_999;
  for (const id of friends) store.update(id, { counts: huge });
  store.flush();
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.equal(warns.length, 1);
  assert.doesNotMatch(warns[0], /\ud800|x{20}/, "nothing of the data in the warning");
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["friends.json"], "no temp file left");
  assert.equal(createFriendsStore({ filePath: file }).list().length, 24);
});
