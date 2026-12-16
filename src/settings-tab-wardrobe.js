"use strict";

// Settings → Wardrobe: dress Clawd, see it at once (here and on the desktop),
// save looks and see what is still to be earned. All choices go through the
// setPetLook command, one commit per look (src/pet-wardrobe.js).

(function initSettingsTabWardrobe(root) {
  const THEME_ID = "clawd";
  const PET_IMAGE = "../assets/svg/clawd-static-base.svg";
  const PET_BOX = { x: 0, y: 0, width: 15, height: 16 };
  const PIECE_DIR = "../assets/accessories/";
  // Painted back to front, like the pet window.
  const PAINT_ORDER = ["back", "pet", "neck", "eyes", "head", "mouth"];
  const WARDROBE_KEYS = new Set([
    "petAccessory", "petMouthAccessory", "petTint", "petWearables", "petOutfits", "petWardrobeEarned",
  ]);
  // Only these change what the rest of the page says. Anything else (his
  // position while he walks, say) must not rebuild it under the user's hands.
  const REBUILD_KEYS = ["theme", "lang", "companionEnabled", "companionMemory"];
  const SLOT_LABELS = {
    head: "wardrobeSlotHead",
    eyes: "wardrobeSlotEyes",
    neck: "wardrobeSlotNeck",
    back: "wardrobeSlotBack",
    mouth: "wardrobeSlotMouth",
    tint: "wardrobeSlotTint",
  };
  const UNLOCK_LABELS = {
    days: "wardrobeUnlockDays",
    tasks: "wardrobeUnlockTasks",
    pets: "wardrobeUnlockPets",
    throws: "wardrobeUnlockThrows",
    gifts: "wardrobeUnlockGifts",
  };
  // How likely each slot is filled when he dresses himself.
  const SURPRISE_CHANCE = { head: 0.8, eyes: 0.6, neck: 0.65, back: 0.4, mouth: 0.1, tint: 0.2 };

  let state = null;
  let helpers = null;
  let ops = null;
  let catalog = null;
  let memories = null;
  let activeSlot = "head";
  let mounted = null;

  const t = (key) => helpers.t(key);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const entryOf = (map) => (map && typeof map === "object" && !Array.isArray(map) ? map[THEME_ID] : undefined);

  function readLook() {
    const snapshot = state.snapshot || {};
    const look = {};
    const put = (slot, id) => { if (typeof id === "string" && id !== "none" && findPiece(slot, id)) look[slot] = id; };
    put("head", entryOf(snapshot.petAccessory));
    put("mouth", entryOf(snapshot.petMouthAccessory));
    put("tint", entryOf(snapshot.petTint));
    const worn = entryOf(snapshot.petWearables) || {};
    for (const slot of ["eyes", "neck", "back"]) put(slot, worn[slot]);
    return look;
  }

  const readOutfits = () => entryOf(state.snapshot && state.snapshot.petOutfits) || [];

  function findPiece(slot, id) {
    if (!catalog) return null;
    return slot === "tint"
      ? catalog.tints.find((entry) => entry.id === id) || null
      : catalog.pieces.find((entry) => entry.slot === slot && entry.id === id) || null;
  }

  const piecesOf = (slot) => (slot === "tint" ? catalog.tints : catalog.pieces.filter((entry) => entry.slot === slot));

  function isLocked(piece) {
    const earned = (state.snapshot && state.snapshot.petWardrobeEarned) || [];
    return !!piece.unlock && !earned.includes(piece.id);
  }

  // ---- the doll: Clawd in a resting pose, drawn in body units ----

  // A square that holds his body and everything the look adds to it.
  function frameFor(looks) {
    let left = -0.5;
    let right = 15.5;
    let top = 3;
    let bottom = 16;
    for (const look of looks) {
      for (const [slot, id] of Object.entries(look)) {
        const piece = slot === "tint" ? null : findPiece(slot, id);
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

  function buildDoll(className) {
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
      show(look, frame = frameFor([look])) {
        for (const layer of PAINT_ORDER) {
          const img = images.get(layer);
          if (layer === "pet") {
            const tint = look.tint && findPiece("tint", look.tint);
            img.style.filter = tint ? tint.filter : "";
            place(img, PET_BOX, frame);
            continue;
          }
          const piece = look[layer] && findPiece(layer, look[layer]);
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

  // ---- commands ----

  async function run(command, payload) {
    try {
      const result = await window.settingsAPI.command(command, { themeId: THEME_ID, ...payload });
      if (result && result.status === "ok") return true;
      ops.showToast(t("toastSaveFailed") + ((result && result.message) || "unknown error"), { error: true });
    } catch (err) {
      ops.showToast(t("toastSaveFailed") + ((err && err.message) || "unknown error"), { error: true });
    }
    return false;
  }

  // Every slot named, so whatever the new look lacks comes off.
  const wholeLook = (look) => Object.fromEntries(catalog.slots.map((slot) => [slot, look[slot] || "none"]));

  function surpriseLook(random = Math.random) {
    const look = {};
    for (const slot of catalog.slots) {
      const open = piecesOf(slot).filter((piece) => !isLocked(piece));
      if (open.length && random() < (SURPRISE_CHANCE[slot] || 0)) look[slot] = open[Math.floor(random() * open.length)].id;
    }
    // Never nothing at all.
    if (!Object.keys(look).length) look.head = piecesOf("head").find((piece) => !isLocked(piece)).id;
    return look;
  }

  // ---- page ----

  function unlockText(piece) {
    const { kind, level } = piece.unlock;
    const label = t(UNLOCK_LABELS[kind]).replace("{n}", String(level));
    if (!memories) return label;
    return `${label} (${Math.min(level, Math.max(0, Math.floor(Number(memories[kind]) || 0)))}/${level})`;
  }

  function buildTile(slot, piece, page) {
    const id = piece ? piece.id : "none";
    const name = piece ? t(piece.labelKey) : t("accessoryNone");
    const locked = !!piece && isLocked(piece);
    const tile = el("button", "wardrobe-tile");
    tile.type = "button";
    tile.dataset.piece = id;
    tile.setAttribute("data-settings-focus-key", `wardrobe-${slot}-${id}`);
    const doll = buildDoll("wardrobe-tile-doll");
    tile.appendChild(doll.element);
    tile.appendChild(el("span", "wardrobe-tile-name", name));
    const note = el("span", "wardrobe-tile-note", locked ? unlockText(piece) : "");
    tile.appendChild(note);
    const only = piece ? { [slot]: id } : {};
    doll.show(only, frameFor([only]));

    const sync = (look) => {
      const nowLocked = !!piece && isLocked(piece);
      const worn = (look[slot] || "none") === id;
      tile.classList.toggle("worn", worn);
      tile.classList.toggle("locked", nowLocked);
      tile.setAttribute("aria-pressed", String(worn));
      tile.setAttribute("aria-disabled", String(nowLocked && !worn));
      note.textContent = nowLocked ? unlockText(piece) : "";
      tile.setAttribute("aria-label", nowLocked ? `${name}. ${t("wardrobeLocked")} ${unlockText(piece)}` : name);
    };
    const tryOn = () => page.preview({ ...readLook(), [slot]: id });
    tile.addEventListener("mouseenter", tryOn);
    tile.addEventListener("focus", tryOn);
    tile.addEventListener("mouseleave", () => page.preview(null));
    tile.addEventListener("blur", () => page.preview(null));
    tile.addEventListener("click", () => {
      const worn = readLook()[slot] || "none";
      if (piece && isLocked(piece) && worn !== id) {
        ops.showToast(`${name}: ${unlockText(piece)}`);
        return;
      }
      // Clicking what he already wears takes it off.
      void run("setPetLook", { look: { [slot]: worn === id ? "none" : id } });
    });
    return { element: tile, sync };
  }

  function buildPage() {
    const page = { tiles: [], preview: () => {}, sync: () => {}, syncTiles: () => {}, dispose: () => {} };
    const layout = el("div", "wardrobe");
    page.element = layout;

    // Stage: the look he has on, or the one being tried.
    const stage = el("section", "wardrobe-stage");
    const doll = buildDoll("wardrobe-stage-doll");
    const caption = el("p", "wardrobe-caption");
    caption.setAttribute("aria-live", "polite");
    stage.appendChild(doll.element);
    stage.appendChild(caption);
    const actions = el("div", "wardrobe-actions");
    actions.appendChild(helpers.buildButton({
      labelKey: "wardrobeSurprise",
      tone: "accent",
      onClick: () => void run("setPetLook", { look: wholeLook(surpriseLook()) }),
    }));
    actions.appendChild(helpers.buildButton({
      labelKey: "wardrobeUndress",
      onClick: () => void run("setPetLook", { look: wholeLook({}) }),
    }));
    stage.appendChild(actions);

    const form = el("form", "wardrobe-save");
    const input = el("input", "wardrobe-save-name");
    input.type = "text";
    input.maxLength = catalog.maxNameLength;
    input.placeholder = t("wardrobeLookName");
    input.setAttribute("aria-label", t("wardrobeLookName"));
    input.setAttribute("data-settings-focus-key", "wardrobe-look-name");
    form.appendChild(input);
    form.appendChild(helpers.buildButton({ labelKey: "wardrobeSaveLook", type: "submit" }));
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) {
        input.focus();
        return;
      }
      const outfits = readOutfits();
      const replaces = outfits.some((entry) => entry.name.toLocaleLowerCase() === name.toLocaleLowerCase());
      if (!replaces && outfits.length >= catalog.maxOutfits) {
        ops.showToast(t("wardrobeLooksFull").replace("{n}", String(catalog.maxOutfits)), { error: true });
        return;
      }
      if (await run("savePetOutfit", { name })) input.value = "";
    });
    stage.appendChild(form);
    layout.appendChild(stage);

    // Pieces, one category at a time.
    const closet = el("section", "wardrobe-closet");
    function openSlot(slot) {
      activeSlot = slot;
      page.tiles = [buildTile(slot, null, page), ...piecesOf(slot).map((piece) => buildTile(slot, piece, page))];
      tabs.panels.get(slot).replaceChildren(...page.tiles.map((tile) => tile.element));
      page.syncTiles();
    }
    if (!catalog.slots.includes(activeSlot)) activeSlot = "head";
    const tabs = helpers.buildTabs({
      id: "settings-wardrobe",
      ariaLabel: t("sidebarWardrobe"),
      className: "wardrobe-slots",
      buttonClassName: "wardrobe-slot",
      value: activeSlot,
      options: catalog.slots.map((slot) => ({ value: slot, label: t(SLOT_LABELS[slot]) })),
      onChange: openSlot,
    });
    closet.appendChild(tabs.element);
    for (const panel of tabs.panels.values()) {
      panel.classList.add("wardrobe-grid");
      closet.appendChild(panel);
    }

    const looksTitle = el("h2", "wardrobe-looks-title", t("wardrobeLooks"));
    const looks = el("div", "wardrobe-looks");
    closet.appendChild(looksTitle);
    closet.appendChild(looks);
    layout.appendChild(closet);

    function drawLooks() {
      const outfits = readOutfits();
      if (!outfits.length) {
        looks.replaceChildren(el("p", "wardrobe-empty", t("wardrobeLooksEmpty")));
        return;
      }
      looks.replaceChildren(...outfits.map((outfit) => {
        const card = el("div", "wardrobe-look");
        const wear = el("button", "wardrobe-look-wear");
        wear.type = "button";
        wear.setAttribute("data-settings-focus-key", `wardrobe-look-${outfit.id}`);
        const mini = buildDoll("wardrobe-look-doll");
        mini.show(outfit.look);
        wear.appendChild(mini.element);
        wear.appendChild(el("span", "wardrobe-tile-name", outfit.name));
        wear.addEventListener("click", () => void run("setPetLook", { look: wholeLook(outfit.look) }));
        wear.addEventListener("mouseenter", () => page.preview(outfit.look));
        wear.addEventListener("mouseleave", () => page.preview(null));
        const remove = el("button", "wardrobe-look-remove", "×");
        remove.type = "button";
        remove.setAttribute("aria-label", t("wardrobeDeleteLook").replace("{name}", () => outfit.name));
        remove.addEventListener("click", () => void run("deletePetOutfit", { id: outfit.id }));
        card.appendChild(wear);
        card.appendChild(remove);
        return card;
      }));
    }

    let shown = "";
    function describe(look) {
      const names = catalog.slots.filter((slot) => look[slot]).map((slot) => t(findPiece(slot, look[slot]).labelKey));
      return names.length ? names.join(" · ") : t("wardrobeNothingOn");
    }
    // Trying a piece on keeps the frame of the real look, so he does not jump
    // around under the cursor.
    page.preview = (look) => {
      const real = readLook();
      const tried = look
        ? Object.fromEntries(Object.entries(look).filter(([slot, id]) => id !== "none" && findPiece(slot, id)))
        : real;
      doll.show(tried, frameFor([real, tried]));
      doll.element.classList.toggle("trying", !!look);
      caption.textContent = describe(tried);
    };
    page.syncTiles = (look = readLook()) => {
      for (const tile of page.tiles) tile.sync(look);
    };
    page.sync = ({ hop = true } = {}) => {
      const look = readLook();
      page.syncTiles(look);
      page.preview(null);
      const now = JSON.stringify(look);
      if (hop && shown && now !== shown) doll.hop();
      shown = now;
      drawLooks();
    };
    page.dispose = () => tabs.dispose();
    openSlot(activeSlot);
    page.sync({ hop: false });
    return page;
  }

  // He is the one with the wardrobe; other themes keep their hats in Theme.
  function buildOtherTheme(parent) {
    const note = el("div", "wardrobe-other");
    note.appendChild(el("p", "", t("wardrobeOtherTheme")));
    note.appendChild(helpers.buildButton({
      labelKey: "wardrobeUseClawd",
      tone: "accent",
      onClick: () => void run("setThemeSelection", {}),
    }));
    parent.appendChild(note);
  }

  const isCounting = () => !!state.snapshot
    && state.snapshot.companionEnabled === true && state.snapshot.companionMemory !== false;

  function mount(host) {
    mounted = buildPage();
    host.replaceChildren(mounted.element);
    if (!isCounting()) host.appendChild(el("p", "wardrobe-hint", t("wardrobeNeedsAlive")));
  }

  async function load(host) {
    const api = window.settingsAPI || {};
    try {
      if (!catalog) catalog = await api.getWardrobe();
    } catch (err) {
      if (document.body.contains(host)) host.replaceChildren(el("p", "wardrobe-empty", String((err && err.message) || err)));
      return;
    }
    if (!document.body.contains(host)) return;
    mount(host);
    const mood = typeof api.getCompanionMood === "function" ? await api.getCompanionMood().catch(() => null) : null;
    if (mood && mood.status === "ok") applyCompanionMood(mood.snapshot);
  }

  // The counts behind "43 of 100": pulled once, then pushed while Settings is
  // open (settings-renderer routes settings:companion-mood-changed here).
  function applyCompanionMood(snapshot) {
    if (!snapshot || !snapshot.memories) return false;
    memories = snapshot.memories;
    if (!mounted || !document.body.contains(mounted.element)) return false;
    mounted.syncTiles();
    return true;
  }

  function unmount() {
    if (mounted) mounted.dispose();
    mounted = null;
  }

  function render(parent) {
    unmount();
    parent.appendChild(el("h1", "", t("sidebarWardrobe")));
    parent.appendChild(el("p", "subtitle", t("wardrobeSubtitle")));
    if (!state.snapshot || state.snapshot.theme !== THEME_ID) {
      buildOtherTheme(parent);
      return;
    }
    const host = el("div", "wardrobe-host");
    parent.appendChild(host);
    void load(host);
  }

  function patchInPlace(changes) {
    const keys = Object.keys(changes || {});
    if (!mounted || !document.body.contains(mounted.element)) return false;
    if (!keys.length || REBUILD_KEYS.some((key) => keys.includes(key))) return false;
    if (keys.some((key) => WARDROBE_KEYS.has(key))) mounted.sync();
    return true;
  }

  function init(core) {
    state = core.state;
    helpers = core.helpers;
    ops = core.ops;
    core.tabs.wardrobe = { render, patchInPlace, applyCompanionMood, onExit: unmount };
  }

  root.ClawdSettingsTabWardrobe = { init };
})(globalThis);
