Friends get up to mischief: they grow closer, drop by on their own, steal hats, get thrown across screens and play ball.

Based on [rullerzhou-afk/clawd-on-desk](https://github.com/rullerzhou-afk/clawd-on-desk), AGPL-3.0. This is a fan fork, not an official release.

### Install (Ubuntu / Debian, x64)

```bash
wget https://github.com/AllanOliveiraM/clawd-on-desk/releases/latest/download/clawd-alive-amd64.deb
sudo apt install ./clawd-alive-amd64.deb
```

It replaces an installed official `clawd-on-desk` and keeps your settings. Restart Clawd afterwards. `SHA256SUMS` covers both file names; they are the same package.

### Friendship

- **Levels** — each friend has one on your computer: Acquaintances, Pals (10 points), Friends (30) and Best friends (80). The Friends page shows it under the name, and a bubble says so when it grows.
- **Points** — a wave that got there or was greeted 1, a party your Clawd joined 3, a visit 3, a stolen hat 2, a ball game 2, at most 20 a day. Each computer counts its own, and points never travel.
- **Closer friends do more** — Pals can steal hats during a visit, and Friends also hug.

### Visits on his own

`Visit friends on his own`, on by default under Settings → Friends. Every 10 minutes, from 7 am to 11 pm, your Clawd may go to see a friend who is online: more often if he is playful or curious, and the closer the friend, the more often. At least 45 minutes between visits with the same friend. Never in `Stay put`, and never while something else is going on. If the friend can't take him, he just stays home.

### Hat heist

When the host wears a hat, the guest may pounce and take it. Most of the time he gives it back; sometimes he goes home in it for 10 minutes. It only changes on screen: your wardrobe, saved looks and earned pieces are never touched, and quitting, a lost line or 15 minutes put every hat back on its own head.

### Throw him to a friend

With `Gravity` on, throw your Clawd hard at the outer edge of your screen while a friend is online. If the friend says yes before he hits the wall, he goes through it and flies in spinning on the friend's screen, lands dizzy, and the visit goes on as usual. Without a yes by then he bounces as always; and if his box cannot take his place at home within a moment, he drops to the floor by the wall instead. The edge between two of your own monitors never sends him away.

### Ball game

`Play ball` next to an online friend, on the Friends page or in the pet's `Friends` menu. Each Clawd stays on his own screen and the ball flies from one to the other. Every touch makes a miss more likely. At the end both get a bubble with the touches and your record together. Work, Do Not Disturb, a visit your Clawd says yes to, `Block` or `Remove` end the game with no score. The game has no switch of its own: `Accept visits` does not apply to it. A friend who serves again and again is turned down, with no score and no bubble: for 20 seconds after each game he served, and once 6 of his serves were played in 10 minutes.

### Privacy

- **What the mischief sends** — a thrown visit's start carries his flight (side, speed, height); a hat that went home with a friend travels as its id from the wardrobe catalogue; the ball carries its touch count, height and speed. Points, levels and records stay on your computer.
- **The rest as in 1.7.0.16** — your Clawd's name and a fixed id of this install are announced on the local network so other Clawds can find it; everything between two friends goes encrypted. Never your work, sessions, files, window titles, computer name or user name.

`Check for updates` in this build looks at this fork's releases.
