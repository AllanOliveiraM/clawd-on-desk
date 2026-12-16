"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  buildInviteBubble, buildWaveBubble, buildWaveFailedBubble, buildVisitRefusedBubble, buildHatBubble,
  showInviteBubble, showWaveBubble, showWaveFailedBubble, showVisitRefusedBubble, showHatBubble,
  buildRallyBubble, buildBallRefusedBubble, showRallyBubble, showBallRefusedBubble,
} = require("../src/friends/friends-bubble");
const { createTranslator, i18n } = require("../src/i18n");

const flush = () => new Promise((resolve) => setImmediate(resolve));

// Timers a test moves by hand.
function makeClock() {
  let t = 0;
  let pending = [];
  return {
    now: () => t,
    timers: {
      setTimeout: (fn, ms) => {
        const h = { fn, at: t + ms };
        pending.push(h);
        return h;
      },
      clearTimeout: (h) => { pending = pending.filter((p) => p !== h); },
    },
    pending: () => pending.length,
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = pending.filter((p) => p.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        pending = pending.filter((p) => p !== due);
        t = due.at;
        due.fn();
      }
      t = end;
    },
  };
}

// The update bubble as main.js has it: one prompt at a time, a new one
// settles the old with its own default, hideForPolicy settles and hides.
function fakeUpdateBubble() {
  const b = {
    visible: false,
    shown: [],
    hides: 0,
    resolve: null,
    getBubbleWindow: () => ({ isDestroyed: () => false, isVisible: () => b.visible }),
    showUpdateBubble(payload) {
      if (b.resolve) b.settle({ action: payload.defaultAction, source: "closed" });
      b.shown.push(payload);
      b.visible = true;
      return new Promise((resolve) => { b.resolve = resolve; });
    },
    settle(answer) {
      const resolve = b.resolve;
      b.resolve = null;
      if (resolve) resolve(answer);
    },
    click(action) {
      b.visible = false;
      b.settle({ action, source: "user" });
    },
    hideUpdateBubble() { b.visible = false; b.hides += 1; },
    hideForPolicy() {
      const current = b.shown[b.shown.length - 1];
      b.settle({ action: current && current.defaultAction, source: "policy" });
      b.hideUpdateBubble();
    },
  };
  return b;
}

test("the invite has its words in every language, with the name and the code as 482 913", () => {
  for (const lang of Object.keys(i18n)) {
    const t = createTranslator(() => lang);
    const payload = buildInviteBubble({ name: "Bolinha", code: "482913" }, { t, lang });
    const text = `${payload.title}\n${payload.message}`;
    // Set apart from the sentence: right-to-left letters never turn it around.
    assert.ok(payload.title.includes("\u2068Bolinha\u2069"), `${lang}: ${text}`);
    assert.ok(text.includes("482 913"), `${lang}: ${text}`);
    assert.ok(!/friends[A-Z]|\{\w+\}/.test(text + payload.mode), `${lang}: ${text}`);
    assert.deepEqual(payload.actions.map((a) => a.id), ["accept", "decline"]);
    for (const action of payload.actions) assert.ok(action.label && !action.label.startsWith("friends"), lang);
    assert.equal(payload.defaultAction, "decline", "closing the bubble befriends nobody");
    assert.equal(payload.requireAction, true);
    assert.equal(payload.lang, lang);

    const wave = buildWaveBubble("Bolinha", { t, lang });
    assert.ok(wave.title.includes("\u2068Bolinha\u2069"), `${lang}: ${wave.title}`);
    // Our Clawd waved at the friend: the line says so, with the friend's name.
    assert.ok(wave.message.includes("\u2068Bolinha\u2069"), `${lang}: ${wave.message}`);
    assert.ok(!/friends[A-Z]|\{\w+\}/.test(wave.title + wave.message + wave.mode), `${lang}: ${wave.title}`);
    assert.deepEqual(wave.actions, [], "no buttons");
  }
  const t = createTranslator(() => "en");
  assert.ok(buildInviteBubble({ name: "A", code: "000042" }, { t }).message.includes("000 042"));
  assert.equal(buildInviteBubble({ name: "A", code: "12345" }, { t }), null);
  assert.equal(buildInviteBubble({ name: "A", code: 482913 }, { t }), null);
  assert.equal(buildInviteBubble(null, { t }), null);
  // A name from the network is cleaned again before it is shown.
  assert.ok(buildInviteBubble({ name: "A\u202eB\n", code: "482913" }, { t }).title.startsWith("\u2068AB\u2069 "));
});

