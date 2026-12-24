// Hoodlum Fighter: the application shell. Owns the main loop, the screens
// (title, character select, versus, results, settings, top 10 ...), the
// arcade campaign flow, sound and music cues, touch controls, and the
// arcade-launcher integration (exit message, score submission).
//
// The fight itself runs in engine.js at a fixed 60 steps per second; this
// module feeds it inputs (devices or CPU), forwards its events to effects,
// audio and the announcer, and draws it with render.js.

import { Devices, keyLabel, ACTIONS, DEFAULT_KEYS } from './input.js';
import { Fight, Fighter } from './engine.js';
import { CpuController } from './ai.js';
import { Renderer, Showcase, portraitCanvas, VIEW_H } from './render.js';
import { Effects } from './fx.js';
import { FIGHTERS, BOSSES, ALL, byId, MOTION_TEXT } from './fighters.js';
import { makeLook } from './rig.js';
import * as Settings from './settings.js';
import * as Camp from './campaign.js';
import { api } from './api.js';
import { GameAudio, announce } from './audio.js';
import { stageForLevel, StageRenderer, drawStagePreview, LEVEL_COUNT } from './stages.js';
import { el, $, $$, clamp, fmtInt, fmtDec, relabel } from './util.js';
import { t as tr, N_, lang, locale, onLang, pickLang, setLang } from './i18n.js';
import { mountFlags, showFlags } from './flags.js';

// --- globals ------------------------------------------------------------------------------

const canvas = $('#game');
const screensEl = $('#screens');
const touchEl = $('#touch');
const framed = window.parent !== window;

const devices = new Devices();
const audio = new GameAudio();
const renderer = new Renderer(canvas);
const fx = new Effects();

let server = {
  title: 'Hoodlum Fighter', version: 'dev', difficulties: Settings.DIFFICULTIES.map((d) => d.id), defaultDifficulty: 'normal',
  levels: 40, scoresPerTable: 10, maxNameLength: 12, allowLevelSelect: false, roundsToWin: 2, roundTime: 99, touchControls: 'auto',
  music: true, announcer: true, offline: true,
};
let settings = Settings.load(server);
let profile = Camp.loadProfile();

let scene = null; // the running fight: { fight, stage, cpus, hud, demo, paused, onOver, training }
let screen = null; // the visible screen object
let backdrop = { stage: null, renderer: null, t: 0 }; // stage drawn behind menus when no fight runs
let capture = null; // key rebinding callback
let lastTime = performance.now();
let acc = 0;
let perf = { sum: 0, n: 0, t: 0, fps: 60 };

// --- settings application -----------------------------------------------------------------

function applySettings() {
  Settings.applyTheme(settings);
  devices.setKeys(settings.keys);
  audio.setVolumes({ master: settings.volMaster, music: settings.volMusic, sfx: settings.volSfx });
  audio.setMusicEnabled(settings.music);
  audio.setSfxEnabled(settings.sfx);
  fx.quality = settings.effects;
  const q = { high: 1, medium: 0.75, low: 0.5 }[settings.quality];
  renderer.quality = q || autoQuality;
  renderer.resize();
  updateTouch();
}
let autoQuality = 1;

function saveSettings() { Settings.save(settings); applySettings(); }
function saveLang(code) { settings.lang = code; Settings.save(settings); }

// --- audio helpers ---------------------------------------------------------------------------

function music(id) { if (id) audio.playMusic(id); }
function sfx(name, o) { audio.sfx(name, o); }
function say(text) { if (settings.announcer && settings.sfx) announce(text, { enabled: true }); }
const unlockAudio = () => audio.unlock();
window.addEventListener('pointerdown', unlockAudio, { capture: true });
window.addEventListener('keydown', unlockAudio, { capture: true });

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toast.h);
  toast.h = setTimeout(() => t.classList.remove('on'), ms);
}

// --- launcher integration ----------------------------------------------------------------------

/** Ask the arcade launcher (when we run inside it) to close the game. */
function exitToLauncher() {
  if (scene && !scene.demo) endScene();
  audio.stopMusic(0.3);
  try { window.parent.postMessage({ source: 'arcade-bridge', type: 'exit' }, '*'); } catch { /* ignore */ }
}

// --- screens and menu navigation -----------------------------------------------------------------

/**
 * Show a screen. def: { el, music, back(), action(player, action) -> bool,
 * tick(dt), leave(), focus (element), cls, relabel() after a language change }
 */
function show(def) {
  if (screen) leaveScreen(screen);
  if (scene && scene.demo && !def.demo) endScene();
  screen = def;
  def.timers = [];
  const node = el('div.screen', null, def.el);
  def.root = node;
  if (def.cls) for (const c of def.cls.split(' ')) node.classList.add(c);
  screensEl.append(node);
  requestAnimationFrame(() => node.classList.add('on'));
  if (def.music) music(def.music);
  const first = def.focus || $('[data-nav]', node);
  if (first) setFocus(first, true);
  updateTouch();
}

function leaveScreen(s) {
  for (const t of s.timers) clearTimeout(t);
  if (s.leave) s.leave();
  const node = s.root;
  node.classList.remove('on');
  node.style.pointerEvents = 'none';
  setTimeout(() => node.remove(), 260);
}

function hideScreen() {
  if (screen) leaveScreen(screen);
  screen = null;
  updateTouch();
}

function later(fn, ms) { const s = screen; const h = setTimeout(() => { if (screen === s) fn(); }, ms); if (s) s.timers.push(h); return h; }

function setFocus(node, silent) {
  if (!screen) return;
  for (const n of $$('.focus', screen.el)) n.classList.remove('focus');
  screen.cur = node;
  if (!node) return;
  node.classList.add('focus');
  node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (!silent) sfx('menuMove', { intensity: 0.3 });
  if (node.onFocus) node.onFocus();
}

function navigable() {
  return $$('[data-nav]', screen.el).filter((n) => n.offsetParent !== null && !n.disabled);
}

function moveFocus(dir) {
  const cur = screen.cur;
  if (cur && cur.onAdjust && (dir === 'left' || dir === 'right')) { cur.onAdjust(dir === 'left' ? -1 : 1); sfx('menuMove', { intensity: 0.3 }); return; }
  const items = navigable();
  if (!items.length) return;
  if (!cur || !items.includes(cur)) { setFocus(items[0]); return; }
  const r = cur.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const v = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[dir];
  let best = null, bestScore = Infinity;
  for (const n of items) {
    if (n === cur) continue;
    const q = n.getBoundingClientRect();
    const dx = q.left + q.width / 2 - cx, dy = q.top + q.height / 2 - cy;
    const along = dx * v[0] + dy * v[1];
    if (along <= 4) continue;
    const across = Math.abs(dx * v[1] + dy * v[0]);
    const score = along + across * 2.5;
    if (score < bestScore) { bestScore = score; best = n; }
  }
  if (!best && (dir === 'up' || dir === 'down')) {
    // wrap around vertical lists
    const i = items.indexOf(cur);
    best = dir === 'down' ? items[(i + 1) % items.length] : items[(i - 1 + items.length) % items.length];
  }
  if (best) setFocus(best);
}

function activate(node) {
  if (!node) return;
  if (node.onActivate) { sfx('menuSelect', { intensity: 0.4 }); node.onActivate(); }
  else if (node.onAdjust) node.onAdjust(1);
}

function goBack() {
  if (screen && screen.back) { sfx('menuBack', { intensity: 0.4 }); screen.back(); }
}

/** One menu action from any device. */
function menuAction(player, action) {
  if (!screen) return;
  if (screen.action && screen.action(player, action)) return;
  switch (action) {
    case 'up': case 'down': case 'left': case 'right': moveFocus(action); break;
    case 'LP': case 'LK': case 'START': activate(screen.cur); break;
    case 'HP': case 'HK': case 'BACK': case 'ESC': goBack(); break;
  }
}

/** Keyboard key -> list of { player, action }. */
function keyActions(code) {
  const out = [];
  if (code === 'Escape' || code === 'Backspace') return [{ player: 0, action: 'ESC' }];
  if (code === 'Space') return [{ player: 0, action: 'LP' }];
  for (const [p, pi] of [['p1', 0], ['p2', 1]]) {
    for (const a of ACTIONS) if ((devices.keys[p][a] || []).includes(code)) out.push({ player: pi, action: a });
  }
  return out;
}

devices.onAnyKey((code, e) => {
  if (capture) { e.preventDefault(); capture(code); return; }
  if (e.repeat && !/^Arrow/.test(code)) return;
  const acts = keyActions(code);
  if (scene && !scene.paused && !screen) {
    if (scene.demo) { if (acts.length) demoInterrupt(); return; }
    if (code === 'Escape' || acts.some((a) => a.action === 'START')) pauseFight();
    return;
  }
  if (!screen) return;
  // Both players' keys navigate menus. On a two-player screen a key bound
  // to both players belongs to player 2 (as in the fight itself).
  const two = !!screen.twoPlayer;
  const seen = new Set();
  for (const a of two ? acts.slice().reverse() : acts) {
    const key = two ? a.player + a.action : a.action;
    if (seen.has(key) || (two && a.player === 0 && acts.some((b) => b.player === 1))) continue;
    seen.add(key);
    menuAction(two ? a.player : 0, a.action);
    if (!screen) break;
  }
});

