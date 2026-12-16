"use strict";

// The private line between two Clawds: a WebSocket server on the LAN, the
// invitation (a code both people compare) and one sealed session per friend.
// Sockets, time and the friends file are injected so tests can drive them.
// Nothing here logs a name, address, key, code or message body.

const crypto = require("crypto");
const { PORTS, WS_PATH, MAX_MESSAGE_BYTES, cleanName, parseMessage } = require("./friends-protocol");
const {
  identityId, randomNonce, commitOf, pairingCode, derivePairKey, createSession,
} = require("./friends-channel");

const VERSION = 1;
const MAX_SOCKETS = 32; // inbound WebSockets, each counted until it is really closed
const MAX_TCP = 40; // every TCP connection to the server, upgraded or not
const MAX_TCP_PER_IP = 8; // so one host cannot take every slot from the friends
const MAX_UNPROVEN_PER_IP = 4; // inbound sockets that have not proven a key yet
const MAX_FRIENDS = 24; // same cap as the store
const MAX_PLAIN_BYTES = 1024;
const STEP_MS = 10_000;
const INVITE_MS = 90_000;
const PING_MS = 20_000;
const SILENCE_MS = 60_000;
const JUMP_MS = 60_000;
const RATE_WINDOW_MS = 1000;
const RATE_MAX = 20;
const PAIR_WINDOW_MS = 60_000;
const PAIR_MAX = 3;
const PAIR_IPS_MAX = 256;
const COOLDOWN_MS = 600_000; // after a no, an expiry or a block, that address waits
const SHOWN_WINDOW_MS = 600_000;
const SHOWN_MAX = 3; // invitations put before the person per 10 minutes, from anyone
const REDIAL_MS = [5_000, 15_000, 60_000, 300_000];
const HANDSHAKE_MS = 5000;
const SHUTDOWN_MS = 250;
const CHECK_INTERVAL_MS = 1000; // how often Node enforces the header timeout
const CLOSE_LINGER_MS = 1000; // how long a peer gets to answer our close frame
const OPEN = 1; // WebSocket.OPEN
const CLOSED = 3; // WebSocket.CLOSED
const TAG_BYTES = 16;

const CLOSE = Object.freeze({
  NORMAL: 1000,
  AWAY: 1001,
  POLICY: 1008,
  DUPLICATE: 4000, // another line to the same friend won
  TIMEOUT: 4001, // silence, a step that took too long, or a clock jump
  PROTOCOL: 4002, // a frame that does not open or does not fit the step
  REFUSED: 4003, // not a friend, wrong id, bad pairing
  EXPIRED: 4008, // the invitation ran out
  CROSSED: 4009, // both invited each other: the other invitation goes on
});

// Closes for a peer that broke a rule: if it never proved a key it gets no
// close handshake to stall on.
const HARD_CLOSES = new Set([CLOSE.POLICY, CLOSE.TIMEOUT, CLOSE.PROTOCOL, CLOSE.REFUSED]);

const STATUS_TEXT = { 403: "Forbidden", 404: "Not Found", 503: "Service Unavailable" };
const PEER_ID_RE = /^[0-9a-f]{16}$/;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const HOST_RE = /^[A-Za-z0-9.:-]+$/;

function isBase64(value, bytes) {
  return typeof value === "string" && value.length === Math.ceil(bytes / 3) * 4
    && BASE64_RE.test(value) && Buffer.from(value, "base64").length === bytes;
}

function isName(value) {
  return typeof value === "string" && value.length <= 256;
}

// The frames before a session, checked field by field. Unknown fields are dropped.
function parsePlain(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  switch (raw.t) {
    case "hello":
      return raw.v === VERSION && typeof raw.id === "string" && PEER_ID_RE.test(raw.id) && isBase64(raw.nonce, 32)
        ? { t: "hello", id: raw.id, nonce: raw.nonce } : null;
    case "pair-request":
      return raw.v === VERSION && isName(raw.name) && isBase64(raw.commit, 32)
        ? { t: "pair-request", name: cleanName(raw.name), commit: raw.commit } : null;
    case "pair-keys":
      return isName(raw.name) && isBase64(raw.pub, 44) && isBase64(raw.r, 32)
        ? { t: "pair-keys", name: cleanName(raw.name), pub: raw.pub, r: raw.r } : null;
    case "pair-reveal":
      return isBase64(raw.pub, 44) && isBase64(raw.r, 32) ? { t: "pair-reveal", pub: raw.pub, r: raw.r } : null;
    case "pair-accept":
      return { t: "pair-accept" };
    case "pair-decline":
      return { t: "pair-decline", reason: raw.reason === "busy" || raw.reason === "full" ? raw.reason : null };
    default:
      return null;
  }
}

