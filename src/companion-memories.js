"use strict";

// What Clawd remembers of the two of you, for the opt-in "Clawd Alive"
// companion: how long you have been together and how often you petted or threw
// him, finished a task beside him, or got something he dragged in. Only these
// counts: never what a task was, where, or when. Pure: no I/O, no timers.

const COUNTERS = Object.freeze(["tasks", "pets", "throws", "gifts"]);

// Celebrated once each; past the last one, every further multiple of it.
const MILESTONES = Object.freeze({
  days: Object.freeze([7, 30, 100, 365]),
  tasks: Object.freeze([10, 100, 500, 1000]),
  pets: Object.freeze([10, 100, 500, 1000]),
  throws: Object.freeze([10, 100, 500]),
  gifts: Object.freeze([10, 50, 100]),
});
// Which one wins when several are due: the rarest feeling first.
const MILESTONE_KINDS = Object.freeze(["days", "tasks", "pets", "throws", "gifts"]);

const MAX_COUNT = 1e9;
const DAY_MS = 24 * 60 * 60 * 1000;

const isTime = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
const toCount = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(MAX_COUNT, Math.floor(v)) : 0);

function localDayNumber(ms) {
  const d = new Date(ms);
  // Rounded: a day with a clock change is 23 or 25 hours long.
  return Math.round(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / DAY_MS
    - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTimezoneOffset() / 1440);
}

// `since`: when this pet moved in, if it was known before there were memories.
function createMemories(now, since = null) {
  const metAt = isTime(since) && since <= now ? since : now;
  return { metAt, tasks: 0, pets: 0, throws: 0, gifts: 0, celebrated: {}, last: null };
}

function sanitizeMemories(raw, now, since = null) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return createMemories(now, since);
  const out = createMemories(now, isTime(raw.metAt) ? raw.metAt : since);
  for (const key of COUNTERS) out[key] = toCount(raw[key]);
  const celebrated = raw.celebrated && typeof raw.celebrated === "object" ? raw.celebrated : {};
  for (const kind of MILESTONE_KINDS) {
    const level = toCount(celebrated[kind]);
    if (level > 0) out.celebrated[kind] = level;
  }
  const last = raw.last;
  if (last && typeof last === "object" && MILESTONE_KINDS.includes(last.kind) && toCount(last.level) > 0 && isTime(last.at)) {
    out.last = { kind: last.kind, level: toCount(last.level), at: Math.min(last.at, now) };
  }
  return out;
}

function remember(memories, kind) {
  if (!COUNTERS.includes(kind)) return memories;
  return { ...memories, [kind]: Math.min(MAX_COUNT, memories[kind] + 1) };
}

// Midnights slept through together.
function daysTogether(memories, now) {
  return Math.max(0, localDayNumber(now) - localDayNumber(memories.metAt));
}

function reachedLevel(kind, value) {
  const levels = MILESTONES[kind];
  const top = levels[levels.length - 1];
  if (value >= top) return Math.floor(value / top) * top;
  let reached = 0;
  for (const level of levels) if (value >= level) reached = level;
  return reached;
}

// The milestone to celebrate now, or null. Only the highest level of a kind:
// nobody wants four parties in a row after an update.
function dueMilestone(memories, now) {
  for (const kind of MILESTONE_KINDS) {
    const level = reachedLevel(kind, kind === "days" ? daysTogether(memories, now) : memories[kind]);
    if (level > (memories.celebrated[kind] || 0)) return { kind, level };
  }
  return null;
}

function celebrate(memories, milestone, now) {
  return {
    ...memories,
    celebrated: { ...memories.celebrated, [milestone.kind]: milestone.level },
    last: { kind: milestone.kind, level: milestone.level, at: now },
  };
}

// What the Settings card shows.
function summarize(memories, now) {
  return {
    days: daysTogether(memories, now),
    tasks: memories.tasks,
    pets: memories.pets,
    throws: memories.throws,
    gifts: memories.gifts,
    last: memories.last ? { ...memories.last } : null,
  };
}

module.exports = {
  COUNTERS,
  MILESTONES,
  MILESTONE_KINDS,
  celebrate,
  createMemories,
  daysTogether,
  dueMilestone,
  remember,
  sanitizeMemories,
  summarize,
};
