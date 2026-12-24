// The fight simulation. Runs at a fixed 60 steps per second and knows
// nothing about drawing or sound: it emits events (hits, sounds, texts) that
// the presentation layer turns into sparks, shakes, audio and announcer
// lines.
//
// World: x from 0 to WORLD_W, the floor at screen y = FLOOR. A fighter's
// `y` is its altitude above the floor (up is positive). Joint positions
// from the rig are in screen orientation (y down) and are converted with
// toWorld().

import { InputBuffer, MOTIONS, BIT, P_MASK, K_MASK } from './input.js';
import { makeDims, makeLook, makeChains, stepChains, solve, copyPose, blendPose } from './rig.js';
import { PoseBook } from './poses.js';
import { buildNormals } from './fighters.js';
import { clamp, lerp, sign } from './util.js';
import { N_ } from './i18n.js';

export const WORLD_W = 2000;
export const FLOOR = 600;
const GRAV = 0.8;
const FPS = 60;

// --- fighter ------------------------------------------------------------------------------

export class Fighter {
  /**
   * @param def    fighter definition (fighters.js)
   * @param o      { side: 0|1, alt, cpu, bonus: { power, defense, stamina, regen }, mul: { dmg, taken } }
   */
  constructor(def, o = {}) {
    this.def = def;
    this.side = o.side || 0;
    this.dims = makeDims(def.body);
    this.look = makeLook(def, o.alt || 0);
    this.book = new PoseBook(this.dims, def.stance || {});
    this.normals = buildNormals(def);
    this.specials = def.specials.map((s, i) => ({ ...s, idx: i }));
    this.superMove = def.super ? { ...def.super, isSuper: true } : null;
    this.chains = makeChains(def);
    this.buf = new InputBuffer();
    this.ctrl = null; // () => pad state
    this.cpu = !!o.cpu;
    const b = o.bonus || {};
    this.power = (def.stats.power || 1) * (b.power || 1) * ((o.mul && o.mul.dmg) || 1);
    this.taken = (o.mul && o.mul.taken) || 1;
    this.maxHp = Math.round((def.stats.health || 1000) * (b.hp || 1));
    this.staminaMax = 100 + (b.stamina || 0);
    this.staminaRegen = 0.32 * (b.regen || 1);
    this.flips = def.kit === 'kicker' || def.kit === 'martial';
    this.victoryAnim = ['victory', 'victory2', 'victory3'][(def.id.charCodeAt(0) + def.id.length) % 3];
    if (def.kit === 'grappler' || def.kit === 'boxer') this.victoryAnim = 'victory2';
    this.pose = null;
    this.blendFrom = null; this.blendT = 99; this.blendN = 5;
    this.resetRound(0);
    this.stats = { maxCombo: 0, hits: 0, specials: 0, supers: 0, perfect: true, damageDealt: 0 };
  }
  resetRound(x) {
    this.x = x; this.y = 0; this.vx = 0; this.vy = 0;
    this.facing = this.side === 0 ? 1 : -1;
    this.hp = this.maxHp;
    this.meter = this.meter || 0;
    this.stamina = this.staminaMax;
    this.stun = 0; this.stunDecay = 0;
    this.state = 'intro'; this.t = 0;
    this.move = null;
    this.inv = 0; this.armor = 0;
    this.comboTaken = 0; this.comboScale = 1;
    this.flash = 0; this.alpha = 1;
    this.ghosts = [];
    this.airAttackUsed = false;
    this.jumpDir = 0;
    this.lastTap = { dir: 0, t: -99 }; this.prevDir = 5;
    this.knockdowns = 0;
    this.phase2 = false;
    this.buf.reset();
    this.pose = null;
    this.blendT = 99;
    if (this.chains) for (const c of this.chains) c.chain.init = false;
  }
  get grounded() { return this.y <= 0.01; }
  get busy() { return !FREE.has(this.state); }
  setState(s, keepT = false) {
    if (this.pose) { this.blendFrom = copyPose(this.pose, this.blendFrom); this.blendT = 0; }
    this.blendN = s === 'hitstun' || s === 'blockstun' || s === 'airhit' ? 2 : s === 'attack' || s === 'special' ? 3 : 5;
    this.state = s;
    if (!keepT) this.t = 0;
  }
  /** World position (screen space, y down) of a local joint. */
  toWorld(p) { return [this.x + p[0] * this.facing, FLOOR - this.y + p[1]]; }
  joint(name) { return this.toWorld(this.j[name]); }
  /** Hurt capsules in world space: [ax, ay, bx, by, r] */
  hurtboxes() {
    const j = this.j, d = this.dims;
    if (!j) return [];
    const w = (p) => this.toWorld(p);
    const cap = (a, b, r) => { const A = w(a), B = w(b); return [A[0], A[1], B[0], B[1], r]; };
    return [
      cap(j.head, j.head, d.headR * 1.15),
      cap(j.hip, j.neck, d.chestW * 1.05),
      cap(j.shF, j.elF, d.uarmR[0] * 1.2), cap(j.elF, j.haF, d.farmR[0] * 1.2),
      cap(j.hipF, j.knF, d.thighR[0]), cap(j.knF, j.anF, d.shinR[0] * 1.2),
      cap(j.hipB, j.knB, d.thighR[0]), cap(j.knB, j.anB, d.shinR[0] * 1.2),
    ];
  }
}

const FREE = new Set(['stand', 'crouch', 'walkF', 'walkB', 'guard', 'guardLow']);

// --- projectiles ------------------------------------------------------------------------------

class Projectile {
  constructor(o) { Object.assign(this, { t: 0, dead: false, hitsLeft: 1, hitGap: 0, hitCd: 0, ...o }); }
}

// --- the fight ----------------------------------------------------------------------------------

export class Fight {
  /**
   * o: { f1, f2, roundsToWin, roundTime (seconds, 0 = infinite), viewW, training, stage }
   */
  constructor(o) {
    this.f = [o.f1, o.f2];
    this.roundsToWin = o.roundsToWin || 2;
    this.roundTime = o.roundTime ?? 99;
    this.training = !!o.training;
    this.viewW = o.viewW || 1280;
    this.events = [];
    this.projectiles = [];
    this.wins = [0, 0];
    this.round = 0;
    this.frame = 0;
    this.freeze = 0;
    this.superFreeze = 0;
    this.superOwner = null;
    this.result = null;
    this.camX = WORLD_W / 2;
    this.roundLog = [];
    this.timeScale = 1;
    this.startRound();
  }
  emit(e) { this.events.push(e); }
  sfx(name, x = this.camX, intensity = 0.6) {
    this.emit({ t: 'sfx', name, pan: clamp((x - this.camX) / (this.viewW / 2), -1, 1) * 0.7, intensity });
  }
  startRound() {
    this.round++;
    const [a, b] = this.f;
    a.resetRound(WORLD_W / 2 - 170);
    b.resetRound(WORLD_W / 2 + 170);
    a.facing = 1; b.facing = -1;
    this.projectiles = [];
    this.phase = 'intro';
    this.pt = 0;
    this.timer = this.roundTime;
    this.timerFrames = 0;
    this.camX = WORLD_W / 2;
    this.ko = null;
    this.timeScale = 1;
    this.emit({ t: 'roundStart', round: this.round });
  }
  get finalRound() { return this.wins[0] === this.roundsToWin - 1 && this.wins[1] === this.roundsToWin - 1; }

  /** Advance one frame. */
  step() {
    this.frame++;
    this.pt++;
    const [a, b] = this.f;
    // read input every frame (also during freezes: motions can be buffered)
    for (const f of this.f) {
      const s = f.ctrl ? f.ctrl() : null;
      f.buf.push(s || NEUTRAL, f.facing);
    }
    this.phaseLogic();
    if (this.superFreeze > 0) {
      this.superFreeze--;
      // only the super user's flash animates
      for (const f of this.f) { if (f.flash > 0) f.flash--; this.updatePose(f); }
      return;
    }
    if (this.freeze > 0) {
      this.freeze--;
      for (const f of this.f) this.updatePose(f, true);
      return;
    }
    const canAct = this.phase === 'fight';
    for (const f of this.f) this.think(f, f === a ? b : a, canAct);
    for (const f of this.f) this.physics(f, f === a ? b : a);
    this.separate(a, b);
    for (const f of this.f) this.updatePose(f);
    this.attacks(a, b);
    this.attacks(b, a);
    this.updateProjectiles();
    for (const f of this.f) {
      f.x = clamp(f.x, 45, WORLD_W - 45);
      if (f.flash > 0) f.flash--;
      if (f.inv > 0) f.inv--;
      stepChains(f);
      // stamina regeneration and stun decay
      if (f.state !== 'attack' && f.state !== 'special' && f.state !== 'dash') f.stamina = Math.min(f.staminaMax, f.stamina + f.staminaRegen);
      if (f.stunDecay > 0) f.stunDecay--; else f.stun = Math.max(0, f.stun - 1.2);
      if (f.ghosts.length && (f.state !== 'special' || this.frame % 2 === 0)) {
        if (f.state === 'special' && f.move && f.move.data.ghost !== false) f.ghosts.push({ x: f.x, y: f.y, pose: copyPose(f.pose), facing: f.facing, a: 0.5 });
        for (const g of f.ghosts) g.a -= 0.06;
        f.ghosts = f.ghosts.filter((g) => g.a > 0).slice(-6);
      } else if (f.state === 'special' && f.move && f.move.data.ghost !== false && this.frame % 2 === 0) {
        f.ghosts.push({ x: f.x, y: f.y, pose: copyPose(f.pose), facing: f.facing, a: 0.5 });
      }
    }
    this.camera();
  }

