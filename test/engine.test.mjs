// Headless tests of the fight engine, the input buffer, the CPU and the
// campaign. Run with `node --test test/` (or `make test-js`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Fight, Fighter } from '../web/js/engine.js';
import { InputBuffer, BIT } from '../web/js/input.js';
import { CpuController } from '../web/js/ai.js';
import { ALL, FIGHTERS, BOSSES, byId } from '../web/js/fighters.js';
import * as Camp from '../web/js/campaign.js';

const DIRS = { 1: ['down', 'left'], 2: ['down'], 3: ['down', 'right'], 4: ['left'], 5: [], 6: ['right'], 7: ['up', 'left'], 8: ['up'], 9: ['up', 'right'] };
const pad = (d = 5, btn = null) => {
  const s = { up: false, down: false, left: false, right: false, LP: false, HP: false, LK: false, HK: false, SP: false, START: false };
  for (const k of DIRS[d]) s[k] = true;
  if (btn) s[btn] = true;
  return s;
};

/** Frames of pad states (facing right) that enter a motion. */
function motionFrames(motion, btn) {
  const seq = { qcf: [2, 3, 6], qcb: [2, 1, 4], dp: [6, 2, 3], rdp: [4, 2, 1], hcf: [4, 1, 2, 3, 6], hcb: [6, 3, 2, 1, 4], 360: [6, 3, 2, 1, 4, 7, 8, 9], qcf2: [2, 3, 6, 2, 3, 6] }[motion];
  const out = [];
  if (seq) {
    for (const d of seq) out.push(pad(d), pad(d));
    out.push(pad(seq[seq.length - 1], btn));
  } else if (motion === 'cbf') {
    for (let i = 0; i < 50; i++) out.push(pad(4));
    out.push(pad(6), pad(6, btn));
  } else if (motion === 'cdu') {
    for (let i = 0; i < 50; i++) out.push(pad(2));
    out.push(pad(8), pad(8, btn));
  } else if (motion === 'mash') {
    for (let i = 0; i < 3; i++) out.push(pad(5, btn), pad(5), pad(5));
  }
  return out;
}

function makeFight(a, b, o = {}) {
  const f1 = new Fighter(a, { side: 0 }), f2 = new Fighter(b, { side: 1, cpu: true });
  const fight = new Fight({ f1, f2, roundsToWin: 1, roundTime: 99, viewW: 1280, ...o });
  return fight;
}

function toFight(fight) {
  let n = 0;
  while (fight.phase !== 'fight' && n++ < 400) fight.step();
  assert.equal(fight.phase, 'fight');
}

test('input buffer recognises a quarter circle and ignores noise', () => {
  const b = new InputBuffer();
  for (const d of [5, 2, 3, 6]) b.push(pad(d), 1);
  b.push(pad(6, 'LP'), 1);
  const p = b.pressed(BIT.LP | BIT.HP, 2);
  assert.ok(p, 'button seen');
  assert.ok(b.seq([2, 3, 6], 15, p.age), 'qcf matched');
  const c = new InputBuffer();
  for (const d of [5, 6, 6, 2, 5, 5]) c.push(pad(d), 1);
  c.push(pad(5, 'LP'), 1);
  assert.ok(!c.seq([2, 3, 6], 15, 0), 'no qcf in noise');
  // facing left mirrors the motion
  const m = new InputBuffer();
  for (const d of [2, 1, 4]) m.push(pad(d), -1);
  m.push(pad(4, 'LP'), -1);
  assert.ok(m.seq([2, 3, 6], 15, 0), 'mirrored qcf');
});

test('every special and super of every fighter can be performed', () => {
  for (const def of ALL) {
    const moves = [...def.specials.filter((s) => !s.air), def.super && { ...def.super, isSuper: true }].filter(Boolean);
    for (const s of moves) {
      const fight = makeFight(def, byId('brick'));
      toFight(fight);
      const me = fight.f[0];
      fight.f[1].x = me.x + 400; // out of throw range
      if (s.isSuper) me.meter = 200;
      const btn = s.btn === 'K' ? 'HK' : s.btn === 'P' ? 'HP' : s.btn;
      const frames = motionFrames(s.motion, btn);
      let i = 0, got = null;
      me.ctrl = () => frames[i] || pad(5);
      fight.f[1].ctrl = () => pad(5);
      for (; i < frames.length + 6; i++) {
        fight.step();
        if (me.state === 'special' && me.move) { got = me.move.data.name; break; }
      }
      assert.equal(got, s.name, `${def.id}: ${s.name} (${s.motion}+${s.btn})`);
    }
  }
});

