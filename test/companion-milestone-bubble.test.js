"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildMilestoneBubble, showMilestoneBubble } = require("../src/companion-milestone-bubble");
const { MILESTONE_KINDS } = require("../src/companion-memories");
const { listUnlocks } = require("../src/pet-wearables");
const { createTranslator, i18n } = require("../src/i18n");

test("every kind has its words in every language", () => {
  for (const lang of Object.keys(i18n)) {
    const t = createTranslator(() => lang);
    for (const kind of MILESTONE_KINDS) {
      const payload = buildMilestoneBubble({ kind, level: 30 }, { t, lang });
      assert.ok(payload.title.includes("30"), `${lang} ${kind}: ${payload.title}`);
      assert.ok(!payload.title.startsWith("milestone") && !payload.message.startsWith("milestone"), `${lang} ${kind}`);
      assert.ok(payload.message.length > 0 && !/\{\w+\}/.test(payload.title + payload.message));
      assert.ok(payload.actions[0].label && payload.actions[0].label !== "milestoneDismiss", lang);
    }
  }
  assert.equal(buildMilestoneBubble({ kind: "toString", level: 1 }, { t: String }), null);
  assert.equal(buildMilestoneBubble(null, { t: String }), null);
});

test("it never pushes an update prompt away, and closes after the cheer", async () => {
  const calls = [];
  const bubble = (visible) => ({
    getBubbleWindow: () => (visible === null ? null : { isDestroyed: () => false, isVisible: () => visible }),
    showUpdateBubble: async (payload) => { calls.push(payload.title); return { action: "dismiss", source: "user" }; },
    hideUpdateBubble: () => calls.push("hide"),
  });
  const options = (visible) => ({ updateBubble: bubble(visible), t: (key) => key, lang: "en" });
  assert.equal(showMilestoneBubble({ kind: "days", level: 7 }, options(true)), false);
  assert.deepEqual(calls, []);
  for (const visible of [false, null]) {
    calls.length = 0;
    assert.equal(showMilestoneBubble({ kind: "days", level: 7 }, options(visible)), true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, ["milestoneDaysTitle", "hide"]);
  }
});

test("a milestone that earns a piece names it and offers to put it on", async () => {
  for (const lang of Object.keys(i18n)) {
    const t = createTranslator(() => lang);
    for (const { id, kind, level } of listUnlocks()) {
      const payload = buildMilestoneBubble({ kind, level }, { t, lang, reward: { slot: "head", id } });
      assert.ok(!/milestone|\{\w+\}/.test(payload.message), `${lang} ${id}: ${payload.message}`);
      assert.deepEqual(payload.actions.map((action) => action.id), ["wear", "dismiss"]);
      assert.ok(payload.actions.every((action) => action.label && !action.label.startsWith("milestone")), lang);
      assert.equal(payload.defaultAction, "dismiss", "closing the bubble dresses nobody");
    }
  }
  const reward = { slot: "back", id: "balloon" };
  for (const [answer, expected] of [["wear", [reward]], ["dismiss", []], [undefined, []]]) {
    const worn = [];
    showMilestoneBubble({ kind: "days", level: 30 }, {
      updateBubble: {
        getBubbleWindow: () => null,
        showUpdateBubble: async () => (answer ? { action: answer, source: "user" } : undefined),
        hideUpdateBubble() {},
      },
      t: (key) => key, lang: "en", reward, onWear: (piece) => worn.push(piece),
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(worn, expected, String(answer));
  }
});