function pollPads() {
  const edges = devices.padEdges();
  if (!edges.length) return;
  for (const e of edges) {
    if (scene && !scene.paused && !screen) {
      if (scene.demo) { demoInterrupt(); return; }
      if (e.action === 'START' || e.action === 'BACK') pauseFight();
      continue;
    }
    if (screen) menuAction(e.player, e.action);
  }
}

// --- menu building helpers ------------------------------------------------------------------------

/** label: an N_() text, or a function when it has parameters. */
function item(label, onActivate, opt = {}) {
  const n = el('button.item', { type: 'button', 'data-nav': true }, el('span', { text: typeof label === 'function' ? label : () => tr(label) }), opt.val !== undefined ? el('span.val', { text: opt.val }) : null);
  if (opt.small) n.classList.add('small');
  n.onActivate = onActivate;
  n.addEventListener('click', () => { setFocus(n, true); activate(n); });
  n.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse' && screen && screen.cur !== n) setFocus(n, true); });
  return n;
}

/** A setting that cycles through values with left/right. */
function choice(label, values, get, set) {
  const idx = () => Math.max(0, values.findIndex((v) => v[0] === get()));
  const val = el('span.val', { text: () => '◂ ' + tr(values[idx()][1]) + ' ▸' });
  const n = el('button.item.small', { type: 'button', 'data-nav': true }, el('span', { text: () => tr(label) }), val);
  const render = () => relabel(val);
  n.onAdjust = (d) => { const i = (idx() + d + values.length) % values.length; set(values[i][0]); render(); };
  n.addEventListener('click', () => { setFocus(n, true); n.onAdjust(1); sfx('menuMove', { intensity: 0.3 }); });
  n.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') setFocus(n, true); });
  return n;
}

function slider(label, min, max, step, get, set, fmt = (v) => Math.round(v * 100) + (lang() === 'sv' ? '\u00a0%' : '%')) {
  const show = () => { const v = get(); const k = Math.round(((v - min) / (max - min)) * 10); return '▮'.repeat(k) + '▯'.repeat(10 - k) + ' ' + fmt(v); };
  const val = el('span.val', { text: show });
  const n = el('button.item.small', { type: 'button', 'data-nav': true }, el('span', { text: () => tr(label) }), val);
  const render = () => relabel(val);
  n.onAdjust = (d) => { set(clamp(Math.round((get() + d * step) / step) * step, min, max)); render(); };
  n.addEventListener('click', (e) => {
    setFocus(n, true);
    const r = n.getBoundingClientRect();
    n.onAdjust(e.clientX > r.left + r.width / 2 ? 1 : -1);
  });
  n.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') setFocus(n, true); });
  return n;
}

const onOff = [[true, N_('On')], [false, N_('Off')]];
const difficultyName = (id) => tr(Settings.DIFFICULTIES.find((d) => d.id === id)?.name || id);

const word = (text) => el('span', { text });

function logo() {
  return el('div.logo', null, el('span.l1', { text: 'HOODLUM' }), el('span.l2', { text: 'FIGHTER' }), el('div.tag', { text: () => tr('Street justice · {n} levels', { n: Camp.LEVELS }) }));
}

// --- backdrop (stage behind menus) -----------------------------------------------------------------

function setBackdrop(level) {
  const st = stageForLevel(level);
  if (backdrop.stage && backdrop.stage.id === st.id) return;
  if (backdrop.renderer) backdrop.renderer.dispose();
  backdrop.stage = st;
  backdrop.renderer = new StageRenderer(st);
}

function drawBackdrop(time) {
  const r = renderer;
  r.begin();
  if (backdrop.renderer) {
    const W = r.viewW;
    const camX = 1000 + Math.sin(time * 0.05) * (1000 - W / 2) * 0.8;
    const view = { w: W, h: VIEW_H, scale: r.scale, camX: clamp(camX, W / 2, 2000 - W / 2), camY: 0, t: time, shake: { x: 0, y: 0 } };
    backdrop.renderer.excite = 0.2;
    backdrop.renderer.drawBack(r.ctx, view);
    backdrop.renderer.drawFront(r.ctx, view);
  }
  r.end();
}

// --- fights ----------------------------------------------------------------------------------------

/**
 * Start a fight scene.
 * o: { p1: {def, alt, cpu, bonus, mul}, p2: {...}, level, difficulty, cpuLevel, training, demo, hud, onOver, roundsToWin, roundTime }
 */
function startScene(o) {
  endScene();
  const mk = (p, side) => {
    const f = new Fighter(p.def, { side, alt: p.alt || 0, cpu: !!p.cpu, bonus: p.bonus, mul: p.mul });
    f.buf.lenient = p.cpu ? 0 : Math.max(settings.assist, p.assist || 0);
    return f;
  };
  const f1 = mk(o.p1, 0), f2 = mk(o.p2, 1);
  const fight = new Fight({
    f1, f2, roundsToWin: o.roundsToWin || settings.roundsToWin, roundTime: o.roundTime ?? settings.roundTime,
    viewW: renderer.viewW, training: !!o.training,
  });
  fight.trainingMeter = !!o.training;
  const cpus = [];
  const wire = (f, p, opp) => {
    if (p.cpu) {
      const c = new CpuController(o.difficulty || settings.difficulty, o.cpuLevel || 1);
      cpus.push({ c, me: f, opp });
      f.ctrl = () => c.read();
    } else if (p.dummy) {
      f.ctrl = () => dummyPad(scene, f, opp);
    } else {
      f.ctrl = () => devices.read(p.player || 0);
    }
  };
  wire(f1, o.p1, f2);
  wire(f2, o.p2, f1);
  const stage = new StageRenderer(stageForLevel(o.level || 1));
  fx.clear();
  scene = { fight, stage, cpus, hud: o.hud || {}, demo: !!o.demo, paused: false, onOver: o.onOver, training: !!o.training, o, dummy: 'stand', overDone: false };
  acc = 0;
  if (!o.demo) music('level:' + (o.level || 1));
  updateTouch();
  return scene;
}

function endScene() {
  if (!scene) return;
  scene.stage.dispose();
  scene = null;
  devices.twoPlayer = false;
  fx.clear();
  updateTouch();
}

/** Training dummy behaviour. */
function dummyPad(sc, me, opp) {
  const s = { up: false, down: false, left: false, right: false, LP: false, HP: false, LK: false, HK: false, SP: false, START: false };
  if (!sc) return s;
  const back = me.x < opp.x ? 'left' : 'right';
  switch (sc.dummy) {
    case 'crouch': s.down = true; break;
    case 'jump': s.up = true; break;
    case 'block': s[back] = true; break;
    case 'blockLow': s[back] = true; s.down = true; break;
  }
  return s;
}

function stepScene() {
  const sc = scene;
  const fight = sc.fight;
  for (const { c, me, opp } of sc.cpus) c.update(fight, me, opp);
  fight.step();
  for (const e of fight.events) handleEvent(e, sc);
  fight.events.length = 0;
  fx.update(1);
  if (!settings.shake) fx.shake = 0;
}

const SAY = { 'FIGHT!': 'Fight!', 'K.O.': 'K.O.!', 'DOUBLE K.O.': 'Double K.O.', 'TIME!': 'Time!', 'FINAL ROUND': 'Final round!', 'OVERLORD UNLEASHED': 'The Overlord is unleashed!' };

function handleEvent(e, sc) {
  const quiet = sc.demo;
  switch (e.t) {
    case 'sfx':
      if (!quiet) sfx(e.name, { pan: e.pan, intensity: e.intensity });
      return;
    case 'announce':
      if (quiet) return;
      fx.event(e);
      if (e.text === 'FIGHT!') sfx('fight', { intensity: 0.9 });
      else if (e.text.startsWith('ROUND') || e.text === 'FINAL ROUND') sfx('roundBell', { intensity: 0.7 });
      say(SAY[e.text] || `Round ${e.p.n}`); // the announcer always speaks English
      return;
    case 'combo':
      if (!quiet) fx.event(e);
      if (!quiet) sfx('comboStep', { pitch: 1 + 0.08 * Math.min(12, e.n), intensity: 0.5 });
      return;
    case 'superFlash':
      fx.event(e);
      return;
    case 'ko':
      fx.event(e);
      if (!quiet) later(() => sfx('crowdCheer', { intensity: 0.8 }), 400);
      return;
    case 'roundResult':
      if (quiet) return;
      if (e.perfect) { fx.event({ t: 'announce', text: N_('PERFECT!'), big: true }); sfx('perfect'); say('Perfect!'); }
      else if (e.winner !== null && e.winner !== undefined && sc.fight.f[e.winner]) {
        const w = sc.fight.f[e.winner];
        fx.event({ t: 'announce', text: N_('{name} WINS'), p: { name: w.def.name } });
        say(`${w.def.name.toLowerCase()} wins`);
      } else { fx.event({ t: 'announce', text: N_('DRAW') }); say('Draw game'); }
      return;
    case 'matchOver':
      if (!sc.overDone) {
        sc.overDone = true;
        const res = sc.fight.result;
        if (sc.onOver) setTimeout(() => { if (scene === sc) sc.onOver(res, sc); }, 600);
      }
      return;
    default:
      fx.event(e);
  }
}

