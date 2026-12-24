// Input: physical devices (keyboard, gamepads, touch) -> virtual pads, and
// the per-fighter input buffer that recognises joystick motions.
//
// Virtual buttons: up down left right LP HP LK HK SP START.
// The buffer stores one entry per simulation frame (60 Hz): the direction
// in numpad notation *relative to the fighter's facing* (6 = forward, 4 =
// back, 2 = down, 8 = up, 5 = neutral) and the buttons pressed on that
// frame. Motions are matched backwards from the newest frame within a time
// window, so a quarter circle forward is "a 2, then a 3, then a 6, all
// within 15 frames, with the button pressed no more than 8 frames after the
// 6". Leniency (set by the assist level) allows skipping the diagonals and
// widens the windows.

import { t } from './i18n.js';

export const BUTTONS = ['LP', 'HP', 'LK', 'HK', 'SP'];
export const ACTIONS = ['up', 'down', 'left', 'right', 'LP', 'HP', 'LK', 'HK', 'SP', 'START'];
export const BIT = { LP: 1, HP: 2, LK: 4, HK: 8, SP: 16, START: 32 };
export const P_MASK = BIT.LP | BIT.HP, K_MASK = BIT.LK | BIT.HK;

export const DEFAULT_KEYS = {
  p1: {
    up: ['KeyW', 'ArrowUp'], down: ['KeyS', 'ArrowDown'], left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'],
    LP: ['KeyU', 'KeyZ'], HP: ['KeyI', 'KeyX'], LK: ['KeyJ', 'KeyC'], HK: ['KeyK', 'KeyV'], SP: ['KeyL', 'KeyB'],
    START: ['Enter', 'KeyP'],
  },
  p2: {
    up: ['ArrowUp', 'Numpad8'], down: ['ArrowDown', 'Numpad5'], left: ['ArrowLeft', 'Numpad4'], right: ['ArrowRight', 'Numpad6'],
    LP: ['Insert', 'Numpad7'], HP: ['Home', 'Numpad9'], LK: ['Delete', 'Numpad1'], HK: ['End', 'Numpad3'], SP: ['PageDown', 'Numpad0'],
    START: ['NumpadEnter', 'Backslash'],
  },
};

// Standard gamepad mapping.
const PAD = { LK: [0], HK: [1], LP: [2], HP: [3], SP: [4, 5, 6, 7], START: [9], up: [12], down: [13], left: [14], right: [15] };

export function keyLabel(code) {
  if (!code) return '—';
  const m = /^Key([A-Z])$/.exec(code) || /^Digit([0-9])$/.exec(code);
  if (m) return m[1];
  const names = {
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Space: t('Space'), Enter: 'Enter', Escape: 'Esc',
    ShiftLeft: 'L-Shift', ShiftRight: 'R-Shift', ControlLeft: 'L-Ctrl', ControlRight: 'R-Ctrl', AltLeft: 'L-Alt', AltRight: 'R-Alt',
    Backspace: '⌫', Tab: 'Tab', Insert: 'Ins', Delete: 'Del', Home: 'Home', End: 'End', PageUp: 'PgUp', PageDown: 'PgDn',
    Backslash: '\\', Slash: '/', Period: '.', Comma: ',', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']',
    Minus: '-', Equal: '=', NumpadEnter: 'Num⏎',
  };
  if (names[code]) return names[code];
  if (code.startsWith('Numpad')) return 'Num' + code.slice(6);
  return code;
}

