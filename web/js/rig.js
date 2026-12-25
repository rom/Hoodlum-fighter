// Skeletal character rig: body proportions, pose compilation (forward and
// inverse kinematics), interpolation, secondary motion (hair, scarves, tails)
// and the shaded vector renderer that draws every fighter.
//
// Coordinates: a fighter is described facing right, origin on the floor
// between the feet, x forward, y down (canvas convention, so "up" is -y).
// Every segment angle is ABSOLUTE and measured from straight down, positive
// rotating toward the facing direction: 0 = hanging down, 90 = pointing
// forward, 180 = straight up, -90 = pointing backward. The torso and head
// use the same convention for the "up" direction (0 = upright, + = leaning
// forward). Authoring is in degrees; compiled poses are radians.

import { clamp, lerp, rgb, shade, mix, css, hueRotate, TAU } from './util.js';

const D2R = Math.PI / 180;

// Indices into a compiled pose vector.
const P = {
  hx: 0, hy: 1, torso: 2, head: 3,
  aFu: 4, aFf: 5, aBu: 6, aBf: 7,
  lFt: 8, lFs: 9, lBt: 10, lBs: 11,
  fF: 12, fB: 13, rot: 14, sx: 15, sq: 16,
};
const NP = 17;

/** Body dimensions for a fighter definition. */
export function makeDims(body = {}) {
  const H = body.height || 300;
  const b = body.build || 1;
  const m = body.muscle || 1;
  const L = body.legs || 1;
  const A = body.arms || 1;
  const d = {
    H, build: b, muscle: m,
    thigh: 0.245 * H * L, shin: 0.24 * H * L, foot: 0.078 * H,
    torso: 0.3 * H * (body.torso || 1), neck: 0.036 * H, headR: 0.071 * H * (body.head || 1),
    uarm: 0.165 * H * A, farm: 0.155 * H * A, hand: 0.042 * H * Math.sqrt(b),
    hipW: 0.085 * H * b * (body.hips || 1), waistW: 0.082 * H * b * (body.belly || 1), chestW: 0.106 * H * b * (body.chest || 1),
    shoulderW: 0.03 * H * b,
    thighR: [0.058 * H * b * (body.hips || 1), 0.038 * H * b],
    shinR: [0.037 * H * b, 0.024 * H * b],
    uarmR: [0.038 * H * b * m, 0.029 * H * b * m],
    farmR: [0.031 * H * b * m, 0.022 * H * b],
    line: Math.max(1.6, 0.0075 * H),
  };
  d.stand = (d.thigh + d.shin) * 0.96;
  return d;
}

// --- pose compilation ----------------------------------------------------------

function legIK(hx, hy, fx, fy, thigh, shin, bendBack) {
  let dx = fx - hx, dy = fy - hy;
  let dist = Math.hypot(dx, dy);
  const max = (thigh + shin) * 0.999;
  const min = Math.abs(thigh - shin) + 1;
  if (dist > max) { dx *= max / dist; dy *= max / dist; dist = max; }
  if (dist < min) dist = min;
  // angle of the hip->foot line, measured from straight down, + forward
  const base = Math.atan2(dx, dy);
  const cosA = clamp((thigh * thigh + dist * dist - shin * shin) / (2 * thigh * dist), -1, 1);
  const a = Math.acos(cosA);
  const cosK = clamp((thigh * thigh + shin * shin - dist * dist) / (2 * thigh * shin), -1, 1);
  const k = Math.PI - Math.acos(cosK);
  // knees bend forward: thigh rotates forward, shin back
  const s = bendBack ? -1 : 1;
  return [base + s * a, base + s * a - s * k];
}

/**
 * Compile an authored pose (degrees, optional IK) into a vector for the
 * given body dimensions. Missing fields fall back to `base`.
 */
export function compilePose(spec, dims, base) {
  const v = base ? base.v.slice() : new Float32Array(NP);
  if (!base) { v[P.hy] = -dims.stand; v[P.sx] = 1; v[P.fF] = 90 * D2R; v[P.fB] = 90 * D2R; }
  const s = spec;
  const g = (k) => (s[k] !== undefined ? s[k] : undefined);
  if (s.hip) {
    v[P.hx] = s.hip[0] * dims.H / 300;
    // hip y given as a crouch amount relative to standing height (0 = standing)
    v[P.hy] = -dims.stand + s.hip[1] * dims.H / 300;
  }
  if (g('torso') !== undefined) v[P.torso] = s.torso * D2R;
  if (g('head') !== undefined) v[P.head] = s.head * D2R;
  else if (g('torso') !== undefined) v[P.head] = s.torso * 0.35 * D2R;
  if (s.aF) { v[P.aFu] = s.aF[0] * D2R; v[P.aFf] = s.aF[1] * D2R; }
  if (s.aB) { v[P.aBu] = s.aB[0] * D2R; v[P.aBf] = s.aB[1] * D2R; }
  const sc = dims.H / 300;
  for (const [key, it, is, ifoot] of [['lF', P.lFt, P.lFs, P.fF], ['lB', P.lBt, P.lBs, P.fB]]) {
    const l = s[key];
    if (!l) continue;
    if (Array.isArray(l)) {
      v[it] = l[0] * D2R; v[is] = l[1] * D2R;
      v[ifoot] = l[2] !== undefined ? l[2] * D2R : v[is] + 80 * D2R;
    } else {
      const [t, sh] = legIK(v[P.hx], v[P.hy], l.ik[0] * sc, l.ik[1] * sc, dims.thigh, dims.shin, l.back);
      v[it] = t; v[is] = sh;
      v[ifoot] = l.foot !== undefined ? l.foot * D2R : 90 * D2R;
    }
  }
  if (g('rot') !== undefined) v[P.rot] = s.rot * D2R;
  if (g('sx') !== undefined) v[P.sx] = s.sx;
  if (g('sq') !== undefined) v[P.sq] = s.sq;
  return {
    v,
    hF: s.hF || (base && base.hF) || 'fist',
    hB: s.hB || (base && base.hB) || 'fist',
    face: s.face || 'normal',
  };
}

/** Interpolate two compiled poses into out (allocated if missing). */
export function blendPose(a, b, t, out) {
  out = out || { v: new Float32Array(NP), hF: 'fist', hB: 'fist', face: 'normal' };
  const av = a.v, bv = b.v, ov = out.v;
  for (let i = 0; i < NP; i++) ov[i] = av[i] + (bv[i] - av[i]) * t;
  const src = t < 0.5 ? a : b;
  out.hF = src.hF; out.hB = src.hB; out.face = b.face;
  return out;
}

export function copyPose(p, out) {
  out = out || { v: new Float32Array(NP), hF: 'fist', hB: 'fist', face: 'normal' };
  out.v.set(p.v); out.hF = p.hF; out.hB = p.hB; out.face = p.face;
  return out;
}

// --- forward kinematics ------------------------------------------------------------

const dir = (a) => [Math.sin(a), Math.cos(a)]; // down-based angle -> unit vector
const up = (a) => [Math.sin(a), -Math.cos(a)];

/**
 * Joint positions (local, facing right) for a compiled pose. Results are
 * written into `j` (reused between frames).
 */