function pauseFight() {
  if (!scene || scene.paused || scene.demo) return;
  scene.paused = true;
  sfx('menuBack', { intensity: 0.4 });
  show(pauseScreen());
}

function resumeFight() {
  if (!scene) return;
  hideScreen();
  scene.paused = false;
  lastTime = performance.now();
  acc = 0;
}

document.addEventListener('visibilitychange', () => { if (document.hidden && scene && !scene.demo) pauseFight(); });

// --- the main loop --------------------------------------------------------------------------------

function frame(now) {
  const dt = Math.min(0.1, (now - lastTime) / 1000);
  lastTime = now;
  pollPads();
  const time = now / 1000;
  if (scene) {
    if (!scene.paused) {
      acc += dt * 60 * scene.fight.timeScale;
      let n = 0;
      while (acc >= 1 && n < 6) { stepScene(); if (!scene) break; acc -= 1; n++; }
      if (n >= 6) acc = 0;
    }
    if (scene) {
      const hud = { ...scene.hud, inputs: settings.inputDisplay && !scene.demo, debug: settings.hitboxes && !scene.demo, menu: !!screen };
      renderer.drawFight(scene.fight, scene.stage, fx, hud, time);
    }
  } else {
    drawBackdrop(time);
  }
  if (screen && screen.tick) screen.tick(dt, time);
  trackPerf(dt);
  requestAnimationFrame(frame);
}

/** Automatic quality: lower the render resolution when frames run long. */
function trackPerf(dt) {
  perf.sum += dt; perf.n++; perf.t += dt;
  if (perf.t < 2.5) return;
  const avg = perf.sum / perf.n;
  perf.fps = Math.round(1 / avg);
  perf.sum = 0; perf.n = 0; perf.t = 0;
  if (settings.quality !== 'auto' || document.hidden) return;
  if (avg > 0.024 && autoQuality > 0.5) { autoQuality = Math.max(0.5, autoQuality - 0.15); renderer.quality = autoQuality; renderer.resize(); }
  else if (avg < 0.0175 && autoQuality < 1) { autoQuality = Math.min(1, autoQuality + 0.05); renderer.quality = autoQuality; renderer.resize(); }
}

window.addEventListener('resize', () => { renderer.resize(); updateRotateHint(); });

// --- touch controls -------------------------------------------------------------------------------

const coarse = matchMedia('(pointer: coarse)');

function touchWanted() {
  return settings.touch === 'on' || (settings.touch === 'auto' && (coarse.matches || 'ontouchstart' in window && navigator.maxTouchPoints > 0));
}

function updateTouch() {
  const on = touchWanted() && scene && !scene.demo && !scene.paused && !screen;
  touchEl.hidden = !on;
  showFlags(!scene || !!screen);
  if (!on) for (const k of Object.keys(devices.touch)) devices.touch[k] = false;
  updateRotateHint();
}

function updateRotateHint() {
  const h = $('#rotate-hint');
  h.hidden = !(touchWanted() && innerHeight > innerWidth * 1.1);
}

(function setupTouch() {
  const stick = $('#stick'), base = $('.stick-base', stick), knob = $('.stick-knob', stick);
  let id = null, ox = 0, oy = 0;
  const setDirs = (dx, dy) => {
    const t = devices.touch;
    t.up = t.down = t.left = t.right = false;
    const d = Math.hypot(dx, dy);
    if (d < 16) return;
    const a = Math.atan2(dy, dx);
    if (Math.cos(a) > 0.38) t.right = true;
    if (Math.cos(a) < -0.38) t.left = true;
    if (Math.sin(a) > 0.38) t.down = true;
    if (Math.sin(a) < -0.38) t.up = true;
  };
  stick.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    id = e.pointerId; ox = e.clientX; oy = e.clientY;
    stick.setPointerCapture(id);
    const r = stick.getBoundingClientRect();
    for (const n of [base, knob]) { n.style.left = (ox - r.left) + 'px'; n.style.top = (oy - r.top) + 'px'; }
  });
  stick.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const r = stick.getBoundingClientRect();
    let dx = e.clientX - ox, dy = e.clientY - oy;
    const max = 55 * settings.touchSize, d = Math.hypot(dx, dy);
    if (d > max) {
      // drag the base along so direction changes stay quick
      ox += (dx / d) * (d - max); oy += (dy / d) * (d - max);
      dx = e.clientX - ox; dy = e.clientY - oy;
      base.style.left = (ox - r.left) + 'px'; base.style.top = (oy - r.top) + 'px';
    }
    knob.style.left = (ox - r.left + dx) + 'px'; knob.style.top = (oy - r.top + dy) + 'px';
    setDirs(dx, dy);
  });
  const end = (e) => {
    if (e.pointerId !== id) return;
    id = null;
    setDirs(0, 0);
    for (const n of [base, knob]) { n.style.left = ''; n.style.top = ''; }
  };
  stick.addEventListener('pointerup', end);
  stick.addEventListener('pointercancel', end);
  for (const b of $$('#pad-buttons .tb')) {
    const k = b.dataset.btn;
    const on = (e) => { e.preventDefault(); devices.touch[k] = true; b.classList.add('down'); if (navigator.vibrate) navigator.vibrate(8); };
    const off = () => { devices.touch[k] = false; b.classList.remove('down'); };
    b.addEventListener('pointerdown', on);
    b.addEventListener('pointerup', off);
    b.addEventListener('pointercancel', off);
    b.addEventListener('pointerleave', off);
  }
  $('#touch-pause').addEventListener('click', () => pauseFight());
  touchEl.addEventListener('contextmenu', (e) => e.preventDefault());
})();

// --- title / attract mode ---------------------------------------------------------------------------

function startDemo() {
  const pool = FIGHTERS;
  const a = pool[(Math.random() * pool.length) | 0];
  let b = pool[(Math.random() * pool.length) | 0];
  if (b === a) b = pool[(pool.indexOf(a) + 3) % pool.length];
  startScene({
    p1: { def: a, alt: 0, cpu: true }, p2: { def: b, alt: 1, cpu: true }, level: 1 + ((Math.random() * LEVEL_COUNT) | 0),
    difficulty: 'hard', cpuLevel: 20, demo: true, roundsToWin: 1, roundTime: 60,
    onOver: () => { if (scene && scene.demo) startDemo(); },
  });
}

function demoInterrupt() {
  // any input during the attract demo just brings the menu back into focus
  if (screen && screen.cur) screen.cur.classList.add('focus');
}

function titleScreen() {
  if (!scene || !scene.demo) startDemo();
  const run = Camp.loadRun();
  const menu = el('div.menu', null,
    item(N_('Arcade'), () => difficultyScreen()),
    run ? item(N_('Continue run'), () => resumeRun(run), { val: () => tr('Lv {n}', { n: run.level }) + ` · ${byId(run.fighter).name}` }) : null,
    item(N_('Versus'), () => versusMenu()),
    item(N_('Training'), () => trainingSetup()),
    item(N_('Top 10'), () => scoresScreen(settings.difficulty)),
    item(N_('Move list'), () => movesScreen()),
    item(N_('Settings'), () => settingsScreen(() => titleScreen())),
    framed ? item(N_('Exit to arcade'), () => exitToLauncher()) : null,
  );
  const node = el('div', null, logo(), el('div.panel', null, menu),
    el('div.hint', null, word(() => tr('Move')), ' ', el('kbd', { text: '↑↓' }), ' · ', word(() => tr('Select')), ' ', el('kbd', { text: 'Enter' }), ' / ', el('kbd', { text: () => keyLabel(settings.keys.p1.LP[0]) }), ' · ', word(() => tr('Back')), ' ', el('kbd', { text: 'Esc' }),
      framed ? word(() => ' · ' + tr('Hold Esc to leave the arcade')) : ''),
    el('div.foot', { text: () => `v${server.version}${server.offline ? ' · ' + tr('offline') : ''}` }));
  show({ el: node, cls: 'dim', music: 'title', demo: true, back: framed ? () => {} : null });
}

// --- arcade ----------------------------------------------------------------------------------------

