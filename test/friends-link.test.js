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
  return pairKey;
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

function within(promise, ms, what) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`${what}: not within ${ms} ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

// A WebSocket client done by hand over TCP: it never answers a close frame.
function rawTcp(t, port, localAddress = HOST) {
  const socket = net.connect({ port, host: HOST, localAddress });
  socket.on("error", () => {});
  t.after(() => socket.destroy());
  let buffer = Buffer.alloc(0);
  let upgraded = false;
  let isClosed = false;
  const frames = [];
  const closed = new Promise((resolve) => socket.on("close", () => { isClosed = true; resolve(); }));
  const status = new Promise((resolve) => {
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!upgraded) {
        const end = buffer.indexOf("\r\n\r\n");
        if (end === -1) return;
        upgraded = true;
        resolve(Number(buffer.subarray(0, end).toString().split(" ")[1]));
        buffer = buffer.subarray(end + 4);
      }
      while (buffer.length >= 2) { // server frames are not masked
        let len = buffer[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buffer.length < 4) return;
          len = buffer.readUInt16BE(2);
          off = 4;
        }
        if (buffer.length < off + len) return;
        frames.push({ opcode: buffer[0] & 0x0f, payload: buffer.subarray(off, off + len).toString() });
        buffer = buffer.subarray(off + len);
      }
    });
  });
  socket.write([
    `GET ${WS_PATH} HTTP/1.1`, `Host: ${HOST}:${port}`, "Upgrade: websocket", "Connection: Upgrade",
    `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString("base64")}`, "Sec-WebSocket-Version: 13", "", "",
  ].join("\r\n"));
  const send = (opcode, payload) => {
    const body = Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload));
    const head = body.length < 126
      ? Buffer.from([0x80 | opcode, 0x80 | body.length])
      : Buffer.from([0x80 | opcode, 0x80 | 126, body.length >> 8, body.length & 0xff]);
    socket.write(Buffer.concat([head, Buffer.alloc(4), body])); // a zero mask
  };
  return { socket, status, closed, frames, send, isClosed: () => isClosed };
}

// A hand-driven client holding a friend's pair key: it can prove the line.
async function rawFriend(t, port, id, pairKey, { prove = true, trusted = true } = {}) {
  const line = raw(t, port);
  await line.opened;
  const nonceClient = randomNonce();
  line.send({ t: "hello", v: 1, id, nonce: nonceClient });
  const hello = JSON.parse(await line.recv());
  line.session = createSession({ pairKey, nonceClient, nonceServer: hello.nonce, role: "client" });
  line.receiveSealed = async () => line.session.open(await line.recv());
  const first = await line.receiveSealed();
  if (trusted) assert.deepEqual(first, { t: "ping" }); // a wrong key cannot read it
  if (prove) line.send(line.session.seal({ t: "ping" }));
  return line;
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

// Another computer: the link's own connections leave from another loopback address.
function leavingFrom(localAddress) {
  return class extends WebSocket {
    constructor(url, options) {
      super(url, { ...options, localAddress });
    }
  };
}

// Opens a bare TCP connection from a given address and waits until it is up.
async function tcpFrom(t, port, localAddress) {
  const socket = net.connect({ port, host: HOST, localAddress });
  socket.on("error", () => {});
  t.after(() => socket.destroy());
  await new Promise((resolve) => socket.once("connect", resolve));
  return socket;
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
  clock.advance(600_000); // after a no, that address waits 10 minutes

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
  const clock = makeClock();
  const { a, b } = await twoLinks(t, { b: { clock } });
  a.link.invite({ address: HOST, port: b.port });
  const old = await b.next("invite");
  await a.next("invite-code");
  assert.equal(a.link.cancelInvite(), true);
  assert.deepEqual(await b.next("invite-closed"), { inviteId: old.inviteId });
  assert.equal(a.link.cancelInvite(), false);
  clock.advance(600_000); // a withdrawn invitation makes that address wait too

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
  assert.deepEqual(await c.next("invite-result"), { status: "busy" }, "try again later, not a wrong address");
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

test("a 4th pairing request from one address within a minute is closed", async (t) => {
  const clock = makeClock();
  const b = await makeLink(t, { name: "Bia", clock });
  // A request by hand; a reveal that does not match then ends it, so the
  // next one is not "busy". Never shown, so only the per-address count runs.
  const ask = async (localAddress) => {
    const line = raw(t, b.port, { localAddress });
    await line.opened;
    line.send({ t: "pair-request", v: 1, name: "L", commit: commitOf(createIdentity().publicKey, randomNonce()) });
    const first = await Promise.race([line.recv(), line.closed.then(() => null)]);
    if (first === null) return "closed";
    line.send({ t: "pair-reveal", pub: createIdentity().publicKey, r: randomNonce() });
    await line.closed;
    return JSON.parse(first).t;
  };
  for (let i = 0; i < 3; i++) assert.equal(await ask("127.0.0.2"), "pair-keys");
  assert.equal(await ask("127.0.0.2"), "closed", "no answer at all");
  assert.equal(await ask("127.0.0.3"), "pair-keys", "another address is not held back");
  clock.advance(60_000);
  assert.equal(await ask("127.0.0.2"), "pair-keys");
  assert.equal(b.count("invite"), 0);
});

test("past 3 tries a minute an address gets no answer at all, even one that also waits", async (t) => {
  const clock = makeClock();
  const { a, b } = await twoLinks(t, { b: { clock } });
  a.link.invite({ address: HOST, port: b.port });
  const asked = await b.next("invite");
  await a.next("invite-code");
  b.link.answerInvite(asked.inviteId, false);
  assert.deepEqual(await a.next("invite-result"), { status: "declined" });
  const ask = async () => {
    const line = raw(t, b.port);
    await line.opened;
    line.send({ t: "pair-request", v: 1, name: "L", commit: commitOf(createIdentity().publicKey, randomNonce()) });
    const first = await Promise.race([line.recv(), line.closed.then(() => null)]);
    await line.closed;
    return first === null ? "closed" : JSON.parse(first);
  };
  assert.deepEqual(await ask(), { t: "pair-decline", reason: "busy" }, "2nd try this minute: busy");
  assert.deepEqual(await ask(), { t: "pair-decline", reason: "busy" }, "3rd");
  assert.equal(await ask(), "closed", "4th: no answer at all");
  clock.advance(60_000);
  assert.deepEqual(await ask(), { t: "pair-decline", reason: "busy" }, "a minute later, still waiting: busy again");
});

test("after a no or an expiry, that address may not invite for 10 minutes; others still can", async (t) => {
  const clock = makeClock();
  const { a, b } = await twoLinks(t, { b: { clock } });
  const c = await makeLink(t, { name: "Cid", WebSocketImpl: leavingFrom("127.0.0.3") });

  a.link.invite({ address: HOST, port: b.port });
  const first = await b.next("invite");
  await a.next("invite-code");
  assert.equal(b.link.answerInvite(first.inviteId, false), true);
  assert.deepEqual(await a.next("invite-result"), { status: "declined" });
  // Asking again at once: "busy", and no bubble.
  a.link.invite({ address: HOST, port: b.port });
  assert.deepEqual(await a.next("invite-result"), { status: "busy" });
  assert.deepEqual([a.count("invite-code"), b.count("invite")], [1, 1]);

  // Another computer is not held back; an invitation of its own that runs
  // out unanswered makes it wait too.
  c.link.invite({ address: HOST, port: b.port });
  const fromCid = await b.next("invite");
  await c.next("invite-code");
  clock.advance(90_000);
  assert.deepEqual(await b.next("invite-closed"), { inviteId: fromCid.inviteId });
  assert.deepEqual(await c.next("invite-result"), { status: "expired" });
  c.link.invite({ address: HOST, port: b.port });
  assert.deepEqual(await c.next("invite-result"), { status: "busy" });

  // Ten minutes after the no, the first address may ask again.
  clock.advance(600_000 - 90_000 - 1);
  a.link.invite({ address: HOST, port: b.port });
  assert.deepEqual(await a.next("invite-result"), { status: "busy" });
  clock.advance(1);
  a.link.invite({ address: HOST, port: b.port });
  assert.match((await b.next("invite")).inviteId, /^[0-9a-f]{16}$/);
  assert.equal(b.count("invite"), 3);
});

test("at most 3 invitations reach the screen per 10 minutes, from anyone", async (t) => {
  const clock = makeClock();
  const b = await makeLink(t, { name: "Bia", clock });
  const guests = [];
  for (let i = 0; i < 4; i++) guests.push(await makeLink(t, { name: `G${i}`, WebSocketImpl: leavingFrom(`127.0.0.${2 + i}`) }));
  for (const guest of guests.slice(0, 3)) {
    guest.link.invite({ address: HOST, port: b.port });
    const asked = await b.next("invite");
    await guest.next("invite-code");
    guest.link.cancelInvite(); // withdrawn: that address waits too, each guest has its own
    assert.deepEqual(await b.next("invite-closed"), { inviteId: asked.inviteId });
  }
  const fourth = guests[3];
  fourth.link.invite({ address: HOST, port: b.port });
  assert.deepEqual(await fourth.next("invite-result"), { status: "busy" });
  assert.deepEqual([fourth.count("invite-code"), b.count("invite")], [0, 3], "no bubble");

  clock.advance(600_000);
  fourth.link.invite({ address: HOST, port: b.port });
  await b.next("invite");
  assert.equal(b.count("invite"), 4);
});

test("blocking an invitation from a stranger says no, blocks it, and its address waits", async (t) => {
  const clock = makeClock();
  const { a, b } = await twoLinks(t, { b: { clock } });
  a.link.invite({ address: HOST, port: b.port });
  const asked = await b.next("invite");
  await a.next("invite-code");
  assert.equal(b.link.blockInvite("0123456789abcdef"), false);
  assert.equal(b.link.blockInvite(undefined), false);
  assert.equal(b.link.blockInvite(asked.inviteId), true);
  assert.deepEqual(await a.next("invite-result"), { status: "declined" }, "told like any no");
  assert.equal(b.store.isBlocked(a.id), true);
  assert.deepEqual(b.store.blockedList(), [{ id: a.id, name: "Ana" }], "listed by the name it invited with");
  assert.equal(b.link.blockInvite(asked.inviteId), false, "already answered");
  assert.equal(b.link.answerInvite(asked.inviteId, true), false);

  // Same address: "busy" at once, as after any no.
  a.link.invite({ address: HOST, port: b.port });
  assert.deepEqual(await a.next("invite-result"), { status: "busy" });
  assert.equal(a.count("invite-code"), 1);
  // Later, the address may ask again, but the blocked Clawd never gets a bubble.
  clock.advance(600_000);
  a.link.invite({ address: HOST, port: b.port });
  assert.deepEqual(await a.next("invite-result"), { status: "unreachable" });
  await sleep(50);
  assert.deepEqual([b.count("invite"), b.count("invite-closed"), b.count("friend-added")], [1, 0, 0]);
});

test("Block on an invitation never touches a friend: anyone can reveal a friend's public key", async (t) => {
  const clock = makeClock();
  const { a, b } = await twoLinks(t, { b: { clock } });
  befriend(a, b);
  await connect(a, b);
  // Ana's public key is handed to anyone who sends a pair-request; nothing
  // proves the private key before Accept. Mallory reveals it under another name.
  const anaKey = a.store.identity().publicKey;
  const mallory = raw(t, b.port, { localAddress: "127.0.0.4" });
  await mallory.opened;
  const r = randomNonce();
  mallory.send({ t: "pair-request", v: 1, name: "Spam Bot 3000", commit: commitOf(anaKey, r) });
  assert.equal(JSON.parse(await mallory.recv()).t, "pair-keys");
  mallory.send({ t: "pair-reveal", pub: anaKey, r });
  const asked = await b.next("invite");
  assert.equal(asked.name, "Spam Bot 3000");
  assert.ok(b.link.blockInvite(asked.inviteId), "the invitation is answered");
  assert.deepEqual(JSON.parse(await mallory.recv()), { t: "pair-decline" });
  await within(mallory.closed, 2000, "mallory is cut");
  await sleep(50);
  assert.equal(b.store.isBlocked(a.id), false, "the friend is not blocked");
  assert.ok(b.store.get(a.id), "nor removed");
  assert.deepEqual([a.link.online(), b.link.online()], [[b.id], [a.id]], "and the line stays");
  assert.deepEqual([a.count("friend-removed"), b.count("offline")], [0, 0], "no unfriend went out");
  assert.ok(a.store.get(b.id));

  // The address that sent it still waits 10 minutes, like after any no.
  const again = raw(t, b.port, { localAddress: "127.0.0.4" });
  await again.opened;
  again.send({ t: "pair-request", v: 1, name: "Spam Bot 3000", commit: commitOf(anaKey, randomNonce()) });
  assert.deepEqual(JSON.parse(await again.recv()), { t: "pair-decline", reason: "busy" });
  assert.equal(typeof await within(again.closed, 2000, "then closed"), "number");
});

test("an invitation withdrawn after it reached the screen makes that address wait too", async (t) => {
  const clock = makeClock();
  const { a, b } = await twoLinks(t, { b: { clock } });
  a.link.invite({ address: HOST, port: b.port });
  const asked = await b.next("invite");
  await a.next("invite-code");
  a.link.cancelInvite();
  assert.deepEqual(await b.next("invite-closed"), { inviteId: asked.inviteId });
  a.link.invite({ address: HOST, port: b.port });
  assert.deepEqual(await a.next("invite-result"), { status: "busy" });
  assert.deepEqual([a.count("invite-code"), b.count("invite")], [1, 1]);

  // Withdrawn by breaking the rules instead of closing: the same.
  const c = await makeLink(t, { name: "Cid", WebSocketImpl: leavingFrom("127.0.0.3") });
  const line = raw(t, b.port, { localAddress: "127.0.0.5" });
  await line.opened;
  const key = createIdentity().publicKey;
  const r = randomNonce();
  line.send({ t: "pair-request", v: 1, name: "Rude", commit: commitOf(key, r) });
  assert.equal(JSON.parse(await line.recv()).t, "pair-keys");
  line.send({ t: "pair-reveal", pub: key, r });
  const rude = await b.next("invite");
  line.ws.send(Buffer.from("binary"), { binary: true });
  assert.deepEqual(await b.next("invite-closed"), { inviteId: rude.inviteId });
  const retry = raw(t, b.port, { localAddress: "127.0.0.5" });
  await retry.opened;
  retry.send({ t: "pair-request", v: 1, name: "Rude", commit: commitOf(key, randomNonce()) });
  assert.deepEqual(JSON.parse(await retry.recv()), { t: "pair-decline", reason: "busy" });
  assert.equal(typeof await within(retry.closed, 2000, "then closed"), "number");

  // Another address is not held back.
  c.link.invite({ address: HOST, port: b.port });
  await b.next("invite");
  assert.equal(b.count("invite"), 3);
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
  await within(eve.closed, 2000, "the stranger is cut");

  // Someone who is no friend at all does not even get a hello back.
  const nobody = raw(t, a.port);
  await nobody.opened;
  nobody.send({ t: "hello", v: 1, id: "0123456789abcdef", nonce: randomNonce() });
  await within(nobody.closed, 2000, "a non-friend is cut");

  // Binary frames and oversized plain frames are not part of the protocol.
  const binary = raw(t, a.port);
  await binary.opened;
  binary.ws.send(Buffer.from(JSON.stringify({ t: "hello", v: 1, id: b.id, nonce: randomNonce() })));
  await within(binary.closed, 2000, "a binary frame is cut");
  const chatty = raw(t, a.port);
  await chatty.opened;
  chatty.send({ t: "pair-request", v: 1, name: "x".repeat(1100), commit: commitOf(createIdentity().publicKey, randomNonce()) });
  await within(chatty.closed, 2000, "an oversized frame is cut");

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

async function statusSoon(url, want, options = {}) {
  let status = 0;
  for (let i = 0; i < 50 && status !== want; i++) {
    status = await upgradeStatus(url, options);
    if (status !== want) await sleep(20);
  }
  return status;
}

test("32 open sockets at most, and 4 unproven ones per address", async (t) => {
  const a = await makeLink(t);
  const url = `ws://${HOST}:${a.port}${WS_PATH}`;
  const open = [];
  for (let i = 0; i < 4; i++) open.push(raw(t, a.port, { localAddress: "127.0.0.2" }));
  await Promise.all(open.map((s) => s.opened));
  assert.equal(await upgradeStatus(url, { localAddress: "127.0.0.2" }), 503, "a 5th from one address");
  for (let i = 4; i < 32; i++) open.push(raw(t, a.port, { localAddress: `127.0.0.${3 + (i % 7)}` }));
  await Promise.all(open.map((s) => s.opened));
  assert.equal(await upgradeStatus(url), 503, "the 33rd");
  open[0].ws.close();
  await open[0].closed;
  assert.equal(await statusSoon(url, 101), 101, "the slot is free once the socket closed");
});

