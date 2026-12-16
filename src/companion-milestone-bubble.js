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

// The piece a milestone earns: the wardrobe's labels live in the Settings
// page, so the bubble has its own ("milestonePieceHeroCape").
const pieceKey = (id) => `milestonePiece${id.split("-").map((part) => part[0].toUpperCase() + part.slice(1)).join("")}`;

// `reward`: { slot, id } of a piece this milestone put in the wardrobe.
function buildMilestoneBubble(milestone, { t, lang = "en", reward = null } = {}) {
  const kind = milestone && milestone.kind;
  if (!Object.hasOwn(TITLE_KEYS, kind) || !Number.isFinite(milestone.level)) return null;
  return {
    mode: "Clawd Alive",
    title: t(TITLE_KEYS[kind]).replace("{n}", () => String(milestone.level)),
    message: [
      t(MESSAGE_KEYS[kind]),
      ...(reward ? [t("milestoneReward").replace("{piece}", () => t(pieceKey(reward.id)))] : []),
    ].join("\n"),
    detail: "",
    version: "",
    actions: [
      ...(reward ? [{ id: "wear", label: t("milestoneWear"), variant: "primary" }] : []),
      { id: "dismiss", label: t("milestoneDismiss"), variant: reward ? "secondary" : "primary" },
    ],
    defaultAction: "dismiss",
    lang,
    requireAction: true,
  };
}

// Shows it unless the bubble is busy with something that matters more (an
// update prompt); the Settings card remembers the milestone either way.
function showMilestoneBubble(milestone, { updateBubble, t, lang, reward = null, onWear = () => {} } = {}) {
  const payload = buildMilestoneBubble(milestone, { t, lang, reward });
  if (!payload || !updateBubble) return false;
  const win = updateBubble.getBubbleWindow();
  if (win && !win.isDestroyed() && win.isVisible()) return false;
  Promise.resolve(updateBubble.showUpdateBubble(payload))
    .then((answer) => {
      updateBubble.hideUpdateBubble();
      if (reward && answer && answer.action === "wear") onWear(reward);
    })
    .catch(() => {});
  return true;
}

module.exports = { buildMilestoneBubble, showMilestoneBubble };
