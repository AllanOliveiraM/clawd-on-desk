"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const WebSocket = require("ws");
const { createFriendsLink } = require("../src/friends/friends-link");
const { createFriendsStore } = require("../src/friends/friends-store");
const { createIdentity, identityId, randomNonce, commitOf, createSession } = require("../src/friends/friends-channel");
const { WS_PATH } = require("../src/friends/friends-protocol");

const WAIT_MS = 4000;
const HOST = "127.0.0.1";
// An X25519 public key for the all-zero point: valid DER, useless for a shared secret.
const WEAK_KEY = Buffer.concat([Buffer.from("302a300506032b656e032100", "hex"), Buffer.alloc(32)]).toString("base64");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, ms = WAIT_MS) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await sleep(10);
  }
}

// Only the timers a test drives by hand; sockets stay real.
function makeClock(start = 1_000_000) {
  let t = start;
  let seq = 0;
  let pending = [];
  const add = (fn, ms, every) => {
    const id = { n: ++seq, unref() {} };
    pending.push({ id, at: t + Math.max(0, ms || 0), fn, every });
    return id;
  };
  const clear = (id) => { pending = pending.filter((p) => p.id !== id); };
  return {
    now: () => t,
    timers: {
      setTimeout: (fn, ms) => add(fn, ms, 0),
      clearTimeout: clear,
      setInterval: (fn, ms) => add(fn, ms, Math.max(1, ms)),
      clearInterval: clear,
    },
    pending: () => pending.length,
    jump(ms) { t += ms; }, // the wall clock moves, no timer runs
    advance(ms) {
      const target = t + ms;
      for (;;) {
        const due = pending.filter((p) => p.at <= target).sort((x, y) => x.at - y.at || x.id.n - y.id.n)[0];
        if (!due) break;
        if (due.every) due.at += due.every;
        else pending = pending.filter((p) => p !== due);
        t = Math.max(t, due.at);
        due.fn();
      }
      t = Math.max(t, target);
    },
  };
}

async function makeLink(t, { name = "Clawd", clock = null, WebSocketImpl = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawd-link-"));
  const store = createFriendsStore({ filePath: path.join(dir, "lan-friends.json") });
  const log = [];
  const queue = [];
  const waiters = [];
  const emit = (type, payload) => {
    log.push({ type, payload });
    const i = waiters.findIndex((w) => w.type === type);
    if (i === -1) {
      queue.push({ type, payload });
      return;
    }
    const [w] = waiters.splice(i, 1);
    clearTimeout(w.timer);
    w.resolve(payload);
  };
  const next = (type, ms = WAIT_MS) => {
    const i = queue.findIndex((e) => e.type === type);
    if (i !== -1) return Promise.resolve(queue.splice(i, 1)[0].payload);
    return new Promise((resolve, reject) => {
      const w = { type, resolve };
      w.timer = setTimeout(() => {
        waiters.splice(waiters.indexOf(w), 1);
        reject(new Error(`no ${type} event within ${ms} ms`));
      }, ms);
      waiters.push(w);
    });
  };
  const options = { store, getName: () => name, emit };
  if (clock) Object.assign(options, { timers: clock.timers, now: clock.now });
  if (WebSocketImpl) options.WebSocket = WebSocketImpl;
  const link = createFriendsLink(options);
  t.after(async () => {
    await link.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const port = await link.start();
  return {
    link, store, port, id: store.identity().id, log, next, clock,
    count: (type) => log.filter((e) => e.type === type).length,
  };
}

async function twoLinks(t, { a = {}, b = {} } = {}) {
  return { a: await makeLink(t, { name: "Ana", ...a }), b: await makeLink(t, { name: "Bia", ...b }) };
}

// Friends without the invitation dance: same pair key on both sides.
function befriend(x, y) {
  const pairKey = crypto.randomBytes(32).toString("base64");
  const ix = x.store.identity(), iy = y.store.identity();
  assert.ok(x.store.add({ id: iy.id, name: "Friend", publicKey: iy.publicKey, pairKey, address: null }));
  assert.ok(y.store.add({ id: ix.id, name: "Friend", publicKey: ix.publicKey, pairKey, address: null }));
}

async function connect(x, y) {
  assert.equal(x.link.dial({ address: HOST, port: y.port, id: y.id }), true);
  await Promise.all([x.next("online"), y.next("online")]);
}

function closedPort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, HOST, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function closedOf(ws) {
  if (ws.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve) => ws.once("close", resolve));
}

// A hand-driven client that speaks to a link.
function raw(t, port, options = {}) {
  const ws = new WebSocket(`ws://${HOST}:${port}${WS_PATH}`, options);
  const inbox = [];
  const waiting = [];
  ws.on("error", () => {});
  ws.on("message", (data) => {
    const w = waiting.shift();
    if (w) w(data.toString());
    else inbox.push(data.toString());
  });
  const closed = new Promise((resolve) => ws.on("close", (code) => resolve(code)));
  const opened = new Promise((resolve, reject) => {
    ws.on("open", resolve);
    ws.on("close", () => reject(new Error("closed before open")));
  });
  opened.catch(() => {});
  t.after(() => ws.terminate());
  return {
    ws, opened, closed,
    send: (value) => ws.send(typeof value === "string" ? value : JSON.stringify(value)),
    recv: () => {
      if (inbox.length) return Promise.resolve(inbox.shift());
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("nothing received")), WAIT_MS);
        waiting.push((text) => {
          clearTimeout(timer);
          resolve(text);
        });
      });
    },
  };
}

