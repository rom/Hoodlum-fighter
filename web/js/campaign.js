// The arcade campaign: 40 levels, a boss every 10 levels and the megaboss at
// level 40. Every won level raises the player's XP, strength and stamina;
// the opponents get stronger as the levels go up. The run is saved in
// localStorage so it can be continued later.

import { FIGHTERS, BOSSES } from './fighters.js';
import { rng } from './util.js';
import { N_ } from './i18n.js';

export const LEVELS = 40;
const RUN_KEY = 'hoodlum.run.v1';
const PROFILE_KEY = 'hoodlum.profile.v1';

export const DIFF = {
  supereasy: { cpuDmg: 0.5, playerDmg: 1.4, continues: Infinity, scoreMul: 0.5, assist: 2, xpMul: 0.6 },
  easy:      { cpuDmg: 0.7, playerDmg: 1.2, continues: 9, scoreMul: 0.75, assist: 1, xpMul: 0.8 },
  normal:    { cpuDmg: 1.0, playerDmg: 1.0, continues: 5, scoreMul: 1, assist: 0, xpMul: 1 },
  hard:      { cpuDmg: 1.15, playerDmg: 0.95, continues: 3, scoreMul: 1.25, assist: 0, xpMul: 1.2 },
  superhard: { cpuDmg: 1.3, playerDmg: 0.9, continues: 2, scoreMul: 1.5, assist: 0, xpMul: 1.4 },
  insane:    { cpuDmg: 1.5, playerDmg: 0.85, continues: 0, scoreMul: 2, assist: 0, xpMul: 1.7 },
};

export function bossKind(level) {
  if (level === 40) return 'megaboss';
  if (level % 10 === 0) return 'boss';
  return 'none';
}

/** The opponent for every level of a run with this fighter and seed. */
export function opponentPlan(playerId, seed) {
  const r = rng(seed);
  const pool = FIGHTERS.filter((f) => f.id !== playerId).map((f) => f.id);
  const plan = [];
  let bag = [];
  for (let lvl = 1; lvl <= LEVELS; lvl++) {
    if (lvl === 10) { plan.push({ id: 'sal', alt: 0 }); continue; }
    if (lvl === 20) { plan.push({ id: 'viper', alt: 0 }); continue; }
    if (lvl === 30) { plan.push({ id: 'warden', alt: 0 }); continue; }
    if (lvl === 40) { plan.push({ id: 'kain', alt: 0 }); continue; }
    if (!bag.length) { bag = pool.slice(); for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [bag[i], bag[j]] = [bag[j], bag[i]]; } }
    const id = bag.pop();
    const seen = plan.filter((p) => p.id === id).length;
    plan.push({ id, alt: seen % 4 });
  }
  // the player's mirror match appears once, late in the game ("shadow" costume)
  plan[36] = { id: playerId, alt: 3, mirror: true };
  return plan;
}

/** CPU strength at a level (multiplies damage and health). */
export function cpuScaling(level, difficulty) {
  const d = DIFF[difficulty] || DIFF.normal;
  const boss = bossKind(level);
  return {
    dmg: d.cpuDmg * (0.86 + level * 0.011) * (boss === 'megaboss' ? 1.1 : 1),
    hp: 1 + level * 0.008 + (boss !== 'none' ? 0.05 : 0),
  };
}

/** Player stats from the run's progression. */
export function playerBonus(run) {
  return {
    power: (1 + run.strength * 0.015) * (DIFF[run.difficulty] || DIFF.normal).playerDmg,
    stamina: run.stamina * 4,
    regen: 1 + run.stamina * 0.02,
    hp: 1 + run.stamina * 0.006,
  };
}

export function rankFor(xp) { return Math.floor(Math.sqrt(xp / 120)) + 1; }
export function xpForRank(rank) { return (rank - 1) * (rank - 1) * 120; }

