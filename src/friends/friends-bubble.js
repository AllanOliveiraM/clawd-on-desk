"use strict";

// The small bubbles of Clawd Amigos, in the update bubble next to the pet
// (same style as src/companion-milestone-bubble.js): someone wants to be
// friends, a friend waved, a friendship grew, a wave, a visit or a ball game
// did not happen, how a ball game ended, or a hat went home with a friend.
// Names come from the network: they are cleaned here again, set apart from
// the sentence around them (isolateName), and the bubble page only ever sets
// them as text.

const { isolateName } = require("../friends-name");

const INVITE_WAIT_MS = 90_000; // an invitation lives 90 s on the other side
const RETRY_MS = 2000;
const WAVE_SHOW_MS = 6000;
const WAVE_FAILED_SHOW_MS = 5000;
const VISIT_REFUSED_SHOW_MS = 5000;
const LEVEL_SHOW_MS = 7000;
// A friendship that grew waits this long for a free bubble (the wave that
// made it grow may still be showing), then lets it go.
const LEVEL_WAIT_MS = 30_000;
const LEVEL_KEYS = ["friendsLevel0", "friendsLevel1", "friendsLevel2", "friendsLevel3"];
const HAT_SHOW_MS = 5000;
const HAT_KEYS = Object.freeze({ lent: "friendsHatLent", borrowed: "friendsHatBorrowed" });
const RALLY_SHOW_MS = 8000;
const BALL_REFUSED_SHOW_MS = 5000;
const CODE_RE = /^\d{6}$/;