  phaseLogic() {
    const [a, b] = this.f;
    switch (this.phase) {
      case 'intro':
        if (this.pt === 1) { a.setState('intro'); b.setState('intro'); }
        if (this.pt === 70) this.emit({ t: 'announce', text: this.finalRound ? N_('FINAL ROUND') : N_('ROUND {n}'), p: { n: this.round } });
        if (this.pt === 140) {
          this.emit({ t: 'announce', text: N_('FIGHT!'), big: true });
          this.phase = 'fight'; this.pt = 0;
          for (const f of this.f) { f.setState('stand'); f.buf.consumeAll(30); }
        }
        break;
      case 'fight':
        if (this.roundTime > 0 && !this.training) {
          this.timerFrames++;
          if (this.timerFrames >= FPS) {
            this.timerFrames = 0;
            this.timer = Math.max(0, this.timer - 1);
            if (this.timer <= 10 && this.timer > 0) this.emit({ t: 'sfx', name: 'countdown', intensity: 0.3 });
            if (this.timer === 0) this.endRound('time');
          }
        }
        if (this.training) for (const f of this.f) { if (f.busy === false) { f.hp = Math.min(f.maxHp, f.hp + 8); } f.meter = this.trainingMeter ? 200 : f.meter; }
        break;
      case 'ko':
        // slow motion for the KO blow, then the winner celebrates
        this.timeScale = this.pt < 70 ? 0.35 : 1;
        if (this.pt === 90) {
          const w = this.ko.winner;
          if (w !== null) this.f[w].setState('win');
          this.emit({ t: 'roundResult', winner: w, perfect: this.ko.perfect, reason: this.ko.reason });
        }
        if (this.pt === 230) {
          if (this.wins[0] >= this.roundsToWin || this.wins[1] >= this.roundsToWin || this.round >= this.roundsToWin * 2 + 1) {
            const winner = this.wins[0] === this.wins[1] ? (this.f[0].hp >= this.f[1].hp ? 0 : 1) : this.wins[0] > this.wins[1] ? 0 : 1;
            this.phase = 'over';
            this.result = { winner, wins: this.wins.slice(), rounds: this.roundLog.slice() };
            this.emit({ t: 'matchOver', winner });
          } else {
            this.startRound();
          }
        }
        break;
    }
  }

  endRound(reason, loser = null) {
    if (this.phase !== 'fight') return;
    const [a, b] = this.f;
    let winner;
    if (reason === 'time') {
      const pa = a.hp / a.maxHp, pb = b.hp / b.maxHp;
      winner = Math.abs(pa - pb) < 0.001 ? null : pa > pb ? 0 : 1;
      this.emit({ t: 'announce', text: N_('TIME!') });
      this.emit({ t: 'sfx', name: 'timeUp' });
      for (const f of this.f) if (!f.busy) f.setState('stand');
    } else {
      winner = loser === 0 ? 1 : 0;
      if (a.hp <= 0 && b.hp <= 0) winner = null;
      this.emit({ t: 'announce', text: winner === null ? N_('DOUBLE K.O.') : N_('K.O.'), big: true });
    }
    if (winner !== null) this.wins[winner]++;
    const perfect = winner !== null && this.f[winner].hp >= this.f[winner].maxHp;
    this.roundLog.push({ winner, reason, perfect, timeLeft: this.timer, hp: this.f.map((f) => f.hp / f.maxHp) });
    this.ko = { winner, reason, perfect };
    this.phase = 'ko';
    this.pt = 0;
  }

  // --- decisions --------------------------------------------------------------------------------

  think(f, o, canAct) {
    f.t++;
    if (f.blendT < 99) f.blendT++;
    const buf = f.buf;
    const d = buf.dirNow;
    switch (f.state) {
      case 'intro': return;
      case 'win': f.vx = 0; return;
      case 'ko': return;
      case 'stand': case 'crouch': case 'walkF': case 'walkB': case 'guard': case 'guardLow': {
        if (!canAct) { if (f.state !== 'stand' && this.phase !== 'ko') f.setState('stand'); f.vx = 0; return; }
        if (f.grounded) f.facing = o.x >= f.x ? 1 : -1;
        if (this.tryCommand(f, o, 4)) return;
        // dash: double tap with only neutral in between (so that motions
        // such as 236236 do not dash)
        if (d === 5) { if (f.lastTap.clean === false) f.lastTap.clean = true; }
        else if (d !== f.lastTap.dir) f.lastTap.clean = null;
        if (d !== f.prevDir && (d === 6 || d === 4)) {
          if (f.lastTap.dir === d && f.lastTap.clean && this.frame - f.lastTap.t < 14 && f.stamina >= 8) {
            f.stamina -= 8;
            f.setState(d === 6 ? 'dashF' : 'dashB');
            f.vx = (d === 6 ? 8.5 : -7.5) * f.facing;
            if (d === 4) f.vy = 3.5;
            this.sfx('dash', f.x, 0.4);
            this.emit({ t: 'dust', x: f.x, dir: -f.facing * (d === 6 ? 1 : -1) });
            f.prevDir = d; f.lastTap.t = -99;
            return;
          }
          f.lastTap = { dir: d, t: this.frame, clean: false };
        }
        f.prevDir = d;
        if (d >= 7) { f.setState('jumpSquat'); f.jumpDir = d === 9 ? 1 : d === 7 ? -1 : 0; f.vx = 0; return; }
        const threat = this.threatened(f, o);
        if (d <= 3) {
          f.vx = 0;
          if (d === 1 && threat) { if (f.state !== 'guardLow') f.setState('guardLow'); }
          else if (f.state !== 'crouch') f.setState('crouch');
          return;
        }
        const tired = f.stamina < 15 ? 0.75 : 1;
        if (d === 6) { if (f.state !== 'walkF') f.setState('walkF'); f.vx = f.def.stats.walk * f.facing * tired; }
        else if (d === 4) {
          if (threat) { if (f.state !== 'guard') f.setState('guard'); f.vx = 0; }
          else { if (f.state !== 'walkB') f.setState('walkB'); f.vx = -f.def.stats.back * f.facing * tired; }
        } else { if (f.state !== 'stand') f.setState('stand'); f.vx = 0; }
        return;
      }
      case 'jumpSquat':
        // specials (e.g. a 360 ending in up) cancel the jump start
        if (canAct && this.tryCommand(f, o, 3, true)) return;
        if (f.t >= 4) {
          f.setState('air');
          f.vy = -f.def.stats.jump;
          f.vx = f.jumpDir * 3.7 * f.facing;
          f.airAttackUsed = false;
          this.sfx('jump', f.x, 0.4);
          this.emit({ t: 'dust', x: f.x, dir: 0 });
        }
        return;
      case 'air':
        // a 360 that ends in up may jump before the button arrives: the
        // first frames of the jump still accept the command throw
        if (canAct && f.t <= 5 && f.y < 50) {
          for (const s of f.specials) {
            if (s.motion !== '360') continue;
            const pr = this.matchSpecial(f, s, 4);
            if (pr) { f.y = 0; f.vy = 0; f.vx = 0; this.startSpecial(f, o, s, pr); return; }
          }
        }
        if (canAct && !f.airAttackUsed) {
          // air specials, then air normals
          for (const s of f.specials) {
            if (!s.air) continue;
            const pr = this.matchSpecial(f, s, 3);
            if (pr) { this.startSpecial(f, o, s, pr); return; }
          }
          const p = buf.pressed(P_MASK | K_MASK, 3);
          if (p) {
            buf.consume(p.age, p.btn);
            const n = f.normals['j' + p.btn];
            f.airAttackUsed = true;
            this.startNormal(f, n, 'air');
          }
        }
        return;
      case 'land':
        if (f.t >= 4) f.setState('stand');
        return;
      case 'dashF': case 'dashB':
        f.vx *= 0.9;
        if (f.t >= 16 && f.grounded) { f.vx = 0; f.setState('stand'); }
        return;
      case 'attack': return this.thinkAttack(f, o, canAct);
      case 'special': return this.thinkSpecial(f, o, canAct);
      case 'hitstun':
        f.vx *= 0.88;
        if (f.t >= f.stunFrames) { f.comboTaken = 0; f.comboScale = 1; f.setState(f.crouchHit ? 'crouch' : 'stand'); }
        return;
      case 'blockstun':
        f.vx *= 0.86;
        if (f.t >= f.stunFrames) f.setState(f.crouchHit ? 'crouch' : 'stand');
        return;
      case 'airhit':
        return; // physics handles landing
      case 'knockdown':
        f.vx *= 0.8;
        if (f.t >= (f.hp <= 0 ? 9999 : 34)) { f.setState('getup'); f.inv = 30; }
        return;
      case 'getup':
        f.vx = 0;
        if (f.t >= 28) { f.comboTaken = 0; f.comboScale = 1; f.setState('stand'); f.inv = 4; }
        return;
      case 'dizzy':
        f.vx = 0;
        // mashing shortens the dizzy
        if (f.buf.pressed(P_MASK | K_MASK, 1)) f.t += 6;
        if (f.buf.dirNow !== f.prevDir) { f.t += 2; f.prevDir = f.buf.dirNow; }
        if (f.t >= 150) { f.stun = 0; f.setState('stand'); }
        return;
      case 'throwing': return this.thinkThrow(f, o);
      case 'thrown': return;
    }
  }

