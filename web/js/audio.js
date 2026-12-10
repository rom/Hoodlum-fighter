/*
 * Hoodlum Fighter - procedural audio engine (music + SFX + announcer).
 *
 * Everything is synthesised at runtime with the Web Audio API: no files, no
 * network, no eval. If Web Audio is missing, every method is a silent no-op.
 *
 * GRAPH
 *   voices -> per-track channel strips (gain, optional sidechain "duck" gain,
 *   reverb send, tempo-synced delay send, cached StereoPanners)
 *   -> track fader (used for ~0.6s crossfades) -> music bus -> master
 *   sfx voices -> per-call StereoPanner (+ reverb send) -> sfx bus -> master
 *   shared ConvolverNode (impulse generated from decaying filtered noise)
 *   master -> DynamicsCompressor -> soft-clip WaveShaper -> 0.95 gain -> out
 *   so the output peak can never reach 1.0.
 *
 * SCHEDULER
 *   A single setInterval (25 ms) walks every active track in 16th-note steps
 *   and schedules all events that fall within the next 120 ms of
 *   ctx.currentTime (classic "two clocks" lookahead). Swing is applied to odd
 *   16ths. Every note creates a few short-lived nodes which disconnect
 *   themselves in the source's onended handler; noise buffers, wave tables,
 *   distortion curves and the reverb impulse are created once and reused.
 *   When the tab is hidden the context is suspended (time freezes, so the
 *   scheduler naturally pauses); it resumes when visible again.
 *
 * SYNTH VOICES
 *   Drums: kick (pitch-swept sine/triangle + noise click, optional drive),
 *   snare (noise + pitched triangle), clap (multi-burst bandpassed noise),
 *   hats (high-passed noise), toms, crash, latin/industrial/chip percussion.
 *   Tonal: subtractive mono synth (1-3 detuned oscillators, drive, resonant
 *   low-pass with filter envelope, ADSR, delayed vibrato, sub-oscillator),
 *   2-op FM (bell / rhodes / piano), detuned-saw pads incl. a formant-filtered
 *   "choir", chord stabs, organ skank, double-tracked distorted power chords,
 *   noise risers and sub impacts. SFX use the same building blocks plus a
 *   formant "voice" (buzz + rasp through three vowel band-passes) for grunts.
 *
 * STYLE GENERATOR
 *   Each level N (1..40) gets a seeded PRNG (mulberry32). Non-boss levels cycle
 *   through 10 styles (funk, boom-bap, synthwave, chiptune, salsa, dub, eurobeat,
 *   street rock, drum'n'bass, industrial); levels 10/20/30 are boss variants
 *   (industrial metal, darkstep, symphonic metal) and 40 is the megaboss. The
 *   style table supplies tempo range, swing, scales, kit, drum/bass/comping
 *   patterns and instrument choices; the seed picks key, mode, progression,
 *   patterns and voices, and tempo rises with N. A song is 32 bars
 *   (A1 light / A2 full / B breakdown + build with riser / drop with doubled
 *   lead), fills every 4 and 8 bars, crashes on section starts. Melodies are
 *   built from a 2-bar motif (rhythm + contour) realised over the chords as
 *   statement / answer / restatement / cadence, with chord tones snapped onto
 *   strong beats; pads use nearest-voicing voice leading.
 */

const G = typeof globalThis !== 'undefined' ? globalThis : {};
const AudioCtor = G.AudioContext || G.webkitAudioContext || null;

const LOOKAHEAD = 0.12;
const TICK_MS = 25;
const XFADE = 0.6;

// ---------------------------------------------------------------- utilities
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const fold = (n, lo, hi) => { while (n > hi) n -= 12; while (n < lo) n += 12; return n; };
const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const rnd = () => Math.random();
const pickM = (arr) => arr[Math.floor(Math.random() * arr.length)];

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, arr) => arr[Math.floor(r() * arr.length) % arr.length];

function done(src, nodes) {
  src.onended = () => { for (const n of nodes) { try { n.disconnect(); } catch (e) { /* ignore */ } } };
}

function setWave(A, o, w) {
  if (w === 'pulse' || w === 'pulse8' || w === 'organ') o.setPeriodicWave(A.waves[w]);
  else o.type = w;
}

// ADSR on an AudioParam; returns the time the voice can be stopped.
function env(p, t, peak, a, d, s, hold, r) {
  peak = Math.max(1e-4, peak);
  p.setValueAtTime(0, t);
  p.linearRampToValueAtTime(peak, t + a);
  if (s < 1) p.setTargetAtTime(peak * s, t + a, d / 3 + 1e-4);
  const rt = t + Math.max(hold, a);
  p.setTargetAtTime(0, rt, r / 5 + 1e-4);
  return rt + r * 1.25 + 0.01;
}

// Attack then exponential decay (percussive), returns stop time.
function decayEnv(p, t, v, a, dur, hold) {
  v = Math.max(2e-4, v);
  p.setValueAtTime(0, t);
  p.linearRampToValueAtTime(v, t + a);
  if (hold) p.setValueAtTime(v, t + a + hold);
  p.exponentialRampToValueAtTime(1e-4, t + a + (hold || 0) + dur);
  return t + a + (hold || 0) + dur + 0.02;
}

// Spread breakpoints across dur.
function pts(p, t, arr, dur) {
  p.setValueAtTime(arr[0], t);
  for (let i = 1; i < arr.length; i++) {
    p.exponentialRampToValueAtTime(Math.max(1e-3, arr[i]), t + (dur * i) / (arr.length - 1));
  }
}

// --------------------------------------------------------- buffers / tables
function makeNoise(ctx) {
  const len = Math.floor(ctx.sampleRate * 2);
  const b = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return b;
}
function makeChipNoise(ctx) {
  const len = Math.floor(ctx.sampleRate);
  const b = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = b.getChannelData(0);
  let reg = 1, v = 1;
  const per = Math.max(1, Math.round(ctx.sampleRate / 14000));
  for (let i = 0; i < len; i++) {
    if (i % per === 0) { const bit = (reg ^ (reg >> 1)) & 1; reg = (reg >> 1) | (bit << 14); v = reg & 1 ? 0.8 : -0.8; }
    d[i] = v;
  }
  return b;
}
function makeImpulse(ctx, dur, decay) {
  const sr = ctx.sampleRate, len = Math.floor(sr * dur);
  const b = ctx.createBuffer(2, len, sr);
  const pre = Math.floor(sr * 0.012);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    let y = 0;
    for (let i = 0; i < len; i++) {
      if (i < pre) { d[i] = 0; continue; }
      const t = (i - pre) / (len - pre);
      const x = (Math.random() * 2 - 1) * Math.pow(1 - t, decay);
      const a = 1 - 0.82 * t; // darker tail
      y += (x - y) * a;
      d[i] = y;
    }
  }
  return b;
}
function makePulse(ctx, duty) {
  const n = 64, re = new Float32Array(n), im = new Float32Array(n);
  for (let k = 1; k < n; k++) {
    re[k] = Math.sin(2 * Math.PI * k * duty) / (k * Math.PI);
    im[k] = (1 - Math.cos(2 * Math.PI * k * duty)) / (k * Math.PI);
  }
  return ctx.createPeriodicWave(re, im);
}
function makeOrgan(ctx) {
  const n = 16, re = new Float32Array(n), im = new Float32Array(n);
  const bars = { 1: 1, 2: 0.7, 3: 0.55, 4: 0.35, 6: 0.22, 8: 0.18 };
  for (const k in bars) im[k] = bars[k];
  return ctx.createPeriodicWave(re, im);
}
function softClipCurve() {
  const n = 2048, c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1, ax = Math.abs(x);
    c[i] = ax < 0.7 ? x : Math.sign(x) * (0.7 + 0.3 * Math.tanh((ax - 0.7) / 0.3));
  }
  return c;
}

// ---------------------------------------------------------- music theory
const SCALES = {
  minor: [0, 2, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10],
  harmonic: [0, 2, 3, 5, 7, 8, 11], major: [0, 2, 4, 5, 7, 9, 11], mixolydian: [0, 2, 4, 5, 7, 9, 10],
  blues: [0, 2, 3, 5, 7, 9, 10],
};
function melodicScale(scale, mode) {
  if (scale === 'blues') return [0, 3, 5, 6, 7, 10];
  if (mode === 'penta') return scale === 'major' || scale === 'mixolydian' ? [0, 2, 4, 7, 9] : [0, 3, 5, 7, 10];
  return SCALES[scale];
}
// Chord tokens: scale degree 0..6 + flags M (major), m (minor), 7 (diatonic 7th), d (dominant 7th).
function parseChord(tok, sc) {
  const m = /^(\d)([Mmd7]*)$/.exec(tok) || ['', '0', ''];
  const deg = +m[1], fl = m[2];
  const at = (k) => sc[(deg + k) % 7] + 12 * Math.floor((deg + k) / 7);
  const root = at(0);
  let third = at(2), fifth = at(4), sev = at(6);
  if (fl.includes('M') || fl.includes('d')) { third = root + 4; fifth = root + 7; }
  if (fl.includes('m')) { third = root + 3; fifth = root + 7; }
  if (fl.includes('d')) sev = root + 10;
  const abs = [root, third, fifth];
  if (fl.includes('7') || fl.includes('d')) abs.push(sev);
  const rp = root % 12;
  const tones = abs.map((x) => x - root + rp);
  return { root: rp, tones, pcs: new Set(tones.map((x) => x % 12)), third: third - root, fifth: fifth - root, sev: sev - root };
}
const PROGS = {
  minor: ['0 5 2 6', '0 6 5 6', '0 3 5 4m', '0 5 3 6', '0 0 5 6', '0 3 0 5', '0 2 5 6', '0 6 5 4M', '0 5 3 4M'],
  dorian: ['0 3', '0 3 0 6', '0 6 3 0', '0 2 3 0', '0 4 3 0', '0 6 4 3'],
  phrygian: ['0 1', '0 1 0 6', '0 1 6 0', '0 5 1 0', '0 3 1 0', '0 6 5 1'],
  harmonic: ['0 3 4 0', '0 5 3 4', '0 3 5 4', '0 0 3 4', '0 5 0 4'],
  blues: ['0d 3d 0d 4d', '0d 0d 3d 0d', '0d 3d 4d 3d'],
  major: ['0 4 5 3', '0 3 4 0', '0 5 3 4', '0 3 0 4'],
  mixolydian: ['0 6 3 0', '0 6 0 3', '0 3 6 0'],
};

function voiceChord(ch, prev, key) {
  const pcs = ch.tones.map((t) => (t + key) % 12);
  let best = null, bestCost = 1e9;
  for (let rot = 0; rot < pcs.length; rot++) {
    for (const lo of [50, 54, 58, 62]) {
      const v = []; let last = lo - 1;
      for (let k = 0; k < pcs.length; k++) {
        const pc = pcs[(rot + k) % pcs.length];
        let n = last + 1; while (n % 12 !== pc) n++;
        v.push(n); last = n;
      }
      if (v[v.length - 1] > 77) continue;
      const cost = prev
        ? v.reduce((a, n) => a + Math.min(...prev.map((p) => Math.abs(p - n))), 0) + Math.abs(avg(v) - avg(prev)) + Math.abs(avg(v) - 63) * 0.15
        : Math.abs(avg(v) - 63);
      if (cost < bestCost) { bestCost = cost; best = v; }
    }
  }
  return best || pcs.map((pc) => 60 + pc);
}

// ---------------------------------------------------------- instrument tables
const KITS = {
  funk: { kick: { f0: 150, f1: 50, pd: 0.06, d: 0.3, click: 0.35 }, snare: { tone: 210, tv: 0.45, hp: 1300, lp: 9000, d: 0.16, nv: 0.8 }, hat: { hp: 8000, d: 0.035, od: 0.2 } },
  dusty: { kick: { f0: 120, f1: 44, pd: 0.08, d: 0.42, click: 0.12 }, snare: { tone: 185, tv: 0.5, hp: 900, lp: 5200, d: 0.2, nv: 0.75 }, hat: { hp: 6000, lp: 10000, d: 0.045, od: 0.22 } },
  gated: { kick: { f0: 170, f1: 48, pd: 0.05, d: 0.36, click: 0.45 }, snare: { tone: 190, tv: 0.4, hp: 1100, lp: 10000, d: 0.3, nv: 0.9 }, hat: { hp: 9000, d: 0.03, od: 0.25 } },
  chip: { chip: true, kick: { f0: 320, f1: 45, pd: 0.07, d: 0.13 }, snare: { d: 0.11 }, hat: { d: 0.025, od: 0.12 } },
  latin: { kick: { f0: 130, f1: 55, pd: 0.05, d: 0.25, click: 0.2 }, snare: { tone: 330, tv: 0.6, hp: 2000, lp: 8000, d: 0.1, nv: 0.5 }, hat: { hp: 7000, d: 0.03, od: 0.16 } },
  dub: { kick: { f0: 110, f1: 42, pd: 0.1, d: 0.55, click: 0.1 }, snare: { tone: 400, tv: 0.6, hp: 2500, lp: 7000, d: 0.08, nv: 0.6 }, hat: { hp: 6500, d: 0.04, od: 0.2 } },
  euro: { kick: { f0: 180, f1: 50, pd: 0.045, d: 0.33, click: 0.55, drive: 1.5 }, snare: { tone: 220, tv: 0.3, hp: 1500, lp: 11000, d: 0.18, nv: 0.9 }, hat: { hp: 9500, d: 0.03, od: 0.22 } },
  rock: { kick: { f0: 140, f1: 52, pd: 0.05, d: 0.3, click: 0.5 }, snare: { tone: 190, tv: 0.55, hp: 900, lp: 9000, d: 0.24, nv: 0.9 }, hat: { hp: 7000, d: 0.06, od: 0.35 } },
  dnb: { kick: { f0: 200, f1: 52, pd: 0.04, d: 0.26, click: 0.6 }, snare: { tone: 240, tv: 0.5, hp: 1800, lp: 12000, d: 0.17, nv: 1 }, hat: { hp: 9000, d: 0.025, od: 0.15 } },
  industrial: { kick: { f0: 160, f1: 42, pd: 0.06, d: 0.38, click: 0.5, drive: 6 }, snare: { tone: 180, tv: 0.5, hp: 800, lp: 7000, d: 0.22, nv: 1, drive: 4 }, hat: { hp: 6000, d: 0.04, od: 0.2 } },
  boss: { kick: { f0: 150, f1: 38, pd: 0.07, d: 0.5, click: 0.6, drive: 4 }, snare: { tone: 170, tv: 0.6, hp: 900, lp: 8000, d: 0.3, nv: 1, drive: 2 }, hat: { hp: 7500, d: 0.04, od: 0.3 }, tomMul: 0.8 },
};