function difficultyScreen() {
  const items = Settings.DIFFICULTIES.filter((d) => server.difficulties.includes(d.id)).map((d) => {
    const c = Camp.DIFF[d.id];
    const n = item(d.name, () => characterSelect({ mode: 'arcade', difficulty: d.id, back: () => difficultyScreen(), done: (picks) => startArcade(d.id, picks[0]) }), { val: () => (c.continues === Infinity ? tr('∞ continues') : tr('{n} continues', { n: c.continues })) });
    n.onFocus = () => { shown = d; relabel(desc); };
    return n;
  });
  let shown = null;
  const desc = el('p.muted', { text: () => (shown ? tr(shown.desc) : '') });
  const node = el('div.panel', null, el('h2', { text: () => tr('Difficulty') }), el('div.menu', null, ...items), desc);
  const def = items.find((n, i) => Settings.DIFFICULTIES[i].id === settings.difficulty) || items[2];
  show({ el: node, cls: 'dim', back: () => titleScreen(), focus: def });
}

function playable() {
  return [...FIGHTERS, ...BOSSES];
}

/**
 * Character select.
 * o: { mode: 'arcade'|'versus'|'training', difficulty, slots: [{ label, player, cpu }], done(picks) }
 */
function characterSelect(o) {
  const slots = o.slots || [{ label: N_('P1'), player: 0 }];
  const roster = playable();
  const cols = 5;
  const picks = [];
  let cur = 0; // index into slots being picked (sequential when the same device picks)
  const curs = slots.map((s, i) => ({ idx: i === 1 ? 4 : 0, alt: 0 }));
  const simultaneous = slots.length === 2 && slots[0].player !== slots[1].player;
  const locked = (d) => BOSSES.includes(d) && !profile.unlocked.includes(d.id);

  const tiles = roster.map((d, i) => {
    const t = el('button.tile', { type: 'button', 'aria-label': d.name });
    if (BOSSES.includes(d)) t.classList.add('boss');
    if (locked(d)) t.classList.add('locked');
    else t.append(portraitCanvas(d, null, 120, 0));
    t.append(el('span.tn', { text: locked(d) ? '???' : d.name }));
    t.addEventListener('click', () => {
      const si = simultaneous ? 0 : cur;
      curs[si].idx = i; refresh(); confirm(si, 0);
    });
    t.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { curs[simultaneous ? 0 : cur].idx = i; refresh(); } });
    return t;
  });
  const grid = el('div.grid', null, ...tiles);
  const mkSide = (cls) => {
    const c = el('canvas');
    const name = el('div.name'), nick = el('div.nick'), bio = el('p.bio'), stats = el('div.statbars'), tag = el('div.badge');
    const box = el('div.showcase.' + cls, null, c, el('div.who', null, name, nick, bio, stats, tag));
    return { box, c, name, nick, bio, stats, tag, show: new Showcase(c), def: null };
  };
  const sides = [mkSide('p1'), mkSide('p2')];
  const centre = el('div.center-col', null,
    el('h2', { text: () => (o.mode === 'arcade' ? tr('Choose your fighter') : o.mode === 'training' ? tr('Training') : tr('Versus')) }),
    grid,
    el('div.hint', null, word(() => tr('Pick with')), ' ', el('kbd', { text: 'LP' }), el('kbd', { text: 'HP' }), el('kbd', { text: 'LK' }), el('kbd', { text: 'HK' }), ' ', word(() => tr('for four costumes')), ' · ', word(() => tr('Back')), ' ', el('kbd', { text: 'Esc' })));
  const node = el('div.select', null, sides[0].box, centre, sides[1].box);

  function fillSide(side, d, alt, label) {
    const s = sides[side];
    s.def = d;
    if (!d || locked(d)) { s.name.textContent = '???'; s.nick.textContent = tr('Defeat this boss in Arcade to unlock'); s.bio.textContent = ''; s.stats.replaceChildren(); s.show.def = null; return; }
    s.show.set(d, alt, picks[side] ? 'victory' : 'idle');
    s.name.textContent = d.name;
    s.name.style.setProperty('--fx', d.fx);
    s.nick.textContent = `${tr(d.nick)} · ${tr(d.origin)}`;
    s.bio.textContent = tr(d.bio);
    s.tag.textContent = tr(label);
    const st = d.stats;
    const bars = [[tr('Power'), (st.power - 0.8) / 0.6], [tr('Health'), (st.health - 850) / 1200], [tr('Speed'), (st.walk - 2) / 2.5], [tr('Jump'), (-st.jump - 14) / 5]];
    s.stats.replaceChildren(...bars.flatMap(([k, v]) => { const i = el('i'); i.style.width = Math.round(clamp(v, 0.06, 1) * 100) + '%'; return [el('span', { text: k }), el('div.bar', null, i)]; }));
  }

  function refresh() {
    tiles.forEach((t) => t.classList.remove('focus', 'p2focus'));
    if (simultaneous) {
      curs.forEach((c, i) => { if (!picks[i]) tiles[c.idx].classList.add(i === 0 ? 'focus' : 'p2focus'); fillSide(i, picks[i] ? picks[i].def : roster[c.idx], picks[i] ? picks[i].alt : 0, slots[i].label); });
    } else {
      if (cur < slots.length) tiles[curs[cur].idx].classList.add(cur === 0 ? 'focus' : 'p2focus');
      fillSide(0, picks[0] ? picks[0].def : roster[curs[0].idx], picks[0] ? picks[0].alt : 0, slots[0].label);
      if (slots.length > 1) fillSide(1, picks[1] ? picks[1].def : cur >= 1 ? roster[curs[1].idx] : null, picks[1] ? picks[1].alt : 0, slots[1].label);
    }
  }

  function confirm(si, alt) {
    if (picks[si]) return;
    const d = roster[curs[si].idx];
    if (locked(d)) { sfx('menuError'); toast(tr('Locked: beat this boss in Arcade mode first')); return; }
    picks[si] = { def: d, alt };
    sfx('menuSelect', { intensity: 0.8 });
    say(d.name.toLowerCase());
    if (!simultaneous) { cur++; if (cur < slots.length) curs[cur].idx = (curs[0].idx + 3) % roster.length; }
    refresh();
    if (picks.filter(Boolean).length === slots.length) later(() => o.done(picks), 900);
  }

  function nav(si, dir) {
    if (picks[si]) return;
    const c = curs[si];
    const n = roster.length;
    const rows = Math.ceil(n / cols);
    let x = c.idx % cols, y = Math.floor(c.idx / cols);
    if (dir === 'left') x = (x + cols - 1) % cols;
    if (dir === 'right') x = (x + 1) % cols;
    if (dir === 'up') y = (y + rows - 1) % rows;
    if (dir === 'down') y = (y + 1) % rows;
    c.idx = Math.min(n - 1, y * cols + x);
    sfx('menuMove', { intensity: 0.3 });
    refresh();
  }

  function undo() {
    if (simultaneous) {
      if (picks[0] || picks[1]) { picks.length = 0; refresh(); return; }
    } else if (cur > 0) { cur--; picks[cur] = null; picks.length = cur; refresh(); return; }
    o.back ? o.back() : titleScreen();
  }

  const def = {
    el: node, music: 'select', twoPlayer: simultaneous,
    back: undo, relabel: refresh,
    action(player, a) {
      let si = simultaneous ? player : cur;
      if (simultaneous && player > 1) return true;
      if (si >= slots.length) return true;
      if (['up', 'down', 'left', 'right'].includes(a)) { nav(si, a); return true; }
      const alts = { LP: 0, HP: 1, LK: 2, HK: 3, START: 0, SP: 0 };
      if (a in alts) { confirm(si, alts[a]); return true; }
      if (a === 'ESC' || a === 'BACK') { sfx('menuBack'); undo(); return true; }
      return true;
    },
    tick() { sides[0].show.draw(1); sides[1].show.draw(-1); },
  };
  if (simultaneous) devices.twoPlayer = true;
  def.leave = () => { if (simultaneous && !scene) devices.twoPlayer = false; };
  refresh();
  show(def);
}

async function requestToken(difficulty, level = 1) {
  try { const r = await api.run(difficulty, level); return r.token; } catch { return null; }
}

function startArcade(difficulty, pick) {
  const run = Camp.newRun(pick.def.id, pick.alt, difficulty, null);
  Camp.saveRun(run);
  requestToken(difficulty).then((t) => { run.token = t; Camp.saveRun(run); });
  arcadeVersus(run);
}

function resumeRun(run) {
  if (!run.token) requestToken(run.difficulty).then((t) => { run.token = t; Camp.saveRun(run); });
  arcadeVersus(run);
}

function opponentFor(run) {
  const p = run.plan[run.level - 1];
  return { def: byId(p.id), alt: p.alt };
}

