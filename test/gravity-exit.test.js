"use strict";

// Clawd Amigos phase C (throw between PCs): src/gravity.js tells about a
// throw that will hit a side wall (onThrow), and asks at the wall whether he
// leaves the screen there (onWallExit). Without both options nothing changes:
// test/gravity.test.js runs unedited.
const test = require("node:test");
const assert = require("node:assert");
const initGravity = require("../src/gravity");
const { registerPetInteractionIpc } = require("../src/pet-interaction-ipc");

const WORK_AREA = { x: 0, y: 0, width: 1920, height: 1032 };
const BOTTOM_MARGIN = 10;
const PET = 200;
const FLOOR_Y = WORK_AREA.height - PET + BOTTOM_MARGIN;
const SIDE = Math.round(PET * 0.25);
const MIN_X = WORK_AREA.x - SIDE;
const MAX_X = WORK_AREA.x + WORK_AREA.width - PET + SIDE;

// Same fake window context as test/gravity.test.js.
function makeCtx(y, x = 500) {
  let current = { x, y, width: PET, height: PET };
  const ctx = {
    win: { isDestroyed: () => false },
    dragLocked: false,
    miniTransitioning: false,
    miniMode: false,
    getMiniMode: () => ctx.miniMode,
    getPetWindowBounds: () => ({ ...current }),
    applyPetWindowBounds: (b) => {
      ctx.applied.push({ ...b, t: Date.now() });
      current = { ...b };
    },
    cursor: { x, y },
    moveTo: (nx, ny) => {
      current = { ...current, x: nx, y: ny };
      ctx.cursor = { x: nx, y: ny };
    },
    getEffectiveCurrentPixelSize: () => ({ width: PET, height: PET }),
    getNearestWorkArea: () => WORK_AREA,
    clampToScreenVisual: (cx, cy, w, h, opts) => {
      const wa = opts.workArea;
      const side = Math.round(w * 0.25);
      return {
        x: Math.max(wa.x - side, Math.min(cx, wa.x + wa.width - w + side)),
        y: Math.max(wa.y, Math.min(cy, wa.y + wa.height - h + BOTTOM_MARGIN)),
      };
    },
    syncHitWin: () => {},
    repositionAnchoredSurfaces: () => {},
    releaseReconcileProtection: () => {},
    applied: [],
    rotations: [],
  };
  return ctx;
}

// On a fake clock (setTimeout and Date mocked, once per test), so frames are exact.
const clocked = new WeakSet();
function makeGravity(t, ctx, options = {}) {
  if (!clocked.has(t)) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    clocked.add(t);
  }
  return initGravity(ctx, {
    enabled: true,
    now: () => Date.now(),
    getCursorPoint: () => ctx.cursor,
    setRotation: (degrees) => ctx.rotations.push(degrees),
    ...options,
  });
}

function drag(t, ctx, gravity, dx, dy, steps = 6) {
  gravity.beginDrag();
  let { x, y } = ctx.getPetWindowBounds();
  for (let i = 0; i < steps; i++) {
    x += dx;
    y += dy;
    ctx.moveTo(x, y);
    gravity.recordDragSample();
    t.mock.timers.tick(16);
  }
}

// Releases and runs the frames until the end (10 s at most).
function releaseAndEnd(t, gravity) {
  const ends = [];
  const started = gravity.release((landed, info) => ends.push({ landed, info }), true);
  for (let ms = 0; started && !ends.length && ms < 10000; ms += 16) t.mock.timers.tick(16);
  return { started, ends };
}

// The frames of the next `ms`, one at a time.
function run(t, ms) {
  for (let spent = 0; spent < ms; spent += 16) t.mock.timers.tick(16);
}

const lastOf = (list) => list[list.length - 1];