export function solve(pose, dims, j) {
  j = j || {};
  const v = pose.v;
  const hip = [v[P.hx], v[P.hy]];
  const tu = up(v[P.torso]);
  const neck = [hip[0] + tu[0] * dims.torso, hip[1] + tu[1] * dims.torso];
  const hu = up(v[P.head]);
  const head = [neck[0] + hu[0] * (dims.neck + dims.headR * 0.85), neck[1] + hu[1] * (dims.neck + dims.headR * 0.85)];
  // shoulders slightly below the neck base along the spine; front shoulder a
  // little forward, back shoulder a little back (3/4 view)
  const sh = 0.1 * dims.torso;
  const tn = [Math.cos(v[P.torso]), Math.sin(v[P.torso])]; // forward normal of the spine
  const shF = [neck[0] - tu[0] * sh + tn[0] * dims.shoulderW, neck[1] - tu[1] * sh + tn[1] * dims.shoulderW];
  const shB = [neck[0] - tu[0] * sh - tn[0] * dims.shoulderW * 0.6, neck[1] - tu[1] * sh - tn[1] * dims.shoulderW * 0.6];
  const arm = (s, ua, fa) => {
    const du = dir(ua), df = dir(fa);
    const el = [s[0] + du[0] * dims.uarm, s[1] + du[1] * dims.uarm];
    const ha = [el[0] + df[0] * dims.farm, el[1] + df[1] * dims.farm];
    const tip = [ha[0] + df[0] * dims.hand, ha[1] + df[1] * dims.hand];
    return [el, ha, tip];
  };
  const [elF, haF, fistF] = arm(shF, v[P.aFu], v[P.aFf]);
  const [elB, haB, fistB] = arm(shB, v[P.aBu], v[P.aBf]);
  const hipF = [hip[0] + tn[0] * dims.hipW * 0.25, hip[1] + tn[1] * dims.hipW * 0.25];
  const hipB = [hip[0] - tn[0] * dims.hipW * 0.25, hip[1] - tn[1] * dims.hipW * 0.25];
  const leg = (h, ta, sa, fa) => {
    const dt = dir(ta), ds = dir(sa), df = dir(fa);
    const kn = [h[0] + dt[0] * dims.thigh, h[1] + dt[1] * dims.thigh];
    const an = [kn[0] + ds[0] * dims.shin, kn[1] + ds[1] * dims.shin];
    const toe = [an[0] + df[0] * dims.foot, an[1] + df[1] * dims.foot];
    return [kn, an, toe];
  };
  const [knF, anF, toeF] = leg(hipF, v[P.lFt], v[P.lFs], v[P.fF]);
  const [knB, anB, toeB] = leg(hipB, v[P.lBt], v[P.lBs], v[P.fB]);
  Object.assign(j, { hip, neck, head, shF, shB, elF, haF, fistF, elB, haB, fistB, hipF, hipB, knF, anF, toeF, knB, anB, toeB });
  // whole-body rotation (flips, spins) around the pelvis/torso centre
  const rot = v[P.rot], sx = v[P.sx];
  if (rot !== 0 || sx !== 1) {
    const cx = hip[0], cy = hip[1] - dims.torso * 0.3;
    const c = Math.cos(rot), s = Math.sin(rot);
    for (const k of JOINT_KEYS) {
      const p = j[k];
      const x = (p[0] - cx) * sx, y = p[1] - cy;
      j[k] = [cx + x * c - y * s, cy + x * s + y * c];
    }
  }
  return j;
}
const JOINT_KEYS = ['hip', 'neck', 'head', 'shF', 'shB', 'elF', 'haF', 'fistF', 'elB', 'haB', 'fistB', 'hipF', 'hipB', 'knF', 'anF', 'toeF', 'knB', 'anB', 'toeB'];

// --- secondary motion (verlet chains) --------------------------------------------------

export class Chain {
  constructor(n, seg, opts = {}) {
    this.n = n; this.seg = seg;
    this.p = []; this.o = [];
    this.grav = opts.grav ?? 0.55;
    this.damp = opts.damp ?? 0.9;
    this.stiff = opts.stiff ?? 0;
    this.init = false;
  }
  /** anchor in world coords; rest is the preferred direction (unit vector) */
  step(ax, ay, restX, restY, wind = 0) {
    if (!this.init) {
      for (let i = 0; i < this.n; i++) {
        const x = ax + restX * this.seg * i, y = ay + restY * this.seg * i;
        this.p[i] = [x, y]; this.o[i] = [x, y];
      }
      this.init = true;
    }
    this.p[0][0] = ax; this.p[0][1] = ay;
    for (let i = 1; i < this.n; i++) {
      const p = this.p[i], o = this.o[i];
      const vx = (p[0] - o[0]) * this.damp, vy = (p[1] - o[1]) * this.damp;
      o[0] = p[0]; o[1] = p[1];
      p[0] += vx + restX * this.stiff + wind;
      p[1] += vy + this.grav + restY * this.stiff;
    }
    for (let it = 0; it < 3; it++) {
      for (let i = 1; i < this.n; i++) {
        const a = this.p[i - 1], b = this.p[i];
        let dx = b[0] - a[0], dy = b[1] - a[1];
        const d = Math.hypot(dx, dy) || 1;
        const k = (d - this.seg) / d;
        if (i === 1) { b[0] -= dx * k; b[1] -= dy * k; } else {
          a[0] += dx * k * 0.5; a[1] += dy * k * 0.5;
          b[0] -= dx * k * 0.5; b[1] -= dy * k * 0.5;
        }
      }
      this.p[0][0] = ax; this.p[0][1] = ay;
    }
  }
}

// --- appearance ----------------------------------------------------------------------

/** Resolve a fighter's colour palette (with an alternate costume hue shift). */
export function makeLook(def, alt = 0) {
  const c = def.colors;
  const rot = (k) => (alt && k !== 'skin' && k !== 'hair' ? hueRotate(rgb(c[k]), alt * 137) : rgb(c[k]));
  const look = { style: def.style, extras: new Set(def.style.extras || []) };
  for (const k of Object.keys(c)) look[k] = rot(k);
  if (alt && def.altHair) look.hair = rgb(def.altHair);
  look.fx = rgb(def.fx || '#ffcc33');
  return look;
}

// --- drawing primitives -------------------------------------------------------------

let LIGHT = [-0.55, -0.83];
let RIM = null;
/** Set the scene light (from the stage) used by the shading. */
export function setLighting(dirXY, rimCss) {
  const l = Math.hypot(dirXY.x, dirXY.y) || 1;
  LIGHT = [dirXY.x / l, dirXY.y / l];
  RIM = rimCss || null;
}

function limbPath(ctx, A, B, rA, rB, bulgeL = 0, bulgeR = 0, at = 0.4) {
  const dx = B[0] - A[0], dy = B[1] - A[1];
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const nx = -uy, ny = ux;
  const phi = Math.atan2(dy, dx);
  const mr = lerp(rA, rB, at);
  const mx = A[0] + dx * at, my = A[1] + dy * at;
  ctx.beginPath();
  ctx.moveTo(A[0] + nx * rA, A[1] + ny * rA);
  ctx.quadraticCurveTo(mx + nx * mr * (1 + bulgeL) * 1.08, my + ny * mr * (1 + bulgeL) * 1.08, B[0] + nx * rB, B[1] + ny * rB);
  ctx.arc(B[0], B[1], rB, phi + Math.PI / 2, phi - Math.PI / 2, true);
  ctx.quadraticCurveTo(mx - nx * mr * (1 + bulgeR) * 1.08, my - ny * mr * (1 + bulgeR) * 1.08, A[0] - nx * rA, A[1] - ny * rA);
  ctx.arc(A[0], A[1], rA, phi - Math.PI / 2, phi + Math.PI / 2, true);
  ctx.closePath();
}

/** Cylinder shading across a limb, lit by LIGHT (in local, already flipped space). */
function limbFill(ctx, A, B, r, col, R) {
  if (R.flat) return R.flat;
  const dx = B[0] - A[0], dy = B[1] - A[1];
  const len = Math.hypot(dx, dy) || 1;
  let nx = -dy / len, ny = dx / len;
  // orient the normal toward the light
  if (nx * R.lx + ny * R.ly > 0) { nx = -nx; ny = -ny; }
  const mx = (A[0] + B[0]) / 2, my = (A[1] + B[1]) / 2;
  const g = ctx.createLinearGradient(mx + nx * r, my + ny * r, mx - nx * r, my - ny * r);
  const c = R.tint(col);
  g.addColorStop(0, css(shade(c, 1.28)));
  g.addColorStop(0.3, css(shade(c, 1.06)));
  g.addColorStop(0.62, css(c));
  g.addColorStop(1, css(shade(c, 0.52)));
  return g;
}

function stroke(ctx, col, R, w = 1) {
  ctx.lineWidth = R.line * w;
  ctx.strokeStyle = R.flat ? R.flat : css(shade(R.tint(col), 0.28));
  ctx.stroke();
}

function fillShape(ctx, fill, col, R, w = 1) {
  ctx.fillStyle = fill;
  ctx.fill();
  if (!R.noLine) stroke(ctx, col, R, w);
}

function disc(ctx, x, y, r) { ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); }

function radial(ctx, x, y, r, col, R, hi = 1.3) {
  if (R.flat) return R.flat;
  const g = ctx.createRadialGradient(x + R.lx * r * 0.45, y + R.ly * r * 0.45, r * 0.1, x, y, r * 1.05);
  const c = R.tint(col);
  g.addColorStop(0, css(shade(c, hi)));
  g.addColorStop(0.55, css(c));
  g.addColorStop(1, css(shade(c, 0.55)));
  return g;
}

