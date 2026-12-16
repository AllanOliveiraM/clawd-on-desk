"use strict";

// The name of a Clawd as other Clawds see it. Pure and dependency-free, so
// the preferences can clean it without loading anything under src/friends/
// (friends-protocol.js uses these very functions for the network). The
// Settings page loads it too, as a plain script: ClawdFriendsName.

(function initFriendsName(root) {
  const MAX_NAME_CODE_POINTS = 24;
  const DEFAULT_NAME = "Clawd";
  // C0/C1 controls; then what draws nothing at all: every format character
  // (bidi marks and isolates, soft hyphen, joiners, the Arabic letter mark, the
  // Mongolian vowel separator, tags...), the grapheme joiner and the Hangul fillers.
  const CONTROLS_RE = /[\u0000-\u001f\u007f-\u009f]/g;
  const FORMAT_RE = /[\p{Cf}\u034f\u115f\u1160\u2060-\u206f\u3164\uffa0]/gu;
  // What is left can still look empty: spaces, marks with no letter under
  // them (variation selectors too) and the blank braille cell.
  const BLANK_RE = /^[\s\p{M}\u2800]*$/u;

  // The cleaned text, "" when nothing visible is left (the preference keeps ""
  // for "the default name").
  function cleanNameText(value) {
    if (typeof value !== "string") return "";
    // Whitespace (tab, newline, NEL...) is a space; other controls and marks vanish.
    const text = value.replace(FORMAT_RE, "").replace(/[\s\u0085]+/g, " ").replace(CONTROLS_RE, "")
      .replace(/ +/g, " ").trim();
    const cut = Array.from(text).slice(0, MAX_NAME_CODE_POINTS).join("").trim();
    return BLANK_RE.test(cut) ? "" : cut;
  }

  function cleanName(value) {
    return cleanNameText(value) || DEFAULT_NAME;
  }

  // A name put into a sentence ("{name} waved at you"), set apart between
  // FIRST STRONG ISOLATE and POP DIRECTIONAL ISOLATE so right-to-left letters
  // in it never turn the words around it. Cleaned first: a mark of its own
  // could end the isolate early. A name shown alone needs none of this.
  function isolateName(value) {
    return `\u2068${cleanName(value)}\u2069`;
  }

  const api = { MAX_NAME_CODE_POINTS, DEFAULT_NAME, cleanNameText, cleanName, isolateName };
  if (typeof module === "object" && module && module.exports) module.exports = api;
  root.ClawdFriendsName = api;
})(globalThis);
