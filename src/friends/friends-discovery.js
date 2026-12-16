"use strict";

// Finding the other Clawds on the local network: UDP multicast announcements.
// All I/O is injected so the module can be tested with fakes.

const { MULTICAST, PORTS, buildAnnouncement, parseAnnouncement } = require("./friends-protocol");
const { localSubnets, inSubnets } = require("./friends-interfaces");

const START_DELAYS = [0, 1000, 2000]; // announcements at 0, 1 s and 3 s
const PERIOD_MS = 30000;
const JITTER_MS = 5000;
const PEER_TTL_MS = 95000;
const SWEEP_MS = 5000;
const REPLY_GAP_MS = 2000;
const MAX_PEERS = 64;
const NETWORKS_MS = 30000; // incoming packets read this machine's networks at most this often

function createDiscovery({
  getSelf,
  onChange,
  dgram = require("dgram"),
  networkInterfaces = require("os").networkInterfaces,
  timers = { setTimeout, clearTimeout },
  now = Date.now,
  random = Math.random,
} = {}) {
  let socket = null;
  let state = "idle"; // idle | starting | running
  let startPromise = null;
  let announceTimer = null;
  let sweepTimer = null;
  let lastReply = -Infinity;
  let queue = [];
  let pumping = false;
  const joined = new Set();
  let networks = null; // the subnets announcements may come from, read at networksAt
  let networksAt = -Infinity;
  const peers = new Map(); // id -> { id, name, address, port, lastSeen, addrSeen }

  function notify() {
    try { if (onChange) onChange(); } catch {}
  }

  function externalAddresses() {
    const out = [];
    let all = {};
    try { all = networkInterfaces() || {}; } catch {}
    for (const list of Object.values(all)) {
      for (const i of list || []) {
        if (i && !i.internal && (i.family === "IPv4" || i.family === 4) && i.address) out.push(i.address);
      }
    }
    return out;
  }

  function ourNetworks() {
    const t = now();
    if (networks === null || t - networksAt >= NETWORKS_MS || t < networksAt) {
      let all = {};
      try { all = networkInterfaces() || {}; } catch {}
      networks = localSubnets(all);
      networksAt = t;
    }
    return networks;
  }

  function joinNew(addresses) {
    for (const addr of addresses) {
      if (joined.has(addr)) continue;
      try {
        socket.addMembership(MULTICAST.group, addr);
        joined.add(addr);
      } catch {} // ENODEV, EADDRINUSE...: skip this interface
    }
  }

  // Sends are queued and done one interface at a time: setMulticastInterface
  // is socket-wide and send() may finish after the call returns.
  function pump() {
    if (pumping) return;
    pumping = true;
    const step = () => {
      const job = queue.shift();
      if (!job) { pumping = false; return; }
      const sock = job.sock;
      if (job.close) {
        if (socket === sock) socket = null;
        try { sock.close(() => { job.done(); step(); }); } catch { job.done(); step(); }
        return;
      }
      if (socket !== sock && !job.bye) { step(); return; } // stale: socket is gone
      const addrs = externalAddresses();
      if (!job.bye && socket === sock) joinNew(addrs);
      let i = 0;
      const next = () => {
        if (i >= addrs.length) { step(); return; }
        const addr = addrs[i++];
        let called = false;
        const after = () => { if (!called) { called = true; next(); } };
        try {
          sock.setMulticastInterface(addr);
          sock.send(job.buf, MULTICAST.port, MULTICAST.group, after);
        } catch { after(); }
      };
      next();
    };
    step();
  }

  function enqueue(job) {
    queue.push(job);
    pump();
  }

  function announce() {
    if (state !== "running") return;
    let buf;
    try { buf = buildAnnouncement(getSelf()); } catch { return; }
    enqueue({ sock: socket, buf });
  }

  function scheduleAnnounce(index) {
    const delay = index < START_DELAYS.length
      ? START_DELAYS[index]
      : PERIOD_MS + Math.round((random() * 2 - 1) * JITTER_MS);
    announceTimer = timers.setTimeout(() => {
      announce();
      scheduleAnnounce(index + 1);
    }, delay);
  }

  function sweep() {
    const t = now();
    let removed = false;
    for (const [id, p] of peers) {
      if (t - p.lastSeen >= PEER_TTL_MS) { peers.delete(id); removed = true; }
    }
    if (removed) notify();
    sweepTimer = timers.setTimeout(sweep, SWEEP_MS);
  }

  function onMessage(msg, rinfo) {
    if (state !== "running") return;
    const info = parseAnnouncement(msg);
    if (!info) return;
    let self;
    try { self = getSelf(); } catch { return; }
    if (info.id === self.id) return;
    const address = rinfo && rinfo.address;
    // Only a Clawd on one of this machine's own networks, at a port a Clawd
    // listens on: anything else could make us dial any host and port.
    if (!info.bye && !PORTS.includes(info.port)) return;
    if (!inSubnets(address, ourNetworks())) return;
    const t = now();
    const peer = peers.get(info.id);

    if (info.bye) {
      if (peers.delete(info.id)) notify();
      return;
    }
    if (!peer) {
      if (peers.size >= MAX_PEERS) return;
      peers.set(info.id, { id: info.id, name: info.name, address, port: info.port, lastSeen: t, addrSeen: t });
      notify();
      if (t - lastReply >= REPLY_GAP_MS) {
        lastReply = t;
        announce();
      }
      return;
    }
    peer.lastSeen = t;
    let changed = false;
    if (address === peer.address) {
      peer.addrSeen = t;
    } else if (t - peer.addrSeen >= PEER_TTL_MS) {
      peer.address = address;
      peer.addrSeen = t;
      changed = true;
    } else {
      return; // still hearing the first address: keep it
    }
    if (peer.name !== info.name) { peer.name = info.name; changed = true; }
    if (peer.port !== info.port) { peer.port = info.port; changed = true; }
    if (changed) notify();
  }

  function teardownTimers() {
    if (announceTimer !== null) timers.clearTimeout(announceTimer);
    if (sweepTimer !== null) timers.clearTimeout(sweepTimer);
    announceTimer = sweepTimer = null;
  }

  function start() {
    if (process.env.CLAWD_FRIENDS_NO_MULTICAST === "1") return Promise.resolve();
    if (state !== "idle") return startPromise;
    state = "starting";
    const s = dgram.createSocket({ type: "udp4", reuseAddr: true });
    socket = s;
    startPromise = new Promise((resolve, reject) => {
      let bound = false;
      s.on("error", (err) => {
        if (!bound) {
          bound = true;
          if (socket === s) {
            state = "idle";
            socket = null;
            startPromise = null;
          }
          try { s.close(); } catch {}
          reject(err);
          return;
        }
        console.warn(`[friends] discovery socket error: ${(err && err.code) || "unknown"}`);
      });
      s.on("message", onMessage);
      s.bind(MULTICAST.port, () => {
        if (bound) return;
        bound = true;
        if (socket !== s) { resolve(); return; } // stopped while binding
        try {
          s.setMulticastTTL(1);
          s.setMulticastLoopback(true);
        } catch {}
        state = "running";
        joinNew(externalAddresses());
        scheduleAnnounce(0);
        sweepTimer = timers.setTimeout(sweep, SWEEP_MS);
        resolve();
      });
    });
    return startPromise;
  }

  function stop() {
    if (state === "idle") return Promise.resolve();
    const wasRunning = state === "running";
    state = "idle";
    startPromise = null;
    teardownTimers();
    peers.clear();
    joined.clear();
    networks = null;
    if (!socket) return Promise.resolve();
    return new Promise((resolve) => {
      if (wasRunning) {
        try { enqueue({ sock: socket, bye: true, buf: buildAnnouncement({ id: getSelf().id, bye: true }) }); } catch {}
      }
      enqueue({ sock: socket, close: true, done: resolve });
    });
  }

  function listPeers() {
    return [...peers.values()].map((p) => ({
      id: p.id, name: p.name, address: p.address, port: p.port, lastSeen: p.lastSeen,
    }));
  }

  return { start, stop, peers: listPeers };
}

module.exports = { createDiscovery };
