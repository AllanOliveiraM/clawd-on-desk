"use strict";

// A friend's Clawd on a visit, dressed in what he wears at home. Main says
// what he plays and what he wears; the page says when each animation is on
// screen and what the user did to him.
(function startGuestPage() {
  const guest = window.guest;
  const sprite = window.dressedSprite.createDressedSprite({
    root: document.getElementById("guest-stage"),
    layout: window.petAccessoryLayout,
    descriptors: window.petAccessoryDescriptor,
    gaze: window.petAccessoryGaze,
    raf: (callback) => window.requestAnimationFrame(callback),
  });

  // Only the newest show is reported; one it overtook never reaches the screen.
  let latest = null;
  guest.onShow((visual) => {
    if (!visual || typeof visual !== "object" || !Number.isSafeInteger(visual.seq)) return;
    const { seq } = visual;
    latest = seq;
    sprite.show(visual).then(() => {
      if (latest === seq) guest.shown(seq);
    });
  });
  guest.onWear((slots) => sprite.wear(slots));
  guest.onRotation((degrees) => sprite.setRotation(degrees));

  // The side of the window that was clicked, as the pet's own hit window says it.
  document.addEventListener("click", (event) => {
    if (event.button !== 0) return;
    guest.click(event.clientX < document.documentElement.clientWidth / 2 ? "left" : "right");
  });
  document.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    guest.menu();
  });
  // He is not draggable, and a file dropped on him opens nothing.
  for (const type of ["dragstart", "dragover", "drop"]) document.addEventListener(type, (event) => event.preventDefault());
  window.addEventListener("beforeunload", () => sprite.dispose());

  guest.ready();
})();
