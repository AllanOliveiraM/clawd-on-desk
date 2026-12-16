"use strict";

// A friend's Clawd on a visit, dressed in what he wears at home. Main says
// what he plays and what he wears; the page says when each animation is on
// screen and what the user did to him.
(function startGuestPage() {
  const guest = window.guest;
  const hit = window.companionPetHit;
  const sprite = window.dressedSprite.createDressedSprite({
    root: document.getElementById("guest-stage"),
    layout: window.petAccessoryLayout,
    descriptors: window.petAccessoryDescriptor,
    gaze: window.petAccessoryGaze,
    raf: (callback) => window.requestAnimationFrame(callback),
  });

  const stage = document.getElementById("guest-stage");
  // His body in window fractions, as main sent it with the animation on
  // screen; null counts the whole window, as on the companion pets' page.
  let body = null;
  // While he passes or stands behind the host he fades out of sight, and the
  // pointer is never on him.
  let behind = false;
  // Whether the pointer counts as being on him, and what main last heard.
  let onBody = false;
  let reported = false;

  function bodyOf(value) {
    if (!value || typeof value !== "object") return null;
    const { left, top, right, bottom } = value;
    if (![left, top, right, bottom].every(Number.isFinite)) return null;
    if (left < 0 || top < 0 || right > 1 || bottom > 1 || right <= left || bottom <= top) return null;
    return { left, top, right, bottom };
  }

  function bodyInPage() {
    const root = document.documentElement;
    return body ? hit.bodyRectInPage(body, root.clientWidth, root.clientHeight) : null;
  }

  function report(next) {
    onBody = next;
    if (onBody === reported) return;
    reported = onBody;
    guest.pointer(onBody);
  }

  const onHim = (event) => !behind && hit.pointInRect(bodyInPage(), event.clientX, event.clientY, hit.ENTER_MARGIN);

  // Only the newest show is reported; one it overtook never reaches the screen.
  let latest = null;
  guest.onShow((visual) => {
    if (!visual || typeof visual !== "object" || !Number.isSafeInteger(visual.seq)) return;
    const { seq } = visual;
    const next = bodyOf(visual.body);
    latest = seq;
    sprite.show(visual).then(() => {
      if (latest !== seq) return;
      body = next;
      guest.shown(seq);
    });
  });
  guest.onWear((slots) => sprite.wear(slots));
  guest.onRotation((degrees) => sprite.setRotation(degrees));
  guest.onBehind((value) => {
    if (typeof value !== "boolean") return;
    behind = value;
    stage.classList.toggle("behind", behind);
    if (behind) report(false);
  });

  // The window lets the mouse through everywhere but on him. Windows and
  // macOS still forward moves to it, so the page tells main when the pointer
  // gets on or off him; on Linux a small hit window over him takes the clicks.
  document.addEventListener("mousemove", (event) => {
    report(!behind && hit.pointerOnBody(bodyInPage(), event.clientX, event.clientY, onBody));
  });
  // mouseleave does not bubble, so it is listened to on the root element.
  document.documentElement.addEventListener("mouseleave", () => report(false));

  // The side of the window that was clicked, as the pet's own hit window says
  // it. A click that lands off him (before main let the mouse through again)
  // is nobody's.
  document.addEventListener("click", (event) => {
    if (event.button !== 0 || !onHim(event)) return;
    guest.click(event.clientX < document.documentElement.clientWidth / 2 ? "left" : "right");
  });
  document.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    if (onHim(event)) guest.menu();
  });
  // He is not draggable, and a file dropped on him opens nothing.
  for (const type of ["dragstart", "dragover", "drop"]) document.addEventListener(type, (event) => event.preventDefault());
  window.addEventListener("beforeunload", () => sprite.dispose());

  guest.ready();
})();
