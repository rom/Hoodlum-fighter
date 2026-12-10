// Pose and animation library. Poses are authored in degrees for a 300 unit
// tall reference body (see rig.js for the angle conventions) and compiled
// per fighter, so tall, short, wide and narrow fighters share them.
//
// Looping animations (idle, walk...) are lists of keys {d: frames, p: pose}.
// Attacks are not keyed by time: a move has `pre` (wind-up) and `hit`
// (extended) poses and the engine blends stance -> pre -> hit -> stance
// using the move's own startup / active / recovery frame counts, so what you
// see always matches the frame data and the hitbox (which is taken from the
// solved joint positions).

import { compilePose, blendPose, copyPose } from './rig.js';
import { easeInOut, easeOut } from './util.js';

/** The neutral fighting stance; `st` are per-fighter stance tweaks. */
export function stance(st = {}) {
  const w = st.width || 1;
  return {
    hip: [st.hipX || 0, st.crouch ?? 14],
    torso: st.lean ?? 8,
    head: st.headTilt ?? 4,
    aF: st.guardF || [35, 150],
    aB: st.guardB || [22, 140],
    lF: { ik: [38 * w, 0] },
    lB: { ik: [-42 * w, 0] },
    hF: st.hand || 'fist', hB: st.hand || 'fist',
    rot: 0, sx: 1, sq: 0,
  };
}

const m = (a, b) => ({ ...a, ...b });

