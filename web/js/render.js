// Scene renderer: sizes the canvas for the device (phones to 4K TVs), runs
// the camera, draws the stage, shadows, afterimages, fighters, projectiles
// and effects, and the HUD (health, timer, rounds, super and stamina bars).
//
// Everything is drawn in logical units: the view is always 720 units tall
// and `viewW` wide (the width follows the screen's aspect ratio within
// limits), and one logical unit is `scale` device pixels.

import { drawFighter, drawShadow, setLighting, makeDims, makeLook, makeChains, solve, compilePose, stepChains } from './rig.js';
import { stance, PoseBook } from './poses.js';
import { FLOOR, WORLD_W } from './engine.js';
import { clamp, lerp, TAU, fmtInt } from './util.js';
import { outlined } from './fx.js';

export const VIEW_H = 720;

// The 3D renderer (render3d.js) is loaded on demand; until then, or when
// WebGL is not available, fighters are drawn in 2D.
let GFX = null;
/** Install (or remove, with null) the 3D renderer module and its shared Gfx3D. */
export function setGfx3D(mod) { GFX = mod; }
export function using3D() { return !!(GFX && !GFX.gfx.lost); }

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.viewW = 1280;
    this.scale = 1;
    this.quality = 1; // render scale multiplier (settings)
    this.hpShown = [1, 1];
    this.hpTrail = [1, 1];
    this.portraits = new Map();
    this.zoom = 1; this.zoomX = 640; this.zoomY = 360;
    this.resize();
  }

  /** Fit the canvas to its CSS box at device resolution. */
  resize() {
    const c = this.canvas;
    const rect = c.getBoundingClientRect();
    const cssW = Math.max(200, rect.width || window.innerWidth);
    const cssH = Math.max(120, rect.height || window.innerHeight);
    let dpr = (window.devicePixelRatio || 1) * this.quality;
    // cap the backing store at about 4K
    const maxPx = 3840 * 2160;
    if (cssW * cssH * dpr * dpr > maxPx) dpr = Math.sqrt(maxPx / (cssW * cssH));
    const pw = Math.round(cssW * dpr), ph = Math.round(cssH * dpr);
    if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
    // logical width follows the aspect ratio, within limits; letterbox beyond
    const aspect = pw / ph;
    this.viewW = clamp(Math.round(VIEW_H * aspect), 960, 1706);
    this.scale = Math.min(pw / this.viewW, ph / VIEW_H);
    this.offX = (pw - this.viewW * this.scale) / 2;
    this.offY = (ph - VIEW_H * this.scale) / 2;
    this.pw = pw; this.ph = ph;
  }

  begin() {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#05040a';
    ctx.fillRect(0, 0, this.pw, this.ph);
    ctx.setTransform(this.scale, 0, 0, this.scale, this.offX, this.offY);
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, this.viewW, VIEW_H); ctx.clip();
  }
  end() { this.ctx.restore(); }

  /**
   * Draw a fight frame.
   * fight: engine Fight; stage: StageRenderer; fx: Effects; hud: { level, score, mode, names, bossTag }
   */
  drawFight(fight, stage, fx, hud, time) {
    const ctx = this.ctx;
    const W = this.viewW;
    fight.viewW = W;
    this.begin();
    const sh = fx.shake;
    const sx = sh ? (Math.random() - 0.5) * sh * 1.6 : 0, sy = sh ? (Math.random() - 0.5) * sh * 1.6 : 0;
    const camX = clamp(fight.camX, W / 2, WORLD_W - W / 2);
    const camY = fight.camY || 0;
    this.updateZoom(fight, fx, W, camX, camY);
    const zoom = { z: this.zoom, x: this.zoomX, y: this.zoomY };
    const view = { w: W, h: VIEW_H, scale: this.scale, camX, camY, t: time, shake: { x: sx, y: sy }, zoom };
    const gl = using3D() ? GFX : null;
    ctx.save();
    ctx.translate(sx, sy);
    if (zoom.z !== 1) { ctx.translate(zoom.x, zoom.y); ctx.scale(zoom.z, zoom.z); ctx.translate(-zoom.x, -zoom.y); }
    if (stage) {
      stage.excite = fx.excite;
      stage.drawBack(ctx, view);
      setLighting(stage.lightDir(), stage.rimColor());
    }
    // world transform
    ctx.save();
    ctx.translate(W / 2 - camX, -camY);
    const shadowCol = stage ? stage.floorTint() : 'rgba(0,0,0,0.8)';
    for (const f of fight.f) drawShadow(ctx, f.x, FLOOR, f.y, f.dims, shadowCol);
    // afterimages
    for (const f of fight.f) {
      if (!f.pose) continue;
      for (const g of f.ghosts) {
        drawFighter(ctx, { ...f, x: g.x, y: FLOOR - g.y, facing: g.facing, pose: g.pose, j: null, chains: null, flash: 0 }, { flat: f.def.fx, alpha: g.a * 0.55 });
      }
    }
    // the attacking fighter is drawn in front
    const order = fight.f[0].state === 'attack' || fight.f[0].state === 'special' || fight.f[0].state === 'throwing' ? [1, 0] : [0, 1];
    for (const i of order) {
      const f = fight.f[i];
      if (f.alpha <= 0.01 || !f.pose) continue;
      const superGlow = fight.superFreeze > 0 && fight.f.indexOf(f) === (fx.superFlash ? fx.superFlash.side : -1);
      if (superGlow || (f.state === 'special' && f.move && f.move.kind === 'super')) {
        // aura behind the super user
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const c = f.toWorld(f.j ? f.j.hip : [0, -f.dims.H * 0.5]);
        const g = ctx.createRadialGradient(c[0], c[1] - f.dims.H * 0.2, 10, c[0], c[1] - f.dims.H * 0.2, f.dims.H * 0.75);
        g.addColorStop(0, f.def.fx + 'aa'); g.addColorStop(1, f.def.fx + '00');
        ctx.fillStyle = g;
        ctx.fillRect(c[0] - f.dims.H, c[1] - f.dims.H, f.dims.H * 2, f.dims.H * 2);
        ctx.restore();
      }
      if (f.phase2) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.5 + Math.sin(time * 6) * 0.2;
        drawFighter(ctx, { ...f, x: f.x + Math.sin(time * 9) * 3, y: FLOOR - f.y, flash: 0, chains: null, j: null }, { flat: '#ff2040', alpha: 0.35 });
        ctx.restore();
      }
      if (gl) continue;
      const view2 = { ...f, y: FLOOR - f.y };
      drawFighter(ctx, view2, { alpha: f.alpha < 1 ? f.alpha : undefined });
      f.j = view2.j;
    }
    if (gl) {
      // the 3D fighters, rendered with the same camera, over the stage and under the effects
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const img = gl.gfx.fight.render(fight, stage, { ...view, w: W, scale: this.scale }, fx);
      const pw = Math.round(W * this.scale), ph = Math.round(VIEW_H * this.scale);
      ctx.drawImage(img, 0, 0, pw, ph, this.offX + sx * this.scale, this.offY + sy * this.scale, pw, ph);
      ctx.restore();
    }
    for (const f of fight.f) if (f.state === 'dizzy' && f.j && f.alpha > 0.01) drawDizzy(ctx, f, time);
    fx.drawWhips(ctx, fight);
    fx.drawProjectiles(ctx, fight.projectiles, fight.frame);
    fx.drawWorld(ctx);
    if (hud && hud.debug) drawDebug(ctx, fight);
    ctx.restore();
    if (stage) stage.drawFront(ctx, view);
    ctx.restore();
    this.drawHud(fight, hud || {}, time);
    fx.drawOverlay(ctx, W, VIEW_H, fight);
    this.end();
  }

  /** Camera zoom: pushes in on the fighter starting a super and on the loser of a round. */
  updateZoom(fight, fx, W, camX, camY) {
    let target = 1, f = null;
    if (fight.superFreeze > 0 && fx.superFlash) { target = 1.16; f = fight.f[fx.superFlash.side]; }
    else if (fight.phase === 'ko' && fight.timeScale < 1) { target = 1.1; f = fight.f.find((o) => o.hp <= 0) || fight.f[0]; }
    if (this.cameraFx === false) target = 1;
    const k = target > this.zoom ? 0.16 : 0.08;
    this.zoom += (target - this.zoom) * k;
    if (Math.abs(this.zoom - 1) < 0.002 && target === 1) this.zoom = 1;
    if (f) {
      const fxp = clamp(W / 2 + (f.x - camX), W * 0.2, W * 0.8);
      const fyp = clamp(FLOOR - f.y - f.dims.H * 0.55 - camY, VIEW_H * 0.25, VIEW_H * 0.75);
      this.zoomX += (fxp - this.zoomX) * 0.2; this.zoomY += (fyp - this.zoomY) * 0.2;
    }
  }

  // --- HUD ----------------------------------------------------------------------------------

  drawHud(fight, hud, time) {
    const ctx = this.ctx, W = this.viewW;
    const barW = Math.min(500, W / 2 - 110), barH = 26, top = 34;
    for (let i = 0; i < 2; i++) {
      const f = fight.f[i];
      const hp = clamp(f.hp / f.maxHp, 0, 1);
      this.hpShown[i] = lerp(this.hpShown[i], hp, 0.35);
      if (this.hpTrail[i] < hp) this.hpTrail[i] = hp;
      else this.hpTrail[i] = Math.max(hp, this.hpTrail[i] - (f.state === 'hitstun' || f.state === 'airhit' ? 0 : 0.004));
      const right = i === 1;
      const x0 = right ? W / 2 + 62 : W / 2 - 62 - barW;
      this.healthBar(ctx, x0, top, barW, barH, this.hpShown[i], this.hpTrail[i], right, time, f);
      // name + portrait
      const px = right ? W - 50 : 50;
      this.drawPortrait(ctx, f, px, top + 14, 40, right);
      ctx.save();
      ctx.font = 'italic 900 22px "Arial Black", Impact, sans-serif';
      ctx.textAlign = right ? 'right' : 'left';
      outlined(ctx, f.def.name, right ? x0 + barW - 4 : x0 + 4, top + barH + 26, '#ffffff', 5);
      ctx.font = '700 14px Arial, sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      const tag = hud.tags && hud.tags[i];
      if (tag) ctx.fillText(tag, right ? x0 + barW - 4 - ctx.measureText(f.def.name).width * 1.6 - 14 : x0 + 4 + 22 * 0.62 * f.def.name.length + 14, top + barH + 24);
      // round wins
      for (let r = 0; r < fight.roundsToWin; r++) {
        const cx = right ? W / 2 + 80 + r * 26 : W / 2 - 80 - r * 26;
        const won = fight.wins[i] > r;
        ctx.beginPath(); ctx.arc(cx, top + barH + 20, 9, 0, TAU);
        ctx.fillStyle = won ? '#ffd23f' : 'rgba(0,0,0,0.5)';
        ctx.fill();
        ctx.lineWidth = 2.5; ctx.strokeStyle = won ? '#fff6c0' : 'rgba(255,255,255,0.4)'; ctx.stroke();
        if (won) { ctx.fillStyle = '#a05a00'; ctx.font = '900 11px Arial'; ctx.textAlign = 'center'; ctx.fillText('V', cx, top + barH + 24); }
      }
      ctx.restore();
      // super meter + stamina (bottom)
      const mw = Math.min(330, W / 2 - 90);
      const mx = right ? W - 40 - mw : 40;
      const my = VIEW_H - 50;
      this.meterBar(ctx, mx, my, mw, 16, f.meter, right, time, f);
      this.staminaBar(ctx, mx, my - 14, mw * 0.7, 7, f.stamina / f.staminaMax, right, f.staminaMax);
    }
    // timer
    ctx.save();
    ctx.translate(W / 2, top + 14);
    const tw = 104, th = 70;
    const g = ctx.createLinearGradient(0, -th / 2, 0, th / 2);
    g.addColorStop(0, '#2a2240'); g.addColorStop(1, '#0c0818');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(-tw / 2, -th / 2 + 6); ctx.lineTo(tw / 2, -th / 2 + 6); ctx.lineTo(tw / 2 - 10, th / 2); ctx.lineTo(-tw / 2 + 10, th / 2); ctx.closePath();
    ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = '#c8a040'; ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '900 44px "Arial Black", Impact, sans-serif';
    const tv = fight.roundTime > 0 && !fight.training ? String(fight.timer).padStart(2, '0') : '∞';
    const low = fight.roundTime > 0 && fight.timer <= 10 && fight.phase === 'fight';
    outlined(ctx, tv, 0, 6, low && (time * 4) % 1 < 0.5 ? '#ff4040' : '#ffe9a0', 6);
    ctx.restore();
    // level / score
    if (hud.level) {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.font = '900 15px "Arial Black", Impact, sans-serif';
      const lbl = hud.boss ? (hud.boss === 'megaboss' ? `LEVEL ${hud.level} · FINAL BOSS` : `LEVEL ${hud.level} · BOSS`) : `LEVEL ${hud.level} / 40`;
      outlined(ctx, lbl, W / 2, top + 66, hud.boss ? '#ff6060' : '#ffffff', 4);
      ctx.font = '700 15px Arial, sans-serif';
      outlined(ctx, fmtInt(hud.score || 0), W / 2, top + 86, '#ffe066', 4);
      ctx.restore();
    }
    if (hud.training) {
      ctx.save(); ctx.textAlign = 'center'; ctx.font = '900 16px "Arial Black", sans-serif';
      outlined(ctx, 'TRAINING', W / 2, top + 66, '#7cf0ff', 4);
      ctx.restore();
    }
    if (hud.inputs) this.inputDisplay(ctx, fight.f[0], 40, 140);
  }

  healthBar(ctx, x, y, w, h, hp, trail, right, time, f) {
    ctx.save();
    // frame
    const sl = 14;
    const path = () => {
      ctx.beginPath();
      if (right) { ctx.moveTo(x, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w - sl, y + h); ctx.lineTo(x - sl * 0, y + h); }
      else { ctx.moveTo(x, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + h); ctx.lineTo(x + sl, y + h); }
      ctx.closePath();
    };
    ctx.fillStyle = 'rgba(10,6,20,0.85)';
    path(); ctx.fill();
    ctx.save();
    path(); ctx.clip();
    // trailing damage
    const tw = w * trail, hw = w * hp;
    ctx.fillStyle = '#ff2a2a';
    if (right) ctx.fillRect(x, y, tw, h); else ctx.fillRect(x + w - tw, y, tw, h);
    // health
    const low = hp < 0.25;
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    if (low) { g.addColorStop(0, '#ffb0a0'); g.addColorStop(0.5, '#ff5030'); g.addColorStop(1, '#a01808'); }
    else { g.addColorStop(0, '#fff6a0'); g.addColorStop(0.45, '#ffd21e'); g.addColorStop(1, '#d07a00'); }
    ctx.fillStyle = g;
    if (right) ctx.fillRect(x, y, hw, h); else ctx.fillRect(x + w - hw, y, hw, h);
    if (low && (time * 3) % 1 < 0.5) { ctx.fillStyle = 'rgba(255,255,255,0.25)'; if (right) ctx.fillRect(x, y, hw, h); else ctx.fillRect(x + w - hw, y, hw, h); }
    // shine
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillRect(x, y + 2, w, h * 0.28);
    // ticks
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    for (let i = 1; i < 10; i++) ctx.fillRect(x + (w * i) / 10, y, 1.5, h);
    ctx.restore();
    ctx.lineWidth = 3;
    const fg = ctx.createLinearGradient(0, y, 0, y + h);
    fg.addColorStop(0, '#fff2c0'); fg.addColorStop(0.5, '#c8a040'); fg.addColorStop(1, '#6a4a10');
    ctx.strokeStyle = fg;
    path(); ctx.stroke();
    if (f.phase2) {
      ctx.font = '900 13px "Arial Black", sans-serif'; ctx.textAlign = right ? 'left' : 'right';
      outlined(ctx, 'ENRAGED', right ? x + 6 : x + w - 6, y + h - 6, '#ff4060', 3);
    }
    ctx.restore();
  }

  meterBar(ctx, x, y, w, h, meter, right, time, f) {
    ctx.save();
    const bars = 2;
    const seg = w / bars;
    for (let b = 0; b < bars; b++) {
      const fill = clamp((meter - b * 100) / 100, 0, 1);
      const bx = right ? x + w - (b + 1) * seg : x + b * seg;
      ctx.fillStyle = 'rgba(10,6,20,0.8)';
      ctx.fillRect(bx + 2, y, seg - 4, h);
      if (fill > 0) {
        const g = ctx.createLinearGradient(0, y, 0, y + h);
        const full = fill >= 1;
        if (full) { g.addColorStop(0, '#d0f8ff'); g.addColorStop(0.5, '#3fb8ff'); g.addColorStop(1, '#1050c0'); }
        else { g.addColorStop(0, '#a0c8ff'); g.addColorStop(1, '#3050a0'); }
        ctx.fillStyle = g;
        const fw = (seg - 4) * fill;
        ctx.fillRect(right ? bx + 2 + (seg - 4) - fw : bx + 2, y, fw, h);
        if (full && (time * 2 + b * 0.5) % 1 < 0.5) { ctx.fillStyle = 'rgba(255,255,255,0.3)'; ctx.fillRect(bx + 2, y, seg - 4, h); }
      }
      ctx.lineWidth = 2; ctx.strokeStyle = '#7a8ab0'; ctx.strokeRect(bx + 2, y, seg - 4, h);
    }
    ctx.font = 'italic 900 15px "Arial Black", sans-serif';
    ctx.textAlign = right ? 'right' : 'left';
    const ready = meter >= 100;
    outlined(ctx, ready ? 'SUPER READY!' : 'SUPER', right ? x + w : x, y + h + 17, ready ? ((time * 3) % 1 < 0.5 ? '#7cf0ff' : '#ffffff') : '#a0b0d0', 4);
    void f;
    ctx.restore();
  }

  staminaBar(ctx, x, y, w, h, v, right, max) {
    // x is the left edge of the meter row; the stamina bar hugs its outer end
    ctx.save();
    const X = right ? x + w / 0.7 - w : x;
    void max;
    ctx.fillStyle = 'rgba(10,6,20,0.8)';
    ctx.fillRect(X, y, w, h);
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    const tired = v < 0.15;
    g.addColorStop(0, tired ? '#ffb070' : '#b8ffb0'); g.addColorStop(1, tired ? '#c04010' : '#20a040');
    ctx.fillStyle = g;
    const fw = w * clamp(v, 0, 1);
    ctx.fillRect(right ? X + w - fw : X, y, fw, h);
    ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(200,255,200,0.5)'; ctx.strokeRect(X, y, w, h);
    ctx.font = '700 10px Arial'; ctx.fillStyle = 'rgba(220,255,220,0.8)'; ctx.textAlign = right ? 'right' : 'left';
    ctx.fillText('STAMINA', right ? X + w : X, y - 3);
    ctx.restore();
  }

  inputDisplay(ctx, f, x, y) {
    const b = f.buf;
    const arrows = { 1: '↙', 2: '↓', 3: '↘', 4: '←', 5: '•', 6: '→', 7: '↖', 8: '↑', 9: '↗' };
    ctx.save();
    ctx.font = '700 16px Arial, sans-serif';
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(x - 10, y - 20, 120, 22 * 12 + 10);
    let prev = -1, row = 0;
    for (let a = 0; a < 80 && row < 12; a++) {
      const d = b.at(a), p = b.pressAt(a);
      if (d !== prev || p) {
        const btns = ['LP', 'HP', 'LK', 'HK', 'SP'].filter((k) => p & ({ LP: 1, HP: 2, LK: 4, HK: 8, SP: 16 })[k]).join('+');
        ctx.fillStyle = '#fff';
        ctx.fillText((arrows[d] || '?') + ' ' + btns, x, y + row * 22);
        row++; prev = d;
      }
    }
    ctx.restore();
  }

  drawPortrait(ctx, f, x, y, r, flip) {
    const key = f.def.id + (f.look.top + '');
    let c = this.portraits.get(key);
    if (!c) { c = portraitCanvas(f.def, f.look, 128); this.portraits.set(key, c); }
    ctx.save();
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU);
    ctx.fillStyle = '#1a1030'; ctx.fill();
    ctx.clip();
    if (flip) { ctx.translate(x, y); ctx.scale(-1, 1); ctx.drawImage(c, -r, -r, r * 2, r * 2); }
    else ctx.drawImage(c, x - r, y - r, r * 2, r * 2);
    ctx.restore();
    ctx.save();
    ctx.lineWidth = 4; ctx.strokeStyle = '#c8a040';
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.stroke();
    ctx.restore();
  }
}