  /** Is an attack coming that holding back should block? */
  threatened(f, o) {
    const dist = Math.abs(o.x - f.x);
    if ((o.state === 'attack' || o.state === 'special') && dist < 320) return true;
    for (const p of this.projectiles) if (p.owner === o && Math.abs(p.x - f.x) < 300 && sign(f.x - p.x) === sign(p.vx || 1)) return true;
    return false;
  }

  /** Check specials, throws and normals; returns true if something started. */
  tryCommand(f, o, within, specialsOnly = false) {
    const buf = f.buf;
    // super first
    if (f.superMove && f.meter >= 100) {
      const pr = this.matchSpecial(f, f.superMove, within);
      if (pr) { this.startSpecial(f, o, f.superMove, pr); return true; }
    }
    // assisted specials: SP + direction
    const sp = buf.pressed(BIT.SP, within);
    if (sp) {
      buf.consume(sp.age, 'SP');
      const d = buf.dirNow;
      let move = null;
      if ((d === 2 || d === 1 || d === 3) && f.superMove && f.meter >= 100) move = f.superMove;
      else if (d === 6 || d === 3 || d === 9) move = f.specials[1];
      else if (d === 4 || d === 1 || d === 7) move = f.specials[2];
      else move = f.specials[0];
      if (move && move.air) move = f.specials.find((s) => !s.air) || move;
      if (move) { this.startSpecial(f, o, move, { btn: move.btn === 'K' ? 'HK' : 'HP', age: 0, assisted: true }); return true; }
    }
    for (const s of this.specialOrder(f)) {
      if (s.air) continue;
      const pr = this.matchSpecial(f, s, within);
      if (pr) { this.startSpecial(f, o, s, pr); return true; }
    }
    if (specialsOnly) return false;
    // throw: forward/back + HP close to a throwable opponent
    const hp = buf.pressed(BIT.HP, 2);
    const d = buf.dirNow;
    if (hp && (d === 6 || d === 4) && this.canThrow(f, o, 70)) {
      buf.consume(hp.age, 'HP');
      this.startThrow(f, o, d === 4);
      return true;
    }
    const p = buf.pressed(P_MASK | K_MASK, within);
    if (p) {
      buf.consume(p.age, p.btn);
      const crouch = d <= 3;
      this.startNormal(f, f.normals[(crouch ? 'c' : 's') + p.btn], crouch ? 'crouch' : 'stand');
      return true;
    }
    return false;
  }

  specialOrder(f) {
    if (!f._order) {
      const rank = { '360': 0, hcf: 1, hcb: 1, dp: 2, rdp: 2, cdu: 3, cbf: 3, qcf: 4, qcb: 4, mash: 5 };
      f._order = [...f.specials].sort((a, b) => (rank[a.motion] ?? 9) - (rank[b.motion] ?? 9));
    }
    return f._order;
  }

  /** Returns {btn, age} if the special's motion + button were entered. */
  matchSpecial(f, s, within) {
    const buf = f.buf;
    const mask = s.btn === 'P' ? P_MASK : s.btn === 'K' ? K_MASK : BIT[s.btn];
    const p = buf.pressed(mask, within);
    if (!p) return null;
    let ok;
    if (s.motion === 'mash') ok = buf.mashed(mask, 3, 22);
    else ok = MOTIONS[s.motion] && MOTIONS[s.motion](buf, p.age);
    if (!ok) return null;
    buf.consume(p.age, p.btn);
    return p;
  }

  canThrow(f, o, range) {
    return o.grounded && Math.abs(o.x - f.x) < range + o.dims.build * 20 && o.inv <= 0 &&
      ['stand', 'crouch', 'walkF', 'walkB', 'guard', 'guardLow', 'attack', 'dizzy', 'land'].includes(o.state) && o.state !== 'thrown';
  }

  startNormal(f, n, ctx) {
    f.move = { kind: 'normal', data: n, ctx, hitDone: false, connected: false, str: n.dmg > 60 ? 1 : 0 };
    f.setState('attack');
    if (ctx !== 'air') f.vx = 0;
    const heavy = n.dmg > 60;
    this.sfx(heavy ? 'whiffHeavy' : 'whiffLight', f.x, heavy ? 0.6 : 0.35);
    if (heavy && Math.random() < 0.35) this.sfx('grunt', f.x, 0.3);
  }

  thinkAttack(f, o, canAct) {
    const m = f.move, n = m.data;
    const total = n.st + n.ac + n.rc;
    if (m.ctx === 'air') {
      if (f.grounded) { f.move = null; f.setState('land'); return; }
      if (f.t >= total) { f.move = null; f.setState('air', true); }
      return;
    }
    // mash specials (e.g. a lariat on the third punch) cancel the normals
    // the first presses produced, hit or whiff
    if (canAct && f.t < total) {
      for (const s of f.specials) {
        if (s.motion !== 'mash') continue;
        const pr = this.matchSpecial(f, s, 3);
        if (pr) { this.startSpecial(f, o, s, pr); return; }
      }
    }
    // cancels: after the attack connected (hit or block)
    if (m.connected && canAct && f.t >= n.st && f.t < n.st + n.ac + Math.min(10, n.rc)) {
      if (this.tryCommand(f, o, 6, true)) return;
      if (n.chain && n.chain.length) {
        const p = f.buf.pressed(P_MASK | K_MASK, 4);
        if (p) {
          const crouch = f.buf.dirNow <= 3;
          const key = (crouch ? 'c' : 's') + p.btn;
          if (n.chain.includes(key)) {
            f.buf.consume(p.age, p.btn);
            this.startNormal(f, f.normals[key], crouch ? 'crouch' : 'stand');
            return;
          }
        }
      }
    }
    if (f.t >= total) {
      f.move = null;
      // buffered follow-up (links)
      if (canAct && this.tryCommand(f, o, 6)) return;
      f.setState(f.buf.dirNow <= 3 ? 'crouch' : 'stand');
    }
  }

  // --- specials ----------------------------------------------------------------------------------

  startSpecial(f, o, s, pr) {
    const heavy = pr.btn === 'HP' || pr.btn === 'HK';
    const k = heavy ? 1 : 0;
    const isSuper = !!s.isSuper;
    const cost = isSuper ? 0 : 10;
    if (!isSuper && f.stamina < cost) {
      // too tired: the special fizzles
      this.emit({ t: 'text', text: N_('TIRED!'), side: f.side, color: '#8fd' });
      this.sfx('menuError', f.x, 0.3);
      f.stamina = Math.max(0, f.stamina - 2);
      return false;
    }
    if (s.kind === 'projectile' && this.projectiles.some((p) => p.owner === f && !p.dead && !p.beam)) {
      // one projectile on screen at a time: do a normal instead
      return false;
    }
    f.stamina -= cost;
    const pick = (v) => (Array.isArray(v) ? v[k] : v);
    f.move = {
      kind: isSuper ? 'super' : 'special', data: s, str: k, heavy,
      dmg: pick(s.dmg) || 0, vx: pick(s.vx) || 0, vy: pick(s.vy) || 0, hits: pick(s.hits) || 1,
      hitsDone: 0, nextHit: 0, connected: false, landed: false, spawned: 0, victimLocked: false,
    };
    f.setState('special');
    f.stats.specials++;
    if (isSuper) {
      f.meter -= 100;
      f.stats.supers++;
      this.superFreeze = 45;
      f.flash = 0;
      f.inv = 50;
      this.emit({ t: 'superFlash', side: f.side, name: s.name });
      this.sfx('superFlash', f.x, 1);
    } else {
      f.meter = Math.min(200, f.meter + 3);
      this.emit({ t: 'specialName', side: f.side, name: s.name });
      this.sfx('specialStart', f.x, 0.5);
    }
    if (s.inv) f.inv = Math.max(f.inv, s.inv);
    if (s.armor) f.armor = s.armor;
    if (s.kind !== 'dive') f.vx = 0;
    if (s.kind === 'dive') { f.vx = f.move.vx * f.facing; f.vy = -f.move.vy; f.airAttackUsed = true; }
    if (s.kind === 'overhead') { f.vy = 7.5; f.vx = f.move.vx * f.facing; }
    if (s.kind === 'teleport') { f.move.from = f.x; }
    if (Math.random() < 0.6) this.sfx('grunt', f.x, 0.5);
    return true;
  }

