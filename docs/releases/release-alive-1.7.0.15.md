Clawds find each other on the network.

Based on [rullerzhou-afk/clawd-on-desk](https://github.com/rullerzhou-afk/clawd-on-desk), AGPL-3.0. This is a fan fork, not an official release.

### Install (Ubuntu / Debian, x64)

```bash
wget https://github.com/AllanOliveiraM/clawd-on-desk/releases/latest/download/clawd-alive-amd64.deb
sudo apt install ./clawd-alive-amd64.deb
```

It replaces an installed official `clawd-on-desk` and keeps your settings. Restart Clawd afterwards. `SHA256SUMS` covers both file names; they are the same package.

### Friends

Settings → Friends → `Make friends on this network`. It needs Clawd Alive on.

- **Nearby** — other Clawds on the same network with Friends on show up by the name their owner gave them. Give yours a name on the same page.
- **Invite** — a bubble on the other screen asks to be friends and shows a 6-digit code. Your page shows one too. Same code on both screens: the other person clicks `Accept`. Different codes: click `Not now`. The invitation card on the Friends page also has `Block`, for a Clawd that keeps asking.
- **Wave** — your friend's Clawd waves on their screen when it is free: not while it works, sleeps or is in Do Not Disturb. While a friend is online, the right-click menu has a `Friends` submenu for it.
- **Party together** — when your Clawd throws a milestone party, friends who are online party along.
- **Connect by address** — for a friend on another network, such as Tailscale: type the IPv4 address of their computer.

### Privacy

- **Off by default** — with it off, no port is open and nothing is sent.
- **What travels** — your Clawd's name, personality, mood and outfit, and when it waves or parties. Never your work, sessions, files, window titles, computer name or user name.
- **Announced in the open** — while Friends is on, your Clawd's name and a fixed id of this install are announced to the local network, unencrypted, about every 30 seconds, so other Clawds can find it.
- **Encrypted** — everything else between two friends goes encrypted with a key only those two Clawds have.
- **No invitation spam** — during Do Not Disturb an invitation waits on the Friends page instead of in a bubble. After `Not now`, an invitation left unanswered or one withdrawn while on screen, that computer cannot invite again for 10 minutes, and at most 3 invitations reach your screen in 10 minutes.

Guest networks keep devices apart, so Clawds there do not see each other. With `ufw` active, open the ports on both computers: `sudo ufw allow 23390:23394/tcp` and `sudo ufw allow 23395/udp`.

Visits, a Clawd going to a friend's screen, come in the next version.

`Check for updates` in this build looks at this fork's releases.