const BASS = {
  funk: { osc: ['square'], cut: 200, amt: 1800, fd: 0.08, q: 8, a: 0.003, d: 0.16, s: 0.45, r: 0.05, sub: 0.5, lvl: 0.8 },
  sub: { osc: ['sine', 'triangle'], mix: [1, 0.3], cut: 700, amt: 200, fd: 0.2, q: 0.5, a: 0.006, d: 0.5, s: 0.8, r: 0.1, lvl: 1.1 },
  octave: { osc: ['sawtooth'], cut: 260, amt: 1600, fd: 0.07, q: 6, a: 0.002, d: 0.1, s: 0.25, r: 0.04, sub: 0.45, lvl: 0.75 },
  chip: { osc: ['triangle'], cut: 0, a: 0.002, d: 0.05, s: 0.9, r: 0.02, lvl: 0.9 },
  upright: { osc: ['triangle', 'sine'], mix: [0.8, 0.6], cut: 800, amt: 700, fd: 0.08, q: 1, a: 0.004, d: 0.35, s: 0.25, r: 0.08, lvl: 1.1 },
  dub: { osc: ['sine', 'triangle'], mix: [1, 0.35], cut: 380, amt: 120, fd: 0.2, q: 0.7, a: 0.012, d: 0.3, s: 0.85, r: 0.14, lvl: 1.15 },
  pick: { osc: ['sawtooth'], cut: 450, amt: 1300, fd: 0.12, q: 2, a: 0.003, d: 0.2, s: 0.55, r: 0.06, sub: 0.5, drive: 2, lvl: 0.75 },
  reese: { osc: ['sawtooth', 'sawtooth'], det: [-16, 16], cut: 420, amt: 500, fd: 0.3, q: 3, a: 0.01, d: 0.4, s: 0.9, r: 0.1, sub: 0.7, lvl: 0.65 },
  acid: { osc: ['sawtooth'], cut: 240, amt: 3200, fd: 0.1, q: 13, a: 0.002, d: 0.1, s: 0.25, r: 0.04, drive: 3, lvl: 0.55 },
  dist: { osc: ['sawtooth', 'square'], det: [-6, 6], drive: 6, cut: 900, amt: 900, fd: 0.1, q: 1.5, a: 0.003, d: 0.2, s: 0.7, r: 0.05, sub: 0.6, lvl: 0.45 },
};

const LEAD = {
  saw: { osc: ['sawtooth', 'sawtooth'], det: [-8, 8], cut: 1400, amt: 2600, fd: 0.25, q: 2, a: 0.008, d: 0.3, s: 0.7, r: 0.18, vib: 12, vd: 0.25, lvl: 0.55 },
  supersaw: { osc: ['sawtooth', 'sawtooth', 'sawtooth'], det: [-14, 0, 14], cut: 2200, amt: 2500, fd: 0.3, q: 1, a: 0.01, d: 0.3, s: 0.8, r: 0.2, vib: 8, vd: 0.3, lvl: 0.5 },
  square: { osc: ['square'], cut: 1600, amt: 2200, fd: 0.18, q: 3, a: 0.005, d: 0.2, s: 0.6, r: 0.12, vib: 10, vd: 0.2, lvl: 0.45 },
  chip: { osc: ['pulse'], cut: 0, a: 0.002, d: 0.08, s: 0.75, r: 0.04, vib: 18, vd: 0.18, lvl: 0.32 },
  chip2: { osc: ['pulse8'], cut: 0, a: 0.002, d: 0.06, s: 0.4, r: 0.03, lvl: 0.28 },
  brass: { osc: ['sawtooth', 'sawtooth'], det: [-6, 6], cut: 900, amt: 2400, fa: 0.06, fd: 0.35, q: 1.5, a: 0.03, d: 0.3, s: 0.8, r: 0.12, vib: 14, vd: 0.22, lvl: 0.55 },
  trumpet: { osc: ['sawtooth'], cut: 1300, amt: 3200, fa: 0.03, fd: 0.2, q: 2, a: 0.02, d: 0.2, s: 0.75, r: 0.08, vib: 16, vd: 0.15, lvl: 0.5 },
  pluck: { osc: ['sawtooth', 'square'], det: [-5, 5], mix: [1, 0.5], cut: 500, amt: 4200, fd: 0.12, q: 3, a: 0.002, d: 0.28, s: 0, r: 0.12, lvl: 0.6 },
  dist: { osc: ['sawtooth', 'sawtooth'], det: [-10, 10], drive: 9, cut: 3200, amt: 800, fd: 0.2, q: 1, a: 0.005, d: 0.3, s: 0.85, r: 0.15, vib: 22, vd: 0.3, lvl: 0.3 },
  organ: { osc: ['organ'], cut: 3500, amt: 0, q: 0.5, a: 0.006, d: 0.1, s: 1, r: 0.06, vib: 6, vd: 0, lvl: 0.4 },
  melodica: { osc: ['square', 'sawtooth'], mix: [0.7, 0.3], cut: 1500, amt: 600, fa: 0.05, fd: 0.2, q: 0.7, a: 0.04, d: 0.2, s: 0.85, r: 0.1, vib: 10, vd: 0.25, lvl: 0.45 },
  bell: { fm: true, ratio: 3.5, idx: 2.2, idxD: 0.4, a: 0.002, d: 1.4, s: 0, r: 0.3, lvl: 0.45 },
  rhodes: { fm: true, ratio: 1, idx: 1.6, idxD: 0.25, a: 0.003, d: 1.8, s: 0.25, r: 0.35, lvl: 0.55 },
  pno: { fm: true, ratio: 2, idx: 1.2, idxD: 0.12, a: 0.002, d: 0.8, s: 0.15, r: 0.2, lvl: 0.4 },
};

const PAD = {
  saw: { wave: 'sawtooth', det: [-9, 9], cut: 1400, q: 0.8, a: 0.25, r: 0.6, lvl: 0.5 },
  string: { wave: 'sawtooth', det: [-12, 12], cut: 2200, q: 0.5, a: 0.45, r: 0.8, lvl: 0.45 },
  organ: { wave: 'organ', det: [0], cut: 3000, q: 0.5, a: 0.04, r: 0.12, lvl: 0.4 },
  choir: { wave: 'sawtooth', det: [-14, 0, 14], cut: 3500, q: 0.5, a: 0.4, r: 0.9, lvl: 0.7, formant: true },
};

const STAB = {
  stab: { osc: 'sawtooth', det: [-8, 8], cut: 600, amt: 3800, fd: 0.12, q: 2, a: 0.003, d: 0.18, s: 0.2, r: 0.06, lvl: 0.6 },
  skank: { osc: 'organ', det: [0], cut: 2800, hp: 300, amt: 0, fd: 0.1, q: 0.6, a: 0.003, d: 0.08, s: 0.5, r: 0.04, lvl: 0.7 },
};

const CH = {
  drums: { g: 0.9, rev: 0.06, dly: 0 },
  hats: { g: 0.32, rev: 0.05, dly: 0 },
  perc: { g: 0.45, rev: 0.12, dly: 0.05 },
  bass: { g: 0.6, rev: 0, dly: 0 },
  pad: { g: 0.2, rev: 0.35, dly: 0, duck: true },
  lead: { g: 0.3, rev: 0.22, dly: 0.2 },
  arp: { g: 0.16, rev: 0.2, dly: 0.25, duck: true },
  stab: { g: 0.22, rev: 0.18, dly: 0.1, duck: true },
  gtr: { g: 0.2, rev: 0.08, dly: 0 },
  fx: { g: 0.35, rev: 0.4, dly: 0 },
};

const PERC_PAN = { c: -0.4, C: 0.4, b: 0.3, w: -0.25, t: 0.35, s: 0.5, r: -0.15, m: 0.45, z: -0.3, T: 0, k: 0 };

// ------------------------------------------------------------------ styles
const STYLE_ORDER = ['funk', 'boombap', 'synthwave', 'chiptune', 'latin', 'dub', 'eurobeat', 'rock', 'dnb', 'industrial'];

const STYLES = {
  funk: {
    label: 'Street Funk', bpm: [96, 114], swing: 0.14, scales: ['dorian', 'dorian', 'minor', 'blues'], mel: 'penta', chordLen: [2, 1], sev: true,
    kit: 'funk', fill: ['snare', 'tom'], hatPan: 0.3,
    drums: [
      { k: 'X.....x...X..x..', s: '....X..g.g..X..g', h: 'xgxgxgxgxgxgxgxo' },
      { k: 'X..x....X.x.....', s: '....X.g.....X.g.', h: 'x.x.x.x.x.x.xox.', p: '..........r.....' },
      { k: 'X.x...x...X...x.', s: '....X..g..g.X...', h: 'xxxxxxxoxxxxxxxx' },
    ],
    bass: ['funk'], bassPats: ['R..Rx.O.R.5..7O.', 'R.xR..R.5.O.R7.A', 'R...xRO...R.5O3A', 'R.R..O.xR..5.7.A'],
    lead: ['brass', 'square', 'organ'], pad: ['organ', null], density: [0.55, 0.8],
    stab: { voice: 'stab', pats: ['....x.....x.x...', '..x...x..x...x..', 'x..x..x...x..x..'], len: 1 }, introRest: 0.5,
  },
  boombap: {
    label: 'Boom-Bap Hip Hop', bpm: [86, 96], swing: 0.24, scales: ['minor', 'dorian', 'harmonic'], mel: 'scale', chordLen: [2], sev: true,
    kit: 'dusty', fill: ['snare'], hatPan: -0.25,
    drums: [
      { k: 'X.....X...X.....', s: '....X.......X...', h: 'x.x.x.x.x.x.x.x.' },
      { k: 'X.......X.X..x..', s: '....X.......X..g', h: 'x.xgx.x.x.xgx.x.' },
      { k: 'X..X......X.....', s: '....X.....g.X...', h: 'x.x.x.xox.x.x.x.' },
    ],
    bass: ['sub'], bassPats: ['R-----.R--.5----', 'R-----R-..O-5---', 'R--.R-----.3-5--'],
    lead: ['rhodes', 'bell', 'melodica'], pad: ['string', null], density: [0.3, 0.55],
    stab: { voice: 'pno', pats: ['x.......x.....x.', 'x.....x.......x.'], len: 6 }, introRest: 0.6, mix: { stab: 0.8 },
  },
  synthwave: {
    label: 'Synthwave', bpm: [100, 120], swing: 0, scales: ['minor', 'dorian'], mel: 'scale', chordLen: [2, 1],
    kit: 'gated', fill: ['tom', 'snare'], hatPan: 0.2,
    drums: [
      { k: 'X...X...X...X...', s: '....X.......X...', h: '..o...o...o...o.' },
      { k: 'X.......X.X.....', s: '....X.......X...', h: 'x.x.x.x.x.x.x.x.' },
      { k: 'X...X...X...X..x', s: '....X.......X...', h: 'xxoxxxoxxxoxxxox' },
    ],
    bass: ['octave', 'pick'], bassPats: ['R.R.R.R.R.R.R.R.', 'RRRRRRRRRRRRRRRR', 'R.ROR.ROR.ROR.RO'],
    lead: ['saw', 'supersaw', 'pluck'], pad: ['saw', 'string'], density: [0.4, 0.7],
    arp: { voice: 'pluck', rate: 1, pats: ['up', 'updown', 'rand'], oct: 12 }, duck: 0.35, sendMul: 1.4,
  },
  chiptune: {
    label: 'Chiptune', bpm: [136, 168], swing: 0, scales: ['minor', 'dorian', 'harmonic', 'major'], mel: 'scale', chordLen: [1, 2],
    kit: 'chip', fill: ['chip'], hatPan: 0.15,
    drums: [
      { k: 'X.......X.X.....', s: '....X.......X...', h: 'x.x.x.x.x.x.x.x.' },
      { k: 'X...X...X...X...', s: '....X.......X..x', h: '..x...x...x...x.' },
      { k: 'X.....X...X.....', s: '....X.......X.X.', h: 'xxxxxxxxxxxxxxxx' },
    ],
    bass: ['chip'], bassPats: ['R.R.O.R.R.R.O.R.', 'R.ROR.ROR.ROR.RO', 'R.R.R.5.O.O.5.R.'],
    lead: ['chip'], pad: [null], density: [0.55, 0.85], leadOct: 12, dblInt: -12,
    arp: { voice: 'chip2', rate: 1, pats: ['up', 'updown'], oct: 12 }, sendMul: 0.5,
  },
  latin: {
    label: 'Salsa', bpm: [100, 124], swing: 0, scales: ['minor', 'harmonic', 'phrygian'], mel: 'scale', chordLen: [1, 2],
    kit: 'latin', fill: ['latin'], hatPan: 0.35,
    progs: { minor: ['0 6 5 4M', '0 5 3 4M', '0 3 4M 0', '0 3 6 2'] },
    drums: [
      { k: 'X.......X.......', s: '............r...', h: 'x.x.x.x.x.x.x.x.', p: 'w..w..w...w.w...', q: 'c.C.c.CCc.C.c.CC' },
      { k: 'X..x....X..x....', s: '....r.......r...', h: '', p: 'b...b...b...b...', q: 's.ss..C.s.ss.CC.' },
      { k: 'X.......X.......', s: '................', h: 'x.x.x.x.x.x.x.x.', p: '..w..w....w..w..', q: 'c..Cc.C.c..Cc.CC' },
    ],
    bass: ['upright'], bassPats: ['......R-....5-..', '...R..R-....5-.O', 'R..R..5...R..5..'],
    lead: ['trumpet', 'brass'], pad: [null, 'organ'], density: [0.55, 0.8],
    arp: { voice: 'pno', rate: 1, pats: ['montuno'], oct: 0 }, stab: { voice: 'stab', pats: ['x..x..x...x.x...'], len: 1 },
    mix: { arp: 1.6, stab: 0.7 },
  },
  dub: {
    label: 'Dub Reggae', bpm: [86, 98], swing: 0.12, scales: ['minor', 'dorian'], mel: 'scale', chordLen: [2, 1],
    kit: 'dub', fill: ['tom'], hatPan: -0.3,
    drums: [
      { k: '........X.......', s: '........r.......', h: 'x.xgx.xgx.xgx.xg' },
      { k: 'X.......X.......', s: '........X.......', h: 'x.x.x.x.x.x.x.x.', p: '..s...s...s...s.' },
      { k: 'X...X...X...X...', s: '....r.......X...', h: '..x...x...x...x.' },
    ],
    bass: ['dub'], bassPats: ['R-----5-O-..R-..', 'R---..R-5---3-..', '..R-R---5-..R-O-'],
    lead: ['melodica', 'organ'], pad: [null], density: [0.35, 0.6],
    stab: { voice: 'skank', pats: ['....x.......x...', '..x...x...x...x.', '....x.x.....x.x.'], len: 1 },
    sendMul: 1.2, dlyMul: 1.8, fb: 0.5, mix: { bass: 1.2 },
  },
  eurobeat: {
    label: 'Eurobeat', bpm: [150, 166], swing: 0, scales: ['minor', 'harmonic'], mel: 'scale', chordLen: [1, 2],
    kit: 'euro', fill: ['snare'], hatPan: 0.2,
    drums: [
      { k: 'X...X...X...X...', s: '....c.......c...', h: 'xxoxxxoxxxoxxxox' },
      { k: 'X...X...X...X...', s: '....C.......C...', h: '..o...o...o...o.' },
      { k: 'X...X...X...X.x.', s: '....c.......c..c', h: 'x.o.x.o.x.o.x.o.' },
    ],
    bass: ['octave'], bassPats: ['RORORORORORORORO', 'R.O.R.O.R.O.R.O.', 'ROROROROROROR5O5'],
    lead: ['supersaw', 'saw', 'brass'], pad: ['saw'], density: [0.6, 0.85],
    arp: { voice: 'pluck', rate: 1, pats: ['up', 'updown'], oct: 12 }, stab: { voice: 'stab', pats: ['..x...x...x...x.'], len: 1 }, duck: 0.4,
  },
  rock: {
    label: 'Street Rock', bpm: [128, 152], swing: 0, scales: ['minor', 'blues', 'dorian'], mel: 'scale', chordLen: [1, 2],
    kit: 'rock', fill: ['tom'], hatPan: 0.25,
    drums: [
      { k: 'X.....X.X.......', s: '....X.......X...', h: 'x.x.x.x.x.x.x.x.' },
      { k: 'X.X.....X.X..X..', s: '....X.......X...', h: 'X.x.X.x.X.x.X.x.' },
      { k: 'X......XX.X.....', s: '....X..g....X...', h: 'xxxxxxxxxxxxxxxx' },
    ],
    bass: ['pick', 'dist'], bassPats: ['R.R.R.R.R.R.R.R.', 'R.R.R.RRR.R.R.5.', 'RRRRRRRRRRRR5555'],
    lead: ['dist', 'saw', 'brass'], pad: [null, 'string'], density: [0.5, 0.75],
    gtr: { pats: ['X.x.x.x.X.x.x.x.', 'X..x..x.X..x..x.', 'X-x.x.X-x.x.X.x.'] }, sendMul: 0.8,
  },
  dnb: {
    label: "Drum'n'Bass", bpm: [164, 175], swing: 0, scales: ['minor', 'phrygian', 'dorian'], mel: 'scale', chordLen: [2],
    kit: 'dnb', fill: ['dnb'], hatPan: 0.3,
    drums: [
      { k: 'X.........X.....', s: '....X..g....X..g', h: 'x.xxx.xgx.xxx.xg' },
      { k: 'X.X.......X..x..', s: '....X.......X...', h: 'x.x.x.x.x.x.x.x.', p: '..s...s...s...s.' },
      { k: 'X.........XX....', s: '....X..g.g..X...', h: 'xgxgxgxgxgxgxgxg' },
    ],
    bass: ['reese'], bassPats: ['R-------R---5---', 'R-----R-..R-O---', 'R---------.R-5--'],
    lead: ['pluck', 'bell', 'saw'], pad: ['string'], density: [0.3, 0.6],
    arp: { voice: 'bell', rate: 2, pats: ['updown', 'rand'], oct: 12 }, duck: 0.4, sendMul: 1.3,
  },
  industrial: {
    label: 'Industrial', bpm: [120, 138], swing: 0, scales: ['phrygian', 'harmonic'], mel: 'scale', chordLen: [2, 1],
    kit: 'industrial', fill: ['tom', 'snare'], hatPan: 0.35,
    drums: [
      { k: 'X...X...X...X...', s: '....c.......c...', h: '..x...x...x...x.', p: '..m.....m..m..m.' },
      { k: 'X..XX...X..XX...', s: '....X.......X...', h: 'xxxxxxxxxxxxxxxx' },
      { k: 'X...X..xX...X...', s: '....C.......C..g', h: 'x.o.x.o.x.o.x.o.', p: 'm.......m.......' },
    ],
    bass: ['acid', 'dist'], bassPats: ['RxRRxRRxRxRRxR5O', 'R.RxR.RxR.RxR.5O', 'RRxRRxRRRRxRR5RO'],
    lead: ['square', 'dist'], pad: [null, 'saw'], density: [0.4, 0.65], duck: 0.3, sendMul: 0.8,
  },
  boss: {
    label: 'Boss', bpm: [140, 140], swing: 0, scales: ['phrygian', 'harmonic'], mel: 'scale', chordLen: [2],
    kit: 'boss', fill: ['tom'], hatPan: 0.3, form: 'boss',
    drums: [{ k: 'X..X..X.X..X..X.', s: '....X.......X...', h: 'x.x.x.x.x.x.x.x.' }],
    bass: ['reese', 'dist'], bassPats: ['RRxRRxRRxRRxRR5O', 'R-R-xR-R-xRR5-O-'],
    lead: ['dist', 'brass'], pad: ['choir'], density: [0.45, 0.65],
    gtr: { pats: ['XxxxXxxxXxxxXx.x', 'X.xxX.xxX.xxXxxx'] }, arp: { voice: 'pluck', rate: 1, pats: ['rand'], oct: 0 },
    duck: 0.35, impact: true, dblA2: true,
  },
  mega: {
    label: 'Megaboss', bpm: [168, 168], swing: 0, scales: ['minor'], mel: 'scale', chordLen: [2, 1],
    kit: 'boss', fill: ['tom'], hatPan: 0.3, form: 'boss',
    progs: { minor: ['0 5 3 4M', '0 6 5 4M', '0 3 4M 0'] },
    drums: [{ k: 'X.X.X.X.X.X.X.X.', s: '....X.......X...', h: 'x.x.x.x.x.x.x.x.', p: '........m.......' }],
    bass: ['reese'], bassPats: ['R.R.R.R.R.R.R.RO', 'RRR.RRR.RRR.R5O5'],
    lead: ['brass'], pad: ['choir'], density: [0.5, 0.6],
    gtr: { pats: ['XxxxXxxxXxxxXxxx'] }, arp: { voice: 'pluck', rate: 1, pats: ['updown'], oct: 12 },
    duck: 0.3, sendMul: 1.2, impact: true, dblA2: true, mix: { pad: 1.3, arp: 1.2 },
  },
};