  thinkSpecial(f, o, canAct) {
    const m = f.move, s = m.data;
    const t = f.t;
    const st = s.st || 6;
    const end = (rc = s.rc || 18) => { m.recoverAt = m.recoverAt ?? t; return t - m.recoverAt >= rc; };
    const finish = () => { f.move = null; f.armor = 0; f.setState(f.grounded ? (f.buf.dirNow <= 3 ? 'crouch' : 'stand') : 'air', !f.grounded); if (!f.grounded) f.airAttackUsed = true; };
    switch (s.kind) {
      case 'projectile': case 'beam': case 'barrage': {
        if (t === st) this.spawnProjectile(f, s, m);
        if (s.kind === 'barrage' && t > st && t < st + 40 && (t - st) % 8 === 0) this.spawnProjectile(f, s, m);
        if (s.kind === 'beam') { if (t >= st + 50 && end(s.rc)) finish(); }
        else if (t >= st + (s.kind === 'barrage' ? 40 : 0) && end(s.rc)) finish();
        return;
      }
      case 'whip': {
        if (t >= st + s.ac && end(s.rc)) finish();
        return;
      }
      case 'rising': case 'flip': {
        if (t === st) {
          f.vy = -m.vy; f.vx = (s.kind === 'flip' ? -1.5 : m.vx) * f.facing;
          this.emit({ t: 'dust', x: f.x, dir: 0 });
          this.sfx(s.kind === 'flip' ? 'whiffHeavy' : 'whiffHeavy', f.x, 0.7);
        }
        if (t > st && f.grounded && f.vy <= 0) {
          if (!m.landed) { m.landed = true; m.recoverAt = t; f.vx = 0; this.sfx('land', f.x, 0.4); }
          if (end(s.rc)) finish();
        }
        return;
      }
      case 'spin': {
        const dur = s.ac || 30;
        if (t === st && !s.ground) { f.vy = s.rise ? 7 : 4.2; }
        if (t >= st && t < st + dur) {
          f.vx = m.vx * f.facing;
          if (!s.ground && f.y > 30) f.vy = Math.max(f.vy, s.rise ? 0.4 : 0.15);
          if ((t - st) % 10 === 0) this.sfx('whiffLight', f.x, 0.4);
        }
        if (t >= st + dur) {
          f.vx *= 0.8;
          if (f.grounded && end(s.rc)) finish();
        }
        return;
      }
      case 'rush': case 'rushCombo': {
        const dur = s.ac || 18;
        if (m.victimLocked) return this.thinkRushCombo(f, o);
        if (t >= st && t < st + dur && !m.connected) {
          f.vx = m.vx * f.facing;
          if (s.teleport && t === st) { f.alpha = 0.2; }
          if (t % 4 === 0) this.emit({ t: 'dust', x: f.x, dir: -f.facing });
        } else f.vx *= 0.75;
        if (t >= st + dur || m.connected) { f.alpha = 1; if (end(s.rc)) finish(); }
        return;
      }
      case 'flurry': case 'aura': {
        if (t >= st + s.ac && end(s.rc)) finish();
        if (s.kind === 'aura' && t % 6 === 0 && t < st + s.ac) this.sfx('stun', f.x, 0.35);
        return;
      }
      case 'grab': {
        if (t === st) {
          const range = s.range + (s.whip ? 0 : 10);
          if (this.canThrow(f, o, range) || (s.whip && o.grounded && Math.abs(o.x - f.x) < range && !o.busy)) {
            this.startThrow(f, o, false, s, m);
            return;
          }
          this.sfx('throwWhiff', f.x, 0.5);
        }
        if (t > st && end(s.rc)) finish();
        return;
      }
      case 'teleport': {
        const vanish = st, back = st + 14;
        if (t === vanish) { f.alpha = 0; f.inv = 18; this.sfx('dash', f.x, 0.6); this.emit({ t: 'smoke', x: f.x, y: FLOOR - 120 }); }
        if (t === back) {
          let nx;
          if (s.behind) nx = o.x + o.facing * -1 * 0 + (o.x > f.x ? 1 : -1) * 90;
          else nx = f.x + m.str * 0 + (Array.isArray(s.dist) ? s.dist[m.str] : s.dist) * f.facing;
          f.x = clamp(nx, 60, WORLD_W - 60);
          f.alpha = 1;
          f.facing = o.x >= f.x ? 1 : -1;
          this.emit({ t: 'smoke', x: f.x, y: FLOOR - 120 });
        }
        if (t > back && end(s.rc)) finish();
        return;
      }
      case 'counter': {
        if (t >= st + s.ac && end(s.rc)) finish();
        return;
      }
      case 'overhead': {
        if (t > 3 && f.grounded) {
          if (!m.landed) { m.landed = true; m.recoverAt = t; f.vx = 0; this.emit({ t: 'dust', x: f.x, dir: 0 }); this.emit({ t: 'shake', amt: 3 }); }
          if (end(s.rc)) finish();
        }
        return;
      }
      case 'dive': {
        if (f.grounded) {
          if (!m.landed) { m.landed = true; m.recoverAt = t; f.vx = 0; }
          if (end(12)) finish();
        }
        return;
      }
    }
  }

  thinkRushCombo(f, o) {
    const m = f.move, s = m.data;
    m.lt = (m.lt || 0) + 1;
    f.vx = 0; o.vx = 0;
    o.x = clamp(f.x + f.facing * (f.dims.H * 0.28 + o.dims.H * 0.12), 40, WORLD_W - 40);
    const gap = 7;
    if (m.lt % gap === 0 && m.hitsDone < m.hits) {
      m.hitsDone++;
      const last = m.hitsDone >= m.hits;
      m.alt = !m.alt;
      if (s.teleport) { f.x = clamp(o.x + (m.alt ? 1 : -1) * 90, 40, WORLD_W - 40); f.facing = o.x >= f.x ? 1 : -1; }
      this.applyHit(f, o, {
        dmg: s.dmg, hs: 30, bs: 0, push: 0, lvl: 'mid', kd: last, launch: last ? -14 : 0, power: last ? 1 : 0.7, style: 'super',
        x: o.x - f.facing * 20, y: FLOOR - o.y - o.dims.H * (0.5 + Math.random() * 0.25), unblockable: true, isSuper: true, noScale: false,
      });
      if (last) { m.victimLocked = false; m.connected = true; m.recoverAt = f.t; f.alpha = 1; }
    }
  }

  spawnProjectile(f, s, m) {
    const j = f.j;
    const hand = j ? f.toWorld([(j.fistF[0] + j.fistB[0]) / 2, (j.fistF[1] + j.fistB[1]) / 2]) : [f.x + f.facing * 60, FLOOR - f.y - 160];
    const isBeam = s.kind === 'beam';
    const st = s.proj || {};
    const pick = (v) => (Array.isArray(v) ? v[m.str] : v);
    let p;
    if (isBeam) {
      p = new Projectile({ owner: f, beam: true, x: hand[0] + f.facing * 20, y: hand[1], vx: 0, vy: 0, r: s.r || 48, dmg: s.dmg, style: s.style || 'orb',
        color: f.def.fx, life: 50, hitsLeft: s.hits || 6, hitGap: 6, facing: f.facing, len: 0, isSuper: true });
    } else if (s.kind === 'barrage') {
      const dist = 140 + m.spawned * 90;
      p = new Projectile({ owner: f, x: hand[0], y: hand[1], vx: f.facing * dist / 34, vy: -9, grav: 0.55, r: 26, dmg: s.dmg, style: s.style || 'grenade',
        color: f.def.fx, life: 120, hitsLeft: 1, arc: true, isSuper: true, explode: true });
    } else {
      const sp = pick(st.speed) || 8;
      p = new Projectile({ owner: f, x: hand[0] + f.facing * 10, y: st.ground ? FLOOR - 30 : hand[1], vx: f.facing * sp, vy: st.arc ? -6.5 : 0, grav: st.arc ? 0.3 : 0,
        r: st.r || 24, dmg: st.dmg || 70, style: st.style || 'orb', color: f.def.fx, life: 160, hitsLeft: st.hits || 1, hitGap: 10, stun: st.stun || 0,
        arc: !!st.arc, ground: !!st.ground, heavy: m.heavy, explode: st.style === 'grenade' });
    }
    m.spawned++;
    this.projectiles.push(p);
    this.sfx(isBeam ? 'super' : 'fireball', f.x, isBeam ? 1 : 0.6);
  }

  // --- throws ----------------------------------------------------------------------------------