/** Keyboard + gamepad + touch state, shared by everything. */
export class Devices {
  constructor() {
    this.down = new Set();
    this.pressedQ = []; // key codes pressed since last poll (for menus / rebinding)
    this.touch = { up: false, down: false, left: false, right: false, LP: false, HP: false, LK: false, HK: false, SP: false, START: false };
    this.keys = structuredClone(DEFAULT_KEYS);
    this.deadzone = 0.4;
    this.twoPlayer = false;
    this.listeners = [];
    this.padPrev = [{}, {}];
    this.lastDevice = 'keyboard';
    window.addEventListener('keydown', (e) => this.onKey(e, true), { capture: true });
    window.addEventListener('keyup', (e) => this.onKey(e, false), { capture: true });
    window.addEventListener('blur', () => this.down.clear());
  }
  onKey(e, isDown) {
    if (e.target && e.target.closest && e.target.closest('#lang-flags')) return;
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') && e.code !== 'Escape' && e.code !== 'Enter') return;
    if (isDown) {
      if (!e.repeat) this.pressedQ.push(e.code);
      this.down.add(e.code);
      this.lastDevice = 'keyboard';
      for (const l of this.listeners) l(e.code, e);
    } else this.down.delete(e.code);
    // keep the page from scrolling or the browser from acting on game keys
    if (/^Arrow|^Space$|^Tab$|^Backspace$/.test(e.code) || this.isBound(e.code)) {
      if (!(e.ctrlKey || e.metaKey) || /^Arrow/.test(e.code)) e.preventDefault();
    }
  }
  onAnyKey(fn) { this.listeners.push(fn); return () => { this.listeners = this.listeners.filter((x) => x !== fn); }; }
  isBound(code) {
    for (const p of ['p1', 'p2']) for (const a of ACTIONS) if ((this.keys[p][a] || []).includes(code)) return true;
    return false;
  }
  setKeys(k) {
    this.keys = { p1: { ...DEFAULT_KEYS.p1, ...(k && k.p1) }, p2: { ...DEFAULT_KEYS.p2, ...(k && k.p2) } };
  }
  pads() {
    const out = [];
    const gps = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const g of gps) if (g && g.connected) out.push(g);
    return out;
  }
  /** Raw state of one player's virtual pad. player = 0 or 1. */
  read(player) {
    const s = { up: false, down: false, left: false, right: false, LP: false, HP: false, LK: false, HK: false, SP: false, START: false };
    const p = player === 0 ? 'p1' : 'p2';
    const mine = this.keys[p], other = this.keys[player === 0 ? 'p2' : 'p1'];
    for (const a of ACTIONS) {
      for (const code of mine[a] || []) {
        // in two-player mode a key that belongs to the other player is theirs
        if (this.twoPlayer && player === 0 && Object.values(other).some((l) => l.includes(code))) continue;
        if (this.down.has(code)) s[a] = true;
      }
    }
    if (player === 1 && !this.twoPlayer) {
      for (const a of ACTIONS) s[a] = false;
    }
    const pads = this.pads();
    const g = pads[player];
    if (g) {
      for (const [a, idx] of Object.entries(PAD)) for (const i of idx) if (g.buttons[i] && g.buttons[i].pressed) s[a] = true;
      const x = g.axes[0] || 0, y = g.axes[1] || 0;
      if (Math.hypot(x, y) > this.deadzone) {
        const ang = Math.atan2(y, x);
        // 8-way with generous diagonals
        if (Math.cos(ang) > 0.38) s.right = true;
        if (Math.cos(ang) < -0.38) s.left = true;
        if (Math.sin(ang) > 0.38) s.down = true;
        if (Math.sin(ang) < -0.38) s.up = true;
      }
      if (g.buttons.some((b) => b && b.pressed) || Math.hypot(x, y) > this.deadzone) this.lastDevice = 'gamepad';
    }
    if (player === 0) for (const a of ACTIONS) if (this.touch[a]) s[a] = true;
    if (s.left && s.right) { s.left = s.right = false; }
    if (s.up && s.down) { s.up = false; }
    return s;
  }
  /** Gamepad button edges for menus: returns list of actions newly pressed. */
  padEdges() {
    const out = [];
    const pads = this.pads();
    for (let pi = 0; pi < Math.min(2, pads.length); pi++) {
      const g = pads[pi], prev = this.padPrev[pi];
      const now = {};
      for (const [a, idx] of Object.entries(PAD)) now[a] = idx.some((i) => g.buttons[i] && g.buttons[i].pressed);
      const x = g.axes[0] || 0, y = g.axes[1] || 0;
      if (x < -0.6) now.left = true;
      if (x > 0.6) now.right = true;
      if (y < -0.6) now.up = true;
      if (y > 0.6) now.down = true;
      now.BACK = !!(g.buttons[8] && g.buttons[8].pressed);
      for (const k of Object.keys(now)) if (now[k] && !prev[k]) out.push({ action: k, player: pi });
      this.padPrev[pi] = now;
    }
    return out;
  }
  takePressed() { const q = this.pressedQ; this.pressedQ = []; return q; }
}

