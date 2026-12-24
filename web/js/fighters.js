// The roster: sixteen playable street fighters, three bosses and the
// megaboss. Everything here is data: looks (drawn by rig.js), body
// proportions, stance, normal moves and special moves (executed by
// engine.js).
//
// Motions (numpad notation relative to facing; 6 = toward the opponent):
//   qcf 236, qcb 214, dp 623, rdp 421, hcf 41236, hcb 63214, 360 (full
//   circle), qcf2 236236 (supers), cbf charge 4 then 6, cdu charge 2 then 8,
//   mash: the button three times quickly.
// Buttons: P = either punch, K = either kick. Light and heavy versions
// differ in speed, distance and damage ([light, heavy] pairs).

import { N_ } from './i18n.js';

// --- normal moves -------------------------------------------------------------------------
// st/ac/rc: startup / active / recovery frames; dmg out of 1000 HP;
// hs/bs: hitstun / blockstun; lvl: high, mid, low, overhead;
// hit: limb whose solved position is the centre of the hit circle.

const N = (pose, st, ac, rc, dmg, hs, bs, limb, r, extra = {}) => ({ pose, st, ac, rc, dmg, hs, bs, hit: { limb, r }, lvl: 'mid', push: 7, ...extra });

export const BASE_NORMALS = {
  sLP: N('jab', 3, 3, 7, 32, 13, 9, 'fistF', 15, { chain: ['sLP', 'sHP', 'sLK', 'sHK', 'cLP', 'cLK'], snd: 'Light' }),
  sHP: N('cross', 6, 4, 16, 78, 20, 15, 'fistF', 19, { chain: [], snd: 'Heavy', push: 12 }),
  sLK: N('snapKick', 4, 4, 9, 38, 14, 10, 'toeF', 17, { chain: ['sHP', 'sHK'], snd: 'Light' }),
  sHK: N('roundhouse', 8, 5, 18, 88, 21, 16, 'toeF', 22, { snd: 'Heavy', push: 14, lvl: 'high' }),
  cLP: N('cJab', 3, 3, 7, 28, 12, 8, 'fistF', 15, { chain: ['cLP', 'cLK', 'sLP', 'cHP'], snd: 'Light', crouch: true }),
  cHP: N('uppercut', 5, 5, 20, 82, 22, 14, 'fistF', 22, { snd: 'Heavy', crouch: true, launch: -10, antiAir: true }),
  cLK: N('lowPoke', 4, 3, 9, 30, 12, 8, 'toeF', 16, { chain: ['cLP', 'cHK', 'cHP'], snd: 'Light', crouch: true, lvl: 'low' }),
  cHK: N('sweep', 8, 5, 22, 80, 0, 14, 'toeF', 20, { snd: 'Heavy', crouch: true, lvl: 'low', kd: true }),
  jLP: N('jPunch', 4, 6, 4, 40, 14, 10, 'fistF', 17, { air: true, lvl: 'overhead', snd: 'Light' }),
  jHP: N('jHammer', 6, 5, 6, 80, 18, 14, 'fistF', 21, { air: true, lvl: 'overhead', snd: 'Heavy' }),
  jLK: N('jKnee', 4, 7, 4, 42, 14, 10, 'knF', 18, { air: true, lvl: 'overhead', snd: 'Light' }),
  jHK: N('jKick', 6, 7, 6, 84, 18, 14, 'toeF', 21, { air: true, lvl: 'overhead', snd: 'Heavy' }),
};

// Kits tweak the normals for a fighting style.
export const KITS = {
  brawler: {},
  boxer: {
    sLP: { pose: 'jab', st: 3, dmg: 34 }, sHP: { pose: 'hook', dmg: 86, st: 6 }, sHK: { pose: 'cross', hit: { limb: 'fistF', r: 20 }, dmg: 84 },
    cHP: { pose: 'uppercut', dmg: 90 }, jHP: { pose: 'jPunch', dmg: 84 },
  },
  kicker: {
    sLK: { pose: 'snapKick', st: 3, dmg: 40 }, sHK: { pose: 'roundhouse', st: 7, dmg: 92 }, sHP: { pose: 'palm', hit: { limb: 'fistF', r: 20 } },
    cLK: { pose: 'lowPoke', dmg: 34 }, jHK: { pose: 'jKick', dmg: 92 },
  },
  grappler: {
    sLP: { st: 4, dmg: 38 }, sHP: { pose: 'hook', st: 8, dmg: 100, rc: 20 }, sHK: { pose: 'headbuttS', hit: { limb: 'head', r: 26 }, st: 9, dmg: 104 },
    sLK: { pose: 'stomp', lvl: 'low', dmg: 44, st: 6 }, jHP: { pose: 'jHammer', dmg: 100 }, cHP: { dmg: 96 },
  },
  martial: {
    sHP: { pose: 'palm', dmg: 80 }, sHK: { pose: 'sideKick', dmg: 86, st: 7 }, cHP: { pose: 'uppercut' }, jHK: { pose: 'jKick' },
  },
  muaythai: {
    sHP: { pose: 'elbow', hit: { limb: 'elF', r: 22 }, dmg: 84, st: 5 }, sLK: { pose: 'snapKick' }, sHK: { pose: 'knee', hit: { limb: 'knF', r: 24 }, dmg: 90, st: 6 },
    jLK: { pose: 'jKnee', dmg: 50 },
  },
  reach: { // chain user / long arms
    sHP: { pose: 'cross', hit: { limb: 'fistF', r: 24 }, dmg: 74, st: 7 }, sHK: { pose: 'sideKick', dmg: 84 },
  },
};

