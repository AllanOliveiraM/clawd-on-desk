"use strict";

// The things two Clawds do together when a friend visits (spec 6.4, phases B
// and C). Pure data plus three functions; the visit director plays the beats.
// A skit's level is how good friends the two must be (friends-friendship.js).
//
// A beat has a part for the host and one for the guest (null = stands still).
// A part is { key, loopMs? } or { walk: "curious"|"bouncy"|"tired", to: place }.
// Keys ending in "@" (greet@, shy@, poke@, pounce@) stay unresolved here:
// which side the other Clawd is on is only known on screen.
// A beat may also have an effect, done as it starts (phase C, hatHeist):
// "take-hat" (the host's hat onto the guest) or "give-back".
// A skit with `hat` is only for a host wearing a hat of his own; `level` is
// the friendship it needs (spec 7: 0 to 3).

const k = (key, loopMs) => (loopMs ? { key, loopMs } : { key });
const go = (walk, to) => ({ walk, to });
const beat = (host, guest, effect) => (effect ? { host, guest, effect } : { host, guest });

const SKITS = {
  hello: {
    id: "hello", level: 0, swap: false,
    beats: [
      beat(null, go("curious", "beside")),
      beat(k("greet@"), k("greet@")),
    ],
  },
  boo: {
    id: "boo", level: 0, swap: true,
    beats: [
      beat(k("fakeNap", 3200), go("curious", "beside")),
      beat(k("boo"), null),
      beat(k("landCheer"), k("landDizzy")),
      beat(null, k("grumpy")),
    ],
  },
  pokeWar: {
    id: "pokeWar", level: 0, swap: true,
    beats: [
      beat(null, k("poke@")),
      beat(k("grumpy"), k("content")),
      beat(k("poke@"), null),
      beat(k("content"), k("grumpy")),
      beat(k("content"), k("content")),
    ],
  },
  coffee: {
    id: "coffee", level: 0, swap: false,
    beats: [
      beat(k("coffee"), k("coffee")),
      beat(k("content"), k("content")),
    ],
  },
  toys: {
    id: "toys", level: 0, swap: true,
    beats: [
      beat(k("curious"), k("toyYoyo")),
      beat(k("toyPlane"), k("curious")),
      beat(k("content"), k("catchHigh")),
    ],
  },
  catchBall: {
    id: "catchBall", level: 0, swap: true,
    beats: [
      beat(k("toyBall"), k("curious")),
      beat(k("curious"), k("catchBody")),
      beat(null, k("toyBall")),
    ],
    hitChance: 0.7,
    hit: [beat(k("catchHigh"), null), beat(k("landCheer"), k("content"))],
    miss: [beat(k("catchMissHigh"), null), beat(k("grumpy"), k("landCheer"))],
  },
  partyTwo: {
    id: "partyTwo", level: 0, swap: false,
    beats: [beat(k("party"), k("party"))],
  },
  napTwo: {
    id: "napTwo", level: 0, swap: false,
    beats: [
      beat(k("nightSleepy"), k("nightSleepy")),
      beat(k("fakeNapIn"), k("fakeNapIn")),
      beat(k("fakeNap", 6000), k("fakeNap", 6000)),
      beat(k("fakeNapOut"), k("fakeNapOut")),
      beat(k("morningStretch"), k("morningStretch")),
    ],
  },
  copycat: {
    id: "copycat", level: 0, swap: true,
    beats: [
      beat(k("landCheer"), k("curious")),
      beat(k("curious"), k("landCheer")),
      beat(k("toyYoyo"), k("curious")),
      beat(k("grumpy"), k("toyYoyo")),
      beat(k("poke@"), null),
      beat(k("landCheer"), k("grumpy")),
    ],
  },
  hideSeek: {
    id: "hideSeek", level: 0, swap: false,
    beats: [
      beat(k("searchMouse"), go("curious", "behind")),
      beat(k("curious"), k("boo")),
      beat(k("landDizzy"), k("landCheer")),
    ],
  },
  // Friends (level 2) and up.
  hug: {
    id: "hug", level: 2, swap: false,
    beats: [
      beat(null, go("bouncy", "close")),
      beat(k("petting", 2600), k("petting", 2600)),
    ],
  },
  // The guest pounces and the hat changes heads; 60% of the time he gives it
  // back ("hit"), else he keeps it and goes home in it. He shows it off with
  // content, never landCheer: the theme hides every hat in landCheer.
  hatHeist: {
    id: "hatHeist", level: 1, swap: false, hat: true,
    beats: [
      beat(null, k("curious")),
      beat(null, k("pounce@")),
      beat(k("searchMouse"), k("content"), "take-hat"),
      beat(k("grumpy"), go("bouncy", "near")),
    ],
    hitChance: 0.6,
    hit: [beat(k("content"), k("greet@"), "give-back")],
    miss: [beat(k("grumpy"), k("content"))],
  },
};