const BOSS_VARIANTS = [
  { bpm: 140, scale: 'phrygian', progA: '0 1 0 6', progB: '5 1 6 0', lead: 'dist', bassVoice: 'dist', label: 'Boss - Industrial Metal',
    drums: { k: 'X..X..X.X..X..X.', s: '....X.......X...', h: 'x.x.x.x.x.x.x.x.', p: '..m.....m.....m.' }, name: 'The Iron Kingpin' },
  { bpm: 172, scale: 'harmonic', progA: '0 5 3 4', progB: '0 3 5 4', lead: 'saw', bassVoice: 'reese', fill: 'dnb', label: 'Boss - Darkstep',
    drums: { k: 'X.........X.....', s: '....X..g....X.X.', h: 'x.xxx.xgx.xxx.xg', p: '..m.......m.....' }, gtrPat: 'X.xxX.xxX.xxXxxx', name: 'Mama Razor' },
  { bpm: 152, scale: 'harmonic', progA: '0 5 0 4', progB: '3 4 0 5', lead: 'brass', bassVoice: 'dist', label: 'Boss - Symphonic Metal',
    drums: { k: 'X.XXX.XXX.XXX.XX', s: '....X.......X...', h: 'X.x.X.x.X.x.X.x.' }, gtrPat: 'XxxxXxxxXxxxXxxx', name: 'Big Boss Vandal' },
];

const TITLE_RIFF = [
  [0, 3, 4], [3, 1, 4], [4, 2, 5], [6, 2, 4], [8, 6, 7], [14, 2, 6], [16, 6, 4], [22, 2, 2], [24, 8, 4],
  [32, 3, 5], [35, 1, 5], [36, 2, 7], [38, 2, 5], [40, 6, 9], [46, 2, 7], [48, 6, 5], [54, 2, 4], [56, 8, 2],
  [64, 3, 4], [67, 1, 4], [68, 2, 6], [70, 2, 7], [72, 6, 9], [78, 2, 8], [80, 6, 6], [86, 2, 7], [88, 8, 4],
  [96, 3, 6], [99, 1, 6], [100, 2, 8], [102, 2, 9], [104, 4, 10], [108, 2, 9], [110, 2, 8], [112, 4, 8], [116, 4, 10], [120, 8, 11],
].map(([s, d, i]) => ({ s, d, i }));

const MENU_IDS = ['title', 'select', 'versus', 'victory', 'defeat', 'gameover', 'ending', 'hiscore'];

const ADJ = ['Neon', 'Rusty', 'Midnight', 'Concrete', 'Graffiti', 'Burning', 'Back-Alley', 'Subway', 'Chrome', 'Rooftop',
  'Smoky', 'Flooded', 'Electric', 'Downtown', 'Broken', 'Velvet', 'Crooked', 'Golden', 'Shadow', 'Iron'];
const NOUN = ['Alley', 'Bodega', 'Overpass', 'Junkyard', 'Arcade', 'Docks', 'Underpass', 'Block Party', 'Laundromat', 'Train Yard',
  'Pawn Shop', 'Parking Lot', 'Boxing Gym', 'Night Market', 'Car Wash', 'Pier', 'Diner', 'Warehouse', 'Rooftops', 'Tunnels'];

function mutateDrums(d, r, it) {
  const ch = (str, i, c) => str.slice(0, i) + c + str.slice(i + 1);
  let k = d.k || '................', s = d.s || '................', h = d.h || '';
  const cand = [7, 11, 14, 15, 3].filter((i) => k[i] === '.' && s[i] === '.');
  if (cand.length) k = ch(k, pick(r, cand), r() < 0.5 ? 'x' : 'g');
  if (it > 0.3 && r() < 0.7) { const c2 = [15, 7, 10].filter((i) => s[i] === '.'); if (c2.length) s = ch(s, pick(r, c2), 'g'); }
  if (h.length === 16 && h[14] !== '.' && r() < 0.6) h = ch(h, 14, 'o');
  return Object.assign({}, d, { k, s, h });
}

function resolveSpec(styleName, seed, intensity, over, occ = 0) {
  const st = STYLES[styleName];
  const r = mulberry32(seed);
  // rotate by occurrence so repeated styles always differ in groove / lead / bass line
  const rot = (arr) => arr[(styleName.length + occ) % arr.length];
  const scale = over.scale || pick(r, st.scales);
  const plist = (st.progs && st.progs[scale]) || PROGS[scale];
  const progA = pick(r, plist);
  let progB = pick(r, plist);
  for (let k = 0; k < 4 && progB === progA; k++) progB = pick(r, plist);
  const [lo, hi] = st.bpm;
  const bpm = Math.round(lo + (hi - lo) * clamp(0.4 * r() + 0.6 * intensity, 0, 1));
  const drums = over.drums || rot(st.drums);
  const bassA = rot(st.bassPats);
  let bassB = pick(r, st.bassPats);
  if (bassB === bassA && st.bassPats.length > 1) bassB = st.bassPats[(st.bassPats.indexOf(bassA) + 1) % st.bassPats.length];
  const arp = st.arp ? { voice: st.arp.voice, rate: st.arp.rate, pat: pick(r, st.arp.pats), oct: st.arp.oct || 0 } : null;
  const stab = st.stab ? { voice: st.stab.voice, pat: pick(r, st.stab.pats), len: st.stab.len } : null;
  const S = {
    style: styleName, label: st.label, seed, intensity, bpm, swing: st.swing || 0, key: Math.floor(r() * 12), scale, mel: st.mel,
    progA, progB, chordLen: pick(r, st.chordLen), sev: !!st.sev, kit: st.kit, fill: pick(r, st.fill),
    hatPan: st.hatPan * (r() < 0.5 ? -1 : 1), drums, drums2: mutateDrums(over.drums || drums, r, intensity),
    bassVoice: pick(r, st.bass), bassA, bassB, lead: rot(st.lead), pad: pick(r, st.pad),
    density: st.density[0] + r() * (st.density[1] - st.density[0]), leadOct: st.leadOct || 0, dblInt: st.dblInt || 0,
    arp, stab, gtrPat: st.gtr ? pick(r, st.gtr.pats) : null, duck: st.duck || 0, sendMul: st.sendMul || 1, dlyMul: st.dlyMul || 1,
    fb: st.fb || 0.32, form: st.form || 'level', introRest: r() < (st.introRest || 0), mix: st.mix || {},
    impact: !!st.impact, dblA2: !!st.dblA2,
  };
  if (over.drums && !over.drums2) S.drums2 = mutateDrums(over.drums, r, intensity);
  return Object.assign(S, over);
}

const _specCache = new Map();
function levelSpec(N) {
  const seed = (Math.imul(N, 2654435761) ^ 0x5bd1e995) >>> 0;
  const it = N / 40;
  let S;
  if (N === 40) {
    S = resolveSpec('mega', seed, 1, { title: 'Stage 40: Megaboss - King of the Streets', key: 9 });
  } else if (N % 10 === 0) {
    const B = BOSS_VARIANTS[N / 10 - 1];
    S = resolveSpec('boss', seed, it, Object.assign({}, B, { title: `Stage ${N}: Boss - ${B.name}` }));
  } else {
    const k = (N - 1) - Math.floor((N - 1) / 10);
    const name = `${ADJ[(N * 7 + 3) % 20]} ${NOUN[(N * 11 + Math.floor(N / 20) * 3 + 5) % 20]}`;
    S = resolveSpec(STYLE_ORDER[k % 10], seed, it, { title: `Stage ${N}: ${name}` }, Math.floor(k / 10));
  }
  return S;
}

function menuSpec(id) {
  switch (id) {
    case 'title':
      return resolveSpec('rock', 101, 0.6, {
        title: 'Hoodlum Fighter (Main Theme)', label: 'Heroic Arcade Rock', bpm: 148, key: 2, scale: 'minor', mel: 'scale',
        progA: '0 5 2 6', progB: '3 5 6 4M', chordLen: 2, lead: 'brass', melodyA: TITLE_RIFF, pad: 'saw', bassVoice: 'pick',
        bassA: 'R.R.R.R.R.R.O.R.', bassB: 'R.R.R.RRR.R.R.5.', gtrPat: 'X.x.x.x.X.x.x.x.', kit: 'rock', fill: 'tom',
        arp: { voice: 'pluck', rate: 1, pat: 'updown', oct: 12 }, introRest: false, density: 0.6, sendMul: 1.1,
      });
    case 'select':
      return resolveSpec('eurobeat', 202, 0.7, {
        title: 'Pick Your Hoodlum', label: 'Character Select (Eurobeat)', bpm: 158, key: 4, scale: 'minor',
        progA: '0 5 6 0', progB: '3 6 2 5', chordLen: 1, lead: 'supersaw', introRest: false,
      });
    case 'versus':
      return resolveSpec('industrial', 303, 0.8, {
        title: 'Face Off', label: 'Versus Tension', bpm: 124, key: 9, scale: 'phrygian', progA: '0 1', progB: '0 1 6 0',
        chordLen: 1, lead: null, form: 'loop16', pad: 'string', stab: null, kit: 'boss', bassVoice: 'reese',
        bassA: 'R-------R-------', bassB: 'R---R---R---R-5-',
        drums: { k: 'X.....X.X.......', s: '............X...', h: 'x.x.x.x.x.x.x.x.', q: 'T..T..T.T...T.T.' },
        arp: { voice: 'pluck', rate: 1, pat: 'pedal', oct: -12 },
      });
    case 'gameover':
      return resolveSpec('boombap', 404, 0.1, {
        title: 'Game Over', label: 'Game Over (Slow)', bpm: 72, key: 9, scale: 'minor', progA: '0 5 3 4m', progB: '5 3 0 0',
        chordLen: 2, lead: 'bell', density: 0.3, pad: 'string', form: 'loop16', stab: null, sev: false,
        bassA: 'R---------------', bassB: 'R-------5-------', introRest: false,
      });
    case 'ending':
      return resolveSpec('eurobeat', 505, 0.8, {
        title: 'Kings of the Block', label: 'Triumphant Ending', bpm: 132, key: 7, scale: 'major', progA: '0 4 5 3', progB: '5 3 0 4',
        chordLen: 1, lead: 'brass', pad: 'choir', kit: 'gated', bassVoice: 'pick', bassA: 'R.R.R.R.R.R.R.R.', bassB: 'R.R.R.R.R.O.R.O.',
        drums: { k: 'X.......X.X.....', s: '....X.......X...', h: 'x.x.x.x.x.x.x.x.' }, introRest: false, dblA2: true,
      });
    case 'hiscore':
      return resolveSpec('boombap', 606, 0.3, {
        title: 'Wall of Fame', label: 'Lo-fi Chill', bpm: 84, key: 5, scale: 'dorian', progA: '0 3', progB: '2 3 0 4', chordLen: 2,
        lead: 'rhodes', pad: 'string', form: 'loop16', density: 0.4, introRest: false,
      });
    case 'victory': return { title: 'Victory!', label: 'Victory Jingle', bpm: 150, jingle: 'victory' };
    case 'defeat': return { title: 'Defeat', label: 'Defeat Jingle', bpm: 96, jingle: 'defeat' };
  }
  return null;
}

function getSpec(id) {
  if (_specCache.has(id)) return _specCache.get(id);
  let S = null;
  if (id.startsWith('level:')) S = levelSpec(+id.slice(6));
  else S = menuSpec(id);
  _specCache.set(id, S);
  return S;
}

function normId(id) {
  if (typeof id !== 'string') return null;
  if (MENU_IDS.includes(id)) return id;
  const m = /^level:(\d+)$/.exec(id);
  if (m) { let n = +m[1]; if (n < 1) n = 1; n = ((n - 1) % 40) + 1; return 'level:' + n; }
  return null;
}

