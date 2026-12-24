// Visual effects: hit sparks, dust, smoke, explosions, projectiles, the
// combo counter, announcer texts and the super-move flash. All particles
// live in world space (same transform as the fighters) except the texts,
// which are drawn in screen space by drawOverlay().

import { rgb, css, shade, mix, clamp, TAU, lerp, easeOutBack } from './util.js';
import { FLOOR } from './engine.js';
import { t as tr } from './i18n.js';

const MAX = 700;

export class Effects {
  constructor() {
    this.parts = [];
    this.rings = [];
    this.texts = [];
    this.combo = [null, null];
    this.announce = null;
    this.superFlash = null;
    this.flash = 0;
    this.shake = 0;
    this.whips = [];
    this.excite = 0;
    this.quality = 1;
    this.t = 0;
  }
  clear() { this.parts = []; this.rings = []; this.texts = []; this.combo = [null, null]; this.announce = null; this.superFlash = null; this.whips = []; }

  add(p) { if (this.parts.length < MAX * this.quality) this.parts.push(p); }

  /** Turn one engine event into effects. */
  event(e) {
    switch (e.t) {
      case 'hit': this.spark(e); break;
      case 'dust': this.dust(e.x, e.dir, e.big); break;
      case 'smoke': this.smoke(e.x, e.y, 14, '#b8b0c8'); break;
      case 'burst': this.burst(e); break;
      case 'shake': this.shake = Math.max(this.shake, e.amt); break;
      case 'combo': this.combo[e.side] = { n: e.n, t: 0 }; break;
      case 'text': this.texts.push({ text: e.text, side: e.side, color: e.color || '#fff', t: 0, big: e.big }); break;
      case 'specialName': this.texts.push({ text: e.name, side: e.side, color: '#ffffff', t: 0, small: true }); break;
      case 'announce': this.announce = { text: e.text, p: e.p, t: 0, big: e.big }; break;
      case 'superFlash': this.superFlash = { side: e.side, name: e.name, t: 0 }; this.flash = 0.6; break;
      case 'ko': this.flash = 1; this.koBurst(e.x, e.y); break;
      case 'excite': this.excite = Math.min(1, this.excite + e.v * 0.35); break;
      case 'whip': this.whips.push({ x1: e.x1, x2: e.x2, t: 0 }); break;
    }
  }

  spark(e) {
    const col = rgb(e.blocked ? '#8fd8ff' : (e.style === 'super' || e.style === 'special' || e.style === 'projectile' || e.style === 'electric' ? e.color : '#ffe08a'));
    const n = Math.round((e.blocked ? 8 : 10 + e.power * 18) * this.quality);
    const big = e.power >= 0.8;
    // streaks
    for (let i = 0; i < n; i++) {
      const a = (e.dir > 0 ? 0 : Math.PI) + (Math.random() - 0.5) * (e.blocked ? 2.6 : 3.4);
      const sp = 4 + Math.random() * (6 + e.power * 10);
      this.add({ k: 'streak', x: e.x, y: e.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 10 + Math.random() * 10, t: 0, col, w: 2 + e.power * 3 });
    }
    // core flash + ring
    this.add({ k: 'flash', x: e.x, y: e.y, r: 20 + e.power * 50, life: 7, t: 0, col, blocked: e.blocked });
    this.rings.push({ x: e.x, y: e.y, r: 8, vr: 5 + e.power * 7, life: 12, t: 0, col, w: 3 + e.power * 4 });
    if (e.blocked) {
      this.add({ k: 'shield', x: e.x, y: e.y, r: 30 + e.power * 30, life: 10, t: 0, col, dir: e.dir });
    } else if (big) {
      // star burst
      this.add({ k: 'star', x: e.x, y: e.y, r: 40 + e.power * 60, life: 10, t: 0, col, rot: Math.random() * TAU });
      for (let i = 0; i < 6 * this.quality; i++) {
        this.add({ k: 'chunk', x: e.x, y: e.y, vx: (Math.random() - 0.5) * 10 + e.dir * 3, vy: -Math.random() * 8 - 2, life: 30, t: 0, col: rgb('#ffffff'), r: 2 + Math.random() * 3, g: 0.45 });
      }
    }
    if (e.style === 'electric') {
      for (let i = 0; i < 4; i++) this.add({ k: 'bolt', x: e.x, y: e.y, a: Math.random() * TAU, len: 60 + Math.random() * 60, life: 8, t: 0, col });
    }
    if (e.counter) this.add({ k: 'flash', x: e.x, y: e.y, r: 120, life: 10, t: 0, col: rgb('#ff4040') });
  }

