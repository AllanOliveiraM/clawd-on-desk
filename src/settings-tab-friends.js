"use strict";

// Settings → Friends (Clawd Amigos): turn the network on, name your Clawd,
// answer and send invitations, wave at friends, visit them and play ball
// with them, see how good friends they are, say on which side of this
// screen each friend's screen is, let your Clawd visit them on his own,
// call him back or send a guest home. What the network knows comes
// from main as one snapshot (settings:friends-snapshot), pulled again each
// time main says it changed (settings:friends-changed). Every action goes
// through settings:friends-action; removing and blocking are confirmed there,
// in a native box. Names come from other computers: they only ever go in as
// text. A block is undone from the Blocked list, which shows only while
// someone is on it.

(function initSettingsTabFriends(root) {
  const DEFAULT_PORT = 23390;
  const NAME_MAX = 24; // code points, as src/friends-name.js counts them
  // Visits (phase B): the "Accept visits" row, Visit on each friend, and the
  // visit under way.
  const SHOW_VISITS = true;
  // The preferences this page shows. Anything else (his position while he
  // walks, say) must not touch it; only another language rebuilds it.
  const PAGE_KEYS = new Set(["lanFriendsEnabled", "lanFriendsVisits", "lanFriendsSpontaneous", "lanFriendsName", "companionEnabled"]);
  // Friendship levels (phase C): 0 Acquaintances ... 3 Best friends.
  const LEVEL_KEYS = ["friendsLevel0", "friendsLevel1", "friendsLevel2", "friendsLevel3"];
  // The side of this screen a friend's is on: the snapshot's "left", "right"
  // or null, which the choice calls "either".
  const SIDES = [["left", "friendsSideLeft"], ["either", "friendsSideEither"], ["right", "friendsSideRight"]];
  const sideChoice = (entry) => (entry.side === "left" || entry.side === "right" ? entry.side : "either");
  const OFF = Object.freeze({
    enabled: false, port: null, addresses: [], nearby: [], friends: [], blocked: [],
    inviting: null, invite: null, inviteResult: null, incoming: null, error: null,
    visit: { away: null, guest: null, underWay: false }, rally: null,
  });
  const NETWORK_ERRORS = { "read-only": "friendsErrorReadOnly", "no-port": "friendsErrorNoPort" };
  const RESULTS = {
    accepted: { key: "friendsResultAccepted", tone: "ok" },
    declined: { key: "friendsResultDeclined", tone: "warn" },
    expired: { key: "friendsResultExpired", tone: "warn" },
    unreachable: { key: "friendsResultUnreachable", tone: "warn" },
    // Found, but not now: a bubble already open there, or this address must wait.
    busy: { key: "friendsResultBusy", tone: "warn" },
    full: { key: "friendsResultFull", tone: "warn" },
    // Both invited at once: one invitation goes on, nothing went wrong.
    crossed: { key: "friendsResultCrossed", tone: "off" },
  };
  const ACTION_ERRORS = {
    offline: "friendsErrorOffline",
    "bad-address": "friendsErrorBadAddress",
    ipv6: "friendsErrorIpv6",
    "not-nearby": "friendsErrorNotNearby",
    gone: "friendsErrorGone",
    unknown: "friendsErrorUnknown",
    off: "friendsErrorOff",
    // Visit: one at a time, a friend who takes none, a pet that cannot go now.
    busy: "friendsErrorVisitBusy",
    "no-visits": "friendsErrorNoVisits",
    cannot: "friendsErrorCannotTravel",
    // Play ball: one game at a time, and never over an open invitation.
    playing: "friendsErrorBallBusy",
    inviting: "friendsErrorBallInvite",
  };

  let state = null;
  let helpers = null;
  let ops = null;
  let readers = null;
  let catalog = null; // the wardrobe catalog, for the dolls: fetched once per page load
  let catalogRequest = null;
  let network = null; // the last snapshot from main
  let pulling = null;
  let pullAgain = false;
  let mounted = null;
  // Our invitation as the last snapshot told it: `out` from Invite to its
  // end (the link holds one at a time), `waiting` until its code is here.
  let outgoing = { out: false, waiting: null };
  let focusLost = false; // an "Inviting…" Cancel with the keyboard on it went away
  // The visit under way as the last snapshot told it: who is where, by name,
  // and whether a trip is not over yet (he may still be climbing out at home).
  let visiting = { away: null, guest: null, underWay: false };
  // A ball game is on (with anyone): no other game and no visit meanwhile.
  let playing = false;

  const t = (key) => helpers.t(key);
  // Fills {name}-style slots; a function replacement keeps "$&" in a name as typed.
  const fill = (key, values) => Object.entries(values)
    .reduce((text, [slot, value]) => text.replace(`{${slot}}`, () => String(value)), t(key));
  // A name inside a sentence is set apart (src/friends-name.js), so
  // right-to-left letters in it never turn the sentence around. A name shown
  // alone, as a row's title, goes in as it is.
  const named = (key, entry) => fill(key, { name: root.ClawdFriendsName.isolateName(nameOf(entry)) });

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const list = (value) => (Array.isArray(value) ? value : []);
  const nameOf = (entry) => (entry && typeof entry.name === "string" && entry.name ? entry.name : "Clawd");
  const aliveOn = () => !!state.snapshot && state.snapshot.companionEnabled === true;
  const wanted = () => !!state.snapshot && state.snapshot.lanFriendsEnabled === true;
  const readName = () => (state.snapshot && typeof state.snapshot.lanFriendsName === "string" ? state.snapshot.lanFriendsName : "");
  const visitsOn = () => !!state.snapshot && state.snapshot.lanFriendsVisits === true;
  const levelOf = (entry) => (Number.isInteger(entry.level) && entry.level > 0 && entry.level < LEVEL_KEYS.length ? entry.level : 0);
  const formatCode = (code) => String(code || "").replace(/^(\d{3})(\d{3})$/, "$1 $2");
  const isObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);

  function readVisit(snapshot) {
    const visit = isObject(snapshot.visit) ? snapshot.visit : {};
    const name = (value) => (typeof value === "string" && value ? value : null);
    const away = name(visit.away);
    const guest = name(visit.guest);
    return { away, guest, underWay: visit.underWay === true || !!away || !!guest };
  }

  function readOutgoing(snapshot) {
    const inviting = isObject(snapshot.inviting) ? snapshot.inviting : null;
    const coded = isObject(snapshot.invite);
    return { out: !!inviting || coded, waiting: inviting && !coded ? inviting : null };
  }

  // ---- talking to main ----

  function showFailure(message) {
    if (message === "too-soon") {
      ops.showToast(t("friendsWaveTooSoon"));
      return;
    }
    const key = ACTION_ERRORS[message];
    ops.showToast(key ? t(key) : t("toastSaveFailed") + (message || "unknown error"), { error: true });
  }

  async function act(payload) {
    let result;
    try {
      result = await window.settingsAPI.friendsAction(payload);
    } catch (err) {
      result = { status: "error", message: err && err.message };
    }
    if (!result || typeof result !== "object") result = { status: "error" };
    if (result.status === "ok") void pull();
    else if (result.status !== "cancel") showFailure(result.message);
    return result;
  }

  // While a button's action runs, a second click does nothing.
  async function busy(button, work) {
    if (button.disabled) return;
    helpers.setButtonState(button, { pending: true });
    try {
      await work();
    } finally {
      if (button.isConnected) helpers.setButtonState(button, { pending: false });
    }
  }

  // One request at a time; notices that arrive meanwhile ask for one more.
  function pull() {
    const api = window.settingsAPI || {};
    if (typeof api.getFriends !== "function") return Promise.resolve();
    if (pulling) {
      pullAgain = true;
      return pulling;
    }
    pulling = (async () => {
      try {
        do {
          pullAgain = false;
          try {
            const result = await api.getFriends();
            if (result && result.status === "ok" && result.snapshot && typeof result.snapshot === "object") network = result.snapshot;
          } catch {
            // Keep the last snapshot; the next change notice pulls again.
          }
        } while (pullAgain);
      } finally {
        pulling = null;
      }
      if (mounted && mounted.element.isConnected) mounted.sync();
    })();
    return pulling;
  }

  function loadCatalog() {
    const api = window.settingsAPI || {};
    if (catalog || catalogRequest || typeof api.getWardrobe !== "function") return catalogRequest;
    catalogRequest = Promise.resolve()
      .then(() => api.getWardrobe())
      .then((value) => {
        catalog = value && Array.isArray(value.pieces) && Array.isArray(value.tints) ? value : null;
      }, () => {
        catalogRequest = null; // try again on the next visit
      });
    return catalogRequest;
  }

  async function load() {
    await Promise.all([loadCatalog(), pull()]);
    if (mounted && mounted.element.isConnected) mounted.sync();
  }

  // ---- lists that update in place ----

  // Rows (and invitation cards) are kept by key and only touched where they
  // changed, so the button under the cursor or the keyboard, or a code being
  // read, stays where it is while the network talks. Returns their nodes in
  // order; `build(item)` gives { element, update(item) }.
  function keep(parts, items, keyOf, build) {
    const seen = new Set();
    const nodes = [];
    for (const item of items) {
      const key = item && typeof item === "object" ? keyOf(item) : null;
      if (typeof key !== "string" || !key || seen.has(key)) continue;
      seen.add(key);
      let part = parts.get(key);
      if (!part) {
        part = build(item);
        parts.set(key, part);
      }
      part.update(item);
      nodes.push(part.element);
    }
    for (const [key, part] of [...parts]) {
      if (seen.has(key)) continue;
      parts.delete(key);
      if (typeof part.dispose === "function") part.dispose();
    }
    return nodes;
  }

  // Puts exactly `nodes` in `wrap`, moving as little as it can: what left is
  // taken out, what is new goes in, and a node stays put unless the order changed.
  function place(wrap, nodes) {
    const wanted = new Set(nodes);
    for (const node of Array.from(wrap.children)) if (!wanted.has(node)) node.remove();
    const focused = document.activeElement;
    nodes.forEach((node, index) => {
      if (wrap.children[index] !== node) wrap.insertBefore(node, wrap.children[index] || null);
    });
    // A node that moved lost the keyboard on the way.
    if (focused && focused !== document.body && focused.isConnected && document.activeElement !== focused) {
      focused.focus({ preventScroll: true });
    }
  }

  // `empty` stands in for no rows, when given.
  function reconcile(rows, wrap, items, build, empty = null) {
    const nodes = keep(rows, items, (item) => item.id, build);
    place(wrap, nodes.length || !empty ? nodes : [empty]);
  }

  function buildRow(kind, id) {
    const row = el("div", `row friends-row friends-${kind}-row`);
    row.dataset.id = id;
    const text = el("div", "row-text friends-row-text");
    const name = el("span", "row-label friends-row-name");
    text.appendChild(name);
    const control = el("div", "row-control friends-row-actions");
    row.appendChild(text);
    row.appendChild(control);
    return { row, text, name, control };
  }

  // An Invite button and, in its place while the invitation it sent waits
  // for its code, "Inviting…" with Cancel. Every Invite waits while one is out.
  function buildInviteSpot(invite, size) {
    const waiting = el("div", "friends-waiting");
    const status = helpers.buildStatusLine({ tone: "off", text: t("friendsInvitingWait") });
    const cancel = helpers.buildButton({
      labelKey: "friendsCancel",
      size,
      onClick: () => void busy(cancel, () => act({ op: "cancel-invite" })),
    });
    waiting.append(status.element, cancel);
    waiting.hidden = true;
    return {
      waiting,
      // mine: this spot sent the invitation that waits.
      sync(mine) {
        const was = !waiting.hidden;
        const focused = document.activeElement;
        const idle = !focused || focused === document.body;
        invite.hidden = mine;
        waiting.hidden = !mine;
        helpers.setButtonState(invite, { disabled: outgoing.out && !mine });
        // The keyboard follows: Invite -> Cancel -> Invite again, or the
        // code's own Cancel once the card shows (the page handles that).
        if (mine && !was && (focused === invite || idle)) cancel.focus({ preventScroll: true });
        if (!mine && was && (focused === cancel || idle)) {
          if (!invite.disabled) invite.focus({ preventScroll: true });
          else focusLost = true;
        }
      },
    };
  }

  function buildNearbyRow(person) {
    let current = person;
    const { row, name, control } = buildRow("nearby", person.id);
    const invite = helpers.buildButton({
      labelKey: "friendsInvite",
      size: "compact",
      tone: "accent",
      onClick: () => void busy(invite, () => act({ op: "invite", id: current.id })),
    });
    const spot = buildInviteSpot(invite, "compact");
    control.append(invite, spot.waiting);
    return {
      element: row,
      update(next) {
        current = next;
        name.textContent = nameOf(next);
        invite.setAttribute("aria-label", named("friendsInviteName", next));
        const { waiting } = outgoing;
        spot.sync(!!waiting && waiting.via === "nearby" && waiting.id === next.id);
      },
    };
  }

  function buildFriendRow(friend) {
    let current = friend;
    let doll = null;
    let shownLook = null;
    const { row, text, name, control } = buildRow("friend", friend.id);
    // How good friends they are, under the name.
    const level = el("span", "row-desc friends-level");
    text.appendChild(level);
    const presence = helpers.buildStatusLine({ tone: "off", text: "" });
    presence.element.classList.add("friends-presence");
    text.appendChild(presence.element);
    const wave = helpers.buildButton({
      labelKey: "friendsWave",
      size: "compact",
      tone: "accent",
      onClick: () => void busy(wave, async () => {
        const waved = current;
        const result = await act({ op: "wave", id: waved.id });
        if (result.status === "ok") ops.showToast(named("friendsWaved", waved));
      }),
    });
    // Where the visit is under way says so (the visit line): no toast here.
    const visit = helpers.buildButton({
      labelKey: "friendsVisit",
      size: "compact",
      onClick: () => void busy(visit, () => act({ op: "visit", id: current.id })),
    });
    // The ball itself says it went: no toast either.
    const ball = helpers.buildButton({
      labelKey: "friendsBall",
      size: "compact",
      onClick: () => void busy(ball, () => act({ op: "ball", id: current.id })),
    });
    const remove = helpers.buildButton({
      labelKey: "friendsRemove",
      size: "compact",
      onClick: () => void busy(remove, () => act({ op: "remove", id: current.id })),
    });
    const block = helpers.buildButton({
      labelKey: "friendsBlock",
      size: "compact",
      tone: "danger",
      onClick: () => void busy(block, () => act({ op: "block", id: current.id })),
    });
    control.append(wave, visit, ball, remove, block);

    // On a line of its own under the row: the side of this screen the
    // friend's is on, for throws, the ball and his visits. Set here only.
    const sideLine = el("div", "friends-side");
    const sideLabel = el("span", "friends-side-label");
    sideLabel.id = `friends-side-${friend.id}`;
    const side = helpers.buildSegmentedRadio({
      id: `friends-side-${friend.id}`,
      value: sideChoice(friend),
      labelledBy: sideLabel.id,
      className: "friends-side-choice",
      options: SIDES.map(([value, key]) => ({ value, label: t(key) })),
      onChange: async (value) => {
        const result = await act({ op: "set-side", id: current.id, side: value === "either" ? null : value });
        return result.status === "ok";
      },
    });
    sideLine.append(sideLabel, side.element);
    row.appendChild(sideLine);

    // The catalog may come after the row: the doll joins it then.
    function drawDoll(look) {
      if (!doll && catalog && root.ClawdSettingsDoll) {
        doll = root.ClawdSettingsDoll.buildDoll(catalog, "friends-doll");
        row.insertBefore(doll.element, text);
        shownLook = null;
      }
      if (!doll) return;
      const key = JSON.stringify(look);
      if (key === shownLook) return;
      shownLook = key;
      doll.show(look);
    }

    return {
      element: row,
      update(next) {
        current = next;
        const online = next.online === true;
        name.textContent = nameOf(next);
        setText(level, fill("friendsLevelLine", { level: t(LEVEL_KEYS[levelOf(next)]) }));
        row.classList.toggle("offline", !online);
        presence.setStatus({ tone: online ? "ok" : "off", text: t(online ? "friendsOnline" : "friendsOffline") });
        helpers.setButtonState(wave, { disabled: !online });
        wave.setAttribute("aria-label", named("friendsWaveName", next));
        // Online, takes visits, and no visit under way, either way, nor a ball game.
        helpers.setButtonState(visit, { disabled: !online || next.visits !== true || visiting.underWay || playing });
        visit.setAttribute("aria-label", named("friendsVisitName", next));
        // Online, and nothing else on: no visit, no other game.
        helpers.setButtonState(ball, { disabled: !online || visiting.underWay || playing });
        ball.setAttribute("aria-label", named("friendsBallName", next));
        remove.setAttribute("aria-label", named("friendsRemoveName", next));
        block.setAttribute("aria-label", named("friendsBlockName", next));
        setText(sideLabel, named("friendsSide", next));
        side.setValue(sideChoice(next));
        drawDoll(next.look && typeof next.look === "object" && !Array.isArray(next.look) ? next.look : {});
      },
      dispose: () => side.dispose(),
    };
  }

  // Someone blocked: by the name it had then. Unblocking makes no friend.
  function buildBlockedRow(person) {
    let current = person;
    const { row, name, control } = buildRow("blocked", person.id);
    const unblock = helpers.buildButton({
      labelKey: "friendsUnblock",
      size: "compact",
      onClick: () => void busy(unblock, () => act({ op: "unblock", id: current.id })),
    });
    control.appendChild(unblock);
    return {
      element: row,
      update(next) {
        current = next;
        name.textContent = nameOf(next);
        unblock.setAttribute("aria-label", named("friendsUnblockName", next));
      },
    };
  }

  // ---- invitation cards ----

  // Each card is built once and patched in place (setText only writes what changed).
  function buildCard(className, hint) {
    const element = el("div", `friends-card ${className}`);
    const title = el("p", "friends-card-title");
    const code = el("p", "friends-code");
    element.append(title, code, el("p", "friends-card-hint", hint));
    const actions = el("div", "friends-card-actions");
    element.appendChild(actions);
    return { element, title, code, actions };
  }

  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  // An invitation to us, kept by its inviteId: answered by that id only.
  function buildIncomingCard(incoming) {
    const { inviteId } = incoming;
    const { element, title, code, actions } = buildCard("friends-incoming", t("friendsIncomingHint"));
    element.dataset.inviteId = inviteId;
    const answer = (accept, button) => busy(button, () => act({ op: "answer-invite", inviteId, accept }));
    const accept = helpers.buildButton({ labelKey: "friendsAccept", tone: "accent", onClick: () => void answer(true, accept) });
    const decline = helpers.buildButton({ labelKey: "friendsDecline", onClick: () => void answer(false, decline) });
    // Someone who keeps asking: main confirms, then that Clawd cannot ask again.
    const block = helpers.buildButton({
      labelKey: "friendsBlock",
      tone: "danger",
      onClick: () => void busy(block, () => act({ op: "block-invite", inviteId })),
    });
    actions.append(accept, decline, block);
    return {
      element,
      update(next) {
        setText(title, named("friendsIncomingTitle", next));
        setText(code, formatCode(next.code));
        block.setAttribute("aria-label", named("friendsBlockName", next));
      },
    };
  }

  // Ours, once its code is here.
  function buildInviteCard() {
    const { element, title, code, actions } = buildCard("friends-invite", t("friendsInvitingHint"));
    const cancel = helpers.buildButton({
      labelKey: "friendsCancel",
      onClick: () => void busy(cancel, () => act({ op: "cancel-invite" })),
    });
    actions.appendChild(cancel);
    return {
      element,
      cancel, // the keyboard lands here when the row's "Inviting…" goes
      update(next) {
        setText(title, named("friendsInviting", next));
        setText(code, formatCode(next.code));
      },
    };
  }

  // The visit under way: ours at a friend's (Call back) or a friend's here
  // (Send home). Built once, patched in place, hidden when there is none.
  function buildVisitLine() {
    const element = el("div", "friends-card friends-visit");
    element.setAttribute("aria-live", "polite");
    const text = el("p", "friends-card-title friends-visit-text");
    const control = el("div", "friends-visit-actions");
    const callBack = helpers.buildButton({
      labelKey: "friendsCallBack",
      size: "compact",
      tone: "accent",
      onClick: () => void busy(callBack, () => act({ op: "recall" })),
    });
    const sendHome = helpers.buildButton({
      labelKey: "friendsSendHome",
      size: "compact",
      tone: "accent",
      onClick: () => void busy(sendHome, () => act({ op: "send-home" })),
    });
    control.append(callBack, sendHome);
    element.append(text, control);
    element.hidden = true;
    return {
      element,
      update({ away, guest }) {
        element.hidden = !away && !guest;
        callBack.hidden = !away;
        sendHome.hidden = !!away || !guest;
        let line = "";
        if (away) line = named("friendsVisitAway", { name: away });
        else if (guest) line = named("friendsVisitGuest", { name: guest });
        setText(text, line);
      },
    };
  }

  // How our last invitation ended, for 10 s.
  function buildResultLine() {
    const line = helpers.buildStatusLine({ tone: "off", text: "" });
    line.element.classList.add("friends-result");
    return {
      element: line.element,
      update(result) {
        const kind = RESULTS[result.status];
        line.setStatus({ tone: kind.tone, text: named(kind.key, result) });
      },
    };
  }

  // ---- the page ----

  function openPet() {
    ops.selectTab("pet");
    requestAnimationFrame(() => {
      const meta = state.mountedControls.generalSwitches.get("companionEnabled");
      if (!meta || !meta.element.isConnected) return;
      if (meta.row && typeof meta.row.scrollIntoView === "function") meta.row.scrollIntoView({ block: "center" });
      meta.element.focus({ preventScroll: true });
    });
  }

  // Capped in code points like the name itself: maxLength would count an
  // emoji twice. Left alone while an input method is still composing.
  function capName(input, event) {
    if (event && event.isComposing) return;
    const chars = Array.from(input.value);
    if (chars.length > NAME_MAX) input.value = chars.slice(0, NAME_MAX).join("");
  }

  async function saveName(input) {
    const value = input.value;
    if (value === readName()) return;
    let result;
    try {
      result = await window.settingsAPI.command("setLanFriendsName", value);
    } catch (err) {
      result = { status: "error", message: err && err.message };
    }
    if (!result || result.status !== "ok") {
      ops.showToast(t("toastSaveFailed") + ((result && result.message) || "unknown error"), { error: true });
      return;
    }
    // Saved cleaned: show what other Clawds will see, unless typing went on.
    // From the answer itself: the preference's broadcast may not be here yet.
    const saved = typeof result.name === "string" ? result.name : readName();
    if (input.isConnected && input.value === value) input.value = saved;
  }

  function syncSwitch(key, disabled) {
    const meta = state.mountedControls.generalSwitches.get(key);
    if (!meta || !meta.element.isConnected) return;
    const pending = state.transientUiState.generalSwitches.get(key);
    meta.control.setState({
      checked: pending ? pending.visualOn : readers.readGeneralSwitchVisual(key, meta.invert),
      pending: pending ? pending.pending : false,
      disabled,
    });
  }

  function buildPage() {
    const page = { element: el("div", "friends"), sync: () => {} };

    // On and off, and what travels.
    const master = helpers.buildSwitchRow({
      key: "lanFriendsEnabled",
      labelKey: "friendsEnable",
      descKey: "friendsEnableDesc",
      disabled: !aliveOn(),
    });
    const privacy = el("div", "row friends-privacy");
    privacy.appendChild(el("p", "", t("friendsTravels")));
    privacy.appendChild(el("p", "", t("friendsNeverTravels")));
    const needsAlive = el("div", "row friends-needs-alive");
    needsAlive.appendChild(el("p", "row-desc", t("friendsNeedsAlive")));
    const petButton = helpers.buildButton({ labelKey: "friendsOpenPet", size: "compact", tone: "accent", onClick: openPet });
    const petControl = el("div", "row-control");
    petControl.appendChild(petButton);
    needsAlive.appendChild(petControl);
    const masterSection = helpers.buildSection("", [master, privacy]);
    const masterRows = masterSection.querySelector(".section-rows");
    page.element.appendChild(masterSection);

    const body = el("div", "friends-body");
    page.element.appendChild(body);
    const errorLine = helpers.buildStatusLine({ tone: "bad", text: "" });
    errorLine.element.classList.add("friends-error");
    body.appendChild(errorLine.element);

    // My Clawd: the name others see (and, in phase B, visits).
    const nameRow = helpers.buildSettingRow({ labelKey: "friendsName", descriptionKey: "friendsNameDesc", className: "friends-name-row" });
    const nameInput = helpers.buildTextInput({
      className: "friends-name-input",
      ariaLabelledBy: nameRow.labelElement.id,
      ariaDescribedBy: nameRow.descriptionElement.id,
      placeholder: "Clawd",
      spellcheck: false,
      autocomplete: "off",
      value: readName(),
      onInput: (event) => capName(nameInput, event),
      onBlur: () => void saveName(nameInput),
      onEnter: () => void saveName(nameInput),
    });
    nameInput.addEventListener("compositionend", () => capName(nameInput));
    nameInput.setAttribute("data-settings-focus-key", "friends-name");
    nameRow.controlElement.appendChild(nameInput);
    const myClawd = [nameRow.element];
    if (SHOW_VISITS) {
      myClawd.push(helpers.buildSwitchRow({
        key: "lanFriendsVisits",
        labelKey: "friendsVisits",
        descKey: "friendsVisitsDesc",
      }));
      // Phase C: he goes on his own; never without Accept visits.
      myClawd.push(helpers.buildSwitchRow({
        key: "lanFriendsSpontaneous",
        labelKey: "friendsSpontaneous",
        descKey: "friendsSpontaneousDesc",
        disabled: !visitsOn(),
      }));
    }
    body.appendChild(helpers.buildSection(t("friendsMyClawd"), myClawd));

    // The visit under way, above everything the network lists.
    const visitLine = buildVisitLine();
    body.appendChild(visitLine.element);

    // Invitations: one to us, ours, and how the last one ended.
    const invites = el("div", "friends-invites");
    invites.setAttribute("aria-live", "polite");
    body.appendChild(invites);

    const nearbyEmpty = el("p", "row friends-empty", t("friendsNearbyEmpty"));
    const nearby = helpers.buildSection(t("friendsNearby"), [nearbyEmpty]);
    nearby.classList.add("friends-nearby");
    body.appendChild(nearby);
    const nearbyRows = new Map();

    const friendsEmpty = el("p", "row friends-empty", t("friendsListEmpty"));
    const friends = helpers.buildSection(t("friendsList"), [friendsEmpty]);
    friends.classList.add("friends-list");
    body.appendChild(friends);
    const friendRows = new Map();

    const blocked = helpers.buildSection(t("friendsBlocked"), []);
    blocked.classList.add("friends-blocked");
    body.appendChild(blocked);
    const blockedRows = new Map();

    // A Clawd on another network (Tailscale, say): by address.
    const addressRow = el("div", "row friends-address-row");
    addressRow.appendChild(el("p", "row-desc", t("friendsByAddressDesc")));
    const form = el("form", "friends-address");
    const address = helpers.buildTextInput({
      className: "friends-address-input",
      ariaLabel: t("friendsAddressLabel"),
      placeholder: t("friendsAddressPlaceholder"),
      spellcheck: false,
      autocomplete: "off",
      maxLength: 260,
    });
    address.setAttribute("data-settings-focus-key", "friends-address");
    const send = helpers.buildButton({ labelKey: "friendsInvite", tone: "accent", type: "submit" });
    const sendSpot = buildInviteSpot(send, "regular");
    form.append(address, send, sendSpot.waiting);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (outgoing.out) return; // Enter while one is out sends nothing
      const value = address.value.trim();
      if (!value) {
        address.focus();
        return;
      }
      void busy(send, async () => {
        const result = await act({ op: "invite-address", address: value });
        if (result.status === "ok" && address.value.trim() === value) address.value = "";
      });
    });
    addressRow.appendChild(form);
    const here = el("p", "friends-here");
    addressRow.appendChild(here);
    const addressSection = helpers.buildSection(t("friendsByAddress"), [addressRow]);
    addressSection.classList.add("friends-address-section");
    body.appendChild(addressSection);

    // Invitations to us by inviteId (main sends one, or a list), then ours,
    // then how the last one ended: each patched in place, never rebuilt together.
    const incomingCards = new Map();
    let inviteCard = null;
    let resultLine = null;
    function syncInvites(snapshot) {
      const incoming = Array.isArray(snapshot.incoming) ? snapshot.incoming : [snapshot.incoming];
      const nodes = keep(incomingCards, incoming.filter(isObject), (item) => item.inviteId, buildIncomingCard);
      if (isObject(snapshot.invite)) {
        if (!inviteCard) inviteCard = buildInviteCard();
        inviteCard.update(snapshot.invite);
        nodes.push(inviteCard.element);
      } else {
        inviteCard = null;
      }
      const result = snapshot.inviteResult;
      if (isObject(result) && RESULTS[result.status]) {
        if (!resultLine) resultLine = buildResultLine();
        resultLine.update(result);
        nodes.push(resultLine.element);
      } else {
        resultLine = null;
      }
      place(invites, nodes);
    }

    function syncHere(snapshot) {
      const port = Number.isInteger(snapshot.port) && snapshot.port !== DEFAULT_PORT ? snapshot.port : null;
      const addresses = list(snapshot.addresses).filter((entry) => typeof entry === "string" && entry)
        .map((entry) => (port ? `${entry}:${port}` : entry));
      here.hidden = !addresses.length;
      here.textContent = addresses.length ? fill("friendsThisComputer", { addresses: addresses.join(", ") }) : "";
    }

    page.sync = () => {
      const alive = aliveOn();
      const on = alive && wanted();
      syncSwitch("lanFriendsEnabled", !alive);
      if (SHOW_VISITS) {
        syncSwitch("lanFriendsVisits", false);
        syncSwitch("lanFriendsSpontaneous", !visitsOn());
      }
      if (alive && needsAlive.isConnected) needsAlive.remove();
      else if (!alive && !needsAlive.isConnected) masterRows.appendChild(needsAlive);
      body.hidden = !on;
      // A change from elsewhere never overwrites what is being typed.
      if (document.activeElement !== nameInput) nameInput.value = readName();

      const snapshot = network || OFF;
      outgoing = readOutgoing(snapshot);
      visiting = readVisit(snapshot);
      playing = isObject(snapshot.rally);
      const error = on && NETWORK_ERRORS[snapshot.error] ? snapshot.error : null;
      errorLine.element.hidden = !error;
      errorLine.setStatus({ tone: "bad", text: error ? t(NETWORK_ERRORS[error]) : "" });
      for (const part of [invites, nearby, friends, addressSection]) part.hidden = !!error;
      visitLine.update(error ? { away: null, guest: null } : visiting);
      syncInvites(snapshot);
      reconcile(nearbyRows, nearby.querySelector(".section-rows"), list(snapshot.nearby), buildNearbyRow, nearbyEmpty);
      reconcile(friendRows, friends.querySelector(".section-rows"), list(snapshot.friends), buildFriendRow, friendsEmpty);
      reconcile(blockedRows, blocked.querySelector(".section-rows"), list(snapshot.blocked), buildBlockedRow);
      blocked.hidden = !!error || !blockedRows.size;
      sendSpot.sync(!!outgoing.waiting && outgoing.waiting.via === "address");
      if (focusLost) {
        focusLost = false;
        if (inviteCard) inviteCard.cancel.focus({ preventScroll: true });
      }
      syncHere(snapshot);
    };
    return page;
  }

  // ---- the tab ----

  function unmount() {
    mounted = null;
  }

  function render(parent) {
    unmount();
    parent.appendChild(el("h1", "", t("sidebarFriends")));
    parent.appendChild(el("p", "subtitle", t("friendsSubtitle")));
    mounted = buildPage();
    parent.appendChild(mounted.element);
    mounted.sync();
    void load();
  }

  function patchInPlace(changes) {
    const keys = Object.keys(changes || {});
    if (!mounted || !mounted.element.isConnected) return false;
    if (!keys.length || keys.includes("lang")) return false;
    if (keys.some((key) => PAGE_KEYS.has(key))) mounted.sync();
    return true;
  }

  // settings-renderer routes settings:friends-changed here.
  function applyFriendsChanged() {
    if (!mounted || !mounted.element.isConnected) return false;
    void pull();
    return true;
  }

  function init(core) {
    state = core.state;
    helpers = core.helpers;
    ops = core.ops;
    readers = core.readers;
    core.tabs.friends = { render, patchInPlace, applyFriendsChanged, onExit: unmount };
  }

  root.ClawdSettingsTabFriends = { init };
})(globalThis);