test("a throw that will hit a side wall is told once, at the release, with the side, its speed and when", (t) => {
  const ctx = makeCtx(300, MAX_X - 900);
  const throws = [];
  const walls = [];
  const gravity = makeGravity(t, ctx, {
    onThrow: (info) => throws.push({ ...info, at: { ...info.at }, applied: ctx.applied.length }),
    onWallExit: (info) => { walls.push({ ...info, t: Date.now() }); return false; },
  });
  drag(t, ctx, gravity, 40, -10);
  const releasedAt = Date.now();
  const { ends } = releaseAndEnd(t, gravity);
  assert.strictEqual(throws.length, 1, "told once");
  const [told] = throws;
  assert.strictEqual(told.applied, 0, "at the release, before the first frame");
  assert.strictEqual(told.side, "right");
  assert.ok(told.speed >= 2000 && told.speed <= 3200, `the sideways speed (${told.speed})`);
  assert.ok(walls.length >= 1, "it did reach the wall");
  const actualMs = walls[0].t - releasedAt;
  assert.ok(Math.abs(told.etaMs - actualMs) <= 32, `eta ${told.etaMs} ms, the wall came after ${actualMs} ms`);
  // Where the window will be at the wall: its edge and height there.
  assert.strictEqual(told.at.x, MAX_X);
  assert.deepStrictEqual([told.at.width, told.at.height], [PET, PET]);
  assert.ok(told.at.y >= 0 && told.at.y < FLOOR_Y);
  assert.deepStrictEqual(ends.map((e) => e.landed), [true], "with no exit it bounces and lands as always");
});

test("no throw call for a plain fall, a throw straight up or a weak one that lands first", (t) => {
  const throws = [];
  const onThrow = (info) => throws.push(info);
  const onWallExit = () => true;

  const fall = makeCtx(100);
  const fallGravity = makeGravity(t, fall, { onThrow, onWallExit });
  assert.strictEqual(fallGravity.startFall(), true);
  run(t, 2000);
  assert.strictEqual(fall.applied.at(-1).y, FLOOR_Y);

  const up = makeCtx(600, 900);
  const upGravity = makeGravity(t, up, { onThrow, onWallExit });
  drag(t, up, upGravity, 0, -40);
  assert.deepStrictEqual(releaseAndEnd(t, upGravity).ends.map((e) => e.landed), [true]);

  // ~1000 px/s sideways from the middle of the screen: it lands long before a wall.
  const weak = makeCtx(FLOOR_Y - 60, 700);
  const weakGravity = makeGravity(t, weak, { onThrow, onWallExit });
  drag(t, weak, weakGravity, 16, 0);
  const weakEnd = releaseAndEnd(t, weakGravity);
  assert.deepStrictEqual(weakEnd.ends.map((e) => e.landed), [true]);
  assert.ok(Math.max(...weak.applied.map((b) => b.x)) < MAX_X, "never reached the wall");
  assert.deepStrictEqual(throws, []);
});

test("an exit at the wall ends the flight right there: upright, the same end as a landing with nothing to note", (t) => {
  const ctx = makeCtx(300, MAX_X - 900);
  const walls = [];
  const gravity = makeGravity(t, ctx, {
    onThrow: () => {},
    onWallExit: (info) => {
      walls.push({ ...info, rotations: ctx.rotations.length, falling: gravity.isFalling() });
      return true;
    },
  });
  drag(t, ctx, gravity, 40, -10);
  const { ends } = releaseAndEnd(t, gravity);
  assert.strictEqual(walls.length, 1, "asked once, at the wall");
  const [wall] = walls;
  assert.strictEqual(wall.side, "right");
  assert.ok(wall.vx >= 2000, `the speed it had (${wall.vx})`);
  assert.ok(Number.isFinite(wall.vy));
  assert.ok(wall.y > 0 && wall.y < 1, `the height there, 0 at the top to 1 on the floor (${wall.y})`);
  assert.strictEqual(wall.falling, true, "asked while still in the air");
  assert.ok(ctx.rotations.slice(0, wall.rotations).some((r) => r !== 0), "it was spinning");
  // The fall ends as a landing does, with no landing to react to.
  assert.deepStrictEqual(ends, [{ landed: true, info: null }]);
  assert.strictEqual(gravity.isFalling(), false);
  assert.strictEqual(lastOf(ctx.rotations), 0, "upright");
  const left = lastOf(ctx.applied);
  assert.strictEqual(left.x, MAX_X, "at the wall");
  assert.ok(Math.abs(left.y - wall.y * FLOOR_Y) <= 1, `where he left the screen (${left.y}, height ${wall.y})`);
  assert.ok(left.y < FLOOR_Y - 100, "in the air: the flight ends there, no fall");
  const frames = ctx.applied.length;
  run(t, 3000);
  assert.strictEqual(ctx.applied.length, frames, "no bounce, no frame after");
  assert.ok(!ctx.applied.some((b) => b.x > MAX_X), "never through the wall on this screen");
});