  startThrow(f, o, back, special = null, m = null) {
    // throw tech: the defender pressed a throw at nearly the same time
    if (!special && o.buf.pressed(BIT.HP, 5) && (o.buf.dirNow === 4 || o.buf.dirNow === 6) && o.state !== 'dizzy') {
      this.emit({ t: 'text', text: N_('TECH!'), side: o.side, color: '#9cf' });
      this.sfx('parry', (f.x + o.x) / 2, 0.6);
      f.vx = -6 * f.facing; o.vx = -6 * o.facing;
      f.setState('blockstun'); f.stunFrames = 14; o.setState('blockstun'); o.stunFrames = 14;
      return;
    }
    f.move = { kind: 'throw', back, special, data: special || { dmg: 120, throwPose: 'toss' }, dmg: special ? m.dmg : 120, connected: true };
    if (m && special && special.isSuper) f.move.isSuper = true;
    f.setState('throwing');
    o.setState('thrown');
    o.move = null;
    o.comboTaken = 0;
    o.vx = 0; o.vy = 0;
    f.vx = 0;
    this.sfx('throw', f.x, 0.7);
    if (special && special.whip) this.emit({ t: 'whip', from: f.side, x1: f.x, x2: o.x });
  }

  thinkThrow(f, o) {
    const m = f.move;
    const t = f.t;
    const slam = (m.data.throwPose || 'toss') === 'slam';
    const kneeT = (m.data.throwPose || '') === 'knee';
    // the victim is carried by the thrower's hands
    if (t < 26) {
      const j = f.j;
      const hand = j ? f.toWorld(j.fistF) : [f.x + f.facing * 60, FLOOR - f.y - 150];
      const lift = slam ? clamp(t / 18, 0, 1) : clamp(t / 22, 0, 1);
      const tx = m.back ? lerp(hand[0], f.x - f.facing * 40, lift) : hand[0] + f.facing * 10;
      o.x = lerp(o.x, tx, 0.35);
      o.y = Math.max(0, slam ? lift * 120 : kneeT ? 0 : lift * 60);
      o.facing = -f.facing;
    }
    if (t === 26) {
      const back = m.back;
      const dmg = m.dmg;
      if (back) { f.facing = -f.facing; }
      this.applyHit(f, o, { dmg, hs: 0, bs: 0, push: 0, lvl: 'mid', kd: true, launch: slam ? -4 : -9, launchX: slam ? 2 : 6, power: 1, style: 'throw',
        x: o.x, y: FLOOR - o.y - 60, unblockable: true, isThrow: true, isSuper: !!m.isSuper });
      if (slam) { this.emit({ t: 'shake', amt: 14 }); this.sfx('bodyFall', o.x, 1); this.emit({ t: 'dust', x: o.x, dir: 0, big: true }); }
    }
    if (t >= 26 + (m.special ? m.special.rc || 30 : 22)) { f.move = null; f.setState('stand'); }
  }

  // --- physics ------------------------------------------------------------------------------------

  physics(f, o) {
    if (f.state === 'thrown') return;
    const air = !f.grounded || f.vy > 0;
    if (air) {
      f.vy -= GRAV * (f.state === 'airhit' ? 0.85 : 1);
      f.y += f.vy;
    }
    f.x += f.vx;
    if (f.y <= 0 && air) {
      f.y = 0;
      const vy = f.vy;
      f.vy = 0;
      this.onLand(f, o, vy);
    }
    f.x = clamp(f.x, 45, WORLD_W - 45);
    // the two fighters must stay on screen together
    const maxD = this.viewW - 130;
    if (Math.abs(f.x - o.x) > maxD) f.x = o.x + sign(f.x - o.x) * maxD;
  }

  onLand(f, o, vy) {
    switch (f.state) {
      case 'air': f.setState('land'); f.vx = 0; this.sfx('land', f.x, 0.25); this.emit({ t: 'dust', x: f.x, dir: 0 }); f.facing = o.x >= f.x ? 1 : -1; break;
      case 'attack': if (f.move && f.move.ctx === 'air') { f.move = null; f.setState('land'); f.vx = 0; f.facing = o.x >= f.x ? 1 : -1; } break;
      case 'airhit':
        if (vy < -9 && !f.bounced && f.hp > 0) {
          // floor bounce
          f.bounced = true; f.vy = -vy * 0.35; f.y = 0.1; f.vx *= 0.6;
          this.emit({ t: 'shake', amt: 6 }); this.sfx('bodyFall', f.x, 0.8); this.emit({ t: 'dust', x: f.x, dir: 0, big: true });
          return;
        }
        f.bounced = false;
        f.setState('knockdown'); f.vx *= 0.5;
        this.sfx('bodyFall', f.x, 0.7); this.emit({ t: 'dust', x: f.x, dir: 0, big: true }); this.emit({ t: 'shake', amt: 4 });
        if (f.hp <= 0) f.setState('ko');
        break;
      case 'ko':
        this.sfx('bodyFall', f.x, 0.9); this.emit({ t: 'dust', x: f.x, dir: 0, big: true }); this.emit({ t: 'shake', amt: 6 });
        f.vx *= 0.3;
        f.koLanded = true;
        break;
      case 'dashB': f.vx *= 0.4; break;
      case 'hitstun': break;
    }
  }

  separate(a, b) {
    if (a.state === 'thrown' || b.state === 'thrown' || a.state === 'ko' || b.state === 'ko') return;
    const wa = a.dims.H * 0.1 * Math.sqrt(a.dims.build), wb = b.dims.H * 0.1 * Math.sqrt(b.dims.build);
    const overlapY = Math.abs(a.y - b.y) < Math.max(a.dims.H, b.dims.H) * 0.55;
    const dx = b.x - a.x;
    const minD = wa + wb;
    if (overlapY && Math.abs(dx) < minD) {
      const push = (minD - Math.abs(dx)) / 2;
      const s = dx === 0 ? (a.facing > 0 ? 1 : -1) : sign(dx);
      a.x -= s * push; b.x += s * push;
      // in a corner, the one against the wall stays put
      for (const [p, q] of [[a, b], [b, a]]) {
        if (p.x < 45) { q.x += 45 - p.x; p.x = 45; }
        if (p.x > WORLD_W - 45) { q.x -= p.x - (WORLD_W - 45); p.x = WORLD_W - 45; }
      }
    }
  }

  // --- poses ---------------------------------------------------------------------------------------

  updatePose(f, frozen = false) {
    if (frozen && f.pose) { f.j = solve(f.pose, f.dims, f.j); return; }
    const b = f.book;
    const t = f.t;
    let p;
    const tmp = f._tmp || (f._tmp = { v: new Float32Array(17), hF: 'fist', hB: 'fist', face: 'normal' });
    switch (f.state) {
      case 'stand': p = b.sample('idle', this.frame + f.side * 7, tmp); break;
      case 'walkF': p = b.sample('walkF', t, tmp); break;
      case 'walkB': p = b.sample('walkB', t, tmp); break;
      case 'crouch': p = b.sample('crouch', t, tmp); break;
      case 'guard': p = b.sample('block', t, tmp); break;
      case 'guardLow': p = b.sample('blockLow', t, tmp); break;
      case 'jumpSquat': p = b.sample('jumpSquat', t, tmp); break;
      case 'air': {
        if (f.flips && f.jumpDir !== 0 && f.vy !== 0) {
          p = b.sample('jumpFlip', 0, tmp);
          const air = 2 * f.def.stats.jump / GRAV;
          const u = clamp(t / air, 0, 1);
          p.v[14] = u < 0.12 || u > 0.88 ? 0 : (u - 0.12) / 0.76 * Math.PI * 2 * f.jumpDir;
        } else p = b.sample('jump', t, tmp);
        break;
      }
      case 'land': p = b.sample('land', t, tmp); break;
      case 'dashF': p = b.sample('dashF', t, tmp); break;
      case 'dashB': p = b.sample('dashB', t, tmp); break;
      case 'attack': {
        const n = f.move.data;
        p = b.sampleAttack(n.pose, f.move.ctx, t, n.st, n.ac, n.rc, tmp);
        break;
      }
      case 'special': p = this.specialPose(f, tmp); break;
      case 'hitstun': p = b.sample(f.crouchHit ? 'hitCrouch' : f.hitLow ? 'hitLow' : 'hitHigh', t, tmp); break;
      case 'blockstun': p = b.sample(f.crouchHit ? 'blockLow' : 'block', t + 3, tmp); break;
      case 'airhit': {
        p = b.sample('air', t, tmp);
        p.v[14] = -clamp(t / 30, 0, 1) * 0.5 + (f.spinHit ? -t * 0.25 : 0);
        break;
      }
      case 'knockdown': p = b.sample('lie', t + 10, tmp); break;
      case 'getup': p = b.sample('getup', t, tmp); break;
      case 'dizzy': p = b.sample('stun', t, tmp); break;
      case 'ko': p = f.grounded && f.koLanded ? b.sample('lie', 20, tmp) : b.sample('ko', t, tmp); break;
      case 'win': p = b.sample(f.victoryAnim, t, tmp); break;
      case 'intro': p = b.sample('intro', t, tmp); break;
      case 'throwing': {
        const thr = f.move && f.move.data.throwPose || 'toss';
        p = b.sampleAttack(t < 10 ? 'grab' : thr, 'stand', t < 10 ? t : t - 10, t < 10 ? 8 : 12, 4, 30, tmp);
        break;
      }
      case 'thrown': {
        p = b.sample('thrown', t, tmp);
        p.v[14] = -clamp(t / 26, 0, 1) * 1.4;
        break;
      }
      default: p = b.sample('idle', t, tmp);
    }
    // blend from the previous pose after a state change
    if (f.blendFrom && f.blendT < f.blendN) {
      f.pose = blendPose(f.blendFrom, p, (f.blendT + 1) / (f.blendN + 1), f.pose);
    } else f.pose = copyPose(p, f.pose);
    f.pose.breath = this.frame * 0.05 + f.side;
    f.j = solve(f.pose, f.dims, f.j);
  }

