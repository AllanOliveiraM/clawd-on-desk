"use strict";

// How an Electron fixture run by spawnSync ended (test/*-electron.test.js).
// A fixture that hangs (an error dialog, a wait that never ends) is killed by
// spawnSync's timeout with SIGTERM, and Electron answers that by quitting with
// status 0 and no signal: only result.error (ETIMEDOUT) says it never finished.
const assert = require("node:assert/strict");

function assertFixtureFinished(result) {
  const output = [result.error && result.error.message, result.stdout, result.stderr].filter(Boolean).join("\n");
  assert.ok(!result.error, `the fixture did not finish (${result.error && (result.error.code || result.error.message)})\n${output}`.slice(0, 4000));
  assert.equal(result.signal, null, `the fixture was killed (${result.signal})\n${output}`.slice(0, 4000));
  assert.equal(result.status, 0, output || `Electron exited ${result.status}`);
}

module.exports = { assertFixtureFinished };