// ------------------------------------------------------------ song builder
function makePlan(form) {
  const P = [];
  const sec = (name, n, o, start = 0) => { for (let i = 0; i < n; i++) P.push(Object.assign({ sec: name, pb: start + i }, o)); };
  const full = { bass: 1, pad: 1, stab: 1, gtr: 1 };
  if (form === 'loop16') {
    sec('A1', 8, Object.assign({ prog: 'A', drums: 'light', lead: 'A', crash: 1 }, full));
    sec('B', 8, Object.assign({ prog: 'B', drums: 'full', lead: 'B', arp: 1, crash: 1, alt: 1 }, full));
    return P;
  }
  const boss = form === 'boss';
  sec('A1', 8, Object.assign({ prog: 'A', drums: boss ? 'full' : 'light', lead: 'A', crash: 1 }, full));
  sec('A2', 8, Object.assign({ prog: 'A', drums: 'full', lead: 'A2', arp: 1, crash: 1, alt: 1, dbl: boss ? 1 : 0 }, full));
  sec('B', 4, { prog: 'B', drums: boss ? 'half' : 'break', lead: 'B', bass: 'long', pad: 1, arp: 1, gtr: boss ? 1 : 0 });
  sec('B', 4, { prog: 'B', drums: 'build', lead: 'B', bass: 'build', pad: 1, arp: 1, gtr: 'build' }, 4);
  sec('DROP', 8, Object.assign({ prog: 'A', drums: 'full', lead: 'A2', dbl: 1, arp: 1, crash: 1, impact: 1, alt: 1 }, full));
  return P;
}

function genMotif(r, density) {
  const durs = density > 0.7 ? [1, 2, 2, 2, 3, 4] : density > 0.45 ? [2, 2, 3, 4, 4, 6] : [2, 4, 4, 6, 8];
  const notes = [];
  let s = r() < 0.3 ? 2 : 0, c = 0;
  while (s < 28) {
    let d = pick(r, durs);
    if (s + d > 30) d = 30 - s;
    if (d <= 0) break;
    notes.push({ s, d, c });
    s += d;
    if (r() < 0.2 && s < 26) s += pick(r, [1, 2, 2, 4]);
    let st = pick(r, [-2, -1, -1, -1, 0, 1, 1, 1, 2, 2, 3, -3]);
    if (c >= 4) st = -Math.abs(st) || -1;
    if (c <= -3) st = Math.abs(st) || 1;
    c += st;
  }
  return notes;
}

function buildSong(S) {
  if (S.jingle) return buildJingle(S.jingle);
  const r = mulberry32((S.seed ^ 0xa5a5a5) >>> 0);
  const sc = SCALES[S.scale];
  const ms = melodicScale(S.scale, S.mel);
  const L = ms.length;
  const key = S.key;
  const parseProg = (p) => p.split(' ').map((tok) => parseChord(S.sev && !/[d7]/.test(tok) ? tok + '7' : tok, sc));
  const progA = parseProg(S.progA), progB = parseProg(S.progB);
  const cl = S.chordLen;
  const chordP = (prog, s) => prog[Math.floor(s / (cl * 16)) % prog.length];
  const plan = makePlan(S.form);
  const nB = plan.length;
  const bars = [];
  for (let i = 0; i < nB; i++) bars.push(new Array(16).fill(null));
  const add = (b, s, ev) => {
    if (b < 0 || b >= nB || s < 0 || s >= 16) return;
    const k = Math.floor(s); ev.o = s - k;
    (bars[b][k] || (bars[b][k] = [])).push(ev);
  };
  const chordAt = (b, s) => { const pl = plan[b]; return chordP(pl.prog === 'B' ? progB : progA, pl.pb * 16 + s); };

  // ---- melody
  const leadBase = fold(60 + key, 58, 69) + (S.leadOct || 0);
  const pcOf = (i) => ms[((i % L) + L) % L];
  const midiOf = (i) => leadBase + pcOf(i) + 12 * Math.floor(i / L);
  const idxOfPc = (pc) => {
    let best = 0, bd = 99;
    for (let j = 0; j < L; j++) { const d = Math.min((ms[j] - pc + 12) % 12, (pc - ms[j] + 12) % 12); if (d < bd) { bd = d; best = j; } }
    return best;
  };
  const snap = (i, ch) => { for (const dj of [0, 1, -1, 2, -2, 3, -3]) if (ch.pcs.has(pcOf(i + dj) % 12)) return i + dj; return i; };
  const nearestPc = (i, pc, ch) => { for (let dj = 0; dj <= L; dj++) { if (pcOf(i + dj) === pc) return i + dj; if (pcOf(i - dj) === pc) return i - dj; } return snap(i, ch); };

  function realize(mot, prog, shift) {
    const out = [];
    for (let slot = 0; slot < 4; slot++) {
      const base = slot * 32;
      let notes = mot;
      if (slot === 3) {
        notes = mot.filter((n) => n.s < 14).map((n) => ({ s: n.s, d: Math.min(n.d, 16 - n.s), c: n.c }));
        notes.push({ s: 16, d: 10 + (r() < 0.5 ? 2 : 0), c: 0, cad: true });
      }
      const anchor = idxOfPc(chordP(prog, base).root) + shift;
      const tmp = [];
      notes.forEach((n, k) => {
        let i = anchor + n.c;
        if (slot === 1 && k >= notes.length - 2) i += k === notes.length - 1 ? 2 : 1;
        const ch = chordP(prog, base + n.s);
        if (n.cad) {
          const prev = tmp.length ? tmp[tmp.length - 1].i : anchor;
          i = nearestPc(prev, ch.pcs.has(0) ? 0 : ch.root, ch);
        } else if (n.s % 8 === 0 || n.d >= 4 || (n.s % 4 === 0 && r() < 0.6)) i = snap(i, ch);
        tmp.push({ s: base + n.s, d: n.d, i });
      });
      if (tmp.length) {
        const lo = Math.min(...tmp.map((x) => x.i)), hi = Math.max(...tmp.map((x) => x.i));
        const sh = hi > L + 5 ? -L : lo < -3 ? L : 0;
        for (const x of tmp) { x.i += sh; out.push(x); }
      }
    }
    return out;
  }
  function ornament(ph) {
    const out = [];
    for (const n of ph) {
      const h = n.d >> 1;
      if (n.d >= 4 && (n.s + h) % 4 !== 0 && r() < 0.35) {
        out.push({ s: n.s, d: h, i: n.i });
        out.push({ s: n.s + h, d: n.d - h, i: n.i + (r() < 0.5 ? 1 : -1) });
      } else out.push(n);
    }
    return out;
  }
  const phA = S.melodyA ? S.melodyA : realize(genMotif(r, S.density), progA, 0);
  const phA2 = S.melodyA ? phA : ornament(phA);
  const phB = realize(genMotif(r, clamp(S.density + (S.density > 0.6 ? -0.25 : 0.15), 0.2, 0.95)), progB, 2);
  const phr = { A: phA, A2: phA2, B: phB };
  const byBar = {};
  for (const k in phr) {
    byBar[k] = Array.from({ length: 8 }, () => []);
    for (const n of phr[k]) { const b = Math.floor(n.s / 16); if (b < 8) byBar[k][b].push(n); }
  }
  const leadGate = S.lead === 'chip' ? 0.8 : 0.92;
  // double an octave up unless the line is already high (then double below)
  const maxLead = Math.max(0, ...phA.concat(phB).map((n) => midiOf(n.i)));
  const dblInt = S.dblInt || (maxLead > 79 ? -12 : 12);

  // ---- drums
  const VEL = { X: 1, x: 0.75, g: 0.35, o: 0.6, O: 0.9 };
  const D1 = S.drums, D2 = S.drums2 || S.drums;
  const chip = S.kit === 'chip';
  function fillBar(b, from) {
    const n = 16 - from;
    for (let s = from; s < 16; s++) {
      const k = (s - from) / Math.max(1, n - 1);
      const sparse = from === 8 && s < 12 && s % 2 === 1;
      switch (S.fill) {
        case 'tom': if (!sparse) add(b, s, { i: 'tom', n: Math.min(2, Math.floor(k * 3)), v: 0.6 + 0.4 * k }); break;
        case 'chip': add(b, s, { i: 'snare', v: 0.4 + 0.6 * k, f: 0.6 + k }); break;
        case 'latin': add(b, s, { i: 'perc', n: 't', v: 0.5 + 0.5 * k, p: PERC_PAN.t }); break;
        case 'dnb':
          add(b, s, { i: 'snare', v: 0.3 + 0.7 * k });
          if (s % 2) add(b, s + 0.5, { i: 'snare', v: 0.25 + 0.5 * k });
          break;
        default: if (!sparse) add(b, s, { i: 'snare', v: 0.35 + 0.65 * k });
      }
    }
    add(b, from, { i: 'kick', v: 0.8 });
  }
  function snareEv(b, s, c) {
    if (c === 'X' || c === 'x' || c === 'g') add(b, s, { i: 'snare', v: VEL[c] });
    else if (c === 'c') add(b, s, { i: 'clap', v: 0.85 });
    else if (c === 'C') { add(b, s, { i: 'snare', v: 0.8 }); add(b, s, { i: 'clap', v: 0.7 }); }
    else if (c === 'r') add(b, s, { i: 'perc', n: 'r', v: 0.8, p: PERC_PAN.r });
  }
  function drumsBar(b, pl) {
    const mode = pl.drums;
    if (!mode) return;
    if (mode === 'build') {
      const k = pl.pb - 4;
      for (const s of [0, 4, 8, 12]) add(b, s, { i: 'kick', v: 0.85 });
      const iv = [8, 4, 2, 1][k] || 1;
      for (let s = 0; s < 16; s += iv) {
        if (k === 3 && s >= 14) break;
        add(b, s, { i: 'snare', v: 0.3 + 0.7 * ((k * 16 + s) / 64), f: chip ? 0.6 + (k * 16 + s) / 64 : 1 });
      }
      for (let s = 0; s < 16; s += 2) if (!(k === 3 && s >= 14)) add(b, s, { i: 'hat', v: 0.5, p: S.hatPan });
      if (k === 0) add(b, 0, { i: 'riser', d: 62, v: 0.8 });
      return;
    }
    const P = pl.alt && (pl.pb % 2 === 1 || pl.sec === 'DROP') ? D2 : D1;
    let fillFrom = 16;
    if (mode !== 'break') { if (pl.pb % 8 === 7) fillFrom = 8; else if (pl.pb % 4 === 3) fillFrom = 12; }
    const light = mode === 'light', half = mode === 'half', brk = mode === 'break';
    const kk = P.k || '', ss = P.s || '', hh = P.h || '';
    for (let s = 0; s < 16; s++) {
      const inFill = s >= fillFrom;
      const k = kk[s] || '.';
      if (!brk && !inFill && k !== '.' && !(light && k === 'g') && !(half && s >= 8)) add(b, s, { i: 'kick', v: VEL[k] || 0.8 });
      const sn = ss[s] || '.';
      if (half) { if (s === 8) add(b, s, { i: 'snare', v: 1 }); }
      else if (!brk && !inFill && sn !== '.' && !(light && sn === 'g')) snareEv(b, s, sn);
      const h = hh[s] || '.';
      if (h !== '.' && !(light && (s % 2 === 1 || h === 'g'))) {
        const open = (h === 'o' || h === 'O') && !light;
        add(b, s, { i: open ? 'ohat' : 'hat', v: VEL[h] || 0.6, p: clamp(S.hatPan + (s % 2 ? 0.1 : -0.1), -1, 1) });
      }
      for (const line of ['p', 'q']) {
        const pc = P[line] && P[line][s];
        if (pc && pc !== '.' && !(light && pl.pb < 4)) add(b, s, { i: 'perc', n: pc, v: 0.75, p: PERC_PAN[pc] || 0 });
      }
      if (pl.sec === 'DROP' && S.intensity > 0.45 && !chip && s % 2 === 1) add(b, s, { i: 'perc', n: 's', v: 0.35 + 0.3 * S.intensity, p: -S.hatPan });
    }
    if (fillFrom < 16) fillBar(b, fillFrom);
    if (pl.pb === 0 && pl.crash) add(b, 0, { i: 'crash', v: 0.9 });
    if (pl.pb === 0 && pl.impact && S.impact) add(b, 0, { i: 'impact', v: 1 });
  }

  // ---- bass
  function bassBar(b, pl) {
    let pat;
    if (pl.bass === 'long') pat = 'R-------R-------';
    else if (pl.bass === 'build') pat = 'R.R.R.R.R.R.R.R.';
    else pat = pl.pb % 2 === 1 && pl.alt ? S.bassB : S.bassA;
    for (let s = 0; s < 16; s++) {
      const c = pat[s];
      if (!c || c === '.' || c === '-') continue;
      if (pl.bass === 'build' && pl.pb === 7 && s >= 14) continue;
      let len = 1;
      while (s + len < 16 && pat[s + len] === '-') len++;
      const ch = chordAt(b, s);
      const root = fold(36 + key + ch.root, 31, 42);
      let n = root, v = 0.85;
      switch (c) {
        case 'O': n = root + 12; break;
        case '5': n = root + ch.fifth; break;
        case '3': n = root + ch.third; break;
        case '7': n = root + ch.sev; break;
        case 'x': v = 0.45; break;
        case 'A': {
          const nx = s < 8 && chordAt(b, 8) !== ch ? chordAt(b, 8) : chordAt(b + 1 < nB ? b + 1 : 0, 0);
          n = fold(36 + key + nx.root, 31, 42) - 1; v = 0.7; break;
        }
      }
      if (s % 4 === 0) v = Math.min(1, v + 0.1);
      add(b, s, { i: 'bass', n, d: len * 0.88, v });
    }
  }

  // ---- arp patterns
  const arpSeq = Array.from({ length: 16 }, () => Math.floor(r() * 6));
  const MONT = [0, -1, 2, 1, -1, 2, -1, 3, 0, -1, 2, 1, -1, 2, 3, -1];
  function arpIdx(pat, k, n) {
    switch (pat) {
      case 'updown': { const m = k % (4 * n - 2); return m < 2 * n ? m : 4 * n - 2 - m; }
      case 'rand': return arpSeq[k % 16] % (2 * n);
      case 'montuno': return MONT[k % 16];
      case 'pedal': return k % 2 === 0 ? 0 : 1 + ((k >> 1) % (n - 1 || 1));
      default: return k % (2 * n);
    }
  }
  const arpBase = fold(60 + key, 55, 66);
  const stabCache = new Map();
  let prevV = null, padRunEnd = -1;

  for (let b = 0; b < nB; b++) {
    const pl = plan[b];
    drumsBar(b, pl);
    if (pl.bass) bassBar(b, pl);

    // pad
    if (pl.pad && S.pad) {
      for (const h of [0, 8]) {
        const gs = b * 16 + h;
        const ch = chordAt(b, h);
        const prevCh = h === 8 ? chordAt(b, 0) : b > 0 ? chordAt(b - 1, 8) : null;
        const newSec = h === 0 && pl.pb === 0;
        if (ch !== prevCh || newSec || gs >= padRunEnd) {
          let len = 8;
          while (len < 32) {
            const ng = gs + len, nb = Math.floor(ng / 16), nh = ng % 16;
            if (nb >= nB || (nh === 0 && plan[nb].pb === 0) || chordAt(nb, nh) !== ch) break;
            len += 8;
          }
          prevV = voiceChord(ch, prevV, key);
          add(b, h, { i: 'pad', n: prevV, d: len, v: pl.drums === 'break' ? 0.9 : 0.75 });
          padRunEnd = gs + len;
        }
      }
    }

    // lead
    if (pl.lead && S.lead && !(S.introRest && pl.sec === 'A1' && pl.pb < 4)) {
      for (const n of byBar[pl.lead][pl.pb]) {
        const m = midiOf(n.i), s = n.s - pl.pb * 16;
        const v = s % 4 === 0 ? 0.9 : 0.75;
        add(b, s, { i: 'lead', n: m, d: n.d * leadGate, v });
        if (pl.dbl || (pl.sec === 'A2' && S.dblA2)) add(b, s, { i: 'lead2', n: m + dblInt, d: n.d * leadGate, v: v * 0.45 });
      }
    }

    // arp
    if (pl.arp && S.arp) {
      const A = S.arp;
      for (let s = 0; s < 16; s += A.rate) {
        if (pl.drums === 'build' && pl.pb === 7 && s >= 14) continue;
        const ch = chordAt(b, s);
        const tones = ch.tones.slice().sort((x, y) => x - y);
        const k = (pl.pb * 16 + s) / A.rate;
        const idx = arpIdx(A.pat, k, tones.length);
        if (idx < 0) continue;
        const n = arpBase + (A.oct || 0) + tones[idx % tones.length] + 12 * Math.floor(idx / tones.length);
        add(b, s, { i: 'arp', n, d: A.rate * 0.8, v: s % 4 === 0 ? 0.8 : 0.55, p: (k % 2 ? 0.3 : -0.3) });
      }
    }

    // stabs / skank / piano comping
    if (pl.stab && S.stab) {
      for (let s = 0; s < 16; s++) {
        if (S.stab.pat[s] !== 'x') continue;
        const ch = chordAt(b, s);
        let v = stabCache.get(ch);
        if (!v) { v = voiceChord(ch, null, key); stabCache.set(ch, v); }
        add(b, s, { i: 'stab', n: v, d: S.stab.len, v: s % 4 === 0 ? 0.8 : 0.65 });
      }
    }

    // guitar
    if (pl.gtr && S.gtrPat) {
      const pat = pl.gtr === 'build' ? 'x.x.x.x.x.x.x.x.' : S.gtrPat;
      for (let s = 0; s < 16; s++) {
        const c = pat[s];
        if (c !== 'X' && c !== 'x') continue;
        if (pl.gtr === 'build' && pl.pb === 7 && s >= 14) continue;
        let len = 1;
        while (s + len < 16 && pat[s + len] === '-') len++;
        const root = fold(40 + key + chordAt(b, s).root, 40, 51);
        const mute = c === 'x';
        add(b, s, { i: 'gtr', n: root, d: mute ? 0.9 : len * 0.95 + 0.5, v: mute ? 0.7 : 0.95, m: mute });
      }
    }
  }
  return compileSong(S, bars, true);
}