  specialPose(f, tmp) {
    const m = f.move, s = m.data, b = f.book, t = f.t;
    const st = s.st || 6;
    switch (s.kind) {
      case 'projectile': case 'beam': case 'barrage': case 'whip': return b.sampleAttack(s.pose, 'stand', t, st, s.kind === 'beam' ? 50 : s.kind === 'whip' ? s.ac : 8, s.rc, tmp);
      case 'rising': {
        const p = b.sampleAttack(s.pose, 'stand', t, st, 999, 1, tmp);
        if (!f.grounded && f.vy < -2) { const p2 = b.sample('jump', 30, f._tmp2 || (f._tmp2 = { v: new Float32Array(17) })); return blendPose(p, p2, clamp((-f.vy - 2) / 6, 0, 1), tmp); }
        return m.landed ? b.sample('land', t - m.recoverAt, tmp) : p;
      }
      case 'flip': {
        const p = b.sampleAttack(s.pose, 'stand', t, st, 999, 1, tmp);
        if (t > st && !m.landed) p.v[14] = -clamp((t - st) / 34, 0, 1) * Math.PI * 2;
        return m.landed ? b.sample('land', t - m.recoverAt, tmp) : p;
      }
      case 'spin': {
        const dur = s.ac || 30;
        const p = b.sampleAttack(s.pose, 'stand', t, st, dur, s.rc, tmp);
        if (t >= st && t < st + dur) p.v[15] = Math.cos((t - st) * 0.55);
        return p;
      }
      case 'rush': case 'rushCombo': {
        if (m.victimLocked) {
          const poses = s.kind === 'rushCombo' ? [s.pose, m.alt ? 'cross' : 'roundhouse'] : [s.pose];
          const name = poses[(m.hitsDone + (m.alt ? 1 : 0)) % poses.length];
          return b.sampleAttack(name, 'stand', (m.lt % 7) + 3, 3, 3, 1, tmp);
        }
        return b.sampleAttack(s.pose, s.ctx || 'stand', t, st, (s.ac || 18), s.rc, tmp);
      }
      case 'flurry': {
        const poses = s.poses || ['flurryA', 'flurryB'];
        if (t < st) return b.sampleAttack(poses[0], 'stand', t, st, 1, 1, tmp);
        if (t < st + s.ac) {
          const per = 5;
          const k = Math.floor((t - st) / per);
          return b.sampleAttack(poses[k % poses.length], 'stand', ((t - st) % per) + 2, 2, 2, 1, tmp);
        }
        return b.sampleAttack(poses[0], 'stand', t - st - s.ac + 5, 1, 4, s.rc, tmp);
      }
      case 'aura': return b.sampleAttack(s.pose, 'stand', t, st, s.ac, s.rc, tmp);
      case 'grab': return b.sampleAttack(s.pose, 'stand', t, st, 6, s.rc, tmp);
      case 'teleport': return b.sampleAttack(s.pose, 'stand', t, st, 14, s.rc, tmp);
      case 'counter': return b.sampleAttack(s.pose, 'stand', t, st, s.ac, s.rc, tmp);
      case 'overhead': return b.sampleAttack(s.pose, f.grounded && m.landed ? 'stand' : 'air', m.landed ? (s.st + s.ac + (t - m.recoverAt)) : Math.min(t, s.st + 2), s.st, s.ac, s.rc, tmp);
      case 'dive': return b.sampleAttack(s.pose, 'air', Math.min(t, 8), 4, 99, 1, tmp);
    }
    return b.sample('idle', t, tmp);
  }

  // --- hits ---------------------------------------------------------------------------------------

  /** Active hitboxes of a fighter this frame: [{x, y, r, data}] */
  hitboxes(f) {
    const m = f.move;
    if (!m || !f.j) return [];
    const t = f.t;
    if (f.state === 'attack') {
      const n = m.data;
      if (m.hitDone || t < n.st || t >= n.st + n.ac) return [];
      const p = this.limbPos(f, n.hit.limb);
      return [{ x: p[0], y: p[1], r: n.hit.r * f.dims.H / 300, normal: true }];
    }
    if (f.state !== 'special') return [];
    const s = m.data;
    const st = s.st || 6;
    const limb = s.limb || defaultLimb(s.pose);
    const r = (s.r || 24) * f.dims.H / 300;
    const ready = () => t >= m.nextHit && m.hitsDone < m.hits;
    switch (s.kind) {
      case 'rising': case 'flip':
        if (t >= st && t < st + (s.ac || 14) && ready()) return [{ x: this.limbPos(f, limb)[0], y: this.limbPos(f, limb)[1], r: 30 * f.dims.H / 300 }];
        return [];
      case 'spin': {
        const dur = s.ac || 30;
        if (t >= st && t < st + dur && ready()) {
          const j = f.j;
          const c = f.toWorld(j.hip);
          const reach = f.dims.H * (s.pose === 'lariat' ? 0.42 : 0.38) + (s.whip ? 50 : 0);
          return [{ x: c[0] + f.facing * reach * 0.6, y: c[1] - f.dims.H * 0.12, r: reach * 0.7 }];
        }
        return [];
      }
      case 'rush': case 'rushCombo':
        if (m.victimLocked) return [];
        if (t >= st && t < st + (s.ac || 18) && ready() && !m.connected) { const p = this.limbPos(f, limb); return [{ x: p[0], y: p[1], r: 32 * f.dims.H / 300 }]; }
        return [];
      case 'flurry':
        if (t >= st && t < st + s.ac && ready()) { const p = this.limbPos(f, limb); return [{ x: p[0] + f.facing * 10, y: p[1], r: 34 * f.dims.H / 300 }]; }
        return [];
      case 'aura':
        if (t >= st && t < st + s.ac && ready()) { const c = f.toWorld([f.j.hip[0], f.j.hip[1] - f.dims.torso * 0.5]); return [{ x: c[0], y: c[1], r: (s.r || 90) * f.dims.H / 300 }]; }
        return [];
      case 'whip':
        if (t >= st && t < st + s.ac && ready()) {
          const p = this.limbPos(f, 'fistF');
          const reach = Array.isArray(s.reach) ? s.reach[m.str] : s.reach;
          const tip = [f.x + f.facing * reach, p[1] + 10];
          m.whipTip = tip;
          return [{ x: tip[0] - f.facing * 25, y: tip[1], r: 30 }, { x: (p[0] + tip[0]) / 2, y: (p[1] + tip[1]) / 2, r: 22 }];
        }
        return [];
      case 'overhead':
        if (m.landed && t - m.recoverAt < (s.ac || 5) && ready()) { const p = this.limbPos(f, limb); return [{ x: p[0], y: p[1], r: 30 }]; }
        if (!m.landed && t > s.st - 2 && f.vy < 0 && ready()) { const p = this.limbPos(f, limb); return [{ x: p[0], y: p[1], r: 26 }]; }
        return [];
      case 'dive':
        if (!f.grounded && ready()) { const p = this.limbPos(f, limb); return [{ x: p[0], y: p[1], r: 28 }]; }
        return [];
    }
    return [];
  }

  limbPos(f, limb) {
    const j = f.j;
    const map = { fistF: j.fistF, fistB: j.fistB, toeF: j.toeF, toeB: j.toeB, knF: j.knF, elF: j.elF, head: j.head, anF: j.anF };
    return f.toWorld(map[limb] || j.fistF);
  }

  attacks(f, o) {
    const boxes = this.hitboxes(f);
    if (!boxes.length) return;
    if (o.inv > 0 || o.state === 'knockdown' || o.state === 'getup' || o.state === 'thrown' || (o.state === 'ko' && o.grounded) || o.alpha === 0) return;
    const hurts = o.hurtboxes();
    for (const hb of boxes) {
      for (const c of hurts) {
        if (segDist(hb.x, hb.y, c[0], c[1], c[2], c[3]) <= hb.r + c[4]) {
          this.connect(f, o, hb);
          return;
        }
      }
    }
  }

