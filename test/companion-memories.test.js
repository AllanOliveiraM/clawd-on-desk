"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  MILESTONES, celebrate, createMemories, daysTogether, dueMilestone, remember, sanitizeMemories, summarize,
} = require("../src/companion-memories");

const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const NOW = at(2026, 12, 16);

describe("companion memories", () => {
  it("counts only what it knows and starts from the day he moved in", () => {
    const m = createMemories(NOW, at(2026, 11, 3));
    assert.equal(daysTogether(m, NOW), 43);
    const more = remember(remember(remember(m, "pets"), "pets"), "throws");
    assert.deepEqual([more.pets, more.throws, more.tasks, more.gifts], [2, 1, 0, 0]);
    assert.equal(remember(m, "secrets"), m);
    assert.equal(createMemories(NOW, NOW + 1000).metAt, NOW, "nobody moves in tomorrow");
    assert.equal(createMemories(NOW, NaN).metAt, NOW);
  });

  it("a day together is a midnight passed, also when the clocks change", () => {
    const evening = createMemories(at(2026, 12, 16, 23, 50));
    assert.equal(daysTogether(evening, at(2026, 12, 16, 23, 59)), 0);
    assert.equal(daysTogether(evening, at(2026, 12, 17, 0, 5)), 1);
    assert.equal(daysTogether(evening, at(2026, 12, 1)), 0, "a clock set back is not negative time");
    for (let month = 1; month <= 12; month += 1) {
      assert.equal(daysTogether(createMemories(at(2026, month, 1)), at(2026, month, 28, 1)), 27, `month ${month}`);
    }
  });

  it("celebrates the highest level once, the rarest kind first", () => {
    let m = { ...createMemories(NOW, at(2026, 11, 3)), pets: 120 };
    assert.deepEqual(dueMilestone(m, NOW), { kind: "days", level: 30 });
    m = celebrate(m, dueMilestone(m, NOW), NOW);
    assert.deepEqual(dueMilestone(m, NOW), { kind: "pets", level: 100 });
    m = celebrate(m, dueMilestone(m, NOW), NOW);
    assert.equal(dueMilestone(m, NOW), null);
    assert.deepEqual(summarize(m, NOW), {
      days: 43, tasks: 0, pets: 120, throws: 0, gifts: 0, last: { kind: "pets", level: 100, at: NOW },
    });
  });

  it("goes on past the last level", () => {
    const top = MILESTONES.pets.at(-1);
    let m = celebrate({ ...createMemories(NOW), pets: top }, { kind: "pets", level: top }, NOW);
    assert.equal(dueMilestone({ ...m, pets: 2 * top - 1 }, NOW), null);
    assert.deepEqual(dueMilestone({ ...m, pets: 2 * top }, NOW), { kind: "pets", level: 2 * top });
  });

  it("reads anything from disk without trusting it", () => {
    for (const raw of [null, 5, "x", [], undefined]) assert.deepEqual(sanitizeMemories(raw, NOW), createMemories(NOW));
    const m = sanitizeMemories({
      metAt: NOW + 5, pets: -3, tasks: 2.9, throws: "9", gifts: Infinity,
      celebrated: { pets: 10, days: -1, nonsense: 3 }, last: { kind: "nonsense", level: 1, at: 1 }, extra: "no",
    }, NOW);
    assert.deepEqual(m, { metAt: NOW, tasks: 2, pets: 0, throws: 0, gifts: 0, celebrated: { pets: 10 }, last: null });
    const good = { metAt: at(2026, 11, 3), tasks: 1, pets: 2, throws: 3, gifts: 4, celebrated: { days: 30 }, last: { kind: "days", level: 30, at: NOW } };
    assert.deepEqual(sanitizeMemories(JSON.parse(JSON.stringify(good)), NOW), good);
  });
});
