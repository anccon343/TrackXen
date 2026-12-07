# TrackXen PTZ: a Bitfocus Companion module

Runs a PTZ camera from Companion over VISCA (BirdDog P400, PTZOptics, Sony), with nothing else needed,
and adds TrackXen's tracking buttons while TrackXen runs. What it does for the user is in
[companion/HELP.md](companion/HELP.md) (Companion shows it as the module's help) and in the
[user guide, section 7](../docs/user-guide.md#7-buttons-on-a-stream-deck-bitfocus-companion).

## Layout

| File | What it does |
|---|---|
| `src/visca.js` | VISCA messages, and the camera link over UDP (Sony VISCA over IP, or plain VISCA). Every command is sent at once, never queued behind an unanswered one; one the camera doesn't acknowledge is sent again (a move twice, a stop three times), and a newer command on the same axis replaces an older one still waiting, so a lost move is never sent after its stop. A power inquiry every 2 s tells whether the camera answers. |
| `src/trackxen.js` | The link to TrackXen's HTTP API: `GET /api/companion` every second (cameras, addresses, tracking status), `POST /api/command`. The camera is matched by its address, or chosen. |
| `src/control.js` | Which way a move or preset goes: through TrackXen's `manual` and `preset` commands while it is linked (repeated every 150 ms while held; TrackXen stops the camera when the repeats stop), else straight to the camera. The way is kept for the whole move; if TrackXen goes away during it, the move goes on directly. |
| `src/definitions.js` | Actions, feedbacks, variables and the ready-made buttons. |
| `src/config.js`, `src/instance.js`, `src/main.js` | The connection's settings, and the Companion connection itself. |
| `test/` | Tests with a fake camera (UDP) and a fake TrackXen (HTTP) on this computer. |

## Building

Node 18 or newer, and Yarn 4 through corepack (`corepack enable`):

```
yarn install
yarn test
yarn package
```

`yarn package` writes `pkg.tgz`, which Companion imports with **Modules → Import module package**. The
release build (`.github/workflows/release.yml`) attaches it to each release as
`TrackXen-Companion-<version>.tgz`.

It uses `@companion-module/base` 1.4, which runs on Companion 3.0 and newer.