export function buildNormals(def) {
  const out = {};
  const kit = KITS[def.kit || 'brawler'] || {};
  for (const [k, n] of Object.entries(BASE_NORMALS)) {
    out[k] = { ...n, ...(kit[k] || {}), ...((def.normals && def.normals[k]) || {}) };
    out[k].id = k;
  }
  return out;
}

// --- the fighters -------------------------------------------------------------------------

const S = (top, bottom, shoes, hair, extras = [], more = {}) => ({ top, bottom, shoes, hair, extras, ...more });

export const FIGHTERS = [
  {
    id: 'rico', name: 'RICO', nick: '"Razor" Reyes', origin: N_('Southside'), kit: 'brawler',
    bio: N_('Grew up fixing bikes and breaking noses in the Southside lots. Fights for the block, and for the prize money.'),
    style: S('hoodie', 'pants', 'sneakers', 'spiky', ['wraps'], { }),
    colors: { skin: '#c68a5e', hair: '#1c1410', top: '#d42c2c', top2: '#f2f2f2', bottom: '#2b3550', shoes: '#f4f4f4', accent: '#ffcc33', sole: '#ffffff' },
    body: { height: 300, build: 1, muscle: 1.05 }, fx: '#ff8a1e',
    stats: { walk: 3.4, back: 2.8, jump: -17, health: 1000, power: 1 },
    stance: { },
    specials: [
      { id: 'blast', name: N_('Gutter Blast'), motion: 'qcf', btn: 'P', kind: 'projectile', pose: 'pushBlast', st: 13, rc: 30, proj: { speed: [6.5, 9.5], dmg: 80, r: 26, style: 'orb' } },
      { id: 'rise', name: N_('Rising Razor'), motion: 'dp', btn: 'P', kind: 'rising', pose: 'rising', st: 3, ac: 16, rc: 26, dmg: [95, 130], vy: [-12, -16], vx: [2, 3.5], inv: 7, hits: [1, 2] },
      { id: 'spin', name: N_('Switchblade Spin'), motion: 'qcb', btn: 'K', kind: 'spin', pose: 'spin', st: 8, ac: 30, rc: 10, vx: [4.5, 6.5], hits: [3, 5], dmg: [28, 32] },
    ],
    super: { name: N_('Gutter Inferno'), motion: 'qcf2', btn: 'P', kind: 'beam', pose: 'pushBlast', st: 10, rc: 40, hits: 6, dmg: 50, r: 48, style: 'orb' },
  },
  {
    id: 'brick', name: 'BRICK', nick: 'Malone', origin: N_('The Quarry Yards'), kit: 'grappler',
    bio: N_('A 140 kilo demolition worker who stopped using the wrecking ball because it was too slow.'),
    style: S('tank', 'pants', 'boots', 'bald', ['beard', 'tattoo', 'belt']),
    colors: { skin: '#e0ac86', hair: '#6b3a1e', top: '#e8e2d0', top2: '#e8e2d0', bottom: '#4a4d3b', shoes: '#3a2414', accent: '#a0612a', sole: '#222222' },
    body: { height: 330, build: 1.45, muscle: 1.3, belly: 1.15, head: 0.95 }, fx: '#ffaa55',
    stats: { walk: 2.6, back: 2.2, jump: -15.5, health: 1150, power: 1.15 },
    stance: { width: 1.15, crouch: 20, lean: 14, guardF: [40, 140], guardB: [30, 130], bob: 4 },
    specials: [
      { id: 'driver', name: N_('Manhole Driver'), motion: '360', btn: 'P', kind: 'grab', pose: 'grab', throwPose: 'slam', range: 95, dmg: [200, 240], st: 4, rc: 34 },
      { id: 'lariat', name: N_('Bus Stop Lariat'), motion: 'mash', btn: 'P', kind: 'spin', pose: 'lariat', st: 6, ac: 34, rc: 14, vx: [1.5, 3], hits: [3, 4], dmg: [34, 40], ground: true, antiAir: true },
      { id: 'ram', name: N_('Wrecking Ram'), motion: 'qcf', btn: 'K', kind: 'rush', pose: 'shoulder', st: 10, ac: 16, rc: 22, vx: [9, 12], dmg: [90, 120], armor: 1 },
    ],
    super: { name: N_('Demolition Day'), motion: 'qcf2', btn: 'P', kind: 'grab', pose: 'grab', throwPose: 'slam', range: 120, dmg: 360, st: 2, rc: 40 },
  },
  {
    id: 'vex', name: 'VEX', nick: 'Neon Vex', origin: N_('Midtown Clubs'), kit: 'kicker', altHair: '#ff4fd8',
    bio: N_('Bouncer by night, kickboxing champion of the underground by later night. Her ponytail has its own fan club.'),
    style: S('sports', 'tights', 'boots', 'ponytail', ['earring'], { female: true }),
    colors: { skin: '#f0c4a0', hair: '#2a8cff', top: '#1a1a24', top2: '#1a1a24', bottom: '#29293a', shoes: '#c01a6a', accent: '#ff3fa4', sole: '#111111', eyes: '#2a8cff' },
    body: { height: 290, build: 0.82, muscle: 0.85, legs: 1.06, chest: 0.95, hips: 1.05 }, fx: '#ff3fa4',
    stats: { walk: 3.9, back: 3.2, jump: -18, health: 930, power: 0.95 },
    stance: { width: 1.05, crouch: 12, lean: 4, guardF: [40, 160], guardB: [30, 150] },
    specials: [
      { id: 'storm', name: N_('Stiletto Storm'), motion: 'mash', btn: 'K', kind: 'flurry', poses: ['kickFlurryA', 'kickFlurryB'], limb: 'toeF', st: 6, ac: 32, rc: 14, hits: [5, 7], dmg: [20, 22] },
      { id: 'flip', name: N_('Neon Flip'), motion: 'cdu', btn: 'K', kind: 'flip', pose: 'backflip', st: 3, ac: 18, rc: 22, dmg: [90, 125], vy: [-11, -14], inv: 6 },
      { id: 'heel', name: N_('Heel Hammer'), motion: 'qcf', btn: 'K', kind: 'overhead', pose: 'axeKick', st: 16, ac: 5, rc: 18, dmg: [80, 100], vx: [3, 5] },
    ],
    super: { name: N_('Neon Tempest'), motion: 'qcf2', btn: 'K', kind: 'rushCombo', pose: 'kickFlurryA', st: 6, rc: 30, hits: 8, dmg: 42, vx: 10 },
  },
  {
    id: 'jahru', name: 'JAH-RU', nick: '"Dread" Santos', origin: N_('Harbour Favela'), kit: 'kicker',
    bio: N_('Learned capoeira on the docks to the rhythm of cargo cranes. Never stops moving, never stops smiling.'),
    style: S('shirtless', 'baggy', 'barefoot', 'dreads', ['belt']),
    colors: { skin: '#7a4a2c', hair: '#2a1a0c', top: '#7a4a2c', top2: '#ffd23f', bottom: '#f2efe4', shoes: '#7a4a2c', accent: '#2f9e44' },
    body: { height: 305, build: 0.95, muscle: 1.1, legs: 1.05 }, fx: '#7cff5f',
    stats: { walk: 3.5, back: 3.1, jump: -17.5, health: 980, power: 1 },
    stance: { width: 1.25, crouch: 26, lean: 2, guardF: [60, 120], guardB: [-30, 40], hand: 'open', bob: 10 },
    specials: [
      { id: 'ginga', name: N_('Ginga Wheel'), motion: 'qcb', btn: 'K', kind: 'spin', pose: 'spin', st: 7, ac: 30, rc: 10, vx: [4, 6], hits: [3, 4], dmg: [30, 34] },
      { id: 'martelo', name: N_('Martelo Rise'), motion: 'dp', btn: 'K', kind: 'rising', pose: 'risingKick', limb: 'toeF', st: 4, ac: 14, rc: 24, dmg: [90, 125], vy: [-11, -15], vx: [2, 3], inv: 6, hits: [1, 2] },
      { id: 'meia', name: N_('Meia Lua Rush'), motion: 'qcf', btn: 'K', kind: 'rush', pose: 'sideKick', limb: 'toeF', st: 9, ac: 14, rc: 20, vx: [8, 11], dmg: [80, 105] },
    ],
    super: { name: N_('Berimbau Storm'), motion: 'qcf2', btn: 'K', kind: 'spin', pose: 'spin', st: 5, ac: 50, rc: 18, vx: 7, hits: 9, dmg: 40 },
  },
  {
    id: 'kenzo', name: 'KENZO', nick: '"Spray" Kenzo', origin: N_('Tunnel 9'), kit: 'brawler',
    bio: N_('The city\'s most wanted graffiti artist. Every wall is a canvas, every fight a live performance.'),
    style: S('tee', 'baggy', 'sneakers', 'cap', ['chain'], { capBack: true, print: 'K9' }),
    colors: { skin: '#e8b890', hair: '#111111', top: '#ffd23f', top2: '#222222', bottom: '#3b6fb6', shoes: '#ff4040', accent: '#29c4ff', sole: '#ffffff' },
    body: { height: 292, build: 0.92, muscle: 0.95 }, fx: '#29c4ff',
    stats: { walk: 3.6, back: 3, jump: -17.5, health: 960, power: 1 },
    stance: { crouch: 18, lean: 10 },
    specials: [
      { id: 'paint', name: N_('Paint Bomb'), motion: 'qcf', btn: 'P', kind: 'projectile', pose: 'overhand', st: 14, rc: 28, proj: { speed: [5.5, 8], dmg: 75, r: 26, style: 'paint', arc: true } },
      { id: 'fume', name: N_('Fume Uppercut'), motion: 'dp', btn: 'P', kind: 'rising', pose: 'rising', st: 4, ac: 15, rc: 26, dmg: [90, 120], vy: [-11, -15], vx: [2, 3], inv: 6, hits: [1, 3] },
      { id: 'tag', name: N_('Tag Slide'), motion: 'qcf', btn: 'K', kind: 'rush', pose: 'lowPoke', ctx: 'crouch', limb: 'toeF', lvl: 'low', st: 8, ac: 18, rc: 20, vx: [8, 11], dmg: [70, 90], kd: true },
    ],
    super: { name: N_('Masterpiece'), motion: 'qcf2', btn: 'P', kind: 'beam', pose: 'pushBlast', st: 10, rc: 40, hits: 7, dmg: 44, r: 52, style: 'rainbow' },
  },
  {
    id: 'morrow', name: 'MORROW', nick: '"Chains"', origin: N_('Scrap Row'), kit: 'reach',
    bio: N_('A biker who lost his bike, kept the chain and found a new hobby.'),
    style: S('vest', 'pants', 'boots', 'bald', ['tattoo', 'goatee', 'gloves', 'belt', 'chain']),
    colors: { skin: '#d8a27a', hair: '#30261c', top: '#2a2a2a', top2: '#2a2a2a', bottom: '#30384a', shoes: '#1a1a1a', accent: '#5a5a5a', sole: '#111111' },
    body: { height: 312, build: 1.12, muscle: 1.15, arms: 1.05 }, fx: '#c0c8d8',
    stats: { walk: 3, back: 2.6, jump: -16.5, health: 1040, power: 1.05 },
    stance: { crouch: 16, lean: 12, guardF: [50, 130] },
    specials: [
      { id: 'lash', name: N_('Chain Lash'), motion: 'qcf', btn: 'P', kind: 'whip', pose: 'overhand', st: 12, ac: 6, rc: 22, reach: [190, 260], dmg: [70, 90] },
      { id: 'pull', name: N_('Hook Pull'), motion: 'qcb', btn: 'P', kind: 'grab', pose: 'overhand', throwPose: 'toss', range: 230, dmg: [110, 140], st: 14, rc: 30, whip: true },
      { id: 'cyclone', name: N_('Rising Chain'), motion: 'dp', btn: 'P', kind: 'rising', pose: 'rising', st: 4, ac: 18, rc: 26, dmg: [95, 125], vy: [-10, -14], vx: [1.5, 2.5], inv: 6, hits: [2, 3], whip: true },
    ],
    super: { name: N_('Iron Cyclone'), motion: 'qcf2', btn: 'P', kind: 'spin', pose: 'lariat', st: 6, ac: 50, rc: 18, vx: 4, hits: 9, dmg: 42, whip: true },
  },
  {
    id: 'volt', name: 'DOC VOLT', nick: 'Dr. Ozmar Volt', origin: N_('Powerplant Heights'), kit: 'martial',
    bio: N_('Fired from the power company for "unauthorised experiments". Now he IS the power company.'),
    style: S('coat', 'pants', 'boots', 'spiky', ['glasses', 'mustache']),
    colors: { skin: '#eac6a4', hair: '#e8f0ff', top: '#f0f4f8', top2: '#3a4a5a', bottom: '#2b2f3a', shoes: '#3a2a1a', accent: '#5fd4ff', sole: '#111111' },
    body: { height: 298, build: 0.9, muscle: 0.9 }, fx: '#7fe8ff',
    stats: { walk: 3.1, back: 2.8, jump: -16.5, health: 960, power: 1 },
    stance: { crouch: 10, lean: 4, guardF: [50, 140], hand: 'open' },
    specials: [
      { id: 'ball', name: N_('Volt Ball'), motion: 'qcf', btn: 'P', kind: 'projectile', pose: 'pushBlast', st: 14, rc: 30, proj: { speed: [4, 7], dmg: 85, r: 28, style: 'bolt', hits: 2 } },
      { id: 'field', name: N_('Tesla Field'), motion: 'mash', btn: 'P', kind: 'aura', pose: 'aura', st: 6, ac: 34, rc: 16, hits: [5, 7], dmg: [20, 24], r: 95 },
      { id: 'arc', name: N_('Arc Jump'), motion: 'dp', btn: 'K', kind: 'teleport', pose: 'teleport', st: 10, rc: 18, dist: [160, 300] },
    ],
    super: { name: N_('Lightning Rod'), motion: 'qcf2', btn: 'P', kind: 'beam', pose: 'aura', st: 10, rc: 40, hits: 8, dmg: 40, r: 50, style: 'bolt' },
  },
  {
    id: 'rosa', name: 'MAMA ROSA', nick: 'Rosa Bianchi', origin: N_('Little Market'), kit: 'boxer',
    bio: N_('Runs the best pizzeria in the market, and the protection racket out of it. Former heavyweight champion of three districts.'),
    style: S('tee', 'pants', 'sneakers', 'bun', ['gloves', 'earring'], { female: true, print: '♥' }),
    colors: { skin: '#e8b48c', hair: '#5a2a18', top: '#2f9e44', top2: '#f2f2f2', bottom: '#5c3a2a', shoes: '#f2f2f2', accent: '#d42c2c', sole: '#ffffff' },
    body: { height: 296, build: 1.2, muscle: 1.15, belly: 1.12, chest: 1.1 }, fx: '#ff5a3c',
    stats: { walk: 3.1, back: 2.6, jump: -16, health: 1080, power: 1.1 },
    stance: { crouch: 22, lean: 18, guardF: [30, 155], guardB: [25, 150], bob: 8 },
    specials: [
      { id: 'thunder', name: N_('Rolling Thunder'), motion: 'cbf', btn: 'P', kind: 'rush', pose: 'rush', st: 8, ac: 18, rc: 20, vx: [10, 13.5], dmg: [90, 120] },
      { id: 'sunday', name: N_('Sunday Haymaker'), motion: 'qcb', btn: 'P', kind: 'overhead', pose: 'hook', limb: 'fistF', st: 15, ac: 5, rc: 20, dmg: [90, 115], vx: [4, 6] },
      { id: 'pan', name: N_('Pan Counter'), motion: 'qcb', btn: 'K', kind: 'counter', pose: 'counterStance', st: 3, ac: 22, rc: 18, dmg: [120, 150] },
    ],
    super: { name: N_('Mama\'s Wrath'), motion: 'qcf2', btn: 'P', kind: 'rushCombo', pose: 'rush', st: 6, rc: 30, hits: 7, dmg: 50, vx: 11 },
  },
  {
    id: 'jett', name: 'JETT', nick: 'Jett Kowalski', origin: N_('Riverside Skatepark'), kit: 'kicker',
    bio: N_('Fifteen-time winner of the "who can jump the most police cars" contest. The skateboard stays home: it is too fragile for this.'),
    style: S('hoodie', 'shorts', 'sneakers', 'cap', ['headband'], { capBack: false }),
    colors: { skin: '#f2c8a4', hair: '#e0b040', top: '#4a2aa8', top2: '#ffd23f', bottom: '#5a6a3a', shoes: '#111111', accent: '#ffd23f', sole: '#ffffff' },
    body: { height: 280, build: 0.85, muscle: 0.9, head: 1.05 }, fx: '#ffd23f',
    stats: { walk: 3.8, back: 3.3, jump: -18.5, health: 920, power: 0.95 },
    stance: { crouch: 16, lean: 6 },
    specials: [
      { id: 'kickflip', name: N_('Kickflip'), motion: 'cdu', btn: 'K', kind: 'flip', pose: 'backflip', st: 3, ac: 18, rc: 22, dmg: [90, 120], vy: [-11, -14], inv: 6 },
      { id: 'grind', name: N_('Rail Grind'), motion: 'cbf', btn: 'K', kind: 'rush', pose: 'lowPoke', ctx: 'crouch', limb: 'toeF', lvl: 'low', st: 7, ac: 20, rc: 18, vx: [9, 12], dmg: [70, 95], kd: true },
      { id: 'ollie', name: N_('Ollie Dive'), motion: 'qcf', btn: 'K', kind: 'dive', air: true, pose: 'dive', limb: 'toeF', st: 4, vx: [6, 9], vy: [8, 10], dmg: [70, 90] },
    ],
    super: { name: N_('540 Madness'), motion: 'qcf2', btn: 'K', kind: 'spin', pose: 'spin', st: 5, ac: 46, rc: 18, vx: 8, hits: 8, dmg: 44, rise: true },
  },
  {
    id: 'lin', name: 'LIN', nick: '"Ghost" Lin', origin: N_('Lantern Street'), kit: 'martial',
    bio: N_('Teaches tai chi to retirees in the morning and runs the night market\'s security in the evening. Nobody sees her coming.'),
    style: S('gi', 'gi', 'sneakers', 'bun', [], { female: true }),
    colors: { skin: '#f2d2b4', hair: '#0e0e14', top: '#2a8a8a', top2: '#f2e2b0', bottom: '#1a3a4a', shoes: '#111111', accent: '#f2e2b0', sole: '#eeeeee' },
    body: { height: 284, build: 0.8, muscle: 0.85, legs: 1.04 }, fx: '#9be7ff',
    stats: { walk: 3.7, back: 3.3, jump: -18, health: 920, power: 0.95 },
    stance: { width: 1.1, crouch: 22, lean: 0, guardF: [70, 130], guardB: [10, 100], hand: 'open' },
    specials: [
      { id: 'palms', name: N_('Hundred Palms'), motion: 'mash', btn: 'P', kind: 'flurry', poses: ['flurryA', 'flurryB'], limb: 'fistF', st: 5, ac: 32, rc: 14, hits: [6, 8], dmg: [18, 20] },
      { id: 'crane', name: N_('Crane Rise'), motion: 'dp', btn: 'K', kind: 'rising', pose: 'risingKick', limb: 'toeF', st: 4, ac: 14, rc: 24, dmg: [90, 120], vy: [-11, -15], vx: [2, 3], inv: 6, hits: [1, 3] },
      { id: 'ghost', name: N_('Ghost Step'), motion: 'rdp', btn: 'P', kind: 'teleport', pose: 'teleport', st: 8, rc: 16, dist: [180, 340], behind: true },
    ],
    super: { name: N_('Spirit Palm'), motion: 'qcf2', btn: 'P', kind: 'beam', pose: 'pushBlast', st: 10, rc: 40, hits: 6, dmg: 50, r: 50, style: 'spirit' },
  },
  {
    id: 'ivo', name: 'IVO', nick: '"Tank" Petrov', origin: N_('Barracks Road'), kit: 'brawler',
    bio: N_('Twenty years in the army, two in the scrapyard ring. Still makes his bed every morning, even on the floor of the ring.'),
    style: S('tank', 'baggy', 'boots', 'buzz', ['dogtags', 'scar']),
    colors: { skin: '#e4b896', hair: '#4a3a2a', top: '#5a6a3a', top2: '#5a6a3a', bottom: '#6a6a4a', shoes: '#2a2018', accent: '#8a7a4a', sole: '#1a1a1a' },
    body: { height: 312, build: 1.18, muscle: 1.2 }, fx: '#ffb347',
    stats: { walk: 2.9, back: 2.6, jump: -16, health: 1080, power: 1.08 },
    stance: { crouch: 22, lean: 14 },
    specials: [
      { id: 'mortar', name: N_('Mortar Toss'), motion: 'cbf', btn: 'P', kind: 'projectile', pose: 'overhand', st: 12, rc: 26, proj: { speed: [5.5, 8], dmg: 90, r: 24, style: 'grenade', arc: true } },
      { id: 'boot', name: N_('Boot Flip'), motion: 'cdu', btn: 'K', kind: 'flip', pose: 'backflip', st: 3, ac: 18, rc: 24, dmg: [95, 125], vy: [-10, -13], inv: 6 },
      { id: 'dozer', name: N_('Bulldozer'), motion: 'qcf', btn: 'K', kind: 'rush', pose: 'shoulder', st: 10, ac: 16, rc: 22, vx: [9, 12], dmg: [90, 115], armor: 1 },
    ],
    super: { name: N_('Carpet Bomb'), motion: 'qcf2', btn: 'P', kind: 'barrage', pose: 'overhand', st: 10, rc: 36, hits: 6, dmg: 60, style: 'grenade' },
  },
  {
    id: 'delgado', name: 'DELGADO', nick: '"Smoke"', origin: N_('Casino Row'), kit: 'martial',
    bio: N_('Street magician, card shark and escape artist. The cops have arrested him eleven times; he has spent a total of four minutes in a cell.'),
    style: S('suit', 'pants', 'boots', 'slick', ['mustache']),
    colors: { skin: '#d6a07a', hair: '#0a0a0a', top: '#3a1a4a', top2: '#3a1a4a', bottom: '#2a1a3a', shoes: '#0a0a0a', accent: '#d42c2c', sole: '#111111' },
    body: { height: 304, build: 0.9, muscle: 0.9, legs: 1.04 }, fx: '#b06bff',
    stats: { walk: 3.3, back: 3, jump: -17, health: 950, power: 1 },
    stance: { crouch: 10, lean: 2, guardF: [60, 140], hand: 'open' },
    specials: [
      { id: 'smoke', name: N_('Smoke Bomb'), motion: 'qcf', btn: 'P', kind: 'projectile', pose: 'overhand', st: 12, rc: 28, proj: { speed: [5, 7.5], dmg: 70, r: 34, style: 'smoke', stun: 6 } },
      { id: 'cards', name: N_('Card Shark'), motion: 'qcb', btn: 'P', kind: 'projectile', pose: 'overhand', st: 9, rc: 24, proj: { speed: [11, 14], dmg: 55, r: 16, style: 'cards' } },
      { id: 'vanish', name: N_('Vanishing Act'), motion: 'rdp', btn: 'K', kind: 'teleport', pose: 'teleport', st: 8, rc: 16, dist: [180, 340], behind: true },
    ],
    super: { name: N_('Grand Illusion'), motion: 'qcf2', btn: 'P', kind: 'rushCombo', pose: 'palm', st: 4, rc: 30, hits: 7, dmg: 48, vx: 14, teleport: true },
  },
  {
    id: 'nova', name: 'NOVA', nick: '"Pixie" Nova', origin: N_('Basement Shows'), kit: 'kicker',
    bio: N_('Lead singer of a punk band nobody has heard of, because every gig ends in a brawl. She prefers it that way.'),
    style: S('jacket', 'tights', 'boots', 'mohawk', ['earring', 'tattoo'], { female: true }),
    colors: { skin: '#f4d0bc', hair: '#ff3fa4', top: '#1a1a1a', top2: '#c01a1a', bottom: '#2a2a40', shoes: '#111111', accent: '#c0c0c0', sole: '#222222' },
    body: { height: 278, build: 0.8, muscle: 0.85 }, fx: '#ff3fa4',
    stats: { walk: 3.8, back: 3.3, jump: -18.5, health: 900, power: 0.95 },
    stance: { crouch: 14, lean: 8, bob: 9 },
    specials: [
      { id: 'divebomb', name: N_('Divebomb'), motion: 'qcf', btn: 'K', kind: 'dive', air: true, pose: 'dive', limb: 'toeF', st: 4, vx: [7, 10], vy: [9, 11], dmg: [70, 90] },
      { id: 'mosh', name: N_('Mosh Spin'), motion: 'qcb', btn: 'K', kind: 'spin', pose: 'spin', st: 7, ac: 28, rc: 10, vx: [4.5, 6.5], hits: [3, 4], dmg: [28, 32] },
      { id: 'stagedive', name: N_('Stage Dive'), motion: 'dp', btn: 'P', kind: 'rising', pose: 'rising', st: 3, ac: 15, rc: 24, dmg: [90, 120], vy: [-12, -16], vx: [2, 3.5], inv: 7, hits: [1, 2] },
    ],
    super: { name: N_('Encore'), motion: 'qcf2', btn: 'K', kind: 'rushCombo', pose: 'kickFlurryA', st: 5, rc: 30, hits: 8, dmg: 42, vx: 11 },
  },
  {
    id: 'hook', name: 'HOOK', nick: 'Barnes', origin: N_('Pier 13'), kit: 'boxer',
    bio: N_('Has unloaded ships by hand for thirty years. Considers forklifts a passing fad.'),
    style: S('jacket', 'pants', 'boots', 'beanie', ['beard', 'scarf']),
    colors: { skin: '#d8a888', hair: '#8a5a3a', top: '#2a4a6a', top2: '#c8c0b0', bottom: '#3a3a3a', shoes: '#3a2414', accent: '#d42c2c', sole: '#111111' },
    body: { height: 318, build: 1.25, muscle: 1.2, belly: 1.08 }, fx: '#5fb8ff',
    stats: { walk: 2.8, back: 2.4, jump: -15.5, health: 1100, power: 1.12 },
    stance: { width: 1.1, crouch: 20, lean: 16, bob: 5 },
    specials: [
      { id: 'anchor', name: N_('Anchor Hook'), motion: 'qcf', btn: 'P', kind: 'rush', pose: 'hook', st: 9, ac: 12, rc: 22, vx: [6, 9], dmg: [95, 125], launch: -9 },
      { id: 'harbor', name: N_('Harbour Slam'), motion: 'hcf', btn: 'P', kind: 'grab', pose: 'grab', throwPose: 'slam', range: 90, dmg: [180, 220], st: 4, rc: 32 },
      { id: 'wave', name: N_('Wave Breaker'), motion: 'qcb', btn: 'P', kind: 'projectile', pose: 'slam', st: 16, rc: 30, proj: { speed: [5, 7], dmg: 80, r: 30, style: 'wave', ground: true } },
    ],
    super: { name: N_('Tidal Fury'), motion: 'qcf2', btn: 'P', kind: 'rushCombo', pose: 'hook', st: 6, rc: 30, hits: 6, dmg: 60, vx: 9 },
  },
  {
    id: 'santos', name: 'SANTOS', nick: '"Slick" Santos', origin: N_('Uptown'), kit: 'martial',
    bio: N_('Wears a three-thousand dollar suit to every fight and has never needed to have it cleaned.'),
    style: S('suit', 'pants', 'boots', 'slick', ['glasses', 'chain', 'earring']),
    colors: { skin: '#b87a56', hair: '#0a0a0a', top: '#f2f2f2', top2: '#f2f2f2', bottom: '#e8e8e8', shoes: '#6a3a1a', accent: '#d4a01a', sole: '#111111' },
    body: { height: 302, build: 0.95, muscle: 0.95 }, fx: '#ffd700',
    stats: { walk: 3.4, back: 3, jump: -17, health: 970, power: 1 },
    stance: { crouch: 10, lean: 4 },
    specials: [
      { id: 'coin', name: N_('Gold Fang'), motion: 'qcf', btn: 'P', kind: 'projectile', pose: 'jab', st: 9, rc: 24, proj: { speed: [12, 15], dmg: 50, r: 14, style: 'coin' } },
      { id: 'counter', name: N_('Not Today'), motion: 'qcb', btn: 'P', kind: 'counter', pose: 'counterStance', st: 3, ac: 22, rc: 18, dmg: [120, 150] },
      { id: 'kneelift', name: N_('Knee Lift'), motion: 'dp', btn: 'K', kind: 'rising', pose: 'knee', limb: 'knF', st: 4, ac: 12, rc: 24, dmg: [95, 125], vy: [-9, -12], vx: [2, 3], inv: 6, hits: [1, 2] },
    ],
    super: { name: N_('Payday'), motion: 'qcf2', btn: 'P', kind: 'rushCombo', pose: 'cross', st: 5, rc: 30, hits: 7, dmg: 50, vx: 12 },
  },
  {
    id: 'tamsin', name: 'TAMSIN', nick: '"Tiger" Tamsin', origin: N_('Gym 88'), kit: 'muaythai',
    bio: N_('Undefeated in 61 bouts in the eight-limbs art. Wants number 62 to at least be a challenge.'),
    style: S('sports', 'shorts', 'barefoot', 'bob', ['wraps', 'headband'], { female: true }),
    colors: { skin: '#c8906a', hair: '#1a0e0a', top: '#d42c2c', top2: '#d42c2c', bottom: '#d42c2c', shoes: '#c8906a', accent: '#ffd23f' },
    body: { height: 286, build: 0.86, muscle: 1.05, legs: 1.03 }, fx: '#ff7a1e',
    stats: { walk: 3.6, back: 3.1, jump: -17.5, health: 950, power: 1.02 },
    stance: { crouch: 12, lean: 2, guardF: [20, 165], guardB: [15, 165], bob: 7 },
    specials: [
      { id: 'tknee', name: N_('Tiger Knee'), motion: 'dp', btn: 'K', kind: 'rising', pose: 'knee', limb: 'knF', st: 4, ac: 16, rc: 22, dmg: [90, 125], vy: [-9, -12], vx: [4, 6], inv: 5, hits: [1, 2] },
      { id: 'erush', name: N_('Elbow Rush'), motion: 'qcf', btn: 'P', kind: 'rush', pose: 'elbow', limb: 'elF', st: 8, ac: 14, rc: 20, vx: [8, 11], dmg: [85, 110] },
      { id: 'clinch', name: N_('Clinch Knee'), motion: 'hcf', btn: 'K', kind: 'grab', pose: 'grab', throwPose: 'knee', range: 85, dmg: [170, 210], st: 4, rc: 30 },
    ],
    super: { name: N_('Tiger Fury'), motion: 'qcf2', btn: 'K', kind: 'rushCombo', pose: 'knee', st: 5, rc: 30, hits: 8, dmg: 44, vx: 11 },
  },
];

