// Small shared helpers: math, seeded random numbers and colours.

import { lang } from './i18n.js';

export const TAU = Math.PI * 2;
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const sign = (v) => (v < 0 ? -1 : v > 0 ? 1 : 0);
export const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
export const easeOut = (t) => 1 - (1 - t) * (1 - t);
export const easeIn = (t) => t * t;
export const easeOutBack = (t) => {
  const c1 = 1.70158, c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};

/** mulberry32: small, fast, deterministic PRNG. */
export function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- colours -----------------------------------------------------------------

const cache = new Map();
/** Parse "#rgb", "#rrggbb" into [r,g,b] (0..255). */
export function rgb(hex) {
  let c = cache.get(hex);
  if (c) return c;
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  const n = parseInt(h, 16);
  c = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  cache.set(hex, c);
  return c;
}

/** Mix two [r,g,b] colours. */
export function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Multiply brightness (k < 1 darker, > 1 lighter toward white). */
export function shade(c, k) {
  if (k <= 1) return [c[0] * k, c[1] * k, c[2] * k];
  const t = Math.min(1, k - 1);
  return mix(c, [255, 255, 255], t);
}

export function css(c, a = 1) {
  const r = c[0] | 0, g = c[1] | 0, b = c[2] | 0;
  return a >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${a.toFixed(3)})`;
}

export function hsl(h, s, l, a = 1) {
  return `hsla(${h},${s}%,${l}%,${a})`;
}

/** Hue rotate an [r,g,b] colour by deg (used for alternate costumes). */
export function hueRotate(c, deg) {
  const a = (deg * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const m = [
    0.213 + cos * 0.787 - sin * 0.213, 0.715 - cos * 0.715 - sin * 0.715, 0.072 - cos * 0.072 + sin * 0.928,
    0.213 - cos * 0.213 + sin * 0.143, 0.715 + cos * 0.285 + sin * 0.14, 0.072 - cos * 0.072 - sin * 0.283,
    0.213 - cos * 0.213 - sin * 0.787, 0.715 - cos * 0.715 + sin * 0.715, 0.072 + cos * 0.928 + sin * 0.072,
  ];
  return [
    clamp(c[0] * m[0] + c[1] * m[1] + c[2] * m[2], 0, 255),
    clamp(c[0] * m[3] + c[1] * m[4] + c[2] * m[5], 0, 255),
    clamp(c[0] * m[6] + c[1] * m[7] + c[2] * m[8], 0, 255),
  ];
}

export function $(sel, root = document) { return root.querySelector(sel); }
export function $$(sel, root = document) { return Array.from(root.querySelectorAll(sel)); }

/**
 * Create an element: el('div.cls#id', {attr}, ...children). An attribute
 * given as a function is read again by relabel(), after a language change.
 */
export function el(spec, attrs, ...kids) {
  const m = /^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i.exec(spec) || [];
  const node = document.createElement(m[1] || 'div');
  (m[2] || '').replace(/([.#])([\w-]+)/g, (_, k, v) => {
    if (k === '.') node.classList.add(v); else node.id = v;
    return '';
  });
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (typeof v === 'function') { (node.liveAttrs ||= []).push([k, v]); showLive(node); }
      else if (k === 'text') node.textContent = v;
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else node.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const k of kids.flat()) {
    if (k === null || k === undefined || k === false) continue;
    node.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return node;
}

function showLive(node) {
  for (const [k, fn] of node.liveAttrs || []) if (k === 'text') node.textContent = fn(); else node.setAttribute(k, fn());
}

/** Show the live texts of an element and everything in it again. */
export function relabel(root) {
  showLive(root);
  for (const n of $$('*', root)) showLive(n);
}

export function fmtInt(n) {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, lang() === 'sv' ? '\u00a0' : ',');
}

/** A number with decimals as written in the current language. */
export function fmtDec(s) { return lang() === 'sv' ? String(s).replace('.', ',') : String(s); }
