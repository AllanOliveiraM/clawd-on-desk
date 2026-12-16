// Glasses stay on his eyes, and his eyes wander: they follow the cursor and
// look around inside most animations, up to three body units off the middle of
// his face. The eyes slot therefore follows the body like every other piece
// and is then moved by what the eyes do on top of it.
//
// Nearly every Clawd sprite draws the same pair of eyes (1 x 2, six units
// apart, around y 9 in body units) and moves a group around it. The middle
// between the two is enough: a blink or a squint leaves it where it is.
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.petAccessoryGaze = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const LEFT_X = 4.5;
  const APART = 6;
  const EYE_Y = 9;
  const NEAR = { x: 1.1, y: 2.1 };
  // From the line a hat rests on (the attachment frame's baseY) to the eyes.
  const BELOW_BASE = 2.5;
  // The eyes move this far inside the lenses before the glasses come along.
  const SLACK = { x: 0.5, y: 0.25 };
  const MAX = { x: 3, y: 3.5 };

  function readEye(rect) {
    const [x, y, width, height] = ["x", "y", "width", "height"].map((name) => Number(rect.getAttribute(name)));
    if (!(width >= 0.8 && width <= 1.6 && height >= 1.5 && height <= 2.6)) return null;
    const center = { x: x + width / 2, y: y + height / 2 };
    return Math.abs(center.y - EYE_Y) <= NEAR.y ? { element: rect, center } : null;
  }

  // { left, right }: the first two eyes drawn as a pair, or null.
  function findEyes(doc) {
    if (!doc || typeof doc.querySelectorAll !== "function") return null;
    const eyes = [...doc.querySelectorAll("rect")].map(readEye).filter(Boolean);
    for (const left of eyes) {
      if (Math.abs(left.center.x - LEFT_X) > NEAR.x) continue;
      const right = eyes.find(({ center }) => (
        Math.abs(center.x - left.center.x - APART) < 0.3 && Math.abs(center.y - left.center.y) < 0.3
      ));
      if (right) return { left, right };
    }
    return null;
  }

  function ease(value, slack, max) {
    const moved = Math.min(max, Math.abs(value) - slack);
    return moved > 0 ? Math.sign(value) * moved : 0;
  }

  // How far the glasses move from `frame`, in its own units. `bodyMatrix`,
  // `leftMatrix` and `rightMatrix` are CTMs of the same document.
  function gazeOffset(eyes, frame, { bodyMatrix, leftMatrix, rightMatrix }) {
    const none = { x: 0, y: 0 };
    if (!eyes || !frame || ![bodyMatrix, leftMatrix, rightMatrix].every(Boolean)) return none;
    const { a, b, c, d, e, f } = bodyMatrix;
    const det = a * d - b * c;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return none;
    const onBody = (matrix, { x, y }) => {
      const px = matrix.a * x + matrix.c * y + matrix.e - e;
      const py = matrix.b * x + matrix.d * y + matrix.f - f;
      return { x: (d * px - c * py) / det, y: (a * py - b * px) / det };
    };
    const left = onBody(leftMatrix, eyes.left.center);
    const right = onBody(rightMatrix, eyes.right.center);
    const x = (left.x + right.x) / 2 - frame.cx;
    const y = (left.y + right.y) / 2 - frame.baseY - BELOW_BASE;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return none;
    return { x: ease(x, SLACK.x, MAX.x), y: ease(y, SLACK.y, MAX.y) };
  }

  return { BELOW_BASE, findEyes, gazeOffset };
});
