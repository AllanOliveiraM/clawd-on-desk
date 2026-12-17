# Features

[Back to README](../../README.md)

## Animations & Interaction

- **Real-time state awareness** — agent hooks and log polling drive Clawd's animations automatically
- **12 animated states** — idle, thinking, typing, building, subagent groove, multi-subagent juggling, error, happy, notification, sweeping, carrying, sleeping
- **Codex Pet imports** — import Codex Pet zip packages from `Settings…` → `Theme`; Clawd adapts their atlas animations into managed themes
- **Eye tracking** — Clawd follows your cursor in idle state, with body lean and shadow stretch
- **Sleep sequence** — yawning, dozing, collapsing, sleeping after 60s idle; mouse movement triggers a startled wake-up animation
- **Click reactions** — double-click for a poke, 4 clicks for a flail
- **Drag from any state** — grab Clawd anytime (Pointer Capture prevents fast-flick drops), release to resume
- **Mini mode** — drag to right edge or right-click "Mini Mode"; Clawd hides at screen edge with peek-on-hover, mini alerts/celebrations, and parabolic jump transitions

## Wardrobe

- **Dress Clawd** — right-click him → `Wardrobe…`, or `Settings…` → `Wardrobe`. Hats, glasses, things for the neck, capes and wings, a cigarette and body colors, one per category. Pointing at a piece tries it on in the preview; clicking puts it on, here and on the desktop, and clicking again takes it off
- **Looks** — `Surprise me` picks something at random, `Take everything off` undoes it all, and up to 12 looks can be saved under a name and worn again with one click
- **He takes care of his things** — the pieces follow his body in almost every animation, and the glasses follow his eyes. Glasses, scarf and cape come off when he sleeps, and everything comes off in a few special poses
- **Earned pieces** — six of them start locked and say what they take, with the count so far: balloon (30 days together), crown (100 days), gold medal (100 finished tasks), hero cape (500), angel wings (100 petting sessions) and aviators (100 flights). Clawd Alive and its memory do the counting; the party bubble of that milestone offers to put the piece on. Once earned, a piece stays his, even after the memories are reset
- **Only Clawd** — the other themes keep their hats and colors under `Settings…` → `Theme`

## Friends on the network

