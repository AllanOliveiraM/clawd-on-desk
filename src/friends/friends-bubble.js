"use strict";

// The small bubbles of Clawd Amigos, in the update bubble next to the pet
// (same style as src/companion-milestone-bubble.js): someone wants to be
// friends, or a friend waved. Names come from the network: they are cleaned
// here again and the bubble page only ever sets them as text.

const { cleanName } = require("./friends-protocol");

const INVITE_WAIT_MS = 90_000; // an invitation lives 90 s on the other side
const RETRY_MS = 2000;
const WAVE_SHOW_MS = 6000;
const CODE_RE = /^\d{6}$/;

function formatCode(code) {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

function buildInviteBubble(invite, { t, lang = "en" } = {}) {
  if (!invite || typeof invite.code !== "string" || !CODE_RE.test(invite.code)) return null;
  const name = cleanName(invite.name);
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
  const clean = cleanName(name);
  return {
    mode: t("friendsBubbleMode"),
    title: t("friendsWaveTitle").replace("{name}", () => clean),
    message: t("friendsWaveMsg"),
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

function isBusy(updateBubble) {
  const win = updateBubble.getBubbleWindow();
  return !!(win && !win.isDestroyed() && win.isVisible());
}

// Shows a payload and reports how it ended, once. close() takes it away only
// while it is still ours on screen.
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
  };
}

// Waits for a free bubble (never pushes an update prompt away), at most as
// long as the invitation lives. Only a click on Accept or Not now answers:
// anything else leaves the invitation open for the Settings tab.
function showInviteBubble(invite, {
  updateBubble, t, lang, onAnswer = () => {}, timers = { setTimeout, clearTimeout }, now = Date.now,
} = {}) {
  const payload = buildInviteBubble(invite, { t, lang });
  if (!payload || !updateBubble) return null;
  const startedAt = now();
  let retry = null;
  let shown = null;
  let done = false;

  function tryLater() {
    if (now() - startedAt + RETRY_MS <= INVITE_WAIT_MS) retry = timers.setTimeout(attempt, RETRY_MS);
    else done = true; // the invitation expires on the other side
  }

  function attempt() {
    retry = null;
    if (done) return;
    if (isBusy(updateBubble)) {
      tryLater();
      return;
    }
    shown = present(updateBubble, payload, (answer) => {
      shown = null;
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

// Only on a free bubble: a wave is not worth waiting for. Closes itself.
function showWaveBubble(name, { updateBubble, t, lang, timers = { setTimeout, clearTimeout } } = {}) {
  if (!updateBubble || isBusy(updateBubble)) return null;
  let timer = null;
  const shown = present(updateBubble, buildWaveBubble(name, { t, lang }), () => {
    if (timer) timers.clearTimeout(timer);
    timer = null;
  });
  timer = timers.setTimeout(() => {
    timer = null;
    shown.close();
  }, WAVE_SHOW_MS);
  return {
    close() {
      if (timer) timers.clearTimeout(timer);
      timer = null;
      shown.close();
    },
  };
}

module.exports = { buildInviteBubble, buildWaveBubble, showInviteBubble, showWaveBubble };