function drawDizzy(ctx, f, time) {
  const h = f.toWorld(f.j.head);
  ctx.save();
  for (let i = 0; i < 4; i++) {
    const a = time * 5 + i * TAU / 4;
    const x = h[0] + Math.cos(a) * 34, y = h[1] - f.dims.headR * 1.6 + Math.sin(a) * 10;
    ctx.fillStyle = i % 2 ? '#ffe066' : '#ffffff';
    ctx.beginPath();
    for (let k = 0; k < 10; k++) {
      const rr = k % 2 ? 4 : 10, aa = k * Math.PI / 5 + time * 3;
      ctx.lineTo(x + Math.cos(aa) * rr, y + Math.sin(aa) * rr);
    }
    ctx.closePath(); ctx.fill();
  }
  ctx.restore();
}

function drawDebug(ctx, fight) {
  ctx.save();
  ctx.lineWidth = 1.5;
  for (const f of fight.f) {
    ctx.strokeStyle = 'rgba(80,160,255,0.8)';
    for (const c of f.hurtboxes()) {
      ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.lineTo(c[2], c[3]); ctx.lineWidth = c[4] * 2; ctx.globalAlpha = 0.25; ctx.strokeStyle = '#3080ff'; ctx.stroke();
    }
    ctx.globalAlpha = 0.6;
    ctx.fillStyle = '#ff2020';
    for (const h of fight.hitboxes(f)) { ctx.beginPath(); ctx.arc(h.x, h.y, h.r, 0, TAU); ctx.fill(); }
  }
  ctx.restore();
}

