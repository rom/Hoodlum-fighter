# Hoodlum Fighter

<p align="center">
  <img src="docs/images/cover.jpg" alt="Hoodlum Fighter" width="820">
</p>

A one-on-one street fighting game in the tradition of the classic early-90s
arcade fighters. It runs in the browser and is served by a single hardened
Go binary.

* **20 fighters**, each with a distinct style, specials entered as real
  joystick motions (quarter circles, dragon punches, half circles, charges,
  360s, mashes), supers, chains, cancels, juggles, throws and dizzies.
* **40-level arcade run**: a boss every 10 levels and a megaboss at level
  40. Every win gives XP, strength and stamina.
* **Six difficulties**: super easy, easy, normal, hard, super hard, insane,
  with a **Top 10** per difficulty.
* **Versus** (player vs CPU, two players, CPU vs CPU) and **Training**.
* Procedural graphics: skeletal, vector-drawn fighters with cloth and hair
  physics, 40 animated stages with weather and parallax, hit sparks,
  super flashes and slow-motion KOs. Rendered at native resolution up to 4K.
* Synthesised music for every level and boss, sound effects and an
  announcer, without any audio files.
* Keyboard (rebindable, two players), gamepads and touch controls; themes,
  colours, audio and video settings.
* Responsive: phones, tablets, desktops and 4K TVs.
* In English and Swedish: follows the browser, or pick a flag in the top right corner.
* Works standalone or in the
  [arcade launcher](https://github.com/rom/arcadelauncher).

| | |
|---|---|
| ![Character select](docs/images/select.jpg) | ![A fight](docs/images/gameplay.jpg) |
| ![A combo](docs/images/combo.jpg) | ![Results](docs/images/tally.jpg) |

## Quick start

You need Go 1.24 or later.

```bash
make build
```

```bash
bin/hoodlum-fighter -port 8095
```

Then open <http://localhost:8095>. Every option can also be set in a JSON
config file (`-config configs/hoodlum-fighter.json`) or with `HOODLUM_*`
environment variables; `bin/hoodlum-fighter -help` lists them.

Default keys for player 1: arrow keys or **WASD** to move, **Z X** (or
**U I**) light/heavy punch, **C V** (or **J K**) light/heavy kick, **B** special
button, **Enter** start, **Esc** pause. *Quarter circle forward + punch* (↓ ↘ → + P)
throws Rico's fireball.

## Documentation

* [Installation](docs/INSTALL.md): building, systemd, TLS certificates
  (self-signed and Let's Encrypt), Docker, the arcade launcher.
* [Usage](docs/USAGE.md): playing, controls, the roster and its moves,
  game modes, settings, server configuration, HTTP API.
* [Design and architecture](docs/DESIGN.md): how the server, fight engine,
  input buffer, CPU, rendering, stages and audio work.
* [Security](docs/SECURITY.md): Landlock, seccomp, capabilities, systemd
  sandboxing, SELinux, AppArmor, web hardening.

## Development

```bash
make test
```

runs `go vet`, the Go tests and the JavaScript tests (`node --test`, Node
20 or later). `bin/hoodlum-fighter -static-dir web -sandbox=false` serves
the client from disk so edits show up on reload.