test('air specials work from a jump', () => {
  for (const def of ALL) {
    for (const s of def.specials.filter((x) => x.air)) {
      const fight = makeFight(def, byId('brick'));
      toFight(fight);
      const me = fight.f[0];
      const frames = [pad(8), pad(8), pad(8), ...Array(10).fill(pad(5)), ...motionFrames(s.motion, s.btn === 'K' ? 'HK' : 'HP')];
      let i = 0, got = null;
      me.ctrl = () => frames[i] || pad(5);
      fight.f[1].ctrl = () => pad(5);
      for (; i < frames.length + 6; i++) { fight.step(); if (me.state === 'special') { got = me.move.data.name; break; } }
      assert.equal(got, s.name, `${def.id}: ${s.name}`);
    }
  }
});

test('CPU matches finish on every difficulty without invalid numbers', () => {
  const diffs = ['supereasy', 'easy', 'normal', 'hard', 'superhard', 'insane'];
  diffs.forEach((d, k) => {
    const a = ALL[(k * 3) % ALL.length], b = ALL[(k * 5 + 2) % ALL.length];
    const fight = makeFight(a, b, { roundsToWin: 2 });
    let seed = 1 + k;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const cpus = fight.f.map((f, i) => { const c = new CpuController(d, 20, rnd); f.ctrl = () => c.read(); return c; });
    let frames = 0;
    while (fight.phase !== 'over' && frames < 60 * 60 * 8) {
      cpus[0].update(fight, fight.f[0], fight.f[1]);
      cpus[1].update(fight, fight.f[1], fight.f[0]);
      fight.step();
      fight.events.length = 0;
      frames++;
      for (const f of fight.f) {
        assert.ok(Number.isFinite(f.x) && Number.isFinite(f.y) && Number.isFinite(f.hp), `${f.def.id} state is finite`);
        assert.ok(f.x >= 0 && f.x <= 2000, `${f.def.id} inside the world (${f.x})`);
      }
    }
    assert.equal(fight.phase, 'over', `${d}: match ended`);
    assert.ok(fight.result && (fight.result.winner === 0 || fight.result.winner === 1));
  });
});

test('campaign: 40 levels, bosses every 10, progression on every win', () => {
  assert.equal(Camp.LEVELS, 40);
  const run = Camp.newRun('rico', 0, 'normal', null);
  assert.equal(run.plan.length, 40);
  assert.deepEqual([10, 20, 30, 40].map((l) => run.plan[l - 1].id), ['sal', 'viper', 'warden', 'kain']);
  assert.equal(Camp.bossKind(40), 'megaboss');
  assert.ok(run.plan.every((p) => byId(p.id).id === p.id));
  const fake = { result: { rounds: [{ winner: 0, perfect: false, timeLeft: 40, hp: [0.5, 0] }, { winner: 0, perfect: true, timeLeft: 70, hp: [1, 0] }] } };
  const player = { stats: { maxCombo: 5, damageDealt: 2000 } };
  const br = Camp.winLevel(run, fake, player);
  assert.ok(br.total > 0 && br.xp > 0);
  assert.equal(run.strength, 1);
  assert.equal(run.stamina, 1);
  run.level = 10;
  Camp.winLevel(run, fake, player);
  assert.equal(run.strength, 4, 'bosses give more');
  const bonus = Camp.playerBonus(run);
  assert.ok(bonus.power > 1 && bonus.stamina > 0);
  assert.ok(Camp.cpuScaling(40, 'insane').dmg > Camp.cpuScaling(1, 'supereasy').dmg);
});

test('roster: unique ids, sixteen fighters and four bosses', () => {
  assert.equal(FIGHTERS.length, 16);
  assert.equal(BOSSES.length, 4);
  assert.equal(new Set(ALL.map((f) => f.id)).size, ALL.length);
  for (const f of ALL) assert.ok(f.specials.length >= 3 && f.super, `${f.id} has specials and a super`);
});

test('the megaboss enters his second phase once, below 40 % health', () => {
  const fight = makeFight(byId('rico'), byId('kain'));
  toFight(fight);
  const [me, boss] = fight.f;
  boss.hp = Math.round(boss.maxHp * 0.45);
  const hit = () => fight.applyHit(me, boss, { dmg: 120, hs: 20, bs: 10, push: 5, lvl: 'mid', power: 0.8, style: 'punch', x: boss.x, y: 400 });
  hit();
  assert.ok(boss.phase2, 'phase 2 after dropping below 40 %');
  assert.equal(boss.meter, 200);
  assert.ok(fight.events.some((e) => e.t === 'announce' && e.text === 'OVERLORD UNLEASHED'));
  const n = fight.events.filter((e) => e.text === 'OVERLORD UNLEASHED').length;
  hit();
  assert.equal(fight.events.filter((e) => e.text === 'OVERLORD UNLEASHED').length, n, 'only once');
});