/** Looping and reaction animations built on a stance. */
export function baseAnims(st = {}) {
  const S = stance(st);
  const w = st.width || 1;
  const bob = st.bob ?? 6;
  const crouch = m(S, { hip: [6, 66], torso: 22, head: 10, lF: { ik: [44 * w, 0] }, lB: { ik: [-36 * w, 0], foot: 110 }, aF: [55, 160], aB: [40, 150] });
  return {
    stance: S,
    crouchPose: crouch,
    idle: { loop: true, keys: [
      { d: 18, p: m(S, { hip: [S.hip[0], S.hip[1] + bob], aF: [S.aF[0] + 4, S.aF[1] - 4], torso: S.torso + 2 }) },
      { d: 18, p: S },
    ] },
    walkF: { loop: true, keys: [
      { d: 8, p: m(S, { hip: [6, S.hip[1] + 4], lF: { ik: [52 * w, -16] }, lB: { ik: [-34 * w, 0] } }) },
      { d: 8, p: m(S, { hip: [10, S.hip[1]], lF: { ik: [46 * w, 0] }, lB: { ik: [-26 * w, 0] } }) },
      { d: 8, p: m(S, { hip: [6, S.hip[1] + 4], lF: { ik: [40 * w, 0] }, lB: { ik: [-12 * w, -18] } }) },
      { d: 8, p: m(S, { hip: [2, S.hip[1]], lF: { ik: [36 * w, 0] }, lB: { ik: [-44 * w, 0] } }) },
    ] },
    walkB: { loop: true, keys: [
      { d: 9, p: m(S, { hip: [-4, S.hip[1] + 4], lB: { ik: [-56 * w, -16] }, lF: { ik: [30 * w, 0] }, torso: S.torso - 4 }) },
      { d: 9, p: m(S, { hip: [-8, S.hip[1]], lB: { ik: [-50 * w, 0] }, lF: { ik: [22 * w, 0] }, torso: S.torso - 4 }) },
      { d: 9, p: m(S, { hip: [-4, S.hip[1] + 4], lB: { ik: [-40 * w, 0] }, lF: { ik: [30 * w, -18] }, torso: S.torso - 4 }) },
      { d: 9, p: m(S, { hip: [0, S.hip[1]], lB: { ik: [-46 * w, 0] }, lF: { ik: [40 * w, 0] }, torso: S.torso - 4 }) },
    ] },
    crouch: { loop: true, keys: [
      { d: 20, p: m(crouch, { hip: [6, 70] }) },
      { d: 20, p: crouch },
    ] },
    jumpSquat: { keys: [{ d: 4, p: m(S, { hip: [0, 50], torso: 18, lF: { ik: [40, 0] }, lB: { ik: [-40, 0] }, aF: [20, 120], aB: [10, 110] }) }] },
    jump: { keys: [
      { d: 8, p: m(S, { hip: [0, 0], torso: 4, lF: [20, 10, 120], lB: [-10, -20, 70], aF: [60, 150], aB: [40, 140] }) },
      { d: 14, p: m(S, { hip: [0, 0], torso: 10, lF: [80, -10, 70], lB: [50, -40, 60], aF: [50, 160], aB: [40, 150] }) },
      { d: 40, p: m(S, { hip: [0, 0], torso: 6, lF: [40, 0, 100], lB: [0, -20, 80], aF: [45, 155], aB: [30, 145] }) },
    ] },
    jumpFlip: { keys: [
      { d: 60, p: m(S, { hip: [0, 0], torso: 30, head: 40, lF: [110, -20, 60], lB: [100, -30, 60], aF: [80, 30], aB: [60, 20] }) },
    ] },
    land: { keys: [{ d: 4, p: m(S, { hip: [0, 46], torso: 16, aF: [40, 140], aB: [30, 130] }) }] },
    dashF: { keys: [
      { d: 6, p: m(S, { hip: [20, 20], torso: 26, lF: { ik: [60, -20] }, lB: { ik: [-60, 0] }, aF: [10, 120], aB: [-30, 60] }) },
      { d: 10, p: m(S, { hip: [10, 30], torso: 18 }) },
    ] },
    dashB: { keys: [
      { d: 6, p: m(S, { hip: [-14, 6], torso: -10, lF: { ik: [30, -30] }, lB: { ik: [-50, -10] } }) },
      { d: 10, p: m(S, { hip: [-6, 34], torso: 4 }) },
    ] },
    block: { keys: [{ d: 3, p: m(S, { hip: [-6, 24], torso: -6, head: 12, aF: [70, 172], aB: [58, 170], hF: 'fist', hB: 'fist' }) }] },
    blockLow: { keys: [{ d: 3, p: m(crouch, { torso: 10, head: 18, aF: [80, 165], aB: [70, 168] }) }] },
    hitHigh: { keys: [
      { d: 3, p: m(S, { hip: [-14, 22], torso: -22, head: -36, aF: [10, 70], aB: [-30, 40], face: 'hurt', hF: 'open', hB: 'open' }) },
      { d: 30, p: m(S, { hip: [-8, 18], torso: -8, head: -10, face: 'hurt' }) },
    ] },
    hitLow: { keys: [
      { d: 3, p: m(S, { hip: [-8, 34], torso: 38, head: 30, aF: [10, 30], aB: [0, 20], face: 'hurt', hF: 'open', hB: 'open' }) },
      { d: 30, p: m(S, { hip: [-4, 24], torso: 18, face: 'hurt' }) },
    ] },
    hitCrouch: { keys: [
      { d: 3, p: m(crouch, { torso: -10, head: -30, aF: [10, 60], face: 'hurt' }) },
      { d: 30, p: crouch },
    ] },
    air: { keys: [ // juggled / knocked into the air
      { d: 6, p: m(S, { hip: [0, 0], torso: -50, head: -40, lF: [60, 30, 120], lB: [30, 10, 110], aF: [-80, -60], aB: [-120, -90], face: 'hurt', hF: 'open', hB: 'open' }) },
      { d: 40, p: m(S, { hip: [0, 0], torso: -80, head: -60, lF: [50, 70, 150], lB: [20, 40, 130], aF: [-130, -100], aB: [-150, -130], face: 'hurt', hF: 'open', hB: 'open' }) },
    ] },
    lie: { keys: [{ d: 10, p: m(S, { hip: [0, 126], torso: -86, head: -80, lF: [86, 92, 170], lB: [80, 98, 175], aF: [-160, -150], aB: [-120, -100], face: 'ko', hF: 'open', hB: 'open' }) }] },
    getup: { keys: [
      { d: 10, p: m(S, { hip: [0, 110], torso: -40, head: -20, lF: { ik: [30, 0] }, lB: [60, 60, 150], aB: [-40, -20], aF: [-10, 0], hF: 'open', hB: 'open' }) },
      { d: 10, p: m(crouch, { hip: [0, 70] }) },
      { d: 8, p: S },
    ] },
    stun: { loop: true, keys: [
      { d: 20, p: m(S, { hip: [0, 30], torso: 20, head: 40, aF: [5, 10], aB: [-5, 5], face: 'ko', hF: 'open', hB: 'open' }) },
      { d: 20, p: m(S, { hip: [6, 34], torso: 26, head: 30, aF: [10, 20], aB: [0, 10], face: 'ko', hF: 'open', hB: 'open' }) },
    ] },
    victory: { keys: [
      { d: 14, p: m(S, { hip: [0, 30], torso: 20, aF: [40, 120], aB: [20, 100] }) },
      { d: 20, p: m(S, { hip: [0, 4], torso: -4, head: -10, aF: [170, 178], aB: [10, 40], lF: { ik: [24, 0] }, lB: { ik: [-24, 0] }, face: 'shout' }) },
      { d: 999, p: m(S, { hip: [0, 2], torso: -6, head: -12, aF: [176, 180], aB: [12, 40], lF: { ik: [22, 0] }, lB: { ik: [-24, 0] }, face: 'shout' }) },
    ] },
    victory2: { keys: [ // flex
      { d: 16, p: m(S, { hip: [0, 24], torso: 10, aF: [60, 150], aB: [40, 140] }) },
      { d: 999, p: m(S, { hip: [0, 6], torso: 0, head: -6, aF: [95, 175], aB: [-95, -175], lF: { ik: [36, 0] }, lB: { ik: [-36, 0] }, face: 'shout' }) },
    ] },
    victory3: { keys: [ // arms crossed, cool
      { d: 16, p: m(S, { hip: [0, 12], torso: 0 }) },
      { d: 999, p: m(S, { hip: [0, 0], torso: -4, head: -4, aF: [40, 100], aB: [50, 110], lF: { ik: [20, 0] }, lB: { ik: [-26, 0] } }) },
    ] },
    taunt: { keys: [
      { d: 12, p: m(S, { hip: [0, 10], torso: -4, aF: [100, 150], hF: 'open' }) },
      { d: 10, p: m(S, { hip: [0, 10], torso: -4, aF: [100, 115], hF: 'open' }) },
      { d: 10, p: m(S, { hip: [0, 10], torso: -4, aF: [100, 150], hF: 'open' }) },
      { d: 14, p: S },
    ] },
    intro: { keys: [
      { d: 30, p: m(S, { hip: [0, 0], torso: -6, head: -10, aF: [10, 30], aB: [8, 25], lF: { ik: [20, 0] }, lB: { ik: [-22, 0] }, hF: 'open', hB: 'open' }) },
      { d: 20, p: m(S, { hip: [0, 0], torso: -6, head: -10, aF: [130, 160], aB: [5, 25], lF: { ik: [20, 0] }, lB: { ik: [-22, 0] } }) },
      { d: 20, p: S },
    ] },
    thrown: { keys: [{ d: 60, p: m(S, { hip: [0, 10], torso: -70, head: -50, lF: [60, 80, 160], lB: [20, 40, 140], aF: [-100, -90], aB: [-140, -100], face: 'hurt', hF: 'open', hB: 'open' }) }] },
    ko: { keys: [
      { d: 8, p: m(S, { hip: [0, 0], torso: -50, head: -50, lF: [70, 50, 140], lB: [40, 30, 120], aF: [-100, -80], aB: [-140, -120], face: 'ko', hF: 'open', hB: 'open' }) },
      { d: 999, p: m(S, { hip: [0, 0], torso: -70, head: -70, lF: [60, 80, 160], lB: [30, 60, 150], aF: [-130, -110], aB: [-160, -140], face: 'ko', hF: 'open', hB: 'open' }) },
    ] },
  };
}