// --- portraits and showcase drawing (menus) ----------------------------------------------------

/** A head-and-shoulders portrait on a transparent canvas. */
export function portraitCanvas(def, look, size = 160, alt = 0) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const dims = makeDims(def.body);
  look = look || makeLook(def, alt);
  const pose = compilePose({ ...stance(def.stance || {}), aF: [20, 40], aB: [10, 30], torso: 0, head: 0 }, dims);
  const j = solve(pose, dims);
  const s = size / (dims.headR * 4.4);
  ctx.translate(size / 2, size / 2);
  ctx.scale(s, s);
  ctx.translate(-j.head[0] + dims.headR * 0.1, -j.head[1] + dims.headR * 0.6);
  drawFighter(ctx, { def, dims, look, pose, x: 0, y: 0, facing: 1, chains: null, flash: 0 }, {});
  return c;
}

// 3D showcases are pooled: a screen shows at most two at a time, and a pooled
// one frees its previous model's GPU memory when it is given a new fighter.
const S3_POOL = [];
let s3Next = 0;
function pooledShowcase3D() {
  if (S3_POOL.length && S3_POOL[0].gfx !== GFX.gfx) { for (const s of S3_POOL) s.dispose(); S3_POOL.length = 0; }
  const i = s3Next++ % 4;
  if (!S3_POOL[i]) S3_POOL[i] = new GFX.Showcase3D(GFX.gfx);
  return S3_POOL[i];
}

