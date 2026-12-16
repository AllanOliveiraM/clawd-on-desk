"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("events");
const dgramReal = require("dgram");
const os = require("os");
const { createDiscovery } = require("../src/friends/friends-discovery");
const { localSubnets, inSubnets } = require("../src/friends/friends-interfaces");
const { MULTICAST, buildAnnouncement, parseAnnouncement } = require("../src/friends/friends-protocol");

const ME = { id: "aaaaaaaaaaaaaaaa", name: "Me", port: 23390 };
const P1 = "1111111111111111";
const P2 = "2222222222222222";

// Netmasks as os.networkInterfaces() gives them; Tailscale hands out a /32.
const ETH = { address: "192.168.1.5", netmask: "255.255.255.0", family: "IPv4", internal: false };
const TAIL = { address: "100.64.0.9", netmask: "255.255.255.255", family: "IPv4", internal: false };
const WLAN = { address: "10.0.0.5", netmask: "255.255.255.0", family: "IPv4", internal: false };

function makeClock() {
  let t = 0;
  let seq = 0;
  let pending = [];
  return {
    now: () => t,
    timers: {
      setTimeout(fn, ms) {
        const id = ++seq;
        pending.push({ id, at: t + ms, fn });
        return id;
      },
      clearTimeout(id) { pending = pending.filter((p) => p.id !== id); },
    },
    pending: () => pending.length,
    advance(ms) {
      const target = t + ms;
      for (;;) {
        const due = pending.filter((p) => p.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!due) break;
        pending = pending.filter((p) => p !== due);
        t = due.at;
        due.fn();
      }
      t = target;
    },
  };
}

class FakeSocket extends EventEmitter {
  constructor(env) {
    super();
    this.env = env;
    this.log = [];
    this.iface = null;
    this.closed = false;
  }
  bind(port, cb) {
    this.log.push({ op: "bind", port });
    queueMicrotask(() => {
      if (this.env.bindError) this.emit("error", this.env.bindError);
      else if (cb) cb();
    });
  }
  addMembership(group, iface) {
    if (this.env.badMembership.has(iface)) {
      throw Object.assign(new Error("addMembership ENODEV"), { code: "ENODEV" });
    }
    this.log.push({ op: "addMembership", group, iface });
  }
  setMulticastTTL(v) { this.log.push({ op: "ttl", v }); }
  setMulticastLoopback(v) { this.log.push({ op: "loop", v }); }
  setMulticastInterface(addr) { this.iface = addr; this.log.push({ op: "iface", addr }); }
  send(buf, port, group, cb) {
    this.log.push({ op: "send", buf, port, group, iface: this.iface });
    if (cb) cb(null);
  }
  close(cb) { this.closed = true; this.log.push({ op: "close" }); if (cb) cb(); }
}

function makeEnv({ ifaces = { eth0: [ETH] }, random = () => 0.5, self = ME } = {}) {
  const clock = makeClock();
  const env = { bindError: null, badMembership: new Set(), sockets: [], ifaces, changes: 0, self, reads: 0 };
  const dgram = {
    createSocket(opts) {
      env.lastOpts = opts;
      const s = new FakeSocket(env);
      env.sockets.push(s);
      return s;
    },
  };
  env.clock = clock;
  env.discovery = createDiscovery({
    getSelf: () => env.self,
    onChange: () => { env.changes++; },
    dgram,
    networkInterfaces: () => {
      env.reads += 1;
      return env.ifaces;
    },
    timers: clock.timers,
    now: clock.now,
    random,
  });
  env.sock = () => env.sockets[env.sockets.length - 1];
  env.sends = () => env.sock().log.filter((e) => e.op === "send");
  env.hear = (info, address = "192.168.1.20") => {
    env.sock().emit("message", buildAnnouncement(info), { address, port: 40000, family: "IPv4" });
  };
  return env;
}

async function started(opts) {
  const env = makeEnv(opts);
  await env.discovery.start();
  return env;
}

