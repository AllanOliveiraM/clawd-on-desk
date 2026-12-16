// A Clawd drawn by an <object>, dressed the way the pet's own window dresses
// him (src/renderer.js): every piece is an <img> laid over the body by the
// pet's layout (src/pet-accessory-layout.js), chosen per file by the theme's
// attachments (src/pet-accessory-descriptor.js), and the glasses move with his
// eyes (src/pet-accessory-gaze.js). The guest page (src/guest.html) shows a
// visiting friend's Clawd with it.
//
// createDressedSprite({ root, layout, descriptors, gaze, raf }):
//   show({ url, file, rect, mirror }) -> Promise<void>
//     Plays `url`, an SVG whose name in the theme's attachments is `file`, in
//     the box `rect` = { left, top, width, height } (fractions of `root`),
//     facing left when `mirror`. The new <object> takes the old one's place
//     only once it has loaded, so no frame is ever empty, and he turns round
//     with it. Resolves once it is on screen, at once when a newer show
//     overtakes it, and when it cannot load (the old animation stays on).
//   wear(slots): slots = { back, neck, eyes, head, mouth, tint }, each piece
//     { payload: { id, assetFile, assetUrl, aspect, widthScale, offsetY }, attachments }
//     or null. A slot left out is taken off. A piece that does not load stays
//     off and the others are worn. tint = { id, filter }: his body color, a
//     CSS filter main took from the app's own catalogue by the tint's id
//     (src/pet-customization-catalog.js). It goes on the body only, never on
//     the pieces, as on the pet; a filter made of anything but the
//     catalogue's own functions is not applied, and no tint is his own color.
//   setRotation(degrees): turns the whole stage, clothes and all, about its middle.
//   dispose(): removes everything and settles a pending show.
(function exposeDressedSprite(root, factory) {
  const api = factory();
  if (typeof module === "object" && module && module.exports) {
    module.exports = api;
  } else if (root) {
    root.dressedSprite = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function createDressedSpriteModule() {
  "use strict";

  // Paint order, back to front, as on the pet; the body goes between back and neck.
  const SLOTS = Object.freeze(["back", "neck", "eyes", "head", "mouth"]);
  const BODY_AFTER = "back";
  // How long a body or a piece may take to load before nothing waits for it.
  const LOAD_TIMEOUT_MS = 3000;
  // A loaded <object> can still answer contentDocument null for a moment.
  const DOCUMENT_RETRY_MS = 16;
  const DOCUMENT_RETRIES = 60;
  const SAFE_TARGET = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;
  // The functions a tint in the catalogue is made of, as the pet's renderer
  // checks them (src/renderer.js): no url(), no var(), nothing else.
  const TINT_TOKEN = /^(?:hue-rotate\(-?\d+(?:\.\d+)?deg\)|(?:saturate|brightness|contrast|sepia|grayscale)\(\d+(?:\.\d+)?\))$/;
  const MAX_TINT_LENGTH = 240;

  const isObject = (value) => !!value && typeof value === "object";

  // The filter of a tint, or "" (his own color).
  function tintFilter(tint) {
    if (!isObject(tint) || typeof tint.filter !== "string") return "";
    const filter = tint.filter.trim();
    if (!filter || filter.length > MAX_TINT_LENGTH) return "";
    return filter.split(/\s+/).every((token) => TINT_TOKEN.test(token)) ? filter : "";
  }

  function createDressedSprite({ root, layout, descriptors, gaze = null, raf } = {}) {
    const doc = root.ownerDocument;
    const view = doc.defaultView;
    const requestFrame = typeof raf === "function" ? raf : (callback) => view.requestAnimationFrame(callback);

    // The stage carries facing and rotation; everything on it is laid out in
    // its own pixels, as the pet lays out #pet-asset-direction-stage.
    const stage = doc.createElement("div");
    Object.assign(stage.style, {
      position: "absolute", left: "0", top: "0", width: "100%", height: "100%",
      transformOrigin: "50% 50%", isolation: "isolate", pointerEvents: "none",
    });
    const bodyLayer = doc.createElement("div");
    Object.assign(bodyLayer.style, { position: "absolute", left: "0", top: "0", width: "100%", height: "100%" });

    const pieces = {};
    for (const slot of SLOTS) {
      const el = doc.createElement("img");
      el.alt = "";
      el.draggable = false;
      el.dataset.slot = slot;
      Object.assign(el.style, {
        position: "absolute", left: "0", top: "0", display: "none", visibility: "hidden",
        transformOrigin: "0 0", pointerEvents: "none", imageRendering: "pixelated",
      });
      pieces[slot] = {
        slot, el, payload: null, attachments: null, url: null, token: null, ready: false, timer: null, waiters: [], last: null, behind: false,
      };
      stage.appendChild(el);
      if (slot === BODY_AFTER) stage.appendChild(bodyLayer);
    }
    root.appendChild(stage);

    let current = null; // { el, file, rect }: the body on screen
    let pending = null; // { el, file, rect, mirror, resolve, timer }: the body loading
    let facingLeft = false;
    let rotation = 0;
    let bodyFilter = ""; // his body color, on every body <object>
    let scheduled = false;
    let disposed = false;
    const eyesByDocument = new WeakMap();

    // ---- the one animation frame loop ----

    function wake() {
      if (scheduled || disposed) return;
      scheduled = true;
      requestFrame(tick);
    }

    function tick() {
      scheduled = false;
      if (disposed) return;
      // Only a piece that follows a part of the body needs the next frame.
      if (placeAll()) wake();
    }

    function documentOf(el) {
      try {
        const svgDoc = el.contentDocument;
        return svgDoc && svgDoc.documentElement ? svgDoc : null;
      } catch {
        return null;
      }
    }

    function bodyContext() {
      if (!current) return null;
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      if (!(width > 0 && height > 0)) return null;
      const { rect } = current;
      return {
        file: current.file,
        svgDoc: documentOf(current.el),
        stageSize: { width, height },
        mediaBox: { x: rect.left * width, y: rect.top * height, width: rect.width * width, height: rect.height * height },
      };
    }

    function placeAll() {
      const context = bodyContext();
      let following = false;
      for (const slot of SLOTS) following = place(pieces[slot], context) || following;
      return following;
    }

    // True while the piece follows a part of the body from frame to frame.
    function place(piece, context) {
      if (!context || !piece.payload || !piece.ready) return hide(piece);
      const descriptor = descriptors.resolveAccessoryDescriptor({
        attachments: piece.attachments,
        itemId: piece.payload.id,
        file: context.file,
      });
      if (!isObject(descriptor) || descriptor.visibility === "hidden") return hide(piece);
      // What he wears on his back is always behind him; a hat only when the file says so.
      const behind = piece.slot === "back" || (piece.slot === "head" && descriptor.behindPet === true);
      if (piece.behind !== behind) {
        piece.behind = behind;
        piece.el.style.zIndex = behind ? "-1" : "";
      }
      const follow = descriptor.followTarget;
      const target = isObject(follow) && isObject(follow.frame) && SAFE_TARGET.test(follow.id || "") && context.svgDoc
        ? context.svgDoc.getElementById(follow.id)
        : null;
      if (target && typeof target.getCTM === "function") {
        // A body scaled to nothing has no layout: the piece goes with him
        // rather than falling back to its full-size static place.
        apply(piece, followLayout(piece, context, target, follow));
        return true;
      }
      apply(piece, staticLayout(piece, context, descriptor.staticFrame));
      return false;
    }

    function followLayout(piece, context, target, follow) {
      let matrix = null;
      try {
        matrix = target.getCTM();
      } catch {}
      if (!matrix) return null;
      return layout.computeDynamicAccessoryLayout({
        mediaOffset: { x: context.mediaBox.x, y: context.mediaBox.y },
        matrix,
        frame: piece.slot === "eyes" ? followGaze(target, follow.frame) : follow.frame,
        accessory: piece.payload,
        normalizeReflection: follow.normalizeReflection,
        stageSize: context.stageSize,
      });
    }

    // For a file without the part to follow: where the frame sits in the
    // SVG's viewBox, as the pet does.
    function staticLayout(piece, context, frame) {
      const svgRoot = context.svgDoc && context.svgDoc.documentElement;
      const box = svgRoot && svgRoot.viewBox && svgRoot.viewBox.baseVal;
      if (!frame || !box || !(box.width > 0 && box.height > 0)) return null;
      return layout.computeStaticAccessoryLayout({
        mediaBox: context.mediaBox,
        viewBox: { x: box.x, y: box.y, width: box.width, height: box.height },
        frame,
        accessory: piece.payload,
        stageSize: context.stageSize,
      });
    }

    // The frame the glasses sit in, moved by where his eyes look right now.
    function followGaze(target, frame) {
      if (!gaze) return frame;
      try {
        const svgDoc = target.ownerDocument;
        if (!eyesByDocument.has(svgDoc)) eyesByDocument.set(svgDoc, gaze.findEyes(svgDoc));
        const eyes = eyesByDocument.get(svgDoc);
        if (!eyes) return frame;
        const offset = gaze.gazeOffset(eyes, frame, {
          bodyMatrix: target.getCTM(),
          leftMatrix: eyes.left.element.getCTM(),
          rightMatrix: eyes.right.element.getCTM(),
        });
        return { ...frame, cx: frame.cx + offset.x, baseY: frame.baseY + offset.y };
      } catch {
        return frame;
      }
    }

    function apply(piece, next) {
      if (!next) {
        hide(piece);
        return;
      }
      if (!layout.layoutsEqual(piece.last, next)) {
        const { a, b, c, d, e, f } = next.matrix;
        piece.el.style.width = `${next.width}px`;
        piece.el.style.height = `${next.height}px`;
        piece.el.style.transform = `matrix(${a}, ${b}, ${c}, ${d}, ${e}, ${f})`;
        piece.last = next;
      }
      piece.el.style.display = "block";
      piece.el.style.visibility = "visible";
    }

    function hide(piece) {
      piece.last = null;
      piece.el.style.display = "none";
      piece.el.style.visibility = "hidden";
      return false;
    }

    // ---- pieces ----

    function settle(piece) {
      if (piece.timer !== null) clearTimeout(piece.timer);
      piece.timer = null;
      const waiters = piece.waiters;
      piece.waiters = [];
      for (const resolve of waiters) resolve();
    }

    function loading(piece) {
      return piece.timer !== null ? new Promise((resolve) => piece.waiters.push(resolve)) : null;
    }

    function takeOff(piece) {
      piece.payload = null;
      piece.attachments = null;
      piece.url = null;
      piece.token = null;
      piece.ready = false;
      piece.el.onload = null;
      piece.el.onerror = null;
      piece.el.removeAttribute("src");
      hide(piece);
      settle(piece);
    }

    function load(piece, url) {
      const token = {};
      settle(piece);
      piece.url = url;
      piece.token = token;
      piece.ready = false;
      hide(piece);
      piece.el.onload = () => {
        if (piece.token !== token || disposed) return;
        piece.ready = true;
        settle(piece);
        wake();
      };
      // A piece this version does not have: he comes without it.
      piece.el.onerror = () => {
        if (piece.token !== token) return;
        piece.ready = false;
        settle(piece);
      };
      // A late load still dresses him; only the wait ends here.
      piece.timer = setTimeout(() => {
        piece.timer = null;
        if (piece.token === token) settle(piece);
      }, LOAD_TIMEOUT_MS);
      piece.el.src = url;
    }

    function setTint(tint) {
      bodyFilter = tintFilter(tint);
      for (const el of bodyLayer.querySelectorAll("object")) el.style.filter = bodyFilter;
    }

    function wear(slots) {
      if (disposed) return;
      setTint(isObject(slots) ? slots.tint : null);
      for (const slot of SLOTS) {
        const piece = pieces[slot];
        const entry = isObject(slots) ? slots[slot] : null;
        const payload = isObject(entry) && isObject(entry.payload) ? entry.payload : null;
        const url = payload && payload.id !== "none" && typeof payload.assetUrl === "string" && payload.assetUrl
          ? payload.assetUrl
          : null;
        if (!url) {
          takeOff(piece);
          continue;
        }
        piece.payload = payload;
        piece.attachments = isObject(entry.attachments) ? entry.attachments : null;
        if (piece.url !== url) load(piece, url);
      }
      placeAll();
      wake();
    }

    // ---- the body ----

    function release(el) {
      el.onload = null;
      el.onerror = null;
      try {
        el.data = "";
      } catch {}
      el.remove();
    }

    function finish(request) {
      if (request.timer !== null) clearTimeout(request.timer);
      request.timer = null;
      if (pending === request) pending = null;
      request.resolve();
    }

    function drop(request) {
      release(request.el);
      finish(request);
    }

    function applyStageTransform() {
      const parts = [];
      if (rotation) parts.push(`rotate(${rotation}deg)`);
      if (facingLeft) parts.push("scaleX(-1)");
      stage.style.transform = parts.join(" ");
    }

    function swap(request) {
      for (const el of [...bodyLayer.querySelectorAll("object")]) {
        if (el !== request.el) release(el);
      }
      request.el.style.opacity = "";
      current = { el: request.el, file: request.file, rect: request.rect };
      facingLeft = request.mirror;
      applyStageTransform();
      // The clothes move in the same frame as the body.
      placeAll();
      wake();
      finish(request);
    }

    // Swaps once the document is there and no piece is still on its way.
    async function commit(request, retries = DOCUMENT_RETRIES) {
      if (pending !== request) return;
      if (!documentOf(request.el)) {
        if (retries <= 0) {
          drop(request);
          return;
        }
        setTimeout(() => commit(request, retries - 1), DOCUMENT_RETRY_MS);
        return;
      }
      await Promise.all(SLOTS.map((slot) => loading(pieces[slot])).filter(Boolean));
      if (pending === request) swap(request);
    }

    function show({ url, file, rect, mirror } = {}) {
      if (disposed) return Promise.resolve();
      if (pending) drop(pending);
      const box = isObject(rect) && ["left", "top", "width", "height"].every((key) => Number.isFinite(rect[key]))
        && rect.width > 0 && rect.height > 0
        ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
        : null;
      if (typeof url !== "string" || !url || typeof file !== "string" || !box) return Promise.resolve();
      return new Promise((resolve) => {
        const el = doc.createElement("object");
        el.type = "image/svg+xml";
        Object.assign(el.style, {
          position: "absolute",
          left: `${box.left * 100}%`,
          top: `${box.top * 100}%`,
          width: `${box.width * 100}%`,
          height: `${box.height * 100}%`,
          opacity: "0",
          pointerEvents: "none",
          filter: bodyFilter,
        });
        const request = { el, file, rect: box, mirror: mirror === true, resolve, timer: null };
        pending = request;
        el.onload = () => commit(request);
        el.onerror = () => {
          if (pending === request) drop(request);
        };
        request.timer = setTimeout(() => {
          request.timer = null;
          if (pending !== request) return;
          if (documentOf(el)) swap(request);
          else drop(request);
        }, LOAD_TIMEOUT_MS);
        // A fresh document every time: one-shot animations start over.
        el.data = `${url}${url.includes("?") ? "&" : "?"}_t=${Date.now()}`;
        bodyLayer.appendChild(el);
      });
    }

    function setRotation(degrees) {
      if (disposed || !Number.isFinite(degrees)) return;
      rotation = degrees % 360;
      applyStageTransform();
    }

    function onResize() {
      placeAll();
      wake();
    }
    view.addEventListener("resize", onResize);

    function dispose() {
      if (disposed) return;
      disposed = true;
      view.removeEventListener("resize", onResize);
      if (pending) drop(pending);
      for (const slot of SLOTS) takeOff(pieces[slot]);
      for (const el of [...bodyLayer.querySelectorAll("object")]) release(el);
      current = null;
      stage.remove();
    }

    return { show, wear, setRotation, dispose };
  }

  return { SLOTS, createDressedSprite };
});