function formatCode(code) {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

function buildInviteBubble(invite, { t, lang = "en" } = {}) {
  if (!invite || typeof invite.code !== "string" || !CODE_RE.test(invite.code)) return null;
  const name = isolateName(invite.name);
  return {
    mode: t("friendsBubbleMode"),
    title: t("friendsInviteTitle").replace("{name}", () => name),
    message: t("friendsInviteMsg").replace("{code}", () => formatCode(invite.code)),
    detail: "",
    version: "",
    actions: [
      { id: "accept", label: t("friendsInviteAccept"), variant: "primary" },
      { id: "decline", label: t("friendsInviteDecline"), variant: "secondary" },
    ],
    defaultAction: "decline",
    lang,
    requireAction: true,
  };
}

function buildWaveBubble(name, { t, lang = "en" } = {}) {
  const clean = isolateName(name);
  return {
    mode: t("friendsBubbleMode"),
    title: t("friendsWaveTitle").replace("{name}", () => clean),
    message: t("friendsWaveMsg").replace("{name}", () => clean),
    detail: "",
    version: "",
    actions: [],
    defaultAction: "dismiss",
    lang,
    // Held as a prompt so we know whether it is still ours when it is time
    // to close it: any other prompt settles ours first.
    requireAction: true,
  };
}

// Our own wave did not get there (from the pet menu): one short line.
function buildWaveFailedBubble(name, { t, lang = "en" } = {}) {
  return {
    mode: t("friendsBubbleMode"),
    title: "",
    message: t("friendsWaveFailed").replace("{name}", () => isolateName(name)),
    detail: "",
    version: "",
    actions: [],
    defaultAction: "dismiss",
    lang,
    requireAction: true, // held as a prompt, like a wave (see buildWaveBubble)
  };
}

// The friend said no to our visit after all, or never answered: one short line.
function buildVisitRefusedBubble(name, { t, lang = "en" } = {}) {
  return {
    mode: t("friendsBubbleMode"),
    title: "",
    message: t("friendsVisitRefused").replace("{name}", () => isolateName(name)),
    detail: "",
    version: "",
    actions: [],
    defaultAction: "dismiss",
    lang,
    requireAction: true, // held as a prompt, like a wave (see buildWaveBubble)
  };
}

// A friendship grew: the friend and the new level (1 Pals ... 3 Best friends).
function buildLevelUpBubble(name, level, { t, lang = "en" } = {}) {
  if (!Number.isInteger(level) || level < 1 || level >= LEVEL_KEYS.length) return null;
  const clean = isolateName(name);
  return {
    mode: t("friendsBubbleMode"),
    title: t("friendsLevelUpTitle").replace("{name}", () => clean),
    message: t("friendsLevelUpMsg").replace("{level}", () => t(LEVEL_KEYS[level])),
    detail: "",
    version: "",
    actions: [],
    defaultAction: "dismiss",
    lang,
    requireAction: true, // held as a prompt, like a wave (see buildWaveBubble)
  };
}

// The end of a ball game (src/friends/friends-ball.js): who missed, how many
// touches, and the best rally the two ever had.
function buildRallyBubble(name, { n, winner, record, newRecord } = {}, { t, lang = "en" } = {}) {
  const clean = isolateName(name);
  const touches = String(Number.isInteger(n) ? n : 0);
  const best = String(Number.isInteger(record) ? record : touches);
  return {
    mode: t("friendsBubbleMode"),
    title: t("friendsBallTitle").replace("{name}", () => clean),
    // Two lines, as the milestone bubble writes them: the score, the record.
    // The count goes in before the name: a name is only ever text.
    message: [
      t(winner === "me" ? "friendsBallWon" : "friendsBallLost").replace("{n}", () => touches).replace("{name}", () => clean),
      t(newRecord === true ? "friendsBallNewRecord" : "friendsBallRecord").replace("{record}", () => best),
    ].join("\n"),
    detail: "",
    version: "",
    actions: [],
    defaultAction: "dismiss",
    lang,
    requireAction: true, // held as a prompt, like a wave (see buildWaveBubble)
  };
}

// A hat between friends: "lent" (he went home in our Clawd's hat) or
// "borrowed" (ours came home in his). One short line, like a refused visit.
function buildHatBubble(kind, name, { t, lang = "en" } = {}) {
  if (!Object.hasOwn(HAT_KEYS, kind)) return null;
  return {
    mode: t("friendsBubbleMode"),
    title: "",
    message: t(HAT_KEYS[kind]).replace("{name}", () => isolateName(name)),
    detail: "",
    version: "",
    actions: [],
    defaultAction: "dismiss",
    lang,
    requireAction: true, // held as a prompt, like a wave (see buildWaveBubble)
  };
}

// Our serve came to nothing: the friend could not play, or never answered.
function buildBallRefusedBubble(name, { t, lang = "en" } = {}) {
  return {
    mode: t("friendsBubbleMode"),
    title: "",
    message: t("friendsBallRefused").replace("{name}", () => isolateName(name)),
    detail: "",
    version: "",
    actions: [],
    defaultAction: "dismiss",
    lang,
    requireAction: true, // held as a prompt, like a wave (see buildWaveBubble)
  };
}

function isBusy(updateBubble) {
  const win = updateBubble.getBubbleWindow();
  return !!(win && !win.isDestroyed() && win.isVisible());
}

// Shows a payload and reports how it ended, once. close() takes it away only
// while it is still ours on screen; isOpen() says whether it still is.
function present(updateBubble, payload, onSettle) {
  let open = true;
  let shown;
  try {
    shown = updateBubble.showUpdateBubble(payload);
  } catch {
    shown = null; // settles at once with no answer: an invite stays open for the Settings tab
  }
  Promise.resolve(shown)
    .then((answer) => {
      if (!open) return;
      open = false;
      onSettle(answer);
    }, () => {
      open = false;
    })
    .catch(() => {});
  return {
    close() {
      if (!open) return;
      open = false;
      // Settles our pending prompt with its default and hides it.
      if (typeof updateBubble.hideForPolicy === "function") updateBubble.hideForPolicy();
      else updateBubble.hideUpdateBubble();
    },
    isOpen: () => open,
  };
}

// Waits for a free bubble (never pushes an update prompt away), at most as
// long as the invitation lives. Only a click on Accept or Not now answers:
// anything else leaves the invitation open for the Settings tab. With
// isQuiet (Do Not Disturb), it never shows while that is on, is taken down
// when it starts, and comes back within 2 s of it ending.
function showInviteBubble(invite, {
  updateBubble, t, lang, onAnswer = () => {}, isQuiet = null,
  timers = { setTimeout, clearTimeout }, now = Date.now,
} = {}) {
  const payload = buildInviteBubble(invite, { t, lang });
  if (!payload || !updateBubble) return null;
  const startedAt = now();
  let retry = null; // the next attempt, or the next look at isQuiet while shown
  let shown = null;
  let done = false;

  function quiet() {
    if (typeof isQuiet !== "function") return false;
    try {
      return isQuiet() === true;
    } catch {
      return false;
    }
  }

  function timeLeft() {
    return now() - startedAt + RETRY_MS <= INVITE_WAIT_MS;
  }

  function tryLater() {
    if (timeLeft()) retry = timers.setTimeout(attempt, RETRY_MS);
    else done = true; // the invitation expires on the other side
  }

  // While it is on screen, a look every 2 s: Do Not Disturb takes it down.
  function watch() {
    if (typeof isQuiet === "function" && timeLeft()) retry = timers.setTimeout(check, RETRY_MS);
  }

  function check() {
    retry = null;
    if (done || !shown) return;
    if (!quiet()) {
      watch();
      return;
    }
    const current = shown;
    shown = null;
    current.close(); // ours, unanswered: it settles without calling back
    tryLater();
  }

  function attempt() {
    retry = null;
    if (done) return;
    if (quiet() || isBusy(updateBubble)) {
      tryLater();
      return;
    }
    shown = present(updateBubble, payload, (answer) => {
      shown = null;
      if (retry) timers.clearTimeout(retry);
      retry = null;
      if (done) return;
      const action = answer && answer.source === "user" ? answer.action : null;
      if (action === "accept" || action === "decline") {
        done = true;
        onAnswer(action === "accept");
      } else if (answer && answer.source === "closed") {
        tryLater(); // another prompt took the bubble: ours comes back after it
      } else {
        done = true; // auto-closed or bubbles off: the tab still can answer
      }
    });
    if (shown) watch();
  }

  attempt();
  return {
    close() {
      done = true;
      if (retry) timers.clearTimeout(retry);
      retry = null;
      if (shown) shown.close();
    },
  };
}

// Only on a free bubble: a line not worth waiting for. Closes itself after `ms`.
function showBriefly(payload, ms, { updateBubble, timers = { setTimeout, clearTimeout } } = {}) {
  if (!updateBubble || isBusy(updateBubble)) return null;
  let timer = null;
  const shown = present(updateBubble, payload, () => {
    if (timer) timers.clearTimeout(timer);
    timer = null;
  });
  timer = timers.setTimeout(() => {
    timer = null;
    shown.close();
  }, ms);
  return {
    close() {
      if (timer) timers.clearTimeout(timer);
      timer = null;
      shown.close();
    },
    isOpen: () => shown.isOpen(),
  };
}

function showWaveBubble(name, { updateBubble, t, lang, timers } = {}) {
  return showBriefly(buildWaveBubble(name, { t, lang }), WAVE_SHOW_MS, { updateBubble, timers });
}

function showWaveFailedBubble(name, { updateBubble, t, lang, timers } = {}) {
  return showBriefly(buildWaveFailedBubble(name, { t, lang }), WAVE_FAILED_SHOW_MS, { updateBubble, timers });
}

function showVisitRefusedBubble(name, { updateBubble, t, lang, timers } = {}) {
  return showBriefly(buildVisitRefusedBubble(name, { t, lang }), VISIT_REFUSED_SHOW_MS, { updateBubble, timers });
}

// Waits for a free bubble, a look every 2 s for at most 30 s, and gives up
// at once if Do Not Disturb is on (isQuiet): news worth having, not worth
// keeping. isHeld (he is away) waits like a busy bubble. Then like a wave,
// for 7 s.
function showLevelUpBubble(name, level, {
  updateBubble, t, lang, timers = { setTimeout, clearTimeout }, isQuiet = null, isHeld = null,
} = {}) {
  const payload = buildLevelUpBubble(name, level, { t, lang });
  if (!payload || !updateBubble) return null;
  let tries = Math.floor(LEVEL_WAIT_MS / RETRY_MS);
  let retry = null;
  let shown = null;
  let done = false;
  const ask = (fn) => {
    try {
      return typeof fn === "function" && fn() === true;
    } catch {
      return false;
    }
  };
  const quiet = () => ask(isQuiet);
  function attempt() {
    retry = null;
    if (done) return;
    if (quiet()) {
      done = true;
      return;
    }
    if (isBusy(updateBubble) || ask(isHeld)) {
      if (tries-- > 0) retry = timers.setTimeout(attempt, RETRY_MS);
      else done = true;
      return;
    }
    done = true;
    shown = showBriefly(payload, LEVEL_SHOW_MS, { updateBubble, timers });
  }
  attempt();
  return {
    close() {
      done = true;
      if (retry) timers.clearTimeout(retry);
      retry = null;
      if (shown) shown.close();
    },
    isOpen: () => !!shown && shown.isOpen(),
  };
}

function showHatBubble(kind, name, { updateBubble, t, lang, timers } = {}) {
  const payload = buildHatBubble(kind, name, { t, lang });
  return payload ? showBriefly(payload, HAT_SHOW_MS, { updateBubble, timers }) : null;
}

function showRallyBubble(name, result, { updateBubble, t, lang, timers } = {}) {
  return showBriefly(buildRallyBubble(name, result, { t, lang }), RALLY_SHOW_MS, { updateBubble, timers });
}

function showBallRefusedBubble(name, { updateBubble, t, lang, timers } = {}) {
  return showBriefly(buildBallRefusedBubble(name, { t, lang }), BALL_REFUSED_SHOW_MS, { updateBubble, timers });
}

module.exports = {
  buildInviteBubble, buildWaveBubble, buildWaveFailedBubble, buildVisitRefusedBubble, buildLevelUpBubble, buildHatBubble,
  showInviteBubble, showWaveBubble, showWaveFailedBubble, showVisitRefusedBubble, showLevelUpBubble, showHatBubble,
  buildRallyBubble, buildBallRefusedBubble, showRallyBubble, showBallRefusedBubble,
};