test("a peer that never answers the close frame does not hold a slot", async (t) => {
  const a = await makeLink(t);
  const url = `ws://${HOST}:${a.port}${WS_PATH}`;
  const rogues = [];
  for (let i = 0; i < 32; i++) rogues.push(rawTcp(t, a.port, `127.0.0.${2 + (i % 8)}`));
  assert.deepEqual(await Promise.all(rogues.map((r) => r.status)), Array(32).fill(101));
  assert.equal(await upgradeStatus(url), 503, "they fill every slot");
  for (const rogue of rogues) rogue.send(0x2, "binary"); // breaks the rules, then goes deaf
  // Cut at once: well before the 1 s a polite peer gets to answer a close.
  await within(Promise.all(rogues.map((r) => r.closed)), 500, "rogue sockets cut");
  assert.equal(await statusSoon(url, 101), 101);
});

test("a decline that is never answered is cut after 1 s", async (t) => {
  const clock = makeClock();
  const { a, b } = await twoLinks(t, { b: { clock } });
  a.link.invite({ address: HOST, port: b.port });
  await b.next("invite");
  await a.next("invite-code");
  const late = rawTcp(t, b.port);
  assert.equal(await late.status, 101);
  late.send(0x1, { t: "pair-request", v: 1, name: "L", commit: commitOf(createIdentity().publicKey, randomNonce()) });
  await waitFor(() => late.frames.some((f) => f.opcode === 0x8));
  assert.deepEqual(JSON.parse(late.frames[0].payload), { t: "pair-decline", reason: "busy" });
  clock.advance(999);
  await sleep(50);
  assert.equal(late.isClosed(), false, "still waiting for the close answer");
  clock.advance(1);
  await within(late.closed, 2000, "cut after 1 s");
});

