# Hoodlum Fighter: design and architecture

<p align="center">
  <img src="images/gameplay.jpg" alt="Cross-section view: the U-boat at periscope depth under a convoy at dusk, a hit trawler burning" width="820">
</p>

This document describes how the game plays and how the code is built.
[USAGE.md](USAGE.md) covers playing and configuring it,
[INSTALL.md](INSTALL.md) building and deploying it, and
[SECURITY.md](SECURITY.md) the hardening.

## 1. Game design

### Inspiration and aim

Hoodlum Fighter is an original arcade game in the spirit of the early
submarine games: the periscope shooting gallery of the 1970s coin-ops
(lead the target, rescue divers) and the tactical convoy attack of the
mid-80s home computer simulations (depth, battery and noise against the
risk of detection, then depth charges when you are found). A round should
take minutes, not hours, and be playable with a keyboard, a gamepad or a
touch screen.

### The view

The playfield is a **side-on cross-section** of the sea: sky and coast at
the top, the surface, the water column with its thermal layer, and the
seabed. The camera follows the boat and leads a little in the direction it
faces. A **sonar strip** at the top of the HUD shows the whole level at
once, so you always know where the convoy and the escorts are.

Raising the **periscope** (between 6 and 18 m) switches to a magnified
view of the surface through a lens with a reticle, range scale and a data
panel (target class, tonnage, draught, range, speed, course, bearing,
depth and the torpedo depth setting). The view zooms in as the scope
rises.

<p align="center">
  <img src="images/periscope-storm.jpg" alt="Periscope view in a gale: a corvette in the reticle, the data panel and a firing solution" width="820">
</p>

### Attacking

* Torpedoes run straight ahead at 135 m/s simulation speed for at most
  1150 m. They can be launched from the surface down to **40 m**. Four
  tubes reload one at a time.
* After launch a torpedo **climbs** (38 m/s) from the launch depth to its
  **running depth**. It hits a ship only if, while it is under the hull,
  it runs shallower than the ship's draught + 1 m. A deep shot at close
  range therefore passes under the target before it has climbed.
* Through the periscope the target is **identified**. The torpedo computer
  then sets the running depth to just under the keel line (draught − 2.5 m,
  between 2.5 and 12 m). Unidentified targets get a shallow 4 m setting.
  Deep settings pass *under* shallow escorts (a trawler draws 5 m, a
  motor launch 2 m) and hit the deep-draught merchant behind them.
* The fire control solution (`World.solution`) simulates the torpedo
  against every ship on the line of fire and reports the run time, whether
  it is in range, too close, blocked by another hull, or would run under.
  On easy settings this is shown as a ghost target and a dashed track.
* Motor launches are too shallow for torpedoes; surfaced, the **deck gun**
  deals with them and with damaged ships.
* Sinking ships break their back, list, burn and leave flotsam; their
  tonnage counts towards the level **quota**.

### Being hunted

Escorts (trawler, corvette, destroyer, frigate, motor launch) and
aircraft (patrol plane, radar bomber, blimp) hunt the boat:

* **Hydrophones**: noise grows with speed; silent running halves it.
* **Sonar** pings: a ping finds you within range unless the **thermal
  layer** lies between you; every ping is audible and flashes the strip.
* **Visual**: surfaced, or with the periscope up, you can be seen; less
  at night, in fog, rain and snow, and in a heavy sea.
* Suspicion builds into a search; a contact makes the escort run in over
  the last known position and roll **depth charges** (frigates also fire a
  forward-thrown **hedgehog** pattern). Aircraft drop bombs and flares and
  bombers carry radar.
* A **decoy** makes a noisy bubble target that draws the hunters away.
* The **battery** drains under water, faster at speed; it recharges on the
  surface. Below **test depth** (400 m, shown in red) the hull is crushed
  slowly. Damage is repaired only between levels.
* Mines, ice floes and rocks are hazards in later theatres.

### Divers

Stranded divers float at various depths. Touch one to pick it up (at most
six); surface to deliver them for 500 points each, and the level bonus pays
again for any still aboard.

### Scoring

| Event | Points |
|---|---|
| Merchant sunk | its tonnage (e.g. freighter 5 200, troop liner 16 800) |
| Escort sunk | per class (motor launch 900, trawler 1 200, corvette 1 800, frigate 2 400, destroyer 2 600) |
| Aircraft shot down | patrol plane 1 500, bomber 2 000, airship 2 500 |
| Diver delivered | 500 |
| Level bonus | torpedoes left × 150 + hull % × 25 + divers × 500 + time bonus |

All points are multiplied by the difficulty's score multiplier (0.5 on
*super easy* up to 3 on *insane*), so each difficulty has its own top 10.

### Levels

24 levels in six operations, each with its own theatre, weather and
threats:

