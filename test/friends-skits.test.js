"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { SKITS, planVisit, resolveSkit } = require("../src/friends/friends-skits");

const pair = (host, guest) => ({ host: { personality: host }, guest: { personality: guest } });
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const planMany = (opts = {}, n = 300) => {
  const out = [];
  for (let seed = 1; seed <= n; seed++) {
    out.push(...planVisit({ ...pair("balanced", "balanced"), hour: 14, has: () => true, random: seeded(seed), ...opts }));
  }
  return out;
};
const rate = (id, people, hour, n) => {
  let hit = 0;
  for (let seed = 1; seed <= n; seed++) {
    const ids = planVisit({ ...people, hour, has: () => true, random: seeded(seed) }).map((skit) => skit.id);
    if (ids.includes(id)) hit++;
  }
  return hit / n;
};

test("a visit opens with hello and has two or three more, never twice the same", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const ids = planVisit({ ...pair("playful", "shy"), random: seeded(seed), has: () => true, hour: 14 }).map((skit) => skit.id);
    assert.equal(ids[0], "hello");
    assert.ok(ids.length === 3 || ids.length === 4, ids.join());
    assert.equal(new Set(ids).size, ids.length);
  }
});

test("phase B has exactly the ten level-0 skits; phase C adds hatHeist at level 1 and hug at level 2", () => {
  assert.deepEqual(Object.keys(SKITS).filter((id) => SKITS[id].level === 0).sort(), [
    "boo", "catchBall", "coffee", "copycat", "hello", "hideSeek", "napTwo", "partyTwo", "pokeWar", "toys",
  ]);
  assert.equal(SKITS.hatHeist.level, 1);
  assert.equal(SKITS.hug.level, 2);
});

test("personalities and the hour lean the choice", () => {
  const share = (id, a, b, hour = 14) => rate(id, pair(a, b), hour, 2000);
  assert.ok(share("pokeWar", "playful", "playful") > 3 * share("pokeWar", "shy", "calm"));
  assert.ok(share("napTwo", "balanced", "balanced", 23) > 1.8 * share("napTwo", "balanced", "balanced", 14));
});

test("every key of every beat has art in the clawd theme", () => {
  const theme = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "themes", "clawd", "theme.json"), "utf8"));
  const art = theme.companionAnimations;
  const expand = (part) => {
    if (!part) return [];
    if (part.walk) return ["walk" + part.walk[0].toUpperCase() + part.walk.slice(1)];
    if (part.key.endsWith("@")) {
      const base = part.key.slice(0, -1);
      return base === "poke" || base === "pounce" ? [base + "Left", base + "Right"]
        : base === "shy" ? ["shy", "shyRight"] : [base, base + "Left"];
    }
    return [part.key];
  };
  const people = ["balanced", "shy"];
  for (const id of Object.keys(SKITS)) {
    for (const a of people) for (const b of people) {
      for (let seed = 1; seed <= 40; seed++) {
        const beats = resolveSkit(SKITS[id], { ...pair(a, b), random: seeded(seed) });
        assert.ok(beats.length > 0);
        for (const beat of beats) {
          for (const part of [beat.host, beat.guest]) {
            for (const key of expand(part)) assert.ok(art[key], `${id}: ${key} has no art`);
          }
        }
      }
    }
  }
});

test("a scene without its art is never planned", () => {
  assert.ok(!planMany({ has: (key) => key !== "coffee" }).some((skit) => skit.id === "coffee"));
  assert.ok(!planMany({ has: (key) => key !== "pokeLeft" }).some((skit) => skit.id === "pokeWar"));
});

test("hello falls back to plain greet when shy art is missing, and nothing without greet", () => {
  const has = (key) => !key.startsWith("shy");
  const [hello] = planVisit({ ...pair("shy", "shy"), hour: 14, has, random: seeded(3) });
  const beats = resolveSkit(hello, { ...pair("shy", "shy"), random: seeded(3) });
  assert.deepEqual(beats[1], { host: { key: "greet@" }, guest: { key: "greet@" } });
  assert.deepEqual(planVisit({ ...pair("shy", "shy"), hour: 14, has: (key) => !key.startsWith("greet"), random: seeded(3) }), []);
});

test("a shy Clawd says hello his own way, and one of a pair plays each role", () => {
  const hello = SKITS.hello;
  const beats = resolveSkit(hello, { ...pair("shy", "playful"), random: seeded(1) });
  assert.deepEqual(beats[0], { host: null, guest: { walk: "curious", to: "beside" } });
  assert.deepEqual(beats[1], { host: { key: "shy@" }, guest: { key: "greet@" } });

  let swapped = 0;
  const n = 1000;
  for (let seed = 1; seed <= n; seed++) {
    const b = resolveSkit(SKITS.boo, { ...pair("balanced", "balanced"), random: seeded(seed) });
    if (b[0].guest && b[0].guest.key === "fakeNap") swapped++;
    else assert.equal(b[0].host.key, "fakeNap");
  }
  assert.ok(swapped > 0.4 * n && swapped < 0.6 * n, String(swapped));
});

test("catchBall catches 70% of the time and the beats follow the outcome", () => {
  let hit = 0;
  const n = 1000;
  for (let seed = 1; seed <= n; seed++) {
    const b = resolveSkit(SKITS.catchBall, { ...pair("balanced", "balanced"), random: seeded(seed) });
    const keys = JSON.stringify(b);
    if (keys.includes("catchMissHigh")) assert.ok(keys.includes("grumpy"));
    else { hit++; assert.ok(keys.includes("catchHigh") && keys.includes("content")); }
  }
  assert.ok(hit > 0.65 * n && hit < 0.75 * n, String(hit));
});

test("napTwo weighs 3x between 21h and 6h only", () => {
  const share = (hour) => rate("napTwo", pair("balanced", "balanced"), hour, 2000);
  assert.ok(share(2) > 1.8 * share(7));
  assert.ok(share(21) > 1.8 * share(20));
});
