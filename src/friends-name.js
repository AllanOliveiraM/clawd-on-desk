"use strict";

// The name of a Clawd as other Clawds see it. Pure and dependency-free, so
// the preferences can clean it without loading anything under src/friends/
// (friends-protocol.js uses these very functions for the network).

const MAX_NAME_CODE_POINTS = 24;
const DEFAULT_NAME = "Clawd";
// C0/C1 controls, then bidi and other invisible format marks.
const CONTROLS_RE = /[\u0000-\u001f\u007f-\u009f]/g;
const FORMAT_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;

// The cleaned text, "" when nothing is left (the preference keeps "" for
// "the default name").
function cleanNameText(value) {
  if (typeof value !== "string") return "";
  // Whitespace (tab, newline, NEL...) is a space; other controls and marks vanish.
  const text = value.replace(FORMAT_RE, "").replace(/[\s\u0085]+/g, " ").replace(CONTROLS_RE, "")
    .replace(/ +/g, " ").trim();
  return Array.from(text).slice(0, MAX_NAME_CODE_POINTS).join("").trim();
}

function cleanName(value) {
  return cleanNameText(value) || DEFAULT_NAME;
}

module.exports = { MAX_NAME_CODE_POINTS, DEFAULT_NAME, cleanNameText, cleanName };
