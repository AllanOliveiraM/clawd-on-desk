"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const friendsName = require("../src/friends-name");
const protocol = require("../src/friends/friends-protocol");

test("one cleaning for the network and for the preference", () => {
  // The protocol uses this very function: the two can never drift apart.
  assert.equal(protocol.cleanName, friendsName.cleanName);
  for (const raw of ["  Bob \n‮ evil  ", "🦀".repeat(40), "a​b", "Zé\tda\u0085Silva", " \t ", "", 7, null]) {
    const text = friendsName.cleanNameText(raw);
    assert.equal(protocol.cleanName(raw), text || "Clawd", JSON.stringify(raw));
    assert.equal(friendsName.cleanNameText(text), text, "already clean stays the same");
  }
});

test("the text form keeps an empty name empty", () => {
  assert.equal(friendsName.cleanNameText(""), "");
  assert.equal(friendsName.cleanNameText("   "), "");
  assert.equal(friendsName.cleanNameText("‮"), "");
  assert.equal(friendsName.cleanNameText(undefined), "");
  assert.equal(friendsName.cleanNameText("  Bolinha  "), "Bolinha");
  assert.equal([...friendsName.cleanNameText("🦀".repeat(40))].length, 24);
});