// --- the buffer ---------------------------------------------------------------------------

const SIZE = 90;

export class InputBuffer {
  constructor() {
    this.dir = new Uint8Array(SIZE).fill(5);
    this.press = new Uint8Array(SIZE);
    this.consumed = new Uint8Array(SIZE);
    this.head = 0; // index of the newest frame
    this.held = 0; // buttons held now
    this.dirNow = 5;
    this.chargeBack = 0; this.chargeDown = 0;
    this.lastBackCharge = 0; this.backReleased = 99; // frames since back charge was released
    this.lastDownCharge = 0; this.downReleased = 99;
    this.lenient = 0; // 0 strict .. 2 very lenient
  }
  /** Record one frame of raw pad state, as seen by a fighter facing `facing`. */
  push(s, facing) {
    const fwd = facing > 0 ? s.right : s.left;
    const back = facing > 0 ? s.left : s.right;
    let d = 5;
    if (s.down) d = back ? 1 : fwd ? 3 : 2;
    else if (s.up) d = back ? 7 : fwd ? 9 : 8;
    else d = back ? 4 : fwd ? 6 : 5;
    let held = 0;
    for (const b of BUTTONS) if (s[b]) held |= BIT[b];
    if (s.START) held |= BIT.START;
    const pressed = held & ~this.held;
    this.held = held;
    this.head = (this.head + 1) % SIZE;
    this.dir[this.head] = d;
    this.press[this.head] = pressed;
    this.consumed[this.head] = 0;
    this.dirNow = d;
    // charge tracking
    const isBack = d === 1 || d === 4 || d === 7, isDown = d === 1 || d === 2 || d === 3;
    if (isBack) { this.chargeBack++; this.backReleased = 0; } else {
      if (this.chargeBack > 0) { this.lastBackCharge = this.chargeBack; this.backReleased = 0; }
      this.chargeBack = 0; this.backReleased++;
    }
    if (isDown) { this.chargeDown++; this.downReleased = 0; } else {
      if (this.chargeDown > 0) { this.lastDownCharge = this.chargeDown; this.downReleased = 0; }
      this.chargeDown = 0; this.downReleased++;
    }
  }
  at(age) { return this.dir[(this.head - age + SIZE * 4) % SIZE]; }
  pressAt(age) { const i = (this.head - age + SIZE * 4) % SIZE; return this.press[i] & ~this.consumed[i]; }
  /** Newest unconsumed press of any button in mask within `within` frames: {btn, age} */
  pressed(mask, within = 1) {
    for (let a = 0; a < within; a++) {
      const p = this.pressAt(a) & mask;
      if (p) {
        // if several, heavy wins (HP over LP, HK over LK)
        for (const b of ['HP', 'HK', 'LP', 'LK', 'SP']) if (p & BIT[b]) return { btn: b, age: a };
      }
    }
    return null;
  }
  consume(age, btn) {
    const i = (this.head - age + SIZE * 4) % SIZE;
    this.consumed[i] |= BIT[btn];
  }
  consumeAll(within = 8) {
    for (let a = 0; a < within; a++) this.consumed[(this.head - a + SIZE * 4) % SIZE] = 0xff;
  }
  isHeld(btn) { return (this.held & BIT[btn]) !== 0; }
  /**
   * Did the stick trace `seq` (numpad digits) ending no more than `lateness`
   * frames before frame `fromAge`, all within `window` frames?
   */
  seq(seq, window, fromAge = 0, lateness = 9) {
    const L = this.lenient;
    const W = window + L * 6;
    // lenient players may skip the in-between diagonals (236 -> 26)
    if (L >= 1 && seq.length > 2) seq = seq.filter((d, i) => i === seq.length - 1 || i === 0 || !isDiag(d));
    let idx = seq.length - 1;
    for (let a = fromAge; a < fromAge + W && a < SIZE - 1; a++) {
      const d = this.at(a);
      if (matches(d, seq[idx], L)) {
        if (idx === seq.length - 1 && a - fromAge > lateness + L * 3) return false;
        idx--;
        if (idx < 0) return true;
      }
    }
    return false;
  }
  /** 360: every cardinal direction visited within the window. */
  circle(window, fromAge = 0) {
    const W = window + this.lenient * 8;
    const seen = new Set();
    for (let a = fromAge; a < fromAge + W && a < SIZE - 1; a++) {
      const d = this.at(a);
      if (d === 4 || d === 1 || d === 7) seen.add(4);
      if (d === 6 || d === 3 || d === 9) seen.add(6);
      if (d === 2 || d === 1 || d === 3) seen.add(2);
      if (d === 8 || d === 7 || d === 9) seen.add(8);
      if (seen.size >= (this.lenient >= 2 ? 3 : 4)) return true;
    }
    return false;
  }
  chargedBack(need = 40) {
    const need2 = need - this.lenient * 10;
    const d = this.dirNow;
    const fwd = d === 6 || d === 3 || d === 9;
    return fwd && this.backReleased <= 10 + this.lenient * 4 && this.lastBackCharge >= need2;
  }
  chargedDown(need = 40) {
    const need2 = need - this.lenient * 10;
    const d = this.dirNow;
    const upish = d === 8 || d === 7 || d === 9;
    return upish && this.downReleased <= 10 + this.lenient * 4 && this.lastDownCharge >= need2;
  }
  /** Same button group pressed `n` times within `window` frames. */
  mashed(mask, n = 3, window = 22) {
    let c = 0;
    for (let a = 0; a < window + this.lenient * 6; a++) if (this.press[(this.head - a + SIZE * 4) % SIZE] & mask) c++; // consumed presses count too
    return c >= n - (this.lenient >= 2 ? 1 : 0);
  }
  reset() {
    this.dir.fill(5); this.press.fill(0); this.consumed.fill(0);
    this.chargeBack = this.chargeDown = 0; this.lastBackCharge = this.lastDownCharge = 0;
    this.backReleased = this.downReleased = 99;
  }
}