/** Live showcase of a fighter (select screen): call every frame. */
export class Showcase {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.def = null;
  }
  set(def, alt = 0, anim = 'idle') {
    if (this.def === def && this.alt === alt && this.anim === anim) return;
    this.def = def; this.alt = alt; this.anim = anim;
    this.dims = makeDims(def.body);
    this.look = makeLook(def, alt);
    this.chains = makeChains(def);
    this.book = new PoseBook(this.dims, def.stance || {});
    this.t = 0;
  }
  draw(facing = 1) {
    const c = this.canvas, ctx = this.ctx;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    if (!this.book) return;
    this.t++;
    const s = (h * dpr * 0.86) / 380;
    ctx.setTransform(s, 0, 0, s, c.width / 2, c.height * 0.95);
    const pose = this.book.sample(this.anim, this.t);
    const f = { def: this.def, dims: this.dims, look: this.look, pose, x: 0, y: 0, facing, chains: this.chains, flash: 0, vx: 0 };
    // ground glow
    ctx.save();
    const g = ctx.createRadialGradient(0, 0, 4, 0, 0, 120);
    g.addColorStop(0, this.def.fx + '88'); g.addColorStop(1, this.def.fx + '00');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.ellipse(0, 0, 130, 26, 0, 0, TAU); ctx.fill();
    ctx.restore();
    f.j = solve(pose, this.dims);
    if (f.chains) stepChains(f);
    if (using3D()) {
      // turning 3D model, rendered by the shared WebGL renderer
      if (!this.s3 || this.s3.gfx !== GFX.gfx) this.s3 = pooledShowcase3D();
      this.s3.set(this.def, this.look, this.dims);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.s3.draw(ctx, c.width, c.height, f, this.t / 60);
      return;
    }
    drawFighter(ctx, f, {});
  }

  dispose() { this.s3 = null; }
}


export { WORLD_W };