  dust(x, dir, big) {
    const n = (big ? 14 : 6) * this.quality;
    for (let i = 0; i < n; i++) {
      this.add({ k: 'dust', x: x + (Math.random() - 0.5) * 30, y: FLOOR - 4, vx: (dir || (Math.random() - 0.5) * 2) * (1 + Math.random() * 2) + (Math.random() - 0.5) * 2,
        vy: -Math.random() * (big ? 3 : 1.5), r: 8 + Math.random() * (big ? 22 : 12), life: 26 + Math.random() * 20, t: 0 });
    }
  }

  smoke(x, y, n, color) {
    const col = rgb(color);
    for (let i = 0; i < n * this.quality; i++) {
      this.add({ k: 'smoke', x: x + (Math.random() - 0.5) * 60, y: y + (Math.random() - 0.5) * 120, vx: (Math.random() - 0.5) * 2, vy: -Math.random() * 1.5,
        r: 16 + Math.random() * 26, life: 30 + Math.random() * 25, t: 0, col });
    }
  }

  burst(e) {
    const col = rgb(e.color || '#ffaa33');
    if (e.style === 'explosion' || e.big) {
      this.add({ k: 'flash', x: e.x, y: e.y, r: 160, life: 12, t: 0, col: rgb('#ffcc66') });
      for (let i = 0; i < 26 * this.quality; i++) {
        const a = Math.random() * TAU, sp = 2 + Math.random() * 9;
        this.add({ k: 'fire', x: e.x, y: e.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 2, r: 10 + Math.random() * 20, life: 22 + Math.random() * 18, t: 0 });
      }
      this.smoke(e.x, e.y - 30, 10, '#3a3a3a');
      this.rings.push({ x: e.x, y: e.y, r: 20, vr: 12, life: 16, t: 0, col: rgb('#ffe0a0'), w: 8 });
      return;
    }
    if (e.style === 'paint') {
      for (let i = 0; i < 20; i++) {
        const a = Math.random() * TAU, sp = 2 + Math.random() * 8;
        this.add({ k: 'chunk', x: e.x, y: e.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 3, life: 40, t: 0, col: rgb(PAINT[i % PAINT.length]), r: 3 + Math.random() * 6, g: 0.4 });
      }
      return;
    }
    if (e.style === 'smoke') { this.smoke(e.x, e.y, 16, '#9a9aa8'); return; }
    for (let i = 0; i < 16 * this.quality; i++) {
      const a = Math.random() * TAU, sp = 2 + Math.random() * 7;
      this.add({ k: 'streak', x: e.x, y: e.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 14 + Math.random() * 8, t: 0, col, w: 3 });
    }
    this.rings.push({ x: e.x, y: e.y, r: 10, vr: 8, life: 14, t: 0, col, w: 6 });
  }

  koBurst(x, y) {
    for (let i = 0; i < 40 * this.quality; i++) {
      const a = Math.random() * TAU, sp = 3 + Math.random() * 16;
      this.add({ k: 'streak', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 24 + Math.random() * 14, t: 0, col: rgb('#ffffff'), w: 4 });
    }
    this.rings.push({ x, y, r: 20, vr: 18, life: 22, t: 0, col: rgb('#ffffff'), w: 10 });
  }