function parseTarget(address, port) {
  if (typeof address !== "string" || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  let host = address.trim();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (!host || host.length > 253 || !HOST_RE.test(host)) return null;
  const urlHost = host.includes(":") ? `[${host}]` : host; // IPv6 literal
  return { url: `ws://${urlHost}:${port}${WS_PATH}`, label: `${urlHost}:${port}` };
}

// The remote address as one key for IPv4 and IPv4-mapped IPv6.
function remoteIp(address) {
  return String(address || "").replace(/^::ffff:/, "");
}

function refuse(socket, status) {
  try {
    socket.once("finish", () => socket.destroy());
    socket.end(`HTTP/1.1 ${status} ${STATUS_TEXT[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {
    try { socket.destroy(); } catch {}
  }
}

function createFriendsLink({
  store,
  getName,
  emit,
  WebSocket = require("ws"),
  http = require("http"),
  timers = { setTimeout, clearTimeout, setInterval, clearInterval },
  now = Date.now,
} = {}) {
  const WebSocketServer = WebSocket.WebSocketServer || WebSocket.Server;

  let state = "idle"; // idle | starting | running | stopping
  let startPromise = null;
  let stopPromise = null;
  let server = null;
  let wss = null;
  let port = null;
  let self = null; // { id, publicKey, privateKey }
  let keepalive = null;
  let keepaliveDue = 0; // when the pending keepalive pass expects to run
  let incoming = null; // the invitation on our screen: { conn, inviteId, peer, timer }
  let outgoing = null; // our own invitation: { conn, target, r, peer, timer }

  const pendingTimers = new Set();
  const sockets = new Set(); // every ws we hold, until its close event
  const inbound = new Map(); // server-side ws -> its conn, until its close event
  const conns = new Set(); // live connections
  const sessions = new Map(); // friend id -> the proven conn that carries the friendship
  // Friends still shown online after the peer closed their line with 4000:
  // it kept another line, which has not proven its key here yet. For one
  // step (10 s) at most: id -> the timer that then says offline.
  const limbo = new Map();
  const dials = new Map(); // friend id -> { target, tries, timer }
  const pairTries = new Map(); // remote ip -> times of pairing attempts
  // These two outlive stop(): turning Friends off and on must not let a
  // stranger back on the screen sooner.
  const cooling = new Map(); // remote ip -> when its invitation was declined, ran out or was blocked
  let shownAt = []; // when each recent invitation reached the screen

  function fire(type, payload) {
    try {
      if (emit) emit(type, payload);
    } catch {
      console.warn("Clawd friends: event handler failed", type);
    }
  }

  function myName() {
    try { return cleanName(getName ? getName() : undefined); } catch { return cleanName(undefined); }
  }

  // ── timers: every one goes through here so stop() can clear them all ──

  function later(fn, ms) {
    const handle = { id: null };
    handle.id = timers.setTimeout(() => {
      pendingTimers.delete(handle);
      fn();
    }, ms);
    if (handle.id && typeof handle.id.unref === "function") handle.id.unref();
    pendingTimers.add(handle);
    return handle;
  }

  function cancel(handle) {
    if (handle && pendingTimers.delete(handle)) timers.clearTimeout(handle.id);
    return null;
  }

  // A pre-session step must finish within 10 s.
  function arm(conn) {
    cancel(conn.step);
    conn.step = later(() => drop(conn, CLOSE.TIMEOUT), STEP_MS);
  }

  // ── sending ──

  function sendPlain(conn, message) {
    if (conn.closed || conn.ws.readyState !== OPEN) return false;
    try {
      conn.ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  function sendSealed(conn, message) {
    if (!conn.session || conn.closed || conn.ws.readyState !== OPEN) return false;
    let text;
    try { text = JSON.stringify(message); } catch { return false; }
    // Check the size before sealing: a frame we then refuse would skip a number.
    if (typeof text !== "string" || Math.ceil((Buffer.byteLength(text) + TAG_BYTES) / 3) * 4 > MAX_MESSAGE_BYTES) return false;
    let frame;
    try { frame = conn.session.seal(message); } catch { return false; }
    try {
      conn.ws.send(frame);
      return true;
    } catch {
      return false;
    }
  }

  // ── connections ──

  function newConn(ws, role, ip) {
    const conn = {
      ws, role, ip,
      dialedIp: null, // on a line we opened: the IP its socket reached
      phase: role === "client" ? "connecting" : "start",
      closed: false,
      step: null,
      times: [],
      session: null,
      ready: false,
      friendId: null, // who this line is for: the dialed id, or the id its hello named
      nonce: null,
      lastFrameAt: 0,
      noRedial: false,
      pair: null, // pairing state on the invited side
      invite: null, // our invitation, on the inviting side
      newFriend: null, // a pairing waiting for its first sealed frame: { id, name, publicKey, pairKey, address? }
      accepted: null, // on the invited side, the invitation it belongs to: { inviteId }
    };
    conns.add(conn);
    sockets.add(ws);
    if (role === "server") inbound.set(ws, conn);
    ws.on("error", () => {}); // a close always follows
    ws.on("message", (data, isBinary) => onFrame(conn, data, isBinary));
    ws.on("close", (code) => {
      sockets.delete(ws);
      inbound.delete(ws);
      drop(conn, null, code);
    });
    return conn;
  }

  function endSocket(conn, code) {
    const ws = conn.ws;
    if (!conn.ready && HARD_CLOSES.has(code)) {
      try { ws.terminate(); } catch {}
      return;
    }
    try {
      ws.close(code);
    } catch {
      try { ws.terminate(); } catch {}
      return;
    }
    if (ws.readyState === CLOSED) return;
    // A peer that never answers our close frame must not keep the socket.
    const linger = later(() => {
      try { ws.terminate(); } catch {}
    }, CLOSE_LINGER_MS);
    ws.once("close", () => cancel(linger));
  }

  function openClient(target) {
    let ws;
    try {
      ws = new WebSocket(target.url, {
        maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false, handshakeTimeout: HANDSHAKE_MS,
      });
    } catch {
      return null;
    }
    const conn = newConn(ws, "client", null);
    ws.on("upgrade", (response) => {
      try { conn.dialedIp = remoteIp(response.socket.remoteAddress); } catch {}
    });
    ws.on("open", () => onOpen(conn));
    arm(conn);
    return conn;
  }

  function attempting(id) {
    for (const conn of conns) if (conn.role === "client" && conn.friendId === id) return true;
    return false;
  }

  // Who started a line: lower wins when two lines reach the same friend.
  function clientOf(conn) {
    return conn.role === "client" ? self.id : conn.friendId;
  }

  function hasLineFor(id) {
    for (const conn of conns) if (conn.friendId === id) return true;
    return false;
  }

  // True when the id was waiting there.
  function leaveLimbo(id) {
    if (!limbo.has(id)) return false;
    cancel(limbo.get(id));
    limbo.delete(id);
    return true;
  }

  // The line the peer kept must prove itself within one step, like any line;
  // lines that keep coming without proving anything do not hold it online.
  function enterLimbo(id) {
    leaveLimbo(id);
    limbo.set(id, later(() => {
      limbo.delete(id);
      fire("offline", { id });
    }, STEP_MS));
  }

  // A line to a friend is gone: say offline, unless the peer closed it with
  // 4000 and the line it kept is still on its way here. Only a line that
  // proved the key ever carries the friendship.
  function lineGone(conn, id, remoteCode) {
    if (sessions.get(id) === conn) {
      sessions.delete(id);
      if (remoteCode === CLOSE.DUPLICATE && hasLineFor(id)) enterLimbo(id);
      else fire("offline", { id });
    } else if (!hasLineFor(id) && leaveLimbo(id)) {
      fire("offline", { id });
    }
  }

  // Ends a connection once; code null means the socket is already closing.
  function drop(conn, code, remoteCode) {
    if (conn.closed) return;
    conn.closed = true;
    conns.delete(conn);
    conn.step = cancel(conn.step);
    if (code) endSocket(conn, code);
    if (incoming && incoming.conn === conn) {
      const inv = incoming;
      incoming = null;
      cancel(inv.timer);
      if (inv.inviteId) {
        // Withdrawn once on screen (closed, or broken, by the inviter): that
        // address waits as after a no. Not when we ended it for a crossing or a stop.
        if (code !== CLOSE.CROSSED && code !== CLOSE.AWAY) coolDown(conn.ip);
        fire("invite-closed", { inviteId: inv.inviteId });
      }
    }
    if (conn.accepted) {
      // Accepted here, but the inviter never proved the key.
      const { inviteId } = conn.accepted;
      conn.accepted = null;
      fire("invite-closed", { inviteId });
    }
    if (outgoing && outgoing.conn === conn) {
      let status = "unreachable";
      if (remoteCode === CLOSE.CROSSED) status = "crossed";
      else if (remoteCode === CLOSE.EXPIRED && conn.phase === "revealed") status = "expired";
      finishInvite(outgoing, status);
    }
    const id = conn.friendId;
    if (id) lineGone(conn, id, remoteCode);
    if (id && !conn.noRedial) redialLater(id);
  }

  function withinRate(conn) {
    const t = now();
    const times = conn.times;
    if (times.length && t < times[times.length - 1]) times.length = 0; // clock went back
    while (times.length && t - times[0] >= RATE_WINDOW_MS) times.shift();
    times.push(t);
    return times.length <= RATE_MAX;
  }

  function onFrame(conn, data, isBinary) {
    if (conn.closed) return;
    if (isBinary || !Buffer.isBuffer(data) || !withinRate(conn)) {
      drop(conn, CLOSE.PROTOCOL);
      return;
    }
    if (conn.session) {
      onSealed(conn, data.toString("utf8"));
      return;
    }
    const msg = data.length <= MAX_PLAIN_BYTES ? parsePlain(data.toString("utf8")) : null;
    if (!msg) {
      drop(conn, CLOSE.PROTOCOL);
      return;
    }
    if (conn.role === "server") serverStep(conn, msg);
    else clientStep(conn, msg);
  }

  function serverStep(conn, msg) {
    if (msg.t === "hello" && (conn.phase === "start" || conn.phase === "await-hello")) return acceptHello(conn, msg);
    if (msg.t === "pair-request" && conn.phase === "start") return pairRequest(conn, msg);
    if (msg.t === "pair-reveal" && conn.phase === "keys-sent") return pairReveal(conn, msg);
    return drop(conn, CLOSE.PROTOCOL);
  }

  function clientStep(conn, msg) {
    if (msg.t === "pair-keys" && conn.phase === "request-sent") return pairKeys(conn, msg);
    if (msg.t === "pair-decline" && (conn.phase === "request-sent" || conn.phase === "revealed")) return pairDeclined(conn, msg);
    if (msg.t === "pair-accept" && conn.phase === "revealed") return pairAccepted(conn);
    if (msg.t === "hello" && conn.phase === "hello-sent") return helloAnswered(conn, msg);
    return drop(conn, CLOSE.PROTOCOL);
  }

  function onOpen(conn) {
    if (conn.closed) return;
    if (!conn.invite) {
      sendHello(conn);
      return;
    }
    let commit;
    try { commit = commitOf(self.publicKey, conn.invite.r); } catch { return drop(conn, CLOSE.PROTOCOL); }
    sendPlain(conn, { t: "pair-request", v: VERSION, name: myName(), commit });
    conn.phase = "request-sent";
    arm(conn);
  }

  // ── hello and the session ──

  function sendHello(conn) {
    conn.nonce = randomNonce();
    sendPlain(conn, { t: "hello", v: VERSION, id: self.id, nonce: conn.nonce });
    conn.phase = "hello-sent";
    arm(conn);
  }

  // The key a line uses: the one a pairing on this socket just made, else the stored one.
  function keyFor(conn, id) {
    if (conn.newFriend) return conn.newFriend.id === id ? conn.newFriend.pairKey : null;
    const friend = store.get(id);
    return friend ? friend.pairKey : null;
  }

  function acceptHello(conn, msg) {
    if (conn.phase === "await-hello" && msg.id !== conn.newFriend.id) return drop(conn, CLOSE.REFUSED);
    const pairKey = keyFor(conn, msg.id);
    if (!pairKey || store.isBlocked(msg.id) || msg.id === self.id) return drop(conn, CLOSE.REFUSED);
    const nonce = randomNonce();
    let session;
    try {
      session = createSession({ pairKey, nonceClient: msg.nonce, nonceServer: nonce, role: "server" });
    } catch {
      return drop(conn, CLOSE.REFUSED);
    }
    conn.friendId = msg.id;
    sendPlain(conn, { t: "hello", v: VERSION, id: self.id, nonce });
    return beginSession(conn, session);
  }

  function helloAnswered(conn, msg) {
    const pairKey = msg.id === conn.friendId ? keyFor(conn, msg.id) : null;
    if (!pairKey || store.isBlocked(msg.id)) return drop(conn, CLOSE.REFUSED);
    let session;
    try {
      session = createSession({ pairKey, nonceClient: conn.nonce, nonceServer: msg.nonce, role: "client" });
    } catch {
      return drop(conn, CLOSE.REFUSED);
    }
    return beginSession(conn, session);
  }

  function beginSession(conn, session) {
    conn.session = session;
    conn.phase = "session";
    conn.lastFrameAt = now();
    sendSealed(conn, { t: "ping" });
    arm(conn); // until the first sealed frame from the other side opens
  }

  // A line counts only once a sealed frame from it opened: a hello alone
  // proves nothing, so a stranger can never push a real friend off.
  function claim(conn) {
    const id = conn.friendId;
    const current = sessions.get(id); // proven lines only
    if (current) {
      if (clientOf(current) < clientOf(conn)) {
        conn.noRedial = true;
        drop(conn, CLOSE.DUPLICATE);
        return false;
      }
      sessions.set(id, conn);
      current.noRedial = true;
      drop(current, CLOSE.DUPLICATE);
    } else {
      sessions.set(id, conn);
    }
    const entry = dials.get(id);
    if (entry) {
      entry.tries = 0;
      entry.timer = cancel(entry.timer);
    }
    if (!current && !leaveLimbo(id)) fire("online", { id });
    return true;
  }

  // The first sealed frame of a pairing opened: only now is the other side
  // known to hold the private key, so only now is the friend written down.
  function savePairing(conn) {
    const pal = conn.newFriend;
    conn.newFriend = null;
    const record = { id: pal.id, name: pal.name, publicKey: pal.publicKey, pairKey: pal.pairKey };
    if (conn.role === "client") record.address = pal.address;
    const saved = store.get(pal.id)
      ? store.rekey(pal.id, record) // an old friend keeps points and history
      : store.add({ address: null, ...record });
    const inv = conn.role === "client" && outgoing && outgoing.conn === conn ? outgoing : null;
    if (!saved) {
      if (inv) finishInvite(inv, "full");
      conn.noRedial = true;
      drop(conn, CLOSE.NORMAL); // the invited side says invite-closed from drop()
      return false;
    }
    if (conn.role === "server") {
      conn.accepted = null;
      fire("friend-added", { id: pal.id });
      return !conn.closed;
    }
    const entry = dials.get(pal.id);
    if (entry) {
      entry.target = inv ? inv.target : entry.target;
      entry.timer = cancel(entry.timer);
    } else if (inv) {
      dials.set(pal.id, { target: inv.target, tries: 0, timer: null });
    }
    conn.invite = null;
    if (inv) finishInvite(inv, "accepted", { id: pal.id, name: pal.name });
    return !conn.closed;
  }

  // bye and unfriend end every line to that friend, proven or not.
  function endFriendLines(id, code) {
    undial(id);
    for (const conn of [...conns]) {
      if (conn.friendId !== id) continue;
      conn.noRedial = true;
      drop(conn, code);
    }
  }

  function onSealed(conn, text) {
    const raw = conn.session.open(text);
    if (!raw) {
      drop(conn, CLOSE.PROTOCOL);
      return;
    }
    conn.lastFrameAt = now();
    if (!conn.ready) {
      conn.ready = true;
      conn.step = cancel(conn.step);
      if (conn.newFriend && !savePairing(conn)) return;
      if (!claim(conn) || conn.closed) return;
    }
    const msg = parseMessage(raw);
    if (!msg) return; // unknown or malformed: ignored, the line stays
    const id = conn.friendId;
    switch (msg.t) {
      case "ping":
        sendSealed(conn, { t: "pong" });
        return;
      case "pong":
        return;
      case "bye":
        endFriendLines(id, CLOSE.NORMAL);
        return;
      case "unfriend":
        endFriendLines(id, CLOSE.NORMAL);
        if (store.remove(id)) fire("friend-removed", { id });
        return;
      default:
        if (sessions.get(id) === conn) fire("message", { id, message: msg });
    }
  }

  // ── keepalive: pings, silence and clock jumps ──

  function scheduleKeepalive() {
    const expected = now() + PING_MS;
    keepaliveDue = expected;
    keepalive = later(() => {
      keepalive = null;
      beat(expected);
    }, PING_MS);
  }

  // The PC woke up: its timers may not have run while it slept, so the pass
  // runs now (a clock that jumped drops every line) and starts its 20 s over.
  function checkNow() {
    if (state !== "running" || !keepalive) return;
    keepalive = cancel(keepalive);
    beat(keepaliveDue);
  }

  function beat(expected) {
    const t = now();
    // Asleep or the clock was changed: every line may be dead, start over.
    const jumped = Math.abs(t - expected) > JUMP_MS;
    for (const conn of [...conns]) {
      if (conn.closed || !conn.session) continue;
      if (jumped || t - conn.lastFrameAt >= SILENCE_MS) drop(conn, CLOSE.TIMEOUT);
      else if (conn.ready) sendSealed(conn, { t: "ping" });
    }
    if (state === "running") scheduleKeepalive();
  }

  // ── dialing ──

  function redialLater(id) {
    const entry = dials.get(id);
    if (!entry || entry.timer || state !== "running") return;
    if (sessions.has(id) || attempting(id)) return;
    const wait = REDIAL_MS[Math.min(entry.tries, REDIAL_MS.length - 1)];
    entry.tries += 1;
    entry.timer = later(() => {
      entry.timer = null;
      if (dials.get(id) !== entry || sessions.has(id) || attempting(id)) return;
      connectFriend(id, entry);
    }, wait);
  }

  function connectFriend(id, entry) {
    if (!store.get(id) || store.isBlocked(id)) {
      dials.delete(id);
      return false;
    }
    const conn = openClient(entry.target);
    if (!conn) return false;
    conn.friendId = id;
    return true;
  }

  function dial(options) {
    const { address, port: remotePort, id } = options || {};
    if (state !== "running" || typeof id !== "string" || !PEER_ID_RE.test(id)) return false;
    const target = parseTarget(address, remotePort);
    if (!target || !store.get(id) || store.isBlocked(id)) return false;
    let entry = dials.get(id);
    if (entry) entry.target = target;
    else {
      entry = { target, tries: 0, timer: null };
      dials.set(id, entry);
    }
    if (sessions.has(id) || attempting(id)) return false;
    entry.timer = cancel(entry.timer);
    return connectFriend(id, entry);
  }

  function undial(id) {
    const entry = dials.get(id);
    if (!entry) return false;
    cancel(entry.timer);
    dials.delete(id);
    return true;
  }

  // ── invitations, our side (we are A, the client) ──

  function finishInvite(inv, status, friend) {
    if (outgoing !== inv) return;
    outgoing = null;
    inv.timer = cancel(inv.timer);
    fire("invite-result", friend ? { status, friend } : { status });
  }

  function invite(options) {
    if (state !== "running") return false;
    cancelInvite();
    const { address, port: remotePort } = options || {};
    const target = parseTarget(address, remotePort);
    const inv = { conn: null, target, r: randomNonce(), peer: null, timer: null };
    outgoing = inv;
    const conn = target ? openClient(target) : null;
    if (!conn) {
      // Never emit from inside the call.
      queueMicrotask(() => finishInvite(inv, "unreachable"));
      return true;
    }
    conn.invite = inv;
    inv.conn = conn;
    return true;
  }

  function cancelInvite() {
    const inv = outgoing;
    if (!inv) return false;
    outgoing = null;
    inv.timer = cancel(inv.timer);
    if (inv.conn) drop(inv.conn, CLOSE.NORMAL);
    return true;
  }

  // Another pairing with the same peer in progress here, if any.
  function otherPairing(id, conn) {
    if (outgoing && outgoing.conn !== conn && outgoing.peer && outgoing.peer.id === id) {
      return { conn: outgoing.conn, mine: true };
    }
    if (incoming && incoming.conn !== conn && incoming.peer && incoming.peer.id === id) {
      return { conn: incoming.conn, mine: false };
    }
    for (const c of conns) {
      if (c !== conn && c.role === "server" && c.newFriend && c.newFriend.id === id) return { conn: c, mine: false };
    }
    return null;
  }

  // Both invited each other. Both ends apply the same rule: the invitation
  // whose inviter has the lower id goes on, the other ends without a bubble.
  // Returns true when the pairing on `conn` (ours when `mine`) is the one that ends.
  function settleCrossing(conn, id, mine) {
    const other = otherPairing(id, conn);
    if (!other || other.mine === mine) return false;
    // An id is not proven before the key is: anyone can reveal someone's
    // public key. Only an invitation from the address ours reached crosses it;
    // any other one is an ordinary invitation.
    const [ours, theirs] = mine ? [conn, other.conn] : [other.conn, conn];
    if (!ours || !theirs || !ours.dialedIp || ours.dialedIp !== theirs.ip) return false;
    const keepThis = (mine ? self.id : id) < (other.mine ? self.id : id);
    const loser = keepThis ? other : { conn, mine };
    if (loser.mine && outgoing && outgoing.conn === loser.conn) finishInvite(outgoing, "crossed");
    drop(loser.conn, CLOSE.CROSSED);
    return !keepThis;
  }

  function pairKeys(conn, msg) {
    const inv = conn.invite;
    if (!inv || outgoing !== inv) return drop(conn, CLOSE.PROTOCOL);
    let id, code, pairKey;
    try {
      id = identityId(msg.pub);
      if (id === self.id || store.isBlocked(id)) throw new Error("refused");
      code = pairingCode({ pubA: self.publicKey, pubB: msg.pub, rA: inv.r, rB: msg.r });
      // Throws for a low-order key: treated as a failed pairing.
      pairKey = derivePairKey({ privateKey: self.privateKey, peerPublicKey: msg.pub, rA: inv.r, rB: msg.r });
    } catch {
      return drop(conn, CLOSE.REFUSED);
    }
    if (!store.get(id) && store.list().length >= MAX_FRIENDS) {
      finishInvite(inv, "full");
      return drop(conn, CLOSE.NORMAL);
    }
    if (settleCrossing(conn, id, true) || conn.closed) return undefined;
    inv.peer = { id, name: msg.name, publicKey: msg.pub, pairKey };
    sendPlain(conn, { t: "pair-reveal", pub: self.publicKey, r: inv.r });
    conn.phase = "revealed";
    conn.step = cancel(conn.step);
    inv.timer = later(() => {
      if (outgoing !== inv) return;
      finishInvite(inv, "expired");
      drop(conn, CLOSE.EXPIRED);
    }, INVITE_MS);
    return fire("invite-code", { name: msg.name, code });
  }

  function pairDeclined(conn, msg) {
    // "busy": not now (a bubble is already open there, or this address has to
    // wait): try again in a few minutes. alive.15 told it as "unreachable".
    const status = msg.reason === "full" ? "full" : msg.reason === "busy" ? "busy" : "declined";
    if (conn.invite) finishInvite(conn.invite, status);
    return drop(conn, CLOSE.NORMAL);
  }

  // Accepted: the same socket goes on with a hello under the new key. The
  // friend is written down, and the result told, only once that key is proven.
  function pairAccepted(conn) {
    const inv = conn.invite;
    if (!inv || outgoing !== inv || !inv.peer) return drop(conn, CLOSE.PROTOCOL);
    inv.timer = cancel(inv.timer); // the 10 s steps take over
    conn.friendId = inv.peer.id;
    conn.newFriend = { ...inv.peer, address: inv.target.label };
    return sendHello(conn);
  }

  // ── invitations, their side (we are B, the server) ──

  function coolDown(ip) {
    if (!ip) return;
    cooling.delete(ip);
    cooling.set(ip, now());
    while (cooling.size > PAIR_IPS_MAX) cooling.delete(cooling.keys().next().value);
  }

  function coolingDown(ip, t) {
    const at = cooling.get(ip);
    if (at === undefined) return false;
    if (at <= t && t - at < COOLDOWN_MS) return true;
    cooling.delete(ip);
    return false;
  }

  function shownRecently(t) {
    shownAt = shownAt.filter((at) => at <= t && t - at < SHOWN_WINDOW_MS);
    return shownAt.length;
  }

  // At most 3 attempts per address per minute, whatever their answer.
  function pairAllowed(ip) {
    const t = now();
    const recent = (pairTries.get(ip) || []).filter((at) => at <= t && t - at < PAIR_WINDOW_MS);
    pairTries.delete(ip);
    if (recent.length >= PAIR_MAX) {
      pairTries.set(ip, recent);
      return false;
    }
    recent.push(t);
    pairTries.set(ip, recent);
    while (pairTries.size > PAIR_IPS_MAX) pairTries.delete(pairTries.keys().next().value);
    return true;
  }

  // Not now: an address that was just told no (or whose invitation ran out),
  // past the few invitations a person sees per 10 minutes, or one bubble
  // already open. A pairing between its first and last step counts too.
  function notNow(ip) {
    const t = now();
    return coolingDown(ip, t) || shownRecently(t) >= SHOWN_MAX || !!incoming;
  }

  function pairRequest(conn, msg) {
    if (!pairAllowed(conn.ip)) return drop(conn, CLOSE.POLICY); // no answer at all
    if (notNow(conn.ip)) {
      sendPlain(conn, { t: "pair-decline", reason: "busy" });
      return drop(conn, CLOSE.NORMAL);
    }
    if (store.list().length >= MAX_FRIENDS) {
      sendPlain(conn, { t: "pair-decline", reason: "full" });
      return drop(conn, CLOSE.NORMAL);
    }
    const r = randomNonce();
    conn.pair = { name: msg.name, commit: msg.commit, r };
    incoming = { conn, inviteId: null, peer: null, timer: null };
    sendPlain(conn, { t: "pair-keys", name: myName(), pub: self.publicKey, r });
    conn.phase = "keys-sent";
    return arm(conn);
  }

  function pairReveal(conn, msg) {
    const pair = conn.pair;
    if (!incoming || incoming.conn !== conn) return drop(conn, CLOSE.PROTOCOL);
    let id, code, pairKey;
    try {
      if (commitOf(msg.pub, msg.r) !== pair.commit) throw new Error("commit");
      id = identityId(msg.pub);
      if (id === self.id || store.isBlocked(id)) throw new Error("refused");
      code = pairingCode({ pubA: msg.pub, pubB: self.publicKey, rA: msg.r, rB: pair.r });
      pairKey = derivePairKey({ privateKey: self.privateKey, peerPublicKey: msg.pub, rA: msg.r, rB: pair.r });
    } catch {
      return drop(conn, CLOSE.REFUSED);
    }
    if (settleCrossing(conn, id, false) || conn.closed) return undefined;
    conn.step = cancel(conn.step);
    conn.phase = "asked";
    const inviteId = crypto.randomBytes(8).toString("hex");
    const inv = incoming;
    inv.inviteId = inviteId;
    inv.peer = { id, name: pair.name, publicKey: msg.pub, pairKey };
    inv.timer = later(() => {
      if (incoming !== inv) return;
      incoming = null;
      coolDown(conn.ip);
      fire("invite-closed", { inviteId });
      drop(conn, CLOSE.EXPIRED);
    }, INVITE_MS);
    shownAt.push(now());
    return fire("invite", { inviteId, name: pair.name, code });
  }

  function isAsking(inviteId) {
    return !!incoming && !!incoming.inviteId && typeof inviteId === "string" && incoming.inviteId === inviteId;
  }

  function answerInvite(inviteId, accept) {
    if (!isAsking(inviteId)) return false;
    const inv = incoming;
    incoming = null;
    cancel(inv.timer);
    const conn = inv.conn;
    if (accept !== true) {
      coolDown(conn.ip);
      sendPlain(conn, { t: "pair-decline" });
      drop(conn, CLOSE.NORMAL);
      return true;
    }
    if (!store.get(inv.peer.id) && store.list().length >= MAX_FRIENDS) {
      sendPlain(conn, { t: "pair-decline", reason: "full" });
      drop(conn, CLOSE.NORMAL);
      fire("invite-closed", { inviteId });
      return true;
    }
    // Nothing is stored yet: the inviter must first prove it holds the private
    // key, with a hello and a sealed frame under the new pair key.
    conn.newFriend = inv.peer;
    conn.accepted = { inviteId };
    sendPlain(conn, { t: "pair-accept" });
    conn.phase = "await-hello";
    arm(conn);
    return true;
  }

  // "Block" on an invitation: a no like "Not now" (its address waits 10
  // minutes), and the inviter's id blocked, unless it is a friend's. The
  // reveal only shows a public key, which every Clawd hands to anyone who
  // asks; nothing proves the private key before Accept. So a friend is never
  // blocked or removed from here: its own row, behind a proven line, can.
  // The Blocked list in Settings shows it by the name it invited with.
  // False when that invitation is gone.
  function blockInvite(inviteId) {
    if (!isAsking(inviteId)) return false;
    const { id, name } = incoming.peer;
    answerInvite(inviteId, false);
    if (!store.get(id)) store.block(id, name);
    return true;
  }

  // ── friends ──

  function send(friendId, message) {
    const conn = sessions.get(friendId);
    return !!conn && sendSealed(conn, message);
  }

  function online() {
    return [...sessions.keys(), ...limbo.keys()];
  }

  function removeFriend(id) {
    undial(id);
    const conn = sessions.get(id);
    if (conn) sendSealed(conn, { t: "unfriend" });
    for (const c of [...conns]) {
      if (c.friendId !== id) continue;
      c.noRedial = true;
      drop(c, CLOSE.NORMAL);
    }
    return store.remove(id);
  }

  // ── server ──

  function onUpgrade(req, socket, head) {
    socket.on("error", () => {});
    if (state !== "running" || !wss) return refuse(socket, 503);
    if (req.url !== WS_PATH) return refuse(socket, 404);
    // Only browsers send Origin: a web page must never reach the Clawd.
    if (req.headers.origin !== undefined || req.headers["sec-websocket-origin"] !== undefined) return refuse(socket, 403);
    const ip = remoteIp(req.socket && req.socket.remoteAddress);
    // Sockets count until their close event, so one closing slowly still holds its slot.
    let unproven = 0;
    for (const conn of inbound.values()) if (conn.ip === ip && !conn.ready) unproven += 1;
    if (inbound.size >= MAX_SOCKETS || unproven >= MAX_UNPROVEN_PER_IP) return refuse(socket, 503);
    return wss.handleUpgrade(req, socket, head, (ws) => {
      if (state !== "running") {
        ws.terminate();
        return;
      }
      arm(newConn(ws, "server", ip));
    });
  }

  function listen(srv, candidate) {
    return new Promise((resolve, reject) => {
      const onError = (error) => {
        srv.removeListener("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        srv.removeListener("error", onError);
        resolve();
      };
      srv.once("error", onError);
      srv.once("listening", onListening);
      try {
        srv.listen(candidate, "0.0.0.0");
      } catch (error) {
        srv.removeListener("error", onError);
        srv.removeListener("listening", onListening);
        reject(error);
      }
    });
  }

  async function boot() {
    self = store.identity();
    const srv = http.createServer({
      headersTimeout: STEP_MS, requestTimeout: STEP_MS, connectionsCheckingInterval: CHECK_INTERVAL_MS,
    }, (req, res) => {
      res.writeHead(404, { Connection: "close", "Content-Length": "0" });
      res.end();
    });
    srv.maxConnections = MAX_TCP; // Node drops any connection past this at once
    const perIp = new Map(); // remote ip -> open TCP connections, upgraded or not
    srv.on("connection", (socket) => {
      const ip = remoteIp(socket.remoteAddress);
      const open = perIp.get(ip) || 0;
      if (open >= MAX_TCP_PER_IP) {
        socket.destroy();
        return;
      }
      perIp.set(ip, open + 1);
      socket.once("close", () => {
        const left = (perIp.get(ip) || 1) - 1;
        if (left > 0) perIp.set(ip, left);
        else perIp.delete(ip);
      });
      // A connection that sends nothing at all is not covered by the header
      // timeout. ws clears this timer once the socket is upgraded.
      socket.setTimeout(STEP_MS, () => socket.destroy());
    });
    srv.on("upgrade", onUpgrade);
    srv.on("clientError", (error, socket) => {
      try { socket.destroy(); } catch {}
    });
    let bound = null;
    let lastError = null;
    for (const candidate of PORTS) {
      try {
        await listen(srv, candidate);
        bound = candidate;
        break;
      } catch (error) {
        lastError = error;
        if (!error || (error.code !== "EADDRINUSE" && error.code !== "EACCES")) break;
      }
    }
    if (bound === null) {
      srv.on("error", () => {});
      try { srv.close(); } catch {}
      throw lastError || new Error("no free port");
    }
    srv.on("error", () => {}); // a late server error must not take the app down
    server = srv;
    port = bound;
    wss = new WebSocketServer({
      noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false, clientTracking: false,
    });
    wss.on("error", () => {});
    state = "running";
    scheduleKeepalive();
    return port;
  }

  function start() {
    if (state === "running") return Promise.resolve(port);
    if (startPromise) return startPromise;
    const begin = stopPromise ? stopPromise.then(() => undefined) : Promise.resolve();
    state = "starting";
    const promise = begin.then(boot).catch((error) => {
      state = "idle";
      throw error;
    });
    startPromise = promise;
    promise.then(() => { startPromise = null; }, () => { startPromise = null; });
    return promise;
  }

  // Waits for every socket and the server to close, cutting off peers that do
  // not finish the close handshake. Real time on purpose: an injected clock
  // that nobody advances would keep stop() waiting forever.
  function closeAll(srv, socketServer, closing) {
    if (socketServer) {
      try { socketServer.close(); } catch {}
    }
    const waits = closing.map((ws) => (ws.readyState === 3 ? null : new Promise((resolve) => ws.once("close", resolve))));
    waits.push(new Promise((resolve) => {
      try { srv.close(() => resolve()); } catch { resolve(); }
    }));
    let grace = null;
    const force = new Promise((resolve) => {
      grace = setTimeout(() => {
        grace = null;
        for (const ws of closing) {
          try { ws.terminate(); } catch {}
        }
        try { if (srv.closeAllConnections) srv.closeAllConnections(); } catch {}
        resolve();
      }, SHUTDOWN_MS);
    });
    return Promise.race([Promise.all(waits), force])
      .then(() => undefined)
      .finally(() => {
        if (grace) clearTimeout(grace);
      });
  }

  async function shutdown() {
    if (startPromise) {
      try { await startPromise; } catch {}
    }
    if (state !== "running") return;
    state = "stopping";
    keepalive = cancel(keepalive);
    for (const entry of dials.values()) cancel(entry.timer);
    dials.clear();
    pairTries.clear();
    if (outgoing) {
      // Our own invitation just stops, as with cancelInvite().
      const inv = outgoing;
      outgoing = null;
      cancel(inv.timer);
    }
    for (const conn of [...conns]) {
      conn.noRedial = true;
      if (conn.ready && sessions.get(conn.friendId) === conn) sendSealed(conn, { t: "bye" });
      drop(conn, CLOSE.AWAY);
    }
    for (const handle of pendingTimers) timers.clearTimeout(handle.id);
    pendingTimers.clear();
    sessions.clear(); // already empty: every line was dropped above
    limbo.clear();
    const srv = server;
    const socketServer = wss;
    server = null;
    wss = null;
    port = null;
    await closeAll(srv, socketServer, [...sockets]);
    state = "idle";
  }

  function stop() {
    // A start queued behind a running stop needs a stop of its own.
    if (stopPromise && !startPromise) return stopPromise;
    const promise = stopPromise ? stopPromise.then(shutdown) : shutdown();
    stopPromise = promise;
    promise.finally(() => {
      if (stopPromise === promise) stopPromise = null;
    }).catch(() => {});
    return promise;
  }

  return {
    start, stop, dial, undial, invite, cancelInvite, answerInvite, blockInvite, send, online, removeFriend, checkNow,
  };
}

module.exports = { createFriendsLink };