test("an invite never pushes an update prompt away: it waits, up to 90 s", async () => {
  const clock = makeClock();
  const bubble = fakeUpdateBubble();
  bubble.visible = true; // an update prompt is on screen
  const answers = [];
  const opts = { updateBubble: bubble, t: (k) => k, lang: "en", onAnswer: (a) => answers.push(a), timers: clock.timers, now: clock.now };
  const handle = showInviteBubble({ name: "Bia", code: "482913" }, opts);
  assert.ok(handle);
  assert.equal(bubble.shown.length, 0);
  clock.advance(2000);
  assert.equal(bubble.shown.length, 0, "still busy");
  bubble.visible = false;
  clock.advance(2000);
  assert.equal(bubble.shown.length, 1, "shown once the bubble is free");
  assert.equal(clock.pending(), 0);
  bubble.click("accept");
  await flush();
  assert.deepEqual(answers, [true]);

  // Busy the whole time: given up after 90 s, never shown, nobody answered.
  const late = fakeUpdateBubble();
  late.visible = true;
  showInviteBubble({ name: "Bia", code: "482913" }, { ...opts, updateBubble: late });
  clock.advance(120_000);
  assert.equal(late.shown.length, 0);
  assert.equal(clock.pending(), 0, "no retry left");
  assert.deepEqual(answers, [true]);
});

test("only a click answers an invite; a pushed-away one comes back; close() hides only our own", async () => {
  const clock = makeClock();
  const t = (k) => k;
  const run = async (finish) => {
    const bubble = fakeUpdateBubble();
    const answers = [];
    const handle = showInviteBubble({ name: "Bia", code: "482913" }, {
      updateBubble: bubble, t, lang: "en", onAnswer: (a) => answers.push(a), timers: clock.timers, now: clock.now,
    });
    finish(bubble, handle);
    await flush();
    return { answers, bubble, handle };
  };
  assert.deepEqual((await run((b) => b.click("decline"))).answers, [false]);
  assert.deepEqual((await run((b) => b.click("accept"))).answers, [true]);
  // Auto-close and bubbles turned off are no answer: the invitation stays
  // open for the Settings tab, and the bubble does not come back.
  for (const source of ["autoClose", "policy"]) {
    const ended = await run((b) => b.settle({ action: "decline", source }));
    assert.deepEqual(ended.answers, [], source);
    ended.bubble.visible = false;
    clock.advance(10_000);
    assert.equal(ended.bubble.shown.length, 1, source);
  }

  // The invite closed (expired or cancelled): our bubble goes, no answer is sent.
  const closed = await run((b, h) => h.close());
  assert.deepEqual(closed.answers, []);
  assert.equal(closed.bubble.hides, 1);

  // Pushed away by another prompt: no answer, and back once that one is gone.
  const pushed = await run((b) => b.showUpdateBubble({ title: "update", defaultAction: "later" }));
  assert.deepEqual(pushed.answers, []);
  clock.advance(4000);
  assert.equal(pushed.bubble.shown.length, 2, "it waits while the update is up");
  pushed.bubble.click("later");
  await flush();
  clock.advance(2000);
  assert.equal(pushed.bubble.shown.length, 3);
  assert.equal(pushed.bubble.shown[2].title, "friendsInviteTitle");
  pushed.bubble.click("accept");
  await flush();
  assert.deepEqual(pushed.answers, [true]);

  // Someone else's prompt replaced ours: close() leaves it alone.
  const bubble = fakeUpdateBubble();
  const handle = showInviteBubble({ name: "Bia", code: "482913" }, {
    updateBubble: bubble, t, lang: "en", onAnswer() {}, timers: clock.timers, now: clock.now,
  });
  bubble.showUpdateBubble({ title: "update", defaultAction: "later" });
  await flush();
  handle.close();
  assert.equal(bubble.hides, 0);
  assert.equal(bubble.visible, true);
  assert.equal(clock.pending(), 0, "and its turn to come back is cancelled");

  // Closed while it waits for a free bubble: the retry is gone.
  const busy = fakeUpdateBubble();
  busy.visible = true;
  const waiting = showInviteBubble({ name: "Bia", code: "482913" }, {
    updateBubble: busy, t, lang: "en", onAnswer() {}, timers: clock.timers, now: clock.now,
  });
  assert.equal(clock.pending(), 1);
  waiting.close();
  assert.equal(clock.pending(), 0);
  busy.visible = false;
  clock.advance(10_000);
  assert.equal(busy.shown.length, 0);
});