function arcadeVersus(run) {
  const me = byId(run.fighter);
  const opp = opponentFor(run);
  const boss = Camp.bossKind(run.level);
  const st = stageForLevel(run.level);
  setBackdrop(run.level);
  endScene();
  versusScreen({
    a: { def: me, alt: run.alt }, b: opp, boss,
    top: () => tr('LEVEL {n} / {max}', { n: run.level, max: Camp.LEVELS }),
    sub: () => `${tr(st.name)} · ${tr(st.district)}`,
    extra: () => tr('STR {str} · STA {sta} · RANK {rank} · {score} pts', { str: run.strength, sta: run.stamina, rank: Camp.rankFor(run.xp), score: fmtInt(run.score) }),
    next: () => arcadeFight(run),
  });
}

function versusScreen(o) {
  const mk = (p, cls, facing) => {
    const c = el('canvas');
    const sc = new Showcase(c);
    sc.set(p.def, p.alt, 'intro');
    const box = el('div.showcase.' + cls, null, c, el('div.who', null, el('div.name', { text: p.def.name }), el('div.nick', { text: () => tr(p.def.nick) })));
    $('.name', box).style.setProperty('--fx', p.def.fx);
    return { box, sc, facing };
  };
  const A = mk(o.a, 'slide-l', 1), B = mk(o.b, 'slide-r', -1);
  const node = el('div.versus', null, A.box, el('div.vs', { text: 'VS' }), B.box,
    o.boss && o.boss !== 'none' ? el('div.warning', { text: () => (o.boss === 'megaboss' ? tr('⚠ FINAL BOSS ⚠') : tr('⚠ WARNING: BOSS ⚠')) }) : null,
    el('div.vsinfo', null, el('div.lvl', { text: o.top || '' }), el('div.stage', { text: o.sub || '' }), o.extra ? el('div.muted', { text: o.extra }) : null));
  let gone = false;
  const go = () => { if (gone) return; gone = true; o.next(); };
  show({
    el: node, cls: 'dim', music: 'versus',
    back: go, action: (p, a) => { if (['LP', 'LK', 'START', 'HP', 'HK', 'ESC'].includes(a)) go(); return true; },
    tick() { A.sc.draw(1); B.sc.draw(-1); },
  });
  sfx('fight', { intensity: 0.4 });
  if (o.boss && o.boss !== 'none') { sfx('rage', { intensity: 0.8 }); say(o.boss === 'megaboss' ? 'Here comes the final boss' : 'Warning! A challenger approaches'); }
  else say(`${o.a.def.name.toLowerCase()} versus ${o.b.def.name.toLowerCase()}`);
  later(go, 3600);
  node.addEventListener('click', go);
}

function arcadeFight(run) {
  hideScreen();
  const me = byId(run.fighter);
  const opp = opponentFor(run);
  const sc = Camp.cpuScaling(run.level, run.difficulty);
  const boss = Camp.bossKind(run.level);
  startScene({
    p1: { def: me, alt: run.alt, bonus: Camp.playerBonus(run), assist: Camp.DIFF[run.difficulty].assist, player: 0 },
    p2: { def: opp.def, alt: opp.alt, cpu: true, mul: { dmg: sc.dmg }, bonus: { hp: sc.hp } },
    level: run.level, difficulty: run.difficulty, cpuLevel: run.level,
    hud: { level: run.level, score: run.score, boss: boss !== 'none' ? boss : null, tags: [() => tr('STR {str}  STA {sta}', { str: run.strength, sta: run.stamina }), () => (boss !== 'none' ? tr('BOSS') : tr('Lv {n}', { n: run.level }))] },
    onOver: (res, scn) => arcadeResult(run, res, scn),
  });
}

function arcadeResult(run, res, scn) {
  const player = scn.fight.f[0];
  if (res.winner === 0) {
    audio.stopMusic(0);
    music('victory');
    const level = run.level;
    const opp = opponentFor(run);
    const br = Camp.winLevel(run, scn.fight, player);
    let unlocked = false;
    if (br.boss !== 'none') unlocked = Camp.unlockBoss(profile, opp.def.id);
    const done = level >= Camp.LEVELS;
    if (!done) run.level++;
    Camp.saveRun(run);
    setTimeout(() => {
      endScene();
      setBackdrop(level);
      tallyScreen(run, br, level, unlocked ? opp.def : null, () => {
        if (done) endingScreen(run); else arcadeVersus(run);
      });
    }, 1400);
  } else {
    run.maxCombo = Math.max(run.maxCombo, player.stats.maxCombo);
    audio.stopMusic(0);
    music('defeat');
    setTimeout(() => { endScene(); setBackdrop(run.level); continueScreen(run); }, 1600);
  }
}

function tallyScreen(run, br, level, unlocked, next) {
  const lines = br.parts.map((p) => el('div.line', null, el('span', { text: () => tr(p.label, { n: p.n }) }), el('span', { text: () => fmtInt(p.score) })));
  if (br.damageScore) lines.push(el('div.line', null, el('span', { text: () => tr('Damage dealt') }), el('span', { text: () => fmtInt(br.damageScore) })));
  const mul = Camp.DIFF[run.difficulty].scoreMul;
  if (mul !== 1) lines.push(el('div.line', null, el('span', { text: () => tr('Difficulty multiplier') }), el('span', { text: () => '×' + fmtDec(mul) })));
  const total = el('div.line.total', null, el('span', { text: () => tr('Level score') }), el('span', { text: () => '+' + fmtInt(br.total) }));
  lines.push(total);
  const rank = Camp.rankFor(run.xp);
  const lo = Camp.xpForRank(rank), hi = Camp.xpForRank(rank + 1);
  const bar = el('i');
  const xpRow = el('div', null, el('div.row', null, el('b', { text: () => tr('RANK {n}', { n: rank }) }), el('span.muted', { text: () => `+${br.xp} XP · ${fmtInt(run.xp)} / ${fmtInt(hi)}` })), el('div.xpbar', null, bar));
  const gains = el('div.gain', null,
    el('div', null, el('b', { text: '+' + br.strGain }), word(() => tr('Strength {n}', { n: run.strength }))),
    el('div', null, el('b', { text: '+' + br.staGain }), word(() => tr('Stamina {n}', { n: run.stamina }))),
    el('div', null, el('b', { text: '+' + br.xp }), 'XP'));
  const cont = item(() => (level >= Camp.LEVELS ? tr('Continue') : tr('Next: level {n}', { n: level + 1 })), next);
  const node = el('div.panel.tally', null,
    el('h2', { text: () => (br.boss === 'megaboss' ? tr('Overlord defeated!') : br.boss === 'boss' ? tr('Boss defeated!') : tr('Level {n} cleared', { n: level })) }),
    ...lines, xpRow, gains,
    br.rankUp ? el('p', { text: () => tr('★ Rank up! You are now rank {n}.', { n: br.rank }) }) : null,
    unlocked ? el('p', { text: () => tr('★ {name} is now playable!', { name: unlocked.name }) }) : null,
    el('div.line.total.in', null, el('span', { text: () => tr('Total') }), el('span', { text: () => fmtInt(run.score) })),
    el('div.menu', null, cont));
  show({ el: node, cls: 'dim', back: next, focus: cont });
  lines.forEach((l, i) => later(() => { l.classList.add('in'); sfx('xpTick', { intensity: 0.3, pitch: 1 + i * 0.05 }); }, 250 + i * 220));
  later(() => { bar.style.width = Math.round(clamp((run.xp - lo) / Math.max(1, hi - lo), 0, 1) * 100) + '%'; sfx('levelUp', { intensity: 0.6 }); }, 300 + lines.length * 220);
  if (br.rankUp) later(() => say('Rank up!'), 600 + lines.length * 220);
}

function continueScreen(run) {
  const left = Camp.continuesLeft(run);
  if (left <= 0) { gameOver(run); return; }
  let n = 10;
  const count = el('div.vs', { text: String(n) });
  const yes = item(N_('Continue'), () => { run.continuesUsed++; Camp.saveRun(run); sfx('coin'); arcadeVersus(run); });
  const no = item(N_('Give up'), () => gameOver(run));
  const node = el('div.panel', null, el('h2', { text: () => tr('Continue?') }), count,
    el('p', { text: () => (left === Infinity ? tr('Unlimited continues') : left === 1 ? tr('1 continue left') : tr('{n} continues left', { n: left })) }),
    el('p.muted', { text: () => tr('Level {n} · {score} points', { n: run.level, score: fmtInt(run.score) }) }),
    el('div.menu', null, yes, no));
  show({ el: node, cls: 'dim', music: 'gameover', back: () => gameOver(run), focus: yes });
  const tickDown = () => {
    n--;
    count.textContent = String(n);
    sfx('countdown', { intensity: 0.4 });
    if (n <= 0) gameOver(run); else later(tickDown, 1100);
  };
  later(tickDown, 1100);
}

