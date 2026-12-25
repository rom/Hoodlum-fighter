# Hoodlum Fighter: design and architecture

<p align="center">
  <img src="images/super.jpg" alt="A super move in 3D: the camera pushes in on Vex, her pink glow lights both fighters and the wet street reflects them" width="820">
</p>

1. [Goals](#1-goals)
2. [Overview](#2-overview)
3. [The server](#3-the-server)
4. [The client](#4-the-client)
5. [Characters: rig, poses and looks](#5-characters-rig-poses-and-looks)
   * [3D models](#3d-models)
6. [The fight engine](#6-the-fight-engine)
7. [Input: devices, buffer and motions](#7-input-devices-buffer-and-motions)
8. [The CPU opponent](#8-the-cpu-opponent)
9. [Campaign and progression](#9-campaign-and-progression)
10. [Stages](#10-stages)
11. [Audio](#11-audio)
12. [Rendering, resolution and responsiveness](#12-rendering-resolution-and-responsiveness)
13. [Screens and UI](#13-screens-and-ui)
14. [Arcade launcher integration](#14-arcade-launcher-integration)
15. [Testing](#15-testing)
16. [Source map](#16-source-map)

## 1. Goals

* A one-on-one fighting game on a 2D plane in the tradition of the early 1990s
  arcade fighters: joystick motions (quarter circles, dragon punches,
  charges, 360s), chains, cancels, juggles, supers, dizzies, throws and a
  large roster with distinct styles.
* A 40-level arcade run with a boss every ten levels and a megaboss at the
  end; the player's fighter grows stronger (XP, strength, stamina) with
  every won level.
* No asset pipeline: every fighter, stage, effect, music track and sound
  is generated in code, so the whole client is about 1.3 MB (about
  200 KB compressed) and works offline once loaded.
* 3D fighters with real lighting and shadows, on hand-painted 2D stages,
  with a classic 2D look as an option and as the fallback.
* One static Go binary that serves the game, keeps the Top 10 and is
  hardened for the public internet; and a client that runs in any modern
  browser from a phone to a 4K TV.
* Integrates with the arcade launcher (start, exit, scores, gamepads)
  while also working on its own.

## 2. Overview

```
 browser                                              server (Go, one binary)
 ┌──────────────────────────────────────────┐         ┌──────────────────────────────┐
 │ main.js  screens · loop · audio cues     │  GET /  │ static files (embedded web/) │
 │   │                                      │ ──────▶ │ CSP, ETag, security headers  │
 │   ├─ engine.js  fight simulation 60 Hz   │         │                              │
 │   │    ├─ input.js  buffer + motions     │ /api/*  │ /api/config                  │
 │   │    ├─ fighters.js  roster data       │ ──────▶ │ /api/run    → HMAC run token │
 │   │    ├─ poses.js  animation library    │         │ /api/scores → top 10 tables  │
 │   │    └─ rig.js  skeleton + drawing     │         │ /healthz                     │
 │   ├─ ai.js  CPU (virtual pad)            │         │ rate limits · plausibility   │
 │   ├─ render.js  camera, fighters, HUD    │         │ sandbox: Landlock, seccomp,  │
 │   │    └─ render3d.js  3D fighters       │         │ caps, no_new_privs           │
 │   ├─ fx.js  sparks, projectiles, texts   │         │                              │
 │   ├─ stages.js  40 procedural stages     │         └──────────────────────────────┘
 │   ├─ audio.js  synth music, SFX, voice   │
 │   └─ campaign.js · settings.js · api.js  │
 └──────────────────────────────────────────┘
```

The game logic runs entirely in the browser. The server serves files,
issues run tokens and keeps the high scores.

## 3. The server

`cmd/hoodlum-fighter` loads the configuration (`internal/config`:
defaults < JSON file < `HOODLUM_*` environment < flags; unknown JSON keys
are errors), opens the score store, builds the HTTP server, applies the
sandbox and serves until `SIGTERM`.

* **`internal/server`**: the HTTP handlers. Static files come from the
  embedded `web/` (`go:embed`) or, for development, `-static-dir`. Every
  response carries a strict CSP (`script-src 'self'`, `style-src 'self'`,
  no inline code; the client sets styles only through the CSSOM),
  `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`,
  COOP/CORP and `frame-ancestors`. Static files get an ETag, and text
  files are sent gzip-compressed to browsers that accept it. API POSTs must
  be same-origin JSON of at most 16 KiB with no unknown fields.
* **Run tokens** (`tokens.go`): `POST /api/run` returns
  `base64url(nonce | start time | difficulty | level | HMAC-SHA256)`. A
  score must come with a valid, unexpired, unused token; it is bounded by
  `maxScorePerSecond ×` the run's real duration; difficulty and start
  level come from the token. Tokens live for `runTokenTTL` (7 days by
  default) because runs are saved in the browser and can be continued.
* **Scores** (`internal/scores`): one table per difficulty in
  `dataDir/scores.json`, written atomically (temp file, fsync, rename).
  Entries: name, score, level, fighter, max combo, cleared flag,
  difficulty, date. `?difficulty=all` merges the tables (what the arcade
  launcher reads).
* **Rate limits**: a token bucket per client IP for all requests and a
  stricter one for score submissions; `X-Forwarded-For` only from trusted
  proxies.
* **TLS**: optional, with hot reload on `SIGHUP`, an HTTP→HTTPS redirect
  listener that also serves ACME HTTP-01 challenges, and HSTS.
* **Sandbox** (`internal/sandbox`): after the listeners are open the
  process drops to an unprivileged user, sets `no_new_privs`, restricts
  the file system with Landlock (read the binary's files and config, write
  only the data directory, bind only its ports, connect nowhere), drops
  all capabilities and installs a seccomp filter. See
  [SECURITY.md](SECURITY.md), which also covers systemd, SELinux and
  AppArmor.

`internal/server/client_test.go` keeps server and client in step: the
level count in `campaign.js` and `stages.js`, the difficulties and themes
in `settings.js`, the roster ids in `fighters.js`, and that every file the
page references is embedded.

## 4. The client

Plain ES modules, no framework and no build step. The page is
`index.html` (a canvas, a layer for DOM screens, the touch controls) plus
`css/style.css` and `js/*.js`. The only third-party code is
[three.js](https://threejs.org) (MIT licence) for the 3D fighters: the
parts the game uses, tree-shaken and minified into one committed file,
`js/vendor/three.min.js` (578 KB, 144 KB compressed). It is loaded only
when 3D is on. `scripts/build-three.sh` rebuilds it from the list in
`tools/three/entry.js`.

The fight is drawn on one canvas with Canvas 2D; the 3D fighters are
rendered with WebGL into an off-screen canvas and composited into it
(see [3D models](#3d-models)). Menus, the select screen, results and
settings are DOM elements over the canvas, which keeps text crisp at
every resolution and makes them accessible to mouse, touch, keyboard and
gamepad alike.

## 5. Characters: rig, poses and looks

<p align="center">
  <img src="images/classic-2d.jpg" alt="The classic 2D drawings: the same skeleton drawn with vector shapes" width="820">
</p>

Fighters are not sprites. Each is a 2D skeleton (`rig.js`). In 2D
classic mode it is drawn with vector shapes every frame, as below; in 3D
mode the same skeleton is dressed in 3D geometry (see
[3D models](#3d-models)).

* **Proportions** (`makeDims`): height, build, muscle, belly, head size
  per fighter give limb lengths and radii; a 140 kg demolition worker and
  a wiry kickboxer come from the same code.
* **Pose** (`compilePose`): a pose is 17 numbers: hip position, torso and
  head angle, upper/lower angles for both arms, thigh/shin angles for both
  legs, rotation, squash and stretch, plus the hand shapes and facial
  expression. Angles are absolute (degrees from straight down, positive
  toward the facing direction), which makes blending poses simple. Feet
  can be planted with two-bone IK (`legIK`).
* **Solve** (`solve`): the pose becomes joint positions (shoulders, elbows,
  fists, hips, knees, ankles, toes, head), used both for drawing and for
  the hit and hurt boxes, so what you see is what hits.
* **Drawing** (`drawFighter`): limbs are tapered capsules shaded like
  cylinders (a gradient across the limb, lit from the stage's light
  direction, with a rim light in the stage's neon colour), drawn back to
  front: back arm, back leg, front leg, pelvis, torso (a bezier outline
  with waist taper, chest and bust), head, front arm. Clothing is drawn
  over the body: hoodies, tank tops, vests, jackets, suits, coats, gis,
  sports tops, shorts, baggy pants, tights, sneakers, boots, bare feet.
  Faces have eyes, brows and mouths for normal, hurt, shout and KO
  expressions, plus beards, scars, glasses, eye patches, masks, earrings.
  Thirteen hair styles, some with physics.
* **Secondary motion**: ponytails, dreads, scarves, belts and coat tails
  are verlet chains (`Chain`) simulated in world space, so they trail
  behind dashes and flips.
* **Looks** (`makeLook`): the four costumes per fighter rotate the hue of
  clothing colours (not skin or hair).
* **Animation** (`poses.js`): a library of key poses for stances, walking,
  crouching, jumping, flips, blocks, hit reactions, knockdowns, get-ups,
  victory and intro animations and about 40 attack poses. Attacks are
  sampled from three keys (anticipation, hit, recovery) timed to the
  move's start-up/active/recovery frames; state changes blend over a few
  frames.

### 3D models

<p align="center">
  <img src="images/roster.jpg" alt="The twenty fighters as 3D models in their stances" width="900">
</p>

The fight engine stays two-dimensional: positions, hit boxes and the
skeleton are the 2D ones above, so the game plays the same in 2D and 3D.
`render3d.js` dresses that skeleton in 3D geometry every frame:

* **Body**: every bone (upper arm, forearm, hand, thigh, shin, foot, neck)
  is a rigid part whose axis follows its two joints. Limbs are lathed
  (`limbGeo`): rounded ends with the fighter's radii and a muscle bulge
  that grows with the muscle stat. The torso is lofted through elliptical
  rings (`loftGeo`): pelvis, waist, belly, chest and shoulders, wider for
  heavy builds, with a bust for women and pecs on bare chests. The head
  is one smooth loft from chin to crown with nose, brow ridge, ears, eyes
  (white, iris, pupil), brows and mouth.
* **Depth**: x and y come from the 2D joints; z puts the near arm and leg
  in front of the body and the far ones behind it. Mirroring the model
  for the facing keeps the near limbs near.
* **Clothes and looks**: each costume colour becomes a material (matte
  cotton, shiny leather jackets and boots, tights). Sleeves follow the
  top (long, short, none), trousers the bottom (pants, baggy, shorts,
  tights, gi), shoes have soles, boots have shafts. Hoods, pockets and
  cords, collars, open jackets and vests, shirts and ties, belts with
  buckles, chains, dog tags, wraps and gloves, and 13 hair styles (caps
  cut to a hairline, spikes, mohawk fins, buns, afro, baseball caps,
  beanies), beards, moustaches, goatees, glasses, earrings, scars,
  headbands.
* **Secondary motion**: the verlet chains (ponytails, dreads, scarves,
  coat tails) become chains of capsules or cloth strips.
* **Expressions**: eyes narrow when hurt, close on a KO and blink; the
  mouth opens for shouts; brows frown.
* **Effects on the model**: hit flashes and tints light the materials
  (emissive), fades make them transparent.

**Camera.** The 3D camera reproduces the stage painter's perspective
exactly: it stands `ZP` = 900 units in front of the fight plane at the
height of the stage's horizon, with an off-centre frustum so that one
unit on the fight plane is one logical pixel and the floor line falls
where the painted floor expects it. So 3D feet stand on the 2D floor and
all 2D effects (sparks, fireballs, texts) line up with the 3D bodies.
The camera pans and rises with the fight like the 2D one, and pushes in
on the fighter starting a super and on the loser of a round (both in 2D
and 3D; screen shake off turns it off).

**Light.** Each stage sets the lights: a sky/ground hemisphere light
tinted by the time of day, a key light from the stage's light direction
that casts shadows, two neon rim lights from behind in the stage's sign
colours, and a weak fill from the camera. Fireballs, beams, supers and
the megaboss's second phase add coloured point lights, so a fireball
lights both fighters as it flies. Tone mapping is ACES filmic.

**Shadows and reflections.** Fighters cast shadows on an invisible floor
that only shows shadows (over the painted floor) and on themselves; the
head does not receive them, which keeps faces clean. On wet and polished
floors the fighters are drawn mirrored under the floor first, then faded
to the floor's reflectivity with one multiply pass.

**Passes.** Each frame the shadow map is drawn once; then, in order, the
reflections, the floor shadows and the two fighters, each fighter in its
own pass with the depth buffer cleared, so the attacker is drawn in front
as in 2D (render layers select what each pass draws). The result goes
into the 2D canvas between the stage and the effects. Ghost afterimages,
auras and the megaboss's red double stay 2D, behind the models.

**Showcases.** The select and versus screens show the 3D models on a
lit, slowly turning stand, rendered by the same WebGL renderer into
their own canvases.

**Fallbacks.** The module is loaded only when 3D is on and WebGL 2
works; if not, or if the GPU drops the WebGL context, the 2D drawings
take over at once. With quality "auto" the render scale and the shadow
map size follow the frame time.

## 6. The fight engine

`engine.js` runs at a fixed 60 steps per second, independent of the
display rate (the main loop accumulates time and steps; slow motion
scales the accumulator). It knows nothing about drawing or sound: it
emits events (`hit`, `sfx`, `announce`, `combo`, `ko`, `superFlash`, …)
that the presentation turns into sparks, shakes, audio and announcer
lines. This also lets the tests run whole matches in Node.

**State machine.** Each fighter is in one state: `stand`, `crouch`,
`walkF/B`, `guard`, `guardLow`, `jumpSquat`, `air`, `land`, `dashF/B`,
`attack`, `special`, `hitstun`, `blockstun`, `airhit`, `knockdown`,
`getup`, `dizzy`, `throwing`, `thrown`, `win`, `ko`, `intro`. A round goes
through `intro` (ROUND n … FIGHT!), `fight`, `ko` (slow motion, then the
winner's pose) and finally `over`.

**Moves.** Normals (`fighters.js`: `BASE_NORMALS` adjusted by a kit:
brawler, boxer, kicker, grappler, martial, muay thai, reach) have
start-up, active and recovery frames, damage, hit- and blockstun, hit
level (high, mid, low, overhead), push-back, chain targets and launch or
knockdown properties. Specials are data too: a kind (`projectile`,
`rising`, `spin`, `rush`, `rushCombo`, `flurry`, `aura`, `grab`, `whip`,
`flip`, `overhead`, `dive`, `teleport`, `counter`, `beam`, `barrage`) and
light/heavy parameter pairs. The engine implements each kind once.

**Hits.** Hitboxes are circles at the attacking limb's solved joint
(fist, toe, knee, elbow) during active frames; hurtboxes are capsules
along the defender's limbs and torso. A hit applies damage (with combo
scaling: −12 % per hit after the second, minimum 30 %; counter hits
+25 %), hitstop for both fighters, hit- or blockstun, push-back (against
the corner the attacker is pushed instead), meter for both sides, stun
(enough stun means dizzy), and possibly a launch, knockdown, wall/floor
bounce or juggle. Blocking needs holding back (low attacks need
down-back, overheads standing); chip damage comes from specials.

**Other systems.** Throws and throw techs, stamina costs and the
"TIRED!" fizzle, wake-up invulnerability, armour on boss charges, one
projectile per player on screen, projectile clashes, supers with a
screen freeze, the megaboss's second phase below 40 % health, the
camera (follows both fighters, rises for jumps), and both fighters
always staying on screen together.

## 7. Input: devices, buffer and motions

`input.js` has two parts.

**Devices** merge the keyboard (two players, rebindable, two keys per
action), up to two standard-mapping gamepads (D-pad and left stick with a
dead zone and generous diagonals) and the touch controls into a virtual
pad per player: up, down, left, right, LP, HP, LK, HK, SP, START. Keys
bound to both players go to player 2 in two-player mode.

**The input buffer** (one per fighter) stores the last 90 frames: the
direction in numpad notation relative to the facing (6 is always
"toward the opponent") and the buttons newly pressed that frame. Motions
are recognised backwards from the button press:

* `seq([2, 3, 6], window)`: the directions appear in this order within the
  window, and the last one no more than a few frames before the button.
  Leniency (input assist, easy difficulties) widens windows and lets
  players skip the diagonals.
* `circle` for 360s (all four cardinals within 36 frames), charge
  counters for `[←] →` and `[↓] ↑`, `mashed` for three presses.
* Button presses are consumed when used, so one press cannot trigger two
  moves, and unused presses stay available for a few frames (buffering
  into links, reversals and cancels).
* The engine checks supers first, then specials ordered from the most to
  the least complex motion (360 > half circles > dragon punches > charges
  > quarter circles > mash), then throws and normals, which resolves
  overlaps such as 6 2 3 6 (a dragon punch that also contains a quarter
  circle).
* A dash needs a return to neutral between the two taps, so 236236 does
  not dash; a 360 ending in up can still throw during the first frames of
  the jump.

## 8. The CPU opponent

`ai.js` drives a virtual pad exactly like a player, so the CPU obeys the
same rules: it has to enter motions, it can be thrown out of start-up,
it pays stamina. A profile per difficulty sets reaction time (frames
before it may respond), block, low-block and anti-air chances, how often
it uses specials, combos and throws, its aggression and how often it
punishes whiffs. The level (1–40) sharpens these further. Decisions are
plans: short sequences of `{direction, buttons, frames}` that enter a
combo (e.g. ↓LK, ↓LK, ↓↘→+HP) or a special's motion.

## 9. Campaign and progression

`campaign.js`:

* `opponentPlan(fighter, seed)`: 40 opponents shuffled from the roster
  (no repeats until the bag is empty), bosses at 10/20/30, the megaboss
  at 40, a mirror match late in the run.
* `cpuScaling(level, difficulty)`: CPU damage and health rise with the
  level and the difficulty.
* `playerBonus(run)`: strength → damage, stamina → stamina bar, stamina
  regeneration and health.
* `winLevel(run, fight, player)`: the level's score breakdown, XP,
  strength and stamina gains (+1 each, +3 for bosses), rank-ups.
* The run (plan, level, score, XP, stats, continues used, token) is saved
  in local storage after every level; the profile records unlocked
  bosses and best scores.

## 10. Stages

<p align="center">
  <img src="images/stages.jpg" alt="All forty stages" width="900">
</p>

`stages.js` builds 40 stages from nine themes (alley, night market,
subway, docks, basketball court, rooftop, fight club, foundry, casino,
penthouse, throne room, parking garage, helipad) with variants for time
of day (day, dusk, dawn, night, storm), weather (rain, snow, fog, heat
haze, smoke) and a palette per level. Each stage has parallax layers
(sky, skyline, mid buildings, near facades), a perspective floor with
reflections on wet or polished floors, and animated details: neon signs
that flicker, crowds that cheer harder as the fight heats up (`excite`),
passing trains, lanterns, sparks, steam, lightning.

Static parts of each layer are drawn once into off-screen canvases at
device resolution; per frame only the visible slice is copied and the
animated parts are drawn on top. Fog, haze and vignette are combined into
one cached overlay. The stage also tells the fighter renderer where the
light comes from and which rim colour to use, so fighters sit in the
scene.

## 11. Audio

`audio.js` synthesises everything with the Web Audio API: no audio files.

* **Music**: a sequencer with look-ahead scheduling plays songs generated
  from a seed: each level gets a style (street funk, boom bap, synthwave,
  chiptune, salsa, dub, eurobeat, street rock, drum'n'bass, industrial),
  key, mode, chord progression, groove, bass line, lead instrument and a
  motif developed over a 32-bar form (intro, A, breakdown with a build,
  drop). The bosses have their own heavier tracks and the megaboss an
  orchestral metal track with choir. Menus, versus, victory and defeat
  jingles, game over, ending and high score have their own tracks.
  Changing track crossfades.
* **Sound effects**: hits by strength, blocks, parries, whiffs, fireballs,
  jumps, landings, throws, grunts, KO, super flash, combo steps that rise
  in pitch, menu sounds, bells, crowd cheers.
* **Mixing**: separate music and effects buses with sidechain ducking, a
  shared reverb, a compressor and a soft clipper.
* **Announcer**: the browser's speech synthesis (deep English voice when
  available) for "Round one", "Fight!", "K.O.", "Perfect", names.

Audio starts on the first user gesture (browser policy) and pauses when
the tab is hidden.

## 12. Rendering, resolution and responsiveness

The fight is drawn in logical units: the view is always 720 units tall
and 960–1706 units wide depending on the screen's aspect ratio (4:3 up to
about 21:9; wider or taller screens are letterboxed). The canvas backing
store follows the device pixel ratio, capped at 3840×2160, so a 4K TV
gets a native-resolution picture and a phone does not waste fill rate.
With quality "auto" the client measures frame times and lowers the
render scale when frames take too long (and raises it again).

Draw order: stage background, shadows, afterimages, auras, fighters (3D
or 2D, the attacker in front), whips and chains, projectiles, particles,
stage foreground (rain, fog, vignette), HUD, overlay texts (combo
counter, special names, announcer, super banner, flashes). A camera zoom
(supers, KOs) applies to everything but the HUD.

<p align="center">
  <img src="images/tv-4k.jpg" alt="A fight at 3840 by 2160: Rico and Doc Volt as 3D models in a rainy alley" width="820">
</p>

The DOM screens use `clamp()`-based sizes from the viewport and media
queries for portrait screens, and respect safe-area insets. Touch
controls appear automatically on coarse-pointer devices during fights.

## 13. Screens and UI

`main.js` owns a small screen system: a screen is a DOM tree plus
optional hooks (`back`, `action`, `tick`, `music`). Navigation is spatial:
the direction keys move the focus to the nearest focusable element in
that direction, so the same code serves vertical menus, grids and tabs;
left/right adjust values on sliders and choices. Keyboard, gamepad, mouse
and touch all work everywhere.

Flows: title (with an attract-mode CPU fight behind it) → difficulty →
character select (costume by button) → versus screen → fight → result
tally → next level, or continue countdown → game over → name entry →
Top 10. Versus and Training have their own set-up screens; the pause
menu gives training options, the move list and settings mid-fight.

## 14. Arcade launcher integration

* Starts with the launcher's standard arguments (`-listen`, `-port`,
  `-data-dir`, `-trust-proxy-headers`) and answers `/healthz`.
* Reads gamepads natively; the catalog's key map matches the default
  bindings.
* A tap on Esc pauses; the launcher's long Esc press exits; **Exit to
  arcade** in the menus posts `{source: "arcade-bridge", type: "exit"}` to
  the parent frame.
* The score POST to `/api/scores` marks the end of a run for the
  launcher, and `/api/scores?difficulty=all` feeds its hall of fame.

## 15. Testing

* `go test ./...`: configuration precedence and validation, the shipped
  config, headers and CSP, static file safety, API validation, the token
  life cycle (expiry, reuse, foreign keys), score statistics checks, rate
  limits, the score store, the sandbox (in a child process), and the
  client/server consistency checks.
* `node --test test/*.test.mjs`: the input buffer; every special and
  super of all 20 fighters entered as real motions through the buffer;
  air specials; full CPU-vs-CPU matches on all six difficulties (finite
  state, fighters inside the world, the match ends); the campaign
  (bosses, progression); the megaboss's second phase; every fighter and
  costume building a 3D model, models following the skeleton through
  whole CPU fights (finite, within reach), hit flashes and fades.
* `go test` also checks that gzip is served for text files and that the
  three.js bundle is embedded and free of `eval`.
* Browser checks with Playwright (headless Chromium) during development:
  complete arcade runs including score submission, all screens at phone,
  desktop and 4K sizes, no console errors under the production CSP.

## 16. Source map

| Path | Contents |
|---|---|
| `cmd/hoodlum-fighter/` | entry point: config, logging, listeners, signals, sandbox |
| `internal/config/` | configuration model, loading and validation |
| `internal/server/` | HTTP server, API, tokens, rate limits, TLS reload |
| `internal/scores/` | high score store |
| `internal/sandbox/` | Landlock, seccomp, capabilities, user switch |
| `web/index.html`, `web/css/` | page and styles |
| `web/js/main.js` | screens, game loop, audio cues, touch, launcher |
| `web/js/engine.js` | fight simulation |
| `web/js/input.js` | devices, input buffer, motions |
| `web/js/fighters.js` | roster and moves |
| `web/js/rig.js`, `poses.js` | skeleton, drawing, animation |
| `web/js/ai.js` | CPU opponent |
| `web/js/render.js`, `fx.js` | camera, HUD, effects |
| `web/js/render3d.js`, `web/js/vendor/` | 3D fighters, three.js bundle and licence |
| `tools/three/` | the three.js parts bundled (see `scripts/build-three.sh`) |
| `web/js/stages.js` | stages |
| `web/js/audio.js` | music, sound effects, announcer |
| `web/js/campaign.js`, `settings.js`, `api.js`, `util.js` | campaign, settings, server API, helpers |
| `deploy/` | systemd units, SELinux module, AppArmor profile, arcade entry |
| `scripts/` | installer, self-signed and Let's Encrypt certificates, three.js bundle |
| `test/` | JavaScript tests |
