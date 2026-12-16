"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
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

test("invisible marks and blank-looking letters never make a name look empty", () => {
  // Format characters (Cf: soft hyphen, Arabic letter mark, Mongolian vowel
  // separator, bidi isolates, tags...), the grapheme joiner and Hangul fillers.
  const invisible = [
    "\u00ad", "\u061c", "\u034f", "\u180e", "\u200d", "\u2066", "\u2069", "\ufff9",
    "\u{e0001}", "\u{e0041}", "\u{e007f}", "\u3164", "\u115f", "\u1160", "\uffa0",
  ];
  const hex = (text) => [...text].map((c) => c.codePointAt(0).toString(16)).join(" ");
  for (const mark of invisible) {
    assert.equal(friendsName.cleanNameText(`Bo${mark}la`), "Bola", hex(mark));
    assert.equal(friendsName.cleanNameText(mark.repeat(5)), "", hex(mark));
    assert.equal(friendsName.cleanName(` ${mark} ${mark} `), "Clawd", hex(mark));
  }
  // Nothing visible left: marks with no letter under them, the blank braille cell.
  for (const blank of ["\u0301\u0301", "\u2800\u2800", " \u0301 \u2800 ", "\ufe0f", "\u3000\u00a0"]) {
    assert.equal(friendsName.cleanNameText(blank), "", hex(blank));
    assert.equal(friendsName.cleanName(blank), "Clawd", hex(blank));
  }
  // Real names keep their accents, emoji and scripts.
  for (const name of ["Zé", "Jose\u0301", "🦀 Crab", "\u2764\ufe0f Bia", "한글", "クロード", "Ñandú", "Bo \u2800 la"]) {
    assert.equal(friendsName.cleanNameText(name), name, hex(name));
  }
  // Cut at 24 code points after the marks are gone.
  assert.equal(friendsName.cleanNameText(`${"\u00ad".repeat(30)}${"a".repeat(30)}`), "a".repeat(24));
});

test("a name inside a sentence is isolated, so right-to-left letters never turn the words around it", () => {
  const { isolateName } = friendsName;
  assert.equal(isolateName("Bia"), "\u2068Bia\u2069");
  assert.equal(isolateName("\u05d1\u05d9\u05d4 & Cia"), "\u2068\u05d1\u05d9\u05d4 & Cia\u2069");
  // A mark inside could end the isolate early: the name is cleaned first.
  assert.equal(isolateName(" A\u2069B\u202e "), "\u2068AB\u2069");
  for (const empty of ["", "  ", null, undefined, 7]) assert.equal(isolateName(empty), "\u2068Clawd\u2069", String(empty));
});

test("the Settings page loads the same helper as a plain script", () => {
  const file = path.join(__dirname, "..", "src", "friends-name.js");
  const page = {};
  vm.runInNewContext(fs.readFileSync(file, "utf8"), page);
  assert.equal(page.ClawdFriendsName.isolateName("Bia"), friendsName.isolateName("Bia"));
  assert.deepEqual(Object.keys(page), ["ClawdFriendsName"], "nothing else leaks into the page");
  const html = fs.readFileSync(path.join(__dirname, "..", "src", "settings.html"), "utf8");
  const at = (name) => html.indexOf(`<script src="${name}"></script>`);
  assert.ok(at("friends-name.js") > 0 && at("friends-name.js") < at("settings-tab-friends.js"));
});

test("the friends code and tests write invisible marks as escapes, never raw", () => {
  // Raw bidi marks in source can make code read differently than it runs.
  const raw = /[\u00ad\u034f\u061c\u115f\u1160\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0\u{e0000}-\u{e007f}]/u;
  for (const file of [
    "src/friends-name.js", "test/friends-name.test.js", "test/friends-bubble.test.js", "src/settings-tab-friends.js",
    "src/friends/friends-bubble.js", "src/friends/friends-service.js", "src/friends/friends-store.js", "src/menu.js",
    "test/friends-store.test.js", "test/friends-service.test.js", "test/menu-hide-pet.test.js",
    "test/main-friends-wiring.test.js", "test/fixtures/settings-friends-electron.js",
  ]) {
    const text = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    assert.doesNotMatch(text, raw, file);
  }
});
