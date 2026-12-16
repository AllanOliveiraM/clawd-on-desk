"use strict";

// The guest page's only way out: four messages in from main, five out, each
// checked before it leaves.
const { contextBridge, ipcRenderer } = require("electron");

const SIDES = new Set(["left", "right"]);

function listen(channel, callback) {
  if (typeof callback !== "function") return;
  ipcRenderer.on(channel, (_event, value) => callback(value));
}

contextBridge.exposeInMainWorld("guest", {
  onShow(callback) {
    listen("guest:show", callback);
  },
  onWear(callback) {
    listen("guest:wear", callback);
  },
  onRotation(callback) {
    listen("guest:rotation", callback);
  },
  // Whether he is behind the host (out of sight) or not.
  onBehind(callback) {
    listen("guest:behind", callback);
  },
  ready() {
    ipcRenderer.send("guest:ready");
  },
  shown(seq) {
    if (Number.isSafeInteger(seq) && seq >= 0) ipcRenderer.send("guest:shown", { seq });
  },
  click(side) {
    if (SIDES.has(side)) ipcRenderer.send("guest:click", { side });
  },
  menu() {
    ipcRenderer.send("guest:menu");
  },
  // Whether the pointer is on his body, so that main lets only that part of
  // the window take the mouse.
  pointer(onBody) {
    if (typeof onBody === "boolean") ipcRenderer.send("guest:pointer", { onBody });
  },
});