function upgradeStatus(url, options = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, options);
    ws.on("unexpected-response", (req, res) => {
      resolve(res.statusCode);
      res.resume();
      req.destroy();
    });
    ws.on("open", () => {
      resolve(101);
      ws.terminate();
    });
    ws.on("error", () => resolve(0));
  });
}

function listenOnce(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(port, "0.0.0.0", () => server.close(() => resolve()));
  });
}

test("an invitation becomes a friendship only when the other side says yes", async (t) => {
  const { a, b } = await twoLinks(t);
  a.link.invite({ address: "127.0.0.1", port: b.port });
  const asked = await b.next("invite"), shown = await a.next("invite-code");
  assert.equal(asked.code, shown.code);
  assert.match(asked.code, /^\d{6}$/);
  assert.equal(asked.name, "Ana");
  assert.equal(shown.name, "Bia");
  assert.deepEqual([a.store.list().length, b.store.list().length], [0, 0]);
  b.link.answerInvite(asked.inviteId, true);
  const result = await a.next("invite-result");
  assert.equal(result.status, "accepted");
  assert.deepEqual(result.friend, { id: b.id, name: "Bia" });
  assert.deepEqual(await b.next("friend-added"), { id: a.id });
  await Promise.all([a.next("online"), b.next("online")]);
  assert.ok(a.link.send(b.id, { t: "wave" }));
  assert.deepEqual((await b.next("message")).message, { t: "wave" });
  assert.ok(b.link.send(a.id, { t: "party" }));
  assert.deepEqual(await a.next("message"), { id: b.id, message: { t: "party" } });
  assert.equal(a.store.get(b.id).address, `127.0.0.1:${b.port}`);
  assert.equal(b.store.get(a.id).address, null);
  assert.equal(a.store.get(b.id).pairKey, b.store.get(a.id).pairKey);
  assert.deepEqual([a.link.online(), b.link.online()], [[b.id], [a.id]]);
});

test("declined, expired after 90 s and unreachable say so", async (t) => {
  const clock = makeClock();
  const { a, b } = await twoLinks(t, { a: { clock }, b: { clock } });

  a.link.invite({ address: HOST, port: b.port });
  const first = await b.next("invite");
  await a.next("invite-code");
  assert.equal(b.link.answerInvite(first.inviteId, false), true);
  assert.deepEqual(await a.next("invite-result"), { status: "declined" });

  a.link.invite({ address: HOST, port: b.port });
  const second = await b.next("invite");
  await a.next("invite-code");
  clock.advance(89_999);
  assert.equal(a.count("invite-result"), 1);
  clock.advance(1);
  assert.deepEqual(await a.next("invite-result"), { status: "expired" });
  assert.deepEqual(await b.next("invite-closed"), { inviteId: second.inviteId });
  assert.equal(b.link.answerInvite(second.inviteId, true), false);

  a.link.invite({ address: HOST, port: await closedPort() });
  assert.deepEqual(await a.next("invite-result"), { status: "unreachable" });

  await sleep(50);
  assert.deepEqual([a.store.list().length, b.store.list().length], [0, 0]);
  assert.deepEqual([a.count("invite-result"), b.count("invite-closed"), b.count("friend-added")], [3, 1, 0]);
});

