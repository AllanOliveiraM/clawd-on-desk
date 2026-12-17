"use strict";

// Clawd Amigos as one service main.js turns on and off: the friends file, the
// search on the LAN and the private line together. It decides who dials whom,
// sends our profile, waves and parties, and asks about invitations in the
// bubble next to the pet. With `visits` it also runs the visits of each
// session (src/friends/friends-visit.js), and with `ball` its ball games
// (src/friends/friends-ball.js): they start with the line and end, telling
// the friend, before it closes. One thing at a time: no rally during a
// visit or an open invitation, no visit during a rally, and a visit asked
// for midway ends the rally with no score. It counts the moments friends
// share (src/friends/friends-friendship.js), says when a friendship grew,
// and every 10 minutes may send our Clawd to a friend on his own. Nothing
// here logs a name, address, key, code or message body: only message types,
// counts and error codes.

const net = require("net");
const { PORTS, sanitizeProfile } = require("./friends-protocol");
const {
  showInviteBubble, showWaveBubble, showWaveFailedBubble, showVisitRefusedBubble, showLevelUpBubble, showHatBubble,
  showRallyBubble, showBallRefusedBubble,
} = require("./friends-bubble");
const { POINTS, levelOf, addMoment, shouldVisit } = require("./friends-friendship");
const { LAN_IF_RE, reachableIPv4 } = require("./friends-interfaces");

const PROFILE_QUIET_MS = 2000;
const CHECK_MS = 15_000;
const UNSEEN_MS = 10_000;
const SEEN_DIAL_MS = 30_000; // seen this long and still not online: the higher id dials too
const GREET_GAP_MS = 10_000; // a received wave greets at most this often per friend
const WAVE_SEND_GAP_MS = 3000; // we wave at a friend at most this often
const WAVE_BUBBLE_GAP_MS = 30_000;
const WAVE_FAILED_GAP_MS = 3000; // "{name} didn't get your wave" at most this often
const PARTY_GAP_MS = 60_000;
const RESULT_MS = 10_000;
const NOTIFY_MS = 250; // at most one change told per 250 ms
const DISPOSE_MS = 400; // the quit drain gives us 500 ms
const DRAW_MS = 10 * 60_000; // a visit nobody asked for: one draw this often
const BALL_RECORD_MAX = 10_000; // as many touches as a ball message can carry
const MIN_PORT = 1024;
const MAX_PORT = 65535;
const ID_RE = /^[0-9a-f]{16}$/;
const HOSTNAME_RE = /^[A-Za-z0-9.-]{1,253}$/;
const OPS = new Set([
  "invite", "invite-address", "cancel-invite", "answer-invite", "block-invite", "wave", "remove", "block", "unblock",
  "visit", "recall", "send-home", "ball", "set-side",
]);
const TAILSCALE_IF_RE = /^tailscale/i;

const OK = Object.freeze({ status: "ok" });
const fail = (message) => ({ status: "error", message });
const isId = (value) => typeof value === "string" && ID_RE.test(value);
// The side of this screen a friend's is on: "left", "right", or null (either).
const sideOf = (friend) => (friend && (friend.side === "left" || friend.side === "right") ? friend.side : null);

// "host", "host:port", "[v6]", "[v6]:port" or a bare IPv6 address ->
// { host, port } with port null when none was given; null for anything else.
function parseAddress(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || /\s/.test(text)) return null;
  let host = text;
  let portText = null;
  if (text.startsWith("[")) {
    const match = /^\[([^\]]+)\](?::([^:]*))?$/.exec(text);
    if (!match || !net.isIPv6(match[1])) return null;
    host = match[1];
    portText = match[2] === undefined ? null : match[2];
  } else if (text.indexOf(":") !== text.lastIndexOf(":")) {
    if (!net.isIPv6(text)) return null; // a bare IPv6 address carries no port
  } else if (text.includes(":")) {
    const at = text.indexOf(":");
    host = text.slice(0, at);
    portText = text.slice(at + 1);
  }
  if (!net.isIPv4(host) && !net.isIPv6(host) && !HOSTNAME_RE.test(host)) return null;
  if (portText === null) return { host, port: null };
  if (!/^\d{1,5}$/.test(portText)) return null;
  const port = Number(portText);
  return port >= MIN_PORT && port <= MAX_PORT ? { host, port } : null;
}

// 100.64.0.0/10: the range Tailscale hands out.
function isTailscaleAddress(address) {
  const [a, b] = address.split(".").map(Number);
  return a === 100 && b >= 64 && b <= 127;
}

// This machine's IPv4 addresses another person could type: Wi-Fi and
// Ethernet first, then Tailscale, then the rest; Docker and other virtual
// bridges left out (friends-interfaces.js decides which ones count).
function listAddresses(interfaces) {
  const found = [];
  for (const { name, address } of reachableIPv4(interfaces)) {
    if (found.some((f) => f.address === address)) continue;
    const rank = LAN_IF_RE.test(name) ? 0 : TAILSCALE_IF_RE.test(name) || isTailscaleAddress(address) ? 1 : 2;
    found.push({ address, rank, order: found.length });
  }
  return found.sort((a, b) => a.rank - b.rank || a.order - b.order).map((f) => f.address);
}