test("a wall that says no bounces exactly as without the option, also on the way back", (t) => {
  const throwWith = (options) => {
    const ctx = makeCtx(300, MAX_X - 900);
    const gravity = makeGravity(t, ctx, options);
    drag(t, ctx, gravity, 40, -10);
    const result = releaseAndEnd(t, gravity);
    run(t, 500);
    return { ctx, result };
  };
  const asked = [];
  const plain = throwWith({});
  const refused = throwWith({ onThrow: () => {}, onWallExit: (info) => { asked.push(info.side); return false; } });
  const strip = (ctx) => ctx.applied.map(({ x, y }) => [x, y]);
  assert.deepStrictEqual(strip(refused.ctx), strip(plain.ctx));
  assert.deepStrictEqual(refused.ctx.rotations, plain.ctx.rotations);
  assert.deepStrictEqual(refused.result.ends, plain.result.ends);
  assert.deepStrictEqual(asked, ["right"]);
});

test("a callback that throws changes nothing", (t) => {
  const ctx = makeCtx(300, MAX_X - 900);
  const gravity = makeGravity(t, ctx, {
    onThrow: () => { throw new Error("boom"); },
    onWallExit: () => { throw new Error("boom"); },
  });
  const warn = t.mock.method(console, "warn", () => {});
  drag(t, ctx, gravity, 40, -10);
  const { ends } = releaseAndEnd(t, gravity);
  assert.deepStrictEqual(ends.map((e) => e.landed), [true], "bounced and landed");
  assert.ok(warn.mock.callCount() >= 2);
});

test("a forced throw (startFall with a velocity) is told and can leave too", (t) => {
  const ctx = makeCtx(400, 1000);
  const throws = [];
  const gravity = makeGravity(t, ctx, {
    onThrow: (info) => throws.push(info),
    onWallExit: () => true,
  });
  const ends = [];
  assert.strictEqual(gravity.startFall((landed, info) => ends.push([landed, info]), { x: 2600, y: -700 }), true);
  assert.deepStrictEqual(throws.map((info) => [info.side, info.speed]), [["right", 2600]]);
  run(t, 2000);
  assert.deepStrictEqual(ends, [[true, null]]);
  assert.strictEqual(lastOf(ctx.applied).x, MAX_X);
});

test("a throw to the left reports the left wall", (t) => {
  const ctx = makeCtx(300, MIN_X + 900);
  const throws = [];
  const walls = [];
  const gravity = makeGravity(t, ctx, {
    onThrow: (info) => throws.push(info.side),
    onWallExit: (info) => { walls.push(info.side); return true; },
  });
  drag(t, ctx, gravity, -40, -10);
  releaseAndEnd(t, gravity);
  assert.deepStrictEqual([throws, walls], [["left"], ["left"]]);
  assert.strictEqual(lastOf(ctx.applied).x, MIN_X);
});

test("each flight has its own id: its throw and its wall share it, the next flight gets another", (t) => {
  const ctx = makeCtx(300, MAX_X - 900);
  const seen = [];
  const gravity = makeGravity(t, ctx, {
    onThrow: (info) => seen.push(["throw", info.flight]),
    onWallExit: (info) => { seen.push(["wall", info.flight]); return false; },
  });
  drag(t, ctx, gravity, 40, -10);
  releaseAndEnd(t, gravity);
  ctx.moveTo(MAX_X - 900, 300);
  drag(t, ctx, gravity, 40, -10);
  releaseAndEnd(t, gravity);
  const [first, , second] = seen;
  assert.deepStrictEqual(seen.map(([kind]) => kind), ["throw", "wall", "throw", "wall"]);
  assert.ok(Number.isSafeInteger(first[1]) && first[1] > 0);
  assert.deepStrictEqual(seen[1], ["wall", first[1]], "the wall of the flight that asked");
  assert.notStrictEqual(second[1], first[1], "a new flight, a new id");
  assert.deepStrictEqual(seen[3], ["wall", second[1]]);
});