export const BOSSES = [
  {
    id: 'sal', name: 'BIG SAL', nick: N_('The Loan Shark'), origin: N_('Gold Coast Lounge'), kit: 'grappler', boss: 1,
    bio: N_('Everybody in the Eastside owes Sal money. Those who could not pay now owe him their teeth.'),
    style: S('suit', 'pants', 'boots', 'bald', ['chain', 'glasses', 'goatee']),
    colors: { skin: '#e8b090', hair: '#2a1a0a', top: '#7a1a1a', top2: '#7a1a1a', bottom: '#2a1010', shoes: '#0a0a0a', accent: '#ffd700', sole: '#111111' },
    body: { height: 340, build: 1.55, muscle: 1.15, belly: 1.35, head: 0.95 }, fx: '#ffd700',
    stats: { walk: 2.6, back: 2.2, jump: -15, health: 1350, power: 1.2 },
    stance: { width: 1.2, crouch: 18, lean: 10, bob: 4 },
    specials: [
      { id: 'collect', name: N_('Collection Call'), motion: 'qcf', btn: 'P', kind: 'rush', pose: 'shoulder', st: 10, ac: 18, rc: 22, vx: [9, 12], dmg: [100, 130], armor: 2 },
      { id: 'crush', name: N_('Debt Crusher'), motion: '360', btn: 'P', kind: 'grab', pose: 'grab', throwPose: 'slam', range: 100, dmg: [210, 250], st: 4, rc: 34 },
      { id: 'goldtoss', name: N_('Gold Toss'), motion: 'qcb', btn: 'P', kind: 'projectile', pose: 'overhand', st: 12, rc: 26, proj: { speed: [7, 10], dmg: 80, r: 22, style: 'coin', hits: 1 } },
    ],
    super: { name: N_('Foreclosure'), motion: 'qcf2', btn: 'P', kind: 'grab', pose: 'grab', throwPose: 'slam', range: 130, dmg: 380, st: 2, rc: 40 },
  },
  {
    id: 'viper', name: 'LADY VIPER', nick: N_('Queen of the Eastside'), origin: N_('Serpent Tower'), kit: 'kicker', boss: 2,
    bio: N_('Took over the Eastside crews in one night. Nobody talks about what happened to the previous management.'),
    style: S('coat', 'tights', 'boots', 'long', ['earring'], { female: true }),
    colors: { skin: '#f0d0b8', hair: '#0e1a0e', top: '#3a1a5a', top2: '#7cff5f', bottom: '#1a1a2a', shoes: '#0a0a0a', accent: '#7cff5f', sole: '#111111', eyes: '#7cff5f' },
    body: { height: 300, build: 0.84, muscle: 0.9, legs: 1.08 }, fx: '#7cff5f',
    stats: { walk: 3.9, back: 3.4, jump: -18, health: 1300, power: 1.12 },
    stance: { width: 1.05, crouch: 10, lean: 2, hand: 'open' },
    specials: [
      { id: 'venom', name: N_('Venom Spit'), motion: 'qcf', btn: 'P', kind: 'projectile', pose: 'pushBlast', st: 11, rc: 26, proj: { speed: [7, 10], dmg: 80, r: 24, style: 'poison', hits: 1 } },
      { id: 'fang', name: N_('Fang Flip'), motion: 'cdu', btn: 'K', kind: 'flip', pose: 'backflip', st: 3, ac: 18, rc: 22, dmg: [100, 130], vy: [-11, -14], inv: 7 },
      { id: 'coil', name: N_('Coil Strike'), motion: 'qcb', btn: 'K', kind: 'spin', pose: 'spin', st: 6, ac: 30, rc: 10, vx: [5, 7], hits: [3, 5], dmg: [30, 34] },
    ],
    super: { name: N_('Viper Pit'), motion: 'qcf2', btn: 'P', kind: 'beam', pose: 'pushBlast', st: 8, rc: 36, hits: 8, dmg: 46, r: 50, style: 'poison' },
  },
  {
    id: 'warden', name: 'THE WARDEN', nick: 'Iron Maxwell', origin: N_('Blackgate Pen'), kit: 'grappler', boss: 3,
    bio: N_('Runs the city\'s prison like a kingdom and its fight pits like a business. Has never lost a riot.'),
    style: S('jacket', 'pants', 'boots', 'cap', ['glasses', 'belt', 'gloves', 'mustache']),
    colors: { skin: '#d8a888', hair: '#3a3a3a', top: '#2a3a5a', top2: '#c8c8c8', bottom: '#1a2a4a', shoes: '#0a0a0a', accent: '#1a2030', sole: '#111111' },
    body: { height: 350, build: 1.4, muscle: 1.3, belly: 1.1 }, fx: '#ff4040',
    stats: { walk: 2.8, back: 2.4, jump: -15, health: 1500, power: 1.25 },
    stance: { width: 1.2, crouch: 18, lean: 12 },
    specials: [
      { id: 'riot', name: N_('Riot Charge'), motion: 'qcf', btn: 'K', kind: 'rush', pose: 'shoulder', st: 10, ac: 18, rc: 22, vx: [10, 13], dmg: [100, 135], armor: 2 },
      { id: 'lockdown', name: N_('Lockdown'), motion: '360', btn: 'P', kind: 'grab', pose: 'grab', throwPose: 'slam', range: 105, dmg: [220, 260], st: 4, rc: 34 },
      { id: 'teargas', name: N_('Tear Gas'), motion: 'qcf', btn: 'P', kind: 'projectile', pose: 'overhand', st: 12, rc: 26, proj: { speed: [5, 7], dmg: 80, r: 36, style: 'smoke', stun: 8, arc: true } },
    ],
    super: { name: N_('Solitary'), motion: 'qcf2', btn: 'P', kind: 'rushCombo', pose: 'hook', st: 6, rc: 30, hits: 7, dmg: 60, vx: 10 },
  },
  {
    id: 'kain', name: 'KAIN', nick: N_('The Overlord'), origin: N_('Summit Tower'), kit: 'martial', boss: 4, mega: true,
    bio: N_('Owns the city, the police, the courts and the night. The tournament was his idea: he wanted to see who would make it to the top floor.'),
    style: S('coat', 'pants', 'boots', 'spiky', ['gloves', 'scar']),
    colors: { skin: '#d8b8a0', hair: '#f4f4ff', top: '#141418', top2: '#b0102a', bottom: '#141418', shoes: '#0a0a0a', accent: '#b0102a', sole: '#111111', eyes: '#ff2040' },
    body: { height: 360, build: 1.25, muscle: 1.25, legs: 1.05 }, fx: '#ff2040',
    stats: { walk: 3.4, back: 3.1, jump: -17, health: 2000, power: 1.3 },
    stance: { width: 1.1, crouch: 12, lean: 4, guardF: [60, 130], hand: 'open' },
    specials: [
      { id: 'dark', name: N_('Overlord Flame'), motion: 'qcf', btn: 'P', kind: 'projectile', pose: 'pushBlast', st: 11, rc: 26, proj: { speed: [7, 10.5], dmg: 95, r: 34, style: 'fire', hits: 2 } },
      { id: 'ascend', name: N_('Ascension'), motion: 'dp', btn: 'P', kind: 'rising', pose: 'rising', st: 3, ac: 18, rc: 24, dmg: [110, 150], vy: [-13, -17], vx: [2, 4], inv: 8, hits: [2, 4] },
      { id: 'shift', name: N_('Shadow Shift'), motion: 'rdp', btn: 'K', kind: 'teleport', pose: 'teleport', st: 6, rc: 12, dist: [200, 360], behind: true },
    ],
    super: { name: N_('Judgement'), motion: 'qcf2', btn: 'P', kind: 'beam', pose: 'aura', st: 8, rc: 36, hits: 10, dmg: 48, r: 64, style: 'fire' },
  },
];

export const ALL = [...FIGHTERS, ...BOSSES];
export const byId = (id) => ALL.find((f) => f.id === id) || FIGHTERS[0];

/** Human readable motion notation for the move list. */
export const MOTION_TEXT = {
  qcf: '↓↘→', qcb: '↓↙←', dp: '→↓↘', rdp: '←↓↙', hcf: '←↙↓↘→', hcb: '→↘↓↙←', 360: '↻ 360°',
  qcf2: '↓↘→↓↘→', cbf: '[←] →', cdu: '[↓] ↑', mash: N_('rapidly'),
};
