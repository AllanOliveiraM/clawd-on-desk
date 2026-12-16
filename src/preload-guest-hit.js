"use strict";

// The Linux hit window over a visiting Clawd's body (src/friends/guest-window.js):
// a blank page that only says where he was clicked. On Linux his own window
// lets every click through, so this small window is what catches them.
// Nothing is exposed to the page.
const { ipcRenderer } = require("electron");

window.addEventListener("click", (event) => {
  if (event.button !== 0) return;
  // Which half of his body was clicked.
  ipcRenderer.send("guest:click", { side: event.clientX < window.innerWidth / 2 ? "left" : "right" });
});
window.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  ipcRenderer.send("guest:menu");
});
// He is not draggable, and a file dropped on him opens nothing.
for (const type of ["dragstart", "dragover", "drop"]) window.addEventListener(type, (event) => event.preventDefault());