test("Do Not Disturb keeps an invite off the screen, takes it down, and lets it back when it ends", async () => {
  const clock = makeClock();
  const bubble = fakeUpdateBubble();
  let quiet = true;
  const answers = [];
  const handle = showInviteBubble({ name: "Bia", code: "482913" }, {
    updateBubble: bubble, t: (k) => k, lang: "en", onAnswer: (a) => answers.push(a),
    isQuiet: () => quiet, timers: clock.timers, now: clock.now,
  });
  assert.ok(handle);
  clock.advance(20_000);
  assert.equal(bubble.shown.length, 0, "nothing while it is on");
  quiet = false;
  clock.advance(2000);
  assert.equal(bubble.shown.length, 1, "shown within 2 s of it ending");

  quiet = true;
  clock.advance(2000);
  await flush();
  assert.equal(bubble.visible, false, "taken down when it starts");
  assert.equal(bubble.hides, 1);
  assert.deepEqual(answers, [], "and that is no answer");
  quiet = false;
  clock.advance(2000);
  assert.equal(bubble.shown.length, 2, "back once it ends");
  bubble.click("decline");
  await flush();
  assert.deepEqual(answers, [false]);
  assert.equal(clock.pending(), 0, "nothing left to watch once answered");

  // On for the whole 90 s: never shown, and nothing left running.
  const never = fakeUpdateBubble();
  showInviteBubble({ name: "Bia", code: "482913" }, {
    updateBubble: never, t: (k) => k, lang: "en", isQuiet: () => true, timers: clock.timers, now: clock.now,
  });
  clock.advance(120_000);
  assert.equal(never.shown.length, 0);
  assert.equal(clock.pending(), 0);

  // A getter that throws counts as off; close() stops the watch.
  const watched = fakeUpdateBubble();
  const open = showInviteBubble({ name: "Bia", code: "482913" }, {
    updateBubble: watched, t: (k) => k, lang: "en", isQuiet: () => { throw new Error("boom"); }, timers: clock.timers, now: clock.now,
  });
  assert.equal(watched.shown.length, 1);
  open.close();
  assert.equal(clock.pending(), 0);
});

test("a wave bubble shows only on a free bubble and closes itself", async () => {
  const clock = makeClock();
  const busy = fakeUpdateBubble();
  busy.visible = true;
  const opts = { t: (k) => k, lang: "en", timers: clock.timers };
  assert.equal(showWaveBubble("Bia", { ...opts, updateBubble: busy }), null);
  assert.equal(busy.shown.length, 0);

  const bubble = fakeUpdateBubble();
  const handle = showWaveBubble("Bia", { ...opts, updateBubble: bubble });
  assert.ok(handle);
  assert.equal(bubble.shown.length, 1);
  assert.equal(clock.pending(), 1);
  clock.advance(10_000);
  assert.equal(bubble.visible, false);
  assert.equal(bubble.hides, 1);
  assert.equal(clock.pending(), 0);

  // Closed early (the service stops): the timer goes with it.
  const other = fakeUpdateBubble();
  const early = showWaveBubble("Bia", { ...opts, updateBubble: other });
  early.close();
  assert.equal(clock.pending(), 0);
  assert.equal(other.visible, false);
  await flush();
});

