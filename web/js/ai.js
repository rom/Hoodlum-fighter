// CPU opponent. It does not call moves directly: it plays a virtual pad,
// so its specials go through the same input buffer and motion parser as a
// human's (a quarter circle takes it a few frames, like a player). The
// difficulty profile sets reaction time, how often it blocks, anti-airs,
// combos and zones, and how fast its hands are.

import { WORLD_W } from './engine.js';

export const PROFILES = {
  supereasy: { react: 42, block: 0.04, lowBlock: 0.2, antiAir: 0.04, special: 0.12, combo: 0.0, aggro: 0.3, throwP: 0.02, jump: 0.12, sup: 0.15, speed: 4, idle: 0.45, punish: 0.0 },
  easy:      { react: 30, block: 0.18, lowBlock: 0.35, antiAir: 0.15, special: 0.22, combo: 0.12, aggro: 0.4, throwP: 0.04, jump: 0.15, sup: 0.3, speed: 3, idle: 0.3, punish: 0.1 },
  normal:    { react: 20, block: 0.42, lowBlock: 0.55, antiAir: 0.35, special: 0.32, combo: 0.38, aggro: 0.5, throwP: 0.07, jump: 0.16, sup: 0.5, speed: 2, idle: 0.18, punish: 0.35 },
  hard:      { react: 13, block: 0.62, lowBlock: 0.72, antiAir: 0.55, special: 0.4, combo: 0.62, aggro: 0.58, throwP: 0.1, jump: 0.15, sup: 0.7, speed: 2, idle: 0.1, punish: 0.6 },
  superhard: { react: 9, block: 0.78, lowBlock: 0.85, antiAir: 0.75, special: 0.45, combo: 0.8, aggro: 0.64, throwP: 0.12, jump: 0.14, sup: 0.85, speed: 1, idle: 0.05, punish: 0.8 },
  insane:    { react: 5, block: 0.92, lowBlock: 0.95, antiAir: 0.9, special: 0.5, combo: 0.95, aggro: 0.7, throwP: 0.14, jump: 0.12, sup: 1, speed: 1, idle: 0.02, punish: 0.95 },
};

const MOTION_DIRS = {
  qcf: [2, 3, 6], qcb: [2, 1, 4], dp: [6, 2, 3], rdp: [4, 2, 1], hcf: [4, 1, 2, 3, 6], hcb: [6, 3, 2, 1, 4],
  360: [6, 3, 2, 1, 4, 7], qcf2: [2, 3, 6, 2, 3, 6],
};

export class CpuController {
  /** level 1..40 makes the CPU a little sharper as the run progresses */
  constructor(difficulty = 'normal', level = 1, rnd = Math.random) {
    const base = PROFILES[difficulty] || PROFILES.normal;
    const k = Math.min(1, (level - 1) / 39) * 0.18;
    this.p = { ...base };
    for (const key of ['block', 'lowBlock', 'antiAir', 'combo', 'punish']) this.p[key] = Math.min(0.97, base[key] + k);
    this.p.react = Math.max(3, Math.round(base.react * (1 - k * 1.2)));
    this.rnd = rnd;
    this.plan = [];
    this.cool = 30;
    this.state = blank();
    this.seenAttack = -1; this.blockRoll = null;
    this.seenAir = -1; this.aaRoll = null;
    this.wait = 0;
  }
  /** pad state for this frame (absolute directions) */
  read() { return this.state; }