// Real time on purpose: an injected clock that nobody advances must never
// keep the app from quitting.
function within(work, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    Promise.resolve(work).then(() => {
      clearTimeout(timer);
      resolve();
    }, () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function warn(message, error) {
  // The error code only: messages may carry addresses.
  console.warn(`Clawd friends: ${message}`, (error && error.code) || "");
}

// visits (optional): what a visit needs from main.js.
//   pet: { playSocial, stopSocial, setSocial, startAway, endAway }, the
//     companion runtime;
//   openGuest({ friendId, onSendHome, onLost }) -> a guest window
//     (src/friends/guest-window.js);
//   canHost(guestHere) -> true, "off" or anything else (busy): guestHere is
//     true once a visit is under way here, which then only checks for work;
//   canTravel(mode) -> boolean ("box", or "thrown": asked while he is still
//     in the air); personality() -> ours; hasArt(key) -> boolean;
//   canWander() -> boolean: he may leave on his own (the idle mode is not
//     "Stay put"); without it he never does;
//   skit: a skit id every visit here plays after hello (tests only), or null;
//   setHead(value), ownHat(): a hat between friends on our pet, in memory
//     only, and the hat he wears of his own (friends-visit.js has the rest);
//   outerSide(side) -> "left" | "right", optional: the outer edge a thrown
//     guest whose screen is on `side` of ours flies in by (as the ball's);
//   onHatTaken(friendId), optional: a hat changed heads with this friend.
// getConfig() -> { enabled, name, visits, spontaneous }: visits is "Accept
//   visits", spontaneous "Visit friends on his own"; both on for the draw.
// ball (optional): what a ball game needs from main.js:
//   pet: { playSocial, stopSocial, setSocial, duration(key) }, the companion
//     runtime; openBall() -> the ball window (src/friends/ball-window.js),
//     made on first use; canPlay() -> boolean, the pet may play (no work,
//     not mini, not hidden, the clawd theme), asked all through a rally;
//     canStart() -> boolean, and he can start a scene now (awake, idle),
//     asked before a new one (canPlay when missing); getHostBounds() -> the pet's
//     body on screen; getWorkArea(); outerSide(prefer) -> "left" | "right",
//     the edge the ball goes by with a friend whose screen is on the
//     `prefer` side of ours ("left", "right" or null for either side);
//     personality() -> ours.
// onRallyEnd({ friendId, n, winner }): a rally ended with a score (winner
//   "me" or "friend"), once.
function createFriendsService({
  filePath,
  getConfig,
  getProfile,
  playSocial,
  bubble = null, // { updateBubble, t, getLang, getDoNotDisturb }
  onChange,
  visits: visitHooks = null,
  ball: ballHooks = null,
  onRallyEnd = null,
  deps = {},
} = {}) {
  const {
    createStore = require("./friends-store").createFriendsStore,
    createLink = require("./friends-link").createFriendsLink,
    createDiscovery = require("./friends-discovery").createDiscovery,
    createVisits = null, // src/friends/friends-visit.js, loaded with the first session
    createRally = null, // src/friends/friends-ball.js, likewise
    timers = { setTimeout, clearTimeout },
    now = Date.now,
    random = Math.random,
    networkInterfaces = require("os").networkInterfaces,
  } = deps;

  let store = null;
  let link = null;
  let discovery = null;
  let running = false;
  let port = null;
  let selfId = null;
  let error = null; // null | "read-only" | "no-port"
  let disposed = false;
  let disposePromise = null;
  let wish = 0;
  let tail = Promise.resolve();
  let checkTimer = null;
  let profileTimer = null;
  let resultTimer = null;
  let notifyTimer = null;
  let lastNotifyAt = -Infinity;
  let redialTimer = null;
  let lastRedialAt = -Infinity;
  let lastSnapshotKey = null;
  // Our own invitation from Invite to its end (the page shows "Inviting…" on
  // the row it started from): { via: "nearby", id } or { via: "address" }.
  let inviting = null;
  let invite = null; // our own invitation, once its code is known: { name, code }
  let invitedName = null; // the name Nearby showed for whom we invite, if it came from there
  let inviteResult = null; // how the last one ended, for 10 s: { status, name? }
  let portTry = null; // an address without a port: { host, index } into PORTS
  let incoming = null; // an invitation to us, until answered or closed: { inviteId, name, code, handle }
  let waveBubble = null;
  let waveFailedBubble = null;
  let lastWaveFailedAt = -Infinity;
  let visitRefusedBubble = null;
  const levelBubbles = new Set(); // "{name} and your Clawd got closer", waiting or shown
  let drawTimer = null;
  // The friend a visit nobody asked for went to, until the next ask: if it
  // comes to nothing, he simply stays home and no bubble says so.
  let spontaneousAsk = null;
  let hatBubble = null;
  let visits = null; // this session's visits, while the line is up and main gave us visitHooks
  let guest = null; // { friendId, window }: the window the last visit here opened
  let rally = null; // this session's ball games, while the line is up and main gave us ballHooks
  let ballBubble = null;
  let closing = false; // dispose() ends the visits: nobody is told of that change
  const profiles = new Map(); // friend id -> { personality, mood, look, visits }
  const asked = new Map(); // friend id -> the "host port" last handed to dial()
  const unseenSince = new Map(); // friend id -> since when the search misses it
  const seenAt = new Map(); // friend id -> the "host port" the search last gave
  const waitingSince = new Map(); // friend id -> since when it is seen but not online
  const lastGreet = new Map();
  const lastWaveSent = new Map();
  const lastWaveBubble = new Map();
  const lastParty = new Map();
  const handlers = new Map(); // message type -> Set of handlers

  // ── small helpers ──

  function later(fn, ms) {
    const handle = timers.setTimeout(fn, ms);
    if (handle && typeof handle.unref === "function") handle.unref();
    return handle;
  }

  function cancel(handle) {
    if (handle) timers.clearTimeout(handle);
    return null;
  }

  // Tells main.js only when what the Settings page and the menu show really
  // changed, and at most once per 250 ms (an open Settings page pulls a
  // snapshot each time).
  function notify() {
    notifyTimer = null;
    if (disposed) return;
    let key = null;
    try {
      key = JSON.stringify(snapshot());
    } catch {}
    if (key !== null && key === lastSnapshotKey) return;
    lastSnapshotKey = key;
    lastNotifyAt = now();
    try {
      if (onChange) onChange();
    } catch {
      console.warn("Clawd friends: change handler failed");
    }
  }

  function changed() {
    if (disposed || closing || notifyTimer) return;
    const wait = lastNotifyAt + NOTIFY_MS - now();
    if (wait <= 0) notify();
    else notifyTimer = later(notify, wait);
  }

  function changedNow() {
    notifyTimer = cancel(notifyTimer);
    notify();
  }

  function config() {
    try {
      return getConfig() || {};
    } catch {
      return {};
    }
  }

  function myName() {
    const { name } = config();
    return typeof name === "string" ? name : undefined;
  }

  function lang() {
    try {
      return (bubble && bubble.getLang && bubble.getLang()) || "en";
    } catch {
      return "en";
    }
  }

  // Do Not Disturb keeps every friends bubble off the screen.
  function quiet() {
    try {
      return !!(bubble && bubble.getDoNotDisturb && bubble.getDoNotDisturb() === true);
    } catch {
      return false;
    }
  }

  function up() {
    return running && !disposed;
  }

  function onlineIds() {
    return up() ? new Set(link.online()) : new Set();
  }

  function peers() {
    if (!up()) return [];
    try {
      return discovery.peers();
    } catch {
      return [];
    }
  }

  function nearby() {
    return peers().filter((p) => p.id !== selfId && !store.get(p.id) && !store.isBlocked(p.id));
  }

  function addresses() {
    try {
      return listAddresses(networkInterfaces());
    } catch {
      return [];
    }
  }

  // The runtime keeps a friend's scene whole: it refuses while one plays.
  function play(parts) {
    try {
      return playSocial(parts) === true;
    } catch {
      console.warn("Clawd friends: a scene failed to start");
      return false;
    }
  }

  function profileMessage() {
    try {
      return { t: "profile", ...sanitizeProfile(getProfile()) };
    } catch {
      return null;
    }
  }

  function setResult(result) {
    resultTimer = cancel(resultTimer);
    inviteResult = result;
    if (!result) return;
    resultTimer = later(() => {
      resultTimer = null;
      inviteResult = null;
      changed();
    }, RESULT_MS);
  }

  function forget(id) {
    profiles.delete(id);
    asked.delete(id);
    unseenSince.delete(id);
    seenAt.delete(id);
    waitingSince.delete(id);
  }

  // ── who dials ──

  function target(friend, peer, t) {
    if (peer) {
      // Two Clawds that see each other: the lower id dials. If that never
      // works (a firewall one way), the higher one dials too after 30 s.
      const ours = selfId < friend.id || t - waitingSince.get(friend.id) >= SEEN_DIAL_MS;
      return ours && peer.address && Number.isInteger(peer.port)
        ? { address: peer.address, port: peer.port } : null;
    }
    // Out of sight (another network, Tailscale): the address it was added by.
    if (!friend.address || t - unseenSince.get(friend.id) < UNSEEN_MS) return null;
    const parsed = parseAddress(friend.address);
    return parsed ? { address: parsed.host, port: parsed.port || PORTS[0] } : null;
  }

  // The link keeps redialing on its own once asked. It is asked again after
  // the friend went offline, came back into sight, or moved.
  function redial() {
    redialTimer = cancel(redialTimer); // this pass is the one that was waiting
    if (!up()) return;
    const t = now();
    lastRedialAt = t;
    const online = new Set(link.online());
    const seen = new Map(peers().map((p) => [p.id, p]));
    const friends = store.list();
    for (const friend of friends) {
      const { id } = friend;
      const peer = seen.get(id);
      if (peer) {
        const where = `${peer.address} ${peer.port}`;
        if (unseenSince.has(id) || (seenAt.has(id) && seenAt.get(id) !== where)) asked.delete(id);
        unseenSince.delete(id);
        seenAt.set(id, where);
        if (online.has(id)) waitingSince.delete(id);
        else if (!waitingSince.has(id)) waitingSince.set(id, t);
      } else {
        seenAt.delete(id);
        waitingSince.delete(id);
        if (!unseenSince.has(id)) unseenSince.set(id, t);
      }
      if (online.has(id)) continue;
      const where = target(friend, peer, t);
      if (!where) continue;
      const key = `${where.address} ${where.port}`;
      if (asked.get(id) === key) continue;
      asked.set(id, key);
      try {
        link.dial({ id, address: where.address, port: where.port });
      } catch {
        warn("a dial failed");
      }
    }
    const ids = new Set(friends.map((f) => f.id));
    for (const id of [...unseenSince.keys(), ...seenAt.keys()]) if (!ids.has(id)) forget(id);
  }

  // Events come in bursts (a whole network announcing): one pass per burst,
  // coalesced like notify(): at once when the last pass is older than 250 ms,
  // otherwise when the 250 ms are up.
  function redialSoon() {
    if (!up() || redialTimer) return;
    const wait = lastRedialAt + NOTIFY_MS - now();
    if (wait <= 0) redial();
    else redialTimer = later(redial, wait);
  }

  function scheduleCheck() {
    checkTimer = cancel(checkTimer);
    checkTimer = later(() => {
      checkTimer = null;
      if (!up()) return;
      redial();
      scheduleCheck();
    }, CHECK_MS);
  }

  // ── what friends tell us ──

  function onProfile(id, message) {
    profiles.set(id, {
      personality: message.personality,
      mood: message.mood,
      look: { ...message.look },
      visits: message.visits === true,
    });
    const friend = store.get(id);
    if (friend && typeof message.name === "string" && friend.name !== message.name) {
      store.update(id, { name: message.name });
    }
    dressGuest(id);
    changed();
  }

  // A wave he answered with a greet is a moment: counted after its own
  // bubble, so news of a friendship that grew waits for that one.
  function onWave(id) {
    const t = now();
    const greeted = lastGreet.get(id);
    if (greeted !== undefined && t - greeted < GREET_GAP_MS) return;
    if (!play([{ key: "greet" }])) return;
    lastGreet.set(id, t);
    showWaveBubbleFor(id, t);
    moment(id, "wave");
  }

  function showWaveBubbleFor(id, t) {
    const shown = lastWaveBubble.get(id);
    if (shown !== undefined && t - shown < WAVE_BUBBLE_GAP_MS) return;
    const friend = store.get(id);
    if (!friend || !bubble || !bubble.updateBubble || quiet()) return;
    const handle = showWaveBubble(friend.name, { updateBubble: bubble.updateBubble, t: bubble.t, lang: lang(), timers });
    if (!handle) return; // the bubble is busy: the greet is enough
    lastWaveBubble.set(id, t);
    waveBubble = handle;
  }

  // A party together: the friend's, and he joined in.
  function onParty(id) {
    const t = now();
    const last = lastParty.get(id);
    if (last !== undefined && t - last < PARTY_GAP_MS) return;
    if (!play([{ key: "party" }])) return;
    lastParty.set(id, t);
    moment(id, "party");
  }

  // ── friendship ──

  // One more moment with a friend (POINTS has the kinds), saved with the
  // rest of `patch`. When the level goes up, the bubble says so, once.
  function moment(id, kind, patch = {}) {
    if (!up() || !Object.hasOwn(POINTS, kind)) return false;
    const friend = store.get(id);
    if (!friend) return false;
    const next = addMoment(friend, kind, now());
    store.update(id, { ...patch, points: next.points, counts: next.counts, today: next.today });
    const level = levelOf(next.points);
    if (level > levelOf(friend.points)) noteLevelUp(id, level);
    changed();
    return true;
  }

  // Never while closing, never during Do Not Disturb (it is not kept for
  // later); it waits a little for a free bubble, and while he is away at a
  // friend's (or climbing out of his box) it waits for him to be home.
  function noteLevelUp(id, level) {
    if (closing || !bubble || !bubble.updateBubble || quiet()) return;
    const friend = store.get(id);
    if (!friend) return;
    const handle = showLevelUpBubble(friend.name, level, {
      updateBubble: bubble.updateBubble, t: bubble.t, lang: lang(), timers, isQuiet: quiet,
      isHeld: () => up() && !!visitState().away,
    });
    if (handle) levelBubbles.add(handle);
  }

  // A visit really happened (the box closed over the traveler), either way,
  // and is over: a moment, and the 45 minutes before the next one start now.
  function noteVisited(id) {
    moment(id, "visit", { lastVisitAt: now() });
  }

  function dispatch(id, message) {
    const set = handlers.get(message.t);
    if (!set) return;
    for (const handler of [...set]) {
      try {
        handler(id, { ...message });
      } catch {
        console.warn("Clawd friends: a handler failed for", message.t);
      }
    }
  }

  function onMessage(id, message) {
    if (!message || typeof message.t !== "string" || !store.get(id)) return;
    if (message.t === "profile") onProfile(id, message);
    else if (message.t === "wave") onWave(id);
    else if (message.t === "party") onParty(id);
    else if ((message.t.startsWith("visit-") || message.t === "hat-back") && visits) {
      // A visit asked for is answered like any other; one that gets its yes
      // ends a rally under way first, with no score (makeRoom).
      visitsDo((v) => v.receive(id, { ...message }));
    } else if ((message.t === "ball" || message.t === "ball-end") && rally) rallyDo((r) => r.receive(id, { ...message }));
    dispatch(id, message);
  }

  // ── visits ──

  function visitsDo(fn) {
    try {
      return fn(visits);
    } catch {
      console.warn("Clawd friends: a visit failed");
      return undefined;
    }
  }

  function visitState() {
    const state = visits ? visitsDo((v) => v.state()) : null;
    return state && typeof state === "object" ? state : { away: null, guest: null };
  }

  // What a visit knows of a friend: whether it takes visits holds only while
  // it is online, like the snapshot says.
  function visitFriend(id) {
    const friend = up() ? store.get(id) : null;
    if (!friend) return null;
    const profile = profiles.get(id);
    return {
      name: friend.name,
      look: profile ? { ...profile.look } : {},
      personality: profile ? profile.personality : null,
      visits: !!profile && profile.visits === true && onlineIds().has(id),
      // The side of our screen his is on: he comes in from there.
      side: sideOf(friend),
    };
  }

  // How good friends we are (0 to 3), for the skits two Clawds may play.
  function friendLevelOf(id) {
    const friend = up() && isId(id) ? store.get(id) : null;
    return friend ? levelOf(friend.points) : 0;
  }

  function openGuest(options) {
    const window = visitHooks.openGuest(options);
    guest = window ? { friendId: options.friendId, window } : null;
    return window;
  }

  // The friend we host changed clothes: so does the Clawd in our window.
  function dressGuest(id) {
    const here = visitState().guest;
    if (!guest || guest.friendId !== id || !here || here.friendId !== id) return;
    const profile = profiles.get(id);
    try {
      guest.window.wear(profile ? { ...profile.look } : {});
    } catch {
      console.warn("Clawd friends: the guest could not change clothes");
    }
  }

  function startVisits() {
    if (!visitHooks || visits) return;
    const hooks = visitHooks;
    try {
      const create = createVisits || require("./friends-visit").createVisits;
      visits = create({
        send: (id, message) => send(id, message),
        isOnline: (id) => onlineIds().has(id),
        getFriend: visitFriend,
        pet: hooks.pet,
        openGuest,
        // A rally is no reason to say no to a friend's ask: a yes ends it
        // (makeRoom). Our own trips wait for it to end.
        canHost: () => hooks.canHost(visitState().guest !== null),
        canTravel: (mode) => !rallyActive() && hooks.canTravel(mode) === true,
        makeRoom: () => {
          if (rallyActive()) rallyDo((r) => r.cancel());
        },
        timers,
        now,
        random,
        onChange: () => {
          settleSpontaneous();
          changed();
        },
        onRefused: (id) => noteVisitRefused(id),
        onVisited: (id) => noteVisited(id),
        // The host's level with his guest decides the skits (hatHeist from
        // 1, hug from 2).
        friendLevel: (id) => friendLevelOf(id),
        selfId: () => selfId,
        personality: () => hooks.personality(),
        hasArt: (key) => hooks.hasArt(key) === true,
        // A thrown guest set on a side comes in by main's outer edge for it.
        outerSide: (side) => (typeof hooks.outerSide === "function" ? hooks.outerSide(side) : side),
        skit: hooks.skit || null,
        setHead: typeof hooks.setHead === "function" ? (value) => hooks.setHead(value) : null,
        ownHat: () => (typeof hooks.ownHat === "function" ? hooks.ownHat() : "none"),
        // A hat changed heads: a moment of the friendship, on each side.
        onHatTaken: (id) => {
          moment(id, "hat");
          if (typeof hooks.onHatTaken === "function") hooks.onHatTaken(id);
        },
        onHatLoan: (id, kind) => noteHatLoan(id, kind),
      });
    } catch {
      visits = null;
      console.warn("Clawd friends: visits could not start");
    }
  }

  // The visit nobody asked for got its yes (he is on his way): the quiet
  // mark was for that ask only, so a later ask is nobody's but the person's.
  function settleSpontaneous() {
    if (spontaneousAsk === null) return;
    const away = visitState().away;
    if (away && away.friendId === spontaneousAsk && away.phase !== "asking") spontaneousAsk = null;
  }

  // Our visit came to nothing after all (the friend said no, or never
  // answered): "{name} can't take a visit right now", once, in a free bubble
  // and never during Do Not Disturb, like the other friends lines.
  function noteVisitRefused(id) {
    const unasked = spontaneousAsk === id;
    spontaneousAsk = null;
    if (unasked) return; // nobody asked for it: he simply stays home
    if (!up() || closing || !bubble || !bubble.updateBubble || quiet()) return;
    const friend = store.get(id);
    const handle = showVisitRefusedBubble(friend ? friend.name : "Clawd", {
      updateBubble: bubble.updateBubble, t: bubble.t, lang: lang(), timers,
    });
    if (handle) visitRefusedBubble = handle;
  }

  // A hat went home with a friend, or came home from one: one short line,
  // like a refused visit (never during Do Not Disturb).
  function noteHatLoan(id, kind) {
    if (!up() || closing || !bubble || !bubble.updateBubble || quiet()) return;
    const friend = store.get(id);
    const handle = showHatBubble(kind, friend ? friend.name : "Clawd", {
      updateBubble: bubble.updateBubble, t: bubble.t, lang: lang(), timers,
    });
    if (handle) hatBubble = handle;
  }

  // Before the line closes: whoever is away comes home, a guest leaves, and
  // the friend is told (visit-recall, visit-home or visit-cancel) before bye.
  function endVisits() {
    if (!visits) return;
    visitsDo((v) => v.dispose());
    visits = null;
    guest = null;
  }

  // Nothing under way either way, and the pet can leave now.
  function canVisit() {
    if (!up() || !visits || rallyActive()) return false;
    const state = visitState();
    if (state.away || state.guest) return false;
    try {
      return visitHooks.canTravel() === true;
    } catch {
      return false;
    }
  }

  // ── visits nobody asked for ──

  function hook(name) {
    try {
      return visitHooks && typeof visitHooks[name] === "function" ? visitHooks[name]() : undefined;
    } catch {
      return undefined;
    }
  }

  function scheduleDraw() {
    drawTimer = cancel(drawTimer);
    if (!visitHooks) return;
    drawTimer = later(() => {
      drawTimer = null;
      if (!up()) return;
      draw();
      scheduleDraw();
    }, DRAW_MS);
  }

  // Every 10 minutes: both switches on ("Accept visits" and "Visit friends
  // on his own"), an idle mode that lets him wander (never "Stay put"),
  // nothing under way (a visit either way, an invitation), and a friend
  // online who takes visits. Then the rules of friends-friendship.js; go()
  // still asks whether the pet can leave now.
  function draw() {
    if (!visits || closing) return;
    const { visits: hosting, spontaneous } = config();
    if (hosting !== true || spontaneous !== true || hook("canWander") !== true) return;
    if (inviting || invite || incoming || rallyActive()) return;
    const state = visitState();
    if (state.away || state.guest) return;
    const t = now();
    const hour = new Date(t).getHours();
    const personality = hook("personality");
    const online = onlineIds();
    const takesVisits = (id) => {
      const profile = profiles.get(id);
      return !!profile && profile.visits === true;
    };
    // Everything but the dice, for each friend; then one of them, and the dice.
    const ready = store.list().filter((f) => online.has(f.id) && takesVisits(f.id)
      && shouldVisit({ friend: f, personality, hour, now: t, random: () => 0 }));
    if (!ready.length) return;
    const roll = Number(random());
    const pick = ready[Math.min(ready.length - 1, Math.max(0, Math.floor((Number.isFinite(roll) ? roll : 0) * ready.length)))];
    if (!shouldVisit({ friend: pick, personality, hour, now: t, random })) return;
    spontaneousAsk = pick.id;
    const result = visitsDo((v) => v.go(pick.id));
    if (!result || result.ok !== true) spontaneousAsk = null;
  }

  function visitSnapshot() {
    const state = up() ? visitState() : { away: null, guest: null };
    const nameOf = (entry) => {
      const friend = store.get(entry.friendId);
      return friend ? friend.name : "Clawd";
    };
    return {
      // Climbing back out at home, he is no longer away; a guest expected, or
      // with his window still opening, is not here yet (nobody to send home)...
      away: state.away && state.away.phase !== "returning" ? nameOf(state.away) : null,
      guest: state.guest && state.guest.onScreen === true ? nameOf(state.guest) : null,
      // ...but the visit is under way: no new one before it is over.
      underWay: !!(state.away || state.guest),
    };
  }

  // ── the throw between PCs (phase C, spec 7) ──

  // A throw that will hit a side wall: at an outer edge (main judges it),
  // the friend who comes first among those online, taking visits and whose
  // screen is on that side of ours (or on either side) is asked
  // (pickThrowTarget). True when the ask went out. Whatever this throw is,
  // an ask of an earlier flight still waiting for its wall is taken back
  // first.
  function noteThrow({ flight, side, speed, etaMs, outer } = {}) {
    if (!up() || !visits) return false;
    visitsDo((v) => v.withdrawThrow());
    if (outer !== true) return false;
    const candidates = [];
    for (const id of onlineIds()) {
      const friend = store.get(id);
      const profile = profiles.get(id);
      const there = sideOf(friend) === null || sideOf(friend) === side;
      if (friend && profile && profile.visits === true && there) {
        candidates.push({ id, points: friend.points, lastVisitAt: friend.lastVisitAt });
      }
    }
    const id = require("./friends-visit").pickThrowTarget(candidates);
    if (!id) return false;
    const result = visitsDo((v) => v.throwTo(id, { flight, side, speed, etaMs }));
    return !!result && result.ok === true;
  }

  // He reached the wall: true when he leaves through it. afterWall(away)
  // then comes once, when the box took his place or the trip was given up
  // (friends-visit.js wallHit).
  function wallHit(info, afterWall) {
    if (!up() || !visits) return false;
    return visitsDo((v) => v.wallHit(info, afterWall)) === true;
  }

  // A flight that asked is over without leaving (caught, landed, replaced):
  // its ask is taken back. True when there was one.
  function throwEnd({ flight } = {}) {
    if (!up() || !visits) return false;
    return visitsDo((v) => v.withdrawThrow(flight)) === true;
  }

  // ── the ball game ──

  function rallyDo(fn) {
    try {
      return fn(rally);
    } catch {
      console.warn("Clawd friends: a ball game failed");
      return undefined;
    }
  }

  function rallyActive() {
    return !!rally && rallyDo((r) => r.active()) === true;
  }

  function visitUnderWay() {
    const state = visitState();
    return !!(state.away || state.guest);
  }

  const inviteOpen = () => !!(incoming || inviting || invite);

  function ballCan(name) {
    try {
      return ballHooks[name]() === true;
    } catch {
      return false;
    }
  }

  function ballValue(name) {
    try {
      return ballHooks[name]();
    } catch {
      return undefined;
    }
  }

  // A new rally: the pet can start a scene now, not just keep one going.
  function petCanStart() {
    return typeof ballHooks.canStart === "function" ? ballCan("canStart") : ballCan("canPlay");
  }

  // The ball window is made by main the first time a rally needs it.
  function ballWindow() {
    const window = ballValue("openBall");
    return window && typeof window === "object" ? window : null;
  }

  function startRally() {
    if (!ballHooks || rally) return;
    const hooks = ballHooks;
    const lazy = (what) => (...args) => {
      const window = ballWindow();
      return window && typeof window[what] === "function" ? window[what](...args) : undefined;
    };
    try {
      const create = createRally || require("./friends-ball").createRally;
      rally = create({
        send: (id, message) => send(id, message),
        pet: hooks.pet,
        ball: { show: lazy("show"), move: lazy("move"), hide: lazy("hide"), close: lazy("close"), size: lazy("size") },
        getHostBounds: () => ballValue("getHostBounds"),
        getWorkArea: () => ballValue("getWorkArea"),
        outerSide: (friendId) => ballOuterSide(friendId),
        personality: () => ballValue("personality"),
        canPlay: () => ballCan("canPlay"),
        // A new rally also waits for a visit and an invitation to be over.
        canStart: () => petCanStart() && !visitUnderWay() && !inviteOpen(),
        timers,
        now,
        random,
        onEnd: (result) => rallyEnded(result),
        onRefused: (id) => noteBallRefused(id),
        onChange: () => changed(),
      });
    } catch {
      rally = null;
      console.warn("Clawd friends: the ball game could not start");
    }
  }

  // The edge the ball goes out (and comes in) by with this friend: main's
  // outer edge on the side of our screen his is on, when he has one and it
  // is outer; else the one main picks with more room.
  function ballOuterSide(friendId) {
    const friend = up() && isId(friendId) ? store.get(friendId) : null;
    try {
      return ballHooks.outerSide(sideOf(friend));
    } catch {
      return undefined;
    }
  }

  // Before the line closes: the friend hears the rally is off.
  function endRally() {
    if (!rally) return;
    rallyDo((r) => r.dispose());
    rally = null;
  }

  function friendName(id) {
    const friend = store && isId(id) ? store.get(id) : null;
    return friend ? friend.name : "Clawd";
  }

  // The score and the pair's record in the bubble: the record is the one
  // saved with the friend (recordBall), which this rally may raise. Then the
  // rally is a moment of the friendship (its level-up news waits for the
  // score to go), and whoever else counts it hears of it.
  function rallyEnded({ friendId, n, winner }) {
    const friend = up() && isId(friendId) ? store.get(friendId) : null;
    const touches = Number.isInteger(n) ? n : 0;
    const before = friend ? friend.recordBall || 0 : touches;
    const best = { record: Math.max(before, touches), newRecord: !!friend && touches > before };
    if (up() && !closing && bubble && bubble.updateBubble && !quiet()) {
      const handle = showRallyBubble(friendName(friendId), { n, winner, ...best }, {
        updateBubble: bubble.updateBubble, t: bubble.t, lang: lang(), timers,
      });
      if (handle) ballBubble = handle;
    }
    if (friend) {
      noteBallRecord(friendId, n);
      moment(friendId, "ball");
    }
    if (typeof onRallyEnd !== "function") return;
    try {
      onRallyEnd({ friendId, n, winner });
    } catch {
      console.warn("Clawd friends: the rally end handler failed");
    }
  }

  function noteBallRefused(id) {
    if (!up() || closing || !bubble || !bubble.updateBubble || quiet()) return;
    const handle = showBallRefusedBubble(friendName(id), { updateBubble: bubble.updateBubble, t: bubble.t, lang: lang(), timers });
    if (handle) ballBubble = handle;
  }

  function rallySnapshot() {
    const state = up() && rally ? rallyDo((r) => r.state()) : null;
    if (!state || typeof state !== "object") return null;
    return { friend: friendName(state.friendId), n: state.n };
  }

  // Nothing under way, no invitation open, and the pet can start one now.
  function canPlayBall() {
    if (!up() || !rally || rallyActive() || visitUnderWay() || inviteOpen()) return false;
    return petCanStart();
  }

  // ── invitations ──

  function closeIncoming() {
    if (!incoming) return;
    const { handle } = incoming;
    incoming = null;
    if (handle) handle.close();
  }

  // Answered only by a click, in the bubble or in the Settings tab; until
  // then it waits for the link to close it (90 s), whatever the bubble did.
  function answerIncoming(inviteId, accept) {
    if (!incoming || incoming.inviteId !== inviteId) return false;
    closeIncoming();
    const answered = up() && link.answerInvite(inviteId, accept === true);
    changed();
    return answered;
  }

  function onInvite({ inviteId, name, code }) {
    closeIncoming();
    const entry = { inviteId, name, code, handle: null };
    incoming = entry;
    if (bubble && bubble.updateBubble) {
      entry.handle = showInviteBubble({ name, code }, {
        updateBubble: bubble.updateBubble,
        t: bubble.t,
        lang: lang(),
        timers,
        now,
        // While Do Not Disturb is on it waits in the Settings tab only.
        isQuiet: quiet,
        onAnswer: (accept) => {
          if (incoming === entry) answerIncoming(inviteId, accept);
        },
      });
    }
    changed();
  }

  // Without a port, only "unreachable" tries the next one: any other answer
  // ("busy", say) came from a Clawd, so the search ends there.
  function onInviteResult({ status, friend }) {
    if (portTry && status === "unreachable" && portTry.index + 1 < PORTS.length) {
      portTry.index += 1;
      if (link.invite({ address: portTry.host, port: PORTS[portTry.index] })) return;
    }
    portTry = null;
    const name = friend && typeof friend.name === "string" ? friend.name : invite ? invite.name : invitedName;
    inviting = null;
    invite = null;
    invitedName = null;
    setResult(name ? { status, name } : { status });
    changed();
  }

  // `from`: where the page started it, { via: "nearby", id } or { via: "address" }.
  function startInvite(host, givenPort, from, name = null) {
    portTry = givenPort === null ? { host, index: 0 } : null;
    inviting = from;
    invite = null;
    invitedName = name;
    setResult(null);
    if (!link.invite({ address: host, port: givenPort === null ? PORTS[0] : givenPort })) {
      portTry = null;
      inviting = null;
      invitedName = null;
      return fail("off");
    }
    changed();
    return OK;
  }

  function onLinkEvent(type, payload) {
    if (!up() || !payload || typeof payload !== "object") return;
    switch (type) {
      case "online": {
        waitingSince.delete(payload.id); // if it drops, the lower id gets to dial first again
        const message = profileMessage();
        if (message) link.send(payload.id, message);
        changed();
        return;
      }
      case "offline":
        asked.delete(payload.id);
        if (visits) visitsDo((v) => v.friendOffline(payload.id));
        if (rally) rallyDo((r) => r.friendOffline(payload.id));
        redialSoon();
        changed();
        return;
      case "message":
        onMessage(payload.id, payload.message);
        return;
      case "invite":
        onInvite(payload);
        return;
      case "invite-closed":
        if (incoming && incoming.inviteId === payload.inviteId) {
          closeIncoming();
          changed();
        }
        return;
      case "invite-code":
        portTry = null; // this port answered
        invite = { name: payload.name, code: payload.code };
        changed();
        return;
      case "invite-result":
        onInviteResult(payload);
        return;
      case "friend-added":
        redialSoon();
        changed();
        return;
      case "friend-removed":
        forget(payload.id);
        changed();
        return;
      default:
    }
  }

  function onNeighbors() {
    if (!up()) return;
    redialSoon();
    changed();
  }

  // ── on and off ──

  function ensureModules() {
    if (store) return;
    store = createStore({ filePath, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, now });
    link = createLink({ store, getName: myName, emit: onLinkEvent });
    discovery = createDiscovery({ getSelf: () => ({ id: selfId, name: myName(), port }), onChange: onNeighbors });
  }

  function clearSession() {
    checkTimer = cancel(checkTimer);
    profileTimer = cancel(profileTimer);
    notifyTimer = cancel(notifyTimer);
    redialTimer = cancel(redialTimer);
    lastRedialAt = -Infinity;
    setResult(null);
    closeIncoming();
    if (waveBubble) waveBubble.close();
    waveBubble = null;
    if (waveFailedBubble) waveFailedBubble.close();
    waveFailedBubble = null;
    if (visitRefusedBubble) visitRefusedBubble.close();
    visitRefusedBubble = null;
    for (const handle of levelBubbles) handle.close();
    levelBubbles.clear();
    drawTimer = cancel(drawTimer);
    spontaneousAsk = null;
    if (hatBubble) hatBubble.close();
    hatBubble = null;
    if (ballBubble) ballBubble.close();
    ballBubble = null;
    inviting = null;
    invite = null;
    invitedName = null;
    portTry = null;
    profiles.clear();
    asked.clear();
    unseenSince.clear();
    seenAt.clear();
    waitingSince.clear();
    lastGreet.clear();
    lastWaveSent.clear();
    lastWaveBubble.clear();
    lastParty.clear();
  }

  async function start() {
    if (running) return;
    ensureModules();
    if (store.isReadOnly()) {
      // Unreadable, or written by a newer build: never touch it.
      if (error !== "read-only") {
        error = "read-only";
        changed();
      }
      return;
    }
    try {
      selfId = store.identity().id;
      port = await link.start();
    } catch (err) {
      port = null;
      error = "no-port";
      warn("the friends line could not start", err);
      changed();
      return;
    }
    if (disposed) return; // dispose() stops the link itself
    running = true;
    error = null;
    startVisits();
    startRally();
    try {
      await discovery.start();
    } catch (err) {
      // Friends added by address still work without the search.
      warn("the search for Clawds nearby could not start", err);
    }
    if (!up()) return;
    scheduleCheck();
    scheduleDraw();
    redial();
    changed();
  }

  // Stops the search first, then the line (each says bye); both are asked at
  // once so a socket that hangs in one never keeps the other up.
  function stop() {
    endVisits(); // while the line is still up
    endRally();
    const wasOn = running || error !== null;
    running = false;
    port = null;
    error = null;
    clearSession();
    try {
      if (store) store.flush();
    } catch {}
    const waits = [];
    for (const part of [discovery, link]) {
      if (!part) continue;
      try {
        waits.push(Promise.resolve(part.stop()).catch(() => {}));
      } catch {}
    }
    if (wasOn) changedNow();
    return Promise.all(waits).then(() => undefined);
  }

  async function apply() {
    if (config().enabled === true) await start();
    else await stop();
  }

  // Serialized: each call waits for the one before, and a call that is no
  // longer the latest wish returns at once.
  function sync() {
    const mine = ++wish;
    const run = tail.then(() => (mine === wish && !disposed ? apply() : undefined));
    tail = run.catch(() => {});
    return tail;
  }

  function dispose() {
    if (disposePromise) return disposePromise;
    closing = true;
    endVisits(); // before anything closes: the friend hears it before bye
    endRally();
    disposed = true;
    wish += 1; // queued calls do nothing now
    disposePromise = within(stop(), DISPOSE_MS);
    return disposePromise;
  }

  // ── for main.js and the Settings page ──

  function snapshot() {
    const on = up();
    const online = onlineIds();
    const byName = (a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1);
    const friends = store ? store.list().map((f) => {
      const isOnline = online.has(f.id);
      const profile = on ? profiles.get(f.id) : null;
      return {
        id: f.id,
        name: f.name,
        online: isOnline,
        personality: profile ? profile.personality : null,
        // How a friend feels and whether it can visit hold only while it is here.
        mood: profile && isOnline ? profile.mood : null,
        look: profile ? { ...profile.look } : {},
        visits: profile && isOnline ? profile.visits : false,
        // Friendship, kept on this PC whether the friend is here or not.
        level: levelOf(f.points),
        counts: { ...f.counts },
        recordBall: f.recordBall || 0,
        // The side of this screen the friend's is on (null: either), set here.
        side: sideOf(f),
      };
    }) : [];
    friends.sort((a, b) => (b.online - a.online) || byName(a, b));
    return {
      enabled: on,
      port: on ? port : null,
      addresses: on ? addresses() : [],
      nearby: on ? nearby().map((p) => ({ id: p.id, name: p.name })).sort(byName) : [],
      friends,
      blocked: store ? store.blockedList() : [], // newest first
      inviting: inviting ? { ...inviting } : null,
      invite: invite ? { ...invite } : null,
      inviteResult: inviteResult ? { ...inviteResult } : null,
      incoming: incoming ? { inviteId: incoming.inviteId, name: incoming.name, code: incoming.code } : null,
      error,
      visit: store ? visitSnapshot() : { away: null, guest: null, underWay: false },
      rally: store ? rallySnapshot() : null,
    };
  }

  function wave(id) {
    if (!isId(id)) return fail("offline");
    const t = now();
    const last = lastWaveSent.get(id);
    if (last !== undefined && t - last < WAVE_SEND_GAP_MS) return fail("too-soon");
    if (!link.send(id, { t: "wave" })) return fail("offline");
    lastWaveSent.set(id, t);
    moment(id, "wave"); // it got there
    return OK;
  }

  async function action(payload) {
    const op = payload && typeof payload === "object" ? payload.op : null;
    if (!OPS.has(op)) return fail("unknown-op");
    if (!up()) return fail("off");
    const { id } = payload;
    switch (op) {
      case "invite": {
        const peer = isId(id) ? nearby().find((p) => p.id === id) : null;
        return peer ? startInvite(peer.address, peer.port, { via: "nearby", id: peer.id }, peer.name) : fail("not-nearby");
      }
      case "invite-address": {
        const parsed = parseAddress(payload.address);
        if (!parsed) return fail("bad-address");
        // The line listens on IPv4 only: an IPv6 address could never answer.
        if (net.isIPv6(parsed.host)) return fail("ipv6");
        return startInvite(parsed.host, parsed.port, { via: "address" });
      }
      case "cancel-invite":
        portTry = null;
        inviting = null;
        invite = null;
        invitedName = null;
        link.cancelInvite();
        changed();
        return OK;
      case "answer-invite":
        return answerIncoming(payload.inviteId, payload.accept === true) ? OK : fail("gone");
      case "block-invite": {
        // A no from the link itself: that address waits, and the inviter's id
        // is blocked unless it is a friend's (the link knows it since the reveal).
        if (!incoming || incoming.inviteId !== payload.inviteId) return fail("gone");
        closeIncoming();
        const answered = link.blockInvite(payload.inviteId) === true;
        changed();
        return answered ? OK : fail("gone");
      }
      case "wave":
        return wave(id);
      case "visit": {
        if (!visits) return fail("off");
        if (!isId(id)) return fail("unknown");
        if (rallyActive()) return fail("playing");
        const result = visitsDo((v) => v.go(id));
        if (result && result.ok === true) {
          spontaneousAsk = null; // asked for: if it comes to nothing, the bubble says so
          return OK;
        }
        return fail(result && typeof result.reason === "string" ? result.reason : "busy");
      }
      // Done either way: nobody away (or here) any more is what was asked.
      case "recall":
        if (visits) visitsDo((v) => v.recall());
        return OK;
      case "send-home":
        if (visits) visitsDo((v) => v.sendGuestHome());
        return OK;
      case "ball": {
        if (!rally) return fail("off");
        if (!isId(id) || !store.get(id)) return fail("unknown");
        if (!onlineIds().has(id)) return fail("offline");
        if (rallyActive()) return fail("playing");
        if (visitUnderWay()) return fail("busy");
        if (inviteOpen()) return fail("inviting");
        const result = rallyDo((r) => r.serve(id));
        if (result && result.ok === true) return OK;
        return fail(result && typeof result.reason === "string" ? result.reason : "cannot");
      }
      case "remove": {
        if (!isId(id)) return fail("unknown");
        if (visits) visitsDo((v) => v.friendOffline(id)); // no visit with someone who is no friend
        if (rally) rallyDo((r) => r.friendOffline(id));
        const removed = link.removeFriend(id);
        forget(id);
        changed();
        return removed ? OK : fail("unknown");
      }
      case "block": {
        // Friends only: a Nearby id comes from an announcement anyone can
        // send, so blocking from there could block the wrong Clawd. Strangers
        // are blocked from their invitation ("block-invite").
        const friend = isId(id) ? store.get(id) : null;
        if (!friend) return fail("unknown");
        if (visits) visitsDo((v) => v.friendOffline(id));
        if (rally) rallyDo((r) => r.friendOffline(id));
        link.removeFriend(id); // it first stops being a friend
        forget(id);
        const blocked = store.block(id, friend.name);
        changed();
        return blocked ? OK : fail("unknown");
      }
      case "set-side": {
        // Kept with the friend on this PC only: nothing goes out.
        const friend = isId(id) ? store.get(id) : null;
        if (!friend) return fail("unknown");
        const { side } = payload;
        if (side !== null && side !== "left" && side !== "right") return fail("bad-side");
        if (sideOf(friend) !== side) {
          store.update(id, { side });
          changed();
        }
        return OK;
      }
      case "unblock": {
        // It can be seen nearby and invite again; a friend it is not.
        if (!isId(id) || !store.unblock(id)) return fail("unknown");
        changed();
        return OK;
      }
      default:
        return fail("unknown-op");
    }
  }

  function noteProfileChanged() {
    if (!up()) return;
    // Coalesced: one profile after 2 s of quiet, with the final look.
    profileTimer = cancel(profileTimer);
    profileTimer = later(() => {
      profileTimer = null;
      if (!up()) return;
      const message = profileMessage();
      if (!message) return;
      for (const id of link.online()) link.send(id, message);
    }, PROFILE_QUIET_MS);
  }

  // The pet menu's Wave did not get there ("too-soon", "offline", an error):
  // one short line in the friends bubble, at most once per 3 s, by the name
  // the friend has now (else the one the menu showed). Never during Do Not
  // Disturb or over someone else's prompt. Our own line, still up, stays: it
  // already says so, and closing it would leave nothing, since the bubble
  // window hides 250 ms after it is told to (src/update-bubble.js).
  function noteWaveFailed(id, shownName) {
    if (disposed || !bubble || !bubble.updateBubble || quiet()) return;
    if (waveFailedBubble && waveFailedBubble.isOpen()) return;
    const t = now();
    if (t - lastWaveFailedAt < WAVE_FAILED_GAP_MS) return;
    const friend = store && isId(id) ? store.get(id) : null;
    waveFailedBubble = showWaveFailedBubble(friend ? friend.name : shownName, {
      updateBubble: bubble.updateBubble, t: bubble.t, lang: lang(), timers,
    });
    if (waveFailedBubble) lastWaveFailedAt = t;
  }

  // Never from inside the box: he is at a friend's.
  function noteParty() {
    if (!up() || visitState().away) return;
    for (const id of link.online()) link.send(id, { t: "party" });
  }

  // Our own hat changed in the wardrobe: a hat between friends goes back.
  function noteHatChanged() {
    if (up() && visits) visitsDo((v) => v.hatChanged());
  }

  // The PC woke from sleep: a friend that left meanwhile must not look
  // online until the next keepalive. The link checks every line now, then
  // whoever went offline is dialed again.
  function noteResume() {
    if (!up()) return;
    try {
      link.checkNow();
    } catch {
      warn("the wake-up check failed");
    }
    if (up()) redial();
  }

  // Moments of later phases (a stolen hat, a ball rally): "hat", "ball", or
  // any kind of POINTS. False for an unknown friend or kind, or with the
  // network off.
  function noteMoment(id, kind) {
    return isId(id) && moment(id, kind);
  }

  // The longest rally with a friend (touches): it only ever goes up.
  function noteBallRecord(id, n) {
    if (!up() || !isId(id) || !Number.isInteger(n) || n < 1 || n > BALL_RECORD_MAX) return false;
    const friend = store.get(id);
    if (!friend) return false;
    if (n > (friend.recordBall || 0)) {
      store.update(id, { recordBall: n });
      changed();
    }
    return true;
  }

  // Messages for later phases (visits, the ball): handler(friendId, message).
  function on(type, handler) {
    if (typeof type !== "string" || typeof handler !== "function") return () => {};
    let set = handlers.get(type);
    if (!set) {
      set = new Set();
      handlers.set(type, set);
    }
    set.add(handler);
    return () => set.delete(handler);
  }

  function send(id, message) {
    if (!up()) return false;
    try {
      return link.send(id, message) === true;
    } catch {
      return false;
    }
  }

  return {
    sync, snapshot, action, canVisit, canPlayBall, noteWaveFailed, noteProfileChanged, noteParty, noteResume,
    noteMoment, noteBallRecord, noteThrow, wallHit, throwEnd, noteHatChanged, on, send, dispose,
  };
}

module.exports = { createFriendsService, parseAddress, listAddresses };