test("sets up one reuseAddr socket, TTL 1, loopback, membership per external IPv4", async () => {
  const env = await started({
    ifaces: {
      lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
      eth0: [ETH, { address: "fe80::1", family: "IPv6", internal: false }],
      tail: [{ address: TAIL.address, family: 4, internal: false }],
    },
  });
  assert.equal(env.sockets.length, 1);
  assert.deepEqual(env.lastOpts, { type: "udp4", reuseAddr: true });
  const log = env.sock().log;
  assert.deepEqual(log[0], { op: "bind", port: MULTICAST.port });
  assert.ok(log.some((e) => e.op === "ttl" && e.v === 1));
  assert.ok(log.some((e) => e.op === "loop" && e.v === true));
  const joined = log.filter((e) => e.op === "addMembership").map((e) => [e.group, e.iface]);
  assert.deepEqual(joined, [[MULTICAST.group, ETH.address], [MULTICAST.group, TAIL.address]]);
});

test("announces at 0, 1 s and 3 s, then every 30 s +- 5 s", async () => {
  const env = await started({ random: () => 0.5 });
  const { clock } = env;
  clock.advance(0);
  assert.equal(env.sends().length, 1);
  const a = parseAnnouncement(env.sends()[0].buf);
  assert.deepEqual(a, { id: ME.id, name: ME.name, port: ME.port });
  assert.equal(env.sends()[0].port, MULTICAST.port);
  assert.equal(env.sends()[0].group, MULTICAST.group);
  clock.advance(999);
  assert.equal(env.sends().length, 1);
  clock.advance(1);
  assert.equal(env.sends().length, 2);
  clock.advance(1999);
  assert.equal(env.sends().length, 2);
  clock.advance(1);
  assert.equal(env.sends().length, 3);
  clock.advance(29999);
  assert.equal(env.sends().length, 3);
  clock.advance(1);
  assert.equal(env.sends().length, 4);
});

test("the periodic interval follows random(): 25 s at the low end, ~35 s at the high end", async () => {
  const low = await started({ random: () => 0 });
  low.clock.advance(3000);
  assert.equal(low.sends().length, 3);
  low.clock.advance(24999);
  assert.equal(low.sends().length, 3);
  low.clock.advance(1);
  assert.equal(low.sends().length, 4);

  const high = await started({ random: () => 0.99999 });
  high.clock.advance(3000);
  high.clock.advance(34000);
  assert.equal(high.sends().length, 3);
  high.clock.advance(1000);
  assert.equal(high.sends().length, 4);
});

test("getSelf is read at each send, so a renamed Clawd announces the new name", async () => {
  const env = await started();
  env.clock.advance(0);
  env.self = { ...ME, name: "Pip" };
  env.clock.advance(1000);
  assert.equal(parseAnnouncement(env.sends()[1].buf).name, "Pip");
});

test("ignores our own id and unparseable datagrams", async () => {
  const env = await started();
  env.hear({ id: ME.id, name: "Me", port: 23391 });
  env.sock().emit("message", Buffer.from("not json"), { address: "192.168.1.20", port: 1 });
  env.sock().emit("message", Buffer.alloc(0), { address: "192.168.1.20", port: 1 });
  assert.deepEqual(env.discovery.peers(), []);
  assert.equal(env.changes, 0);
  assert.equal(env.sends().length, 0);
});

test("peers() returns copies with address from the datagram and port from the announcement", async () => {
  const env = await started();
  env.clock.advance(500);
  env.hear({ id: P1, name: "Pip", port: 23391 }, "192.168.1.20");
  const [p] = env.discovery.peers();
  assert.deepEqual(p, { id: P1, name: "Pip", address: "192.168.1.20", port: 23391, lastSeen: 500 });
  p.name = "hacked";
  assert.equal(env.discovery.peers()[0].name, "Pip");
});

test("replies once to a new id, at most once every 2 s overall", async () => {
  const env = await started();
  env.clock.advance(3000); // let the start-up announcements pass
  const base = env.sends().length;
  env.hear({ id: P1, name: "Pip", port: 23391 });
  assert.equal(env.sends().length, base + 1);
  env.hear({ id: P1, name: "Pip", port: 23391 });
  assert.equal(env.sends().length, base + 1);
  env.clock.advance(1000);
  env.hear({ id: P2, name: "Zed", port: 23392 });
  assert.equal(env.sends().length, base + 1);
  env.clock.advance(1000);
  env.hear({ id: "3333333333333333", name: "Kai", port: 23393 });
  assert.equal(env.sends().length, base + 2);
  assert.equal(env.discovery.peers().length, 3);
});