  /** Advance by one simulation frame. */
  update(dt = 1) {
    this.t += dt;
    for (const p of this.parts) {
      p.t += dt;
      if (p.vx !== undefined) { p.x += p.vx * dt; p.y += p.vy * dt; }
      if (p.g) p.vy += p.g * dt;
      if (p.k === 'dust' || p.k === 'smoke') { p.vx *= 0.94; p.vy *= 0.96; p.r += 0.4 * dt; }
      if (p.k === 'fire') { p.vx *= 0.93; p.vy = p.vy * 0.93 - 0.12; }
      if (p.k === 'streak') { p.vx *= 0.86; p.vy *= 0.86; }
      if (p.k === 'chunk' && p.y > FLOOR) { p.y = FLOOR; p.vy *= -0.3; p.vx *= 0.6; }
    }
    this.parts = this.parts.filter((p) => p.t < p.life);
    for (const r of this.rings) { r.t += dt; r.r += r.vr * dt; r.vr *= 0.9; }
    this.rings = this.rings.filter((r) => r.t < r.life);
    for (const t of this.texts) t.t += dt;
    this.texts = this.texts.filter((t) => t.t < (t.small ? 70 : 60));
    for (let i = 0; i < 2; i++) if (this.combo[i]) { this.combo[i].t += dt; if (this.combo[i].t > 90) this.combo[i] = null; }
    if (this.announce) { this.announce.t += dt; if (this.announce.t > 80) this.announce = null; }
    if (this.superFlash) { this.superFlash.t += dt; if (this.superFlash.t > 60) this.superFlash = null; }
    for (const w of this.whips) w.t += dt;
    this.whips = this.whips.filter((w) => w.t < 12);
    this.flash = Math.max(0, this.flash - 0.06 * dt);
    this.shake = Math.max(0, this.shake * Math.pow(0.86, dt) - 0.05 * dt);
    this.excite = Math.max(0, this.excite - 0.004 * dt);
  }