  update(fight, me, opp) {
    this.state = blank();
    if (fight.phase !== 'fight') { this.plan = []; return; }
    const dist = Math.abs(opp.x - me.x);
    const R = this.rnd;
    // --- reactions ----------------------------------------------------------
    const oppAttacking = opp.state === 'attack' || opp.state === 'special' || fight.projectiles.some((p) => p.owner === opp && Math.abs(p.x - me.x) < 340);
    if (oppAttacking) {
      if (this.seenAttack < 0) { this.seenAttack = fight.frame; this.blockRoll = R() < this.p.block; this.lowRoll = R() < this.p.lowBlock; }
    } else { this.seenAttack = -1; }
    if (opp.state === 'air' || (opp.state === 'attack' && opp.move && opp.move.ctx === 'air') || (opp.state === 'special' && !opp.grounded && opp.vy < 0 && opp.move && opp.move.data.kind === 'dive')) {
      if (this.seenAir < 0) { this.seenAir = fight.frame; this.aaRoll = R() < this.p.antiAir; }
    } else this.seenAir = -1;

    const canAct = ['stand', 'crouch', 'walkF', 'walkB', 'guard', 'guardLow'].includes(me.state);
    const reacted = (since) => since >= 0 && fight.frame - since >= this.p.react;

    if (canAct && this.seenAttack >= 0 && this.blockRoll && reacted(this.seenAttack) && dist < 360) {
      const m = opp.move && opp.move.data;
      const low = m && (m.lvl === 'low' || (opp.move.ctx === 'crouch' && m.lvl !== 'overhead'));
      const over = m && (m.lvl === 'overhead' || opp.move.ctx === 'air');
      const crouch = low ? this.lowRoll : over ? !this.lowRoll && R() < 0.1 : true;
      this.plan = [];
      this.hold(crouch && !over ? 1 : 4, me);
      return;
    }
    if (canAct && this.seenAir >= 0 && this.aaRoll && reacted(this.seenAir) && dist < 240 && opp.vy <= 2) {
      this.aaRoll = false;
      const rising = me.specials.find((s) => (s.kind === 'rising' || s.kind === 'flip') && !s.air);
      if (rising && me.stamina >= 12) this.plan = this.specialPlan(rising, 'H');
      else this.plan = [{ d: 2, n: 2 }, { d: 2, b: 'HP', n: 2 }];
    }
    // punish a whiffed move in recovery
    if (canAct && !this.plan.length && opp.state === 'special' && opp.move && opp.move.recoverAt !== undefined && dist < 200 && R() < this.p.punish * 0.25) {
      this.plan = this.comboPlan(me, dist);
    }
    if (me.state === 'dizzy') { if (fight.frame % 3 === 0) this.state[R() < 0.5 ? 'LP' : 'LK'] = true; this.state.left = fight.frame % 6 < 3; this.state.right = !this.state.left; return; }

    // --- plans ------------------------------------------------------------------
    if (this.plan.length) { this.runPlan(me); return; }
    if (this.wait > 0) { this.wait--; if (this.walkDir) this.hold(this.walkDir, me); return; }
    if (!canAct && me.state !== 'air') return;
    if (me.state === 'air') {
      // air attack on the way down
      if (me.vy < 2 && !me.airAttackUsed && dist < 200 && R() < 0.3) this.press(R() < 0.6 ? 'HK' : 'HP');
      return;
    }
    this.decide(fight, me, opp, dist);
    this.runPlan(me);
  }

  decide(fight, me, opp, dist) {
    const R = this.rnd, p = this.p;
    this.walkDir = 0;
    if (R() < p.idle) { this.wait = 10 + (R() * 30) | 0; this.walkDir = R() < 0.5 ? 0 : 4; return; }
    // super when it will connect
    if (me.superMove && me.meter >= 100 && R() < p.sup * 0.25) {
      const s = me.superMove;
      const ok = s.kind === 'beam' || s.kind === 'barrage' ? dist < 700 : s.kind === 'grab' ? dist < 120 : dist < 260;
      if (ok) { this.plan = this.specialPlan(s, 'H'); return; }
    }
    const proj = me.specials.find((s) => s.kind === 'projectile' && !s.air);
    const close = dist < 115, mid = dist < 270;
    if (close) {
      if (R() < p.throwP * 2 && opp.grounded) { this.plan = [{ d: 6, n: 2 }, { d: 6, b: 'HP', n: 2 }]; return; }
      const grab = me.specials.find((s) => s.kind === 'grab' && !s.whip);
      if (grab && R() < p.special * 0.5 && me.stamina > 15) { this.plan = this.specialPlan(grab, R() < 0.5 ? 'H' : 'L'); return; }
      if (R() < p.combo) { this.plan = this.comboPlan(me, dist); return; }
      if (R() < 0.35) { this.plan = [{ d: R() < 0.5 ? 2 : 5, b: R() < 0.5 ? 'LP' : 'LK', n: 2 }, { d: 5, n: 8 }]; return; }
      if (R() < 0.3) { this.walkDir = 4; this.wait = 12; return; }
      this.plan = [{ d: 2, b: 'HK', n: 2 }, { d: 5, n: 10 }];
      return;
    }
    if (mid) {
      if (R() < p.special * 0.6 && me.stamina > 20) {
        const s = me.specials.filter((x) => !x.air && x.kind !== 'grab' && x.kind !== 'counter')[(R() * 3) | 0] || me.specials[0];
        if (s && s.kind !== 'grab') { this.plan = this.specialPlan(s, R() < 0.5 ? 'H' : 'L'); return; }
      }
      if (R() < p.jump) { this.plan = [{ d: 9, n: 4 }]; return; }
      if (R() < 0.3) { this.plan = [{ d: 5, b: R() < 0.5 ? 'HK' : 'HP', n: 2 }, { d: 5, n: 12 }]; return; }
      if (R() < 0.15) { this.plan = [{ d: 6, n: 2 }, { d: 5, n: 2 }, { d: 6, n: 2 }, { d: 5, n: 14 }]; return; } // dash in
      this.walkDir = R() < p.aggro ? 6 : 4; this.wait = 12 + (R() * 20) | 0;
      return;
    }
    // far
    if (proj && R() < p.special && me.stamina > 20) { this.plan = this.specialPlan(proj, R() < 0.5 ? 'H' : 'L'); return; }
    if (R() < p.jump * 0.6) { this.plan = [{ d: 9, n: 4 }]; return; }
    this.walkDir = R() < 0.2 + p.aggro * 0.8 ? 6 : 4;
    this.wait = 16 + (R() * 30) | 0;
    void fight; void WORLD_W;
  }