test("onChange fires on new peer, name/port change and removal, not on repeats", async () => {
  const env = await started();
  env.hear({ id: P1, name: "Pip", port: 23391 });
  assert.equal(env.changes, 1);
  env.clock.advance(100);
  env.hear({ id: P1, name: "Pip", port: 23391 });
  assert.equal(env.changes, 1);
  env.hear({ id: P1, name: "Pop", port: 23391 });
  assert.equal(env.changes, 2);
  env.hear({ id: P1, name: "Pop", port: 23392 });
  assert.equal(env.changes, 3);
  env.hear({ id: P1, bye: true });
  assert.equal(env.changes, 4);
  env.hear({ id: P1, bye: true });
  assert.equal(env.changes, 4);
});

test("a peer expires 95 s after its last announcement; a bye removes it at once", async () => {
  const env = await started();
  env.hear({ id: P1, name: "Pip", port: 23391 });
  env.hear({ id: P2, name: "Zed", port: 23392 });
  env.clock.advance(60000);
  env.hear({ id: P2, name: "Zed", port: 23392 });
  env.clock.advance(34000);
  assert.equal(env.discovery.peers().length, 2);
  env.clock.advance(6000);
  assert.deepEqual(env.discovery.peers().map((p) => p.id), [P2]);
  assert.equal(env.changes, 3);
  env.hear({ id: P2, bye: true });
  assert.deepEqual(env.discovery.peers(), []);
});

test("same id from two addresses is one peer, first address kept while it keeps arriving", async () => {
  const env = await started({ ifaces: { eth0: [ETH], wlan0: [WLAN] } });
  env.hear({ id: P1, name: "Pip", port: 23391 }, "192.168.1.20");
  env.clock.advance(1000);
  env.hear({ id: P1, name: "Pip", port: 23391 }, "10.0.0.20");
  assert.equal(env.discovery.peers().length, 1);
  assert.equal(env.discovery.peers()[0].address, "192.168.1.20");
  assert.equal(env.changes, 1);
  // first address keeps arriving: still first
  env.clock.advance(60000);
  env.hear({ id: P1, name: "Pip", port: 23391 }, "192.168.1.20");
  env.clock.advance(60000);
  env.hear({ id: P1, name: "Pip", port: 23391 }, "10.0.0.20");
  assert.equal(env.discovery.peers()[0].address, "192.168.1.20");
  // first address silent for 95 s: switch to the newest
  env.clock.advance(30000);
  env.hear({ id: P1, name: "Pip", port: 23391 }, "10.0.0.20");
  env.clock.advance(66000);
  env.hear({ id: P1, name: "Pip", port: 23391 }, "10.0.0.20");
  assert.equal(env.discovery.peers().length, 1);
  assert.equal(env.discovery.peers()[0].address, "10.0.0.20");
});