function compileSong(S, bars, loop) {
  const stepDur = 60 / S.bpm / 4;
  return {
    bpm: S.bpm, stepDur, swing: S.swing || 0, loop, bars, kit: KITS[S.kit] || KITS.rock,
    bassP: BASS[S.bassVoice] || BASS.sub, leadP: LEAD[S.lead] || LEAD.saw, arpP: S.arp ? LEAD[S.arp.voice] : null,
    padP: PAD[S.pad] || PAD.string, stabT: S.stab ? S.stab.voice : 'stab', duck: S.duck || 0,
    dlyTime: Math.min(1.5, (60 / S.bpm) * 0.75), fb: S.fb || 0.32, sendMul: S.sendMul || 1, dlyMul: S.dlyMul || 1,
    mix: S.mix || {}, level: 0.8,
  };
}

function buildJingle(kind) {
  const V = kind === 'victory';
  const bars = [];
  for (let i = 0; i < 3; i++) bars.push(new Array(16).fill(null));
  const ev = (s, e) => { const b = Math.floor(s / 16), k = s % 16; if (b < 3) (bars[b][k] || (bars[b][k] = [])).push(Object.assign({ o: 0 }, e)); };
  if (V) {
    for (const [s, d, n] of [[0, 2, 67], [2, 2, 72], [4, 2, 76], [6, 4, 79], [10, 1, 76], [11, 1, 79], [12, 2, 80], [14, 2, 82], [16, 14, 84]]) {
      ev(s, { i: 'lead', n, d, v: 0.9 }); ev(s, { i: 'lead2', n: n - 12, d, v: 0.45 });
    }
    for (const [s, d, n] of [[0, 12, [60, 64, 67]], [12, 2, [56, 60, 63]], [14, 2, [58, 62, 65]], [16, 16, [60, 64, 67, 72]]]) ev(s, { i: 'pad', n, d, v: 0.8 });
    for (const [s, d, n] of [[0, 4, 36], [4, 4, 31], [8, 4, 36], [12, 2, 32], [14, 2, 34], [16, 12, 36]]) ev(s, { i: 'bass', n, d, v: 0.9 });
    ev(0, { i: 'kick', v: 0.9 }); ev(0, { i: 'crash', v: 0.7 }); ev(4, { i: 'snare', v: 0.6 });
    for (let s = 8; s < 16; s++) ev(s, { i: 'snare', v: 0.35 + 0.08 * (s - 8) });
    ev(16, { i: 'kick', v: 1 }); ev(16, { i: 'crash', v: 1 }); ev(16, { i: 'impact', v: 0.6 });
    return compileSong({ bpm: 150, kit: 'rock', bassVoice: 'pick', lead: 'brass', pad: 'saw', mix: { pad: 1.4 } }, bars, false);
  }
  for (const [s, d, n] of [[0, 4, 76], [4, 4, 74], [8, 4, 72], [12, 4, 71], [16, 12, 69]]) ev(s, { i: 'lead', n, d, v: 0.8 });
  for (const [s, d, n] of [[0, 8, [57, 60, 64]], [8, 4, [53, 57, 60]], [12, 4, [52, 56, 59]], [16, 16, [57, 60, 64]]]) ev(s, { i: 'pad', n, d, v: 0.8 });
  for (const [s, d, n] of [[0, 8, 33], [8, 4, 29], [12, 4, 28], [16, 12, 33]]) ev(s, { i: 'bass', n, d, v: 0.8 });
  for (const s of [12, 13, 14, 15]) ev(s, { i: 'tom', n: 2, v: 0.3 + 0.1 * (s - 12) });
  ev(16, { i: 'kick', v: 0.6 }); ev(16, { i: 'crash', v: 0.4 });
  return compileSong({ bpm: 96, kit: 'dusty', bassVoice: 'sub', lead: 'melodica', pad: 'string', mix: { pad: 1.4 } }, bars, false);
}

// ------------------------------------------------------------ music voices
function synthVoice(A, out, t, f, dur, vel, P) {
  const c = A.ctx, nodes = [], srcs = [];
  const amp = c.createGain(); nodes.push(amp); amp.connect(out);
  let into = amp;
  if (P.cut) {
    const fl = c.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = P.q || 1;
    const base = Math.min(16000, P.cut * (0.75 + 0.5 * vel)), peak = Math.min(18000, base + (P.amt || 0) * vel);
    if (P.fa) {
      fl.frequency.setValueAtTime(base * 0.4, t);
      fl.frequency.linearRampToValueAtTime(peak, t + P.fa);
      fl.frequency.setTargetAtTime(base, t + P.fa, (P.fd || 0.2) / 3);
    } else {
      fl.frequency.setValueAtTime(peak, t);
      fl.frequency.setTargetAtTime(base, t, (P.fd || 0.1) / 3);
    }
    fl.connect(into); into = fl; nodes.push(fl);
  }
  if (P.drive) { const ws = c.createWaveShaper(); ws.curve = A.curve(P.drive); ws.connect(into); into = ws; nodes.push(ws); }
  let lg = null;
  if (P.vib) {
    const lfo = c.createOscillator(); lfo.frequency.value = 5.2 + rnd();
    lg = c.createGain(); lg.gain.setValueAtTime(0, t); lg.gain.linearRampToValueAtTime(P.vib, t + (P.vd || 0) + 0.25);
    lfo.connect(lg); srcs.push(lfo); nodes.push(lg);
  }
  const n = P.osc.length;
  for (let i = 0; i < n; i++) {
    const o = c.createOscillator(); setWave(A, o, P.osc[i]);
    o.frequency.value = f; o.detune.value = (P.det ? P.det[i] : 0) + (rnd() - 0.5) * 4;
    const m = P.mix ? P.mix[i] : 1;
    if (m !== 1) { const og = c.createGain(); og.gain.value = m; o.connect(og); og.connect(into); nodes.push(og); } else o.connect(into);
    if (lg) lg.connect(o.detune);
    srcs.push(o);
  }
  if (P.sub) {
    const o = c.createOscillator(); o.type = 'sine'; o.frequency.value = f;
    const og = c.createGain(); og.gain.value = P.sub; o.connect(og); og.connect(amp); srcs.push(o); nodes.push(og);
  }
  const end = env(amp.gain, t, (vel * (P.lvl || 0.5)) / Math.sqrt(n), P.a, P.d, P.s, dur, P.r);
  for (const s of srcs) { s.start(t); s.stop(end); }
  done(srcs[0], srcs.concat(nodes));
}

function fmVoice(A, out, t, f, dur, vel, P) {
  const c = A.ctx;
  const car = c.createOscillator(), mod = c.createOscillator(), mg = c.createGain(), amp = c.createGain();
  car.frequency.value = f; mod.frequency.value = f * P.ratio;
  mg.gain.setValueAtTime(f * P.idx * (0.6 + 0.6 * vel), t);
  mg.gain.setTargetAtTime(f * P.idx * 0.08, t, P.idxD / 3);
  mod.connect(mg); mg.connect(car.frequency); car.connect(amp); amp.connect(out);
  const end = env(amp.gain, t, vel * P.lvl, P.a, P.d, P.s, dur, P.r);
  car.start(t); mod.start(t); car.stop(end); mod.stop(end);
  done(car, [car, mod, mg, amp]);
}

function tonal(A, out, t, f, dur, vel, P) {
  if (!P) return;
  if (P.fm) fmVoice(A, out, t, f, dur, vel, P); else synthVoice(A, out, t, f, dur, vel, P);
}

function padVoice(A, out, t, notes, dur, vel, P) {
  const c = A.ctx, nodes = [], srcs = [];
  const amp = c.createGain(); amp.connect(out); nodes.push(amp);
  const fl = c.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = P.q;
  fl.frequency.setValueAtTime(P.cut * 0.5, t); fl.frequency.linearRampToValueAtTime(P.cut, t + P.a + 0.3);
  nodes.push(fl);
  if (P.formant) {
    for (const [fq, q, g] of [[650, 4, 1], [1100, 6, 0.55], [2800, 8, 0.3]]) {
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = fq; bp.Q.value = q;
      const bg = c.createGain(); bg.gain.value = g * 2.2;
      fl.connect(bp); bp.connect(bg); bg.connect(amp); nodes.push(bp, bg);
    }
    const body = c.createGain(); body.gain.value = 0.25; fl.connect(body); body.connect(amp); nodes.push(body);
  } else fl.connect(amp);
  let pl = fl, pr = fl;
  if (c.createStereoPanner) {
    pl = c.createStereoPanner(); pl.pan.value = -0.6; pl.connect(fl);
    pr = c.createStereoPanner(); pr.pan.value = 0.6; pr.connect(fl); nodes.push(pl, pr);
  }
  let lg = null;
  if (P.formant) {
    const lfo = c.createOscillator(); lfo.frequency.value = 4.8; lg = c.createGain(); lg.gain.value = 9;
    lfo.connect(lg); srcs.push(lfo); nodes.push(lg);
  }
  let k = 0;
  for (const m of notes) {
    for (const d of P.det) {
      const o = c.createOscillator(); setWave(A, o, P.wave); o.frequency.value = mtof(m); o.detune.value = d + (rnd() - 0.5) * 6;
      o.connect(k++ % 2 ? pr : pl); if (lg) lg.connect(o.detune); srcs.push(o);
    }
  }
  const end = env(amp.gain, t, (vel * P.lvl) / Math.sqrt(Math.max(1, k)), P.a, 0.5, 0.85, dur, P.r);
  for (const s of srcs) { s.start(t); s.stop(end); }
  done(srcs[0], srcs.concat(nodes));
}

function stabVoice(A, out, t, notes, dur, vel, type) {
  if (type === 'pno') { for (const m of notes) fmVoice(A, out, t, mtof(m), dur, vel * 0.55, LEAD.pno); return; }
  const P = STAB[type] || STAB.stab;
  const c = A.ctx, nodes = [], srcs = [];
  const amp = c.createGain(); amp.connect(out); nodes.push(amp);
  const fl = c.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = P.q;
  fl.frequency.setValueAtTime(P.cut + P.amt * vel, t); fl.frequency.setTargetAtTime(P.cut, t, P.fd / 3);
  let into = fl; fl.connect(amp); nodes.push(fl);
  if (P.hp) { const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = P.hp; hp.connect(fl); into = hp; nodes.push(hp); }
  for (const m of notes) for (const d of P.det) {
    const o = c.createOscillator(); setWave(A, o, P.osc); o.frequency.value = mtof(m); o.detune.value = d; o.connect(into); srcs.push(o);
  }
  const end = env(amp.gain, t, (vel * P.lvl) / Math.sqrt(srcs.length), P.a, P.d, P.s, dur, P.r);
  for (const s of srcs) { s.start(t); s.stop(end); }
  done(srcs[0], srcs.concat(nodes));
}

function gtrVoice(A, out, t, root, dur, vel, mute) {
  const c = A.ctx, nodes = [], srcs = [];
  // One distorted chain, widened with a short Haas delay (cheap "double tracking").
  const amp = c.createGain(); nodes.push(amp);
  const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 110;
  const ws = c.createWaveShaper(); ws.curve = A.curve(28);
  const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = mute ? 1300 : 3400; lp.Q.value = 0.8;
  hp.connect(ws); ws.connect(lp); lp.connect(amp); nodes.push(hp, ws, lp);
  if (c.createStereoPanner) {
    const pl = c.createStereoPanner(), pr = c.createStereoPanner(), dl = c.createDelay(0.05);
    pl.pan.value = -0.7; pr.pan.value = 0.7; dl.delayTime.value = 0.014;
    amp.connect(pl); amp.connect(dl); dl.connect(pr); pl.connect(out); pr.connect(out); nodes.push(pl, pr, dl);
  } else amp.connect(out);
  for (const [iv, gn] of [[0, 1], [7, 0.8], [12, 0.5]]) {
    const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = mtof(root + iv); o.detune.value = (rnd() - 0.5) * 10;
    const og = c.createGain(); og.gain.value = gn * 0.3; o.connect(og); og.connect(hp); srcs.push(o); nodes.push(og);
  }
  const end = env(amp.gain, t, vel * 0.22, 0.002, mute ? 0.1 : 0.4, mute ? 0.05 : 0.75, mute ? 0.08 : dur, mute ? 0.05 : 0.14);
  for (const s of srcs) { s.start(t); s.stop(end); }
  done(srcs[0], srcs.concat(nodes));
}

// ---------------------------------------------------------- generic one-shots
function sTone(A, out, t, o) {
  const c = A.ctx, osc = c.createOscillator(), g = c.createGain();
  const nodes = [osc, g];
  setWave(A, osc, o.w || 'sine');
  const a = o.a || 0.002, hold = o.hold || 0;
  pts(osc.frequency, t, o.f.map((x) => Math.max(20, x)), o.fdur || a + hold + o.dur);
  if (o.det) osc.detune.value = o.det;
  let head = osc;
  if (o.drive) { const ws = c.createWaveShaper(); ws.curve = A.curve(o.drive); head.connect(ws); head = ws; nodes.push(ws); }
  for (const [type, key] of [['lowpass', 'lp'], ['highpass', 'hp'], ['bandpass', 'bp']]) {
    if (!o[key]) continue;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.value = o[key]; f.Q.value = o.q || 0.8;
    head.connect(f); head = f; nodes.push(f);
  }
  head.connect(g); g.connect(out);
  const end = decayEnv(g.gain, t, o.v, a, o.dur, hold);
  osc.start(t); osc.stop(end); done(osc, nodes);
  return end;
}