function gameOver(run) {
  Camp.clearRun();
  const node = el('div', null, el('h2', { text: () => tr('Game over') }), el('p', { text: () => tr('{name} fell at level {n}.', { name: byId(run.fighter).name, n: run.level }) }),
    el('p', { text: () => tr('{score} points', { score: fmtInt(run.score) }) }));
  show({ el: node, cls: 'dim', music: 'gameover', back: () => nameEntry(run, false) });
  say('Game over');
  later(() => nameEntry(run, false), 3000);
  node.addEventListener('click', () => nameEntry(run, false));
}

function endingScreen(run) {
  Camp.clearRun();
  const me = byId(run.fighter);
  const c = el('canvas');
  const sc = new Showcase(c);
  sc.set(me, run.alt, 'victory3');
  const node = el('div.select', null,
    el('div.showcase', null, c),
    el('div.panel.credits', null,
      el('h2', { text: () => tr('King of the Streets') }),
      el('p', { text: () => tr('{name} has beaten all {n} levels and the Overlord himself.', { name: me.name, n: Camp.LEVELS }) }),
      el('p', { text: () => tr('The city wakes up to a new name on every wall.') }),
      el('p.muted', { text: () => tr('Rank {rank} · Strength {str} · Stamina {sta}', { rank: Camp.rankFor(run.xp), str: run.strength, sta: run.stamina }) }),
      el('p.muted', { text: () => tr('Continues used: {used} · Max combo: {combo} · Perfects: {perfects}', { used: run.continuesUsed, combo: run.maxCombo, perfects: run.perfects }) }),
      el('h3', { text: () => tr('{score} points', { score: fmtInt(run.score) }) }),
      el('div.menu', null, item(N_('Enter your name'), () => nameEntry(run, true)))),
    el('div'));
  profile.cleared[run.difficulty] = true;
  Camp.saveProfile(profile);
  show({ el: node, cls: 'dim', music: 'ending', back: () => nameEntry(run, true), tick() { sc.draw(1); } });
  say('Congratulations! You are the king of the streets');
}

function nameEntry(run, cleared) {
  if (!run.score) { scoresScreen(run.difficulty); return; }
  const max = server.maxNameLength || 12;
  const input = el('input.nameinput', { type: 'text', maxlength: String(max), autocomplete: 'off', spellcheck: 'false', 'aria-label': () => tr('Your name') });
  input.value = settings.name || '';
  const letters = el('div.letters');
  const add = (ch) => { if (input.value.length < max) input.value += ch; };
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('')) {
    const b = el('button', { type: 'button', 'data-nav': true, text: ch });
    b.onActivate = () => add(ch);
    b.addEventListener('click', () => { setFocus(b, true); add(ch); });
    letters.append(b);
  }
  const del = el('button', { type: 'button', 'data-nav': true, text: '⌫' });
  del.onActivate = () => { input.value = input.value.slice(0, -1); };
  del.addEventListener('click', () => del.onActivate());
  const sp = el('button', { type: 'button', 'data-nav': true, text: '␣' });
  sp.onActivate = () => add(' ');
  sp.addEventListener('click', () => sp.onActivate());
  const ok = el('button', { type: 'button', 'data-nav': true, text: 'OK' });
  ok.onActivate = () => submit();
  ok.addEventListener('click', () => submit());
  letters.append(sp, del, ok);
  let sent = false;
  async function submit() {
    if (sent) return;
    const name = input.value.trim().slice(0, max) || 'HOODLUM';
    sent = true;
    settings.name = name; Settings.save(settings);
    const best = profile.best[run.difficulty] || 0;
    if (run.score > best) { profile.best[run.difficulty] = run.score; Camp.saveProfile(profile); }
    let rank = 0;
    if (run.token) {
      try {
        const r = await api.submit({ token: run.token, name, score: run.score, level: run.level, fighter: run.fighter, maxCombo: run.maxCombo, difficulty: run.difficulty, cleared: !!cleared });
        rank = r.rank || 0;
        if (rank) toast(tr('Rank #{n} in the Top 10!', { n: rank })); else toast(tr('Score saved — not in the Top 10 this time'));
      } catch (e) { toast(tr('Could not submit the score: {error}', { error: tr(e.message) }), 4000); }
    } else toast(tr('Offline: the score was kept on this device only'), 4000);
    scoresScreen(run.difficulty, rank);
  }
  const node = el('div.panel', null, el('h2', { text: () => tr('Enter your name') }),
    el('p', { text: () => tr('{score} points · level {n}', { score: fmtInt(run.score), n: run.level }) + ` · ${difficultyName(run.difficulty)}` }),
    input, letters, el('div.hint', { text: () => tr('Type with the keyboard or pick letters, then OK') }));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  show({ el: node, cls: 'dim', music: 'hiscore', back: () => submit(), focus: ok });
  if (!coarse.matches) setTimeout(() => input.focus(), 50);
}

// --- top 10 ------------------------------------------------------------------------------------------

function scoresScreen(difficulty = 'all', highlight = 0) {
  const tabsIds = ['all', ...server.difficulties];
  let curD = tabsIds.includes(difficulty) ? difficulty : 'all';
  const tabs = tabsIds.map((d) => {
    const t = el('button.tab', { type: 'button', 'data-nav': true, text: () => (d === 'all' ? tr('All') : difficultyName(d)) });
    t.onActivate = () => load(d, 0);
    t.addEventListener('click', () => { setFocus(t, true); load(d, 0); });
    t.dataset.d = d;
    return t;
  });
  const body = el('div');
  const back = item(N_('Back'), () => titleScreen(), { small: true });
  const node = el('div.panel', null, el('h2', { text: () => tr('Top 10') }), el('div.tabs', null, ...tabs), body, el('div.menu', null, back));
  async function load(d, hl) {
    curD = d;
    tabs.forEach((t) => t.classList.toggle('active', t.dataset.d === d));
    body.replaceChildren(el('p.muted', { text: () => tr('Loading…') }));
    let entries = [];
    try { const r = await api.scores(d); entries = r.entries || []; } catch { body.replaceChildren(el('p.muted', { text: () => tr('The score server is not reachable.') })); return; }
    if (curD !== d) return;
    if (!entries.length) { body.replaceChildren(el('p.muted', { text: () => tr('No scores yet. Be the first!') })); return; }
    const rows = entries.map((e, i) => {
      const row = el('tr', null, el('td.num', { text: String(i + 1) }), el('td', { text: e.name }), el('td', { text: e.fighter ? byId(e.fighter).name : '' }),
        el('td.num', { text: e.level >= 40 && e.cleared ? '★40' : String(e.level || '') }), d === 'all' ? el('td', { text: () => difficultyName(e.difficulty) }) : null,
        el('td.num', { text: () => fmtInt(e.score) }), el('td.muted', { text: () => (e.date ? new Date(e.date).toLocaleDateString(locale()) : '') }));
      if (hl && i + 1 === hl) row.classList.add('me');
      return row;
    });
    body.replaceChildren(el('table.scores', null, el('thead', null, el('tr', null, el('th', { text: '#' }), el('th', { text: () => tr('Name') }), el('th', { text: () => tr('Fighter') }), el('th', { text: () => tr('Lv') }),
      d === 'all' ? el('th', { text: () => tr('Difficulty') }) : null, el('th', { text: () => tr('Score') }), el('th', { text: () => tr('Date') }))), el('tbody', null, ...rows)));
  }
  show({ el: node, cls: 'dim', music: highlight ? 'hiscore' : null, back: () => titleScreen(), focus: tabs[tabsIds.indexOf(curD)] });
  load(curD, highlight);
}

// --- versus and training ---------------------------------------------------------------------------

function versusMenu() {
  const node = el('div.panel', null, el('h2', { text: () => tr('Versus') }), el('div.menu', null,
    item(N_('Player vs CPU'), () => versusSetup(false)),
    item(N_('Player 1 vs Player 2'), () => versusSetup(true)),
    item(N_('CPU vs CPU (watch)'), () => versusSetup('watch')),
    item(N_('Back'), () => titleScreen(), { small: true })),
  el('p.muted', { text: () => tr('Two players share the keyboard (see Settings → Controls) or use two gamepads.') }));
  show({ el: node, cls: 'dim', back: () => titleScreen() });
}

function versusSetup(pvp) {
  const slots = pvp === true ? [{ label: N_('P1'), player: 0 }, { label: N_('P2'), player: 1 }] : [{ label: pvp === 'watch' ? N_('CPU 1') : N_('P1'), player: 0 }, { label: N_('CPU'), player: 0 }];
  characterSelect({
    mode: 'versus', slots, back: () => versusMenu(),
    done: (picks) => stageSelect((level) => versusFight(pvp, picks, level), () => versusSetup(pvp)),
  });
}

