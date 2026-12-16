"use strict";

// How a friendship grows (Clawd Amigos phase C, spec 7): the moments two
// Clawds share are worth points, at most 20 a day, and the points make a
// level. Each PC counts its own. Also when a Clawd visits a friend on his
// own. Pure: the clock, the hour and the dice come from the caller.

const POINTS = Object.freeze({ visit: 3, party: 3, hat: 2, ball: 2, wave: 1 });
// 0 Acquaintances, 1 Pals, 2 Friends, 3 Best friends.
const LEVELS = Object.freeze([0, 10, 30, 80]);
const MAX_LEVEL = LEVELS.length - 1;
const DAILY_POINTS = 20;

// A visit nobody asked for: the base chance, by personality, plus 4% a level.
const CHANCE = Object.freeze({ playful: 0.2, curious: 0.16, calm: 0.08, shy: 0.06 });
const BASE_CHANCE = 0.12;
const CHANCE_PER_LEVEL = 0.04;
// Never at night: from 7:00 to 22:59 only.
const FIRST_HOUR = 7;
const LAST_HOUR = 22;
// At least this long between two visits of any kind with the same friend.
const VISIT_GAP_MS = 45 * 60_000;

const isCount = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;

function levelOf(points) {
  const value = isCount(points) ? points : 0;
  let level = 0;
  while (level < MAX_LEVEL && value >= LEVELS[level + 1]) level += 1;
  return level;
}

// The local calendar day, "2026-12-16". Only ever compared for equality, so
// a clock set back starts another day: never a debt, never a lost day.
function dayOf(now) {
  const date = new Date(now);
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// A new friend with one more moment of `kind`: counts[kind] always goes up;
// points only as far as today's 20 allow. Unknown kinds change nothing.
function addMoment(friend, kind, now) {
  const base = friend && typeof friend === "object" ? friend : {};
  if (!Object.hasOwn(POINTS, kind) || !Number.isFinite(now)) return { ...base };
  const day = dayOf(now);
  const counts = base.counts && typeof base.counts === "object" ? { ...base.counts } : {};
  counts[kind] = (isCount(counts[kind]) ? counts[kind] : 0) + 1;
  const today = base.today && base.today.day === day && isCount(base.today.points) ? base.today.points : 0;
  const gain = Math.max(0, Math.min(POINTS[kind], DAILY_POINTS - today));
  const points = (isCount(base.points) ? base.points : 0) + gain;
  return { ...base, counts, points, today: { day, points: today + gain } };
}

function spontaneousChance({ personality, level } = {}) {
  const base = Object.hasOwn(CHANCE, personality) ? CHANCE[personality] : BASE_CHANCE;
  const steps = Number.isFinite(level) ? Math.min(MAX_LEVEL, Math.max(0, Math.floor(level))) : 0;
  return base + CHANCE_PER_LEVEL * steps;
}

// One draw: decent hours, not too soon after the last visit with this
// friend, and then the dice. A last visit "in the future" (the clock was set
// back since) holds only while it is within the gap of now.
function shouldVisit({ friend, personality, hour, now, random } = {}) {
  if (!friend || typeof friend !== "object") return false;
  if (!Number.isInteger(hour) || hour < FIRST_HOUR || hour > LAST_HOUR) return false;
  const last = friend.lastVisitAt;
  if (isCount(last) && Number.isFinite(now) && Math.abs(now - last) < VISIT_GAP_MS) return false;
  const roll = Number(random());
  return Number.isFinite(roll) && roll < spontaneousChance({ personality, level: levelOf(friend.points) });
}

module.exports = {
  POINTS, LEVELS, DAILY_POINTS, VISIT_GAP_MS, levelOf, dayOf, addMoment, spontaneousChance, shouldVisit,
};
