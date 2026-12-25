# Hoodlum Fighter: usage

1. [Playing](#1-playing)
2. [Controls](#2-controls)
3. [Fighting system](#3-fighting-system)
4. [The roster](#4-the-roster)
5. [Arcade mode, levels and progression](#5-arcade-mode-levels-and-progression)
6. [Other modes](#6-other-modes)
7. [Settings](#7-settings)
8. [Server configuration](#8-server-configuration)
9. [HTTP API](#9-http-api)
10. [Arcade launcher](#arcade-launcher)

[INSTALL.md](INSTALL.md) covers building, installing and certificates,
[DESIGN.md](DESIGN.md) the architecture and [SECURITY.md](SECURITY.md) the
hardening.

## 1. Playing

Start the server and open it in a browser:

```bash
bin/hoodlum-fighter -port 8095
```

Then go to `http://localhost:8095/`. The page is the whole game; nothing
needs to be installed on the player's side. It runs in current Chrome,
Edge, Firefox and Safari on desktops, phones, tablets and TVs, and can be
added to the home screen as an app (it then starts in full screen,
landscape).

<p align="center">
  <img src="images/title.jpg" alt="Title screen: the logo and the main menu over a CPU-vs-CPU demo fight" width="820">
</p>

The title screen runs a CPU-vs-CPU demo behind the menu. The menu offers
**Arcade**, **Continue run** (when a saved run exists), **Versus**,
**Training**, **Top 10**, **Move list**, **Settings** and, inside the
arcade launcher, **Exit to arcade**.

Sound starts with the first key press or tap (browsers do not allow sound
before that).

## 2. Controls

Everything can be rebound in **Settings → Controls** (two keys per action
and player).

| Action | Player 1 | Player 2 | Gamepad |
|---|---|---|---|
| Move, jump, crouch | W A S D or arrows | arrows or Num 8 4 5 6 | D-pad or left stick |
| Light punch (LP) | U or Z | Insert or Num 7 | X |
| Heavy punch (HP) | I or X | Home or Num 9 | Y |
| Light kick (LK) | J or C | Delete or Num 1 | A |
| Heavy kick (HK) | K or V | End or Num 3 | B |
| Special assist (SP) | L or B | Page Down or Num 0 | shoulder buttons / triggers |
| Start / pause | Enter or P | Num Enter or \\ | Start |

In menus: arrows or the stick move, Enter / Space / LP / LK confirm,
Esc / Backspace / HP / HK go back. On the character select screen the
button that picks the fighter also picks the costume (LP, HP, LK, HK =
four colour schemes).

When two players share a keyboard, a key bound to both players belongs to
player 2, so player 1 uses W A S D and U I J K L.

**Touch.** On phones and tablets a virtual stick (it appears where the
left thumb lands) and six buttons are shown during fights; the ❚❚ button
pauses. Turn them on or off and change their size in Settings → Controls.

<p align="center">
  <img src="images/phone-touch.jpg" alt="A fight on a phone in landscape with the virtual stick and the LP, HP, LK, HK and SP buttons" width="720">
</p>

## 3. Fighting system

Directions are written as they are on the numpad, for a fighter facing
right: 6 = forward (→), 4 = back (←), 2 = down (↓), 3 = down-forward (↘),
and so on. When the fighter faces left, everything is mirrored.

| Technique | Input |
|---|---|
| Walk / jump / crouch | → ← / ↑ ↖ ↗ / ↓ |
| Block high / low | hold ← / hold ↙ while being attacked |
| Dash forward / back | → → / ← ← (costs stamina) |
| Throw | → or ← + HP close to the opponent |
| Throw escape | press HP just as you are grabbed |
| Quarter circle forward | ↓↘→ + button |
| Quarter circle back | ↓↙← + button |
| Dragon punch | →↓↘ + button |
| Half circle | ←↙↓↘→ or →↘↓↙← + button |
| 360 (command throw) | a full rotation + button, close (it may end in a jump: the throw still comes out) |
| Charge | hold ← (or ↓) for about two thirds of a second, then → (or ↑) + button |
| Mash | press the button three times quickly |
| Super | ↓↘→↓↘→ + button, costs one full bar of the super meter |

* **Chains and cancels.** Light attacks chain into other attacks (LP → LP
  → HP, LK → HK, ↓LK → ↓HP and more). Any normal that connects (hit or
  block) can be cancelled into a special or a super during its active
  frames and the start of its recovery.
* **Light and heavy versions.** LP/LK versions of a special are faster and
  shorter, HP/HK versions slower, further and stronger.
* **Input buffer.** Motions are read from the last 1.5 seconds of input
  with a window per motion (about a quarter of a second for a quarter
  circle), and a button pressed slightly early is remembered for a few
  frames, so links and reversals on wake-up come out reliably.
* **Assist.** The SP button performs specials without motions: SP = first
  special, → + SP = second, ← + SP = third, ↓ + SP = super. *Input assist*
  in the settings (and the two easiest difficulties) also makes the motion
  reader more forgiving (skipped diagonals, wider windows, shorter
  charges).
* **Super meter.** Fills when you hit, get hit or block; holds two bars.
* **Stamina.** Specials (10) and dashes (8) cost stamina, which refills
  over time. An exhausted fighter's specials fizzle ("TIRED!") and walking
  slows down. Winning levels in Arcade raises your maximum stamina.
* **Damage scaling, counters, dizzies.** Long combos deal less per hit;
  hitting an opponent during their attack start-up is a counter hit
  (+25 %); a fighter who takes too much damage quickly gets dizzy.
* **Juggles and knockdowns.** Launchers (heavy uppercuts, rising specials)
  send the opponent up for juggles; knockdowns give a moment of wake-up
  invulnerability.

## 4. The roster

<p align="center">
  <img src="images/roster.jpg" alt="All twenty fighters side by side in their fighting stances" width="900">
</p>

Sixteen fighters are playable from the start; the four bosses become
playable once you beat them in Arcade mode. P = either punch, K = either
kick. The in-game **Move list** shows the same with the assist inputs.

| Fighter | Who | Style | Specials | Super |
|---|---|---|---|---|
| **RICO** | "Razor" Reyes, Southside | brawler | Gutter Blast (↓↘→ + P); Rising Razor (→↓↘ + P); Switchblade Spin (↓↙← + K) | Gutter Inferno (↓↘→↓↘→ + P) |
| **BRICK** | Malone, The Quarry Yards | grappler | Manhole Driver (360 + P); Bus Stop Lariat (mash P); Wrecking Ram (↓↘→ + K) | Demolition Day (↓↘→↓↘→ + P) |
| **VEX** | Neon Vex, Midtown Clubs | kicker | Stiletto Storm (mash K); Neon Flip ([↓] ↑ + K); Heel Hammer (↓↘→ + K) | Neon Tempest (↓↘→↓↘→ + K) |
| **JAH-RU** | "Dread" Santos, Harbour Favela | capoeira | Ginga Wheel (↓↙← + K); Martelo Rise (→↓↘ + K); Meia Lua Rush (↓↘→ + K) | Berimbau Storm (↓↘→↓↘→ + K) |
| **KENZO** | "Spray" Kenzo, Tunnel 9 | brawler | Paint Bomb (↓↘→ + P); Fume Uppercut (→↓↘ + P); Tag Slide (↓↘→ + K) | Masterpiece (↓↘→↓↘→ + P) |
| **MORROW** | "Chains", Scrap Row | long reach | Chain Lash (↓↘→ + P); Hook Pull (↓↙← + P); Rising Chain (→↓↘ + P) | Iron Cyclone (↓↘→↓↘→ + P) |
| **DOC VOLT** | Dr. Ozmar Volt, Powerplant Heights | martial | Volt Ball (↓↘→ + P); Tesla Field (mash P); Arc Jump (→↓↘ + K) | Lightning Rod (↓↘→↓↘→ + P) |
| **MAMA ROSA** | Rosa Bianchi, Little Market | boxer | Rolling Thunder ([←] → + P); Sunday Haymaker (↓↙← + P); Pan Counter (↓↙← + K) | Mama's Wrath (↓↘→↓↘→ + P) |
| **JETT** | Jett Kowalski, Riverside Skatepark | kicker | Kickflip ([↓] ↑ + K); Rail Grind ([←] → + K); Ollie Dive (↓↘→ + K in the air) | 540 Madness (↓↘→↓↘→ + K) |
| **LIN** | "Ghost" Lin, Lantern Street | martial | Hundred Palms (mash P); Crane Rise (→↓↘ + K); Ghost Step (←↓↙ + P) | Spirit Palm (↓↘→↓↘→ + P) |
| **IVO** | "Tank" Petrov, Barracks Road | brawler | Mortar Toss ([←] → + P); Boot Flip ([↓] ↑ + K); Bulldozer (↓↘→ + K) | Carpet Bomb (↓↘→↓↘→ + P) |
| **DELGADO** | "Smoke", Casino Row | trickster | Smoke Bomb (↓↘→ + P); Card Shark (↓↙← + P); Vanishing Act (←↓↙ + K) | Grand Illusion (↓↘→↓↘→ + P) |
| **NOVA** | "Pixie" Nova, Basement Shows | kicker | Divebomb (↓↘→ + K in the air); Mosh Spin (↓↙← + K); Stage Dive (→↓↘ + P) | Encore (↓↘→↓↘→ + K) |
| **HOOK** | Barnes, Pier 13 | boxer | Anchor Hook (↓↘→ + P); Harbour Slam (←↙↓↘→ + P); Wave Breaker (↓↙← + P) | Tidal Fury (↓↘→↓↘→ + P) |
| **SANTOS** | "Slick" Santos, Uptown | martial | Gold Fang (↓↘→ + P); Not Today (↓↙← + P, counter); Knee Lift (→↓↘ + K) | Payday (↓↘→↓↘→ + P) |
| **TAMSIN** | "Tiger" Tamsin, Gym 88 | muay thai | Tiger Knee (→↓↘ + K); Elbow Rush (↓↘→ + P); Clinch Knee (←↙↓↘→ + K) | Tiger Fury (↓↘→↓↘→ + K) |
| **BIG SAL** (boss, level 10) | The Loan Shark, Gold Coast Lounge | grappler | Collection Call (↓↘→ + P); Debt Crusher (360 + P); Gold Toss (↓↙← + P) | Foreclosure (↓↘→↓↘→ + P) |
| **LADY VIPER** (boss, level 20) | Queen of the Eastside, Serpent Tower | kicker | Venom Spit (↓↘→ + P); Fang Flip ([↓] ↑ + K); Coil Strike (↓↙← + K) | Viper Pit (↓↘→↓↘→ + P) |
| **THE WARDEN** (boss, level 30) | Iron Maxwell, Blackgate Pen | grappler | Riot Charge (↓↘→ + K); Lockdown (360 + P); Tear Gas (↓↘→ + P) | Solitary (↓↘→↓↘→ + P) |
| **KAIN** (megaboss, level 40) | The Overlord, Summit Tower | martial | Overlord Flame (↓↘→ + P); Ascension (→↓↘ + P); Shadow Shift (←↓↙ + K) | Judgement (↓↘→↓↘→ + P) |

## 5. Arcade mode, levels and progression

Pick a difficulty and a fighter, then fight your way through **40
levels**, each on its own stage with its own music. Every match is best of
three rounds (configurable).

<p align="center">
  <img src="images/stages.jpg" alt="Contact sheet of all forty stages, from Rust Alley to the Summit Tower" width="900">
</p>

* **Bosses** wait at levels 10 (Big Sal), 20 (Lady Viper) and 30 (The
  Warden); the **megaboss** Kain waits at level 40 with more health,
  stronger attacks and a second phase. Beating a boss makes them playable.
* Your mirror image (a shadow costume) appears late in the run.
* **Every won level** gives XP and raises **strength** (+1, +3 for a boss:
  1.5 % more damage per point) and **stamina** (+1, +3 for a boss: a
  bigger stamina bar, faster stamina regeneration and a little more
  health). XP raises your rank. Opponents get stronger level by level too.
* **Score** per level: victory bonus (grows with the level), time bonus,
  vitality (health left), max combo, perfect rounds, damage dealt, boss
  bonuses, all multiplied by the difficulty's score multiplier.
* **Continues.** Lose a match and you may continue (the level restarts,
  your progress stays). The run is saved in the browser after every level,
  so **Continue run** on the title screen picks it up later, even after
  the browser was closed.
* At the end of a run (game over or after level 40) you enter your name
  for the **Top 10**.

<p align="center">
  <img src="images/tally.jpg" alt="Level cleared screen: score breakdown, XP bar, +1 strength, +1 stamina, rank up" width="640">
</p>

| Difficulty | CPU damage | Your damage | Continues | Score × | Input assist |
|---|---|---|---|---|---|
| Super easy | 0.5 | 1.4 | unlimited | 0.5 | very lenient |
| Easy | 0.7 | 1.2 | 9 | 0.75 | lenient |
| Normal | 1.0 | 1.0 | 5 | 1 | off (setting) |
| Hard | 1.15 | 0.95 | 3 | 1.25 | off (setting) |
| Super hard | 1.3 | 0.9 | 2 | 1.5 | off (setting) |
| Insane | 1.5 | 0.85 | none | 2 | off (setting) |

The CPU also becomes faster to react, blocks and punishes more and combos
more as the difficulty and the level go up. On Insane it reads your
attacks frame by frame.

## 6. Other modes

* **Versus**: player vs CPU, player vs player (shared keyboard or two
  gamepads) or CPU vs CPU, on any of the 40 stages. Rematch or change
  fighters afterwards.
* **Training**: no timer, health refills, the super meter can stay full.
  The pause menu sets the dummy (stand, crouch, jump, block high, block
  low, or a CPU that fights back) and shows the input display and
  hitboxes.
* **Top 10**: one table per difficulty plus an overall table.
* **Move list**: every fighter's specials and super with the inputs, and
  the basics.

## 7. Settings

Kept per browser (local storage). The server sets the defaults (section 8).

* **Game**: default difficulty, rounds to win (1–3), round time (30, 60, 99
  s or unlimited), input assist, input display, hitboxes, reset progress.
* **Controls**: key bindings for both players (two keys each), touch
  controls (auto/always/off) and their size, reset to defaults.
* **Audio**: music, sound effects, announcer voice, master/music/effects
  volume. Every level has its own generated music track; the title,
  select, versus, victory, game over, ending and high score screens have
  their own too.
* **Video**: fighters drawn as **3D models** (the default) or as **2D
  classic** drawings, theme (Neon Nights, Arcade Classic, Sunset Strip,
  Toxic Sewer, Cold Steel, Blood Moon, Film Noir), accent colour, render
  quality (auto lowers the resolution and the shadow detail when frames
  take too long), particle amount, screen shake and camera moves, FPS
  counter. 3D needs WebGL 2; without it the game draws the fighters in 2D
  and says so.

<p align="center">
  <img src="images/settings.jpg" alt="Settings, controls tab: key bindings for player 1" width="640">
</p>

## 8. Server configuration

Sources, from lowest to highest precedence: built-in defaults, a JSON file
(`-config FILE` or `HOODLUM_CONFIG`; unknown keys are errors), environment
variables `HOODLUM_<FLAG>` (dashes become underscores, e.g.
`HOODLUM_ROUND_TIME=60`) and command line flags.

```bash
hoodlum-fighter -config /etc/hoodlum-fighter/config.json -port 9000 -difficulty hard
```

```bash
hoodlum-fighter -print-config
```

```bash
hoodlum-fighter -check-config -config /etc/hoodlum-fighter/config.json
```

The first starts on port 9000 with Hard as the default difficulty, the
second prints the effective configuration, the third validates a file.
`configs/hoodlum-fighter.json` is a complete example.

| JSON key | Flag | Default | Meaning |
|---|---|---|---|
| `listen` | `-listen` | `0.0.0.0` | listen address |
| `port` | `-port` | `8095` | TCP port (HTTP, or HTTPS with a certificate) |
| `dataDir` | `-data-dir` | `data` | high scores and the token key |
| `staticDir` | `-static-dir` | (embedded) | serve the client from a directory (development) |
| `logLevel`, `logFormat` | `-log-level`, `-log-format` | `info`, `text` | `debug`…`error`; `text` or `json` |
| `trustProxyHeaders` | `-trust-proxy-headers` | `false` | honour `X-Forwarded-For/-Proto` from `trustedProxies` |
| `trustedProxies` | `-trusted-proxies` | loopback | CIDRs of trusted proxies |
| `frameAncestors` | `-frame-ancestors` | `'self'` | who may embed the game in a frame |
| `tls.cert`, `tls.key` | `-tls-cert`, `-tls-key` | | PEM files; enables HTTPS, reloaded on `SIGHUP` |
| `tls.redirectPort` | `-tls-redirect-port` | `0` | HTTP port redirecting to HTTPS (and serving ACME) |
| `tls.acmeWebroot` | `-acme-webroot` | | directory for Let's Encrypt HTTP-01 challenges |
| `tls.hsts`, `tls.minVersion` | `-hsts`, `-tls-min-version` | `false`, `1.2` | HSTS header, minimum TLS version |
| `sandbox.*` | `-sandbox`, `-sandbox-user`, `-sandbox-group`, `-sandbox-strict`, `-landlock`, `-seccomp` | on | in-process sandbox, see SECURITY.md |
| `game.title` | `-title` | `Hoodlum Fighter` | page title |
| `game.defaultDifficulty` | `-difficulty` | `normal` | `supereasy`, `easy`, `normal`, `hard`, `superhard`, `insane` |
| `game.roundsToWin` | `-rounds` | `2` | rounds needed to win a match (1–3) |
| `game.roundTime` | `-round-time` | `99` | seconds per round (0 = unlimited, else 20–99) |
| `game.continues` | `-continues` | `-1` | continues per arcade run (-1 = per difficulty) |
| `game.theme` | `-theme` | `neon` | default colour theme |
| `game.graphics` | `-graphics` | `3d` | default fighter graphics: `3d` (WebGL models, 2D fallback) or `2d` |
| `game.music`, `game.announcer` | `-music`, `-announcer` | `true` | default switches |
| `game.touchControls` | `-touch-controls` | `auto` | `auto`, `on`, `off` |
| `game.scoresPerTable` | `-scores-per-table` | `10` | entries per table |
| `game.maxNameLength` | `-max-name-length` | `14` | longest player name |
| `game.runTokenTTL` | `-run-token-ttl` | `168h` | how long a run may take before its score is refused |
| `game.maxScorePerSecond` | `-max-score-per-second` | `8000` | plausibility bound for scores |
| `game.allowLevelSelect` | `-level-select` | `false` | accept runs that start after level 1 (custom clients) |
| `game.scoreSecret` | `-score-secret` | random key file | HMAC key for run tokens (≥ 16 characters) |
| `limits.requestsPerMinute` | `-rate-limit` | `600` | requests per minute per client IP (0 = off) |
| `limits.scoresPerMinute` | `-score-rate-limit` | `6` | score submissions per minute per IP |
| `limits.readTimeout` … | `-read-timeout`, `-write-timeout`, `-idle-timeout` | 15s, 30s, 2m | HTTP timeouts |
| `limits.maxBodyBytes`, `maxHeaderBytes` | | 16 KiB | request size limits |

Changing the port: `-port 8443`, `HOODLUM_PORT=8443` or `"port": 8443`
(and run `scripts/install.sh -p 8443` for the systemd unit, which only
allows the configured ports to be bound).

Signals: `SIGHUP` reloads the TLS certificate, `SIGINT`/`SIGTERM` shut
down gracefully.

## 9. HTTP API

| Method and path | Purpose |
|---|---|
| `GET /healthz` | liveness (`ok`), never rate limited |
| `GET /api/config` | client defaults (title, difficulties, levels, rounds, theme …) |
| `POST /api/run` `{"difficulty","level"}` | start a run; returns a signed single-use `token` |
| `GET /api/scores?difficulty=all\|<id>` | `{"difficulty","size","entries":[{name,score,level,fighter,maxCombo,cleared,difficulty,date}]}` |
| `POST /api/scores` `{"token","name","score","level","fighter","maxCombo","cleared","difficulty"}` | submit; returns the rank and the table |

POSTs must be `application/json`, same origin, at most 16 KiB.

## Arcade launcher

Hoodlum Fighter is ready for the
[arcade launcher](https://github.com/rom/arcadelauncher). Add the entry in
`deploy/arcade/hoodlum-fighter.json` to the launcher's `games` list, copy
`deploy/arcade/hoodlum-fighter.jpg` (960×600) to its covers directory and
install the binary (`make build`, or let the launcher build it from the
`source` block).

<p align="center">
  <img src="images/cover.jpg" alt="Arcade cover: Rico throws a fireball at Kain in a rainy alley under the Hoodlum Fighter logo" width="480">
</p>

How it fits together:

* **Start.** The launcher runs `hoodlum-fighter -listen 127.0.0.1 -port
  {port} -data-dir {data} -trust-proxy-headers=true` and waits for
  `/healthz`. The game needs nothing else: no files outside its data
  directory, no outbound connections.
* **Input.** The game reads gamepads itself (`"nativeGamepad": true`).
  The `keys` block maps the launcher's virtual pad to the default
  keyboard bindings (A = LK, B = HK, X = LP, Y = HP, Start = pause).
* **Exit.** Holding Esc (or the launcher's menu) leaves the game as
  usual; a short Esc press reaches the game and pauses it. The title
  screen and the pause menu also show **Exit to arcade** when the game
  runs in the launcher's frame; it posts `{source: "arcade-bridge", type:
  "exit"}` to the launcher, which closes the game.
* **High scores.** The launcher reads `/api/scores?difficulty=all` (list
  `entries`; `name`, `score`, `date`, and the difficulty as detail) for
  its hall of fame, and a POST to `/api/scores` tells it that a run ended.
* **Isolation.** Each game has its own origin, so the game's saved runs
  and settings stay separate from the launcher's.