  comboPlan(me, dist) {
    const R = this.rnd;
    const plan = [];
    const sp = this.p.speed;
    if (dist > 130) plan.push({ d: 6, n: Math.min(30, ((dist - 100) / Math.max(2, me.def.stats.walk)) | 0) });
    const r = R();
    if (r < 0.35) plan.push({ d: 2, b: 'LK', n: 2 }, { d: 2, n: 6 + sp }, { d: 2, b: 'LP', n: 2 }, { d: 2, n: 4 + sp });
    else if (r < 0.65) plan.push({ d: 5, b: 'LP', n: 2 }, { d: 5, n: 5 + sp }, { d: 5, b: 'LP', n: 2 }, { d: 5, n: 4 + sp });
    else plan.push({ d: 2, b: 'HP', n: 2 }, { d: 2, n: 3 });
    // cancel into a special
    const finisher = me.specials.find((s) => (s.kind === 'rush' || s.kind === 'rising' || s.kind === 'spin' || s.kind === 'flurry' || s.kind === 'projectile') && !s.air && s.motion !== 'cbf' && s.motion !== 'cdu');
    if (finisher && R() < this.p.combo) plan.push(...this.specialPlan(finisher, 'H', true));
    plan.push({ d: 5, n: 10 });
    return plan;
  }

  specialPlan(s, str = 'H', fast = false) {
    const btn = (s.btn === 'K' ? (str === 'H' ? 'HK' : 'LK') : (str === 'H' ? 'HP' : 'LP'));
    const sp = fast ? 1 : this.p.speed;
    if (s.motion === 'mash') return [{ d: 5, b: btn, n: 1 }, { d: 5, n: 2 }, { d: 5, b: btn, n: 1 }, { d: 5, n: 2 }, { d: 5, b: btn, n: 1 }, { d: 5, n: 20 }];
    if (s.motion === 'cbf') return [{ d: 4, n: 46 }, { d: 6, b: btn, n: 2 }, { d: 5, n: 12 }];
    if (s.motion === 'cdu') return [{ d: 1, n: 46 }, { d: 9, b: btn, n: 2 }, { d: 5, n: 12 }];
    const dirs = MOTION_DIRS[s.motion] || [2, 3, 6];
    const plan = dirs.map((d, i) => ({ d, n: sp, b: i === dirs.length - 1 ? btn : null }));
    plan.push({ d: 5, n: 12 });
    return plan;
  }

  runPlan(me) {
    const step = this.plan[0];
    if (!step) return;
    this.hold(step.d, me);
    if (step.b && !step.pressed) { this.state[step.b] = true; step.pressed = true; }
    step.n--;
    if (step.n <= 0) this.plan.shift();
  }
  hold(d, me) {
    const f = me.facing;
    const s = this.state;
    if (d === 7 || d === 8 || d === 9) s.up = true;
    if (d === 1 || d === 2 || d === 3) s.down = true;
    const fwd = d === 3 || d === 6 || d === 9, back = d === 1 || d === 4 || d === 7;
    if (fwd) { if (f > 0) s.right = true; else s.left = true; }
    if (back) { if (f > 0) s.left = true; else s.right = true; }
  }
  press(b) { this.state[b] = true; }
}

function blank() {
  return { up: false, down: false, left: false, right: false, LP: false, HP: false, LK: false, HK: false, SP: false, START: false };
}