function sNoise(A, out, t, o) {
  const c = A.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
  const nodes = [s, f, g];
  s.buffer = o.buf || A.noise; s.loop = true;
  const a = o.a || 0.002, hold = o.hold || 0;
  f.type = o.ft || 'bandpass'; f.Q.value = o.q || 0.7;
  pts(f.frequency, t, o.f, o.fdur || a + hold + o.dur);
  s.connect(f);
  let head = f;
  if (o.lp) { const l = c.createBiquadFilter(); l.type = 'lowpass'; l.frequency.value = o.lp; head.connect(l); head = l; nodes.push(l); }
  if (o.drive) { const ws = c.createWaveShaper(); ws.curve = A.curve(o.drive); head.connect(ws); head = ws; nodes.push(ws); }
  head.connect(g); g.connect(out);
  const end = decayEnv(g.gain, t, o.v, a, o.dur, hold);
  s.start(t, rnd() * 0.9); s.stop(end); done(s, nodes);
  return end;
}

function sRing(A, out, t, freqs, dur, v) {
  let end = t;
  freqs.forEach((f, i) => { end = Math.max(end, sTone(A, out, t, { f: [f], dur: dur * (1 - i * 0.12), v: v / (1 + i * 0.5), a: 0.001 })); });
  return end;
}

const VOW = { ah: [800, 1150, 2900], oh: [450, 800, 2830], uh: [600, 1040, 2250], eh: [530, 1840, 2480], ee: [290, 2250, 2900], oo: [330, 700, 2600] };
function sVoice(A, out, t, o) {
  const c = A.ctx, nodes = [], srcs = [];
  const total = o.dur;
  const src = c.createOscillator(); src.type = 'sawtooth'; pts(src.frequency, t, o.f, total);
  const lfo = c.createOscillator(); lfo.frequency.value = 5 + rnd() * 2.5;
  const lg = c.createGain(); lg.gain.value = o.f[0] * (0.012 + (o.vib || 0) * 0.008);
  lfo.connect(lg); lg.connect(src.frequency);
  const pre = c.createGain(); src.connect(pre);
  srcs.push(src, lfo); nodes.push(lg, pre);
  if (o.rasp) {
    const n = c.createBufferSource(); n.buffer = A.noise; n.loop = true;
    const nf = c.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 1600; nf.Q.value = 0.6;
    const ng = c.createGain(); ng.gain.value = o.rasp;
    n.connect(nf); nf.connect(ng); ng.connect(pre); srcs.push(n); nodes.push(nf, ng);
  }
  let mid = pre;
  if (o.drive) { const ws = c.createWaveShaper(); ws.curve = A.curve(o.drive); pre.connect(ws); mid = ws; nodes.push(ws); }
  const sum = c.createGain(); nodes.push(sum);
  const v0 = VOW[o.vow[0]], v1 = VOW[o.vow[1] || o.vow[0]];
  [1, 0.55, 0.3].forEach((gn, k) => {
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = [7, 9, 11][k];
    pts(bp.frequency, t, [v0[k], v1[k]], total);
    const g = c.createGain(); g.gain.value = gn * 3.5;
    mid.connect(bp); bp.connect(g); g.connect(sum); nodes.push(bp, g);
  });
  sum.connect(out);
  const end = decayEnv(sum.gain, t, o.v, 0.015, total * 0.65, total * 0.35);
  for (const s of srcs) { if (s.buffer) s.start(t, rnd()); else s.start(t); s.stop(end); }
  done(src, srcs.concat(nodes));
  return end;
}

// ------------------------------------------------------------ drum voices
function vKick(A, out, t, v, K) {
  const c = A.ctx, k = K.kick;
  const o = c.createOscillator(); o.type = K.chip ? 'triangle' : 'sine';
  const g = c.createGain(); const nodes = [o, g];
  o.frequency.setValueAtTime(k.f0, t); o.frequency.exponentialRampToValueAtTime(k.f1, t + k.pd);
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(Math.max(1e-3, v), t + 0.003); g.gain.exponentialRampToValueAtTime(1e-4, t + k.d);
  o.connect(g);
  if (k.drive) {
    const ws = c.createWaveShaper(); ws.curve = A.curve(k.drive); const cg = c.createGain(); cg.gain.value = 0.75;
    g.connect(ws); ws.connect(cg); cg.connect(out); nodes.push(ws, cg);
  } else g.connect(out);
  o.start(t); o.stop(t + k.d + 0.02); done(o, nodes);
  if (k.click) sNoise(A, out, t, { ft: 'highpass', f: [2500], dur: 0.012, v: v * k.click, a: 0.0005 });
}
function vSnare(A, out, t, v, K, f) {
  const s = K.snare;
  if (K.chip) {
    sNoise(A, out, t, { ft: 'lowpass', f: [7000 * (f || 1)], q: 0.5, dur: s.d, v: v * 0.55, buf: A.chipNoise });
    sTone(A, out, t, { w: 'square', f: [260 * (f || 1), 140], dur: 0.05, v: v * 0.12 });
    return;
  }
  sTone(A, out, t, { w: 'triangle', f: [s.tone * 1.25, s.tone], fdur: 0.03, dur: 0.09, v: v * s.tv });
  sNoise(A, out, t, { ft: 'highpass', f: [s.hp], lp: s.lp, dur: s.d, v: v * s.nv, drive: s.drive });
}
function vClap(A, out, t, v) {
  const c = A.ctx, n = c.createBufferSource(), bp = c.createBiquadFilter(), g = c.createGain();
  n.buffer = A.noise; n.loop = true; bp.type = 'bandpass'; bp.frequency.value = 1150; bp.Q.value = 1.4;
  const p = g.gain; p.setValueAtTime(0, t);
  for (let i = 0; i < 3; i++) { const tt = t + i * 0.011; p.setValueAtTime(v * 0.9, tt); p.exponentialRampToValueAtTime(v * 0.15 + 1e-4, tt + 0.009); }
  p.setValueAtTime(v * 0.8 + 1e-4, t + 0.033); p.exponentialRampToValueAtTime(1e-4, t + 0.2);
  n.connect(bp); bp.connect(g); g.connect(out);
  n.start(t, rnd()); n.stop(t + 0.22); done(n, [n, bp, g]);
}
function vHat(A, out, t, v, K, open) {
  const h = K.hat;
  if (K.chip) { sNoise(A, out, t, { ft: 'highpass', f: [6000], q: 0.5, dur: open ? h.od : h.d, v: v * 0.35, buf: A.chipNoise }); return; }
  sNoise(A, out, t, { ft: 'highpass', f: [h.hp], q: 0.9, lp: h.lp, dur: open ? h.od : h.d, v: v * 0.55, a: 0.001 });
}
function vTom(A, out, t, v, n, K) {
  const f = [210, 155, 110][n] * (K.tomMul || 1);
  sTone(A, out, t, { f: [f * 1.6, f], fdur: 0.06, dur: 0.32, v: v * 0.8 });
  sNoise(A, out, t, { ft: 'bandpass', f: [f * 4], q: 1, dur: 0.06, v: v * 0.15 });
}
function vCrash(A, out, t, v) {
  sNoise(A, out, t, { ft: 'highpass', f: [4200], q: 0.6, dur: 1.7, v: v * 0.3 });
  sNoise(A, out, t, { ft: 'bandpass', f: [7500, 5500], q: 1.5, dur: 1.0, v: v * 0.16 });
}
function vPerc(A, out, t, v, ch) {
  switch (ch) {
    case 'c': case 'C': {
      const f = ch === 'c' ? 196 : 294;
      sTone(A, out, t, { f: [f * 1.5, f], fdur: 0.02, dur: 0.2, v: v * 0.6 });
      sNoise(A, out, t, { ft: 'bandpass', f: [f * 6], q: 2, dur: 0.02, v: v * 0.2 });
      break;
    }
    case 'b': sTone(A, out, t, { w: 'square', f: [562], dur: 0.18, v: v * 0.12, bp: 2000, q: 1 }); sTone(A, out, t, { w: 'square', f: [845], dur: 0.18, v: v * 0.12, bp: 2000, q: 1 }); break;
    case 'w': sTone(A, out, t, { f: [2500], dur: 0.045, v: v * 0.35 }); break;
    case 't': sTone(A, out, t, { w: 'triangle', f: [560, 520], dur: 0.22, v: v * 0.35 }); sNoise(A, out, t, { ft: 'bandpass', f: [3500], q: 1.2, dur: 0.12, v: v * 0.25 }); break;
    case 's': sNoise(A, out, t, { ft: 'highpass', f: [6500], q: 0.6, dur: 0.05, a: 0.012, v: v * 0.25 }); break;
    case 'r': sTone(A, out, t, { w: 'triangle', f: [1700], dur: 0.03, v: v * 0.35 }); sNoise(A, out, t, { ft: 'highpass', f: [3000], dur: 0.025, v: v * 0.3 }); break;
    case 'k': vClap(A, out, t, v); break;
    case 'm':
      for (const f of [587, 845, 1243]) sTone(A, out, t, { w: 'square', f: [f], dur: 0.28, v: v * 0.06, drive: 4, bp: 2500, q: 0.7 });
      sNoise(A, out, t, { ft: 'bandpass', f: [4000], q: 3, dur: 0.2, v: v * 0.2 });
      break;
    case 'z': sTone(A, out, t, { w: 'square', f: [1600, 90], dur: 0.08, v: v * 0.15 }); break;
    case 'T': sTone(A, out, t, { f: [140, 70], fdur: 0.08, dur: 0.5, v: v * 0.9 }); sNoise(A, out, t, { ft: 'lowpass', f: [1200, 300], dur: 0.2, v: v * 0.35 }); break;
  }
}
function vRiser(A, out, t, dur, v) {
  sNoise(A, out, t, { ft: 'bandpass', f: [300, 1200, 7000], q: 3, a: dur, dur: 0.08, v: v * 0.6 });
  sTone(A, out, t, { w: 'sawtooth', f: [110, 880], a: dur, dur: 0.06, v: v * 0.06, lp: 3000 });
}
function vImpact(A, out, t, v) {
  sTone(A, out, t, { f: [90, 28], fdur: 0.9, dur: 1.4, v: v * 0.9 });
  sNoise(A, out, t, { ft: 'lowpass', f: [3000, 200], dur: 0.7, v: v * 0.4 });
}