test("a flight that told its throw and did not leave says so when it ends: caught, replaced, landed", (t) => {
  const ends = [];
  const throws = [];
  const options = (exit = false) => ({
    onThrow: (info) => throws.push(info.flight),
    onWallExit: () => exit,
    onThrowEnd: (info) => ends.push(info.flight),
  });

  // Caught mid-air by a new press, before the wall.
  const caught = makeCtx(300, MAX_X - 900);
  const caughtGravity = makeGravity(t, caught, options());
  drag(t, caught, caughtGravity, 40, -10);
  caughtGravity.release(() => {}, true);
  run(t, 100);
  assert.deepStrictEqual(ends, [], "still in the air");
  caughtGravity.beginDrag();
  assert.deepStrictEqual(ends, [throws[0]], "the catch ends it at once");

  // Thrown again while still flying: the old flight ends before the new one is told.
  const order = [];
  const again = makeCtx(300, MAX_X - 900);
  const againGravity = makeGravity(t, again, {
    onThrow: (info) => order.push(["throw", info.flight]),
    onWallExit: () => false,
    onThrowEnd: (info) => order.push(["end", info.flight]),
  });
  assert.strictEqual(againGravity.startFall(undefined, { x: 2600, y: -700 }), true);
  run(t, 50);
  assert.strictEqual(againGravity.startFall(undefined, { x: 2600, y: -900 }), true);
  assert.deepStrictEqual(order.map(([kind]) => kind), ["throw", "end", "throw"]);
  assert.strictEqual(order[1][1], order[0][1]);
  assert.notStrictEqual(order[2][1], order[0][1]);

  // Bounced off the wall (no exit), then landed.
  const bounced = makeCtx(300, MAX_X - 900);
  const bouncedGravity = makeGravity(t, bounced, options(false));
  drag(t, bounced, bouncedGravity, 40, -10);
  const before = ends.length;
  assert.deepStrictEqual(releaseAndEnd(t, bouncedGravity).ends.map((e) => e.landed), [true]);
  assert.deepStrictEqual(ends.slice(before), [throws.at(-1)]);

  // Left through the wall: nothing more to say. A drop that never asked: nothing either.
  const left = makeCtx(300, MAX_X - 900);
  const leftGravity = makeGravity(t, left, options(true));
  drag(t, left, leftGravity, 40, -10);
  const count = ends.length;
  releaseAndEnd(t, leftGravity);
  const fall = makeCtx(100);
  const fallGravity = makeGravity(t, fall, options(true));
  fallGravity.startFall();
  fallGravity.beginDrag();
  assert.strictEqual(ends.length, count);
});

// ── the pet window's side: the drag pose ends as after a landing ──