function isDiag(d) { return d === 1 || d === 3 || d === 7 || d === 9; }
function matches(d, want, L) {
  if (d === want) return true;
  if (L >= 2) {
    // very lenient: neighbouring directions count for cardinals
    if (want === 6) return d === 3 || d === 9;
    if (want === 4) return d === 1 || d === 7;
    if (want === 2) return d === 1 || d === 3;
  }
  return false;
}

export const MOTIONS = {
  qcf: (b, age) => b.seq([2, 3, 6], 16, age),
  qcb: (b, age) => b.seq([2, 1, 4], 16, age),
  dp: (b, age) => b.seq([6, 2, 3], 18, age) || b.seq([6, 3, 2, 3], 18, age) || b.seq([3, 2, 3], 14, age),
  rdp: (b, age) => b.seq([4, 2, 1], 18, age) || b.seq([1, 2, 1], 14, age),
  hcf: (b, age) => b.seq([4, 1, 2, 3, 6], 26, age) || (b.lenient > 0 && b.seq([4, 2, 6], 26, age)),
  hcb: (b, age) => b.seq([6, 3, 2, 1, 4], 26, age) || (b.lenient > 0 && b.seq([6, 2, 4], 26, age)),
  360: (b, age) => b.circle(36, age),
  qcf2: (b, age) => b.seq([2, 3, 6, 2, 3, 6], 34, age) || (b.lenient > 0 && b.seq([2, 6, 2, 6], 34, age)),
  qcb2: (b, age) => b.seq([2, 1, 4, 2, 1, 4], 34, age),
  cbf: (b) => b.chargedBack(40),
  cdu: (b) => b.chargedDown(40),
  mash: null, // handled by the engine (needs the button mask)
};