test("a wave that did not get there says so in one short line, in every language", () => {
  for (const lang of Object.keys(i18n)) {
    const t = createTranslator(() => lang);
    const payload = buildWaveFailedBubble("Bolinha", { t, lang });
    assert.ok(payload.message.includes("\u2068Bolinha\u2069"), `${lang}: ${payload.message}`);
    assert.ok(!/friends[A-Z]|\{\w+\}/.test(payload.message + payload.mode), `${lang}: ${payload.message}`);
    assert.equal(payload.title, "");
    assert.deepEqual(payload.actions, [], "no buttons");
    assert.equal(payload.lang, lang);
  }
  const say = (lang) => buildWaveFailedBubble("Bia", { t: createTranslator(() => lang), lang }).message;
  assert.equal(say("en"), "\u2068Bia\u2069 didn't get your wave. Try again in a moment.");
  assert.equal(say("pt-BR"), "\u2068Bia\u2069 não recebeu seu aceno. Tente de novo daqui a pouco.");
  assert.ok(say("en").startsWith("\u2068Bia\u2069"));
});

test("the line about a failed wave takes only a free bubble and goes by itself after 5 s", async () => {
  const clock = makeClock();
  const opts = { t: (k) => k, lang: "en", timers: clock.timers };
  const busy = fakeUpdateBubble();
  busy.visible = true;
  assert.equal(showWaveFailedBubble("Bia", { ...opts, updateBubble: busy }), null);
  assert.equal(busy.shown.length, 0);

  const bubble = fakeUpdateBubble();
  const handle = showWaveFailedBubble("Bia", { ...opts, updateBubble: bubble });
  assert.ok(handle);
  assert.deepEqual(bubble.shown.map((p) => p.message), ["friendsWaveFailed"]);
  clock.advance(4999);
  assert.equal(bubble.visible, true);
  assert.equal(handle.isOpen(), true, "still ours on screen");
  clock.advance(1);
  assert.equal(bubble.visible, false);
  assert.equal(handle.isOpen(), false);
  assert.equal(clock.pending(), 0);
  handle.close(); // already gone: nothing more
  assert.equal(bubble.hides, 1);
  await flush();
});

test("a visit the friend cannot take says so in one short line, in every language", () => {
  for (const lang of Object.keys(i18n)) {
    const t = createTranslator(() => lang);
    const payload = buildVisitRefusedBubble("Bolinha", { t, lang });
    assert.ok(payload.message.includes("\u2068Bolinha\u2069"), `${lang}: ${payload.message}`);
    assert.ok(!/friends[A-Z]|\{\w+\}/.test(payload.message + payload.mode), `${lang}: ${payload.message}`);
    assert.equal(payload.title, "");
    assert.deepEqual(payload.actions, [], "no buttons");
    assert.equal(payload.lang, lang);
  }
  const say = (lang) => buildVisitRefusedBubble("Bia", { t: createTranslator(() => lang), lang }).message;
  assert.equal(say("en"), "\u2068Bia\u2069 can't take a visit right now.");
  assert.equal(say("pt-BR"), "\u2068Bia\u2069 não pode receber visita agora.");
  // A name written right to left stays inside its own run.
  assert.ok(buildVisitRefusedBubble("\u202eBia", { t: createTranslator(() => "en"), lang: "en" }).message.startsWith("\u2068"));
});

test("a hat that went home with a friend, or came home from one, says so in one short line, in every language", () => {
  for (const lang of Object.keys(i18n)) {
    const t = createTranslator(() => lang);
    for (const kind of ["lent", "borrowed"]) {
      const payload = buildHatBubble(kind, "Bolinha", { t, lang });
      assert.ok(payload.message.includes("\u2068Bolinha\u2069"), `${lang} ${kind}: ${payload.message}`);
      assert.ok(!/friends[A-Z]|\{\w+\}/.test(payload.message + payload.mode), `${lang} ${kind}: ${payload.message}`);
      assert.equal(payload.title, "");
      assert.deepEqual(payload.actions, [], "no buttons");
    }
  }
  const say = (kind, lang) => buildHatBubble(kind, "Bia", { t: createTranslator(() => lang), lang }).message;
  assert.equal(say("lent", "en"), "\u2068Bia\u2069 went home in your Clawd's hat. It'll be back soon.");
  assert.equal(say("borrowed", "pt-BR"), "Seu Clawd voltou com o chapéu de \u2068Bia\u2069. Daqui a pouco ele devolve.");
  assert.equal(buildHatBubble("other", "Bia", { t: (k) => k, lang: "en" }), null);
});