function ipcFor(gravity, ctx) {
  const handlers = new Map();
  const calls = [];
  const record = (name) => (...args) => { calls.push([name, ...args]); };
  const ipcMain = {
    on: (channel, listener) => handlers.set(channel, listener),
    removeListener: () => {},
    handle: (channel, listener) => handlers.set(channel, listener),
    removeHandler: () => {},
  };
  const landings = [];
  registerPetInteractionIpc({
    ipcMain,
    showContextMenu: record("showContextMenu"),
    moveWindowForDrag: record("moveWindowForDrag"),
    setIdlePaused: record("setIdlePaused"),
    isMiniTransitioning: () => false,
    getCurrentState: () => "idle",
    getCurrentSvg: () => "clawd-idle.svg",
    sendToRenderer: record("sendToRenderer"),
    recoverVisiblePetAfterRendererLoad: record("recover"),
    setDragLocked: (value) => { ctx.dragLocked = !!value; },
    setMouseOverPet: record("setMouseOverPet"),
    cancelRoam: record("cancelRoam"),
    beginDragSnapshot: record("beginDragSnapshot"),
    clearDragSnapshot: record("clearDragSnapshot"),
    syncHitWin: record("syncHitWin"),
    isMiniMode: () => false,
    checkMiniModeSnap: record("checkMiniModeSnap"),
    getDisableMiniMode: () => true,
    hasPetWindow: () => true,
    getPetWindowBounds: () => ctx.getPetWindowBounds(),
    getCurrentPixelSize: () => ({ width: PET, height: PET }),
    getEffectiveCurrentPixelSize: () => ({ width: PET, height: PET }),
    computeDragEndBounds: () => null,
    applyPetWindowBounds: (b) => ctx.applyPetWindowBounds(b),
    flushRuntimeStateToPrefs: record("flushRuntimeStateToPrefs"),
    reassertWinTopmost: record("reassertWinTopmost"),
    scheduleHwndRecovery: record("scheduleHwndRecovery"),
    repositionFloatingBubbles: record("repositionFloatingBubbles"),
    exitMiniMode: record("exitMiniMode"),
    getFocusableLocalHudSessionIds: () => [],
    focusLog: () => {},
    showDashboard: () => {},
    focusSession: () => {},
    revealSessionHud: () => {},
    setLowPowerIdlePaused: () => {},
    refreshLowPowerVisual: () => {},
    statPath: async () => null,
    openTerminalAt: async () => null,
    startGravityFall: (onEnd, intentional) => gravity.release(onEnd, intentional),
    beginGravityDrag: () => gravity.beginDrag(),
    recordGravityDragSample: () => gravity.recordDragSample(),
    endGravityPress: () => gravity.endPress(),
    isGravityFalling: () => gravity.isFalling(),
    setGravityFallEndHandler: (handler) => gravity.setFallEndHandler(handler),
    noteCompanionLanding: (landing) => landings.push(landing),
    isCompanionEnabled: () => true,
    isMacPlatform: false,
  });
  const send = (channel, ...args) => handlers.get(channel)({ sender: "hit" }, ...args);
  return { send, calls, landings };
}

test("the pet window: the drag pose ends as after a landing, with no squash and no landing noted", (t) => {
  for (const exit of [false, true]) {
    const ctx = makeCtx(300, MAX_X - 900);
    const gravity = makeGravity(t, ctx, { onThrow: () => {}, onWallExit: () => exit });
    const ipc = ipcFor(gravity, ctx);
    ipc.send("drag-lock", true, "mouse", 1);
    let { x, y } = ctx.getPetWindowBounds();
    for (let i = 0; i < 6; i++) {
      x += 40;
      y -= 10;
      ctx.moveTo(x, y);
      ipc.send("drag-move"); // records the cursor for the throw
      t.mock.timers.tick(16);
    }
    ipc.send("drag-lock", false, undefined, 1);
    ipc.send("drag-end", true);
    ipc.send("end-drag-reaction");
    assert.strictEqual(gravity.isFalling(), true, "thrown");
    const poseEnds = () => ipc.calls.filter((c) => c[0] === "sendToRenderer" && c[1] === "end-drag-reaction").length;
    assert.strictEqual(poseEnds(), 0, "the drag pose holds while he flies");
    run(t, 10000);
    assert.strictEqual(gravity.isFalling(), false);
    assert.strictEqual(poseEnds(), 1, `the drag pose ends (exit ${exit})`);
    const flushes = ipc.calls.filter((c) => c[0] === "flushRuntimeStateToPrefs").length;
    assert.ok(flushes >= 1, "his spot is saved, as after a landing");
    const squash = ipc.calls.filter((c) => c[0] === "sendToRenderer" && c[1] === "gravity-landed");
    if (exit) {
      assert.deepStrictEqual(squash, [], "no landing squash");
      assert.deepStrictEqual(ipc.landings, [], "noteLanding is not called");
    } else {
      assert.strictEqual(squash.length, 1);
      assert.strictEqual(ipc.landings.length, 1);
    }
  }
});