  connect(f, o, hb) {
    const m = f.move;
    if (f.state === 'attack') {
      const n = m.data;
      m.hitDone = true;
      m.connected = true;
      this.applyHit(f, o, {
        dmg: n.dmg, hs: n.hs, bs: n.bs, push: n.push, lvl: n.lvl, kd: n.kd, launch: n.launch, power: n.dmg > 60 ? 0.8 : 0.4,
        style: /Kick|kick|sweep|Poke|Knee|knee/.test(n.pose) ? 'kick' : 'punch', x: hb.x, y: hb.y, normal: true, antiAir: n.antiAir,
      });
      return;
    }
    // special
    const s = m.data;
    const isSuper = m.kind === 'super';
    const last = m.hitsDone + 1 >= m.hits;
    m.hitsDone++;
    m.connected = true;
    const per = s.kind === 'spin' || s.kind === 'flurry' || s.kind === 'aura' ? Math.max(4, Math.floor((s.ac || 30) / Math.max(1, m.hits))) : 6;
    m.nextHit = f.t + per;
    if (s.kind === 'rushCombo' && o.state !== 'blockstun' && !this.wouldBlock(o, f, 'mid')) {
      m.victimLocked = true; m.lt = 0;
      f.vx = 0;
    }
    const multi = m.hits > 1;
    this.applyHit(f, o, {
      dmg: multi && s.kind !== 'rising' && s.kind !== 'flip' ? (Array.isArray(s.dmg) ? s.dmg[m.str] : s.dmg) : m.dmg / (s.kind === 'rising' || s.kind === 'flip' ? m.hits : 1),
      hs: multi && !last ? 22 : 24, bs: 16, push: multi && !last ? 2 : 10, lvl: s.lvl || (s.kind === 'overhead' || s.kind === 'dive' ? 'overhead' : 'mid'),
      kd: last && (s.kd || s.kind === 'rising' || s.kind === 'flip' || s.kind === 'spin' || s.kind === 'rush' && (m.heavy || s.armor)),
      launch: s.launch || (last && (s.kind === 'rising' || s.kind === 'flip') ? -12 : (multi && !last && !f.grounded ? -6 : 0)),
      power: isSuper ? 1 : 0.85, style: isSuper ? 'super' : s.kind === 'aura' ? 'electric' : 'special', x: hb.x, y: hb.y, chip: true, isSuper,
      keepAir: multi && !last,
    });
    if (s.kind === 'dive' && f.move) { f.vy = 7; f.vx = -3 * f.facing; }
  }

  /** Would `o` block an attack of `lvl` from `f` right now? */
  wouldBlock(o, f, lvl) {
    if (o.cpuAutoBlock === false) return false;
    const freeOrGuard = ['stand', 'crouch', 'walkB', 'guard', 'guardLow', 'blockstun'].includes(o.state);
    if (!freeOrGuard || !o.grounded) return false;
    const d = o.buf.dirNow;
    const back = d === 4 || d === 1 || d === 7;
    if (!back && o.state !== 'blockstun') return false;
    const low = d === 1 || (o.state === 'blockstun' && o.crouchHit && d !== 4 && d !== 7);
    if (lvl === 'low' && !low) return false;
    if (lvl === 'overhead' && low) return false;
    // facing must be toward the attacker
    return sign(f.x - o.x) === o.facing || Math.abs(f.x - o.x) < 5;
  }

  /**
   * Apply a hit from f to o. h: { dmg, hs, bs, push, lvl, kd, launch, power, style, x, y, chip, unblockable, isThrow, isSuper }
   */
  applyHit(f, o, h, proj = null) {
    if (this.phase !== 'fight' && this.phase !== 'ko') return;
    const att = f;
    // counter stance: a strike during the window is answered
    if (o.state === 'special' && o.move && o.move.data.kind === 'counter' && o.t >= (o.move.data.st || 3) && o.t < (o.move.data.st || 3) + o.move.data.ac && !proj && !h.isThrow) {
      o.move.connected = true;
      this.emit({ t: 'text', text: N_('COUNTER!'), side: o.side, color: '#ffd23f', big: true });
      this.sfx('parry', o.x, 1);
      this.freeze = 16;
      o.flash = 8;
      o.move.data = { ...o.move.data, kind: 'whip', ac: 0 };
      o.move.recoverAt = o.t;
      this.applyHit(o, f, { dmg: o.move.dmg || 130, hs: 30, bs: 0, push: 0, lvl: 'mid', kd: true, launch: -10, power: 1, style: 'special', x: f.x, y: FLOOR - f.y - f.dims.H * 0.6, unblockable: true });
      return;
    }
    const blocked = !h.unblockable && this.wouldBlock(o, att, h.lvl);
    const pan = o.x;
    if (blocked) {
      const chip = h.chip ? Math.max(1, Math.round(h.dmg * 0.12 * att.power)) : 0;
      if (chip) { o.hp = Math.max(this.training ? 1 : (o.hp - chip > 0 ? 1 : 0), o.hp - chip); }
      o.crouchHit = o.buf.dirNow === 1 || o.state === 'guardLow' || o.state === 'crouch';
      o.setState('blockstun');
      o.stunFrames = h.bs || 14;
      o.vx = -o.facing * (h.push || 7) * 0.9;
      o.stamina = Math.max(0, o.stamina - 2);
      att.meter = Math.min(200, att.meter + 2);
      o.meter = Math.min(200, o.meter + 3);
      this.freeze = Math.max(this.freeze, 6);
      this.emit({ t: 'hit', x: h.x, y: h.y, power: h.power * 0.6, blocked: true, style: h.style, color: att.def.fx, dir: att.facing });
      this.sfx('block', pan, 0.4 + h.power * 0.4);
      if (o.hp <= 0) this.knockout(att, o, h);
      return;
    }
    // counter hit: the victim was starting an attack
    const counter = (o.state === 'attack' || o.state === 'special') && o.move && o.t < ((o.move.data.st) || 5) && !h.isThrow;
    // combo bookkeeping
    const inCombo = o.state === 'hitstun' || o.state === 'airhit' || o.state === 'dizzy' || o.state === 'thrown';
    o.comboTaken = inCombo ? o.comboTaken + 1 : 1;
    const scale = h.isThrow ? 1 : clamp(1 - 0.12 * (o.comboTaken - 2), 0.3, 1);
    let dmg = h.dmg * att.power * o.taken * (o.comboTaken >= 2 ? scale : 1) * (counter ? 1.25 : 1);
    if (o.phase2) dmg *= 0.85;
    if (att.phase2) dmg *= 1.15;
    dmg = Math.max(1, Math.round(dmg));
    // armour absorbs a hit (bosses' charges)
    if (o.armor > 0 && !h.isThrow && !h.isSuper && o.state === 'special') {
      o.armor--;
      o.hp -= Math.round(dmg * 0.5);
      o.flash = 6;
      this.freeze = Math.max(this.freeze, 8);
      this.emit({ t: 'hit', x: h.x, y: h.y, power: h.power, blocked: true, style: 'armor', color: '#ffffff', dir: att.facing });
      this.sfx('block', pan, 0.9);
      if (o.hp <= 0) this.knockout(att, o, h);
      return;
    }
    if (this.training) dmg = Math.min(dmg, o.hp - 1);
    o.hp = Math.max(0, o.hp - dmg);
    // the megaboss's second phase: below 40 % health he powers up once a round
    if (o.def.mega && !o.phase2 && o.hp > 0 && o.hp < o.maxHp * 0.4 && !this.training) {
      o.phase2 = true;
      o.meter = 200;
      this.emit({ t: 'announce', text: N_('OVERLORD UNLEASHED'), big: true });
      this.emit({ t: 'sfx', name: 'rage', pan: 0, intensity: 1 });
      this.emit({ t: 'shake', amt: 10 });
      this.emit({ t: 'excite', v: 1 });
    }
    att.stats.damageDealt += dmg;
    att.stats.hits++;
    o.stats.perfect = false;
    if (o.comboTaken > att.stats.maxCombo) att.stats.maxCombo = o.comboTaken;
    if (o.comboTaken >= 2) this.emit({ t: 'combo', n: o.comboTaken, side: att.side });
    if (counter) this.emit({ t: 'text', text: N_('COUNTER HIT'), side: att.side, color: '#ff5050' });
    att.meter = Math.min(200, att.meter + (h.isSuper ? 0 : 5 + h.power * 5));
    o.meter = Math.min(200, o.meter + 2 + dmg * 0.03);
    o.flash = 5;
    o.move = h.keepAir && o.move ? o.move : null;
    o.armor = 0;
    o.alpha = 1;
    // stun / dizzy
    if (!h.isThrow && o.state !== 'dizzy') {
      o.stun += dmg * 0.55;
      o.stunDecay = 90;
    }
    const hitstop = h.isSuper ? 10 : h.power >= 0.8 ? 10 : 6;
    this.freeze = Math.max(this.freeze, hitstop);
    const sev = h.isSuper ? 'hitCritical' : h.power >= 0.8 ? 'hitHeavy' : h.power >= 0.55 ? 'hitMedium' : 'hitLight';
    this.sfx(sev, pan, h.power);
    if (Math.random() < 0.35 || h.power >= 0.8) this.sfx('hurt', pan, 0.4 + h.power * 0.3);
    this.emit({ t: 'hit', x: h.x, y: h.y, power: h.power, blocked: false, style: h.style, color: att.def.fx, dir: att.facing, counter });
    if (h.power >= 0.8) this.emit({ t: 'shake', amt: h.isSuper ? 10 : 6 });
    this.emit({ t: 'excite', v: h.power });
    if (o.hp <= 0) { this.knockout(att, o, h); return; }
    if (o.stun >= 420 && o.grounded && !h.kd && !h.launch) {
      o.setState('dizzy'); o.stun = 0; o.vx = 0;
      this.emit({ t: 'text', text: N_('DIZZY!'), side: o.side, color: '#ffd23f', big: true });
      this.sfx('stun', o.x, 0.8);
      return;
    }
    const airborne = !o.grounded || h.launch || h.kd;
    o.crouchHit = !airborne && (o.state === 'crouch' || o.buf.dirNow <= 3) && o.state !== 'dizzy';
    o.hitLow = h.lvl === 'low' || Math.random() < 0.4;
    if (h.kd && o.grounded && !h.launch && h.lvl === 'low') {
      // sweep: feet knocked out
      o.setState('airhit'); o.vy = 5; o.y = 0.5; o.vx = -att.facing * -1.5 * -1;
      o.vx = att.facing * 1.5;
      o.spinHit = false;
      return;
    }
    if (airborne) {
      o.setState('airhit');
      o.vy = h.launch ? -h.launch : (o.grounded ? 7 : Math.max(o.vy, 5));
      if (o.y < 1) o.y = 1;
      o.vx = att.facing * (h.launchX ?? (h.kd ? 4.5 : 2.5));
      o.spinHit = !!h.isSuper && h.kd;
      if (h.keepAir) { o.vy = Math.max(3.5, o.vy * 0.4); o.vx = att.facing * 1.2; }
      return;
    }
    o.setState('hitstun');
    o.stunFrames = (h.hs || 16) + (counter ? 6 : 0);
    if (o.stunFrames <= 0) o.stunFrames = 14;
    // pushback: in the corner the attacker is pushed instead
    const push = (h.push || 7) * 1.1;
    o.vx = -o.facing * push;
    if ((o.x < 70 || o.x > WORLD_W - 70) && !proj) att.vx = -att.facing * push * 0.8;
    if (proj) void proj;
  }