// ------------------------------------------------------------------- SFX
// Each entry: [reverbSend, fn(A, out, t, intensity, pitch) -> duration seconds]
const SFX = {
  whiffLight: [0.05, (A, o, t, I, P) => { sNoise(A, o, t, { f: [700 * P, 3200 * P, 1400 * P], q: 1.3, a: 0.02, dur: 0.09 + 0.05 * I, v: 0.35 + 0.3 * I }); return 0.2; }],
  whiffHeavy: [0.08, (A, o, t, I, P) => {
    sNoise(A, o, t, { f: [350 * P, 1700 * P, 500 * P], q: 1.0, a: 0.05, dur: 0.2 + 0.1 * I, v: 0.5 + 0.3 * I });
    sTone(A, o, t, { f: [140 * P, 70 * P], a: 0.04, dur: 0.22, v: 0.15 * I });
    return 0.4;
  }],
  hitLight: [0.05, (A, o, t, I, P) => {
    sTone(A, o, t, { f: [260 * P, 110 * P], dur: 0.07 + 0.03 * I, v: 0.55 + 0.3 * I });
    sNoise(A, o, t, { ft: 'highpass', f: [2500 * P], dur: 0.045, v: 0.35 + 0.25 * I });
    sNoise(A, o, t, { f: [4000], q: 1, dur: 0.012, v: 0.5 });
    return 0.15;
  }],
  hitMedium: [0.08, (A, o, t, I, P) => {
    sTone(A, o, t, { f: [190 * P, 70 * P], dur: 0.12 + 0.04 * I, v: 0.7 + 0.25 * I });
    sNoise(A, o, t, { f: [1800 * P, 700 * P], q: 0.8, dur: 0.11, v: 0.45 + 0.25 * I, drive: 3 });
    sNoise(A, o, t, { ft: 'highpass', f: [3500], dur: 0.015, v: 0.55 });
    return 0.25;
  }],
  hitHeavy: [0.15, (A, o, t, I, P) => {
    sTone(A, o, t, { f: [150 * P, 40 * P], dur: 0.25 + 0.1 * I, v: 0.9 + 0.1 * I });
    sNoise(A, o, t, { ft: 'lowpass', f: [5000 * P, 400], dur: 0.2 + 0.08 * I, v: 0.6 + 0.2 * I });
    sNoise(A, o, t, { f: [900 * P], q: 2, dur: 0.08, v: 0.5, drive: 8 });
    sNoise(A, o, t, { ft: 'highpass', f: [3000], dur: 0.015, v: 0.6 });
    return 0.45;
  }],
  hitCritical: [0.3, (A, o, t, I, P) => {
    SFX.hitHeavy[1](A, o, t, 1, P);
    sRing(A, o, t, [1250 * P, 1870 * P, 2950 * P, 4400 * P], 0.6 + 0.3 * I, 0.22);
    sTone(A, o, t + 0.07, { f: [90 * P, 32], dur: 0.45, v: 0.8 });
    sNoise(A, o, t + 0.02, { ft: 'highpass', f: [6000, 9000], dur: 0.3, v: 0.25 });
    return 1.0;
  }],
  block: [0.06, (A, o, t, I, P) => {
    sTone(A, o, t, { w: 'triangle', f: [420 * P, 300 * P], dur: 0.05, v: 0.45 + 0.2 * I });
    sNoise(A, o, t, { f: [2600 * P], q: 6, dur: 0.07, v: 0.6 + 0.2 * I });
    sRing(A, o, t, [1650 * P, 2480 * P], 0.12, 0.15);
    return 0.2;
  }],
  parry: [0.35, (A, o, t, I, P) => {
    sRing(A, o, t, [1800 * P, 2700 * P, 4100 * P, 5600 * P], 0.5 + 0.3 * I, 0.32);
    sTone(A, o, t, { f: [900 * P, 2400 * P], dur: 0.15, v: 0.18 });
    sNoise(A, o, t, { ft: 'highpass', f: [7000], dur: 0.08, v: 0.3 });
    return 0.9;
  }],
  fireball: [0.2, (A, o, t, I, P) => {
    sNoise(A, o, t, { f: [300 * P, 1500 * P, 600 * P], q: 1.5, a: 0.05, dur: 0.45 + 0.15 * I, v: 0.5 + 0.2 * I });
    sTone(A, o, t, { w: 'sawtooth', f: [180 * P, 420 * P], a: 0.04, dur: 0.4, v: 0.18 + 0.1 * I, lp: 1200 });
    sTone(A, o, t, { f: [90 * P, 140 * P], a: 0.02, dur: 0.4, v: 0.3 });
    sNoise(A, o, t + 0.05, { ft: 'lowpass', f: [2500], dur: 0.35, v: 0.15, drive: 6 });
    return 0.7;
  }],
  fireballHit: [0.3, (A, o, t, I, P) => {
    sNoise(A, o, t, { ft: 'lowpass', f: [6000 * P, 250], q: 0.8, dur: 0.5 + 0.2 * I, v: 0.8 + 0.2 * I });
    sTone(A, o, t, { f: [110 * P, 32], dur: 0.5, v: 0.9 });
    sNoise(A, o, t, { f: [3000, 1200], q: 2, dur: 0.25, v: 0.35, drive: 5 });
    return 0.9;
  }],
  fireballClash: [0.4, (A, o, t, I, P) => {
    SFX.fireballHit[1](A, o, t, I, P);
    SFX.fireballHit[1](A, o, t + 0.05, I * 0.7, P * 1.2);
    sTone(A, o, t, { w: 'square', f: [1800 * P, 200], dur: 0.2, v: 0.12, lp: 5000 });
    sRing(A, o, t, [700 * P, 1130 * P, 1690 * P], 0.5, 0.2);
    return 1.1;
  }],
  jump: [0.02, (A, o, t, I, P) => {
    sTone(A, o, t, { f: [220 * P, 520 * P], a: 0.005, dur: 0.1, v: 0.3 + 0.1 * I });
    sNoise(A, o, t, { f: [1200, 2500], q: 1, dur: 0.06, v: 0.2 });
    return 0.15;
  }],
  land: [0.02, (A, o, t, I, P) => {
    sTone(A, o, t, { f: [110 * P, 48 * P], dur: 0.09, v: 0.5 + 0.2 * I });
    sNoise(A, o, t, { ft: 'lowpass', f: [900, 300], dur: 0.07, v: 0.35 });
    return 0.12;
  }],
  dash: [0.03, (A, o, t, I, P) => {
    sNoise(A, o, t, { f: [2600 * P, 500 * P], q: 1.4, a: 0.01, dur: 0.16, v: 0.45 + 0.2 * I });
    sTone(A, o, t, { f: [160 * P, 80 * P], dur: 0.1, v: 0.18 });
    sNoise(A, o, t, { ft: 'highpass', f: [3000], dur: 0.04, v: 0.18 });
    return 0.2;
  }],
  throw: [0.12, (A, o, t, I, P) => {
    sNoise(A, o, t, { f: [900 * P], q: 2, dur: 0.08, v: 0.35 });
    sNoise(A, o, t + 0.08, { f: [400 * P, 1800 * P, 500 * P], q: 1, a: 0.04, dur: 0.2, v: 0.45 });
    sTone(A, o, t + 0.3, { f: [130 * P, 40], dur: 0.3, v: 0.9 + 0.1 * I });
    sNoise(A, o, t + 0.3, { ft: 'lowpass', f: [3000, 200], dur: 0.25, v: 0.6 });
    return 0.75;
  }],
  throwWhiff: [0.05, (A, o, t, I, P) => {
    sNoise(A, o, t, { f: [900 * P], q: 2, dur: 0.06, v: 0.3 });
    sNoise(A, o, t + 0.05, { f: [500 * P, 2200 * P, 700 * P], q: 1.2, a: 0.03, dur: 0.18, v: 0.4 });
    return 0.35;
  }],
  grunt: [0.06, (A, o, t, I, P) => sVoice(A, o, t, { f: [125 * P, 95 * P], dur: 0.16 + 0.06 * I, vow: ['uh', 'uh'], v: 0.45 + 0.25 * I, rasp: 0.3, drive: 2 }) - t],
  hurt: [0.08, (A, o, t, I, P) => sVoice(A, o, t, { f: [190 * P, 210 * P, 140 * P], dur: 0.28 + 0.06 * I, vow: ['ah', 'eh'], v: 0.45 + 0.25 * I, rasp: 0.25, vib: 1 }) - t],
  ko: [0.35, (A, o, t, I, P) => sVoice(A, o, t, { f: [230 * P, 250 * P, 85 * P], dur: 0.95 + 0.3 * I, vow: ['ah', 'oh'], v: 0.55 + 0.2 * I, rasp: 0.4, vib: 6, drive: 1.5 }) - t + 0.5],
  superFlash: [0.4, (A, o, t, I, P) => {
    sNoise(A, o, t, { ft: 'highpass', f: [1500, 9000], q: 0.7, a: 0.35, dur: 0.1, v: 0.45 });
    sRing(A, o, t + 0.35, [2093 * P, 3136 * P, 4186 * P], 0.8, 0.2);
    sTone(A, o, t, { f: [60, 120], a: 0.3, dur: 0.25, v: 0.3 });
    return 1.2;
  }],
  super: [0.45, (A, o, t, I, P) => {
    sTone(A, o, t, { f: [120 * P, 30], dur: 1.0, v: 1 });
    sNoise(A, o, t, { ft: 'lowpass', f: [8000, 300], dur: 0.9, v: 0.6 });
    for (const f of [110, 165, 220, 330]) sTone(A, o, t, { w: 'sawtooth', f: [f * P], dur: 0.9, v: 0.1 + 0.05 * I, drive: 6, lp: 2400 });
    sRing(A, o, t + 0.05, [1568 * P, 2349 * P, 3136 * P], 1.0, 0.12);
    return 1.5;
  }],
  specialStart: [0.15, (A, o, t, I, P) => {
    [660, 880, 1320].forEach((f, i) => sTone(A, o, t + i * 0.04, { w: 'square', f: [f * P], dur: 0.06, v: 0.18, lp: 4000 }));
    sNoise(A, o, t, { ft: 'highpass', f: [5000, 9000], dur: 0.12, v: 0.15 });
    return 0.3;
  }],
  comboStep: [0.08, (A, o, t, I, P) => {
    const f = 880 * P;
    sTone(A, o, t, { w: 'triangle', f: [f, f * 1.02], dur: 0.09, v: 0.35 });
    sTone(A, o, t, { f: [2 * f], dur: 0.05, v: 0.12 });
    sNoise(A, o, t, { ft: 'highpass', f: [5000], dur: 0.01, v: 0.25 });
    return 0.15;
  }],
  perfect: [0.4, (A, o, t, I, P) => {
    [1047, 1319, 1568, 2093].forEach((f, i) => sTone(A, o, t + i * 0.07, { w: 'triangle', f: [f * P], dur: 0.3, v: 0.28 }));
    sRing(A, o, t + 0.28, [4186 * P, 5274 * P, 6272 * P], 0.9, 0.12);
    return 1.3;
  }],
  levelUp: [0.35, (A, o, t, I, P) => {
    [523, 659, 784, 1047, 1319, 1568, 2093].forEach((f, i) => sTone(A, o, t + i * 0.05, { w: 'pulse', f: [f * P], dur: 0.12, v: 0.16 }));
    sRing(A, o, t + 0.35, [1047 * P, 1319 * P, 1568 * P, 2093 * P], 0.9, 0.18);
    return 1.4;
  }],
  xpTick: [0, (A, o, t, I, P) => { sTone(A, o, t, { f: [1800 * P, 2200 * P], dur: 0.035, v: 0.13 }); return 0.06; }],
  menuMove: [0, (A, o, t, I, P) => { sTone(A, o, t, { w: 'pulse', f: [990 * P], dur: 0.04, v: 0.12, lp: 3000 }); return 0.06; }],
  menuSelect: [0.05, (A, o, t, I, P) => {
    sTone(A, o, t, { w: 'pulse', f: [660 * P], dur: 0.06, v: 0.16, lp: 4000 });
    sTone(A, o, t + 0.06, { w: 'pulse', f: [990 * P], dur: 0.12, v: 0.16, lp: 4000 });
    return 0.25;
  }],
  menuBack: [0.03, (A, o, t, I, P) => {
    sTone(A, o, t, { w: 'pulse', f: [660 * P], dur: 0.06, v: 0.14, lp: 3000 });
    sTone(A, o, t + 0.06, { w: 'pulse', f: [440 * P], dur: 0.1, v: 0.14, lp: 3000 });
    return 0.2;
  }],
  menuError: [0, (A, o, t, I, P) => {
    sTone(A, o, t, { w: 'square', f: [140 * P], dur: 0.09, v: 0.16, lp: 1200 });
    sTone(A, o, t + 0.12, { w: 'square', f: [140 * P], dur: 0.12, v: 0.16, lp: 1200 });
    return 0.3;
  }],
  coin: [0.08, (A, o, t, I, P) => {
    sTone(A, o, t, { w: 'pulse', f: [988 * P], dur: 0.06, v: 0.18 });
    sTone(A, o, t + 0.06, { w: 'pulse', f: [1319 * P], hold: 0.08, dur: 0.3, v: 0.18 });
    return 0.5;
  }],
  countdown: [0.1, (A, o, t, I, P) => {
    sTone(A, o, t, { w: 'square', f: [880 * P], hold: 0.08, dur: 0.12, v: 0.2, lp: 3500 });
    sTone(A, o, t, { f: [1760 * P], dur: 0.1, v: 0.08 });
    return 0.3;
  }],
  roundBell: [0.3, (A, o, t, I, P) => {
    const n = I > 0.7 ? 3 : 2;
    for (let i = 0; i < n; i++) {
      const tt = t + i * 0.22;
      [620, 1710, 3350, 5530].forEach((f, k) => sTone(A, o, tt, { f: [f * P], dur: [1.6, 1.0, 0.6, 0.4][k], v: [0.3, 0.15, 0.08, 0.05][k], a: 0.001 }));
      sNoise(A, o, tt, { ft: 'highpass', f: [4000], dur: 0.02, v: 0.3 });
    }
    return 2.2;
  }],
  fight: [0.35, (A, o, t, I, P) => {
    sTone(A, o, t, { f: [100 * P, 35], dur: 0.7, v: 1 });
    sNoise(A, o, t, { ft: 'lowpass', f: [6000, 400], dur: 0.5, v: 0.55 });
    for (const f of [110, 220, 330, 440]) sTone(A, o, t, { w: 'sawtooth', f: [f * P], hold: 0.15, dur: 0.5, v: 0.08, drive: 4, lp: 2800 });
    sNoise(A, o, t, { ft: 'highpass', f: [5000], dur: 1.2, v: 0.25 });
    return 1.4;
  }],
  timeUp: [0.15, (A, o, t, I, P) => {
    sTone(A, o, t, { w: 'sawtooth', f: [220 * P, 200 * P], hold: 0.5, dur: 0.25, v: 0.18, lp: 1800 });
    sTone(A, o, t, { w: 'square', f: [233 * P, 210 * P], hold: 0.5, dur: 0.25, v: 0.12, lp: 1800 });
    return 0.9;
  }],
  crowdCheer: [0.4, (A, o, t, I, P) => {
    const c = A.ctx, dur = 1.6 + 1.4 * I;
    for (const [f, q, v] of [[450, 1.2, 0.45], [1000, 1.6, 0.35], [2300, 2, 0.2]]) {
      const n = c.createBufferSource(); n.buffer = A.noise; n.loop = true;
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f * P; bp.Q.value = q;
      const am = c.createGain(); am.gain.value = 0.7;
      const lfo = c.createOscillator(); lfo.frequency.value = 4 + rnd() * 5;
      const lg = c.createGain(); lg.gain.value = 0.3;
      const g = c.createGain();
      lfo.connect(lg); lg.connect(am.gain);
      n.connect(bp); bp.connect(am); am.connect(g); g.connect(o);
      const vv = v * (0.5 + 0.6 * I);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vv, t + 0.35);
      g.gain.setValueAtTime(vv, t + dur * 0.55); g.gain.exponentialRampToValueAtTime(1e-4, t + dur);
      n.start(t, rnd()); lfo.start(t); n.stop(t + dur + 0.02); lfo.stop(t + dur + 0.02);
      done(n, [n, bp, am, lfo, lg, g]);
    }
    const nV = 4 + Math.round(6 * I);
    for (let i = 0; i < nV; i++) {
      const tt = t + rnd() * dur * 0.6, f0 = 180 + rnd() * 180;
      sVoice(A, o, tt, { f: [f0, f0 * (1.1 + rnd() * 0.4)], dur: 0.25 + rnd() * 0.3, vow: [pickM(['ah', 'eh', 'oh']), pickM(['ah', 'ee'])], v: 0.05 + 0.04 * I, rasp: 0.15 });
    }
    for (let i = 0; i < 1 + Math.round(2 * I); i++) {
      const tt = t + 0.2 + rnd() * dur * 0.5, f0 = 1800 + rnd() * 900;
      sTone(A, o, tt, { f: [f0, f0 * 1.25, f0 * 1.1], dur: 0.35, v: 0.05, a: 0.04 });
    }
    return dur + 0.3;
  }],
  bodyFall: [0.12, (A, o, t, I, P) => {
    sTone(A, o, t, { f: [95 * P, 40], dur: 0.25, v: 0.85 });
    sNoise(A, o, t, { ft: 'lowpass', f: [1200, 200], dur: 0.2, v: 0.45 });
    sTone(A, o, t + 0.16, { f: [80 * P, 40], dur: 0.15, v: 0.45 });
    sNoise(A, o, t + 0.05, { f: [2500], q: 0.8, a: 0.05, dur: 0.3, v: 0.1 });
    return 0.6;
  }],
  chargeReady: [0.25, (A, o, t, I, P) => {
    sTone(A, o, t, { f: [1200 * P, 1800 * P], dur: 0.15, v: 0.18 });
    sRing(A, o, t + 0.1, [2400 * P, 3600 * P], 0.5, 0.15);
    return 0.7;
  }],
  stun: [0.15, (A, o, t, I, P) => {
    for (let i = 0; i < 3; i++) sTone(A, o, t + i * 0.15, { f: [2600 * P, 3400 * P, 2600 * P], dur: 0.09, v: 0.1 });
    sTone(A, o, t, { w: 'triangle', f: [500 * P, 700 * P, 450 * P, 650 * P, 500 * P], dur: 0.6, v: 0.1 });
    return 0.8;
  }],
  rage: [0.25, (A, o, t, I, P) => {
    sVoice(A, o, t, { f: [70 * P, 95 * P], dur: 0.8, vow: ['oh', 'ah'], v: 0.5 + 0.2 * I, rasp: 0.8, drive: 4 });
    sNoise(A, o, t, { f: [400, 900], q: 1, a: 0.2, dur: 0.6, v: 0.3 });
    sTone(A, o, t, { f: [45 * P, 60 * P], a: 0.1, dur: 0.7, v: 0.35 });
    return 1.0;
  }],
};

// Loudness trims so quiet (band-passed / UI) sounds sit level with the hits.
const SFX_TRIM = {
  whiffLight: 2.6, whiffHeavy: 1.8, hitLight: 1.4, hitMedium: 1.4, hitHeavy: 1.5, block: 2.4, jump: 2, land: 2, dash: 2.3,
  throwWhiff: 2.2, specialStart: 1.8, comboStep: 2.3, xpTick: 2.5, menuMove: 3.5, menuSelect: 2, menuBack: 2, menuError: 1.8,
  coin: 1.6, countdown: 1.7, stun: 2.2, chargeReady: 1.6, parry: 1.3, perfect: 1.3,
};

export const SFX_NAMES = Object.keys(SFX);

// ---------------------------------------------------------------- engine
export class GameAudio {
  constructor() {
    this.ctx = null;
    this._offline = false;
    this._vol = { master: 0.8, music: 0.7, sfx: 0.9 };
    this._musicOn = true;
    this._sfxOn = true;
    this._current = null;
    this._tracks = [];
    this._songs = new Map();
    this._timer = null;
    this._unlocked = false;
    this._visBound = false;
  }

  unlock() {
    try {
      if (!AudioCtor) return;
      if (!this.ctx) {
        let ctx;
        try { ctx = new AudioCtor({ latencyHint: 'interactive' }); } catch (e) { ctx = new AudioCtor(); }
        this._attach(ctx, false);
        this._timer = setInterval(() => this._tick(), TICK_MS);
        this._bindVisibility();
      }
      this._unlocked = true;
      const hidden = typeof document !== 'undefined' && document.hidden;
      if (this.ctx.state === 'suspended' && !hidden) { const p = this.ctx.resume(); if (p && p.catch) p.catch(() => {}); }
      if (this._current && !this._tracks.some((t) => t.id === this._current && !t.stopping)) this._startTrack(this._current);
    } catch (e) { /* audio unavailable */ }
  }

