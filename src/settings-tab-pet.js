"use strict";

// Pet tab: the pet body itself — size, roaming position, edge pinning and
// reaction animations. patchInPlace only accepts PET_IN_PLACE_KEYS; it never
// mounts session, notification or permission controls.
(function initSettingsTabPet(root) {
  const PET_IN_PLACE_KEYS = new Set([
    "size",
    "keepSizeAcrossDisplays",
    "testReactionsEnabled",
    "petAlwaysOnTop",
    "allowEdgePinning",
    "disableMiniMode",
    "eyeTrackingEnabled",
    "freeRoam",
    "roamConstrainAxis",
    "gravity",
    "idleActivities",
    "idleActivityFrequency",
    "fullscreenAutoHide",
    "companionEnabled",
    "companionPersonality",
    "companionAutonomy",
    "companionInteractions",
    "companionMischief",
    "companionMemory",
  ]);

  // Clawd Alive keys owned by the companion section. Switches are patched by
  // the generic switch loop; the select, description swaps and child
  // disabled state are re-synced by syncCompanionFromSnapshot.
  const COMPANION_KEYS = [
    "companionEnabled",
    "companionPersonality",
    "companionAutonomy",
    "companionInteractions",
    "companionMischief",
    "companionMemory",
  ];
  const COMPANION_CHILD_SWITCH_KEYS = ["companionAutonomy", "companionInteractions", "companionMischief", "companionMemory"];

  let state = null;
  let readers = null;
  let helpers = null;
  let ops = null;
  let i18n = null;
  // #1275: Mac windows keep their launch level until restart (null until known).
  let petAlwaysOnTopAtStartup = null;
  let startupRenderStateRequested = false;
  let mountedPetAlwaysOnTopRestartPending = false;

  const ROAM_MOVEMENT_NATURAL = "natural";
  const ROAM_MOVEMENT_AXIS = "axis";
  const IDLE_ACTIVITY_FREQUENCIES = ["low", "medium", "high"];
  const IDLE_ACTIVITY_DEFAULT_FREQUENCY = "medium";
  // Mirrors PERSONALITY_IDS in src/companion-model.js. The renderer can't
  // require that module; a test asserts the rendered options stay in sync.
  const COMPANION_PERSONALITIES = ["balanced", "playful", "curious", "calm", "shy"];
  const COMPANION_DEFAULT_PERSONALITY = "balanced";

  function t(key) {
    return helpers.t(key);
  }

  function requestStartupRenderState() {
    if (startupRenderStateRequested) return;
    if (!window.settingsAPI || typeof window.settingsAPI.getStartupRenderState !== "function") return;
    startupRenderStateRequested = true;
    window.settingsAPI.getStartupRenderState()
      .then((result) => {
        const v = result && result.petAlwaysOnTop;
        petAlwaysOnTopAtStartup = typeof v === "boolean" ? v : null;
        if (state.activeTab === "pet") ops.requestRender({ content: true });
      })
      .catch(() => {});
  }

  function isPetAlwaysOnTopRestartPending() {
    const saved = !!(state.snapshot && state.snapshot.petAlwaysOnTop);
    return !!(i18n && i18n.IS_MAC)
      && petAlwaysOnTopAtStartup !== null
      && saved !== petAlwaysOnTopAtStartup;
  }

  function buildPetAlwaysOnTopRow() {
    const isMac = !!(i18n && i18n.IS_MAC);
    if (isMac) requestStartupRenderState();
    const restartPending = isPetAlwaysOnTopRestartPending();
    mountedPetAlwaysOnTopRestartPending = restartPending;
    return helpers.buildSwitchRow({
      key: "petAlwaysOnTop",
      labelKey: "rowPetAlwaysOnTop",
      descKey: isMac ? "rowPetAlwaysOnTopDescMac" : "rowPetAlwaysOnTopDesc",
      descExtraKey: restartPending ? "rowDisableHardwareAccelerationRestartPending" : null,
      actionButton: restartPending
        ? {
          labelKey: "doctorRestartButton",
          invoke: () => window.settingsAPI.command("restartClawd", { confirmed: true }),
        }
        : null,
    });
  }

  function readRoamMovementStyle() {
    return state.snapshot && state.snapshot.roamConstrainAxis === true
      ? ROAM_MOVEMENT_AXIS
      : ROAM_MOVEMENT_NATURAL;
  }

  async function saveRoamMovementStyle(value) {
    try {
      const result = await window.settingsAPI.update(
        "roamConstrainAxis",
        value === ROAM_MOVEMENT_AXIS,
      );
      if (result && result.status === "ok") return true;
      const message = (result && result.message) || "unknown error";
      ops.showToast(t("toastSaveFailed") + message, { error: true });
    } catch (err) {
      ops.showToast(t("toastSaveFailed") + (err && err.message), { error: true });
    }
    return false;
  }

  function buildRoamMovementStyleRow() {
    const row = document.createElement("div");
    row.className = "row roam-movement-style-row";

    const text = document.createElement("div");
    text.className = "row-text";
    const label = document.createElement("span");
    label.className = "row-label";
    label.textContent = t("rowRoamMovementStyle");
    const description = document.createElement("span");
    description.className = "row-desc";
    description.textContent = t("rowRoamMovementStyleDesc");
    text.appendChild(label);
    text.appendChild(description);

    const controlHost = document.createElement("div");
    controlHost.className = "row-control";
    const control = helpers.buildSegmentedRadio({
      id: "roam-movement-style",
      value: readRoamMovementStyle(),
      ariaLabel: t("rowRoamMovementStyle"),
      className: "roam-movement-style-segmented",
      options: [
        { value: ROAM_MOVEMENT_NATURAL, label: t("roamMovementNatural") },
        { value: ROAM_MOVEMENT_AXIS, label: t("roamMovementAxis") },
      ],
      onChange: saveRoamMovementStyle,
    });
    controlHost.appendChild(control.element);
    row.appendChild(text);
    row.appendChild(controlHost);
    state.mountedControls.roamMovementStyle = control;
    return row;
  }

  function readIdleActivityFrequency() {
    const value = state.snapshot && state.snapshot.idleActivityFrequency;
    return IDLE_ACTIVITY_FREQUENCIES.includes(value)
      ? value
      : IDLE_ACTIVITY_DEFAULT_FREQUENCY;
  }

  async function saveIdleActivityFrequency(value) {
    try {
      const result = await window.settingsAPI.update("idleActivityFrequency", value);
      if (result && result.status === "ok") return true;
      const message = (result && result.message) || "unknown error";
      ops.showToast(t("toastSaveFailed") + message, { error: true });
    } catch (err) {
      ops.showToast(t("toastSaveFailed") + (err && err.message), { error: true });
    }
    return false;
  }

  function buildIdleActivityFrequencyRow() {
    const row = document.createElement("div");
    row.className = "row idle-activity-frequency-row";

    const text = document.createElement("div");
    text.className = "row-text";
    const label = document.createElement("span");
    label.className = "row-label";
    label.textContent = t("rowIdleActivityFrequency");
    const description = document.createElement("span");
    description.className = "row-desc";
    description.textContent = t("rowIdleActivityFrequencyDesc");
    text.appendChild(label);
    text.appendChild(description);

    const controlHost = document.createElement("div");
    controlHost.className = "row-control";
    const control = helpers.buildSegmentedRadio({
      id: "idle-activity-frequency",
      value: readIdleActivityFrequency(),
      ariaLabel: t("rowIdleActivityFrequency"),
      className: "idle-activity-frequency-segmented",
      options: [
        { value: "low", label: t("idleActivityFrequencyLow") },
        { value: "medium", label: t("idleActivityFrequencyMedium") },
        { value: "high", label: t("idleActivityFrequencyHigh") },
      ],
      onChange: saveIdleActivityFrequency,
    });
    controlHost.appendChild(control.element);
    row.appendChild(text);
    row.appendChild(controlHost);
    state.mountedControls.idleActivityFrequency = control;
    return row;
  }


  function buildRoamAreaRow() {
    const row = document.createElement("div");
    row.className = "row roam-area-row";

    const text = document.createElement("div");
    text.className = "row-text";
    const label = document.createElement("span");
    label.className = "row-label";
    label.textContent = t("rowRoamArea");
    const description = document.createElement("span");
    description.className = "row-desc roam-area-status";
    description.textContent = t("roamAreaLoading");
    text.appendChild(label);
    text.appendChild(description);

    const controls = document.createElement("div");
    controls.className = "row-control roam-area-controls";
    const resetButton = helpers.buildButton({
      labelKey: "roamAreaReset",
      size: "compact",
      className: "roam-area-reset",
    });
    resetButton.style.display = "none";
    const chooseButton = helpers.buildButton({
      labelKey: "roamAreaChoose",
      tone: "accent",
      size: "compact",
      className: "roam-area-choose",
    });
    controls.appendChild(resetButton);
    controls.appendChild(chooseButton);
    row.appendChild(text);
    row.appendChild(controls);

    let busy = false;
    function isMounted() {
      return document.body.contains(row);
    }
    function setBusy(next) {
      busy = !!next;
      helpers.setButtonState(chooseButton, { pending: busy });
      helpers.setButtonState(resetButton, { pending: busy });
    }
    function applyStatus(result) {
      if (!isMounted()) return;
      if (!result || result.status !== "ok" || result.active === null) {
        description.textContent = t("roamAreaUnavailable");
        resetButton.style.display = "none";
        return;
      }
      if (result.active && result.fence) {
        const width = Math.round((result.fence.right - result.fence.left) * 100);
        const height = Math.round((result.fence.bottom - result.fence.top) * 100);
        description.textContent = t("roamAreaCustom")
          .replace("{width}", String(width))
          .replace("{height}", String(height));
        resetButton.style.display = "";
        return;
      }
      description.textContent = t("roamAreaEntire");
      resetButton.style.display = "none";
    }
    async function refresh() {
      if (!window.settingsAPI || typeof window.settingsAPI.getRoamFence !== "function") {
        applyStatus({ status: "unknown", active: null });
        return;
      }
      try { applyStatus(await window.settingsAPI.getRoamFence()); }
      catch { applyStatus({ status: "unknown", active: null }); }
    }
    chooseButton.addEventListener("click", async () => {
      if (busy || !window.settingsAPI || typeof window.settingsAPI.selectRoamFence !== "function") return;
      setBusy(true);
      try {
        const result = await window.settingsAPI.selectRoamFence();
        if (result && result.status === "ok") {
          applyStatus(result);
          ops.showToast(t("roamAreaSaved"));
        } else if (result && result.code === "pet-too-large") {
          ops.showToast(t("roamAreaPetTooLarge"), { error: true });
        } else if (result && result.status !== "cancel") {
          ops.showToast(t("toastSaveFailed") + ((result && result.message) || "unknown error"), { error: true });
        }
      } catch (err) {
        ops.showToast(t("toastSaveFailed") + (err && err.message), { error: true });
      } finally {
        if (isMounted()) setBusy(false);
      }
    });
    resetButton.addEventListener("click", async () => {
      if (busy || !window.settingsAPI || typeof window.settingsAPI.clearRoamFence !== "function") return;
      setBusy(true);
      try {
        const result = await window.settingsAPI.clearRoamFence();
        if (result && result.status === "ok") {
          applyStatus(result);
          ops.showToast(t("roamAreaResetDone"));
        } else {
          ops.showToast(t("toastSaveFailed") + ((result && result.message) || "unknown error"), { error: true });
        }
      } catch (err) {
        ops.showToast(t("toastSaveFailed") + (err && err.message), { error: true });
      } finally {
        if (isMounted()) setBusy(false);
      }
    });
    state.mountedControls.roamArea = {
      row,
      description,
      chooseButton,
      resetButton,
      refresh,
    };
    Promise.resolve().then(refresh);
    return row;
  }

  function readIdleBehavior(snapshot = state.snapshot) {
    if (snapshot && snapshot.freeRoam === true) return "roam";
    return snapshot && snapshot.idleActivities === true ? "activities" : "none";
  }

  async function saveIdleBehavior(mode) {
    try {
      const result = await window.settingsAPI.command("setIdleBehavior", { mode });
      if (result && result.status === "ok") return true;
      const message = (result && result.message) || "unknown error";
      ops.showToast(t("toastSaveFailed") + message, { error: true });
    } catch (err) {
      ops.showToast(t("toastSaveFailed") + (err && err.message), { error: true });
    }
    return false;
  }

  function buildIdleBehaviorGroup() {
    const group = document.createElement("div");
    group.className = "idle-behavior-group";
    const modeRow = document.createElement("div");
    modeRow.className = "row idle-behavior-mode-row";
    const text = document.createElement("div");
    text.className = "row-text";
    const label = document.createElement("span");
    label.className = "row-label";
    label.textContent = t("rowIdleBehavior");
    const description = document.createElement("span");
    description.className = "row-desc";
    text.appendChild(label);
    text.appendChild(description);
    const controlHost = document.createElement("div");
    controlHost.className = "row-control";
    const modeControl = helpers.buildSegmentedRadio({
      id: "idle-behavior-mode",
      value: readIdleBehavior(),
      ariaLabel: t("rowIdleBehavior"),
      className: "idle-behavior-mode-segmented",
      options: [
        { value: "none", label: t("idleBehaviorNone") },
        { value: "roam", label: t("idleBehaviorRoam") },
        { value: "activities", label: t("idleBehaviorActivities") },
      ],
      onChange(mode) {
        return saveIdleBehavior(mode).then((accepted) => {
          if (accepted) syncMode(mode);
          return accepted;
        });
      },
    });
    controlHost.appendChild(modeControl.element);
    modeRow.appendChild(text);
    modeRow.appendChild(controlHost);
    const movementRow = buildRoamMovementStyleRow();
    const areaRow = buildRoamAreaRow();
    const frequencyRow = buildIdleActivityFrequencyRow();
    group.appendChild(modeRow);
    group.appendChild(movementRow);
    group.appendChild(areaRow);
    group.appendChild(frequencyRow);

    function syncMode(mode) {
      const descriptionKeys = {
        none: "idleBehaviorNoneDesc",
        roam: "idleBehaviorRoamDesc",
        activities: "idleBehaviorActivitiesDesc",
      };
      description.textContent = t(descriptionKeys[mode]);
      for (const [row, visible] of [
        [movementRow, mode === "roam"],
        [areaRow, mode === "roam"],
        [frequencyRow, mode === "activities"],
      ]) {
        row.hidden = !visible;
        row.setAttribute("aria-hidden", visible ? "false" : "true");
      }
    }

    state.mountedControls.idleBehavior = {
      element: group,
      modeControl,
      syncFromSnapshot({ modeChanged = true } = {}) {
        const mode = readIdleBehavior();
        modeControl.setValue(mode);
        if (modeChanged) syncMode(mode);
      },
    };
    state.mountedControls.idleBehavior.syncFromSnapshot();
    return group;
  }


  function readCompanionEnabled() {
    return !!(state.snapshot && state.snapshot.companionEnabled === true);
  }

  function readCompanionPersonality() {
    const value = state.snapshot && state.snapshot.companionPersonality;
    return COMPANION_PERSONALITIES.includes(value) ? value : COMPANION_DEFAULT_PERSONALITY;
  }

  function companionPersonalityLabelKey(id) {
    return `companionPersonality${id.charAt(0).toUpperCase()}${id.slice(1)}`;
  }

  // Autonomy only acts through roam or idle activities, so "Stay put" gets a
  // hint pointing at the idle behavior choice instead of the normal text.
  function readCompanionAutonomyDescKey() {
    return readIdleBehavior() === "none"
      ? "rowCompanionAutonomyDescStayPut"
      : "rowCompanionAutonomyDesc";
  }

  async function saveCompanionPersonality(next) {
    if (next === readCompanionPersonality()) return true;
    try {
      const result = await window.settingsAPI.update("companionPersonality", next);
      if (result && result.status === "ok") return true;
      const message = (result && result.message) || "unknown error";
      ops.showToast(t("toastSaveFailed") + message, { error: true });
    } catch (err) {
      ops.showToast(t("toastSaveFailed") + (err && err.message), { error: true });
    }
    return false;
  }

  function buildCompanionPersonalityRow(enabled) {
    const row = document.createElement("div");
    row.className = "row companion-personality-row";

    const text = document.createElement("div");
    text.className = "row-text";
    const label = document.createElement("span");
    label.className = "row-label";
    label.textContent = t("rowCompanionPersonality");
    const description = document.createElement("span");
    description.className = "row-desc";
    description.textContent = t("rowCompanionPersonalityDesc");
    const optionDescription = document.createElement("span");
    optionDescription.className = "row-desc row-desc-extra companion-personality-desc";
    optionDescription.textContent = t(`${companionPersonalityLabelKey(readCompanionPersonality())}Desc`);
    text.appendChild(label);
    text.appendChild(description);
    text.appendChild(optionDescription);

    const controlHost = document.createElement("div");
    controlHost.className = "row-control";
    const select = helpers.buildSettingsSelect({
      value: readCompanionPersonality(),
      options: COMPANION_PERSONALITIES.map((id) => ({
        value: id,
        label: t(companionPersonalityLabelKey(id)),
      })),
      ariaLabel: t("rowCompanionPersonality"),
      className: "companion-personality-select",
      disabled: !enabled,
      onChange: saveCompanionPersonality,
    });
    controlHost.appendChild(select.element);
    row.appendChild(text);
    row.appendChild(controlHost);
    return { row, select, optionDescription };
  }

  function buildCompanionResetRow(enabled) {
    const row = document.createElement("div");
    row.className = "row companion-reset-row";

    const text = document.createElement("div");
    text.className = "row-text";
    const label = document.createElement("span");
    label.className = "row-label";
    label.textContent = t("rowCompanionReset");
    const description = document.createElement("span");
    description.className = "row-desc";
    description.textContent = t("rowCompanionResetDesc");
    text.appendChild(label);
    text.appendChild(description);

    const controlHost = document.createElement("div");
    controlHost.className = "row-control";
    const button = helpers.buildButton({
      labelKey: "companionResetConfirmAction",
      tone: "danger",
      size: "compact",
      className: "companion-reset",
      disabled: !enabled,
    });
    controlHost.appendChild(button);
    row.appendChild(text);
    row.appendChild(controlHost);

    let busy = false;
    let confirming = false;
    function isMounted() {
      return document.body.contains(row);
    }
    button.addEventListener("click", async () => {
      if (busy || confirming || !readCompanionEnabled()) return;
      if (!window.settingsAPI || typeof window.settingsAPI.resetCompanion !== "function") return;
      confirming = true;
      let action;
      try {
        action = await helpers.showSettingsConfirmModal({
          title: t("companionResetConfirmTitle"),
          detail: t("companionResetConfirmDetail"),
          actions: [
            { id: "cancel", label: t("companionResetConfirmCancel"), tone: "neutral", defaultFocus: true },
            { id: "confirm", label: t("companionResetConfirmAction"), tone: "danger" },
          ],
        });
      } finally {
        confirming = false;
      }
      if (action !== "confirm" || busy) return;
      busy = true;
      helpers.setButtonState(button, { pending: true });
      try {
        const result = await window.settingsAPI.resetCompanion();
        if (result && result.status === "ok") {
          ops.showToast(t("toastCompanionResetDone"));
          // The learned mood just changed; re-pull the mood card.
          const mounted = getMountedCompanion();
          if (mounted && mounted.moodCard) mounted.moodCard.refresh();
        } else ops.showToast(t("toastCompanionResetFailed"), { error: true });
      } catch {
        ops.showToast(t("toastCompanionResetFailed"), { error: true });
      } finally {
        busy = false;
        if (isMounted()) helpers.setButtonState(button, { pending: false });
      }
    });
    return { row, button };
  }

  // GNOME Wayland only: the row stays hidden until main says the extension
  // applies here, so every other session sees nothing new.
  function buildCompanionCursorBridgeRow(enabled) {
    const row = document.createElement("div");
    row.className = "row companion-cursor-bridge-row";
    row.style.display = "none";
    const text = document.createElement("div");
    text.className = "row-text";
    const label = document.createElement("span");
    label.className = "row-label";
    label.textContent = t("rowCompanionCursorBridge");
    const description = document.createElement("span");
    description.className = "row-desc";
    description.textContent = t("rowCompanionCursorBridgeDesc");
    const status = document.createElement("span");
    status.className = "row-desc companion-cursor-bridge-status";
    text.appendChild(label);
    text.appendChild(description);
    text.appendChild(status);

    const controlHost = document.createElement("div");
    controlHost.className = "row-control";
    const button = helpers.buildButton({
      labelKey: "companionCursorBridgeInstall",
      size: "compact",
      className: "companion-cursor-bridge-install",
      disabled: !enabled,
    });
    controlHost.appendChild(button);
    row.appendChild(text);
    row.appendChild(controlHost);

    function apply(state) {
      row.style.display = state === "missing" || state === "needs-login" || state === "active" ? "" : "none";
      button.style.display = state === "missing" ? "" : "none";
      status.textContent = state === "active"
        ? t("companionCursorBridgeActive")
        : state === "needs-login" ? t("companionCursorBridgeNeedsLogin") : "";
    }

    const api = window.settingsAPI;
    if (api && typeof api.getPointerExtension === "function") {
      Promise.resolve(api.getPointerExtension())
        .then((result) => { if (result && result.status === "ok") apply(result.state); })
        .catch(() => {});
    }

    let busy = false;
    button.addEventListener("click", async () => {
      if (busy || !readCompanionEnabled() || !api || typeof api.installPointerExtension !== "function") return;
      busy = true;
      helpers.setButtonState(button, { pending: true });
      try {
        const result = await api.installPointerExtension();
        if (result && result.status === "ok") apply(result.state);
        else ops.showToast(t("toastCompanionCursorBridgeFailed"), { error: true });
      } catch {
        ops.showToast(t("toastCompanionCursorBridgeFailed"), { error: true });
      } finally {
        busy = false;
        if (document.body.contains(row)) helpers.setButtonState(button, { pending: false });
      }
    });
    return { row, button, status };
  }

  // Spec 2026-11-04 §3: mood card. Data comes from one pull when the card is
  // (re)mounted or Clawd Alive turns on, then from main's rate-limited push
  // (applyCompanionMood). The renderer never polls; window focus only
  // re-formats the last-interaction age from the data it already has.
  const COMPANION_MOOD_BARS = [
    ["energy", "companionMoodEnergy"],
    ["contentment", "companionMoodContentment"],
    ["familiarity", "companionMoodFamiliarity"],
  ];
  const COMPANION_MOOD_LABEL_KEYS = {
    content: "companionMoodLabelContent",
    tired: "companionMoodLabelTired",
    grumpy: "companionMoodLabelGrumpy",
    neutral: "companionMoodLabelNeutral",
  };

  function moodBarValue(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0;
  }

  function formatLastInteraction(at) {
    const ts = Number(at);
    if (typeof at !== "number" || !Number.isFinite(ts) || ts <= 0) return t("companionMoodLastNever");
    const ageMs = Math.max(0, Date.now() - ts);
    const minutes = Math.floor(ageMs / 60000);
    if (minutes < 1) return t("companionMoodLastJustNow");
    if (minutes < 60) return t("companionMoodLastMinutes").replace("{n}", String(minutes));
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t("companionMoodLastHours").replace("{n}", String(hours));
    return t("companionMoodLastDays").replace("{n}", String(Math.floor(hours / 24)));
  }

  const COMPANION_MEMORIES = [
    ["days", "companionMemoryDays"],
    ["tasks", "companionMemoryTasks"],
    ["pets", "companionMemoryPets"],
    ["throws", "companionMemoryThrows"],
    ["gifts", "companionMemoryGifts"],
  ];

  // "Days together: 43 · Tasks done: 12": the first is always there, the rest
  // once there is something to tell.
  function formatCompanionMemories(memories) {
    if (!memories || typeof memories !== "object") return "";
    return COMPANION_MEMORIES
      .map(([key, labelKey]) => [key, labelKey, Math.max(0, Math.floor(Number(memories[key]) || 0))])
      .filter(([key, , count]) => key === "days" || count > 0)
      .map(([, labelKey, count]) => t(labelKey).replace("{n}", String(count)))
      .join(" · ");
  }

  function buildCompanionMoodCard(enabled) {
    const row = document.createElement("div");
    row.className = "row companion-mood-card";
    row.hidden = !enabled;
    const text = document.createElement("div");
    text.className = "row-text companion-mood-text";
    const label = document.createElement("span");
    label.className = "row-label";
    label.textContent = t("companionMoodTitle");
    const summary = document.createElement("span");
    summary.className = "row-desc companion-mood-summary";
    summary.textContent = "";
    text.appendChild(label);
    text.appendChild(summary);

    const barsEl = document.createElement("div");
    barsEl.className = "companion-mood-bars";
    const barRefs = new Map();
    for (const [key, labelKey] of COMPANION_MOOD_BARS) {
      const barEl = document.createElement("div");
      barEl.className = "companion-mood-bar";
      barEl.dataset.bar = key;
      const barLabel = document.createElement("span");
      barLabel.className = "companion-mood-bar-label";
      barLabel.textContent = t(labelKey);
      const track = document.createElement("div");
      track.className = "companion-mood-bar-track";
      track.setAttribute("role", "progressbar");
      track.setAttribute("aria-label", t(labelKey));
      track.setAttribute("aria-valuemin", "0");
      track.setAttribute("aria-valuemax", "100");
      track.setAttribute("aria-valuenow", "0");
      const fill = document.createElement("div");
      fill.className = "companion-mood-bar-fill";
      fill.style.setProperty("width", "0%");
      track.appendChild(fill);
      const valueEl = document.createElement("span");
      valueEl.className = "companion-mood-bar-value";
      valueEl.textContent = "0";
      barEl.appendChild(barLabel);
      barEl.appendChild(track);
      barEl.appendChild(valueEl);
      barsEl.appendChild(barEl);
      barRefs.set(key, { track, fill, valueEl });
    }
    text.appendChild(barsEl);

    const last = document.createElement("span");
    last.className = "row-desc companion-mood-last";
    last.textContent = "";
    text.appendChild(last);
    const memoriesEl = document.createElement("span");
    memoriesEl.className = "row-desc companion-mood-memories";
    memoriesEl.textContent = "";
    text.appendChild(memoriesEl);
    row.appendChild(text);

    let requestId = 0;
    // The last snapshot's lastInteractionAt (undefined until one applied), so
    // the age text can be re-formatted when Settings regains focus: a cheap
    // local refresh, no IPC and no timer. The listener only exists while the
    // card is visible and drops itself once the card is unmounted.
    let lastAt;
    let focusListening = false;
    function isMounted() {
      return document.body.contains(row);
    }
    function onWindowFocus() {
      if (!isMounted()) {
        stopFocusRefresh();
        return;
      }
      if (row.hidden || lastAt === undefined) return;
      last.textContent = formatLastInteraction(lastAt);
    }
    function startFocusRefresh() {
      if (focusListening || typeof window.addEventListener !== "function") return;
      window.addEventListener("focus", onWindowFocus);
      focusListening = true;
    }
    function stopFocusRefresh() {
      if (!focusListening) return;
      if (typeof window.removeEventListener === "function") window.removeEventListener("focus", onWindowFocus);
      focusListening = false;
    }
    function apply(snapshot) {
      if (!snapshot || typeof snapshot !== "object" || !snapshot.mood || typeof snapshot.mood !== "object") {
        return false;
      }
      for (const [key] of COMPANION_MOOD_BARS) {
        const value = moodBarValue(snapshot.mood[key]);
        const refs = barRefs.get(key);
        refs.track.setAttribute("aria-valuenow", String(value));
        refs.fill.style.setProperty("width", `${value}%`);
        refs.valueEl.textContent = String(value);
      }
      const moodKey = COMPANION_MOOD_LABEL_KEYS[snapshot.label] || COMPANION_MOOD_LABEL_KEYS.neutral;
      const personality = COMPANION_PERSONALITIES.includes(snapshot.personality)
        ? snapshot.personality
        : readCompanionPersonality();
      summary.textContent = t("companionMoodSummary")
        .replace("{mood}", t(moodKey))
        .replace("{personality}", t(companionPersonalityLabelKey(personality)));
      lastAt = snapshot.lastInteractionAt;
      last.textContent = formatLastInteraction(lastAt);
      memoriesEl.textContent = formatCompanionMemories(snapshot.memories);
      return true;
    }
    function showUnavailable() {
      summary.textContent = t("companionMoodUnavailable");
      last.textContent = "";
      memoriesEl.textContent = "";
      lastAt = undefined;
    }
    async function refresh() {
      if (!readCompanionEnabled()) return;
      if (!window.settingsAPI || typeof window.settingsAPI.getCompanionMood !== "function") {
        showUnavailable();
        return;
      }
      const id = ++requestId;
      let result = null;
      try { result = await window.settingsAPI.getCompanionMood(); } catch { result = null; }
      if (id !== requestId || !isMounted()) return;
      if (!result || result.status !== "ok" || !apply(result.snapshot)) showUnavailable();
    }
    function setVisible(visible) {
      const wasHidden = row.hidden;
      row.hidden = !visible;
      // Hiding invalidates in-flight pulls so a stale result never renders.
      if (!visible) requestId += 1;
      if (visible) startFocusRefresh();
      else stopFocusRefresh();
      if (visible && wasHidden) Promise.resolve().then(refresh);
    }
    if (enabled) {
      startFocusRefresh();
      Promise.resolve().then(refresh);
    }
    return { element: row, apply, refresh, setVisible, isMounted };
  }

  // Push entry point (settings-renderer routes settings:companion-mood-changed
  // here). A hidden, unmounted or missing card ignores it.
  function applyCompanionMood(snapshot) {
    const mounted = getMountedCompanion();
    if (!mounted || !mounted.moodCard || mounted.moodCard.element.hidden) return false;
    return mounted.moodCard.apply(snapshot);
  }

  function buildCompanionSection() {
    const enabled = readCompanionEnabled();
    const personality = buildCompanionPersonalityRow(enabled);
    const autonomyRow = helpers.buildSwitchRow({
      key: "companionAutonomy",
      labelKey: "rowCompanionAutonomy",
      descKey: readCompanionAutonomyDescKey(),
      disabled: !enabled,
    });
    const reset = buildCompanionResetRow(enabled);
    const moodCard = buildCompanionMoodCard(enabled);
    const cursorBridge = buildCompanionCursorBridgeRow(enabled);
    const section = helpers.buildSection(t("sectionPetCompanion"), [
      helpers.buildSwitchRow({
        key: "companionEnabled",
        labelKey: "rowCompanionEnabled",
        descKey: "rowCompanionEnabledDesc",
      }),
      personality.row,
      moodCard.element,
      autonomyRow,
      helpers.buildSwitchRow({
        key: "companionInteractions",
        labelKey: "rowCompanionInteractions",
        descKey: "rowCompanionInteractionsDesc",
        disabled: !enabled,
      }),
      helpers.buildSwitchRow({
        key: "companionMischief",
        labelKey: "rowCompanionMischief",
        descKey: "rowCompanionMischiefDesc",
        disabled: !enabled,
      }),
      cursorBridge.row,
      helpers.buildSwitchRow({
        key: "companionMemory",
        labelKey: "rowCompanionMemory",
        descKey: "rowCompanionMemoryDesc",
        disabled: !enabled,
      }),
      reset.row,
    ]);
    state.mountedControls.companion = {
      element: section,
      personalitySelect: personality.select,
      personalityDescription: personality.optionDescription,
      autonomyDescription: autonomyRow.querySelector(".row-desc"),
      resetButton: reset.button,
      cursorBridge,
      moodCard,
    };
    return section;
  }

  function getMountedCompanion() {
    const mounted = state.mountedControls.companion;
    if (!mounted || !document.body.contains(mounted.element)) return null;
    return mounted;
  }

  // Re-applies everything the companion section derives from the snapshot:
  // the selected personality, child disabled state and the autonomy text.
  // The select value is only reset when the personality itself changed, so an
  // unrelated broadcast never cancels a personality save still in flight.
  function syncCompanionFromSnapshot({ personalityChanged = true } = {}) {
    const mounted = getMountedCompanion();
    if (!mounted) return false;
    const enabled = readCompanionEnabled();
    for (const key of COMPANION_CHILD_SWITCH_KEYS) {
      if (!setGeneralSwitchDisabled(key, !enabled)) return false;
    }
    const personality = readCompanionPersonality();
    if (personalityChanged) mounted.personalitySelect.setValue(personality);
    mounted.personalitySelect.setDisabled(!enabled);
    mounted.personalityDescription.textContent = t(`${companionPersonalityLabelKey(personality)}Desc`);
    mounted.autonomyDescription.textContent = t(readCompanionAutonomyDescKey());
    helpers.setButtonState(mounted.resetButton, { disabled: !enabled });
    mounted.moodCard.setVisible(enabled);
    return true;
  }


  // = prefsSizeToUi(9): the prefs `size` default is "P:9" (see src/prefs.js).
  const SIZE_UI_DEFAULT = 30;

  function buildSizeSliderRow() {
    const row = document.createElement("div");
    row.className = "row";
    row.innerHTML =
      `<div class="row-text">` +
        `<span class="row-label"></span>` +
        `<span class="row-desc"></span>` +
      `</div>` +
      `<div class="row-control volume-control size-control">` +
        `<input type="range" class="volume-slider size-slider" min="${helpers.SIZE_UI_MIN}" max="${helpers.SIZE_UI_MAX}" step="1" />` +
        `<button type="button" class="volume-readout text-scale-readout size-readout"></button>` +
      `</div>`;
    row.querySelector(".row-label").textContent = t("rowSize");
    row.querySelector(".row-desc").textContent = t("rowSizeDesc");
    const warning = document.createElement("span");
    warning.className = "row-desc size-over-max-hint";
    warning.textContent = t("rowSizeOverMaxHint");
    warning.hidden = true;
    row.querySelector(".row-text").appendChild(warning);

    const control = row.querySelector(".size-control");
    const slider = row.querySelector(".size-slider");
    const readout = row.querySelector(".size-readout");
    readout.title = t("rowSizeResetTitle");

    let context = null;
    let requestId = 0;
    let disposed = false;
    let interactionBusy = false;
    let refreshAfterInteraction = false;

    function readDisplayedUi() {
      return context && !context.synced ? context.ui : readers.readSizeUiFromSnapshot();
    }

    function requestContext() {
      if (disposed || !window.settingsAPI || typeof window.settingsAPI.getSizeContext !== "function") return;
      if (interactionBusy) {
        ++requestId;
        refreshAfterInteraction = true;
        return;
      }
      const id = ++requestId;
      Promise.resolve().then(() => window.settingsAPI.getSizeContext()).then((result) => {
        if (disposed || id !== requestId) return;
        if (interactionBusy) {
          refreshAfterInteraction = true;
          return;
        }
        if (!result || !Number.isInteger(result.ui)
          || result.ui < helpers.SIZE_UI_MIN || result.ui > helpers.SIZE_UI_MAX
          || typeof result.synced !== "boolean" || typeof result.overMax !== "boolean"
          || (result.overMax && (result.synced || result.ui !== helpers.SIZE_UI_MAX))) {
          context = null;
          controller.syncFromSnapshot();
          return;
        }
        context = result;
        controller.syncFromSnapshot();
      }).catch(() => {
        if (disposed || id !== requestId || interactionBusy) return;
        context = null;
        controller.syncFromSnapshot();
      });
    }

    function invalidateContext() {
      ++requestId;
      context = null;
    }

    function applyLocalValue(ui) {
      const pct = helpers.sizeUiToPct(ui);
      slider.value = String(ui);
      slider.style.setProperty("--volume-fill", `${pct}%`);
      const overMax = !interactionBusy && context && !context.synced
        && context.overMax && ui === context.ui;
      readout.textContent = overMax ? "100%+" : `${ui}%`;
      readout.classList.toggle("over-max", !!overMax);
      warning.hidden = !overMax;
    }

    function setDragging(nextDragging, pending = state.transientUiState.size.pending) {
      control.classList.toggle("dragging", !!nextDragging);
      control.classList.toggle("pending", !!pending);
    }

    const initial = (state.transientUiState.size.dragging || state.transientUiState.size.pending)
      && state.transientUiState.size.draftUi !== null
      ? state.transientUiState.size.draftUi : readers.readSizeUiFromSnapshot();
    applyLocalValue(initial);
    setDragging(state.transientUiState.size.dragging, state.transientUiState.size.pending);

    const controller = helpers.createSizeSliderController({
      readSnapshotUi: readDisplayedUi,
      settingsAPI: window.settingsAPI,
      onLocalValue: (ui) => {
        state.transientUiState.size.draftUi = ui;
        applyLocalValue(ui);
      },
      onDraggingChange: (dragging, pending) => {
        state.transientUiState.size.dragging = dragging;
        state.transientUiState.size.pending = pending;
        const wasInteractionBusy = interactionBusy;
        interactionBusy = !!(dragging || pending);
        setDragging(dragging, pending);
        if (!interactionBusy && (wasInteractionBusy || refreshAfterInteraction)) {
          refreshAfterInteraction = false;
          requestContext();
        }
      },
      onError: (message) => {
        state.transientUiState.size.draftUi = null;
        applyLocalValue(readers.readSizeUiFromSnapshot());
        requestContext();
        if (message) ops.showToast(t("toastSaveFailed") + message, { error: true });
      },
    });

    state.mountedControls.size = {
      row,
      syncFromSnapshot: (options) => {
        invalidateContext();
        controller.syncFromSnapshot(options);
        requestContext();
      },
      dispose: () => {
        disposed = true;
        ++requestId;
        if (typeof unsubscribeContextChanged === "function") unsubscribeContextChanged();
        window.removeEventListener("focus", onFocus);
        return controller.dispose();
      },
    };
    controller.syncFromSnapshot();

    const onFocus = () => requestContext();
    window.addEventListener("focus", onFocus);
    const unsubscribeContextChanged = window.settingsAPI
      && typeof window.settingsAPI.onSizeContextChanged === "function"
      ? window.settingsAPI.onSizeContextChanged(requestContext) : null;
    requestContext();

    slider.addEventListener("pointerdown", () => {
      invalidateContext();
      applyLocalValue(Number(slider.value));
      void controller.pointerDown();
    });
    slider.addEventListener("pointerup", () => { void controller.pointerUp(); });
    slider.addEventListener("pointercancel", () => { void controller.pointerCancel(); });
    slider.addEventListener("blur", () => { void controller.blur(); });
    slider.addEventListener("input", () => {
      invalidateContext();
      void controller.input(Number(slider.value));
    });
    slider.addEventListener("change", () => {
      invalidateContext();
      void controller.change(Number(slider.value));
    });
    readout.addEventListener("click", () => {
      invalidateContext();
      void controller.change(SIZE_UI_DEFAULT);
    });

    return row;
  }

  function getMountedGeneralSwitch(key) {
    const meta = state.mountedControls.generalSwitches.get(key);
    if (!meta || !document.body.contains(meta.element)) return null;
    return meta;
  }

  function setGeneralSwitchDisabled(key, disabled) {
    const meta = getMountedGeneralSwitch(key);
    if (!meta) return false;
    meta.control.setState({ disabled: !!disabled });
    return true;
  }

  function getMountedRoamMovementStyle() {
    const control = state.mountedControls.roamMovementStyle;
    if (!control || !document.body.contains(control.element)) return null;
    return control;
  }

  function syncRoamMovementStyleFromSnapshot() {
    const control = getMountedRoamMovementStyle();
    if (!control) return false;
    control.setValue(readRoamMovementStyle());
    return true;
  }

  function getMountedIdleActivityFrequency() {
    const control = state.mountedControls.idleActivityFrequency;
    if (!control || !document.body.contains(control.element)) return null;
    return control;
  }

  function syncIdleActivityFrequencyFromSnapshot() {
    const control = getMountedIdleActivityFrequency();
    if (!control) return false;
    control.setValue(readIdleActivityFrequency());
    return true;
  }


  function render(parent) {
    const h1 = document.createElement("h1");
    h1.textContent = t("petTitle");
    parent.appendChild(h1);

    const subtitle = document.createElement("p");
    subtitle.className = "subtitle";
    subtitle.textContent = t("petSubtitle");
    parent.appendChild(subtitle);

    if (window.settingsAPI?.companions) root.ClawdSettingsCompanions.render(parent, { helpers, ops, readers });

    parent.appendChild(helpers.buildSection(t("sectionPetSize"), [
      buildSizeSliderRow(),
      helpers.buildSwitchRow({
        key: "keepSizeAcrossDisplays",
        labelKey: "rowKeepSizeAcrossDisplays",
        descKey: "rowKeepSizeAcrossDisplaysDesc",
      }),
    ]));

    parent.appendChild(helpers.buildSection(t("sectionPetMovement"), [
      buildIdleBehaviorGroup(),
      helpers.buildSwitchRow({
        key: "gravity",
        labelKey: "rowGravity",
        descKey: "rowGravityDesc",
      }),
      helpers.buildSwitchRow({
        key: "allowEdgePinning",
        labelKey: "rowAllowEdgePinning",
        descKey: "rowAllowEdgePinningDesc",
      }),
      helpers.buildSwitchRow({
        key: "disableMiniMode",
        labelKey: "rowDisableMiniMode",
        descKey: "rowDisableMiniModeDesc",
        invert: true,
      }),
      ...(i18n && (i18n.IS_WIN || i18n.IS_MAC) ? [helpers.buildSwitchRow({
        key: "fullscreenAutoHide",
        labelKey: "rowFullscreenAutoHide",
        descKey: "rowFullscreenAutoHideDesc",
      })] : []),
    ]));

    parent.appendChild(buildCompanionSection());

    // #1275: master always-on-top switch. Cross-platform — the pet body's
    // topmost band is maintained on every OS, so the opt-out is too.
    parent.appendChild(helpers.buildSection(t("sectionPetTopmost"), [
      buildPetAlwaysOnTopRow(),
    ]));

    parent.appendChild(helpers.buildSection(t("sectionPetGaze"), [
      helpers.buildSwitchRow({
        key: "eyeTrackingEnabled",
        labelKey: "rowEyeTracking",
        descKey: "rowEyeTrackingDesc",
      }),
    ]));

    parent.appendChild(helpers.buildSection(t("sectionPetReactions"), [
      helpers.buildSwitchRow({
        key: "testReactionsEnabled",
        labelKey: "rowTestReactions",
        descKey: "rowTestReactionsDesc",
      }),
    ]));
  }

  function patchInPlace(changes, { previousSnapshot } = {}) {
    const keys = changes ? Object.keys(changes) : [];
    if (keys.length === 0) return false;
    if (!keys.every((key) => PET_IN_PLACE_KEYS.has(key))) return false;
    if ((keys.includes("size") || keys.includes("keepSizeAcrossDisplays"))
      && !ops.syncMountedSizeControl({ fromBroadcast: true })) return false;
    if ((keys.includes("freeRoam") || keys.includes("roamConstrainAxis"))
      && !getMountedRoamMovementStyle()) {
      return false;
    }
    if ((keys.includes("idleActivities") || keys.includes("idleActivityFrequency"))
      && !getMountedIdleActivityFrequency()) {
      return false;
    }
    const idleBehavior = state.mountedControls.idleBehavior;
    const behaviorChanged = keys.includes("freeRoam") || keys.includes("idleActivities");
    if (behaviorChanged && (!idleBehavior || !document.body.contains(idleBehavior.element))) return false;
    // The autonomy description depends on the idle behavior, so both the
    // companion keys and freeRoam/idleActivities re-sync the section.
    const companionChanged = behaviorChanged || keys.some((key) => COMPANION_KEYS.includes(key));
    if (companionChanged && !getMountedCompanion()) return false;
    // #1275: adding or removing the restart note/button needs a new row.
    if (keys.includes("petAlwaysOnTop")
      && isPetAlwaysOnTopRestartPending() !== mountedPetAlwaysOnTopRestartPending) {
      return false;
    }
    for (const key of keys) {
      if (key === "size" || key === "roamConstrainAxis") continue;
      if (key === "idleActivityFrequency" || key === "freeRoam" || key === "idleActivities") continue;
      if (key === "companionPersonality") continue;
      const meta = state.mountedControls.generalSwitches.get(key);
      if (!meta || !document.body.contains(meta.element)) return false;
    }
    for (const key of keys) {
      if (key === "size") continue;
      if (key === "roamConstrainAxis") continue;
      if (key === "idleActivityFrequency" || key === "freeRoam" || key === "idleActivities") continue;
      if (key === "companionPersonality") continue;
      const meta = state.mountedControls.generalSwitches.get(key);
      state.transientUiState.generalSwitches.delete(key);
      meta.control.setState({
        checked: readers.readGeneralSwitchVisual(key, meta.invert),
        pending: false,
      });
    }
    if (behaviorChanged) {
      // Compare authoritative snapshots: the control already changed optimistically.
      const modeChanged = !previousSnapshot || readIdleBehavior(previousSnapshot) !== readIdleBehavior();
      idleBehavior.syncFromSnapshot({ modeChanged });
    }
    if ((keys.includes("freeRoam") || keys.includes("roamConstrainAxis"))
      && !syncRoamMovementStyleFromSnapshot()) return false;
    if ((keys.includes("idleActivities") || keys.includes("idleActivityFrequency"))
      && !syncIdleActivityFrequencyFromSnapshot()) return false;
    if (companionChanged && !syncCompanionFromSnapshot({
      personalityChanged: keys.includes("companionPersonality"),
    })) return false;
    return true;
  }

  function init(core) {
    state = core.state;
    readers = core.readers;
    helpers = core.helpers;
    ops = core.ops;
    i18n = core.i18n;
    core.tabs.pet = {
      render,
      patchInPlace,
      applyCompanionMood,
    };
  }

  root.ClawdSettingsTabPet = { init };
})(globalThis);
