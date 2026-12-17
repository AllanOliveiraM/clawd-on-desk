Tell your Clawd which side of your screen each friend is on: throws, the ball and visitors then come and go by that side.

Based on [rullerzhou-afk/clawd-on-desk](https://github.com/rullerzhou-afk/clawd-on-desk), AGPL-3.0. This is a fan fork, not an official release.

### Install (Ubuntu / Debian, x64)

```bash
wget https://github.com/AllanOliveiraM/clawd-on-desk/releases/latest/download/clawd-alive-amd64.deb
sudo apt install ./clawd-alive-amd64.deb
```

It replaces an installed official `clawd-on-desk` and keeps your settings. Restart Clawd afterwards. `SHA256SUMS` covers both file names; they are the same package.

### Which side a friend is on

Under each friend on Settings → Friends, `Bia's screen`: `Left`, `Either` or `Right`, the side of your screen that friend's screen is on.

- **Throws** — a throw at your left edge goes only to a friend on the left or on either side, and one at your right edge only to a friend on the right or on either side. Among them, the most points and then the latest visit still decide.
- **Ball game** — the ball goes out and comes in by the edge on that friend's side.
- **Visits** — that friend's Clawd, coming by box, stands on that side of yours; thrown, he flies in by that edge and lands where his flight ends.
- **As before when it can't** — `Either`, the default, works exactly as in 1.7.0.17. The side only picks an edge with no monitor of yours past it: at the seam between two of your monitors a throw still bounces, and the ball and a friend thrown to you take your other outer edge. A visitor with no room on that side stands on the other.
- **Yours only** — the side is kept on your computer with the friend and never sent, so each of you sets your own (mirrored: Bia on the right of Ana's screen, Ana on the left of Bia's). A friend removed and invited again is back on `Either`.

### Privacy

As in 1.7.0.17: nothing new travels. Your Clawd's name and a fixed id of this install are announced on the local network so other Clawds can find it; everything between two friends goes encrypted. Never your work, sessions, files, window titles, computer name or user name.

`Check for updates` in this build looks at this fork's releases.
