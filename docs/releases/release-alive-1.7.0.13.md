Clawd Alive catches up with the official app (1.7.0 and everything merged after it) and learns to remember.

Based on [rullerzhou-afk/clawd-on-desk](https://github.com/rullerzhou-afk/clawd-on-desk), AGPL-3.0. This is a fan fork, not an official release.

### Install (Ubuntu / Debian, x64)

```bash
wget https://github.com/AllanOliveiraM/clawd-on-desk/releases/latest/download/clawd-alive-amd64.deb
sudo apt install ./clawd-alive-amd64.deb
```

It replaces an installed official `clawd-on-desk` and keeps your settings. Restart Clawd afterwards. `SHA256SUMS` covers both file names; they are the same package.

### New in Clawd Alive

- **Memories** — days together, finished tasks, petting sessions, flights and gifts, counted on this computer only. Round numbers get a party with cake, and the mood card in Settings shows the counts.
- **Feels the flight** — turn on `Gravity` in Settings → Pet and throw him. He lands dizzy, then tells you what he thought of it, depending on his personality.
- **Shares your work** — a finished task makes him proud and a little tired.
- **On the ground** — with gravity on, walls, fetching and favorite spots work along the floor.

### Linux and GNOME

- **Sessions come to the front on GNOME Wayland** — clicking a session now raises its window, from any workspace, through the optional Clawd extension (Settings → Pet → See the cursor everywhere). After updating, log out and back in once so GNOME loads the new extension.
- **No more crash report after a shutdown** — logging out or shutting down made the app abort, which Ubuntu reported at the next login. It now saves mood, position and the day's recap, and leaves.
- **A full disk no longer disturbs event handling** — it only costs log lines.
- `lifecycle-debug.log` tells when Clawd started, how the previous run ended and what died in between.

### From the official app

Gravity and throwing, Multiple Pets, Meeting Mode, several Claude Code and Codex profiles, jump hosts for Remote SSH, Qoder and CodeBuddy improvements, and many fixes: see the official notes for [1.6.0](https://github.com/rullerzhou-afk/clawd-on-desk/releases/tag/v1.6.0) and [1.7.0](https://github.com/rullerzhou-afk/clawd-on-desk/releases/tag/v1.7.0).

`Check for updates` in this build looks at this fork's releases.
