# Hoodlum Fighter: usage

<p align="center">
  <img src="images/title.jpg" alt="Title screen with the chrome logo over an animated sea" width="820">
</p>

1. [Playing](#1-playing)
2. [Settings](#2-settings)
3. [Running the server](#3-running-the-server)
4. [Configuration reference](#4-configuration-reference)
5. [Arcade launcher](#arcade-launcher)

Installing as a service is described in [INSTALL.md](INSTALL.md), the
game's design and code in [DESIGN.md](DESIGN.md), and the hardening in
[SECURITY.md](SECURITY.md).

## 1. Playing

Open the game in a browser (by default `http://localhost:8095/`), pick a
difficulty and press **Start patrol**. Each level opens with a briefing:
the operation, the expected convoy, the weather and the tonnage quota.

### Controls

| Action | Keyboard (two keys each, remappable) | Gamepad | Touch |
|---|---|---|---|
| Ahead / turn west | ← or A | left stick / d-pad | stick |
| Ahead / turn east | → or D | left stick / d-pad | stick |
| Rise | ↑ or W | left stick / d-pad | stick |
| Dive | ↓ or S | left stick / d-pad | stick |
| Fire torpedo | Space or Right Ctrl | A or right trigger | FIRE |
| Periscope up / down | Q or E | B | SCOPE |
| Deck gun (surfaced) | F or G | X or left trigger | GUN |
| Release decoy | R or X | Y | DECOY |
| Silent running | C or Left Shift | shoulder buttons | SILENT |
| Pause / menu | P or Esc | Start | ❚❚ |
| Sound on / off | M | Back | |

With the periscope up, ← and → change the target among the ships ahead.
Menus work with the arrow keys, Enter and Esc, or with the gamepad.

### The screen

<p align="center">
  <img src="images/periscope-night.jpg" alt="Periscope at night: a freighter in the reticle, the data panel and the solution" width="820">
</p>

* **Top left**: score, level and the tonnage quota.
* **Top centre**: the sonar strip, a cross-section of the whole level:
  white merchants, grey escorts (amber when suspicious, red when they
  have you), aircraft, divers (green), the thermal layer (dashed) and your
  boat (amber dot). The frame shows what is on screen.
* **Top right**: boats left, torpedoes (and the four tubes reloading),
  decoys, gun ammunition, divers aboard.
* **Left**: the depth gauge: periscope depth (green), firing depth
  (amber), thermal layer (blue), seabed below you (brown) and test depth
  (red).
* **Bottom left**: hull, battery, speed and status (surfaced, periscope
  depth, silent running, ...).
* **Bottom centre**: the detection meter: undetected, suspicious,
  searching, detected.
* **Bottom right**: the target box with range, draught, the torpedo depth
  and whether a shot now would hit.

### Tips

* Get ahead of the convoy and let it come to you; attacking from astern
  is a long chase on a draining battery.
* Raise the periscope before firing: an identified target gets the right
  torpedo depth, and deep settings pass under the escorts.
* Don't fire at point-blank range from deep: the torpedo is still
  climbing when it reaches the ship.
* After an attack, dive under the thermal layer, slow down, switch on
  silent running and turn away. Drop a decoy when an escort runs in.
* Surface to recharge only when the sonar strip shows no escorts nearby,
  and not when aircraft are about (night helps).
* Motor launches draw only 2 m: use the deck gun on the surface.

### Levels, lives and the top 10

There are 24 levels in six operations. A level ends when the sunk tonnage
reaches the quota. If the convoy gets away first you lose a boat and play
the level again. When the last boat is lost, the game is over.

Each difficulty has its own **top 10**. If your score qualifies you can
enter your name (with the keyboard, or the on-screen keys on a phone or
with a gamepad). **Choose level** lets you start at any level you have
reached on the selected difficulty (unless the server disables it).

## 2. Settings

<p align="center">
  <img src="images/settings.jpg" alt="Settings: key bindings with two keys per action" width="720">
</p>

Settings are stored in the browser (`localStorage`), per browser and
device.

* **Controls**: two keys per action. Select a slot and press the new key;
  Delete or Backspace clears it, **Default keys** restores the defaults.
* **Display**: colour palette (classic, night vision, amber, arctic, noir,
  high contrast, colour-blind safe), boat colour, HUD colour, graphics
  quality (low, medium, high, ultra), CRT effect, screen shake, HUD size,
  reduced motion, aiming aids.
* **Sound**: volume, sound effects, music.
* **Touch & pad**: on-screen controls (auto, on, off) and vibration.

On a phone or tablet the game uses the whole screen; landscape is best.
"Full screen" on the title screen hides the browser bars.

<p align="center">
  <img src="images/phone-landscape.jpg" alt="The game on a phone in landscape" width="640">
</p>

## 3. Running the server

```bash
make build
```

```bash
./bin/hoodlum-fighter
```

The first command builds `bin/hoodlum-fighter` (one static binary with the web
client inside), the second serves the game on `http://0.0.0.0:8095/`. To
change the port:

```bash
./bin/hoodlum-fighter -port 9000
```

Every option can be given in three ways, and later ones win:

1. a JSON file: `-config /etc/hoodlum-fighter/config.json` (or `HOODLUM_CONFIG`);
   unknown keys are errors, so typos do not go unnoticed;
2. environment variables: `HOODLUM_` plus the flag name in capitals with
   underscores, e.g. `HOODLUM_PORT=9000`, `HOODLUM_TLS_CERT=...`;
3. command-line flags.

```bash
./bin/hoodlum-fighter -config configs/hoodlum-fighter.json -check-config
```

```bash
./bin/hoodlum-fighter -port 9000 -difficulty hard -print-config
```

The first command validates a configuration and exits; the second prints
the effective configuration as JSON (a good start for a config file).

### HTTPS

```bash
scripts/gen-selfsigned.sh -n game.lan -n 192.168.1.20
```

```bash
./bin/hoodlum-fighter -port 8443 -tls-cert tls/fullchain.pem -tls-key tls/privkey.pem -tls-redirect-port 8080
```

The first command creates a self-signed certificate in `tls/` (with `-c`
it creates a small local CA instead, which you trust once). The second
serves HTTPS on 8443 and redirects plain HTTP on 8080 to it. Let's Encrypt
is covered in [INSTALL.md](INSTALL.md#4-certificates). The certificate is
reloaded without a restart on `SIGHUP` and when the files change.

### Signals and logs

* `SIGHUP`: reload the TLS certificate and key.
* `SIGINT` / `SIGTERM`: finish open requests (up to 10 s) and exit.
* Logs go to standard error, as text or JSON (`-log-format json`).

## 4. Configuration reference

| JSON key | Flag | Default | Meaning |
|---|---|---|---|
| `listen` | `-listen` | `0.0.0.0` | listen address (IP or host name) |
| `port` | `-port` | `8095` | TCP port (HTTP, or HTTPS with a certificate) |
| `dataDir` | `-data-dir` | `data` | high scores (`scores.json`) and the token key (`secret.key`) |
| `staticDir` | `-static-dir` | (embedded) | serve the client from a directory (development) |
| `logLevel` | `-log-level` | `info` | `debug`, `info`, `warn`, `error` |
| `logFormat` | `-log-format` | `text` | `text` or `json` |
| `trustProxyHeaders` | `-trust-proxy-headers` | `false` | use `X-Forwarded-For` from trusted proxies |
| `trustedProxies` | `-trusted-proxies` | `127.0.0.0/8,::1/128` | proxies whose headers are trusted |
| `frameAncestors` | `-frame-ancestors` | `'self'` | origins allowed to embed the game |
| `tls.cert` | `-tls-cert` | | certificate chain (PEM); enables HTTPS |
| `tls.key` | `-tls-key` | | private key (PEM) |
| `tls.redirectPort` | `-tls-redirect-port` | `0` | plain HTTP port that redirects to HTTPS (0 = off) |
| `tls.acmeWebroot` | `-acme-webroot` | | served at `/.well-known/acme-challenge/` on the redirect port |
| `tls.hsts` | `-hsts` | `false` | send `Strict-Transport-Security` |
| `tls.minVersion` | `-tls-min-version` | `1.2` | `1.2` or `1.3` |
| `sandbox.enabled` | `-sandbox` | `true` | confine the process (see SECURITY.md) |
| `sandbox.user`, `.group` | `-sandbox-user`, `-sandbox-group` | | drop to this user when started as root |
| `sandbox.strict` | `-sandbox-strict` | `false` | refuse to start if a mechanism is missing |
| `sandbox.landlock` | `-landlock` | `true` | Landlock file system and network rules |
| `sandbox.seccomp` | `-seccomp` | `true` | seccomp system call filter |
| `sandbox.noNewPrivs`, `.dropCapabilities` | | `true` | no_new_privs, drop all capabilities |
| `sandbox.extraReadPaths` | | `[]` | more read-only paths under Landlock |
| `game.title` | `-title` | `Hoodlum Fighter` | title in the browser |
| `game.defaultDifficulty` | `-difficulty` | `normal` | `supereasy`, `easy`, `normal`, `hard`, `superhard`, `insane` |
| `game.scoresPerTable` | `-scores-per-table` | `10` | entries per top list |
| `game.maxNameLength` | `-max-name-length` | `14` | longest player name |
| `game.allowLevelSelect` | `-level-select` | `true` | start at levels already reached |
| `game.startLives` | `-lives` | `0` | lives at start (0 = per difficulty) |
| `game.touchControls` | `-touch-controls` | `auto` | on-screen controls: `auto`, `on`, `off` |
| `game.music` | `-music` | `true` | music on by default |
| `game.maxScorePerSecond` | `-max-score-per-second` | `2500` | plausibility bound for submitted scores |
| `game.scoreSecret` | `-score-secret` | (random) | key for run tokens; default is `dataDir/secret.key` |
| `limits.requestsPerMinute` | `-rate-limit` | `600` | requests per minute per client (0 = off) |
| `limits.scoresPerMinute` | `-score-rate-limit` | `6` | score submissions per minute per client |
| `limits.maxBodyBytes` | | `16384` | largest request body |
| `limits.maxHeaderBytes` | | `16384` | largest request header |
| `limits.readTimeout` | `-read-timeout` | `15s` | HTTP read timeout |
| `limits.writeTimeout` | `-write-timeout` | `30s` | HTTP write timeout |
| `limits.idleTimeout` | `-idle-timeout` | `2m` | keep-alive idle timeout |

`configs/hoodlum-fighter.json` is a complete example. Other switches:
`-config FILE`, `-check-config`, `-print-config`, `-version`, `-h`.

## Arcade launcher

Hoodlum Fighter works with the
[arcade launcher](https://github.com/rom/arcadelauncher): the launcher
starts it, shows its top 10 in the hall of fame, and players return to the
arcade by holding **Esc**.

1. Build and install the binary where the launcher expects its games
   (`gamesDir/hoodlum-fighter/hoodlum-fighter`), or let the launcher build it from the `source`
   section of the catalog entry (`make build`, `bin/hoodlum-fighter`).
2. Add the entry from `deploy/arcade/hoodlum-fighter.json` to the `games` list of the
   launcher's `arcade.json`.
3. Copy `deploy/arcade/hoodlum-fighter.jpg` (960×600) to the launcher's
   `web/img/covers/`.

<p align="center">
  <img src="images/cover.jpg" alt="Arcade cover: a torpedoed escort burning beside a freighter, the U-boat below" width="480">
</p>

The entry starts the game with
`-listen {address} -port {port} -data-dir {data} -trust-proxy-headers=true`,
reads the scores from `/api/scores?difficulty=all` (list `entries`, with
the difficulty as detail), uses `/healthz` for health checks, maps the
arcade buttons to arrows, Space (A, fire), Q (B, periscope), F (X, gun),
R (Y, decoy), Enter and Esc, and lets the game read the gamepad itself.