// --- the fighter renderer ----------------------------------------------------------------

/**
 * Draw a fighter.
 * @param ctx canvas context, transformed to logical world units
 * @param f   { def, dims, look, pose, x, y, facing, chains, flash, j }
 * @param opt { flat: css colour for silhouettes/afterimages, alpha }
 */
export function drawFighter(ctx, f, opt = {}) {
  const dims = f.dims, look = f.look, pose = f.pose;
  const j = f.j = solve(pose, dims, f.j);
  const R = {
    flat: opt.flat || null,
    line: dims.line,
    noLine: !!opt.flat,
    lx: LIGHT[0] * f.facing, ly: LIGHT[1],
    flash: f.flash || 0,
    tint: null,
  };
  const flash = R.flash, tintCol = f.tintCol;
  R.tint = flash > 0 ? (c) => mix(c, [255, 255, 255], flash) : tintCol ? (c) => mix(c, tintCol, f.tintAmt || 0.5) : (c) => c;

  ctx.save();
  if (opt.alpha !== undefined) ctx.globalAlpha *= opt.alpha;
  // world-space chains (hair, scarf...) behind the body
  if (f.chains && !opt.noChains) drawChains(ctx, f, R, 'back');
  ctx.translate(f.x, f.y);
  ctx.scale(f.facing, 1);
  const sq = pose.v[P.sq];
  if (sq) { ctx.translate(0, 0); ctx.scale(1 + sq * 0.5, 1 - sq); }
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const st = look.style;
  const skin = look.skin;
  const upperCol = st.top === 'shirtless' || st.top === 'tank' || st.top === 'sports' || st.top === 'vest' ? skin : look.top;
  const sleeveLong = st.top === 'hoodie' || st.top === 'jacket' || st.top === 'suit' || st.top === 'gi' || st.top === 'coat';
  const shortSleeve = st.top === 'tee';

  // back arm
  drawArm(ctx, j.shB, j.elB, j.haB, j.fistB, pose.hB, dims, look, R, sleeveLong, shortSleeve, 0.78, pose.v[P.aBf]);
  // legs, then the pelvis and the torso over the tops of the thighs
  drawLeg(ctx, j.hipB, j.knB, j.anB, j.toeB, dims, look, R, 0.8);
  drawLeg(ctx, j.hipF, j.knF, j.anF, j.toeF, dims, look, R, 1);
  drawPelvis(ctx, j, dims, look, R);
  drawTorso(ctx, j, pose, dims, look, R);
  // belt / waist detail over the legs
  drawWaist(ctx, j, pose, dims, look, R);
  // head
  drawHead(ctx, j, pose, dims, look, R);
  // front arm
  drawArm(ctx, j.shF, j.elF, j.haF, j.fistF, pose.hF, dims, look, R, sleeveLong, shortSleeve, 1, pose.v[P.aFf]);
  ctx.restore();
  if (f.chains && !opt.noChains) {
    ctx.save();
    if (opt.alpha !== undefined) ctx.globalAlpha *= opt.alpha;
    drawChains(ctx, f, R, 'front');
    ctx.restore();
  }
  void upperCol;
}

function darkenFor(depth, c) { return depth < 1 ? shade(c, 0.6 + depth * 0.4) : c; }

function drawArm(ctx, sh, el, ha, tip, hand, dims, look, R, sleeveLong, shortSleeve, depth, fAngle) {
  const st = look.style;
  const skin = darkenFor(depth, look.skin);
  const sleeve = darkenFor(depth, look.top);
  const [ur0, ur1] = dims.uarmR, [fr0, fr1] = dims.farmR;
  const mus = dims.muscle;
  // upper arm
  const upCol = sleeveLong || shortSleeve ? sleeve : skin;
  limbPath(ctx, sh, el, ur0 * (sleeveLong ? 1.18 : 1), ur1 * (sleeveLong ? 1.15 : 1), 0.22 * mus, 0.08);
  fillShape(ctx, limbFill(ctx, sh, el, ur0, upCol, R), upCol, R);
  if (shortSleeve && !R.flat) {
    // sleeve over the first third
    const m = [lerp(sh[0], el[0], 0.45), lerp(sh[1], el[1], 0.45)];
    limbPath(ctx, sh, m, ur0 * 1.22, ur0 * 1.15);
    fillShape(ctx, limbFill(ctx, sh, m, ur0 * 1.2, sleeve, R), sleeve, R);
  }
  if (look.extras.has('tattoo') && !sleeveLong && !R.flat) {
    ctx.save();
    ctx.globalAlpha *= 0.55;
    ctx.strokeStyle = css(shade(R.tint(look.skin), 0.35));
    ctx.lineWidth = R.line * 1.1;
    const m1 = [lerp(sh[0], el[0], 0.35), lerp(sh[1], el[1], 0.35)], m2 = [lerp(sh[0], el[0], 0.7), lerp(sh[1], el[1], 0.7)];
    ctx.beginPath(); ctx.moveTo(m1[0] - 3, m1[1]); ctx.quadraticCurveTo(m1[0] + 6, m2[1] - 4, m2[0], m2[1]); ctx.stroke();
    ctx.restore();
  }
  // forearm
  const foreCol = sleeveLong ? sleeve : skin;
  limbPath(ctx, el, ha, fr0 * (sleeveLong ? 1.12 : 1), fr1 * (sleeveLong ? 1.2 : 1), 0.18 * mus, 0.05, 0.3);
  fillShape(ctx, limbFill(ctx, el, ha, fr0, foreCol, R), foreCol, R);
  if (sleeveLong && !R.flat) {
    // cuff
    const c = [lerp(el[0], ha[0], 0.88), lerp(el[1], ha[1], 0.88)];
    limbPath(ctx, c, ha, fr1 * 1.25, fr1 * 1.25);
    fillShape(ctx, css(shade(R.tint(look.top2 || look.top), 0.9)), look.top2 || look.top, R, 0.8);
  }
  if ((look.extras.has('wraps') || look.extras.has('gloves')) && !R.flat) {
    const c = [lerp(el[0], ha[0], 0.72), lerp(el[1], ha[1], 0.72)];
    const wc = darkenFor(depth, look.accent);
    limbPath(ctx, c, ha, fr1 * 1.08, fr1 * 1.08);
    fillShape(ctx, limbFill(ctx, c, ha, fr1, wc, R), wc, R, 0.8);
  }
  // hand
  const handCol = look.extras.has('gloves') ? darkenFor(depth, look.accent) : skin;
  drawHand(ctx, ha, tip, hand, dims, handCol, R, look.extras.has('wraps') ? darkenFor(depth, look.accent) : null, fAngle);
}