  setVolumes(v = {}) {
    try {
      for (const k of ['master', 'music', 'sfx']) if (v && v[k] != null && isFinite(+v[k])) this._vol[k] = clamp(+v[k], 0, 1);
      this._applyVol();
    } catch (e) { /* ignore */ }
  }
  setMusicEnabled(on) { this._musicOn = !!on; try { this._applyVol(); } catch (e) { /* ignore */ } }
  setSfxEnabled(on) { this._sfxOn = !!on; try { this._applyVol(); } catch (e) { /* ignore */ } }
  get musicTrack() { return this._current; }

  playMusic(trackId) {
    try {
      const id = normId(trackId);
      if (!id || id === this._current) return;
      this._current = id;
      if (this.ctx) this._startTrack(id);
    } catch (e) { /* ignore */ }
  }

  stopMusic(fadeSec = 0.8) {
    try {
      this._current = null;
      if (!this.ctx) return;
      for (const t of this._tracks) if (!t.stopping) this._fadeOut(t, Math.max(0.01, +fadeSec || 0.01));
    } catch (e) { /* ignore */ }
  }

  sfx(name, opts = {}) {
    try {
      if (!this.ctx || !this._sfxOn) return;
      const def = SFX[name];
      if (!def) return;
      opts = opts || {};
      const ctx = this.ctx, t = ctx.currentTime + 0.005;
      const I = clamp(opts.intensity == null ? 0.6 : +opts.intensity || 0, 0, 1);
      const P = clamp(opts.pitch == null ? 1 : +opts.pitch || 1, 0.25, 4) * (1 + (rnd() - 0.5) * 0.06);
      const out = ctx.createGain(); out.gain.value = (0.55 + 0.6 * I) * (SFX_TRIM[name] || 1);
      let pan = null, rs = null;
      if (ctx.createStereoPanner) {
        pan = ctx.createStereoPanner(); pan.pan.value = clamp(+opts.pan || 0, -1, 1);
        out.connect(pan); pan.connect(this.sfxBus);
      } else out.connect(this.sfxBus);
      if (def[0] > 0) { rs = ctx.createGain(); rs.gain.value = def[0] * (0.6 + 0.8 * I); out.connect(rs); rs.connect(this.sfxRev); }
      const dur = def[1](this, out, t, I, P) || 1;
      if (!this._offline) {
        setTimeout(() => { for (const n of [out, pan, rs]) if (n) { try { n.disconnect(); } catch (e) { /* ignore */ } } }, (dur + 0.6) * 1000);
      }
    } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------ internals
  _attach(ctx, offline) {
    this.ctx = ctx;
    this._offline = offline;
    this._curves = new Map();
    this.noise = makeNoise(ctx);
    this.chipNoise = makeChipNoise(ctx);
    this.waves = { pulse: makePulse(ctx, 0.25), pulse8: makePulse(ctx, 0.125), organ: makeOrgan(ctx) };
    const g = (v) => { const n = ctx.createGain(); n.gain.value = v; return n; };
    this.master = g(this._vol.master * this._vol.master);
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 8; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.2;
    const clip = ctx.createWaveShaper(); clip.curve = softClipCurve();
    const out = g(0.95);
    this.master.connect(comp); comp.connect(clip); clip.connect(out); out.connect(ctx.destination);
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = makeImpulse(ctx, 2.6, 2.8);
    const ret = g(0.7); this.reverb.connect(ret); ret.connect(this.master);
    this.musicBus = g(0); this.musicBus.connect(this.master);
    this.musicRev = g(0); this.musicRev.connect(this.reverb);
    this.sfxBus = g(0); this.sfxBus.connect(this.master);
    this.sfxRev = g(0); this.sfxRev.connect(this.reverb);
    const m = this._musicOn ? this._vol.music * this._vol.music : 0, s = this._sfxOn ? this._vol.sfx * this._vol.sfx : 0;
    this.musicBus.gain.value = m; this.musicRev.gain.value = m; this.sfxBus.gain.value = s; this.sfxRev.gain.value = s;
  }

  _applyVol() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const set = (n, x) => { n.gain.cancelScheduledValues(now); n.gain.setTargetAtTime(x, now, 0.05); };
    set(this.master, this._vol.master * this._vol.master); // perceptual (squared) taper
    const m = this._musicOn ? this._vol.music * this._vol.music : 0;
    const s = this._sfxOn ? this._vol.sfx * this._vol.sfx : 0;
    set(this.musicBus, m); set(this.musicRev, m); set(this.sfxBus, s); set(this.sfxRev, s);
  }

  _bindVisibility() {
    if (this._visBound || typeof document === 'undefined' || !document.addEventListener) return;
    this._visBound = true;
    document.addEventListener('visibilitychange', () => {
      try {
        if (!this.ctx) return;
        if (document.hidden) { const p = this.ctx.suspend(); if (p && p.catch) p.catch(() => {}); }
        else if (this._unlocked) { const p = this.ctx.resume(); if (p && p.catch) p.catch(() => {}); }
      } catch (e) { /* ignore */ }
    });
  }

  curve(k) {
    k = Math.round(k * 10) / 10;
    let c = this._curves.get(k);
    if (!c) {
      const n = 1024; c = new Float32Array(n);
      for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = ((1 + k) * x) / (1 + k * Math.abs(x)); }
      this._curves.set(k, c);
    }
    return c;
  }

  _song(id) {
    let s = this._songs.get(id);
    if (!s) { const S = getSpec(id); if (!S) return null; s = buildSong(S); this._songs.set(id, s); }
    return s;
  }

  _startTrack(id) {
    const ctx = this.ctx, song = this._song(id);
    if (!song) return;
    const now = ctx.currentTime;
    const live = this._tracks.some((t) => !t.stopping);
    const fadeIn = live ? XFADE : 0.03;
    for (const t of this._tracks) if (!t.stopping) this._fadeOut(t, XFADE);
    const g = (v) => { const n = ctx.createGain(); n.gain.value = v; return n; };
    const tr = { id, song, bar: 0, step: 0, nextTime: now + 0.06, ch: {}, nodes: [], stopping: false, done: false };
    tr.out = g(0); tr.out.connect(this.musicBus);
    tr.rev = g(0); tr.rev.connect(this.musicRev);
    tr.out.gain.setValueAtTime(0, now); tr.out.gain.linearRampToValueAtTime(song.level, now + fadeIn);
    tr.rev.gain.setValueAtTime(0, now); tr.rev.gain.linearRampToValueAtTime(1, now + fadeIn);
    // tempo-synced feedback delay (returns through the track fader)
    tr.dly = g(1);
    const dl = ctx.createDelay(2); dl.delayTime.value = song.dlyTime;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 300;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600;
    const fb = g(song.fb), dOut = g(0.6);
    let dDest = tr.out;
    if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = 0.25; p.connect(tr.out); dDest = p; tr.nodes.push(p); }
    tr.dly.connect(dl); dl.connect(hp); hp.connect(lp); lp.connect(fb); fb.connect(dl); lp.connect(dOut); dOut.connect(dDest);
    tr.nodes.push(tr.out, tr.rev, tr.dly, dl, hp, lp, fb, dOut);
    this._tracks.push(tr);
    this._pumpTrack(tr, now + LOOKAHEAD);
  }

  _fadeOut(tr, sec) {
    const now = this.ctx.currentTime;
    for (const p of [tr.out.gain, tr.rev.gain]) {
      const v = p.value;
      p.cancelScheduledValues(now); p.setValueAtTime(v, now); p.linearRampToValueAtTime(0, now + sec);
    }
    tr.stopping = true;
    tr.stopAt = now + sec;
    if (!this._offline) setTimeout(() => this._dispose(tr), (sec + 3) * 1000);
  }

  _dispose(tr) {
    tr.done = true;
    for (const n of tr.nodes) { try { n.disconnect(); } catch (e) { /* ignore */ } }
    for (const k in tr.ch) {
      const c = tr.ch[k];
      for (const n of [c.inp, c.duck].concat(c.sends, Array.from(c.pans.values()))) if (n) { try { n.disconnect(); } catch (e) { /* ignore */ } }
    }
    const i = this._tracks.indexOf(tr);
    if (i >= 0) this._tracks.splice(i, 1);
  }

  _tick() {
    try {
      const ctx = this.ctx;
      if (!ctx || ctx.state !== 'running') return;
      const horizon = ctx.currentTime + LOOKAHEAD;
      for (const tr of this._tracks.slice()) this._pumpTrack(tr, horizon);
    } catch (e) { /* keep ticking */ }
  }

  _pumpTrack(tr, horizon) {
    if (tr.done) return;
    const now = this.ctx.currentTime;
    if (tr.nextTime < now - 0.2) tr.nextTime = now + 0.03; // fell behind (throttled timer): skip ahead
    const song = tr.song, sd = song.stepDur;
    while (tr.nextTime < horizon) {
      if (tr.stopping && tr.nextTime > tr.stopAt) { tr.done = true; return; }
      if (tr.bar >= song.bars.length) {
        if (song.loop) tr.bar = 0; else { tr.done = true; return; }
      }
      const bucket = song.bars[tr.bar][tr.step];
      if (bucket && this._musicOn) {
        const base = tr.nextTime + (tr.step & 1 ? song.swing * sd : 0);
        for (const e of bucket) {
          if (this._mute && this._mute.has(e.i)) continue;
          try { this._ev(tr, e, base + e.o * sd); } catch (err) { /* skip bad event */ }
        }
      }
      tr.nextTime += sd;
      if (++tr.step >= 16) { tr.step = 0; tr.bar++; }
    }
  }

  _ch(tr, name, pan = 0) {
    let c = tr.ch[name];
    if (!c) {
      const ctx = this.ctx, cfg = CH[name], S = tr.song;
      const inp = ctx.createGain(); inp.gain.value = cfg.g * (S.mix[name] == null ? 1 : S.mix[name]);
      let last = inp, duck = null;
      const sends = [];
      if (cfg.duck) { duck = ctx.createGain(); inp.connect(duck); last = duck; }
      last.connect(tr.out);
      if (cfg.rev) { const s = ctx.createGain(); s.gain.value = cfg.rev * S.sendMul; last.connect(s); s.connect(tr.rev); sends.push(s); }
      if (cfg.dly) { const s = ctx.createGain(); s.gain.value = cfg.dly * S.dlyMul; last.connect(s); s.connect(tr.dly); sends.push(s); }
      c = tr.ch[name] = { inp, duck, sends, pans: new Map() };
    }
    if (!pan || !this.ctx.createStereoPanner) return c.inp;
    const key = Math.round(clamp(pan, -1, 1) * 20) / 20;
    let p = c.pans.get(key);
    if (!p) { p = this.ctx.createStereoPanner(); p.pan.value = key; p.connect(c.inp); c.pans.set(key, p); }
    return p;
  }

  _duck(tr, t, amt) {
    for (const name of ['pad', 'arp', 'stab']) {
      const c = tr.ch[name];
      if (!c || !c.duck) continue;
      const g = c.duck.gain;
      g.cancelScheduledValues(t);
      g.setTargetAtTime(1 - amt, t, 0.004);
      g.setTargetAtTime(1, t + 0.05, 0.07);
    }
  }

  _ev(tr, e, t) {
    const S = tr.song, sd = S.stepDur;
    switch (e.i) {
      case 'kick': vKick(this, this._ch(tr, 'drums'), t, e.v, S.kit); if (S.duck) this._duck(tr, t, S.duck); break;
      case 'snare': vSnare(this, this._ch(tr, 'drums'), t, e.v, S.kit, e.f); break;
      case 'clap': vClap(this, this._ch(tr, 'drums', -0.08), t, e.v); break;
      case 'hat': case 'ohat': vHat(this, this._ch(tr, 'hats', e.p || 0), t, e.v, S.kit, e.i === 'ohat'); break;
      case 'tom': vTom(this, this._ch(tr, 'drums', [0.35, 0, -0.35][e.n] || 0), t, e.v, e.n, S.kit); break;
      case 'crash': vCrash(this, this._ch(tr, 'hats', -0.3), t, e.v); break;
      case 'perc': vPerc(this, this._ch(tr, 'perc', e.p || 0), t, e.v, e.n); break;
      case 'bass': tonal(this, this._ch(tr, 'bass'), t, mtof(e.n), e.d * sd, e.v, S.bassP); break;
      case 'lead': tonal(this, this._ch(tr, 'lead'), t, mtof(e.n), e.d * sd, e.v, S.leadP); break;
      case 'lead2': tonal(this, this._ch(tr, 'lead', 0.25), t, mtof(e.n), e.d * sd, e.v, S.leadP); break;
      case 'arp': tonal(this, this._ch(tr, 'arp', e.p || 0), t, mtof(e.n), e.d * sd, e.v, S.arpP); break;
      case 'pad': padVoice(this, this._ch(tr, 'pad'), t, e.n, e.d * sd, e.v, S.padP); break;
      case 'stab': stabVoice(this, this._ch(tr, 'stab'), t, e.n, e.d * sd, e.v, S.stabT); break;
      case 'gtr': gtrVoice(this, this._ch(tr, 'gtr'), t, e.n, e.d * sd, e.v, e.m); break;
      case 'riser': vRiser(this, this._ch(tr, 'fx'), t, e.d * sd, e.v); break;
      case 'impact': vImpact(this, this._ch(tr, 'fx'), t, e.v); vCrash(this, this._ch(tr, 'hats', 0.3), t, e.v); break;
    }
  }
}

// ---------------------------------------------------------------- helpers
export function trackInfo(trackId) {
  const id = normId(trackId);
  if (!id) return { title: String(trackId), bpm: 0, style: '' };
  const S = getSpec(id);
  return { title: S.title, bpm: S.bpm, style: S.label };
}

function pickVoice(ss) {
  const vs = (ss.getVoices && ss.getVoices()) || [];
  const en = vs.filter((v) => /^en/i.test(v.lang || ''));
  if (!en.length) return null;
  const pref = [/daniel/i, /google uk english male/i, /\bmale\b/i, /david/i, /george/i, /fred/i, /alex/i, /mark/i, /guy/i];
  for (const re of pref) { const f = en.find((v) => re.test(v.name)); if (f) return f; }
  return en.find((v) => /en-(GB|US)/i.test(v.lang)) || en[0];
}

export function announce(text, { enabled = true, rate = 1, pitch = 0.6 } = {}) {
  try {
    if (!enabled || !text) return;
    const ss = G.speechSynthesis, U = G.SpeechSynthesisUtterance;
    if (!ss || !U) return;
    ss.cancel();
    const u = new U(String(text));
    const v = pickVoice(ss);
    if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-US';
    u.rate = clamp((+rate || 1) * 0.9, 0.1, 4);
    u.pitch = clamp(+pitch, 0, 2);
    u.volume = 1;
    ss.speak(u);
  } catch (e) { /* speech unavailable */ }
}

// Test hook: render a track ('level:7') or a sound effect ('sfx:hitHeavy') offline.
// `mute` optionally lists event types to skip (e.g. ['gtr','pad']) for profiling.
export function _renderOffline(trackId, seconds = 4, sampleRate = 44100, mute = null) {
  const OAC = G.OfflineAudioContext || G.webkitOfflineAudioContext;
  if (!OAC) return Promise.resolve(null);
  const ctx = new OAC(2, Math.ceil(sampleRate * seconds), sampleRate);
  const ga = new GameAudio();
  ga._attach(ctx, true);
  ga._unlocked = true;
  if (mute) ga._mute = new Set(mute);
  if (String(trackId).startsWith('sfx:')) ga.sfx(String(trackId).slice(4), { intensity: 1 });
  else {
    // Schedule in 0.25 s chunks (like the live lookahead) so only nearby notes exist at once.
    ga.playMusic(trackId);
    const step = 0.25;
    const pump = (T) => { for (const tr of ga._tracks.slice()) ga._pumpTrack(tr, T + step + 0.05); };
    pump(0);
    for (let T = step; T < seconds - 0.01; T += step) ctx.suspend(T).then(() => { pump(T); ctx.resume(); });
  }
  return ctx.startRendering();
}