| # | Operation | Levels | Introduces |
|---|---|---|---|
| 1 | Kattegatt | 1–4 | basics, coastal traffic, dusk, first night |
| 2 | Skagerrak | 5–8 | patrol aircraft, fog, destroyer screens, rain |
| 3 | North Atlantic | 9–12 | big convoys, wolf-pack nights, gales, hunter groups |
| 4 | Arctic Run | 13–16 | ice floes, polar night, snow, storms |
| 5 | Biscay | 17–20 | bombers with radar, blimps, searchlights |
| 6 | Southern Ocean | 21–24 | coral shoals, monsoon, the last patrol |

A level is defined by data in `web/js/levels.js`: time of day, weather and
sea state, width, seabed depth and shape, thermal layer depth, mines, ice,
aircraft, convoy waves (ship classes, speed, direction, escorts), divers
and the briefing text. The quota scales with the convoy's tonnage.

A level is **won** the moment the sunk tonnage reaches the quota; the
level bonus is added and the next briefing follows. It is **failed** when every merchant has
escaped or sunk without the quota being met; that costs a life and the
level is played again. Losing the boat also costs a life; with no lives
left the game is over.

### Difficulties

| | Super easy | Easy | Normal | Hard | Super hard | Insane |
|---|---|---|---|---|---|---|
| Lives | 5 | 4 | 3 | 3 | 2 | 1 |
| Torpedoes | 26 | 20 | 16 | 14 | 12 | 10 |
| Decoys | 5 | 4 | 3 | 3 | 2 | 1 |
| Detection | ×0.45 | ×0.65 | ×1 | ×1.25 | ×1.55 | ×1.95 |
| Enemy accuracy | ×0.35 | ×0.55 | ×0.8 | ×1 | ×1.2 | ×1.4 |
| Damage taken | ×0.45 | ×0.7 | ×1 | ×1.25 | ×1.55 | ×2 |
| Enemy speed | ×0.75 | ×0.87 | ×1 | ×1.1 | ×1.2 | ×1.32 |
| Battery drain | ×0.55 | ×0.75 | ×1 | ×1.15 | ×1.3 | ×1.5 |
| Torpedo duds | 0 | 0 | 2 % | 5 % | 8 % | 10 % |
| Aiming aids | ghost + track | ghost + track | solution | solution | none | none |
| Score multiplier | ×0.5 | ×0.75 | ×1 | ×1.5 | ×2 | ×3 |

## 2. Architecture

```
 browser (any size: phone … 4K TV)                     Linux host
┌───────────────────────────────────────┐   HTTPS   ┌──────────────────────────────┐
│ index.html, css, ES modules            │◀─────────▶│ hoodlum-fighter (one static Go binary) │
│  main.js    screens, loop, wiring      │  GET /    │  config  flags/env/JSON      │
│  world.js   simulation (60 Hz fixed)   │  /api/*   │  server  HTTP, headers, API  │
│  render.js  Canvas 2D renderer         │           │  scores  top-N tables (JSON) │
│  sprites.js procedural ship/sub art    │           │  sandbox Landlock, seccomp,  │
│  audio.js   WebAudio synth + music     │           │          caps, no_new_privs  │
│  input.js   keys, gamepad, touch       │           │  web/    embedded client     │
│  settings.js, api.js, levels.js        │           └──────────────────────────────┘
└───────────────────────────────────────┘                  data/scores.json
                                                            data/secret.key
```

### Server (Go)

* `cmd/hoodlum-fighter` – entry point: loads and validates the configuration, opens
  the data directory and listeners, **then** applies the sandbox, serves,
  reloads the certificate on `SIGHUP` and shuts down gracefully on
  `SIGINT`/`SIGTERM`.
* `internal/config` – one `Config` struct. Precedence: defaults < JSON file
  (`-config` or `HOODLUM_CONFIG`; unknown keys are errors) < `HOODLUM_*`
  environment variables < flags. `-check-config` and `-print-config` help
  with deployment.
* `internal/server` – the HTTP handler: security headers on every
  response, per-IP token-bucket rate limits, method and body limits, panic
  recovery, the static file handler (embedded or `-static-dir`), the JSON
  API, TLS with hot certificate reload, and the HTTP→HTTPS redirect
  listener that also serves ACME HTTP-01 challenges.
* `internal/scores` – one top-N table per difficulty, kept in memory and
  saved atomically (`write temp → fsync → rename`) to `scores.json`.
* `internal/sandbox` – confines the process after start-up (see
  [SECURITY.md](SECURITY.md)).
* `web` – `go:embed` of the client, so the binary is self-contained.

The binary is built with `CGO_ENABLED=0`; it has a single dependency,
`golang.org/x/sys`.

### API

| Method and path | Purpose |
|---|---|
| `GET /healthz` | `ok` (used by systemd checks and the arcade launcher) |
| `GET /api/config` | title, version, difficulties, level count, lives, touch and music defaults, name length |
| `POST /api/run` `{difficulty, level}` | starts a run, returns a signed single-use `token` |
| `GET /api/scores?difficulty=normal\|all` | `{difficulty, size, entries:[{name, score, level, tonnage, ships, difficulty, date}]}` |
| `POST /api/scores` `{token, name, score, level, tonnage, ships, difficulty}` | submits a finished game, returns `{rank, qualified, difficulty, entries}` |