export function newRun(fighterId, alt, difficulty, token) {
  const seed = (Math.random() * 2 ** 31) | 0;
  return {
    v: 1, fighter: fighterId, alt, difficulty, level: 1, score: 0, xp: 0, strength: 0, stamina: 0,
    continuesUsed: 0, seed, plan: opponentPlan(fighterId, seed), token, maxCombo: 0, perfects: 0,
    started: Date.now(), wins: 0,
  };
}

export function continuesLeft(run) {
  const c = (DIFF[run.difficulty] || DIFF.normal).continues;
  return c === Infinity ? Infinity : Math.max(0, c - run.continuesUsed);
}

/**
 * Score and progression for a won level. Returns the breakdown and mutates
 * run (level, score, xp, strength, stamina).
 */
export function winLevel(run, fight, player) {
  const d = DIFF[run.difficulty] || DIFF.normal;
  const lvl = run.level;
  const boss = bossKind(lvl);
  const rounds = fight.result ? fight.result.rounds : [];
  const roundsWon = rounds.filter((r) => r.winner === 0);
  const perfects = roundsWon.filter((r) => r.perfect).length;
  const timeLeft = roundsWon.reduce((a, r) => a + (r.timeLeft || 0), 0);
  const hpLeft = roundsWon.reduce((a, r) => a + r.hp[0], 0) / Math.max(1, roundsWon.length);
  const combo = player.stats.maxCombo;
  const parts = [
    { label: N_('Victory'), score: Math.round(1000 * (1 + lvl * 0.1)) },
    { label: N_('Time bonus'), score: timeLeft * 100 },
    { label: N_('Vitality'), score: Math.round(hpLeft * 3000) },
    { label: N_('Max combo ×{n}'), n: combo, score: combo * combo * 50 },
  ];
  if (perfects) parts.push({ label: N_('Perfect ×{n}'), n: perfects, score: perfects * 5000 });
  if (boss !== 'none') parts.push({ label: boss === 'megaboss' ? N_('Overlord defeated') : N_('Boss defeated'), score: boss === 'megaboss' ? 50000 : 15000 });
  const raw = parts.reduce((a, p) => a + p.score, 0) + Math.round(player.stats.damageDealt * 5);
  const total = Math.round(raw * d.scoreMul);
  const xp = Math.round((120 + lvl * 25 + perfects * 150 + combo * 12 + (boss !== 'none' ? 400 : 0)) * d.xpMul);
  const oldRank = rankFor(run.xp);
  run.score += total;
  run.xp += xp;
  // every won level makes the fighter stronger and tougher; bosses give more
  const strGain = boss === 'none' ? 1 : 3;
  const staGain = boss === 'none' ? 1 : 3;
  run.strength += strGain;
  run.stamina += staGain;
  run.maxCombo = Math.max(run.maxCombo, combo);
  run.perfects += perfects;
  run.wins++;
  const newRank = rankFor(run.xp);
  return { parts, damageScore: Math.round(player.stats.damageDealt * 5), total, xp, strGain, staGain, rankUp: newRank > oldRank, rank: newRank, boss };
}

export function saveRun(run) { try { localStorage.setItem(RUN_KEY, JSON.stringify(run)); } catch { /* ignore */ } }
export function loadRun() {
  try {
    const r = JSON.parse(localStorage.getItem(RUN_KEY) || 'null');
    if (!r || r.v !== 1 || !r.plan || r.level > LEVELS) return null;
    return r;
  } catch { return null; }
}
export function clearRun() { try { localStorage.removeItem(RUN_KEY); } catch { /* ignore */ } }

export function loadProfile() {
  try { return { unlocked: [], best: {}, cleared: {}, ...JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}') }; } catch { return { unlocked: [], best: {}, cleared: {} }; }
}
export function saveProfile(p) { try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch { /* ignore */ } }

/** Bosses become playable once beaten. */
export function unlockBoss(profile, id) {
  if (BOSSES.some((b) => b.id === id) && !profile.unlocked.includes(id)) { profile.unlocked.push(id); saveProfile(profile); return true; }
  return false;
}
