"use strict";

// The words for a Clawd Alive party: which milestone you two just reached.
// Shown in the same small bubble next to the pet that updates use.

const TITLE_KEYS = Object.freeze({
  days: "milestoneDaysTitle",
  tasks: "milestoneTasksTitle",
  pets: "milestonePetsTitle",
  throws: "milestoneThrowsTitle",
  gifts: "milestoneGiftsTitle",
});
const MESSAGE_KEYS = Object.freeze({
  days: "milestoneDaysMsg",
  tasks: "milestoneTasksMsg",
  pets: "milestonePetsMsg",
  throws: "milestoneThrowsMsg",
  gifts: "milestoneGiftsMsg",
});

function buildMilestoneBubble(milestone, { t, lang = "en" } = {}) {
  const kind = milestone && milestone.kind;
  if (!Object.hasOwn(TITLE_KEYS, kind) || !Number.isFinite(milestone.level)) return null;
  return {
    mode: "Clawd Alive",
    title: t(TITLE_KEYS[kind]).replace("{n}", () => String(milestone.level)),
    message: t(MESSAGE_KEYS[kind]),
    detail: "",
    version: "",
    actions: [{ id: "dismiss", label: t("milestoneDismiss"), variant: "primary" }],
    defaultAction: "dismiss",
    lang,
    requireAction: true,
  };
}

// Shows it unless the bubble is busy with something that matters more (an
// update prompt); the Settings card remembers the milestone either way.
function showMilestoneBubble(milestone, { updateBubble, t, lang } = {}) {
  const payload = buildMilestoneBubble(milestone, { t, lang });
  if (!payload || !updateBubble) return false;
  const win = updateBubble.getBubbleWindow();
  if (win && !win.isDestroyed() && win.isVisible()) return false;
  Promise.resolve(updateBubble.showUpdateBubble(payload))
    .then(() => updateBubble.hideUpdateBubble())
    .catch(() => {});
  return true;
}

module.exports = { buildMilestoneBubble, showMilestoneBubble };
