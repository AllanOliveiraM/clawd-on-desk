"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const friendsName = require("../src/friends-name");
const protocol = require("../src/friends/friends-protocol");

test("one cleaning for the network and for the preference", () => {
  // The protocol uses this very function: the two can never drift apart.
  assert.equal(protocol.cleanName, friendsName.cleanName);
  for (const raw of ["  Bob \n\u202e evil  ", "🦀".repeat(40), "a\u200bb", "Zé\tda\u0085Silva", " \t ", "", 7, null]) {
    const text = friendsName.cleanNameText(raw);
    assert.equal(protocol.cleanName(raw), text || "Clawd", JSON.stringify(raw));
    assert.equal(friendsName.cleanNameText(text), text, "already clean stays the same");
  }
});

test("the text form keeps an empty name empty", () => {
  assert.equal(friendsName.cleanNameText(""), "");
  assert.equal(friendsName.cleanNameText("   "), "");
  assert.equal(friendsName.cleanNameText("\u202e"), "");
  assert.equal(friendsName.cleanNameText(undefined), "");
  assert.equal(friendsName.cleanNameText("  Bolinha  "), "Bolinha");
  assert.equal([...friendsName.cleanNameText("🦀".repeat(40))].length, 24);
});

test("the code that strips invisible marks holds none itself", () => {
  // Raw bidi marks in source can make code read differently than it runs.
  for (const file of ["src/friends-name.js", "test/friends-name.test.js", "test/friends-bubble.test.js"]) {
    const text = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    assert.doesNotMatch(text, /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/, file);
  }
});