// --- attack poses ----------------------------------------------------------------------
// Each entry: { pre, hit, [mid] } as pose *patches* applied on top of the
// stance (standing), the crouch pose (crouching) or a neutral air pose.

export const ATTACK_POSES = {
  // standing normals
  jab: { pre: { aF: [60, 120], torso: 10 }, hit: { hip: [10, 16], torso: 14, aF: [92, 90], aB: [30, 150], lF: { ik: [46, 0] } } },
  cross: { pre: { aF: [20, 120], torso: -4, hip: [-6, 18] }, hit: { hip: [24, 22], torso: 28, head: 18, aF: [94, 90], aB: [10, 120], lF: { ik: [62, 0] }, lB: { ik: [-34, 0], foot: 120 }, face: 'shout' } },
  hook: { pre: { aF: [40, 60], torso: -10 }, hit: { hip: [16, 22], torso: 24, aF: [110, 60], aB: [20, 140], face: 'shout' } },
  palm: { pre: { aF: [10, 80], hF: 'open', torso: 0 }, hit: { hip: [18, 20], torso: 20, aF: [90, 92], hF: 'palm', lF: { ik: [58, 0] }, face: 'shout' } },
  elbow: { pre: { aF: [60, 160], torso: 0 }, hit: { hip: [20, 18], torso: 22, aF: [100, 200], aB: [30, 150], lF: { ik: [52, 0] } } },
  snapKick: { pre: { lF: [50, -40, 50], torso: 0 }, hit: { hip: [0, 10], torso: -10, lF: [84, 86, 170], aF: [40, 150] } },
  roundhouse: { pre: { lF: [70, -10, 60], torso: -10, hip: [0, 6] }, hit: { hip: [-10, 8], torso: -34, head: -10, lF: [124, 116, 196], lB: { ik: [-20, 0] }, aF: [60, 140], aB: [-20, 60], face: 'shout' } },
  knee: { pre: { lF: [40, -20, 60] }, hit: { hip: [10, 8], torso: 10, lF: [110, -10, 70], aF: [100, 130], aB: [90, 130] } },
  sideKick: { pre: { lF: [100, -20, 80], torso: -20 }, hit: { hip: [-6, 10], torso: -38, lF: [96, 94, 180], aF: [50, 120], face: 'shout' } },
  axeKick: { pre: { lF: [170, 160, 200], torso: -30 }, hit: { hip: [10, 14], torso: 10, lF: [100, 110, 190], face: 'shout' } },
  headbuttS: { pre: { torso: -20, head: -30 }, hit: { hip: [20, 18], torso: 40, head: 60, lF: { ik: [60, 0] } } },
  // crouching normals
  cJab: { pre: { aF: [70, 130] }, hit: { aF: [96, 94], torso: 20, hip: [10, 64] } },
  uppercut: { pre: { aF: [20, 60], hip: [0, 80], torso: 30 }, hit: { aF: [170, 172], torso: -6, head: -16, hip: [10, 40], lF: { ik: [40, 0] }, face: 'shout' } },
  lowPoke: { pre: { lF: [70, 0, 90] }, hit: { lF: [86, 92, 175], torso: 18, aF: [60, 150] } },
  sweep: { pre: { hip: [-10, 90], torso: 40 }, hit: { hip: [-20, 96], torso: 46, head: 30, lF: [88, 90, 178], lB: { ik: [-30, 0], foot: 130 }, aF: [-20, 20], aB: [-60, 0], face: 'shout' } },
  // air normals
  jPunch: { pre: { aF: [40, 120] }, hit: { aF: [70, 66], torso: 24 } },
  jHammer: { pre: { aF: [170, 150], aB: [150, 140], torso: -16 }, hit: { aF: [70, 40], aB: [60, 40], torso: 30, head: 30, face: 'shout' } },
  jKnee: { pre: { lF: [70, -20, 50] }, hit: { lF: [100, 0, 70], torso: 6 } },
  jKick: { pre: { lF: [60, -30, 40], lB: [50, -40, 40] }, hit: { lF: [62, 50, 140], lB: [80, -40, 40], torso: -18, aF: [80, 150], face: 'shout' } },
  // throws
  grab: { pre: { aF: [80, 110], aB: [70, 100], hF: 'open', hB: 'open' }, hit: { hip: [12, 20], torso: 20, aF: [92, 96], aB: [88, 94], hF: 'claw', hB: 'claw' } },
  toss: { pre: { aF: [140, 160], aB: [140, 160], torso: -20, hip: [0, 6] }, hit: { hip: [26, 40], torso: 50, head: 40, aF: [60, 70], aB: [50, 60], face: 'shout' } },
  // specials
  pushBlast: { pre: { aF: [-40, 40], aB: [-50, 30], hF: 'open', hB: 'open', torso: -6, hip: [-10, 30], lF: { ik: [56, 0] }, lB: { ik: [-50, 0] } },
    hit: { aF: [92, 92], aB: [86, 88], hF: 'palm', hB: 'palm', torso: 22, head: 14, hip: [24, 34], lF: { ik: [66, 0] }, lB: { ik: [-46, 0], foot: 120 }, face: 'shout' } },
  overhand: { pre: { aF: [-150, -120], aB: [70, 120], torso: -24, hip: [-12, 22], hF: 'open' }, hit: { aF: [110, 100], aB: [-20, 40], torso: 30, hip: [22, 30], lF: { ik: [64, 0] }, face: 'shout', hF: 'open' } },
  rising: { pre: { hip: [0, 80], torso: 34, aF: [20, 60] }, hit: { hip: [10, 0], torso: -6, head: -20, aF: [168, 176], aB: [10, 60], lF: [40, -40, 70], lB: [-10, 10, 100], face: 'shout' } },
  risingKick: { pre: { hip: [0, 70], torso: 20 }, hit: { hip: [0, 0], torso: -40, head: -30, lF: [176, 180, 250], lB: [-10, 0, 100], aF: [-40, 20], aB: [-80, -20], face: 'shout' } },
  spin: { pre: { hip: [0, 30], torso: 0 }, hit: { hip: [0, 0], torso: 0, head: 0, lF: [92, 90, 175], lB: [-30, -20, 70], aF: [100, 95], aB: [-95, -95], hF: 'open', hB: 'open' } },
  rush: { pre: { hip: [-10, 30], torso: 10, aF: [30, 100] }, hit: { hip: [30, 30], torso: 40, head: 30, aF: [92, 90], aB: [20, 120], lF: { ik: [70, 0] }, lB: { ik: [-50, -20], foot: 120 }, face: 'shout' } },
  shoulder: { pre: { hip: [-10, 30], torso: 0, aF: [60, 160] }, hit: { hip: [30, 34], torso: 46, head: 20, aF: [40, 150], aB: [20, 120], lF: { ik: [70, 0] }, lB: { ik: [-60, 0], foot: 120 }, face: 'shout' } },
  flurryA: { pre: { aF: [80, 110], hF: 'open' }, hit: { aF: [95, 92], aB: [70, 130], torso: 16, hF: 'palm', face: 'shout' } },
  flurryB: { pre: { aB: [80, 110], hB: 'open' }, hit: { aB: [96, 94], aF: [60, 130], torso: 18, hB: 'palm', face: 'shout' } },
  kickFlurryA: { pre: { lF: [90, 40, 120] }, hit: { lF: [100, 98, 188], torso: -26, face: 'shout' } },
  kickFlurryB: { pre: { lF: [80, 30, 120] }, hit: { lF: [72, 74, 160], torso: -20 } },
  backflip: { pre: { hip: [0, 60], torso: 20 }, hit: { hip: [0, 0], torso: -10, head: -20, lF: [160, 165, 240], lB: [20, -10, 90], aF: [-60, -20], aB: [-90, -40], face: 'shout' } },
  dive: { pre: { lF: [70, -10, 60] }, hit: { lF: [50, 36, 120], lB: [100, -20, 60], torso: -22, aF: [100, 150], aB: [-40, 0], face: 'shout' } },
  headbutt: { pre: { hip: [-10, 40], torso: 10 }, hit: { hip: [20, 30], torso: 86, head: 90, aF: [-70, -60], aB: [-80, -70], lF: [-20, -30, 60], lB: [-40, -50, 40], face: 'shout' } },
  stomp: { pre: { lF: [100, 20, 110], torso: -14 }, hit: { lF: [40, 10, 90], torso: 10, hip: [6, 30] } },
  aura: { pre: { aF: [60, 100], aB: [60, 100], hF: 'open', hB: 'open', hip: [0, 30] }, hit: { aF: [130, 150], aB: [130, 150], hF: 'claw', hB: 'claw', torso: -10, head: -20, hip: [0, 30], lF: { ik: [50, 0] }, lB: { ik: [-50, 0] }, face: 'shout' } },
  counterStance: { pre: { aF: [80, 160], aB: [40, 120], hF: 'open', hB: 'open', torso: -4 }, hit: { aF: [70, 170], aB: [50, 140], hF: 'open', hB: 'open', torso: -8, hip: [-6, 24] } },
  slam: { pre: { aF: [170, 175], aB: [170, 175], torso: -20, hip: [0, 0] }, hit: { aF: [60, 40], aB: [50, 30], torso: 50, head: 40, hip: [10, 60], face: 'shout' } },
  teleport: { pre: { aF: [150, 170], hF: 'open', torso: -10 }, hit: { aF: [60, 160], hF: 'open', torso: 0 } },
  lariat: { pre: { aF: [-60, -30], aB: [-60, -30], hF: 'open', hB: 'open' }, hit: { aF: [95, 95], aB: [-95, -95], hF: 'open', hB: 'open', hip: [0, 20], torso: 0, face: 'shout' } },
  taunt: { pre: { aF: [100, 150], hF: 'open' }, hit: { aF: [100, 115], hF: 'open' } },
};

