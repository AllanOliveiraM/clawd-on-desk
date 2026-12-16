Clawds visit each other, in a cardboard box.

Based on [rullerzhou-afk/clawd-on-desk](https://github.com/rullerzhou-afk/clawd-on-desk), AGPL-3.0. This is a fan fork, not an official release.

### Install (Ubuntu / Debian, x64)

```bash
wget https://github.com/AllanOliveiraM/clawd-on-desk/releases/latest/download/clawd-alive-amd64.deb
sudo apt install ./clawd-alive-amd64.deb
```

It replaces an installed official `clawd-on-desk` and keeps your settings. Restart Clawd afterwards. `SHA256SUMS` covers both file names; they are the same package.

### Visits

Settings → Friends → `Visit` next to a friend who is online, or right-click Clawd → `Friends` → the friend → `Visit`. Both Clawds need Clawd Alive on and the Clawd theme.

- **By mail** — your Clawd climbs into a cardboard box, and the closed box stays in his place. On your friend's screen the box drops in and he jumps out, dressed as he is.
- **Ten things to do together** — a hello, then two or three of: boo, poke war, coffee, toys, catch, a party, a nap, copycat, and hide and seek. Both personalities pick which.
- **Back home** — after the scenes (never much more than 2 minutes) he climbs back into the box, it floats away on two balloons, and he climbs out at home.
- **Call back, send home** — click the box to call him back. The host can right-click the guest → `Send home`. Both are also in the `Friends` submenu and on the Friends page.
- **Work always wins** — an agent starting, a permission, Do Not Disturb or dragging its own Clawd, on either computer, ends the visit at once: your Clawd is home right away, and a guest is gone within 4 seconds. A click on the host's own Clawd plays its reaction (when it cuts his part of a scene, the guest leaves too). Clicking the guest only makes him react.
- **Accept visits** — on by default, under Settings → Friends. A Clawd that is busy, asleep or in Do Not Disturb says no, and a short bubble on your screen says so.

### Privacy

- **What a visit sends** — a few short messages (ask, yes or no, start, call back, home) and the names of the scenes played. The guest is drawn with the other computer's own art: what travels is the names of the pieces he wears and his body color, as an id from the wardrobe catalogue, which the other computer turns into its own fixed color.
- **The rest as in 1.7.0.15** — your Clawd's name and a fixed id of this install are announced on the local network so other Clawds can find it; everything between two friends goes encrypted. Never your work, sessions, files, window titles, computer name or user name.

### Also for friends

- **Unblock** — a blocked Clawd can be unblocked on the Friends page.
- **Inviting…** — the Clawd you invite shows "Inviting…" with `Cancel` until the code is there.
- **Wave from the menu** — when it doesn't get there, a short bubble says so.
- **After sleep** — a friend that left while the PC slept no longer looks online.
- **Nearby** — only Clawds on this computer's own networks show up.

`Check for updates` in this build looks at this fork's releases.