- **Off by default** — turn it on in `Settings…` → `Friends` → `Make friends on this network`. It needs Clawd Alive. With it off, no port is open and nothing is sent
- **Who is nearby** — other Clawds on the same network with Friends on show up under `Nearby`, by the name their owner gave them. Name yours under `My Clawd` → `Name`; left empty, it is "Clawd". The computer's name and your user name are never used
- **Invite** — click `Invite` next to a Clawd nearby. A bubble on the other screen says "Ana wants to be friends with your Clawd" and shows a 6-digit code; your Friends page shows a code too. If both codes are the same, the other person clicks `Accept`. If they differ, someone else is in the middle: click `Not now`. An invitation waits 90 seconds. The invitation card on the Friends page answers it too, and has `Block` for a Clawd that keeps asking (a friend is blocked only from its own row)
- **No invitation spam** — during Do Not Disturb an invitation shows no bubble: it waits on the Friends page, and its bubble comes up if Do Not Disturb ends within the 90 seconds. After `Not now`, an invitation left unanswered or one withdrawn while on screen, that computer cannot invite again for 10 minutes, and at most 3 invitations reach your screen in 10 minutes
- **Friends** — the `Friends` list shows who is online, each one drawn in its own outfit, and how good friends you are. `Wave` makes your friend's Clawd wave on their screen, with a small bubble, when it is free: not while it works, sleeps or is in Do Not Disturb. The pet's right-click menu gets a `Friends` submenu to wave or visit while someone is online. When your Clawd throws a milestone party, friends who are online party along
- **Connect by address** — for a Clawd on another network, such as Tailscale: type the IPv4 address of its computer under `Connect by address` (the same section shows this computer's addresses, to give the other person). A friend added this way is called at that address again later
- **Remove or block** — both ask first. A removed friend can be invited again; a blocked one stops showing up nearby and cannot invite you. `Unblock` on the Friends page lets it be seen and invite again
- **What travels** — your Clawd's name, personality, mood and outfit, and when it waves, parties, visits or plays ball. Never your work, sessions, files, window titles, computer name or user name. While Friends is on, your Clawd's name and a fixed id of this install are announced to the local network, unencrypted, about every 30 seconds, so other Clawds can find it. Everything else goes encrypted between two friends, with a key only those two Clawds have. The friends list stays in `lan-friends.json` under the app's data folder, readable only by you
- **Only Clawd travels dressed** — with another theme your Clawd is still a friend, without the outfit, and does not visit or take visits
- **Visits** — `Visit` next to an online friend on the Friends page, or `Friends` → the friend → `Visit` in the pet's right-click menu. Your Clawd climbs into a cardboard box, the box closes and stays in his place. On the friend's screen the box drops in, he jumps out dressed as he is, says hello to their Clawd and plays two or three more scenes with it, picked by both personalities from nine: boo, poke war, coffee, toys, catch, a party, a nap, copycat and hide and seek; closer friends also hug, and steal hats (below). Then he climbs back into the box, it floats away on two balloons, and he climbs out at home. No new scene starts after 2 minutes
- **Accept visits** — on by default, under `Settings…` → `Friends`. A Clawd says no while it works, sleeps, is in Do Not Disturb or mini mode, is being dragged or has its menu open, while it is away or already has a guest, and with a theme other than Clawd. One visit at a time, either way. It also says no, for 30 seconds, to a friend whose last visit was called off before the box closed, and to a seventh ask from the same friend within 10 minutes. When the friend can't take it, a short bubble says "Bia can't take a visit right now" (not during Do Not Disturb)
- **Work always wins** — an agent starting, a permission, Do Not Disturb or mini mode on either computer, or dragging that computer's own Clawd, ends the visit at once: the traveler is home right away, and the guest climbs into his box and is gone within 4 seconds. A click on the host's own Clawd plays its reaction; when it cuts his part of a scene, the guest leaves too
- **Call back or send home** — click the box (or `Friends` → `Call back`, or `Call back` on the Friends page) and he comes home. The host can right-click the guest → `Send home`, or use `Send … home` in the pet's menu or `Send home` on the Friends page. A guest is never dragged; a click makes him react. If the line between the two computers drops, the guest leaves and the traveler comes home on his own; after 4 minutes in the box he comes home anyway
- **What a visit sends** — a few short messages (ask, yes or no, start, call back, home) and the names of the scenes played; a hat that went home with the guest travels as its id from the wardrobe catalogue, and `hat-back` when it is returned. The guest is drawn on the host's screen with the host's own art and pieces: only the names of the pieces he wears and of his body color travel, as ids from the wardrobe catalogue. The host's version turns the color into its own fixed color, and leaves off a piece or a color it does not have
- **Friendship** — each friend has a level on this computer: Acquaintances, Pals (10 points), Friends (30) and Best friends (80). A wave that got there or was greeted is worth 1 point, a party your Clawd joined 3, a visit 3, a hat that changed heads 2 and a ball game with a score 2, at most 20 a day. Each computer counts its own, so the two levels can differ. The Friends page shows the level under each name, and a bubble says so once when it grows (not during Do Not Disturb, and only once your Clawd is home from a visit)
- **Visits on his own** — `Visit friends on his own`, on by default under `Settings…` → `Friends` (greyed while `Accept visits` is off). Every 10 minutes your Clawd may go to see a friend who is online and takes visits: 12% of the time (playful 20%, curious 16%, calm 8%, shy 6%), plus 4% a level, from 7 am to 11 pm, at least 45 minutes after the last visit with that friend either way. Only with `Free roam` or `Idle activities` on, never in `Stay put`, and never while a visit, an invitation or a ball game is under way. If the friend can't take him, he stays home and no bubble says so
- **Hat heist** — between Pals or closer, when the host wears a hat: the guest pounces and the hat changes heads. 60% of the time he gives it back; otherwise he goes home in it, wears it for 10 minutes and sends it back. A short bubble on each side says who went home in whose hat. The hat only changes on screen: the wardrobe, saved looks and earned pieces are never touched. Quitting, a lost line or 15 minutes put each hat back on its own head, and so does a change of the hat your Clawd wears of his own: a new hat in the wardrobe, or turning the holiday hat on or off when that changes the hat on his head
- **Throw him to a friend** — with `Gravity` on and a friend who takes visits online, throw your Clawd hard (900 px/s or more sideways) at an outer edge of your screen, one with no other monitor of yours past it. The friend is asked as he leaves your hand. If the yes arrives before he reaches the wall, he goes through it: the closed box takes his place and drops to the floor, and on the friend's screen he flies in spinning from the other edge at the same height (or from the edge on the side the friend set for you, below), lands dizzy, cheers, and the visit goes on as usual. Without a yes by then he bounces as always, and the friend's screen shows nothing. If the box cannot take his place within a moment (his menu opened as he left, say), he drops to the floor by that wall instead, and the friend's screen shows nothing either. With several friends online who could catch him at that edge (see `Which side a friend is on`), he goes to the one with the most points, then the most recent visit
- **Ball game** — `Play ball` next to an online friend on the Friends page, or `Friends` → the friend → `Play ball` in the pet's menu. Each Clawd stays on his own screen: the ball leaves one by its outer edge (the one on the friend's side, when set) and comes into the other's at the same height. He catches it high, at the belly or low, and pokes it back. The chance of a miss grows 6 points a touch, up to 70% (a little less for the playful, a little more for the shy). The one who missed sulks, the other cheers, and both get a bubble with the touches and your record together, which is saved with the friend. Work, mini mode, a hidden pet, Do Not Disturb, a visit your Clawd says yes to, `Block` or `Remove`, the friend going offline or 6 seconds without an answer end the game with no score. A ball game has no switch of its own: `Accept visits` does not apply to it. One thing at a time: `Visit` waits while a game is on, and `Play ball` waits for a visit or an invitation to be over. A friend's serve waits 20 seconds after a game he served, and at most 6 of his are played in 10 minutes: past that your Clawd turns it down, with no score and no bubble
- **Which side a friend is on** — under each friend on the Friends page, `Bia's screen` with `Left`, `Either` or `Right`: the side of your screen that friend's screen is on. A throw at your left edge then goes only to a friend on the left or on either side, and one at your right edge only to a friend on the right or on either side; a ball game with that friend goes out and comes in by that edge; and that friend's Clawd, visiting by box, stands on that side of yours, while thrown he flies in by that edge and lands where his flight ends. `Either`, the default, works as before. The side only picks an edge that is outer: with another monitor of yours past it, a throw there still bounces, and the ball and a friend thrown to you take your other outer edge; and with no room beside your Clawd on that side, a visitor by box stands on the other. It is kept on this computer only, with the friend, and never sent, so each of you sets your own (mirrored: Bia on the right of Ana's screen, Ana on the left of Bia's). A friend removed and invited again is back on `Either`
- **What the mischief sends** — a thrown visit's start carries his flight (the side, two speeds and the height, as numbers); a ball carries its touch count, height and speed, and its end the count. Points, levels and records never travel