test("an announcement counts only from one of this machine's own networks, on a Clawd port", async () => {
  const env = await started({
    ifaces: {
      lo: [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", internal: true }],
      eth0: [ETH],
      tailscale0: [TAIL],
      docker0: [{ address: "172.17.0.1", netmask: "255.255.0.0", family: "IPv4", internal: false }],
      "br-1a2b": [{ address: "172.18.0.1", netmask: "255.255.0.0", family: "IPv4", internal: false }],
      weird: [{ address: "172.17.5.5", netmask: "255.255.0.0", family: "IPv4", internal: false }],
    },
  });
  env.clock.advance(3000); // let the start-up announcements pass
  const sends = env.sends().length;
  const id = (n) => n.toString(16).padStart(16, "0");
  const ignored = [
    ["192.168.2.20", 23390], // another network
    ["10.1.2.3", 23390],
    ["100.64.0.20", 23390], // beyond Tailscale's /32
    ["127.0.0.1", 23390], // loopback is not a network
    ["172.17.0.2", 23390], // Docker's bridge
    ["172.18.0.2", 23390], // another virtual bridge
    ["192.168.1.21", 8080], // a port no Clawd listens on
    ["192.168.1.21", 23395],
    ["192.168.1.21", 23389],
    ["not an address", 23390],
  ];
  ignored.forEach(([address, port], i) => env.hear({ id: id(i + 1), name: "Spoof", port }, address));
  assert.deepEqual(env.discovery.peers(), [], "never listed, so never dialed");
  assert.equal(env.changes, 0);
  assert.equal(env.sends().length, sends, "and never answered");

  for (const [i, port] of [23390, 23391, 23392, 23393, 23394].entries()) {
    env.hear({ id: id(100 + i), name: "Pip", port }, `192.168.1.${30 + i}`);
  }
  env.hear({ id: id(200), name: "Tai", port: 23390 }, TAIL.address); // this machine, over Tailscale
  assert.equal(env.discovery.peers().length, 6);

  // A bye from elsewhere does not take a neighbor away; one from its network does.
  env.hear({ id: id(100), bye: true }, "192.168.9.9");
  assert.equal(env.discovery.peers().length, 6);
  env.hear({ id: id(100), bye: true }, "192.168.1.30");
  assert.equal(env.discovery.peers().length, 5);
});

test("a real LAN numbered 172.17.x is still heard; Docker's bridge there is not", async () => {
  const at = (address, netmask) => [{ address, netmask, family: "IPv4", internal: false }];
  for (const name of ["eth0", "Wi-Fi", "en0", "wlp2s0", "Ethernet 2"]) {
    const env = await started({ ifaces: { [name]: at("172.17.5.10", "255.255.255.0") } });
    env.hear({ id: P1, name: "Pip", port: 23391 }, "172.17.5.20");
    assert.deepEqual(env.discovery.peers().map((p) => p.address), ["172.17.5.20"], name);
  }
  // Docker's default bridge: by its name, or by its range on an interface that is no LAN.
  for (const name of ["docker0", "weird"]) {
    const env = await started({ ifaces: { [name]: at("172.17.0.1", "255.255.0.0") } });
    env.hear({ id: P1, name: "Pip", port: 23391 }, "172.17.0.2");
    assert.deepEqual(env.discovery.peers(), [], name);
    assert.equal(env.changes, 0, name);
  }
});

test("the networks are read at most once every 30 s, not on every packet", async () => {
  const env = await started();
  env.clock.advance(3000);
  env.hear({ id: P1, name: "Pip", port: 23391 });
  const reads = env.reads;
  for (let i = 0; i < 50; i += 1) env.hear({ id: P1, name: "Pip", port: 23391 });
  assert.equal(env.reads, reads, "50 packets, no read");
  // A network that just came up counts from the next read.
  env.ifaces = { eth0: [ETH], wlan0: [WLAN] };
  env.hear({ id: P2, name: "Zed", port: 23392 }, "10.0.0.20");
  assert.equal(env.discovery.peers().some((p) => p.id === P2), false);
  env.clock.advance(29_999);
  env.hear({ id: P2, name: "Zed", port: 23392 }, "10.0.0.20");
  assert.equal(env.discovery.peers().some((p) => p.id === P2), false);
  env.clock.advance(1);
  env.hear({ id: P2, name: "Zed", port: 23392 }, "10.0.0.20");
  assert.equal(env.discovery.peers().some((p) => p.id === P2), true);
});

test("sends on every external IPv4 interface, setting it before each send", async () => {
  const env = await started({
    ifaces: {
      lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
      eth0: [ETH],
      v6: [{ address: "fe80::1", family: "IPv6", internal: false }],
      tail: [TAIL],
    },
  });
  env.clock.advance(0);
  const log = env.sock().log;
  const i = log.findIndex((e) => e.op === "send");
  assert.equal(log[i - 1].op, "iface");
  assert.deepEqual(env.sends().map((s) => s.iface), [ETH.address, TAIL.address]);
  assert.equal(log[i + 1].op, "iface");
});

test("interfaces are re-read at each announcement; a new one gets membership too", async () => {
  const env = await started();
  env.clock.advance(0);
  env.ifaces = { eth0: [ETH], wlan0: [TAIL] };
  env.clock.advance(1000);
  assert.deepEqual(env.sends().slice(1).map((s) => s.iface), [ETH.address, TAIL.address]);
  const joined = env.sock().log.filter((e) => e.op === "addMembership").map((e) => e.iface);
  assert.deepEqual(joined, [ETH.address, TAIL.address]);
  env.clock.advance(2000);
  assert.equal(env.sock().log.filter((e) => e.op === "addMembership").length, 2);
});

test("an addMembership error (ENODEV) on one interface is skipped", async () => {
  const env = makeEnv({ ifaces: { eth0: [ETH], docker: [TAIL] } });
  env.badMembership.add(ETH.address);
  await env.discovery.start();
  env.clock.advance(0);
  assert.deepEqual(env.sock().log.filter((e) => e.op === "addMembership").map((e) => e.iface), [TAIL.address]);
  assert.equal(env.sends().length, 2);
});

test("if no membership succeeds it keeps running for sending", async () => {
  const env = makeEnv();
  env.badMembership.add(ETH.address);
  await env.discovery.start();
  env.clock.advance(0);
  assert.equal(env.sends().length, 1);
});

test("stop() sends a bye on each interface, closes and leaves no timer", async () => {
  const env = await started({ ifaces: { eth0: [ETH], tail: [TAIL] } });
  env.clock.advance(0);
  const before = env.sends().length;
  await env.discovery.stop();
  const byes = env.sends().slice(before);
  assert.deepEqual(byes.map((s) => s.iface), [ETH.address, TAIL.address]);
  for (const b of byes) assert.deepEqual(parseAnnouncement(b.buf), { id: ME.id, bye: true });
  assert.equal(env.sock().closed, true);
  assert.equal(env.clock.pending(), 0);
});

test("stop() swallows send errors and ignores datagrams afterwards", async () => {
  const env = await started();
  env.sock().send = () => { throw new Error("boom"); };
  await env.discovery.stop();
  env.hear({ id: P1, name: "Pip", port: 23391 });
  assert.deepEqual(env.discovery.peers(), []);
  assert.equal(env.clock.pending(), 0);
});

test("start twice does nothing the second time; start after stop works again", async () => {
  const env = makeEnv();
  await env.discovery.start();
  await env.discovery.start();
  assert.equal(env.sockets.length, 1);
  await env.discovery.stop();
  await env.discovery.start();
  assert.equal(env.sockets.length, 2);
  env.clock.advance(0);
  assert.equal(env.sends().length, 1);
  env.hear({ id: P1, name: "Pip", port: 23391 });
  assert.equal(env.discovery.peers().length, 1);
});

test("peers are capped at 64; a new id beyond the cap is ignored until room frees up", async () => {
  const env = await started();
  env.clock.advance(3000);
  const id = (n) => n.toString(16).padStart(16, "0");
  for (let n = 1; n <= 64; n++) env.hear({ id: id(n), name: "P", port: 23391 });
  assert.equal(env.discovery.peers().length, 64);
  const changes = env.changes;
  const sends = env.sends().length;
  env.clock.advance(2000);
  env.hear({ id: id(100), name: "Extra", port: 23391 });
  assert.equal(env.discovery.peers().length, 64);
  assert.equal(env.changes, changes);
  assert.equal(env.sends().length, sends);
  env.hear({ id: id(1), bye: true });
  env.hear({ id: id(100), name: "Extra", port: 23391 });
  assert.equal(env.discovery.peers().length, 64);
  assert.ok(env.discovery.peers().some((p) => p.id === id(100)));
});

test("stop() then start() without waiting keeps each socket's own jobs", async () => {
  const env = makeEnv();
  await env.discovery.start();
  env.clock.advance(0);
  const first = env.sock();
  const stopping = env.discovery.stop();
  const starting = env.discovery.start();
  await Promise.all([stopping, starting]);
  const second = env.sock();
  assert.notEqual(first, second);
  assert.equal(first.closed, true);
  assert.equal(second.closed, false);
  assert.ok(first.log.some((e) => e.op === "send" && parseAnnouncement(e.buf).bye));
  assert.equal(second.log.filter((e) => e.op === "send").length, 0);
});

test("a late bind error on a socket stopped while binding leaves the new socket alone", async () => {
  const env = makeEnv();
  const starting = env.discovery.start();
  const first = env.sock();
  const stopping = env.discovery.stop();
  env.bindError = null;
  await env.discovery.start();
  const second = env.sock();
  first.emit("error", Object.assign(new Error("late"), { code: "EADDRINUSE" }));
  await Promise.allSettled([starting, stopping]);
  second.emit("message", buildAnnouncement({ id: P1, name: "Pip", port: 23391 }), { address: "192.168.1.20", port: 1 });
  assert.equal(env.discovery.peers().length, 1);
});

test("a fatal bind error makes start() reject", async () => {
  const env = makeEnv();
  env.bindError = Object.assign(new Error("in use"), { code: "EADDRINUSE" });
  await assert.rejects(env.discovery.start(), { code: "EADDRINUSE" });
  assert.equal(env.clock.pending(), 0);
});

test("socket errors after start log only the code and keep going", async (t) => {
  const lines = [];
  t.mock.method(console, "warn", (...a) => lines.push(a.join(" ")));
  const env = await started();
  env.sock().emit("error", Object.assign(new Error("send to 192.168.1.9 failed"), { code: "EHOSTUNREACH" }));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /EHOSTUNREACH/);
  assert.doesNotMatch(lines[0], /192\.168/);
  env.hear({ id: P1, name: "Pip", port: 23391 });
  assert.equal(env.discovery.peers().length, 1);
});

