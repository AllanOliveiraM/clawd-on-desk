"use strict";

// An Electron app that is ready and then waits forever, as a fixture that
// hangs does (test/electron-fixture-helper.test.js).
const { app } = require("electron");

app.whenReady().then(() => {});