function versusFight(pvp, picks, level) {
  hideScreen();
  devices.twoPlayer = pvp === true;
  const watch = pvp === 'watch';
  startScene({
    p1: { def: picks[0].def, alt: picks[0].alt, cpu: watch, player: 0 },
    p2: { def: picks[1].def, alt: picks[1].alt === picks[0].alt && picks[1].def === picks[0].def ? (picks[0].alt + 1) % 4 : picks[1].alt, cpu: pvp !== true, player: 1 },
    level, difficulty: settings.difficulty, cpuLevel: 20,
    hud: { tags: [() => (watch ? tr('CPU') : tr('P1')), () => (pvp === true ? tr('P2') : tr('CPU'))] },
    onOver: (res, sc) => {
      const w = sc.fight.f[res.winner];
      setTimeout(() => {
        if (scene !== sc) return;
        sc.paused = true;
        const node = el('div.panel', null, el('h2', { text: () => tr('{name} wins', { name: w.def.name }) }), el('p', { text: `${res.wins[0]} – ${res.wins[1]}` }),
          el('div.menu', null,
            item(N_('Rematch'), () => versusFight(pvp, picks, level)),
            item(N_('Change fighters'), () => { endScene(); versusSetup(pvp); }),
            item(N_('Main menu'), () => { endScene(); titleScreen(); })));
        show({ el: node, cls: 'dim', back: () => { endScene(); titleScreen(); } });
      }, 1200);
    },
  });
}

const TIMES = { night: N_('night'), dusk: N_('dusk'), dawn: N_('dawn'), day: N_('day'), storm: N_('storm') };
const WEATHER = { clear: '', rain: N_('rain'), fog: N_('fog'), snow: N_('snow'), heat: N_('heat'), storm: N_('storm') };

function stageSelect(done, back) {
  const prev = el('canvas');
  let sel = 1;
  const name = el('h3', { text: () => tr(stageForLevel(sel).name) });
  const info = el('p.muted', { text: () => {
    const st = stageForLevel(sel);
    return [tr(st.district), tr(TIMES[st.timeOfDay]), tr(WEATHER[st.weather])].filter(Boolean).join(' · ');
  } });
  const draw = (t) => {
    const w = prev.clientWidth, h = prev.clientHeight;
    if (!w) return;
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (prev.width !== Math.round(w * dpr)) { prev.width = Math.round(w * dpr); prev.height = Math.round(h * dpr); }
    const ctx = prev.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawStagePreview(ctx, stageForLevel(sel), w, h, t);
  };
  const buttons = [];
  for (let n = 1; n <= LEVEL_COUNT; n++) {
    const st = stageForLevel(n);
    const b = el('button', { type: 'button', 'data-nav': true }, el('span', { text: () => `${n}. ${tr(st.name)}` }));
    b.onFocus = () => { sel = n; relabel(name); relabel(info); };
    b.onActivate = () => done(n);
    b.addEventListener('click', () => { setFocus(b, true); done(n); });
    buttons.push(b);
  }
  const rnd = item(N_('Random stage'), () => done(1 + ((Math.random() * LEVEL_COUNT) | 0)), { small: true });
  prev.classList.add('stage-preview');
  const node = el('div.panel', null, el('h2', { text: () => tr('Choose a stage') }), name, info, prev, el('div.stages.list', null, ...buttons), el('div.menu', null, rnd));
  show({ el: node, cls: 'dim', back, focus: buttons[0], tick: (dt, t) => draw(t) });
}

function trainingSetup() {
  characterSelect({
    mode: 'training', slots: [{ label: N_('You'), player: 0 }, { label: N_('Dummy'), player: 0 }], back: () => titleScreen(),
    done: (picks) => {
      hideScreen();
      const lvl = 1 + ((Math.random() * LEVEL_COUNT) | 0);
      startScene({
        p1: { def: picks[0].def, alt: picks[0].alt, player: 0 },
        p2: { def: picks[1].def, alt: picks[1].alt === picks[0].alt && picks[0].def === picks[1].def ? 1 : picks[1].alt, dummy: true },
        level: lvl, training: true, roundsToWin: 99, roundTime: 0, hud: { training: true, tags: [null, () => tr('DUMMY')] },
      });
    },
  });
}

// --- pause -------------------------------------------------------------------------------------------

function pauseScreen() {
  const sc = scene;
  const items = [item(N_('Resume'), () => resumeFight())];
  if (sc.training) {
    items.push(choice(N_('Dummy'), [['stand', N_('Stand')], ['crouch', N_('Crouch')], ['jump', N_('Jump')], ['block', N_('Block')], ['blockLow', N_('Block low')], ['cpu', N_('CPU (fights back)')]],
      () => sc.dummy, (v) => {
        sc.dummy = v;
        const f2 = sc.fight.f[1];
        if (v === 'cpu') { const c = new CpuController(settings.difficulty, 10); sc.cpus = [{ c, me: f2, opp: sc.fight.f[0] }]; f2.ctrl = () => c.read(); }
        else { sc.cpus = []; f2.ctrl = () => dummyPad(scene, f2, sc.fight.f[0]); }
      }));
    items.push(choice(N_('Super meter'), onOff, () => sc.fight.trainingMeter, (v) => { sc.fight.trainingMeter = v; }));
    items.push(choice(N_('Input display'), onOff, () => settings.inputDisplay, (v) => { settings.inputDisplay = v; Settings.save(settings); }));
    items.push(choice(N_('Hitboxes'), onOff, () => settings.hitboxes, (v) => { settings.hitboxes = v; Settings.save(settings); }));
    items.push(item(N_('Reset positions'), () => { sc.fight.round = 0; sc.fight.wins = [0, 0]; sc.fight.startRound(); resumeFight(); }));
  }
  items.push(item(N_('Move list'), () => movesScreen(sc.fight.f[0].def.id, () => show(pauseScreen()))));
  items.push(item(N_('Settings'), () => settingsScreen(() => show(pauseScreen()))));
  const arcade = scene.o.onOver && scene.hud.level;
  items.push(item(arcade ? N_('Quit run (progress is saved)') : N_('Quit to menu'), () => { endScene(); titleScreen(); }));
  if (framed) items.push(item(N_('Exit to arcade'), () => exitToLauncher()));
  const node = el('div.panel', null, el('h2', { text: () => tr('Paused') }), el('div.menu', null, ...items),
    el('div.hint', { text: () => tr('{a} vs {b}', { a: sc.fight.f[0].def.name, b: sc.fight.f[1].def.name }) }));
  return { el: node, cls: 'dim', back: () => resumeFight() };
}

// --- move list ---------------------------------------------------------------------------------------

function btnText(b) { return b === 'P' ? 'P' : b === 'K' ? 'K' : b; }

function movesScreen(id = null, back = () => titleScreen()) {
  const roster = playable().filter((d) => !BOSSES.includes(d) || profile.unlocked.includes(d.id));
  let i = Math.max(0, roster.findIndex((d) => d.id === id));
  const head = el('button.item', { type: 'button', 'data-nav': true });
  const body = el('div');
  const render = () => {
    const d = roster[i];
    head.replaceChildren(el('span', { text: `◂ ${d.name} ▸` }), el('span.val', { text: `${tr(d.nick)} · ${tr(d.origin)}` }));
    const rows = d.specials.map((s, k) => el('tr', null, el('td.m', { text: `${tr(MOTION_TEXT[s.motion] || s.motion)} + ${btnText(s.btn)}` }), el('td', { text: s.air ? tr('{move} (in the air)', { move: tr(s.name) }) : tr(s.name) }),
      el('td.muted', { text: k < 3 ? ['SP', '→ + SP', '← + SP'][k] : '' })));
    if (d.super) rows.push(el('tr.super', null, el('td.m', { text: `${MOTION_TEXT[d.super.motion]} + ${btnText(d.super.btn)}` }), el('td', { text: tr('{move} — SUPER (1 bar)', { move: tr(d.super.name) }) }), el('td.muted', { text: '↓ + SP' })));
    const basics = [
      ['→ →  /  ← ←', tr('Dash forward / back (uses stamina)')], [tr('hold ←  /  ↙'), tr('Guard high / low')], [tr('→ or ← + HP (close)'), tr('Throw — press HP when grabbed to break it')],
      ['LP → HP, LK → HK', tr('Chain light attacks into heavy ones; cancel normals into specials')], [tr('Specials'), tr('Cost a little stamina; L and H versions differ in speed and power')],
      [tr('SP button'), tr('Assist: special moves without the motion (third column)')],
    ];
    body.replaceChildren(el('table', null, el('tbody', null, ...rows)), el('h3', { text: () => tr('Basics') }), el('table', null, el('tbody', null, ...basics.map(([a, b]) => el('tr', null, el('td.m', { text: a }), el('td', { text: b }))))));
  };
  head.onAdjust = (d) => { i = (i + d + roster.length) % roster.length; render(); };
  head.onActivate = () => head.onAdjust(1);
  head.addEventListener('click', (e) => { const r = head.getBoundingClientRect(); head.onAdjust(e.clientX < r.left + r.width / 3 ? -1 : 1); });
  const node = el('div.panel.moves', null, el('h2', { text: () => tr('Move list') }), head, body, el('p.muted', { text: () => tr('Motions are shown for a fighter facing right. ↓↘→ is a quarter circle forward; [←] → means hold back, then forward.') }),
    el('div.menu', null, item(N_('Back'), back, { small: true })));
  render();
  show({ el: node, cls: 'dim', back, focus: head, relabel: render });
}