test("the hat line takes only a free bubble and goes by itself after 5 s", async () => {
  const clock = makeClock();
  const opts = { t: (k) => k, lang: "en", timers: clock.timers };
  const busy = fakeUpdateBubble();
  busy.visible = true;
  assert.equal(showHatBubble("lent", "Bia", { ...opts, updateBubble: busy }), null);
  const bubble = fakeUpdateBubble();
  const handle = showHatBubble("borrowed", "Bia", { ...opts, updateBubble: bubble });
  assert.deepEqual(bubble.shown.map((p) => p.message), ["friendsHatBorrowed"]);
  clock.advance(5000);
  assert.equal(handle.isOpen(), false);
  assert.equal(clock.pending(), 0);
  await flush();
});

test("the line about a refused visit takes only a free bubble and goes by itself after 5 s", async () => {
  const clock = makeClock();
  const opts = { t: (k) => k, lang: "en", timers: clock.timers };
  const busy = fakeUpdateBubble();
  busy.visible = true;
  assert.equal(showVisitRefusedBubble("Bia", { ...opts, updateBubble: busy }), null);
  assert.equal(busy.shown.length, 0);

  const bubble = fakeUpdateBubble();
  const handle = showVisitRefusedBubble("Bia", { ...opts, updateBubble: bubble });
  assert.ok(handle);
  assert.deepEqual(bubble.shown.map((p) => p.message), ["friendsVisitRefused"]);
  clock.advance(4999);
  assert.equal(handle.isOpen(), true, "still ours on screen");
  clock.advance(1);
  assert.equal(bubble.visible, false);
  assert.equal(handle.isOpen(), false);
  assert.equal(clock.pending(), 0);
  await flush();
});

test("a bubble that fails to show leaves the invite unanswered and breaks nothing", async () => {
  const clock = makeClock();
  const answers = [];
  const broken = { getBubbleWindow: () => null, showUpdateBubble() { throw new Error("no window"); }, hideUpdateBubble() {} };
  const handle = showInviteBubble({ name: "Bia", code: "482913" }, {
    updateBubble: broken, t: (k) => k, lang: "en", onAnswer: (a) => answers.push(a), timers: clock.timers, now: clock.now,
  });
  assert.ok(handle);
  await flush();
  assert.deepEqual(answers, [], "the Settings tab can still answer it");
  const thrower = fakeUpdateBubble();
  showInviteBubble({ name: "Bia", code: "482913" }, {
    updateBubble: thrower, t: (k) => k, lang: "en", onAnswer: () => { throw new Error("boom"); }, timers: clock.timers, now: clock.now,
  });
  thrower.click("accept");
  await flush(); // no unhandled rejection
});