  knockout(att, o, h) {
    o.hp = 0;
    o.setState('ko');
    o.vy = 9; o.y = Math.max(o.y, 1);
    o.vx = att.facing * 5;
    o.koLanded = false;
    o.move = null;
    this.freeze = 28;
    this.emit({ t: 'shake', amt: 16 });
    this.emit({ t: 'ko', loser: o.side, x: o.x, y: FLOOR - o.y - o.dims.H * 0.6 });
    this.sfx('ko', o.x, 1);
    this.sfx('crowdCheer', this.camX, 0.8);
    this.endRound('ko', o.side);
    void h;
  }

  // --- projectiles --------------------------------------------------------------------------------

  updateProjectiles() {
    const P = this.projectiles;
    for (const p of P) {
      if (p.dead) continue;
      p.t++;
      if (p.hitCd > 0) p.hitCd--;
      if (p.beam) {
        const f = p.owner;
        p.len = Math.min(1500, p.len + 70);
        const j = f.j;
        const hand = j ? f.toWorld([(j.fistF[0] + j.fistB[0]) / 2, (j.fistF[1] + j.fistB[1]) / 2]) : [f.x, FLOOR - 150];
        p.x = hand[0] + f.facing * 10; p.y = hand[1];
        p.facing = f.facing;
        if (p.t > p.life || f.state !== 'special') p.dead = true;
      } else {
        p.x += p.vx; p.y += p.vy;
        if (p.grav) p.vy += p.grav;
        if (p.arc && p.y >= FLOOR - p.r * 0.6) {
          if (p.explode) { this.explode(p); continue; }
          p.y = FLOOR - p.r * 0.6; p.vy = -p.vy * 0.45; if (Math.abs(p.vy) < 2) { p.vy = 0; p.grav = 0; }
          p.vx *= 0.92;
          if (Math.abs(p.vx) < 0.8) p.life = Math.min(p.life, p.t + 12);
        }
        if (p.t > p.life || p.x < -100 || p.x > WORLD_W + 100 || p.x < this.camX - this.viewW / 2 - 120 || p.x > this.camX + this.viewW / 2 + 120) p.dead = true;
      }
    }
    // projectile clashes
    for (let i = 0; i < P.length; i++) {
      for (let k = i + 1; k < P.length; k++) {
        const a = P[i], b = P[k];
        if (a.dead || b.dead || a.owner === b.owner) continue;
        if (a.beam || b.beam) {
          const beam = a.beam ? a : b, other = a.beam ? b : a;
          if (beamHit(beam, other.x, other.y, other.r)) { other.dead = true; this.emit({ t: 'hit', x: other.x, y: other.y, power: 0.7, blocked: true, style: 'clash', color: other.color }); this.sfx('fireballClash', other.x, 0.7); }
          continue;
        }
        if (Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r) {
          a.hitsLeft--; b.hitsLeft--;
          if (a.hitsLeft <= 0) a.dead = true;
          if (b.hitsLeft <= 0) b.dead = true;
          this.emit({ t: 'hit', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, power: 0.8, blocked: true, style: 'clash', color: a.color });
          this.sfx('fireballClash', a.x, 0.8);
        }
      }
    }
    // projectile vs fighters
    for (const p of P) {
      if (p.dead || p.hitCd > 0) continue;
      const o = this.f[p.owner.side === 0 ? 1 : 0];
      if (o.inv > 0 || o.state === 'knockdown' || o.state === 'getup' || (o.state === 'ko' && o.grounded) || o.state === 'thrown' || o.alpha === 0) continue;
      const hurts = o.hurtboxes();
      let hit = false;
      for (const c of hurts) {
        if (p.beam) { if (beamHitSeg(p, c)) { hit = true; break; } }
        else if (segDist(p.x, p.y, c[0], c[1], c[2], c[3]) <= p.r * 0.85 + c[4]) { hit = true; break; }
      }
      if (!hit) continue;
      p.hitsLeft--;
      p.hitCd = p.hitGap || 8;
      const last = p.hitsLeft <= 0;
      if (p.explode) { this.explode(p); continue; }
      this.applyHit(p.owner, o, {
        dmg: p.dmg, hs: p.beam ? 20 : 22, bs: 16, push: p.beam ? 2 : 9, lvl: 'mid', kd: p.beam ? last : false, launch: p.beam && last ? -10 : 0,
        power: p.isSuper ? 1 : 0.75, style: 'projectile', x: p.beam ? o.x - p.facing * 20 : p.x, y: p.beam ? p.y : p.y, chip: true, isSuper: p.isSuper, keepAir: p.beam && !last,
      }, p);
      if (p.stun && o.state === 'hitstun') o.stunFrames += p.stun;
      if (last) { p.dead = true; this.emit({ t: 'burst', x: p.x, y: p.y, color: p.color, style: p.style }); }
    }
    this.projectiles = P.filter((p) => !p.dead);
  }

  explode(p) {
    p.dead = true;
    this.emit({ t: 'burst', x: p.x, y: p.y, color: p.color, style: 'explosion', big: true });
    this.emit({ t: 'shake', amt: 7 });
    this.sfx('fireballHit', p.x, 1);
    const o = this.f[p.owner.side === 0 ? 1 : 0];
    if (o.inv > 0 || o.state === 'knockdown' || o.state === 'getup' || o.state === 'ko') return;
    const cx = o.x, cy = FLOOR - o.y - o.dims.H * 0.4;
    if (Math.hypot(cx - p.x, (cy - p.y) * 0.6) < 120) {
      this.applyHit(p.owner, o, { dmg: p.dmg, hs: 22, bs: 16, push: 8, lvl: 'mid', kd: true, launch: -9, power: 0.9, style: 'projectile', x: cx, y: cy, chip: true, isSuper: p.isSuper }, p);
    }
  }

  camera() {
    const [a, b] = this.f;
    const target = clamp((a.x + b.x) / 2, this.viewW / 2, WORLD_W - this.viewW / 2);
    this.camX += (target - this.camX) * 0.15;
    const hy = Math.max(a.y, b.y);
    this.camY = -Math.max(0, hy - 120) * 0.35;
  }
}

const NEUTRAL = { up: false, down: false, left: false, right: false, LP: false, HP: false, LK: false, HK: false, SP: false, START: false };

function defaultLimb(pose) {
  if (/kick|Kick|sweep|Poke|backflip|spin|dive|stomp/i.test(pose)) return 'toeF';
  if (/knee/.test(pose)) return 'knF';
  if (/elbow/.test(pose)) return 'elF';
  if (/headbutt/.test(pose)) return 'head';
  return 'fistF';
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

function beamHit(b, x, y, r) {
  const x0 = b.x, x1 = b.x + b.facing * b.len;
  const lo = Math.min(x0, x1), hi = Math.max(x0, x1);
  return x + r > lo && x - r < hi && Math.abs(y - b.y) < b.r + r;
}
function beamHitSeg(b, c) {
  const x0 = b.x, x1 = b.x + b.facing * b.len;
  const lo = Math.min(x0, x1), hi = Math.max(x0, x1);
  const cx = (c[0] + c[2]) / 2, cy = (c[1] + c[3]) / 2;
  const half = Math.abs(c[1] - c[3]) / 2 + c[4];
  return cx + c[4] > lo && cx - c[4] < hi && Math.abs(cy - b.y) < b.r * 0.8 + half;
}

export { segDist };
