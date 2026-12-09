# ELEVEN

A premium 3D browser football game: always 11 v 11, single player against intelligent AI, and real online multiplayer with up to three human players per side. Original clubs, kits, stadium and identity — no licensed assets.

## Play

```bash
npm install
npm start
```

Open `http://localhost:3000`. The Node server hosts both the static game and the authoritative WebSocket server, so single player and online always use the same origin.

Set `PORT` to change the port (defaults to `3000`).

## Modes

- **Play** — instant 11 v 11 with Aurelia FC against Northgate United.
- **Single Player** — choose clubs, formation, tactics, difficulty and match length.
- **Online** — create a public or private room, share the 5-letter code, pick a side and one of three slots, choose a position, ready up and let the host start. Empty slots and disconnected players are taken over by AI.
- **Practice** — finishing, passing, dribbling, defending, set pieces and penalties.

## Controls

| Action | Keyboard |
| --- | --- |
| Move | `W` `A` `S` `D` / arrow keys |
| Sprint | `Shift` |
| Short pass | `E` |
| Through ball | `R` |
| Cross | `Q` |
| Lofted pass | `F` |
| Shoot (hold to charge) | `Space` |
| Power shot | `Z` |
| Finesse shot | `T` |
| Chip shot | `Y` |
| Tackle | `X` |
| Slide tackle | `C` |
| Switch player | `V` |
| Second defender | `G` |
| Skill move | `B` |
| Pause | `Esc` |

Every key can be rebound in **Settings**. Touch devices get a virtual stick, shoot (hold for power), pass, through ball and a combined sprint/skill or sprint/tackle button that switches with attack and defence. HUD scale is adjustable.

## Rules and simulation

The shared engine in `src/shared/sim.js` runs at 60 Hz and is used by single player and by the server. It covers ball physics, passing, shooting, headers, volleys, goalkeeper saves, tackles, fouls, yellow and red cards, free kicks, penalties, offside, throw-ins, corners, goal kicks, halftime, added time and full time. Matches are 11 v 11 at all times; AI fills every position without a human.

Online uses client-side prediction for your own player, server reconciliation and interpolation of 20 Hz snapshots. The server is authoritative for the ball, goals and the clock.

## Project layout

```
index.html, styles.css      UI shell and premium interface
src/main.js                 screens, routing, net events
src/game.js                 single-player, practice and online sessions
src/shared/sim.js           deterministic 11 v 11 match engine
src/shared/data.js          clubs, formations, difficulties, attributes
src/render/world.js         Three.js stadium, players, animation, cameras
src/input.js                keyboard, touch, bindings, settings storage
src/net.js                  WebSocket client, prediction, interpolation
src/ui.js                   HUD, lobby, screens, toasts
server/index.js             static host + authoritative multiplayer
vendor/three.module.js      Three.js 0.160 (local, no CDN)
```

## Deploy

**Render** — push the repository, then create a Blueprint from `render.yaml` (or a Web Service with build `npm ci --omit=dev` and start `npm start`). The service is a WebSocket-capable Node web service; set `PORT` only if your host requires it.

**GitHub Pages (static only)** — publish the repository root. Online play needs the Node server: open **Settings**, set the server URL to your deployed server and reload. Single player and practice work without a server.

## Credits

Original ELEVEN clubs, kits, badges, stadium and UI. Built with Three.js (MIT). No EA, FIFA, FC or club trademarks are used.