test("the end of a ball game shows the score and the pair's record, in every language", () => {
  for (const lang of Object.keys(i18n)) {
    const t = createTranslator(() => lang);
    for (const result of [
      { n: 7, winner: "me", record: 7, newRecord: true },
      { n: 3, winner: "friend", record: 9, newRecord: false },
    ]) {
      const payload = buildRallyBubble("Bolinha", result, { t, lang });
      const text = [payload.mode, payload.title, payload.message, payload.detail].join(" | ");
      assert.ok(payload.title.includes("\u2068Bolinha\u2069"), `${lang}: ${payload.title}`);
      const [score, record] = payload.message.split("\n");
      assert.ok(score.includes(String(result.n)), `${lang}: ${payload.message}`);
      assert.ok(record.includes(String(result.record)), `${lang}: ${payload.message}`);
      assert.equal(payload.detail, "");
      assert.ok(!/friends[A-Z]|\{\w+\}/.test(text), `${lang}: ${text}`);
      assert.deepEqual(payload.actions, [], "no buttons");
      assert.equal(payload.lang, lang);
    }
  }
  const en = (result) => {
    const p = buildRallyBubble("Bia", result, { t: createTranslator(() => "en"), lang: "en" });
    return [p.title, ...p.message.split("\n")];
  };
  assert.deepEqual(en({ n: 7, winner: "me", record: 7, newRecord: true }), [
    "Ball game with \u2068Bia\u2069", "\u2068Bia\u2069 missed the ball. Touches: 7.", "New record together: 7!",
  ]);
  assert.deepEqual(en({ n: 3, winner: "friend", record: 9, newRecord: false }), [
    "Ball game with \u2068Bia\u2069", "Your Clawd missed the ball. Touches: 3.", "Your record together: 9.",
  ]);
  // A friend named like a placeholder is only a name: the count goes in first.
  for (const lang of Object.keys(i18n)) {
    const t = createTranslator(() => lang);
    for (const winner of ["me", "friend"]) {
      const odd = buildRallyBubble("{n}", { n: 7, winner, record: 9, newRecord: false }, { t, lang });
      const [score] = odd.message.split("\n");
      assert.ok(score.includes("7"), `${lang} ${winner}: ${score}`);
      if (winner === "me") assert.ok(score.includes("\u2068{n}\u2069"), `${lang}: the name stays as it is: ${score}`);
      assert.equal(score.replace("\u2068{n}\u2069", "").includes("{n}"), false, `${lang} ${winner}: ${score}`);
    }
  }
  assert.equal(en({ n: 7, winner: "me", record: 9, newRecord: false })[1], "\u2068Bia\u2069 missed the ball. Touches: 7.");
  const named = buildRallyBubble("{n}", { n: 7, winner: "me", record: 9 }, { t: createTranslator(() => "en"), lang: "en" });
  assert.equal(named.message.split("\n")[0], "\u2068{n}\u2069 missed the ball. Touches: 7.");
  const pt = buildRallyBubble("Bia", { n: 2, winner: "me", record: 5, newRecord: false }, { t: createTranslator(() => "pt-BR"), lang: "pt-BR" });
  assert.deepEqual([pt.title, pt.message], [
    "Bola com \u2068Bia\u2069", "\u2068Bia\u2069 deixou a bola cair. Toques: 2.\nRecorde de vocês: 5.",
  ]);
});

test("a serve the friend could not play says so in one short line, in every language", () => {
  for (const lang of Object.keys(i18n)) {
    const t = createTranslator(() => lang);
    const payload = buildBallRefusedBubble("Bolinha", { t, lang });
    assert.ok(payload.message.includes("\u2068Bolinha\u2069"), `${lang}: ${payload.message}`);
    assert.ok(!/friends[A-Z]|\{\w+\}/.test(payload.message + payload.mode), `${lang}: ${payload.message}`);
    assert.equal(payload.title, "");
    assert.deepEqual(payload.actions, []);
  }
  assert.equal(buildBallRefusedBubble("Bia", { t: createTranslator(() => "en"), lang: "en" }).message,
    "\u2068Bia\u2069 can't play ball right now.");
});

test("the score and the refusal take only a free bubble and go by themselves", async () => {
  const clock = makeClock();
  const opts = { t: (k) => k, lang: "en", timers: clock.timers };
  const busy = fakeUpdateBubble();
  busy.visible = true;
  assert.equal(showRallyBubble("Bia", { n: 2, winner: "me", record: 2, newRecord: true }, { ...opts, updateBubble: busy }), null);
  assert.equal(showBallRefusedBubble("Bia", { ...opts, updateBubble: busy }), null);
  const bubble = fakeUpdateBubble();
  const score = showRallyBubble("Bia", { n: 2, winner: "me", record: 2, newRecord: true }, { ...opts, updateBubble: bubble });
  assert.ok(score);
  assert.deepEqual(bubble.shown.map((p) => p.message), ["friendsBallWon\nfriendsBallNewRecord"]);
  clock.advance(7999);
  assert.equal(score.isOpen(), true);
  clock.advance(1);
  assert.equal(score.isOpen(), false);
  const other = fakeUpdateBubble();
  const refused = showBallRefusedBubble("Bia", { ...opts, updateBubble: other });
  clock.advance(5000);
  assert.equal(refused.isOpen(), false);
  assert.equal(clock.pending(), 0);
  await flush();
});