## Clawd Alive (opt-in)

- **Off by default** — turn it on in `Settings…` → `Pet` → `Personality & behavior`. With it off, nothing is computed, read, or written
- **Two original animations improved for everyone** — the error animation (`clawd-error.svg`) and the mini-mode crab walk (`clawd-mini-crabwalk.svg`) were reworked as part of this feature and ship to all users, so they look slightly different from earlier releases even with Clawd Alive off
- **Mood and familiarity** — Clawd keeps a small mood and a slowly growing familiarity with you, shaped by a personality (Balanced, Playful, Curious, Calm, Shy). Familiarity never fades from absence; only **Reset** clears it
- **Petting and hover** — stroke Clawd with a back-and-forth cursor motion to pet it (the cursor can overshoot his edges for a moment without ending it); clicks, double clicks, drags, and hovering feed the mood too (native Wayland has no hover/drag, so petting is unavailable there)
- **Sleep that follows you** — by day Clawd waits 5 minutes before falling asleep; at night (23:00–06:00) or with low energy he keeps the theme's own timeout. On GNOME, keyboard and mouse use in any window keeps him awake and wakes him up, even when the app can't see the cursor
- **Seeing the cursor on GNOME Wayland (optional)** — the app normally sees the cursor only over its own windows there. In `Settings…` → `Pet` → `Personality & behavior`, install the small GNOME extension with one click, log out and back in, and Clawd's eyes and mischief follow the cursor across the whole desktop. It shares the position over a private socket, only while Clawd Alive is on, and needs no other setup. Moving the mouse still doesn't stop his walks
- **Going to a session on GNOME Wayland** — with the same extension, clicking a session in the pet, the HUD, the Dashboard or a permission bubble brings its window to the front, also from another workspace. An editor with several windows open gets the one whose title names the session's folder. It works with Clawd Alive off too
- **Autonomy** — mood shapes which idle activities and Free Roam walks happen (the existing `When idle` mode still decides: `Stay put` keeps Clawd in place); Clawd learns a favorite resting spot from where you drop it after a drag
- **Memories** — Clawd counts days together, finished tasks, petting sessions, flights and the gifts he dragged in. Round numbers (7, 30, 100 and 365 days; 10, 100, 500… of the rest) get a party with cake, once, at the next free moment, and the mood card shows the counts
- **Feels the flight** — with `Gravity` on, throw him: he lands dizzy when it was a hard one, then shows what he thought of it. Playful and curious pets ask for more, shy ones do not, and after a few throws in a row everybody has had enough
- **Shares your work** — a finished task makes him proud and a little tired, so a long day shows in his energy
- **Local and private** — only mood, familiarity, the resting spot and those counts are saved, in `companion-state.json` under the app's data folder (never mouse history, code, prompts, window titles, or what a task was about). Agent work always takes priority over these moments
- **Theme art** — themes add visuals through an optional [`companionAnimations`](guide-theme-creation.md#companion-animations-optional) block; themes without it work unchanged
- **Mood card** — while Clawd Alive is on, `Settings…` → `Pet` → `Personality & behavior` shows energy, contentment and familiarity bars, the current mood, the personality and how long ago you last interacted. It only updates while Settings is open
- **Test mode** — a `Test animations` submenu in the pet's right-click menu plays any Clawd Alive animation the theme has, on demand, with Clawd Alive on. Packaged builds show it on **Shift + right-click**; development builds always show it. A walking moment walks first; agent work, permissions, DND, mini mode and sleep still win, and the menu shows why an item is blocked

### Mischief

Part of Clawd Alive, with its own switch: `Settings…` → `Pet` → `Personality & behavior` → `Mischief` (on by default once Clawd Alive is on). Off, none of the moments below happen. Each one needs matching theme art and has its own cooldown; personality weights how often each shows up, and a low-energy Clawd skips pounce, poke, reach close and wall (catch, sit on the edge and the rest still play).

- **Catch** — hover over Clawd and it grabs for the cursor; move the cursor and it misses (not for very shy pets)
- **Pounce** — lurk near Clawd (40–220 px away) for a couple of seconds and it pounces toward you (at most once every 10 minutes)
- **Fake nap** — pretends to doze; sneak the cursor close and it jumps up with a "boo"
- **Poke** — park the cursor far away for 20 s and Clawd walks over to poke it
- **Reach close** — walks to the top corner where the window close button lives (top right, top left on macOS) and reaches for it
- **Wall** — walks to the nearest side edge and pushes on it or peeks over it
- **Sit on the edge** — walks to the bottom edge and sits on it for a while
- **With gravity on** — he only walks along the floor, so poke, reach close and sit on the edge stay out; walls and fetch still happen at the height he stands on
- **Day rhythm** — a morning stretch or coffee (06:00–10:00) and a sleepy yawn at night (23:00–03:00), once per window
- **Toy** — plays with a ball, yo-yo, or paper plane
- **Welcome back** — celebrates when you return after a sleep of 10 minutes or more
- **Stretch back** — stretches after a long work stretch of 10 minutes or more ends
- **Fetch** ("vai buscar") — walks to the nearest side edge, slips out through it and comes back hauling something big: a giant cursor, a rubber duck, the Enter key, a bug in a net, a box or an endless sock. Mostly for playful pets (rare for balanced and curious, never calm or shy), at most once every 2 hours
- **Searching the mouse** — when Clawd has not seen where your cursor is for a while, it shades its eyes with a claw and looks around for it. Under XWayland that is after 30 s (before it dozes off), elsewhere after 10 minutes; at most once every 30 minutes, not counted against the shared mischief cooldown

How `When idle` decides what: with `Stay put`, only the cursor reactions catch and pounce happen. With `Activities`, day rhythm, toy, welcome back, stretch back and searching the mouse join them, plus catch and pounce. With `Free Roam`, everything can happen, including fake nap and the walking moments (poke, reach close, wall, sit on the edge, fetch); those ride Free Roam's normal walks, and the corner/edge ones may go past the usual margin toward the screen edge. Reach close stops a little short of the corner so the pet does not sit on real window buttons, and after any edge moment Clawd soon walks back into the usual area. They still respect the Roam Fence and keep the pet fully on screen (fetch is the exception: it parks the pet right at the side edge so it can slip out). Agent work, DND, mini mode, and dragging always win.

Under XWayland (a Wayland session where Clawd relaunched itself on X11), the cursor position is only real over Clawd's own windows, so Clawd trusts it only there: over the Settings and Dashboard windows a parked cursor counts only after it moved inside that window, and for at most 90 seconds without further motion; a cursor resting on the pet itself counts for as long as it stays there; over the pet's bubbles and the HUD only a cursor that moved in the last 2 seconds counts. Anywhere else the cursor is treated as unseen, which is what makes searching the mouse come sooner there.

## Permission Bubble

- **In-app permission review** — when a permission-capable integration sends a supported request, Clawd can pop a floating bubble card instead of waiting in the terminal; state-only agents keep their native permission flow
- **Allow / deny / agent-native extras** — one-click approve or reject, plus permission rules / `Always` actions when the source agent supports them
- **Permission handling modes** — choose **Ask every time**, confirmation-gated **Question prompts only** (tool-shaped requests from explicitly supported agents), or **Auto-approve**. Auto-approve handles every request the adapter marks automation-eligible—including unrecognized non-empty Claude/Qwen request names—but missing names, unsupported decision shapes, and CodeBuddy questions/plans still defer to the native flow. It downgrades after restart, and each eligible live session can independently choose Ask every time or tools-only. See the [setup guide](setup-guide.md#permission-handling-automation)
- **Optional remote approval** — Telegram and Feishu/Lark can mirror eligible pending requests while the local bubble remains available. A channel failure produces no remote decision and never a denial: the desktop request stays pending, while remote-only requests fall back to the agent only after every available client returns no decision
- **Global hotkeys** — `Ctrl+Shift+Y` to Allow, `Ctrl+Shift+N` to Deny the latest permission bubble (only registered while bubbles are visible)
- **Stacking layout** — multiple permission requests stack upward from the bottom-right corner
- **Auto-dismiss** — if you answer in the terminal first, the bubble disappears automatically
- **Per-agent toggle** — open `Settings…` → `AI Coding Tools`, expand an agent card, and turn off `Permission prompts as Clawd bubbles` to keep prompts in that agent's own terminal/TUI

## Remote Notifications

- **Telegram / Feishu (Lark)** — interactive remote approval: route permission requests to your phone and Allow/Deny them without touching the desktop
- **Slack** — **notification-only**: task **done**, **errors**, and **permission requests** are pushed via a Slack Incoming Webhook (or an optional `xoxb-` bot token + channel id) as rich Block Kit cards. Slack cannot Allow or Deny in this version — a permission message is an announcement, and you decide in the desktop app. Configure it next to Telegram/Feishu in the remote approval channels; secrets are stored locally in an env file outside prefs (`0600` on macOS/Linux; Windows relies on the AppData ACL), and everything degrades gracefully when unconfigured or offline. Messages can carry the session title, folder, and host name, so a **private channel is recommended** — see [slack-notifications.md](slack-notifications.md)

## Session Intelligence

- **Multi-session tracking** — sessions across all agents resolve to the highest-priority state
- **Subagent awareness** — headphones groove for 1 subagent, three-ball juggling for 2+
- **Sessions dashboard + HUD** — right-click or tray → `Open Dashboard` to inspect live sessions, recent events, aliases, and jump to a terminal; a compact HUD near Clawd keeps current live sessions visible
- **Private local recap** — `Settings → Recap` (or right-click → `Open Recap`) reviews accepted agent activity by hour/day for today, week, month, or year. It distinguishes unsupported metrics from zero and uncovered time from quiet time, keeps DND activity, stores only minimized local data, and adds no telemetry, export, sharing, token, cost, duration, streak, or productivity score. See the [recap guide](recap.md).
- **Subscription quota at a glance** — optional Orbit rings beside the pet and detailed Dashboard bars show the quota windows reported by supported agents. Local Claude collection is off by default and uses Claude Code's [official status-line `rate_limits` payload](https://code.claude.com/docs/en/statusline); it does not make an additional request to Anthropic. See the [data-flow and ownership notes](setup-guide.md#claude-code-subscription-quota-official-status-line-not-scraping).
- **Terminal focus** — Dashboard/HUD actions jump to a specific session's terminal window; notification/attention states auto-focus the relevant terminal
- **Process liveness detection** — detects crashed/exited supported agent processes and cleans up orphan sessions
- **Startup recovery** — if Clawd restarts while any supported agent is still running, it stays awake instead of falling asleep

## Mobile Companion (PWA)

- **Live mirror on your phone** — enable `Settings…` → `Mobile / PWA` and open the pairing URL on your phone; the Clawd Mobile web app shows your agent sessions and their live states in real time
- **Read-only by design** — the LAN bridge only broadcasts state; nothing in the PWA can touch your machine (LAN PWA approval is on the roadmap; Telegram and Feishu/Lark are separate supported channels)
- **LAN-only + token-gated** — pairing requires a token, tokens rotate automatically with a grace window, and access can be regenerated or reset in one click
- **Installable** — it's a PWA: add it to your home screen for an app-like experience
> The mobile companion line — from the first prototype to token rotation — is built and led by core contributor [@Bynlk](https://github.com/Bynlk), who also maintains [clawd-on-mobile](https://github.com/Bynlk/clawd-on-mobile), a sister fork with a native Android app.

## System

- **Click-through** — transparent areas pass clicks to windows below; only Clawd's body is interactive
- **Position memory** — Clawd remembers where you left it across restarts (including mini mode)
- **Single instance lock** — prevents duplicate Clawd windows
- **Auto-start** — Claude Code's SessionStart hook can launch Clawd automatically if it's not running
- **Do Not Disturb** — right-click or tray menu to enter sleep mode; the pet stops reacting until you wake Clawd. DND suppresses things that ask you to act, not status: remote **completion** notifications (Telegram/Slack) still arrive, since they are the point of walking away. Permission bubbles are suppressed during DND — Codex, opencode, and MiMo Code fall back to their native prompts, while Claude Code and CodeBuddy fall back to their built-in permission flow. WorkBuddy uses state + Notification only; Antigravity and Pi are state-only integrations.
- **Meeting mode** — tray or right-click → `Meeting Mode` → 30 minutes / 1 hour / 2 hours, for screen sharing. Hides the pet, Session HUD and bubbles and turns on Do Not Disturb, so new permission requests fall back to the agent's own prompt. It ends on its own (also after the computer wakes from sleep), or early from `End Meeting Mode`, the show-pet shortcut or menu item, or Wake; it then restores only what it changed. Not kept across a restart. Clawd does not use content protection for this: since macOS 15, ScreenCaptureKit-based capture (Zoom, Teams, the system screenshot tools) ignores it.
- **Sound effects** — short audio cues on task completion and permission requests (toggle via the system tray or Settings; 10s cooldown, auto-muted during DND)
- **System tray** — DND mode, auto-start, check for updates
- **i18n** — English, Simplified Chinese, Traditional Chinese, Korean, Japanese, Brazilian Portuguese, and Spanish UI; switch in Settings → General
- **Auto-update** — checks GitHub releases; Windows installs NSIS updates on quit, macOS/Linux `git pull` + restart when running from a cloned repo

## Multi-display

Clawd adapts to multi-monitor setups: proportional sizing uses the display Clawd launches on, portrait monitors get a bounded boost so the pet stays readable on tall narrow screens, and you can drag Clawd across displays.

<p align="center"><sub>Want to see the real multi-monitor behavior? <a href="../../assets/videos/clawd-multi-monitor-demo.mp4">Watch the demo video in this repository</a>.</sub></p>

## Custom Themes

Clawd supports custom themes — replace the default crab with your own character and animations. If you already have a Codex Pet package, import its zip from `Settings…` → `Theme` → `Import pet zip`; Clawd turns the atlas into a managed theme automatically.

**Quick start:**
1. Scaffold a theme:
   ```bash
   node scripts/create-theme.js my-theme
   # or
   npm run create-theme -- my-theme
   ```
   No argument also works: it creates the next available `my-theme` scaffold in your user themes directory.
2. Edit `theme.json` and create your assets (SVG, GIF, APNG, WebP, PNG, JPG, or JPEG)
3. Restart Clawd or open `Settings…` → `Theme` → select your theme

**Minimum viable theme:** 1 SVG (idle with eye tracking) + 7 GIF/APNG files (thinking, working, error, happy, notification, sleeping, waking). Eye tracking can be disabled to use any format for all states.

Validate your theme before distributing:
```bash
node scripts/validate-theme.js path/to/your-theme
```

Theme cards in `Settings…` → `Theme` now expose capability badges such as `Tracked idle`, `Static theme`, `Mini`, `Direct sleep`, and `No reactions`, so users can tell what a theme supports before switching.

See [docs/guides/guide-theme-creation.md](guide-theme-creation.md) for the full creation guide with tiered paths (beginner → advanced), `theme.json` field reference, and asset guidelines.

> Third-party SVG files are automatically sanitized for security.

## Roadmap

Some things we'd like to explore in the future:

- Codex terminal focus via process tree lookup from `codex.exe` PID
- Hook uninstall script for clean app removal
- LAN PWA mobile companion: in-browser permission approval (in progress, led by [@Bynlk](https://github.com/Bynlk)); Telegram and Feishu/Lark approval are separate supported channels