// --- settings ------------------------------------------------------------------------------------------

function settingsScreen(back, tab = 'game') {
  const tabNames = [['game', N_('Game')], ['controls', N_('Controls')], ['audio', N_('Audio')], ['video', N_('Video')]];
  const tabs = tabNames.map(([id, label]) => {
    const t = el('button.tab', { type: 'button', 'data-nav': true, text: () => tr(label) });
    if (id === tab) t.classList.add('active');
    t.onActivate = () => settingsScreen(back, id);
    t.addEventListener('click', () => settingsScreen(back, id));
    return t;
  });
  const set = (k) => (v) => { settings[k] = v; saveSettings(); };
  const get = (k) => () => settings[k];
  let content = [];
  if (tab === 'game') {
    content = [
      choice('Language · Språk', [['en', 'English'], ['sv', 'Svenska']], lang, (v) => { saveLang(v); setLang(v); }),
      choice(N_('Default difficulty'), Settings.DIFFICULTIES.map((d) => [d.id, d.name]), get('difficulty'), set('difficulty')),
      choice(N_('Rounds to win'), [[1, '1'], [2, '2'], [3, '3']], get('roundsToWin'), set('roundsToWin')),
      choice(N_('Round time'), [[30, '30 s'], [60, '60 s'], [99, '99 s'], [0, '∞']], get('roundTime'), set('roundTime')),
      choice(N_('Input assist'), [[0, N_('Off (strict)')], [1, N_('Lenient')], [2, N_('Very lenient')]], get('assist'), set('assist')),
      choice(N_('Input display'), onOff, get('inputDisplay'), set('inputDisplay')),
      choice(N_('Show hitboxes'), onOff, get('hitboxes'), set('hitboxes')),
      item(N_('Reset progress (unlocks, saved run)'), () => { if (confirmTwice('reset')) { Camp.clearRun(); profile = { unlocked: [], best: {}, cleared: {} }; Camp.saveProfile(profile); toast(tr('Progress reset')); } }, { small: true }),
    ];
  } else if (tab === 'controls') {
    content = [keyTable(), choice(N_('Touch controls'), [['auto', N_('Auto')], ['on', N_('Always')], ['off', N_('Off')]], get('touch'), set('touch')),
      slider(N_('Touch button size'), 0.7, 1.6, 0.1, get('touchSize'), set('touchSize'), (v) => '×' + fmtDec(v.toFixed(1))),
      item(N_('Reset keys to defaults'), () => { settings.keys = structuredClone(DEFAULT_KEYS); saveSettings(); settingsScreen(back, 'controls'); toast(tr('Keys reset')); }, { small: true }),
      el('p.muted', { text: () => tr('Gamepads work out of the box: A/B/X/Y = LK/HK/LP/HP, shoulders = SP, Start = pause.') })];
  } else if (tab === 'audio') {
    content = [
      choice(N_('Music'), onOff, get('music'), set('music')),
      choice(N_('Sound effects'), onOff, get('sfx'), set('sfx')),
      choice(N_('Announcer voice'), onOff, get('announcer'), set('announcer')),
      slider(N_('Master volume'), 0, 1, 0.1, get('volMaster'), set('volMaster')),
      slider(N_('Music volume'), 0, 1, 0.1, get('volMusic'), set('volMusic')),
      slider(N_('Effects volume'), 0, 1, 0.1, get('volSfx'), set('volSfx')),
    ];
  } else {
    const accents = [['', N_('Theme')], ['#ff3fa4', N_('Pink')], ['#29c4ff', N_('Cyan')], ['#ffd23f', N_('Gold')], ['#7cff5f', N_('Lime')], ['#ff3040', N_('Red')], ['#b06cff', N_('Violet')], ['#ff8a3c', N_('Orange')], ['#ffffff', N_('White')]];
    content = [
      choice(N_('Theme'), Object.entries(Settings.THEMES).map(([k, t]) => [k, t.name]), get('theme'), set('theme')),
      choice(N_('Accent colour'), accents, get('accent'), set('accent')),
      choice(N_('Render quality'), [['auto', N_('Auto')], ['high', N_('High')], ['medium', N_('Medium')], ['low', N_('Low')]], get('quality'), set('quality')),
      slider(N_('Particles'), 0.3, 1, 0.1, get('effects'), set('effects')),
      choice(N_('Screen shake'), onOff, get('shake'), set('shake')),
      choice(N_('Show FPS'), onOff, get('fps'), set('fps')),
    ];
  }
  const done = item(N_('Back'), back, { small: true });
  const node = el('div.panel.settings', null, el('h2', { text: () => tr('Settings') }), el('div.tabs', null, ...tabs), el('div.menu', null, ...content, done));
  show({ el: node, cls: 'dim', back, focus: tabs[tabNames.findIndex((t) => t[0] === tab)] });
}

let confirmState = { k: null, t: 0 };
function confirmTwice(k) {
  const now = Date.now();
  if (confirmState.k === k && now - confirmState.t < 3000) { confirmState.k = null; return true; }
  confirmState = { k, t: now };
  toast(tr('Press again to confirm'));
  return false;
}

function keyTable() {
  const labels = { up: N_('Up'), down: N_('Down'), left: N_('Left'), right: N_('Right'), LP: N_('Light punch'), HP: N_('Heavy punch'), LK: N_('Light kick'), HK: N_('Heavy kick'), SP: N_('Special assist'), START: N_('Start / pause') };
  let p = 'p1';
  const wrap = el('div');
  const draw = () => {
    const head = el('button.item.small', { type: 'button', 'data-nav': true }, el('span', { text: () => tr('Player') }), el('span.val', { text: () => `◂ ${p === 'p1' ? tr('Player 1') : tr('Player 2')} ▸` }));
    head.onAdjust = () => { p = p === 'p1' ? 'p2' : 'p1'; draw(); setFocus($('[data-nav]', wrap), true); };
    head.addEventListener('click', () => head.onAdjust(1));
    const grid = el('div.keys');
    for (const a of ACTIONS) {
      grid.append(el('span', { text: () => tr(labels[a]) }));
      for (let slot = 0; slot < 2; slot++) {
        const code = (settings.keys[p][a] || [])[slot];
        let wait = false;
        const k = el('button.k', { type: 'button', 'data-nav': true, text: () => (wait ? tr('press a key…') : keyLabel(code)) });
        k.onActivate = () => {
          wait = true; k.classList.add('wait'); relabel(k);
          capture = (c) => {
            capture = null;
            if (c !== 'Escape') {
              const list = (settings.keys[p][a] || []).slice();
              // a key does one thing per player
              for (const other of ACTIONS) settings.keys[p][other] = (settings.keys[p][other] || []).filter((x) => x !== c);
              list[slot] = c;
              settings.keys[p][a] = list.filter((x) => x && (x !== c || list.indexOf(x) === slot));
              saveSettings();
            }
            draw();
            const again = $$('.k', wrap).find((n) => n.dataset.id === `${a}:${slot}`);
            if (again) setFocus(again, true);
          };
        };
        k.dataset.id = `${a}:${slot}`;
        k.addEventListener('click', () => { setFocus(k, true); k.onActivate(); });
        grid.append(k);
      }
    }
    wrap.replaceChildren(head, grid);
  };
  draw();
  return wrap;
}

// --- FPS overlay -------------------------------------------------------------------------------------

const fpsEl = el('div.badge.fps');
document.body.append(fpsEl);
setInterval(() => { fpsEl.hidden = !settings.fps; fpsEl.textContent = `${perf.fps} fps · ×${renderer.quality.toFixed(2)}`; }, 500);

// --- boot ----------------------------------------------------------------------------------------------

async function boot() {
  try {
    const c = await api.config();
    server = { ...server, ...c, offline: false };
  } catch { /* standalone without server (file:// or static hosting): local only */ }
  if (server.continues >= 0) for (const d of Object.values(Camp.DIFF)) d.continues = server.continues;
  if (server.title) document.title = server.title;
  settings = Settings.load(server);
  setLang(pickLang(settings.lang));
  mountFlags(saveLang);
  onLang(() => {
    if (!screen) return;
    relabel(screen.root);
    if (screen.relabel) screen.relabel();
  });
  applySettings();
  setBackdrop(1 + ((Math.random() * LEVEL_COUNT) | 0));
  titleScreen();
  requestAnimationFrame((t) => { lastTime = t; frame(t); });
  // ready signal for embedding pages and tests
  document.documentElement.dataset.ready = '1';
}

// debugging / automated tests hook (no secrets here)
window.hoodlum = { get scene() { return scene; }, get screen() { return screen; }, settings: () => settings, devices, audio, startDemo };

boot();
