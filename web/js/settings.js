// Player settings, kept in localStorage. Server defaults (from /api/config)
// are applied first, then whatever the player changed.

import { DEFAULT_KEYS } from './input.js';

const KEY = 'hoodlum.settings.v1';

export const THEMES = {
  neon: { name: 'Neon Nights', accent: '#ff3fa4', accent2: '#29c4ff', bg: '#0b0716', panel: 'rgba(20,10,40,0.82)', text: '#ffffff' },
  classic: { name: 'Arcade Classic', accent: '#ffd23f', accent2: '#ff4040', bg: '#0a0a14', panel: 'rgba(10,10,30,0.85)', text: '#ffffff' },
  sunset: { name: 'Sunset Strip', accent: '#ff8a3c', accent2: '#ffd23f', bg: '#1a0a14', panel: 'rgba(40,12,24,0.84)', text: '#fff4e8' },
  toxic: { name: 'Toxic Sewer', accent: '#7cff5f', accent2: '#c0ff3f', bg: '#05120a', panel: 'rgba(6,26,14,0.85)', text: '#eaffea' },
  ice: { name: 'Cold Steel', accent: '#7fe8ff', accent2: '#c8d8ff', bg: '#060c16', panel: 'rgba(10,20,36,0.85)', text: '#eef6ff' },
  blood: { name: 'Blood Moon', accent: '#ff3040', accent2: '#ffb0b0', bg: '#120406', panel: 'rgba(30,6,10,0.86)', text: '#fff0f0' },
  mono: { name: 'Film Noir', accent: '#f0f0f0', accent2: '#a0a0a0', bg: '#080808', panel: 'rgba(20,20,20,0.86)', text: '#ffffff' },
};

export const DIFFICULTIES = [
  { id: 'supereasy', name: 'Super Easy', desc: 'Lenient inputs, weak opponents, unlimited continues.' },
  { id: 'easy', name: 'Easy', desc: 'For learning the moves.' },
  { id: 'normal', name: 'Normal', desc: 'The way the street intended.' },
  { id: 'hard', name: 'Hard', desc: 'Opponents block, punish and combo.' },
  { id: 'superhard', name: 'Super Hard', desc: 'Fast reactions, two continues.' },
  { id: 'insane', name: 'Insane', desc: 'They read your inputs. No continues.' },
];

export function defaults(server = {}) {
  return {
    difficulty: server.defaultDifficulty || 'normal',
    roundsToWin: server.roundsToWin || 2,
    roundTime: server.roundTime ?? 99,
    music: server.music !== false,
    sfx: true,
    announcer: server.announcer !== false,
    volMaster: 0.8, volMusic: 0.6, volSfx: 0.85,
    theme: server.theme && THEMES[server.theme] ? server.theme : 'neon',
    accent: '',
    hudScale: 1,
    graphics: server.graphics === '2d' ? '2d' : '3d', // 3d | 2d fighters
    quality: 'auto', // auto | high | medium | low
    effects: 1, // particle amount 0.3..1
    shake: true,
    assist: server.defaultDifficulty === 'supereasy' ? 2 : 0, // input leniency 0..2
    touch: server.touchControls || 'auto',
    touchSize: 1,
    inputDisplay: false,
    hitboxes: false,
    keys: structuredClone(DEFAULT_KEYS),
    name: '',
    fps: false,
  };
}

export function load(server) {
  const d = defaults(server);
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    const out = { ...d, ...s };
    out.keys = { p1: { ...d.keys.p1, ...(s.keys && s.keys.p1) }, p2: { ...d.keys.p2, ...(s.keys && s.keys.p2) } };
    if (!THEMES[out.theme]) out.theme = d.theme;
    if (out.graphics !== '2d' && out.graphics !== '3d') out.graphics = d.graphics;
    return out;
  } catch { return d; }
}

export function save(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode */ }
}

/** Apply a theme to the page (CSS custom properties). */
export function applyTheme(s) {
  const t = THEMES[s.theme] || THEMES.neon;
  const r = document.documentElement.style;
  r.setProperty('--accent', s.accent || t.accent);
  r.setProperty('--accent2', t.accent2);
  r.setProperty('--bg', t.bg);
  r.setProperty('--panel', t.panel);
  r.setProperty('--text', t.text);
  r.setProperty('--hud-scale', String(s.hudScale || 1));
  r.setProperty('--touch-scale', String(s.touchSize || 1));
  document.documentElement.dataset.theme = s.theme;
}