test("answering an old invite id does nothing", async (t) => {
  const { a, b } = await twoLinks(t);
  a.link.invite({ address: HOST, port: b.port });
  const old = await b.next("invite");
  await a.next("invite-code");
  assert.equal(a.link.cancelInvite(), true);
  assert.deepEqual(await b.next("invite-closed"), { inviteId: old.inviteId });
  assert.equal(a.link.cancelInvite(), false);

  a.link.invite({ address: HOST, port: b.port });
  const fresh = await b.next("invite");
  await a.next("invite-code");
  assert.notEqual(fresh.inviteId, old.inviteId);
  assert.equal(b.link.answerInvite(old.inviteId, true), false);
  assert.equal(b.link.answerInvite("0123456789abcdef", true), false);
  assert.equal(b.link.answerInvite(undefined, true), false);
  await sleep(50);
  assert.deepEqual([a.count("invite-result"), b.count("friend-added"), b.store.list().length], [0, 0, 0]);

  assert.equal(b.link.answerInvite(fresh.inviteId, true), true);
  assert.equal((await a.next("invite-result")).status, "accepted");
  assert.equal(b.link.answerInvite(fresh.inviteId, true), false);
  assert.equal(b.link.answerInvite(fresh.inviteId, false), false);
  await Promise.all([a.next("online"), b.next("online")]);
  assert.deepEqual([b.count("friend-added"), a.count("invite-result")], [1, 1]);
});

test("a second invite while one is on screen is declined without a bubble", async (t) => {
  const { a, b } = await twoLinks(t);
  const c = await makeLink(t, { name: "Cid" });
  a.link.invite({ address: HOST, port: b.port });
  const asked = await b.next("invite");
  await a.next("invite-code");
  c.link.invite({ address: HOST, port: b.port });
  assert.deepEqual(await c.next("invite-result"), { status: "unreachable" });
  assert.deepEqual([c.count("invite-code"), b.count("invite"), b.count("invite-closed")], [0, 1, 0]);
  b.link.answerInvite(asked.inviteId, true);
  assert.equal((await a.next("invite-result")).status, "accepted");
});

test("a new invitation of ours replaces the one still pending", async (t) => {
  const { a, b } = await twoLinks(t);
  const c = await makeLink(t, { name: "Cid" });
  a.link.invite({ address: HOST, port: b.port });
  const first = await b.next("invite");
  await a.next("invite-code");
  a.link.invite({ address: HOST, port: c.port });
  assert.deepEqual(await b.next("invite-closed"), { inviteId: first.inviteId });
  const second = await c.next("invite");
  assert.equal((await a.next("invite-code")).code, second.code);
  assert.equal(a.count("invite-result"), 0, "the replaced one ends without a result");
  assert.equal(b.link.answerInvite(first.inviteId, true), false);
  c.link.answerInvite(second.inviteId, true);
  assert.deepEqual(await a.next("invite-result"), { status: "accepted", friend: { id: c.id, name: "Cid" } });
});

test("a Clawd with 24 friends says full", async (t) => {
  const { a, b } = await twoLinks(t);
  for (let i = 0; i < 24; i++) {
    const other = createIdentity();
    assert.ok(b.store.add({
      id: identityId(other.publicKey), name: `F${i}`, publicKey: other.publicKey,
      pairKey: crypto.randomBytes(32).toString("base64"), address: null,
    }));
  }
  a.link.invite({ address: HOST, port: b.port });
  assert.deepEqual(await a.next("invite-result"), { status: "full" });
  assert.deepEqual([a.count("invite-code"), b.count("invite")], [0, 0]);
});