function drawHand(ctx, wr, tip, kind, dims, col, R, wrapCol) {
  const dx = tip[0] - wr[0], dy = tip[1] - wr[1];
  const a = Math.atan2(dy, dx);
  const r = dims.hand;
  ctx.save();
  ctx.translate(wr[0], wr[1]);
  ctx.rotate(a);
  if (kind === 'open' || kind === 'palm' || kind === 'chop' || kind === 'claw') {
    // flat open hand: palm + fingers
    const L = r * 2.1, W = r * (kind === 'palm' ? 0.95 : 0.72);
    ctx.beginPath();
    ctx.moveTo(0, -W * 0.8);
    ctx.quadraticCurveTo(L * 0.6, -W * 1.05, L, -W * 0.35);
    ctx.quadraticCurveTo(L * 1.08, 0, L, W * 0.35);
    ctx.quadraticCurveTo(L * 0.6, W * 1.05, 0, W * 0.8);
    ctx.closePath();
    fillShape(ctx, radial(ctx, L * 0.45, 0, L * 0.6, col, R), col, R, 0.9);
    // thumb
    ctx.beginPath();
    ctx.ellipse(L * 0.32, -W * (kind === 'palm' ? -0.95 : 0.95), r * 0.5, r * 0.26, kind === 'palm' ? 0.6 : -0.6, 0, TAU);
    fillShape(ctx, R.flat || css(shade(R.tint(col), 0.92)), col, R, 0.8);
    if (!R.flat) {
      ctx.strokeStyle = css(shade(R.tint(col), 0.45));
      ctx.lineWidth = R.line * 0.6;
      for (let i = -1; i <= 1; i++) {
        ctx.beginPath(); ctx.moveTo(L * 0.62, i * W * 0.3); ctx.lineTo(L * 0.98, i * W * 0.3); ctx.stroke();
      }
    }
  } else {
    // fist
    const w = r * 1.15, h = r * 1.02;
    ctx.beginPath();
    ctx.moveTo(-r * 0.1, -h);
    ctx.lineTo(w * 0.9, -h);
    ctx.quadraticCurveTo(w * 1.35, -h, w * 1.35, -h * 0.25);
    ctx.lineTo(w * 1.35, h * 0.45);
    ctx.quadraticCurveTo(w * 1.35, h, w * 0.8, h);
    ctx.lineTo(-r * 0.1, h);
    ctx.quadraticCurveTo(-r * 0.4, 0, -r * 0.1, -h);
    ctx.closePath();
    const fc = wrapCol || col;
    fillShape(ctx, radial(ctx, w * 0.6, 0, w * 1.1, fc, R), fc, R, 0.9);
    if (!R.flat) {
      ctx.strokeStyle = css(shade(R.tint(fc), 0.4));
      ctx.lineWidth = R.line * 0.6;
      ctx.beginPath();
      for (let i = 0; i < 3; i++) { ctx.moveTo(w * 0.95, -h * 0.55 + i * h * 0.55); ctx.lineTo(w * 1.3, -h * 0.55 + i * h * 0.55); }
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawLeg(ctx, hp, kn, an, toe, dims, look, R, depth) {
  const st = look.style;
  const pants = darkenFor(depth, look.bottom);
  const skin = darkenFor(depth, look.skin);
  const shorts = st.bottom === 'shorts';
  const baggy = st.bottom === 'baggy' || st.bottom === 'gi';
  const tights = st.bottom === 'tights';
  const [tr0, tr1] = dims.thighR, [sr0, sr1] = dims.shinR;
  const bag = baggy ? 1.22 : tights ? 0.96 : 1.08;
  // thigh
  limbPath(ctx, hp, kn, tr0 * bag, tr1 * bag, 0.12, 0.1);
  fillShape(ctx, limbFill(ctx, hp, kn, tr0, pants, R), pants, R);
  // shin
  const shinCol = shorts ? skin : pants;
  limbPath(ctx, kn, an, sr0 * (shorts ? 1 : bag * 1.05), sr1 * (shorts ? 1 : bag * (baggy ? 1.35 : 1.1)), 0.25 * dims.muscle, 0.02, 0.3);
  fillShape(ctx, limbFill(ctx, kn, an, sr0, shinCol, R), shinCol, R);
  if (shorts && !R.flat) {
    // short leg cuff at the knee
    const c = [lerp(hp[0], kn[0], 0.85), lerp(hp[1], kn[1], 0.85)];
    limbPath(ctx, c, kn, tr1 * 1.12, tr1 * 1.1);
    fillShape(ctx, css(shade(R.tint(pants), 0.9)), pants, R, 0.8);
  }
  if (!R.flat && !shorts && (st.bottom === 'pants' || baggy)) {
    // fabric crease at the knee
    ctx.strokeStyle = css(shade(R.tint(pants), 0.55), 0.7);
    ctx.lineWidth = R.line * 0.7;
    ctx.beginPath();
    ctx.moveTo(kn[0] - tr1 * 0.4, kn[1] - tr1 * 0.6);
    ctx.quadraticCurveTo(kn[0] + tr1 * 0.1, kn[1], kn[0] - tr1 * 0.3, kn[1] + tr1 * 0.7);
    ctx.stroke();
  }
  // foot / shoe
  const shoe = st.shoes === 'barefoot' ? skin : darkenFor(depth, look.shoes);
  const dx = toe[0] - an[0], dy = toe[1] - an[1];
  const a = Math.atan2(dy, dx);
  const L = Math.hypot(dx, dy);
  ctx.save();
  ctx.translate(an[0], an[1]);
  ctx.rotate(a);
  const hgt = sr1 * (st.shoes === 'boots' ? 1.7 : 1.35);
  ctx.beginPath();
  ctx.moveTo(-sr1 * 1.25, -hgt * 0.75);
  ctx.quadraticCurveTo(L * 0.3, -hgt * 0.95, L * 0.95, -hgt * 0.15);
  ctx.quadraticCurveTo(L * 1.18, hgt * 0.2, L * 0.98, hgt * 0.55);
  ctx.lineTo(-sr1 * 1.15, hgt * 0.55);
  ctx.quadraticCurveTo(-sr1 * 1.6, 0, -sr1 * 1.25, -hgt * 0.75);
  ctx.closePath();
  fillShape(ctx, R.flat || radial(ctx, L * 0.4, -hgt * 0.3, L * 0.9, shoe, R), shoe, R);
  if (!R.flat && st.shoes !== 'barefoot') {
    // sole and laces
    ctx.strokeStyle = css(R.tint(look.sole || [235, 235, 235]));
    ctx.lineWidth = hgt * 0.26;
    ctx.beginPath(); ctx.moveTo(-sr1 * 1.15, hgt * 0.42); ctx.lineTo(L * 0.96, hgt * 0.42); ctx.stroke();
    if (st.shoes === 'sneakers') {
      ctx.strokeStyle = css(shade(R.tint(look.accent), 1.1));
      ctx.lineWidth = R.line * 0.9;
      ctx.beginPath();
      ctx.moveTo(L * 0.05, -hgt * 0.1); ctx.quadraticCurveTo(L * 0.45, -hgt * 0.5, L * 0.75, hgt * 0.15);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function torsoFrame(j, dims) {
  // local frame: origin at hip, y axis along the spine (up = -y)
  const dx = j.neck[0] - j.hip[0], dy = j.neck[1] - j.hip[1];
  const len = Math.hypot(dx, dy) || 1;
  return { a: Math.atan2(dx, -dy), len };
}

function drawTorso(ctx, j, pose, dims, look, R) {
  const st = look.style;
  const { a, len } = torsoFrame(j, dims);
  ctx.save();
  ctx.translate(j.hip[0], j.hip[1]);
  ctx.rotate(a);
  const hw = dims.hipW, ww = dims.waistW, cw = dims.chestW;
  const breath = Math.sin((pose.breath || 0)) * 0.02;
  const top = -len - dims.neck * 0.2;
  const bare = st.top === 'shirtless';
  const female = !!st.female;
  // body silhouette (front edge is +x)
  const body = (inflate) => {
    const k = inflate;
    const bust = female ? 0.12 : 0;
    ctx.beginPath();
    ctx.moveTo(-hw * 0.95 * k, 6);
    // back: lower back -> shoulder blades
    ctx.bezierCurveTo(-ww * 0.78 * k, -len * 0.22, -cw * 1.02 * k, -len * 0.42, -cw * 0.98 * k, -len * 0.7);
    ctx.bezierCurveTo(-cw * 0.95 * k, -len * 0.92, -cw * 0.75 * k, top, -cw * 0.5 * k, top);
    ctx.lineTo(cw * 0.5 * k, top);
    // front: chest -> belly -> hips
    ctx.bezierCurveTo(cw * (0.95 + breath) * k, top, cw * (1.18 + breath + bust) * k, -len * 0.86, cw * (1.12 + breath + bust) * k, -len * 0.66);
    if (female) ctx.quadraticCurveTo(cw * 1.1 * k, -len * 0.55, ww * 0.88 * k, -len * 0.5);
    ctx.bezierCurveTo(cw * 0.98 * k, -len * 0.45, ww * 0.8 * k, -len * 0.25, hw * 0.95 * k, 6);
    ctx.quadraticCurveTo(0, 12, -hw * 0.95 * k, 6);
    ctx.closePath();
  };
  // neck
  const neckCol = look.skin;
  ctx.beginPath();
  const nr = dims.headR * 0.42 * Math.sqrt(dims.build);
  ctx.roundRect(-nr, top - dims.neck * 1.6, nr * 2, dims.neck * 2.6, nr * 0.5);
  fillShape(ctx, R.flat || css(shade(R.tint(neckCol), 0.82)), neckCol, R);

  const shirt = bare || st.top === 'tank' || st.top === 'sports' || st.top === 'vest' ? look.skin : look.top;
  body(st.top === 'hoodie' || st.top === 'coat' ? 1.08 : st.top === 'jacket' || st.top === 'suit' ? 1.06 : 1);
  let g = shirt;
  if (!R.flat) {
    const gr = ctx.createLinearGradient(-cw * 1.1 * Math.sign(-R.lx || 1), 0, cw * 1.1 * Math.sign(-R.lx || 1), 0);
    const c = R.tint(st.top === 'jacket' || st.top === 'suit' || st.top === 'coat' ? look.top : shirt);
    gr.addColorStop(0, css(shade(c, 1.22)));
    gr.addColorStop(0.45, css(c));
    gr.addColorStop(1, css(shade(c, 0.55)));
    g = gr;
  }
  fillShape(ctx, R.flat || g, shirt, R);
  if (R.flat) { ctx.restore(); return; }

  const lineCol = (c, k = 0.45, al = 0.7) => css(shade(R.tint(c), k), al);
  if (bare || st.top === 'vest' || st.top === 'tank' || st.top === 'sports') {
    // anatomy: pecs, abs (or bust for female fighters)
    const skin = look.skin;
    ctx.strokeStyle = lineCol(skin, 0.5, 0.55);
    ctx.lineWidth = R.line * 0.75;
    if (!female && (bare || st.top === 'vest')) {
      ctx.beginPath();
      ctx.moveTo(-cw * 0.55, top + len * 0.2);
      ctx.quadraticCurveTo(cw * 0.1, top + len * 0.36, cw * 0.9, top + len * 0.24);
      ctx.moveTo(cw * 0.12, top + len * 0.12); ctx.lineTo(cw * 0.12, -len * 0.12);
      for (let i = 0; i < 3; i++) {
        const y = top + len * (0.45 + i * 0.13);
        ctx.moveTo(-cw * 0.2, y); ctx.quadraticCurveTo(cw * 0.12, y + 3, cw * 0.5, y);
      }
      ctx.stroke();
    }
  }
  if (st.top === 'tank' || st.top === 'sports' || st.top === 'vest') {
    // garment over the bare torso
    const col = look.top;
    ctx.save();
    body(1.01);
    ctx.clip();
    ctx.beginPath();
    if (st.top === 'sports') {
      ctx.rect(-cw * 1.3, top + len * 0.12, cw * 2.6, len * 0.36);
    } else if (st.top === 'tank') {
      ctx.moveTo(-cw * 1.3, top + len * 0.05);
      ctx.lineTo(-cw * 0.25, top + len * 0.05);
      ctx.quadraticCurveTo(cw * 0.3, top + len * 0.32, cw * 0.55, top + len * 0.02);
      ctx.lineTo(cw * 1.3, top + len * 0.02);
      ctx.lineTo(cw * 1.3, 10); ctx.lineTo(-cw * 1.3, 10);
    } else { // open vest: two panels at the sides
      ctx.rect(-cw * 1.3, top, cw * 1.1, len + 10);
      ctx.rect(cw * 0.75, top, cw * 0.6, len + 10);
    }
    const gr = ctx.createLinearGradient(-cw, 0, cw, 0);
    const c = R.tint(col);
    gr.addColorStop(0, css(shade(c, 1.2))); gr.addColorStop(0.5, css(c)); gr.addColorStop(1, css(shade(c, 0.55)));
    ctx.fillStyle = gr;
    ctx.fill();
    ctx.lineWidth = R.line; ctx.strokeStyle = lineCol(col, 0.3, 1); ctx.stroke();
    ctx.restore();
  }
  if (st.top === 'hoodie') {
    // hood bunched behind the neck and a kangaroo pocket + strings
    ctx.beginPath();
    ctx.ellipse(-cw * 0.45, top + len * 0.04, cw * 0.62, len * 0.11, -0.3, 0, TAU);
    ctx.fillStyle = css(shade(R.tint(look.top), 0.8)); ctx.fill();
    ctx.lineWidth = R.line; ctx.strokeStyle = lineCol(look.top, 0.3, 1); ctx.stroke();
    ctx.strokeStyle = css(R.tint(look.top2 || [240, 240, 240]));
    ctx.lineWidth = R.line * 0.8;
    ctx.beginPath(); ctx.moveTo(cw * 0.3, top + len * 0.08); ctx.lineTo(cw * 0.35, top + len * 0.34);
    ctx.moveTo(cw * 0.5, top + len * 0.07); ctx.lineTo(cw * 0.58, top + len * 0.3); ctx.stroke();
    ctx.strokeStyle = lineCol(look.top, 0.45, 0.8);
    ctx.beginPath(); ctx.moveTo(-cw * 0.4, -len * 0.3); ctx.quadraticCurveTo(cw * 0.1, -len * 0.42, cw * 0.85, -len * 0.3); ctx.stroke();
    // logo
    ctx.fillStyle = css(R.tint(look.accent), 0.9);
    ctx.beginPath(); ctx.arc(cw * 0.25, top + len * 0.45, cw * 0.18, 0, TAU); ctx.fill();
  }
  if (st.top === 'jacket' || st.top === 'suit' || st.top === 'coat') {
    // open jacket: inner shirt strip + lapels
    const inner = st.top === 'suit' ? [235, 235, 230] : look.top2 || [30, 30, 30];
    ctx.beginPath();
    ctx.moveTo(cw * 0.1, top); ctx.lineTo(cw * 0.75, top);
    ctx.quadraticCurveTo(cw * 0.95, -len * 0.4, cw * 0.62, 2); ctx.lineTo(cw * 0.25, 2);
    ctx.closePath();
    const c = R.tint(st.top === 'suit' ? inner : look.top);
    ctx.fillStyle = css(st.top === 'suit' ? c : shade(c, 1));
    if (st.top !== 'suit') ctx.fillStyle = css(R.tint(look.top2 ? shade(look.top2, 1.0) : [40, 40, 40]));
    ctx.fill();
    ctx.lineWidth = R.line * 0.9; ctx.strokeStyle = lineCol(look.top, 0.3, 1); ctx.stroke();
    if (st.top === 'suit') {
      ctx.fillStyle = css(R.tint(look.accent));
      ctx.beginPath(); ctx.moveTo(cw * 0.42, top + 4); ctx.lineTo(cw * 0.55, top + len * 0.12); ctx.lineTo(cw * 0.46, top + len * 0.5);
      ctx.lineTo(cw * 0.36, top + len * 0.12); ctx.closePath(); ctx.fill();
    }
    // lapel
    ctx.beginPath();
    ctx.moveTo(cw * 0.1, top); ctx.lineTo(cw * 0.3, top + len * 0.32); ctx.lineTo(cw * 0.15, top + len * 0.55);
    ctx.strokeStyle = lineCol(look.top, 0.35, 1); ctx.lineWidth = R.line; ctx.stroke();
  }
  if (st.top === 'gi') {
    ctx.strokeStyle = lineCol(look.top, 0.4, 0.9);
    ctx.lineWidth = R.line;
    ctx.beginPath(); ctx.moveTo(-cw * 0.3, top); ctx.quadraticCurveTo(cw * 0.2, top + len * 0.3, cw * 0.55, -len * 0.25); ctx.stroke();
    ctx.fillStyle = css(R.tint(look.skin));
    ctx.beginPath(); ctx.moveTo(-cw * 0.1, top); ctx.lineTo(cw * 0.6, top); ctx.lineTo(cw * 0.25, top + len * 0.3); ctx.closePath(); ctx.fill();
  }
  if (st.top === 'tee') {
    ctx.fillStyle = css(R.tint(look.accent), 0.85);
    ctx.font = `bold ${(cw * 0.55).toFixed(1)}px Impact, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(st.print || '★', cw * 0.25, top + len * 0.45);
  }
  if (look.extras.has('chain')) {
    ctx.strokeStyle = 'rgb(255,205,60)';
    ctx.lineWidth = R.line * 1.2;
    ctx.setLineDash([R.line * 1.2, R.line * 0.8]);
    ctx.beginPath(); ctx.moveTo(-cw * 0.2, top + 2); ctx.quadraticCurveTo(cw * 0.35, top + len * 0.38, cw * 0.62, top + 2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgb(255,215,80)';
    ctx.beginPath(); ctx.arc(cw * 0.3, top + len * 0.3, cw * 0.11, 0, TAU); ctx.fill();
  }
  if (look.extras.has('dogtags')) {
    ctx.strokeStyle = 'rgb(200,205,210)'; ctx.lineWidth = R.line * 0.6;
    ctx.beginPath(); ctx.moveTo(-cw * 0.2, top + 2); ctx.quadraticCurveTo(cw * 0.3, top + len * 0.32, cw * 0.6, top + 2); ctx.stroke();
    ctx.fillStyle = 'rgb(210,215,220)'; ctx.fillRect(cw * 0.22, top + len * 0.26, cw * 0.18, cw * 0.26);
  }
  ctx.restore();
}

function drawPelvis(ctx, j, dims, look, R) {
  const { a } = torsoFrame(j, dims);
  const col = look.bottom;
  ctx.save();
  ctx.translate(j.hip[0], j.hip[1]);
  ctx.rotate(a);
  const hw = dims.hipW;
  ctx.beginPath();
  ctx.moveTo(-hw * 1.02, -dims.H * 0.04);
  ctx.lineTo(hw * 1.0, -dims.H * 0.04);
  ctx.quadraticCurveTo(hw * 1.15, dims.H * 0.03, hw * 0.75, dims.H * 0.06);
  ctx.quadraticCurveTo(0, dims.H * 0.085, -hw * 0.8, dims.H * 0.06);
  ctx.quadraticCurveTo(-hw * 1.2, dims.H * 0.02, -hw * 1.02, -dims.H * 0.04);
  ctx.closePath();
  let fill = R.flat;
  if (!fill) {
    const g = ctx.createLinearGradient(-hw, 0, hw, 0);
    const c = R.tint(col);
    g.addColorStop(0, css(shade(c, 1.15))); g.addColorStop(0.5, css(c)); g.addColorStop(1, css(shade(c, 0.6)));
    fill = g;
  }
  fillShape(ctx, fill, col, R);
  ctx.restore();
}

function drawWaist(ctx, j, pose, dims, look, R) {
  if (R.flat) return;
  const st = look.style;
  const { a } = torsoFrame(j, dims);
  ctx.save();
  ctx.translate(j.hip[0], j.hip[1]);
  ctx.rotate(a);
  const hw = dims.hipW;
  if (look.extras.has('belt') || st.top === 'gi') {
    ctx.beginPath();
    ctx.roundRect(-hw * 1.05, -dims.H * 0.02, hw * 2.1, dims.H * 0.03, 3);
    ctx.fillStyle = css(R.tint(st.top === 'gi' ? look.top2 || [20, 20, 20] : look.accent));
    ctx.fill();
    ctx.lineWidth = R.line * 0.8; ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.stroke();
    if (st.top === 'gi') {
      // belt knot + tails
      ctx.beginPath(); ctx.moveTo(hw * 0.6, -dims.H * 0.005);
      ctx.lineTo(hw * 0.9, dims.H * 0.06); ctx.moveTo(hw * 0.65, -dims.H * 0.005); ctx.lineTo(hw * 0.5, dims.H * 0.065);
      ctx.lineWidth = dims.H * 0.012; ctx.strokeStyle = css(R.tint(look.top2 || [20, 20, 20])); ctx.stroke();
    } else {
      ctx.fillStyle = 'rgb(230,200,90)';
      ctx.fillRect(hw * 0.45, -dims.H * 0.022, hw * 0.35, dims.H * 0.034);
    }
  }
  ctx.restore();
}

function drawHead(ctx, j, pose, dims, look, R) {
  const st = look.style;
  const r = dims.headR;
  const hx = j.head[0], hy = j.head[1];
  // head orientation: from neck to head centre
  const a = Math.atan2(j.head[0] - j.neck[0], -(j.head[1] - j.neck[1]));
  ctx.save();
  ctx.translate(hx, hy);
  ctx.rotate(a);
  const hair = look.hair;
  const skin = look.skin;
  // hair behind the head (long styles)
  if (!R.flat) {
    if (st.hair === 'long' || st.hair === 'bob') {
      ctx.beginPath();
      ctx.moveTo(-r * 0.9, -r * 0.6);
      ctx.quadraticCurveTo(-r * 1.4, r * (st.hair === 'long' ? 1.4 : 0.8), -r * 0.2, r * (st.hair === 'long' ? 1.6 : 0.9));
      ctx.lineTo(r * 0.1, r * 0.2);
      ctx.closePath();
      fillShape(ctx, radial(ctx, -r * 0.5, 0, r * 1.5, hair, R, 1.15), hair, R);
    }
    if (st.hair === 'afro') {
      disc(ctx, -r * 0.15, -r * 0.35, r * 1.45);
      fillShape(ctx, radial(ctx, -r * 0.15, -r * 0.35, r * 1.45, hair, R, 1.2), hair, R);
    }
  }
  // skull + jaw (profile facing +x)
  ctx.beginPath();
  ctx.moveTo(-r * 0.15, r * 1.0);
  ctx.quadraticCurveTo(-r * 0.95, r * 0.95, -r * 0.98, 0);
  ctx.bezierCurveTo(-r * 1.0, -r * 1.05, r * 0.7, -r * 1.25, r * 0.92, -r * 0.25);
  // brow, nose, lips, chin
  ctx.quadraticCurveTo(r * 1.0, -r * 0.05, r * 1.18, r * 0.18);
  ctx.quadraticCurveTo(r * 1.1, r * 0.32, r * 0.98, r * 0.35);
  ctx.lineTo(r * 1.0, r * 0.55);
  ctx.quadraticCurveTo(r * 1.0, r * 0.95, r * 0.55, r * 1.05);
  ctx.quadraticCurveTo(r * 0.2, r * 1.1, -r * 0.15, r * 1.0);
  ctx.closePath();
  fillShape(ctx, radial(ctx, r * 0.1, -r * 0.1, r * 1.3, skin, R, 1.22), skin, R);
  if (R.flat) { ctx.restore(); return; }

  const dark = css(shade(R.tint(skin), 0.3));
  // ear
  ctx.beginPath(); ctx.ellipse(-r * 0.2, r * 0.05, r * 0.2, r * 0.27, 0.2, 0, TAU);
  ctx.fillStyle = css(shade(R.tint(skin), 0.85)); ctx.fill();
  ctx.lineWidth = R.line * 0.7; ctx.strokeStyle = dark; ctx.stroke();
  if (look.extras.has('earring')) {
    ctx.beginPath(); ctx.arc(-r * 0.18, r * 0.36, r * 0.1, 0, TAU);
    ctx.strokeStyle = 'rgb(255,210,70)'; ctx.lineWidth = R.line * 0.8; ctx.stroke();
  }
  // face features
  const face = pose.face;
  ctx.strokeStyle = dark;
  ctx.lineWidth = R.line * 0.9;
  const ex = r * 0.6, ey = -r * 0.12;
  if (look.extras.has('glasses')) {
    ctx.fillStyle = 'rgb(15,15,20)';
    ctx.beginPath(); ctx.roundRect(r * 0.32, -r * 0.3, r * 0.82, r * 0.3, r * 0.1); ctx.fill();
    ctx.fillStyle = 'rgba(120,200,255,0.55)';
    ctx.fillRect(r * 0.45, -r * 0.27, r * 0.3, r * 0.06);
    ctx.beginPath(); ctx.moveTo(r * 0.35, -r * 0.2); ctx.lineTo(-r * 0.15, -r * 0.12); ctx.stroke();
  } else if (look.extras.has('eyepatch') ) {
    ctx.fillStyle = 'rgb(15,15,15)';
    ctx.beginPath(); ctx.ellipse(ex, ey, r * 0.2, r * 0.17, 0, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.moveTo(r * 0.9, -r * 0.45); ctx.lineTo(-r * 0.9, -r * 0.2); ctx.stroke();
  } else if (face === 'hurt' || face === 'ko') {
    ctx.beginPath();
    if (face === 'ko') { ctx.moveTo(ex - r * 0.12, ey - r * 0.1); ctx.lineTo(ex + r * 0.12, ey + r * 0.1); ctx.moveTo(ex + r * 0.12, ey - r * 0.1); ctx.lineTo(ex - r * 0.12, ey + r * 0.1); }
    else { ctx.moveTo(ex - r * 0.16, ey - r * 0.05); ctx.lineTo(ex + r * 0.05, ey + r * 0.04); ctx.lineTo(ex + r * 0.16, ey - r * 0.07); }
    ctx.stroke();
  } else {
    ctx.fillStyle = 'rgb(250,250,245)';
    ctx.beginPath(); ctx.ellipse(ex, ey, r * 0.15, r * 0.09, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = css(R.tint(look.eyes || [40, 25, 15]));
    ctx.beginPath(); ctx.arc(ex + r * 0.06, ey, r * 0.065, 0, TAU); ctx.fill();
    ctx.fillStyle = 'rgb(10,10,10)';
    ctx.beginPath(); ctx.arc(ex + r * 0.075, ey, r * 0.035, 0, TAU); ctx.fill();
    if (st.female) {
      ctx.strokeStyle = 'rgb(15,10,10)'; ctx.lineWidth = R.line * 1.1;
      ctx.beginPath(); ctx.moveTo(ex - r * 0.17, ey - r * 0.02); ctx.quadraticCurveTo(ex, ey - r * 0.14, ex + r * 0.2, ey - r * 0.04); ctx.lineTo(ex + r * 0.26, ey - r * 0.1); ctx.stroke();
    }
  }
  // brow (angry by default)
  if (!look.extras.has('glasses')) {
    ctx.strokeStyle = css(shade(R.tint(hair), 0.7));
    ctx.lineWidth = R.line * 1.4;
    ctx.beginPath(); ctx.moveTo(ex - r * 0.2, ey - r * 0.2); ctx.lineTo(ex + r * 0.22, ey - r * (face === 'shout' ? 0.08 : 0.13)); ctx.stroke();
  }
  // mouth
  ctx.strokeStyle = dark;
  ctx.lineWidth = R.line * 0.8;
  ctx.beginPath();
  if (face === 'shout' || face === 'hurt') {
    ctx.fillStyle = 'rgb(60,15,15)';
    ctx.ellipse(r * 0.83, r * 0.55, r * 0.14, r * (face === 'shout' ? 0.15 : 0.1), 0, 0, TAU);
    ctx.fill();
  } else if (st.female) {
    ctx.fillStyle = 'rgb(190,60,80)';
    ctx.ellipse(r * 0.86, r * 0.55, r * 0.12, r * 0.05, -0.1, 0, TAU);
    ctx.fill();
  } else {
    ctx.moveTo(r * 0.68, r * 0.56); ctx.lineTo(r * 0.96, r * 0.52);
    ctx.stroke();
  }
  if (look.extras.has('beard') || look.extras.has('goatee') || look.extras.has('mustache')) {
    ctx.fillStyle = css(R.tint(look.beardCol || hair));
    ctx.beginPath();
    if (look.extras.has('beard')) {
      ctx.moveTo(-r * 0.25, r * 0.15);
      ctx.quadraticCurveTo(-r * 0.2, r * 1.15, r * 0.5, r * 1.18);
      ctx.quadraticCurveTo(r * 1.05, r * 1.1, r * 1.03, r * 0.45);
      ctx.lineTo(r * 0.65, r * 0.48);
      ctx.quadraticCurveTo(r * 0.5, r * 0.8, r * 0.1, r * 0.55);
      ctx.closePath();
    } else if (look.extras.has('goatee')) {
      ctx.ellipse(r * 0.78, r * 0.92, r * 0.2, r * 0.16, 0, 0, TAU);
    }
    if (look.extras.has('mustache') || look.extras.has('beard')) {
      ctx.moveTo(r * 0.62, r * 0.46); ctx.quadraticCurveTo(r * 0.85, r * 0.32, r * 1.08, r * 0.46); ctx.lineTo(r * 0.95, r * 0.5); ctx.lineTo(r * 0.62, r * 0.5);
    }
    ctx.fill();
  }
  if (look.extras.has('scar')) {
    ctx.strokeStyle = 'rgba(150,40,40,0.8)'; ctx.lineWidth = R.line * 0.8;
    ctx.beginPath(); ctx.moveTo(r * 0.3, -r * 0.45); ctx.lineTo(r * 0.55, r * 0.15); ctx.stroke();
  }
  if (look.extras.has('mask')) {
    ctx.fillStyle = css(R.tint(look.accent));
    ctx.beginPath(); ctx.moveTo(r * 0.2, r * 0.25); ctx.lineTo(r * 1.15, r * 0.25); ctx.lineTo(r * 1.05, r * 1.0); ctx.quadraticCurveTo(r * 0.4, r * 1.15, -r * 0.1, r * 0.95); ctx.closePath(); ctx.fill();
    ctx.lineWidth = R.line * 0.8; ctx.strokeStyle = dark; ctx.stroke();
  }
  drawHair(ctx, r, look, R);
  ctx.restore();
}

function drawHair(ctx, r, look, R) {
  const st = look.style;
  const hair = look.hair;
  const fillH = (hi = 1.25) => fillShape(ctx, radial(ctx, 0, -r * 0.6, r * 1.3, hair, R, hi), hair, R, 0.9);
  switch (st.hair) {
    case 'bald':
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      ctx.beginPath(); ctx.ellipse(r * 0.05, -r * 0.7, r * 0.35, r * 0.13, -0.3, 0, TAU); ctx.fill();
      break;
    case 'buzz':
      ctx.beginPath();
      ctx.moveTo(-r * 0.98, r * 0.05);
      ctx.bezierCurveTo(-r * 1.02, -r * 1.12, r * 0.72, -r * 1.28, r * 0.85, -r * 0.42);
      ctx.quadraticCurveTo(r * 0.3, -r * 0.62, -r * 0.1, -r * 0.4);
      ctx.quadraticCurveTo(-r * 0.4, -r * 0.1, -r * 0.6, r * 0.2);
      ctx.closePath();
      fillH(1.1);
      break;
    case 'mohawk': {
      ctx.beginPath();
      ctx.moveTo(-r * 0.9, -r * 0.1);
      for (let i = 0; i <= 5; i++) {
        const t = i / 5;
        const ang = Math.PI * (1.05 + t * 0.85);
        const rr = r * (1.05 + 0.75 * Math.sin(t * Math.PI));
        ctx.lineTo(Math.cos(ang) * rr * 0.95, Math.sin(ang) * rr - r * 0.05);
        if (i < 5) {
          const a2 = Math.PI * (1.05 + (t + 0.1) * 0.85);
          ctx.lineTo(Math.cos(a2) * r * 0.95, Math.sin(a2) * r * 0.95);
        }
      }
      ctx.lineTo(r * 0.6, -r * 0.7);
      ctx.quadraticCurveTo(0, -r * 0.75, -r * 0.9, -r * 0.1);
      ctx.closePath();
      fillH(1.35);
      break;
    }
    case 'spiky': {
      ctx.beginPath();
      ctx.moveTo(-r * 1.0, r * 0.2);
      const n = 7;
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const ang = Math.PI * (0.95 + t * 1.0);
        const rr = r * (1.45 + (i % 2) * -0.35);
        ctx.lineTo(Math.cos(ang) * rr - r * 0.1, Math.sin(ang) * rr - r * 0.05);
      }
      ctx.lineTo(r * 0.75, -r * 0.45);
      ctx.quadraticCurveTo(r * 0.2, -r * 0.55, -r * 0.2, -r * 0.3);
      ctx.quadraticCurveTo(-r * 0.45, 0, -r * 0.6, r * 0.25);
      ctx.closePath();
      fillH(1.3);
      break;
    }
    case 'cap': {
      ctx.beginPath();
      ctx.moveTo(-r * 1.0, -r * 0.05);
      ctx.bezierCurveTo(-r * 1.05, -r * 1.25, r * 0.85, -r * 1.3, r * 0.92, -r * 0.3);
      ctx.lineTo(-r * 1.0, -r * 0.05);
      ctx.closePath();
      fillShape(ctx, radial(ctx, 0, -r * 0.6, r * 1.3, look.accent, R, 1.3), look.accent, R);
      // brim (worn forward or backward)
      ctx.beginPath();
      if (st.capBack) ctx.ellipse(-r * 1.15, -r * 0.18, r * 0.55, r * 0.12, 0.15, 0, TAU);
      else ctx.ellipse(r * 1.15, -r * 0.32, r * 0.62, r * 0.12, 0.08, 0, TAU);
      fillShape(ctx, css(shade(R.tint(look.accent), 0.7)), look.accent, R);
      break;
    }
    case 'beanie': {
      ctx.beginPath();
      ctx.moveTo(-r * 1.02, r * 0.0);
      ctx.bezierCurveTo(-r * 1.15, -r * 1.5, r * 0.95, -r * 1.55, r * 0.95, -r * 0.35);
      ctx.closePath();
      fillShape(ctx, radial(ctx, 0, -r * 0.7, r * 1.4, look.accent, R, 1.25), look.accent, R);
      ctx.beginPath(); ctx.moveTo(-r * 1.05, r * 0.02); ctx.lineTo(r * 0.97, -r * 0.33);
      ctx.lineWidth = r * 0.22; ctx.strokeStyle = css(shade(R.tint(look.accent), 0.75)); ctx.stroke();
      break;
    }
    case 'afro': {
      disc(ctx, -r * 0.15, -r * 0.4, r * 1.3);
      ctx.save(); ctx.clip();
      ctx.fillStyle = radial(ctx, -r * 0.15, -r * 0.4, r * 1.4, hair, R, 1.25);
      ctx.fillRect(-r * 2, -r * 2, r * 4, r * 1.9);
      ctx.restore();
      break;
    }
    case 'ponytail': case 'bun': case 'slick': case 'long': case 'bob': case 'dreads': default: {
      ctx.beginPath();
      ctx.moveTo(-r * 1.02, r * 0.35);
      ctx.bezierCurveTo(-r * 1.1, -r * 1.25, r * 0.85, -r * 1.35, r * 0.95, -r * 0.35);
      ctx.quadraticCurveTo(r * 0.55, -r * 0.75, r * 0.05, -r * 0.55);
      ctx.quadraticCurveTo(-r * 0.4, -r * 0.3, -r * 0.55, r * 0.45);
      ctx.closePath();
      fillH(st.hair === 'slick' ? 1.6 : 1.25);
      if (st.hair === 'bun') {
        disc(ctx, -r * 0.85, -r * 0.75, r * 0.45);
        fillH(1.3);
      }
      if (st.hair === 'slick' && !R.flat) {
        ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = R.line * 0.7;
        ctx.beginPath(); ctx.moveTo(r * 0.6, -r * 0.75); ctx.quadraticCurveTo(-r * 0.2, -r * 1.05, -r * 0.85, -r * 0.3); ctx.stroke();
      }
    }
  }
  if (look.extras.has('headband') && !R.flat) {
    ctx.beginPath();
    ctx.moveTo(-r * 1.02, -r * 0.22); ctx.lineTo(r * 0.96, -r * 0.5);
    ctx.lineWidth = r * 0.24; ctx.strokeStyle = css(R.tint(look.accent)); ctx.stroke();
  }
}

/** Secondary-motion parts: ponytail, dreads, headband tails, scarf, coat tails. */
export function makeChains(def) {
  const st = def.style;
  const H = (def.body && def.body.height) || 300;
  const ch = [];
  const ex = new Set(st.extras || []);
  if (st.hair === 'ponytail') ch.push({ kind: 'tail', at: 'headBack', n: 7, seg: H * 0.026, w: H * 0.03, col: 'hair', layer: 'back' });
  if (st.hair === 'dreads') for (let i = 0; i < 4; i++) ch.push({ kind: 'tail', at: 'headBack', off: i, n: 6, seg: H * 0.026, w: H * 0.013, col: 'hair', layer: i % 2 ? 'front' : 'back' });
  if (st.hair === 'long') ch.push({ kind: 'tail', at: 'headBack', n: 6, seg: H * 0.03, w: H * 0.05, col: 'hair', layer: 'back' });
  if (ex.has('headband')) ch.push({ kind: 'ribbon', at: 'headBand', n: 6, seg: H * 0.028, w: H * 0.016, col: 'accent', layer: 'back' });
  if (ex.has('scarf')) ch.push({ kind: 'ribbon', at: 'neck', n: 7, seg: H * 0.035, w: H * 0.03, col: 'top2', layer: 'back' });
  if (st.top === 'coat') ch.push({ kind: 'cloth', at: 'hip', n: 5, seg: H * 0.035, w: H * 0.07, col: 'top', layer: 'back' });
  return ch.map((c) => ({ ...c, chain: new Chain(c.n, c.seg, { grav: 0.6, damp: c.kind === 'cloth' ? 0.82 : 0.9 }) }));
}

/**
 * Advance chains with the fighter's current joints (call once per sim frame).
 * baseY is the 2D y of the fighter's feet in the space the chains live in:
 * the fight passes FLOOR - height, menus draw with the feet at y = 0.
 */
export function stepChains(f, baseY = f.y) {
  if (!f.chains || !f.chains.length) return;
  const j = f.j || solve(f.pose, f.dims, f.j);
  f.j = j;
  const r = f.dims.headR;
  const ha = Math.atan2(j.head[0] - j.neck[0], -(j.head[1] - j.neck[1]));
  const local = (lx, ly) => {
    const c = Math.cos(ha), s = Math.sin(ha);
    return [j.head[0] + lx * c - ly * s, j.head[1] + lx * s + ly * c];
  };
  for (const c of f.chains) {
    let p;
    if (c.at === 'headBack') p = local(-r * 0.85 - (c.off || 0) * 1.5, -r * 0.25 + (c.off || 0) * r * 0.25);
    else if (c.at === 'headBand') p = local(-r * 1.0, -r * 0.2);
    else if (c.at === 'neck') p = [j.neck[0] - 4, j.neck[1] + 6];
    else p = [j.hip[0] - f.dims.hipW, j.hip[1] - 4];
    const wx = f.x + p[0] * f.facing, wy = baseY + p[1];
    const wind = -f.vx * 0.12 - f.facing * 0.25;
    c.chain.step(wx, wy, -f.facing * 0.6, 0.5, wind);
  }
}

function drawChains(ctx, f, R, layer) {
  // chains are simulated and drawn in world space
  ctx.save();
  for (const c of f.chains) {
    if (c.layer !== layer || !c.chain.init) continue;
    const pts = c.chain.p;
    const col = f.look[c.col] || f.look.hair;
    const tc = R.flat ? null : R.tint(col);
    if (c.kind === 'tail' || c.kind === 'ribbon') {
      // tapered ribbon
      ctx.beginPath();
      const left = [], right = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
        let dx = b[0] - a[0], dy = b[1] - a[1];
        const l = Math.hypot(dx, dy) || 1;
        const w = c.w * (c.kind === 'tail' ? 1 - (i / pts.length) * 0.75 : 1 - (i / pts.length) * 0.3);
        left.push([pts[i][0] - (dy / l) * w * 0.5, pts[i][1] + (dx / l) * w * 0.5]);
        right.push([pts[i][0] + (dy / l) * w * 0.5, pts[i][1] - (dx / l) * w * 0.5]);
      }
      ctx.moveTo(left[0][0], left[0][1]);
      for (let i = 1; i < left.length; i++) {
        const m = [(left[i - 1][0] + left[i][0]) / 2, (left[i - 1][1] + left[i][1]) / 2];
        ctx.quadraticCurveTo(left[i - 1][0], left[i - 1][1], m[0], m[1]);
      }
      const e = pts[pts.length - 1];
      ctx.lineTo(e[0], e[1]);
      for (let i = right.length - 1; i >= 0; i--) ctx.lineTo(right[i][0], right[i][1]);
      ctx.closePath();
      ctx.fillStyle = R.flat || css(tc);
      ctx.fill();
      if (!R.noLine) { ctx.lineWidth = R.line * 0.8; ctx.strokeStyle = css(shade(tc, 0.3)); ctx.stroke(); }
    } else {
      // coat tail: a flap from the hip following the chain
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      const e = pts[pts.length - 1];
      ctx.lineTo(e[0] + f.facing * c.w, e[1]);
      ctx.lineTo(pts[0][0] + f.facing * c.w * 0.8, pts[0][1]);
      ctx.closePath();
      ctx.fillStyle = R.flat || css(shade(tc, 0.85));
      ctx.fill();
      if (!R.noLine) { ctx.lineWidth = R.line; ctx.strokeStyle = css(shade(tc, 0.3)); ctx.stroke(); }
    }
  }
  ctx.restore();
}

/** Contact shadow on the floor. */
export function drawShadow(ctx, x, floorY, height, dims, col) {
  const k = clamp(1 - height / 400, 0.25, 1);
  ctx.save();
  ctx.globalAlpha *= 0.45 * k;
  const g = ctx.createRadialGradient(x, floorY, 2, x, floorY, dims.H * 0.3 * k);
  g.addColorStop(0, col || 'rgba(0,0,0,0.9)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(x, floorY + 2, dims.H * 0.3 * k, dims.H * 0.05 * k, 0, 0, TAU);
  ctx.fill();
  ctx.restore();
}

export { P as POSE_INDEX };
