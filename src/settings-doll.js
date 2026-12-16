"use strict";

// Clawd as a little doll in a resting pose, wearing a look from the wardrobe
// catalog (settings:get-wardrobe). Shared by Settings → Wardrobe and
// Settings → Friends, where each friend is drawn in its own look.

(function initSettingsDoll(root) {
  const PET_IMAGE = "../assets/svg/clawd-static-base.svg";
  const PET_BOX = { x: 0, y: 0, width: 15, height: 16 };
  const PIECE_DIR = "../assets/accessories/";
  // Painted back to front, like the pet window.
  const PAINT_ORDER = ["back", "pet", "neck", "eyes", "head", "mouth"];

  function el(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function findPiece(catalog, slot, id) {
    if (!catalog) return null;
    return slot === "tint"
      ? catalog.tints.find((entry) => entry.id === id) || null
      : catalog.pieces.find((entry) => entry.slot === slot && entry.id === id) || null;
  }

  // A square, in body units, that holds his body and everything the looks add to it.
  function frameFor(catalog, looks) {
    let left = -0.5;
    let right = 15.5;
    let top = 3;
    let bottom = 16;
    for (const look of looks) {
      for (const [slot, id] of Object.entries(look)) {
        const piece = slot === "tint" ? null : findPiece(catalog, slot, id);
        if (!piece) continue;
        left = Math.min(left, piece.box.x);
        right = Math.max(right, piece.box.x + piece.box.width);
        top = Math.min(top, piece.box.y);
        bottom = Math.max(bottom, piece.box.y + piece.box.height);
      }
    }
    const size = Math.max(right - left, bottom - top) + 1;
    return { x: (left + right - size) / 2, y: bottom + 0.5 - size, size };
  }

  function buildDoll(catalog, className) {
    const doll = el("div", `wardrobe-doll ${className || ""}`.trim());
    doll.setAttribute("aria-hidden", "true");
    const body = el("div", "wardrobe-doll-body");
    doll.appendChild(body);
    const images = new Map(PAINT_ORDER.map((layer) => {
      const img = el("img", `wardrobe-doll-${layer}`);
      img.alt = "";
      img.draggable = false;
      body.appendChild(img);
      return [layer, img];
    }));
    images.get("pet").src = PET_IMAGE;

    function place(img, box, frame) {
      const pct = (value) => `${(value / frame.size) * 100}%`;
      img.style.left = pct(box.x - frame.x);
      img.style.top = pct(box.y - frame.y);
      img.style.width = pct(box.width);
      img.style.height = pct(box.height);
    }

    return {
      element: doll,
      show(look, frame = frameFor(catalog, [look])) {
        for (const layer of PAINT_ORDER) {
          const img = images.get(layer);
          if (layer === "pet") {
            const tint = look.tint && findPiece(catalog, "tint", look.tint);
            img.style.filter = tint ? tint.filter : "";
            place(img, PET_BOX, frame);
            continue;
          }
          const piece = look[layer] && findPiece(catalog, layer, look[layer]);
          img.hidden = !piece;
          if (!piece) continue;
          const src = PIECE_DIR + piece.file;
          if (img.getAttribute("src") !== src) img.src = src;
          place(img, piece.box, frame);
        }
      },
      hop() {
        doll.classList.remove("hop");
        void doll.offsetWidth; // restart the animation
        doll.classList.add("hop");
      },
    };
  }

  root.ClawdSettingsDoll = { PAINT_ORDER, findPiece, frameFor, buildDoll };
})(globalThis);