test("an invitation nobody answers within 10 s is unreachable", async (t) => {
  const clock = makeClock();
  const silent = new WebSocket.WebSocketServer({ host: HOST, port: 0 });
  t.after(() => new Promise((resolve) => {
    for (const client of silent.clients) client.terminate();
    silent.close(() => resolve());
  }));
  await new Promise((resolve) => silent.once("listening", resolve));
  const asked = new Promise((resolve) => silent.on("connection", (ws) => ws.once("message", resolve)));
  const a = await makeLink(t, { clock });
  a.link.invite({ address: HOST, port: silent.address().port });
  assert.equal(JSON.parse((await asked).toString()).t, "pair-request");
  clock.advance(9_999);
  await sleep(30);
  assert.equal(a.count("invite-result"), 0);
  clock.advance(1);
  assert.deepEqual(await a.next("invite-result"), { status: "unreachable" });
});

test("IPv6 addresses get brackets and the client keeps frames small", async (t) => {
  const seen = [];
  class Recorded extends WebSocket {
    constructor(url, options) {
      seen.push({ url, options });
      super(url, options);
    }
  }
  const a = await makeLink(t, { WebSocketImpl: Recorded });
  const port = await closedPort();
  a.link.invite({ address: "::1", port });
  assert.deepEqual(await a.next("invite-result"), { status: "unreachable" });
  a.link.invite({ address: "[::1]", port });
  assert.deepEqual(await a.next("invite-result"), { status: "unreachable" });
  a.link.invite({ address: "not a host", port });
  assert.deepEqual(await a.next("invite-result"), { status: "unreachable" });
  assert.deepEqual(seen.map((s) => s.url), [`ws://[::1]:${port}${WS_PATH}`, `ws://[::1]:${port}${WS_PATH}`]);
  assert.deepEqual(seen[0].options, { maxPayload: 4096, perMessageDeflate: false, handshakeTimeout: 5000 });
});

test("4th pairing from one address within a minute is closed", async (t) => {
  const clock = makeClock();
  const { a, b } = await twoLinks(t, { b: { clock } });
  for (let i = 0; i < 3; i++) {
    a.link.invite({ address: HOST, port: b.port });
    const asked = await b.next("invite");
    await a.next("invite-code");
    b.link.answerInvite(asked.inviteId, false);
    assert.deepEqual(await a.next("invite-result"), { status: "declined" });
  }
  a.link.invite({ address: HOST, port: b.port });
  assert.deepEqual(await a.next("invite-result"), { status: "unreachable" });
  assert.deepEqual([a.count("invite-code"), b.count("invite")], [3, 3]);

  clock.advance(60_000);
  a.link.invite({ address: HOST, port: b.port });
  assert.match((await b.next("invite")).inviteId, /^[0-9a-f]{16}$/);
});

test("a stranger who claims a friend's id cannot talk", async (t) => {
  const { a, b } = await twoLinks(t);
  befriend(a, b);
  const eve = raw(t, a.port);
  await eve.opened;
  const nonceClient = randomNonce();
  eve.send({ t: "hello", v: 1, id: b.id, nonce: nonceClient });
  const reply = JSON.parse(await eve.recv());
  assert.deepEqual([reply.t, reply.id], ["hello", a.id]);
  const guess = createSession({
    pairKey: crypto.randomBytes(32).toString("base64"), nonceClient, nonceServer: reply.nonce, role: "client",
  });
  eve.send(guess.seal({ t: "ping" }));
  eve.send(guess.seal({ t: "wave" }));
  assert.equal(await eve.closed, 4002);

  // Someone who is no friend at all does not even get a hello back.
  const nobody = raw(t, a.port);
  await nobody.opened;
  nobody.send({ t: "hello", v: 1, id: "0123456789abcdef", nonce: randomNonce() });
  assert.equal(await nobody.closed, 4003);

  // Binary frames and oversized plain frames are not part of the protocol.
  const binary = raw(t, a.port);
  await binary.opened;
  binary.ws.send(Buffer.from(JSON.stringify({ t: "hello", v: 1, id: b.id, nonce: randomNonce() })));
  assert.equal(await binary.closed, 4002);
  const chatty = raw(t, a.port);
  await chatty.opened;
  chatty.send({ t: "pair-request", v: 1, name: "x".repeat(1100), commit: commitOf(createIdentity().publicKey, randomNonce()) });
  assert.equal(await chatty.closed, 4002);

  // The real friend still gets in, and nothing leaked out before.
  await connect(b, a);
  assert.deepEqual([a.count("online"), a.count("message"), a.count("offline")], [1, 0, 0]);
});