// --- runtime animation player ---------------------------------------------------------

/** Compiles the base animations and attack poses for one fighter. */
export class PoseBook {
  constructor(dims, st) {
    this.dims = dims;
    this.anims = baseAnims(st);
    this.S = this.anims.stance;
    this.compiledStance = compilePose(this.S, dims);
    this.compiledCrouch = compilePose(this.anims.crouchPose, dims, this.compiledStance);
    this.airBase = compilePose({ ...this.S, hip: [0, 0], lF: [40, 0, 100], lB: [0, -20, 80] }, dims, this.compiledStance);
    this.cache = new Map();
    this.keyCache = new Map();
    this.custom = st.attackPoses || {};
  }
  keys(name) {
    let k = this.keyCache.get(name);
    if (k) return k;
    const a = this.anims[name] || this.anims.idle;
    let prev = this.compiledStance;
    k = { loop: !!a.loop, total: 0, keys: [] };
    for (const key of a.keys) {
      const c = compilePose({ ...this.S, ...key.p }, this.dims, null);
      k.keys.push({ d: key.d, pose: c });
      k.total += key.d;
      prev = c;
    }
    void prev;
    this.keyCache.set(name, k);
    return k;
  }
  /** Pose of a keyed animation at frame t (blends from `from` on entry). */
  sample(name, t, out) {
    const k = this.keys(name);
    if (k.loop) t = t % k.total;
    let acc = 0;
    for (let i = 0; i < k.keys.length; i++) {
      const key = k.keys[i];
      if (t < acc + key.d || i === k.keys.length - 1) {
        const prev = i === 0 ? (k.loop ? k.keys[k.keys.length - 1].pose : this.compiledStance) : k.keys[i - 1].pose;
        const u = Math.min(1, (t - acc) / key.d);
        return blendPose(prev, key.pose, easeInOut(u), out);
      }
      acc += key.d;
    }
    return copyPose(k.keys[0].pose, out);
  }
  attack(name, ctxPose) {
    const id = name + '|' + ctxPose;
    let a = this.cache.get(id);
    if (a) return a;
    const src = this.custom[name] || ATTACK_POSES[name] || ATTACK_POSES.jab;
    const base = ctxPose === 'crouch' ? { ...this.S, ...this.anims.crouchPose } : ctxPose === 'air' ? { ...this.S, hip: [0, 0], lF: [40, 0, 100], lB: [0, -20, 80] } : this.S;
    const basePose = ctxPose === 'crouch' ? this.compiledCrouch : ctxPose === 'air' ? this.airBase : this.compiledStance;
    a = {
      base: basePose,
      pre: compilePose({ ...base, ...src.pre }, this.dims, null),
      hit: compilePose({ ...base, ...src.pre, ...src.hit }, this.dims, null),
    };
    this.cache.set(id, a);
    return a;
  }
  /**
   * Pose for an attack at frame t given frame data: startup frames blend
   * base -> pre -> hit, active frames hold hit, recovery returns to base.
   */
  sampleAttack(name, ctxPose, t, startup, active, recovery, out, from) {
    const a = this.attack(name, ctxPose);
    const base = from || a.base;
    if (t < startup) {
      const u = t / Math.max(1, startup);
      if (u < 0.55) return blendPose(base, a.pre, easeOut(u / 0.55), out);
      return blendPose(a.pre, a.hit, easeOut((u - 0.55) / 0.45), out);
    }
    if (t < startup + active) return blendPose(a.hit, a.hit, 1, out);
    const u = Math.min(1, (t - startup - active) / Math.max(1, recovery));
    return blendPose(a.hit, a.base, easeInOut(u), out);
  }
}