  /** World-space particles (call inside the camera transform). */
  drawWorld(ctx) {
    ctx.save();
    // soft particles first (normal blending)
    for (const p of this.parts) {
      const u = p.t / p.life;
      if (p.k === 'dust') {
        ctx.globalAlpha = (1 - u) * 0.35;
        ctx.fillStyle = '#d8ccb8';
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
      } else if (p.k === 'smoke') {
        ctx.globalAlpha = (1 - u) * 0.55;
        ctx.fillStyle = css(p.col);
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
      } else if (p.k === 'chunk') {
        ctx.globalAlpha = 1 - u;
        ctx.fillStyle = css(p.col);
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
      }
    }
    ctx.globalCompositeOperation = 'lighter';
    for (const p of this.parts) {
      const u = p.t / p.life;
      switch (p.k) {
        case 'streak': {
          ctx.globalAlpha = 1 - u;
          ctx.strokeStyle = css(mix(p.col, [255, 255, 255], 0.5 * (1 - u)));
          ctx.lineWidth = p.w * (1 - u * 0.7);
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 2.6, p.y - p.vy * 2.6); ctx.stroke();
          break;
        }
        case 'flash': {
          const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * (0.6 + u * 0.8));
          g.addColorStop(0, `rgba(255,255,255,${(1 - u).toFixed(3)})`);
          g.addColorStop(0.35, css(p.col, (1 - u) * 0.8));
          g.addColorStop(1, css(p.col, 0));
          ctx.globalAlpha = 1;
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (0.6 + u * 0.8), 0, TAU); ctx.fill();
          break;
        }
        case 'star': {
          ctx.globalAlpha = 1 - u;
          ctx.fillStyle = css(mix(p.col, [255, 255, 255], 0.4));
          ctx.beginPath();
          const spikes = 8, R = p.r * (0.7 + u * 0.6), r0 = R * 0.22;
          for (let i = 0; i <= spikes * 2; i++) {
            const a = p.rot + (i / (spikes * 2)) * TAU;
            const rr = i % 2 ? r0 : R * (i % 4 === 0 ? 1 : 0.65);
            ctx.lineTo(p.x + Math.cos(a) * rr, p.y + Math.sin(a) * rr);
          }
          ctx.fill();
          break;
        }
        case 'shield': {
          ctx.globalAlpha = (1 - u) * 0.9;
          ctx.strokeStyle = css(p.col);
          ctx.lineWidth = 4;
          ctx.beginPath();
          for (let i = 0; i < 6; i++) {
            const a = -Math.PI / 2 + i * TAU / 6;
            ctx.lineTo(p.x + Math.cos(a) * p.r * 0.6 * (1 + u * 0.4), p.y + Math.sin(a) * p.r * (1 + u * 0.4));
          }
          ctx.closePath(); ctx.stroke();
          ctx.fillStyle = css(p.col, 0.25 * (1 - u)); ctx.fill();
          break;
        }
        case 'bolt': {
          ctx.globalAlpha = 1 - u;
          ctx.strokeStyle = css(mix(p.col, [255, 255, 255], 0.6));
          ctx.lineWidth = 2.5;
          ctx.beginPath(); ctx.moveTo(p.x, p.y);
          let x = p.x, y = p.y;
          for (let i = 1; i <= 6; i++) {
            x = p.x + Math.cos(p.a) * p.len * i / 6 + (Math.random() - 0.5) * 18;
            y = p.y + Math.sin(p.a) * p.len * i / 6 + (Math.random() - 0.5) * 18;
            ctx.lineTo(x, y);
          }
          ctx.stroke();
          break;
        }
        case 'fire': {
          const k = 1 - u;
          ctx.globalAlpha = k * 0.85;
          const c = u < 0.3 ? [255, 240, 180] : u < 0.6 ? [255, 160, 40] : [200, 60, 20];
          ctx.fillStyle = css(c);
          ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (0.5 + u), 0, TAU); ctx.fill();
          break;
        }
      }
    }
    for (const r of this.rings) {
      const u = r.t / r.life;
      ctx.globalAlpha = 1 - u;
      ctx.strokeStyle = css(r.col);
      ctx.lineWidth = r.w * (1 - u);
      ctx.beginPath(); ctx.arc(r.x, r.y, r.r, 0, TAU); ctx.stroke();
    }
    ctx.restore();
  }

  /** Draw projectiles (world space). */
  drawProjectiles(ctx, projectiles, t) {
    for (const p of projectiles) drawProjectile(ctx, p, t, this);
  }

  drawWhips(ctx, fight) {
    // chain specials: draw the chain from the fist to the tip
    for (const f of fight.f) {
      const m = f.move;
      if (!m || !f.j) continue;
      const s = m.data;
      const whipOn = (f.state === 'special' && (s.kind === 'whip' || s.whip)) || (f.state === 'throwing' && m.special && m.special.whip && f.t < 26);
      if (!whipOn) continue;
      const fist = f.toWorld(f.j.fistF);
      let tip;
      if (f.state === 'throwing') { const o = fight.f[f.side ? 0 : 1]; tip = [o.x, FLOOR - o.y - o.dims.H * 0.55]; }
      else if (s.kind === 'whip') {
        const reach = Array.isArray(s.reach) ? s.reach[m.str] : s.reach;
        const st = s.st || 6;
        const u = clamp((f.t - st + 4) / 6, 0, 1) * (f.t > st + s.ac + 4 ? Math.max(0, 1 - (f.t - st - s.ac - 4) / 6) : 1);
        if (u <= 0) continue;
        tip = [fist[0] + f.facing * reach * u, fist[1] + 10 * u];
      } else {
        const a = f.t * 0.6;
        tip = [fist[0] + Math.cos(a) * 110 * f.facing, fist[1] + Math.sin(a) * 40];
      }
      drawChain(ctx, fist, tip);
    }
  }

  /** Screen-space overlays: combo counter, texts, announcer, super flash. */
  drawOverlay(ctx, W, H, fight) {
    const t = this.t;
    // combo counters at the sides
    for (let side = 0; side < 2; side++) {
      const c = this.combo[side];
      if (!c || c.n < 2) continue;
      const u = c.t;
      const x = side === 0 ? 40 : W - 40;
      const slide = u < 8 ? (1 - u / 8) * 80 : 0;
      const alpha = u > 70 ? 1 - (u - 70) / 20 : 1;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.textAlign = side === 0 ? 'left' : 'right';
      ctx.translate(x + (side === 0 ? -slide : slide), H * 0.36);
      const pop = u < 6 ? easeOutBack(u / 6) : 1;
      ctx.scale(pop, pop);
      ctx.font = '900 86px "Arial Black", Impact, sans-serif';
      outlined(ctx, String(c.n), 0, 0, gradient(ctx, -70, 0, ['#fff7b0', '#ffb020', '#ff4a1e']), 8);
      ctx.font = '900 30px "Arial Black", Impact, sans-serif';
      outlined(ctx, tr('HITS'), side === 0 ? 4 : -4, 38, '#ffffff', 6);
      if (c.n >= 5) {
        ctx.font = 'italic 900 22px "Arial Black", Impact, sans-serif';
        const word = c.n >= 12 ? tr('UNREAL!') : c.n >= 9 ? tr('SAVAGE!') : c.n >= 7 ? tr('BRUTAL!') : tr('NICE!');
        outlined(ctx, word, side === 0 ? 4 : -4, 70, '#7cf0ff', 5);
      }
      ctx.restore();
    }
    // side texts (COUNTER, TECH, special names)
    const perSide = [0, 0];
    for (const tx of this.texts) {
      const side = tx.side ?? 0;
      const k = perSide[side]++;
      const u = tx.t;
      const x = side === 0 ? 40 : W - 40;
      const y = H * (tx.small ? 0.24 : 0.58) + k * 34;
      ctx.save();
      ctx.globalAlpha = u > 45 ? Math.max(0, 1 - (u - 45) / 15) : 1;
      ctx.textAlign = side === 0 ? 'left' : 'right';
      const pop = u < 5 ? easeOutBack(u / 5) : 1;
      ctx.translate(x, y);
      ctx.scale(pop, pop);
      if (tx.small) {
        ctx.font = 'italic 900 24px "Arial Black", Impact, sans-serif';
        const w = ctx.measureText(tr(tx.text)).width + 30;
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        const bx = side === 0 ? -14 : -w + 14;
        ctx.beginPath(); ctx.moveTo(bx, -22); ctx.lineTo(bx + w, -22); ctx.lineTo(bx + w - 12, 8); ctx.lineTo(bx - 12, 8); ctx.closePath(); ctx.fill();
        outlined(ctx, tr(tx.text), 0, 0, '#ffffff', 4);
      } else {
        ctx.font = `italic 900 ${tx.big ? 40 : 28}px "Arial Black", Impact, sans-serif`;
        outlined(ctx, tr(tx.text), 0, 0, tx.color, 6);
      }
      ctx.restore();
    }
    // super flash banner
    if (this.superFlash) {
      const s = this.superFlash, u = s.t;
      const a = u < 6 ? u / 6 : u > 45 ? Math.max(0, 1 - (u - 45) / 15) : 1;
      ctx.save();
      ctx.globalAlpha = a * 0.55;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = a;
      const by = H * 0.68;
      const slide = u < 10 ? (1 - easeOutBack(u / 10)) * W : 0;
      ctx.translate(s.side === 0 ? -slide : slide, 0);
      const g = ctx.createLinearGradient(0, by - 50, 0, by + 50);
      g.addColorStop(0, 'rgba(255,60,30,0.0)'); g.addColorStop(0.2, 'rgba(255,60,30,0.85)'); g.addColorStop(0.8, 'rgba(120,10,40,0.85)'); g.addColorStop(1, 'rgba(120,10,40,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.moveTo(0, by - 46); ctx.lineTo(W, by - 60); ctx.lineTo(W, by + 40); ctx.lineTo(0, by + 54); ctx.closePath(); ctx.fill();
      // speed lines
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 2;
      for (let i = 0; i < 18; i++) {
        const yy = by - 40 + ((i * 37 + u * 13) % 80);
        const xx = ((i * 173 + u * 60) % (W + 200)) - 100;
        ctx.beginPath(); ctx.moveTo(xx, yy); ctx.lineTo(xx + 140, yy - 3); ctx.stroke();
      }
      ctx.textAlign = 'center';
      ctx.font = 'italic 900 58px "Arial Black", Impact, sans-serif';
      outlined(ctx, tr(s.name).toUpperCase(), W / 2, by + 20, gradient(ctx, by - 20, by + 20, ['#ffffff', '#ffe066', '#ff9a1e']), 8);
      ctx.font = '900 20px "Arial Black", Impact, sans-serif';
      outlined(ctx, tr('SUPER  MOVE'), W / 2, by - 30, '#ffffff', 4);
      ctx.restore();
    }
    // announcer
    if (this.announce) {
      const a = this.announce, u = a.t;
      const scale = u < 10 ? 2.4 - 1.4 * easeOutBack(u / 10) : 1 + (u - 10) * 0.002;
      const alpha = u > 60 ? Math.max(0, 1 - (u - 60) / 20) : Math.min(1, u / 4);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(W / 2, H * 0.42);
      ctx.scale(scale, scale);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const size = a.big ? 120 : 84;
      ctx.font = `italic 900 ${size}px "Arial Black", Impact, sans-serif`;
      ctx.shadowColor = 'rgba(255,120,0,0.8)';
      ctx.shadowBlur = 30;
      outlined(ctx, tr(a.text, a.p), 0, 0, gradient(ctx, -size / 2, size / 2, a.text === 'K.O.' ? ['#ffffff', '#ff5a3a', '#b00010'] : ['#ffffff', '#ffe066', '#ff8a00']), 12);
      ctx.restore();
    }
    // white flash (KO, supers)
    if (this.flash > 0) {
      ctx.save();
      ctx.globalAlpha = this.flash * 0.7;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
    void t; void fight;
  }
}

const PAINT = ['#ff3fa4', '#29c4ff', '#ffd23f', '#7cff5f', '#b06bff'];

function gradient(ctx, y0, y1, stops) {
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  stops.forEach((c, i) => g.addColorStop(i / (stops.length - 1), c));
  return g;
}

export function outlined(ctx, text, x, y, fill, w = 6) {
  ctx.lineJoin = 'round';
  ctx.lineWidth = w;
  ctx.strokeStyle = 'rgba(10,5,20,0.95)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

function drawChain(ctx, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  const n = Math.max(2, Math.floor(len / 12));
  ctx.save();
  ctx.lineWidth = 3;
  for (let i = 0; i < n; i++) {
    const u = i / n;
    const sag = Math.sin(u * Math.PI) * Math.min(20, len * 0.06);
    const x = a[0] + dx * u, y = a[1] + dy * u + sag;
    ctx.strokeStyle = i % 2 ? '#8a8f98' : '#d8dce4';
    ctx.beginPath();
    ctx.ellipse(x, y, 7, 4, Math.atan2(dy, dx) + (i % 2 ? Math.PI / 2 : 0) * 0.4, 0, TAU);
    ctx.stroke();
  }
  ctx.fillStyle = '#c8ccd4';
  ctx.beginPath(); ctx.arc(b[0], b[1], 7, 0, TAU); ctx.fill();
  ctx.restore();
}

// --- projectiles ---------------------------------------------------------------------------

function glowBall(ctx, x, y, r, col, core = '#ffffff') {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r * 2.2);
  g.addColorStop(0, core);
  g.addColorStop(0.25, css(mix(col, [255, 255, 255], 0.5)));
  g.addColorStop(0.5, css(col, 0.7));
  g.addColorStop(1, css(col, 0));
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(x, y, r * 2.2, 0, TAU); ctx.fill();
}

function drawProjectile(ctx, p, t, fx) {
  const col = rgb(p.color || '#ffaa33');
  const dir = Math.sign(p.vx || p.facing || 1);
  ctx.save();
  if (p.beam) { drawBeam(ctx, p, t); ctx.restore(); return; }
  switch (p.style) {
    case 'paint': {
      ctx.translate(p.x, p.y);
      ctx.rotate(p.t * 0.25 * dir);
      for (let i = 0; i < 5; i++) {
        const a = i * TAU / 5;
        ctx.fillStyle = PAINT[i];
        ctx.beginPath(); ctx.arc(Math.cos(a) * p.r * 0.45, Math.sin(a) * p.r * 0.45, p.r * 0.55, 0, TAU); ctx.fill();
      }
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.beginPath(); ctx.arc(-p.r * 0.2, -p.r * 0.25, p.r * 0.25, 0, TAU); ctx.fill();
      if (p.t % 3 === 0) fx.add({ k: 'chunk', x: p.x, y: p.y, vx: -p.vx * 0.2, vy: 1, life: 30, t: 0, col: rgb(PAINT[p.t % 5]), r: 3, g: 0.3 });
      break;
    }
    case 'smoke': {
      ctx.globalAlpha = 0.85;
      for (let i = 0; i < 6; i++) {
        const a = i * TAU / 6 + p.t * 0.1;
        ctx.fillStyle = i % 2 ? '#8a8a98' : '#b8b8c8';
        ctx.beginPath(); ctx.arc(p.x + Math.cos(a) * p.r * 0.5, p.y + Math.sin(a) * p.r * 0.4, p.r * 0.6, 0, TAU); ctx.fill();
      }
      ctx.globalCompositeOperation = 'lighter';
      glowBall(ctx, p.x, p.y, p.r * 0.4, col, 'rgba(255,255,255,0.5)');
      break;
    }
    case 'cards': {
      ctx.translate(p.x, p.y);
      ctx.rotate(p.t * 0.6);
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#222';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.roundRect(-12, -17, 24, 34, 3); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#d42c2c';
      ctx.font = 'bold 16px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('♥', 0, 1);
      break;
    }
    case 'coin': {
      ctx.translate(p.x, p.y);
      const sx = Math.abs(Math.cos(p.t * 0.5));
      ctx.scale(Math.max(0.15, sx), 1);
      const g = ctx.createRadialGradient(-4, -4, 1, 0, 0, p.r);
      g.addColorStop(0, '#fff6c0'); g.addColorStop(0.5, '#ffd23f'); g.addColorStop(1, '#a07010');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(0, 0, p.r, 0, TAU); ctx.fill();
      ctx.strokeStyle = '#7a5008'; ctx.lineWidth = 2; ctx.stroke();
      ctx.setTransform(ctx.getTransform());
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.5;
      glowBall(ctx, 0, 0, p.r * 0.8, rgb('#ffd23f'), 'rgba(255,255,255,0.4)');
      break;
    }
    case 'grenade': {
      ctx.translate(p.x, p.y);
      ctx.rotate(p.t * 0.3 * dir);
      ctx.fillStyle = '#3a4a2a';
      ctx.strokeStyle = '#151a10'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.ellipse(0, 0, p.r * 0.55, p.r * 0.7, 0, 0, TAU); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#8a8a8a'; ctx.fillRect(-4, -p.r * 0.85, 8, 6);
      if (p.t % 6 < 3) { ctx.fillStyle = '#ff4040'; ctx.beginPath(); ctx.arc(0, -p.r * 0.9, 3, 0, TAU); ctx.fill(); }
      break;
    }
    case 'wave': {
      ctx.globalCompositeOperation = 'lighter';
      const h = p.r * 2.2;
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = css(mix(col, [255, 255, 255], i * 0.3), 0.5 - i * 0.12);
        ctx.beginPath();
        ctx.moveTo(p.x - dir * p.r * 2, FLOOR);
        ctx.quadraticCurveTo(p.x - dir * p.r * 0.5, FLOOR - h * (1 - i * 0.25) - Math.sin(p.t * 0.4) * 6, p.x + dir * p.r * (0.8 - i * 0.2), FLOOR - h * 0.2);
        ctx.lineTo(p.x + dir * p.r, FLOOR);
        ctx.closePath(); ctx.fill();
      }
      if (p.t % 2 === 0) fx.add({ k: 'chunk', x: p.x + dir * p.r * 0.5, y: FLOOR - h * 0.8, vx: dir * 1 + (Math.random() - 0.5) * 3, vy: -3 - Math.random() * 2, life: 24, t: 0, col: rgb('#d8f0ff'), r: 2 + Math.random() * 3, g: 0.35 });
      break;
    }
    case 'bolt': {
      ctx.globalCompositeOperation = 'lighter';
      glowBall(ctx, p.x, p.y, p.r, col);
      ctx.strokeStyle = 'rgba(220,250,255,0.9)';
      ctx.lineWidth = 2;
      for (let k = 0; k < 4; k++) {
        ctx.beginPath();
        const a0 = Math.random() * TAU;
        ctx.moveTo(p.x, p.y);
        for (let i = 1; i < 5; i++) ctx.lineTo(p.x + Math.cos(a0) * p.r * 0.45 * i + (Math.random() - 0.5) * 10, p.y + Math.sin(a0) * p.r * 0.45 * i + (Math.random() - 0.5) * 10);
        ctx.stroke();
      }
      break;
    }
    case 'poison': {
      ctx.globalCompositeOperation = 'lighter';
      glowBall(ctx, p.x, p.y, p.r * 0.9, col, '#eaffd0');
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = css(shade(col, 0.6), 0.9);
      ctx.beginPath();
      ctx.moveTo(p.x + dir * p.r, p.y);
      ctx.quadraticCurveTo(p.x, p.y - p.r * 0.8, p.x - dir * p.r * 1.4, p.y);
      ctx.quadraticCurveTo(p.x, p.y + p.r * 0.8, p.x + dir * p.r, p.y);
      ctx.fill();
      if (p.t % 2 === 0) fx.add({ k: 'chunk', x: p.x, y: p.y, vx: -p.vx * 0.15, vy: 0.5, life: 26, t: 0, col, r: 3, g: 0.2 });
      break;
    }
    case 'fire': {
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 5; i++) {
        const back = i * p.r * 0.45;
        const rr = p.r * (1 - i * 0.15);
        const c = i < 2 ? [255, 230, 160] : i < 4 ? [255, 120, 40] : [200, 30, 30];
        glowBall(ctx, p.x - dir * back + Math.sin(p.t * 0.7 + i) * 3, p.y + Math.cos(p.t * 0.5 + i) * 4, rr * 0.7, c, i === 0 ? '#ffffff' : css(c));
      }
      if (p.t % 2 === 0) fx.add({ k: 'fire', x: p.x - dir * p.r, y: p.y, vx: -dir * 2, vy: -1, r: p.r * 0.5, life: 16, t: 0 });
      break;
    }
    case 'spirit': case 'orb': default: {
      ctx.globalCompositeOperation = 'lighter';
      // comet tail
      for (let i = 1; i <= 5; i++) {
        ctx.globalAlpha = 0.18 * (1 - i / 6);
        glowBall(ctx, p.x - dir * i * p.r * 0.5, p.y, p.r * (1 - i * 0.12), col, css(col));
      }
      ctx.globalAlpha = 1;
      glowBall(ctx, p.x, p.y, p.r, col);
      // swirl
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * 0.7, p.t * 0.4, p.t * 0.4 + 2.2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * 0.45, -p.t * 0.5, -p.t * 0.5 + 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawBeam(ctx, p, t) {
  const col = rgb(p.color || '#ffaa33');
  const len = p.len;
  const dir = p.facing;
  const r = p.r * (0.9 + Math.sin(t * 0.8) * 0.08) * Math.min(1, p.t / 6) * (p.t > p.life - 8 ? (p.life - p.t) / 8 : 1);
  ctx.globalCompositeOperation = 'lighter';
  const x0 = p.x, x1 = p.x + dir * len;
  const rainbow = p.style === 'rainbow';
  for (let layer = 0; layer < 3; layer++) {
    const rr = r * (1.4 - layer * 0.4);
    const g = ctx.createLinearGradient(0, p.y - rr, 0, p.y + rr);
    const c = rainbow ? rgb(PAINT[(Math.floor(t / 3) + layer) % PAINT.length]) : col;
    g.addColorStop(0, css(c, 0));
    g.addColorStop(0.5, layer === 2 ? 'rgba(255,255,255,0.95)' : css(mix(c, [255, 255, 255], layer * 0.3), 0.7));
    g.addColorStop(1, css(c, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x0, p.y - rr * 0.6);
    for (let i = 0; i <= 20; i++) {
      const x = lerp(x0, x1, i / 20);
      ctx.lineTo(x, p.y - rr + Math.sin(i * 1.3 + t * 0.9) * rr * 0.12);
    }
    for (let i = 20; i >= 0; i--) {
      const x = lerp(x0, x1, i / 20);
      ctx.lineTo(x, p.y + rr + Math.cos(i * 1.1 + t * 0.8) * rr * 0.12);
    }
    ctx.closePath();
    ctx.fill();
  }
  glowBall(ctx, x0, p.y, r * 1.1, col);
  glowBall(ctx, x1, p.y, r * 0.9, col);
  if (p.style === 'bolt') {
    ctx.strokeStyle = 'rgba(230,250,255,0.9)';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(x0, p.y);
    for (let i = 1; i <= 24; i++) ctx.lineTo(lerp(x0, x1, i / 24), p.y + (Math.random() - 0.5) * r * 1.4);
    ctx.stroke();
  }
}