test("CLAWD_FRIENDS_NO_MULTICAST=1 opens no socket and finds no peers", async (t) => {
  const prev = process.env.CLAWD_FRIENDS_NO_MULTICAST;
  t.after(() => {
    if (prev === undefined) delete process.env.CLAWD_FRIENDS_NO_MULTICAST;
    else process.env.CLAWD_FRIENDS_NO_MULTICAST = prev;
  });
  const env = makeEnv();
  process.env.CLAWD_FRIENDS_NO_MULTICAST = "1";
  await env.discovery.start();
  assert.equal(env.sockets.length, 0);
  assert.deepEqual(env.discovery.peers(), []);
  assert.equal(env.clock.pending(), 0);
  await env.discovery.stop();
});

test("two real instances on this machine see each other in under 2 s", async (t) => {
  const joined = [];
  const countingDgram = {
    createSocket(opts) {
      const s = dgramReal.createSocket(opts);
      const orig = s.addMembership.bind(s);
      s.addMembership = (group, iface) => { orig(group, iface); joined.push(iface); };
      // keep test announcements on this machine (loopback), never on the LAN
      const origTtl = s.setMulticastTTL.bind(s);
      s.setMulticastTTL = () => origTtl(0);
      return s;
    },
  };
  const mk = (self, seen) => createDiscovery({ getSelf: () => self, onChange: () => seen.push(1), dgram: countingDgram });
  const idA = "a1a1a1a1a1a1a1a1";
  const idB = "b2b2b2b2b2b2b2b2";
  const seenA = [];
  const seenB = [];
  const a = mk({ id: idA, name: "A", port: 23391 }, seenA);
  const b = mk({ id: idB, name: "B", port: 23392 }, seenB);
  t.after(async () => { await a.stop(); await b.stop(); });
  await a.start();
  await b.start();
  // An announcement is heard only from a network of this machine: some
  // interface that joined the group must be one (a container numbered in
  // Docker's range, or a host with no LAN at all, has none).
  const subnets = localSubnets(os.networkInterfaces());
  if (!joined.some((addr) => inSubnets(addr, subnets))) {
    return t.skip("no multicast membership on an interface whose network is heard");
  }
  const deadline = Date.now() + 1900;
  const sees = (d, id) => d.peers().some((p) => p.id === id);
  while (Date.now() < deadline && !(sees(a, idB) && sees(b, idA))) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(sees(a, idB), "A sees B");
  assert.ok(sees(b, idA), "B sees A");
  assert.equal(a.peers().find((p) => p.id === idB).port, 23392);
});