// Personality -> skits it doubles / halves (spec 6.4).
const LEANS = {
  playful: { double: ["pokeWar", "boo", "partyTwo", "hatHeist"], half: ["napTwo"] },
  curious: { double: ["toys", "hideSeek", "copycat"], half: ["napTwo"] },
  calm: { double: ["coffee", "napTwo", "hug"], half: ["pokeWar"] },
  shy: { double: ["coffee", "napTwo"], half: ["boo", "pokeWar", "partyTwo"] },
  balanced: { double: [], half: [] },
};

function factor(personality, id) {
  const lean = LEANS[personality];
  if (!lean) return 1;
  if (lean.double.includes(id)) return 2;
  if (lean.half.includes(id)) return 0.5;
  return 1;
}

const SIDED = {
  greet: ["greet", "greetLeft"], shy: ["shy", "shyRight"], poke: ["pokeLeft", "pokeRight"], pounce: ["pounceLeft", "pounceRight"],
};

function partKeys(part) {
  if (!part) return [];
  if (part.walk) return ["walk" + part.walk[0].toUpperCase() + part.walk.slice(1)];
  if (part.key.endsWith("@")) return SIDED[part.key.slice(0, -1)] || [];
  return [part.key];
}

function allBeats(skit) {
  return [...skit.beats, ...(skit.hit || []), ...(skit.miss || [])];
}

function skitHasArt(skit, has) {
  return allBeats(skit).every((b) => partKeys(b.host).concat(partKeys(b.guest)).every(has));
}

// `level`: the host's friendship level with the guest (0 when not given);
// `hostHat`: the hat the host wears of his own, or null.
function planVisit({ host, guest, has, hour, level = 0, hostHat = null, random }) {
  const need = (keys) => keys.every(has);
  if (!need(SIDED.greet)) return [];
  let hello = SKITS.hello;
  const shyAround = host.personality === "shy" || guest.personality === "shy";
  if (shyAround && !need(SIDED.shy)) hello = { ...hello, plain: true };

  const friendship = Number.isFinite(level) ? level : 0;
  const hatOn = typeof hostHat === "string" && hostHat !== "" && hostHat !== "none";
  const fits = (skit) => (skit.level || 0) <= friendship && (!skit.hat || hatOn);
  const pool = Object.values(SKITS).filter((skit) => skit.id !== "hello" && fits(skit) && skitHasArt(skit, has));
  const night = hour >= 21 || hour < 6;
  const weight = (skit) => factor(host.personality, skit.id) * factor(guest.personality, skit.id)
    * (skit.id === "napTwo" && night ? 3 : 1);

  const plan = [hello];
  let count = random() < 0.5 ? 2 : 3;
  while (count-- > 0 && pool.length) {
    const total = pool.reduce((sum, skit) => sum + weight(skit), 0);
    let roll = random() * total;
    let index = pool.length - 1;
    for (let i = 0; i < pool.length; i++) {
      roll -= weight(pool[i]);
      if (roll < 0) { index = i; break; }
    }
    plan.push(pool.splice(index, 1)[0]);
  }
  return plan;
}

function resolveSkit(skit, { host, guest, random }) {
  const swap = skit.swap && random() < 0.5;
  let beats = skit.beats;
  if (skit.hit) beats = beats.concat(random() < skit.hitChance ? skit.hit : skit.miss);
  return beats.map((b) => {
    let h = b.host;
    let g = b.guest;
    if (swap) [h, g] = [g, h];
    if (skit.id === "hello" && !skit.plain) {
      if (h && host.personality === "shy" && h.key === "greet@") h = { key: "shy@" };
      if (g && guest.personality === "shy" && g.key === "greet@") g = { key: "shy@" };
    }
    const out = { host: h ? { ...h } : null, guest: g ? { ...g } : null };
    if (b.effect) out.effect = b.effect;
    return out;
  });
}

module.exports = { SKITS, planVisit, resolveSkit };