Every finished game is submitted, also when it does not qualify (the
arcade launcher uses the submission as the "round over" signal).

### High score integrity

A browser game cannot prove its score. The server makes cheating less
convenient and keeps the tables tidy:

* the **run token** is an HMAC-SHA256 over a random nonce, the start time,
  difficulty and start level, keyed with a secret from the data directory;
  it expires after 12 hours and can be used once;
* the score must be **plausible** for the play time
  (`score ≤ maxScorePerSecond × seconds + 5000`), the difficulty must match
  the token and the level may not be lower than the start level;
* names are cleaned (letters, digits, marks, a little punctuation; no
  control or bidi characters) and limited in length;
* submissions have their own, low rate limit.

### Client

No framework and no build step: plain ES modules served as they are.

* **Simulation** (`world.js`) runs at a fixed 60 Hz step independent of
  the display rate, with a seeded RNG per level. It knows nothing about
  drawing; it emits events (`hit`, `sunk`, `ping`, `charge`, `msg`, ...)
  that the renderer and audio turn into effects and sound. The same module
  runs headless in Node for the tests.
* **Renderer** (`render.js`) draws everything on one Canvas 2D in layers:
  sky (gradients, sun, moon, stars, aurora, clouds, lightning), coast,
  water column (gradient, light shafts, caustics, thermocline, marine
  snow, fish), seabed (rocks, kelp, wrecks), objects, ships, the surface
  (film, foam, whitecaps, ice), aircraft, particles (bubbles, smoke, fire,
  flashes, sparks, shock rings, spray, debris, silt), weather, a night
  lighting mask with searchlights and flares, colour grading, the
  periscope, post effects (vignette, optional CRT) and the HUD.
* **Sprites** (`sprites.js`) are procedural: each vessel class is a list
  of parts (hull, houses in tiers, funnels, masts, cranes, guns, depth
  charge racks, ...) drawn once per zoom level into an off-screen canvas
  and cached; night variants get lit portholes.
* **Scaling**: the world is laid out in metres and scaled so that the
  visible sea depth fits the screen height (wider screens see more sea).
  The canvas uses the device pixel ratio, capped by a pixel budget that
  depends on the chosen quality (low 1280×720, medium 1920×1080, high
  2560×1440, ultra 3840×2160), which also sets particle counts and light
  effects, so phones and 4K TVs both stay smooth. The HUD unit scales with the shorter side.
  Menus are DOM over the canvas, sized in `rem` with
  `font-size: clamp(14px, 0.95vmin + 7px, 44px)`.
* **Input**: two key bindings per action, all remappable; the standard
  gamepad mapping (left stick or d-pad steers, A or right trigger fires,
  B periscope, X or left trigger gun, Y decoy, shoulders silent running,
  Start pause, Back sound); on touch devices a virtual stick
  and buttons. Menus are navigable with keys and gamepad.
* **Audio**: all sound is synthesised with WebAudio (no sample files):
  torpedo launch, propeller, sonar pings, explosions, depth charges, hull
  creaks, alarms; the music is procedural and its tension follows the
  detection level.
* **Settings** are kept in `localStorage`: key bindings, palette (classic,
  night vision, amber, arctic, noir, high contrast, colour-blind safe),
  boat and HUD colours, graphics quality, CRT effect, screen shake, HUD
  size, reduced motion, aiming aids, touch controls, vibration, volume,
  music and sound.

### Arcade launcher integration

The game follows the [arcade launcher](https://github.com/rom/arcadelauncher)
contract from the start; `deploy/arcade/hoodlum-fighter.json` is the catalog entry
and `deploy/arcade/hoodlum-fighter.jpg` its cover.

* started as `hoodlum-fighter -listen {address} -port {port} -data-dir {data}
  -trust-proxy-headers=true`, it serves on the loopback port the launcher
  gives it, keeps its state in the launcher's data directory and uses the
  launcher's `X-Forwarded-For` for rate limits;
* `GET /healthz` reports readiness;
* the launcher reads `GET /api/scores?difficulty=all` (list `entries`,
  fields `name`, `score`, `date`, detail `difficulty`) for its hall of
  fame, and treats a `POST /api/scores` as the end of a round;
* the launcher's bridge script is loaded from the game's own origin, so
  the strict CSP (`script-src 'self'`) is kept; holding **Esc** returns to
  the arcade (the game's own Esc only pauses);
* the game reads the gamepad itself (`"nativeGamepad": true`).

### Tests

* `internal/*/…_test.go`: configuration precedence and validation, score
  tables and persistence, the HTTP API (headers, tokens, replay, tampering,
  plausibility, limits, redirect and ACME), and the sandbox (a child
  process applies it and checks that `execve`, writes outside the allowed
  paths and outgoing connections fail).
* `test/world.test.mjs` (Node's built-in runner): level data consistency,
  every level simulated for two minutes, torpedo depth and climb rules,
  escorts blocking or not, depth charge damage, level completion and game
  over.