test("the Clawd at a dialed address must be the friend we meant", async (t) => {
  const { a, b } = await twoLinks(t);
  const c = await makeLink(t, { name: "Cid" });
  befriend(a, b);
  befriend(a, c);
  assert.equal(a.link.dial({ address: HOST, port: b.port, id: c.id }), true);
  await sleep(150);
  assert.deepEqual([a.count("online"), b.count("online"), c.count("online")], [0, 0, 0]);
  assert.deepEqual(a.link.online(), []);
});

test("a connection with an Origin header gets 403", async (t) => {
  const a = await makeLink(t);
  const url = `ws://${HOST}:${a.port}${WS_PATH}`;
  assert.equal(await upgradeStatus(url, { origin: "http://example.com" }), 403);
  assert.equal(await upgradeStatus(url, { headers: { Origin: "null" } }), 403);
  assert.equal(await upgradeStatus(`ws://${HOST}:${a.port}/elsewhere`), 404);
  const plain = await new Promise((resolve, reject) => {
    http.get(`http://${HOST}:${a.port}${WS_PATH}`, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on("error", reject);
  });
  assert.equal(plain, 404);
  assert.equal(await upgradeStatus(url), 101);
});

test("a 13th open socket gets 503", async (t) => {
  const a = await makeLink(t);
  const url = `ws://${HOST}:${a.port}${WS_PATH}`;
  const open = [];
  for (let i = 0; i < 12; i++) open.push(raw(t, a.port));
  await Promise.all(open.map((s) => s.opened));
  assert.equal(await upgradeStatus(url), 503);
  open[0].ws.close();
  await open[0].closed;
  // The link frees the slot when it sees the close.
  let status = 0;
  for (let i = 0; i < 50 && status !== 101; i++) {
    status = await upgradeStatus(url);
    if (status !== 101) await sleep(20);
  }
  assert.equal(status, 101);
});

test("a socket that says nothing for 10 s is closed", async (t) => {
  const clock = makeClock();
  const a = await makeLink(t, { clock });
  const quiet = raw(t, a.port);
  await quiet.opened;
  clock.advance(9_999);
  await sleep(50);
  assert.equal(quiet.ws.readyState, WebSocket.OPEN);
  clock.advance(1);
  assert.equal(typeof await quiet.closed, "number");
});

test("a reveal that does not match its commit, or a weak key, ends the pairing", async (t) => {
  const b = await makeLink(t, { name: "Bia" });
  const r = randomNonce();

  const liar = raw(t, b.port);
  await liar.opened;
  const mallory = createIdentity();
  liar.send({ t: "pair-request", v: 1, name: "M", commit: commitOf(mallory.publicKey, r) });
  assert.equal(JSON.parse(await liar.recv()).t, "pair-keys");
  liar.send({ t: "pair-reveal", pub: mallory.publicKey, r: randomNonce() });
  await liar.closed;

  const weak = raw(t, b.port);
  await weak.opened;
  weak.send({ t: "pair-request", v: 1, name: "W", commit: commitOf(WEAK_KEY, r) });
  assert.equal(JSON.parse(await weak.recv()).t, "pair-keys");
  weak.send({ t: "pair-reveal", pub: WEAK_KEY, r });
  await weak.closed;
  assert.equal(b.count("invite"), 0);

  // And the inviting side, when the other end answers with the weak key.
  const fake = new WebSocket.WebSocketServer({ host: HOST, port: 0 });
  t.after(() => new Promise((resolve) => {
    for (const client of fake.clients) client.terminate();
    fake.close(() => resolve());
  }));
  await new Promise((resolve) => fake.once("listening", resolve));
  fake.on("connection", (ws) => {
    ws.on("message", () => ws.send(JSON.stringify({ t: "pair-keys", name: "W", pub: WEAK_KEY, r: randomNonce() })));
  });
  const a = await makeLink(t, { name: "Ana" });
  a.link.invite({ address: HOST, port: fake.address().port });
  assert.deepEqual(await a.next("invite-result"), { status: "unreachable" });
  assert.equal(a.count("invite-code"), 0);
});

test("both dial at once: one connection stays, started by the lower id", async (t) => {
  const made = { a: [], b: [] };
  const tracked = (side) => class extends WebSocket {
    constructor(...args) {
      super(...args);
      made[side].push(this);
    }
  };
  const { a, b } = await twoLinks(t, { a: { WebSocketImpl: tracked("a") }, b: { WebSocketImpl: tracked("b") } });
  befriend(a, b);
  assert.equal(a.link.dial({ address: HOST, port: b.port, id: b.id }), true);
  assert.equal(b.link.dial({ address: HOST, port: a.port, id: a.id }), true);
  await Promise.all([a.next("online"), b.next("online")]);
  const [low, high] = a.id < b.id ? ["a", "b"] : ["b", "a"];
  await waitFor(() => made[high][0].readyState === WebSocket.CLOSED);
  await sleep(100);
  assert.deepEqual([made.a.length, made.b.length], [1, 1]);
  assert.equal(made[low][0].readyState, WebSocket.OPEN);
  for (const side of [a, b]) assert.deepEqual([side.count("online"), side.count("offline")], [1, 0]);
  assert.ok(a.link.send(b.id, { t: "wave" }));
  assert.ok(b.link.send(a.id, { t: "party" }));
  assert.equal((await b.next("message")).message.t, "wave");
  assert.equal((await a.next("message")).message.t, "party");
});

test("an unknown message type is ignored and the link stays", async (t) => {
  const { a, b } = await twoLinks(t);
  befriend(a, b);
  await connect(a, b);
  assert.ok(a.link.send(b.id, { t: "moonwalk", speed: 9 }));
  assert.ok(a.link.send(b.id, { t: "visit-ask" })); // known type, missing fields
  assert.ok(a.link.send(b.id, { t: "wave" }));
  assert.deepEqual(await b.next("message"), { id: a.id, message: { t: "wave" } });
  await sleep(50);
  assert.deepEqual([b.count("message"), b.count("offline"), a.count("offline")], [1, 0, 0]);
  assert.deepEqual(b.link.online(), [a.id]);
  assert.equal(a.link.send(b.id, "not an object"), false);
  assert.equal(a.link.send("0123456789abcdef", { t: "wave" }), false);
  assert.ok(a.link.send(b.id, { t: "party" }), "a refused send does not break the line");
  assert.equal((await b.next("message")).message.t, "party");
});

test("over 20 messages in a second closes it", async (t) => {
  const { a, b } = await twoLinks(t);
  befriend(a, b);
  await connect(a, b);
  for (let i = 0; i < 25; i++) a.link.send(b.id, { t: "wave" });
  assert.deepEqual(await b.next("offline"), { id: a.id });
  assert.deepEqual(await a.next("offline"), { id: b.id });
  assert.ok(b.count("message") < 25);
  assert.deepEqual(b.link.online(), []);
});

test("60 s of silence, or a clock that jumped an hour, drops the link and dials again", async (t) => {
  const clock = makeClock();
  const { a, b } = await twoLinks(t, { a: { clock } });
  befriend(a, b);
  await connect(a, b);

  // No frame can arrive while the clock runs in one synchronous go.
  clock.advance(59_999);
  assert.equal(a.count("offline"), 0);
  clock.advance(1);
  assert.deepEqual(await a.next("offline"), { id: b.id });
  await b.next("offline");
  clock.advance(4_999);
  await sleep(50);
  assert.equal(a.count("online"), 1);
  clock.advance(1);
  await Promise.all([a.next("online"), b.next("online")]);

  // A frame just came in, so this is not silence: only the jump can close it.
  clock.jump(3_600_000);
  assert.ok(b.link.send(a.id, { t: "wave" }));
  await a.next("message");
  clock.advance(0);
  assert.deepEqual(await a.next("offline"), { id: b.id });
  await b.next("offline");
  clock.advance(5_000);
  await Promise.all([a.next("online"), b.next("online")]);
});

test("pings keep a quiet line alive", async (t) => {
  const clock = makeClock();
  // Only a's clock runs: b never pings, so only b's pongs can keep a's line up.
  const { a, b } = await twoLinks(t, { a: { clock } });
  befriend(a, b);
  await connect(a, b);
  for (let i = 0; i < 6; i++) {
    clock.advance(20_000);
    await sleep(30);
  }
  assert.deepEqual([a.link.online(), b.link.online()], [[b.id], [a.id]]);
  for (const side of [a, b]) assert.deepEqual([side.count("offline"), side.count("message")], [0, 0]);
});

test("a friend we dialed is dialed again after 5, 15, 60, 300 and 300 s, until undial", async (t) => {
  const clock = makeClock();
  const made = [];
  class Tracked extends WebSocket {
    constructor(...args) {
      super(...args);
      made.push(this);
    }
  }
  const a = await makeLink(t, { clock, WebSocketImpl: Tracked });
  const ghost = createIdentity();
  const ghostId = identityId(ghost.publicKey);
  assert.ok(a.store.add({
    id: ghostId, name: "Ghost", publicKey: ghost.publicKey, pairKey: crypto.randomBytes(32).toString("base64"), address: null,
  }));
  const port = await closedPort();
  assert.equal(a.link.dial({ address: HOST, port, id: ghostId }), true);
  assert.equal(a.link.dial({ address: HOST, port, id: ghostId }), false, "already trying");
  assert.equal(a.link.dial({ address: HOST, port, id: "0123456789abcdef" }), false, "not a friend");
  await closedOf(made[0]);
  for (const wait of [5_000, 15_000, 60_000, 300_000, 300_000]) {
    const before = made.length;
    clock.advance(wait - 1);
    assert.equal(made.length, before, `nothing before ${wait} ms`);
    clock.advance(1);
    assert.equal(made.length, before + 1, `a new try at ${wait} ms`);
    await closedOf(made[made.length - 1]);
  }
  assert.equal(a.link.undial(ghostId), true);
  clock.advance(3_600_000);
  assert.equal(made.length, 6);
  assert.equal(clock.pending(), 1, "only the keepalive is left");
});

test("removing a friend tells the other side, which forgets too", async (t) => {
  const { a, b } = await twoLinks(t);
  befriend(a, b);
  await connect(a, b);
  assert.equal(a.link.removeFriend(b.id), true);
  assert.deepEqual(await a.next("offline"), { id: b.id });
  assert.deepEqual(await b.next("offline"), { id: a.id });
  assert.deepEqual(await b.next("friend-removed"), { id: a.id });
  assert.deepEqual([a.store.get(b.id), b.store.get(a.id)], [null, null]);
  assert.equal(a.count("friend-removed"), 0);
  assert.equal(a.link.send(b.id, { t: "wave" }), false);
});

test("stop() closes everything and frees the port", async (t) => {
  const clockA = makeClock(), clockB = makeClock();
  const { a, b } = await twoLinks(t, { a: { clock: clockA }, b: { clock: clockB } });
  befriend(a, b);
  await connect(b, a);
  const c = await makeLink(t, { name: "Cid" });
  c.link.invite({ address: HOST, port: a.port });
  const asked = await a.next("invite");
  await c.next("invite-code");
  const idle = raw(t, a.port);
  await idle.opened;

  await a.link.stop();
  assert.deepEqual(a.link.online(), []);
  assert.equal(clockA.pending(), 0, "every timer cleared");
  assert.deepEqual(await a.next("offline"), { id: b.id });
  assert.deepEqual(await a.next("invite-closed"), { inviteId: asked.inviteId });
  assert.deepEqual(await b.next("offline"), { id: a.id });
  assert.equal((await c.next("invite-result")).status, "unreachable");
  await idle.closed;
  await listenOnce(a.port);

  // The bye told b not to dial again.
  clockB.advance(3_600_000);
  await sleep(50);
  assert.equal(b.count("online"), 1);
  assert.equal(clockB.pending(), 1, "only b's keepalive is left");
  assert.equal(a.link.dial({ address: HOST, port: b.port, id: b.id }), false, "stopped");
  await a.link.stop();
});

test("stop, start and stop again in one go ends stopped", async (t) => {
  const a = await makeLink(t);
  const first = a.link.stop();
  const restart = a.link.start();
  const second = a.link.stop();
  const [, port] = await Promise.all([first, restart, second]);
  await listenOnce(port);
  assert.equal(await a.link.start(), port, "and it can start again");
});