test("no more than 40 TCP connections, even before any upgrade", async (t) => {
  const a = await makeLink(t);
  const idle = [];
  for (let i = 0; i < 40; i++) idle.push(await tcpFrom(t, a.port, `127.0.0.${2 + (i % 5)}`)); // 8 per address
  await sleep(50);
  const extra = await tcpFrom(t, a.port, "127.0.0.7");
  await within(new Promise((resolve) => extra.once("close", resolve)), 2000, "the 41st is dropped");
  assert.ok(idle.every((s) => !s.destroyed), "the first 40 stay");
});

test("one address holds at most 8 TCP connections; a friend elsewhere still gets in", async (t) => {
  const a = await makeLink(t);
  const url = `ws://${HOST}:${a.port}${WS_PATH}`;
  const idle = [];
  for (let i = 0; i < 8; i++) idle.push(await tcpFrom(t, a.port, "127.0.0.2"));
  await sleep(50);
  const ninth = await tcpFrom(t, a.port, "127.0.0.2");
  await within(new Promise((resolve) => ninth.once("close", resolve)), 2000, "the 9th from one address is cut");
  assert.ok(idle.every((s) => !s.destroyed), "the first 8 stay");
  assert.equal(await upgradeStatus(url, { localAddress: "127.0.0.2" }), 0, "not even an answer");
  assert.equal(await upgradeStatus(url), 101, "another address still gets in");
  idle[0].destroy();
  assert.equal(await statusSoon(url, 101, { localAddress: "127.0.0.2" }), 101, "a slot of its own frees once one closes");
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

test("someone who only knows a friend's public key cannot change that friend", async (t) => {
  const { a, b } = await twoLinks(t);
  befriend(a, b);
  b.store.update(a.id, { points: 42, address: "10.0.0.5:23390" });
  b.store.flush();
  const before = b.store.get(a.id);
  const anaKey = a.store.identity().publicKey; // anyone can learn it from a pair-keys answer
  const mallory = raw(t, b.port);
  await mallory.opened;
  const r = randomNonce();
  mallory.send({ t: "pair-request", v: 1, name: "Ana", commit: commitOf(anaKey, r) });
  assert.equal(JSON.parse(await mallory.recv()).t, "pair-keys");
  mallory.send({ t: "pair-reveal", pub: anaKey, r });
  const asked = await b.next("invite");
  assert.equal(b.link.answerInvite(asked.inviteId, true), true);
  assert.equal(JSON.parse(await mallory.recv()).t, "pair-accept");
  const nonceClient = randomNonce();
  mallory.send({ t: "hello", v: 1, id: a.id, nonce: nonceClient });
  const hello = JSON.parse(await mallory.recv());
  const guess = createSession({
    pairKey: crypto.randomBytes(32).toString("base64"), nonceClient, nonceServer: hello.nonce, role: "client",
  });
  mallory.send(guess.seal({ t: "ping" }));
  await within(mallory.closed, 2000, "mallory is cut");
  assert.deepEqual(await b.next("invite-closed"), { inviteId: asked.inviteId });
  assert.deepEqual(b.store.get(a.id), before);
  assert.deepEqual([b.count("friend-added"), b.count("online")], [0, 0]);
});

test("an invitee who answers with a friend's public key cannot change that friend", async (t) => {
  const a = await makeLink(t, { name: "Ana" });
  const victim = createIdentity();
  const victimId = identityId(victim.publicKey);
  assert.ok(a.store.add({
    id: victimId, name: "Vic", publicKey: victim.publicKey, pairKey: crypto.randomBytes(32).toString("base64"), address: "10.0.0.9:23390",
  }));
  a.store.update(victimId, { points: 42 });
  a.store.flush();
  const before = a.store.get(victimId);
  const fake = new WebSocket.WebSocketServer({ host: HOST, port: 0 });
  t.after(() => new Promise((resolve) => {
    for (const client of fake.clients) client.terminate();
    fake.close(() => resolve());
  }));
  await new Promise((resolve) => fake.once("listening", resolve));
  fake.on("connection", (ws) => ws.on("message", (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; } // sealed frames are not JSON
    if (msg.t === "pair-request") ws.send(JSON.stringify({ t: "pair-keys", name: "Vic", pub: victim.publicKey, r: randomNonce() }));
    if (msg.t === "pair-reveal") ws.send(JSON.stringify({ t: "pair-accept" }));
    if (msg.t === "hello") {
      ws.send(JSON.stringify({ t: "hello", v: 1, id: victimId, nonce: randomNonce() }));
      ws.send(crypto.randomBytes(40).toString("base64"));
    }
  }));
  a.link.invite({ address: HOST, port: fake.address().port });
  await a.next("invite-code");
  assert.deepEqual(await a.next("invite-result"), { status: "unreachable" });
  assert.deepEqual(a.store.get(victimId), before);
  assert.equal(a.count("online"), 0);
});

test("pairing again with a friend keeps points and history", async (t) => {
  const { a, b } = await twoLinks(t);
  const oldKey = befriend(a, b);
  a.store.update(b.id, { points: 42, address: "10.1.1.1:23391", counts: { wave: 2 } });
  b.store.update(a.id, { points: 7, address: "10.2.2.2:23390" });
  a.store.flush();
  b.store.flush();
  const [beforeA, beforeB] = [a.store.get(b.id), b.store.get(a.id)];
  a.link.invite({ address: HOST, port: b.port });
  const asked = await b.next("invite");
  await a.next("invite-code");
  b.link.answerInvite(asked.inviteId, true);
  assert.equal((await a.next("invite-result")).status, "accepted");
  await Promise.all([a.next("online"), b.next("online")]);
  const [afterA, afterB] = [a.store.get(b.id), b.store.get(a.id)];
  assert.notEqual(afterA.pairKey, oldKey);
  assert.equal(afterA.pairKey, afterB.pairKey);
  assert.deepEqual(afterA, { ...beforeA, pairKey: afterA.pairKey, name: "Bia", address: `127.0.0.1:${b.port}` });
  assert.deepEqual(afterB, { ...beforeB, pairKey: afterB.pairKey, name: "Ana" }, "b keeps the address it had");
});

test("crossing invitations end in one friendship with the same key", async (t) => {
  const { a, b } = await twoLinks(t);
  a.link.invite({ address: HOST, port: b.port });
  b.link.invite({ address: HOST, port: a.port });
  const [low, high] = a.id < b.id ? [a, b] : [b, a];
  // The invitation from the lower id goes on; the other ends on both sides.
  assert.deepEqual(await high.next("invite-result"), { status: "crossed" });
  const asked = await high.next("invite");
  high.link.answerInvite(asked.inviteId, true);
  assert.equal((await low.next("invite-result")).status, "accepted");
  await Promise.all([a.next("online"), b.next("online")]);
  await sleep(100);
  assert.equal(a.store.get(b.id).pairKey, b.store.get(a.id).pairKey);
  assert.equal(high.count("invite"), 1);
  assert.ok(low.count("invite") <= 1);
  assert.equal(low.count("invite-closed"), low.count("invite"), "a bubble for the losing one is taken back");
  assert.deepEqual([a.count("invite-result"), b.count("invite-result"), a.count("online"), b.count("online")], [1, 1, 1, 1]);
});

test("inviting someone whose bubble for us is up: the lower id's invitation still wins", async (t) => {
  for (const lowFirst of [true, false]) {
    const { a, b } = await twoLinks(t);
    const [low, high] = a.id < b.id ? [a, b] : [b, a];
    const [first, second] = lowFirst ? [low, high] : [high, low];
    first.link.invite({ address: HOST, port: second.port });
    const shown = await second.next("invite");
    await first.next("invite-code");
    second.link.invite({ address: HOST, port: first.port });
    assert.deepEqual(await high.next("invite-result"), { status: "crossed" });
    if (!lowFirst) assert.deepEqual(await low.next("invite-closed"), { inviteId: shown.inviteId });
    const asked = lowFirst ? shown : await high.next("invite");
    high.link.answerInvite(asked.inviteId, true);
    assert.equal((await low.next("invite-result")).status, "accepted");
    await Promise.all([low.next("online"), high.next("online")]);
    assert.equal(a.store.get(b.id).pairKey, b.store.get(a.id).pairKey);
    assert.deepEqual([high.count("invite"), low.count("invite")], [1, lowFirst ? 0 : 1]);
    if (lowFirst) assert.equal(high.count("invite-code"), 0, "ended before any code was shown");
  }
});

test("an invitation claiming the id we invite, from another address, is no crossing", async (t) => {
  for (const spoofFirst of [false, true]) {
    const { a, b } = await twoLinks(t);
    // Anyone can reveal Bia's public key; only Bia's address is Bia.
    const spoof = async () => {
      const m = raw(t, a.port, { localAddress: "127.0.0.5" });
      await m.opened;
      const key = b.store.identity().publicKey;
      const r = randomNonce();
      m.send({ t: "pair-request", v: 1, name: "Bia?", commit: commitOf(key, r) });
      assert.equal(JSON.parse(await m.recv()).t, "pair-keys");
      m.send({ t: "pair-reveal", pub: key, r });
      const shown = await a.next("invite");
      assert.equal(shown.name, "Bia?", "an ordinary invitation, with its bubble");
    };
    if (spoofFirst) await spoof();
    a.link.invite({ address: HOST, port: b.port });
    const asked = await b.next("invite");
    await a.next("invite-code");
    if (!spoofFirst) await spoof();
    await sleep(50);
    assert.deepEqual([a.count("invite-result"), a.count("invite-closed")], [0, 0], `neither ends the other (${spoofFirst})`);
    b.link.answerInvite(asked.inviteId, true);
    assert.deepEqual(await a.next("invite-result"), { status: "accepted", friend: { id: b.id, name: "Bia" } });
    await Promise.all([a.next("online"), b.next("online")]);
  }
});

test("the line is handed over only to one that proved the key", async (t) => {
  const a = await makeLink(t);
  const friend = createIdentity();
  const id = identityId(friend.publicKey);
  const pairKey = crypto.randomBytes(32).toString("base64");
  assert.ok(a.store.add({ id, name: "F", publicKey: friend.publicKey, pairKey, address: null }));

  const first = await rawFriend(t, a.port, id, pairKey);
  assert.deepEqual(await a.next("online"), { id });
  const stranger = await rawFriend(t, a.port, id, crypto.randomBytes(32).toString("base64"), { prove: false, trusted: false });
  first.ws.close(4000); // "I kept another line"
  await first.closed;
  await sleep(50);
  assert.deepEqual(a.link.online(), [id], "still online while a line is on its way");
  assert.equal(a.link.send(id, { t: "wave" }), false, "nothing goes to a line that proved nothing");

  const second = await rawFriend(t, a.port, id, pairKey);
  await waitFor(() => a.link.send(id, { t: "wave" }));
  assert.deepEqual(await second.receiveSealed(), { t: "pong" });
  assert.deepEqual(await second.receiveSealed(), { t: "wave" });
  stranger.send(stranger.session.seal({ t: "ping" })); // wrong key
  await within(stranger.closed, 2000, "the stranger is cut");
  await sleep(50);
  assert.deepEqual([a.count("online"), a.count("offline")], [1, 0]);
});

test("a friend waiting for its surviving line goes offline after 10 s without one", async (t) => {
  const clock = makeClock();
  const a = await makeLink(t, { clock });
  const friend = createIdentity();
  const id = identityId(friend.publicKey);
  const pairKey = crypto.randomBytes(32).toString("base64");
  assert.ok(a.store.add({ id, name: "F", publicKey: friend.publicKey, pairKey, address: null }));
  const first = await rawFriend(t, a.port, id, pairKey);
  assert.deepEqual(await a.next("online"), { id });
  const pending = await rawFriend(t, a.port, id, pairKey, { prove: false });
  first.ws.close(4000); // "I kept another line"
  await first.closed;
  await sleep(50);
  assert.deepEqual(a.link.online(), [id], "waiting: still online");

  // New lines that never prove keep coming: the wait must still end.
  clock.advance(5_000);
  const late = await rawFriend(t, a.port, id, pairKey, { prove: false });
  clock.advance(4_999);
  assert.equal(a.count("offline"), 0);
  clock.advance(1);
  assert.deepEqual([a.count("offline"), a.link.online()], [1, []], "offline 10 s after the line it kept was closed");
  await within(pending.closed, 2000, "the line that never proved is closed");

  // A line that proves later is simply a friend coming online again.
  late.send(late.session.seal({ t: "ping" }));
  assert.deepEqual(await a.next("online"), { id });
  assert.deepEqual(a.link.online(), [id]);
});

test("unfriend closes every line to that friend", async (t) => {
  const { a, b } = await twoLinks(t);
  const pairKey = befriend(a, b);
  await connect(b, a);
  const pending = await rawFriend(t, a.port, b.id, pairKey, { prove: false });
  b.link.removeFriend(a.id);
  assert.deepEqual(await a.next("friend-removed"), { id: b.id });
  await within(pending.closed, 2000, "the line still on its way is closed too");
  assert.deepEqual([a.count("online"), a.count("offline"), a.link.online().length], [1, 1, 0]);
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

test("checkNow runs the keepalive pass at once and starts its 20 s over; after a sleep it drops every line", async (t) => {
  const clock = makeClock();
  const a = await makeLink(t, { clock });
  const friend = createIdentity();
  const id = identityId(friend.publicKey);
  const pairKey = crypto.randomBytes(32).toString("base64");
  assert.ok(a.store.add({ id, name: "F", publicKey: friend.publicKey, pairKey, address: null }));
  const line = await rawFriend(t, a.port, id, pairKey);
  assert.deepEqual(await a.next("online"), { id });
  assert.deepEqual(await line.receiveSealed(), { t: "pong" }, "the answer to the proving ping");
  let frames = 0;
  line.ws.on("message", () => { frames += 1; });

  clock.advance(15_000);
  const timers = clock.pending();
  a.link.checkNow();
  assert.equal(clock.pending(), timers, "one keepalive, re-armed");
  assert.deepEqual(await line.receiveSealed(), { t: "ping" }, "a live line is pinged at once");
  line.send(line.session.seal({ t: "pong" }));
  await sleep(50);
  const seen = frames;
  clock.advance(19_999); // the old pass was due 5 s from here
  await sleep(50);
  assert.equal(frames, seen, "the next pass is 20 s after the check");
  clock.advance(1);
  assert.deepEqual(await line.receiveSealed(), { t: "ping" });

  // An hour asleep: the wall clock jumped and no timer ran.
  clock.jump(3_600_000);
  a.link.checkNow();
  assert.equal(a.count("offline"), 1, "offline at once, not when the timer wakes");
  assert.deepEqual(a.link.online(), []);
  await within(line.closed, 2000, "the line is closed");
  await a.link.stop();
  a.link.checkNow(); // stopped: nothing to check, nothing armed
  assert.equal(clock.pending(), 0);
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
