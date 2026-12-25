// 3D fighters (WebGL through three.js).
//
// The fight engine and its hit boxes stay 2D: every fighter is still a 2D
// skeleton solved by rig.js. This module dresses that skeleton in real 3D
// geometry: lathed limbs with muscles, a lofted torso, a modelled head with
// a face and hair, clothes, shoes and accessories. The near limbs sit in
// front of the body and the far limbs behind it, so models have depth and
// turn on the select screen. Models are lit by the stage (key light, sky
// and ground light, neon rim lights, glow from fireballs and supers), cast
// real shadows on the floor, self-shadow and reflect on wet or polished
// floors.
//
// The camera reproduces the perspective of the painted stages exactly (same
// horizon and camera distance), so the 3D models stand on the 2D floor, and
// the result is composited into the 2D canvas between the stage and the
// effects.

import * as THREE from './vendor/three.min.js';
import { solve, POSE_INDEX as P } from './rig.js';
import { FLOOR } from './engine.js';

const VIEW_H = 720;
const ZP = 900; // camera distance to the fight plane: the same as the stage floor painter
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const LAYER_FLOOR = 1, LAYER_SHADOW = 4;
const fighterLayer = (i) => 2 + i;

const _v = new THREE.Vector3(), _w = new THREE.Vector3();

/** True when the browser can run the 3D renderer. */
export function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    if (!gl) return false;
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return true;
  } catch { return false; }
}

function color(c) {
  if (typeof c === 'string') return new THREE.Color(c);
  return new THREE.Color().setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace);
}
const shadeCol = (c, k) => [c[0] * k, c[1] * k, c[2] * k];

// --- geometry ------------------------------------------------------------------------

/** A limb along +Y from 0 to len: rounded ends of radius r0 and r1, a muscle bulge. */
function limbGeo(len, r0, r1, bulge = 0, bulgeAt = 0.4, seg = 14) {
  const pts = [];
  const N = 5;
  for (let i = 0; i <= N; i++) {
    const a = -Math.PI / 2 + (i / N) * (Math.PI / 2);
    pts.push(new THREE.Vector2(Math.max(1e-3, Math.cos(a) * r0), Math.sin(a) * r0));
  }
  const M = 9;
  for (let i = 1; i < M; i++) {
    const t = i / M;
    const b = bulge * Math.exp(-((t - bulgeAt) ** 2) / 0.06) * (r0 + r1) * 0.5;
    pts.push(new THREE.Vector2(r0 + (r1 - r0) * t + b, t * len));
  }
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * (Math.PI / 2);
    pts.push(new THREE.Vector2(Math.max(1e-3, Math.cos(a) * r1), len + Math.sin(a) * r1));
  }
  return new THREE.LatheGeometry(pts, seg);
}

/**
 * A closed loft through elliptical rings ({y, rx, rz, cx}) from bottom to top,
 * capped at both ends. x is forward, z is sideways.
 */
function loftGeo(rings, seg = 22) {
  const pos = [], idx = [];
  const first = rings[0], last = rings[rings.length - 1];
  pos.push(first.cx || 0, first.y - Math.min(first.rx, first.rz) * 0.35, 0);
  for (const r of rings) {
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      pos.push((r.cx || 0) + Math.cos(a) * r.rx, r.y, Math.sin(a) * r.rz);
    }
  }
  pos.push(last.cx || 0, last.y + Math.min(last.rx, last.rz) * 0.35, 0);
  const top = pos.length / 3 - 1;
  const ring = (k, i) => 1 + k * seg + (i % seg);
  for (let i = 0; i < seg; i++) idx.push(0, ring(0, i + 1), ring(0, i));
  for (let k = 0; k < rings.length - 1; k++) {
    for (let i = 0; i < seg; i++) {
      const a = ring(k, i), b = ring(k, i + 1), c = ring(k + 1, i), d = ring(k + 1, i + 1);
      idx.push(a, b, d, a, d, c);
    }
  }
  const k = rings.length - 1;
  for (let i = 0; i < seg; i++) idx.push(top, ring(k, i), ring(k, i + 1));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A hair cap: part of a sphere, tilted back so the hairline sits high in front and low behind. */
function capGeo(r, front, back) {
  const theta = (front + back) / 2, tilt = (back - front) / 2;
  const g = new THREE.SphereGeometry(r, 28, 16, 0, Math.PI * 2, 0, theta);
  g.rotateZ(tilt);
  return g;
}

// --- the fighter model ---------------------------------------------------------------

const LONG_SLEEVES = new Set(['hoodie', 'jacket', 'suit', 'gi', 'coat']);
const BARE_ARMS = new Set(['shirtless', 'tank', 'sports', 'vest']);

export class FighterModel {
  constructor(def, look, dims, layer) {
    this.def = def; this.dims = dims; this.look = look;
    this.root = new THREE.Group();
    this.chainGroup = new THREE.Group();
    this.mats = [];
    this.segs = [];
    this.flashState = -1;
    this.alphaState = 1;
    const H = dims.H, b = dims.build;
    const st = look.style;
    const ex = look.extras;
    this.female = !!st.female;

    // materials
    const mat = (c, rough = 0.75, metal = 0) => {
      const m = new THREE.MeshStandardMaterial({ color: color(c), roughness: rough, metalness: metal });
      this.mats.push(m);
      return m;
    };
    const leather = st.top === 'jacket';
    const M = this.M = {
      skin: mat(look.skin, 0.55),
      top: mat(look.top, leather ? 0.38 : st.top === 'suit' ? 0.6 : st.top === 'sports' ? 0.45 : 0.85),
      top2: mat(look.top2 || look.top, 0.8),
      bottom: mat(look.bottom, st.bottom === 'tights' ? 0.4 : 0.85),
      shoes: mat(look.shoes, st.shoes === 'boots' ? 0.35 : 0.6),
      sole: mat(look.sole || [240, 240, 240], 0.7),
      hair: mat(look.hair, 0.62),
      accent: mat(look.accent || [255, 204, 51], 0.5),
      gold: mat([235, 190, 90], 0.3, 0.75),
      silver: mat([210, 214, 222], 0.3, 0.75),
      dark: mat([22, 18, 20], 0.4),
      eye: mat([240, 236, 228], 0.25),
      lips: mat(this.female ? [170, 60, 70] : shadeCol(look.skin, 0.62), 0.5),
      iris: mat(look.style.eyes || [70, 52, 38], 0.2),
      glass: mat([12, 14, 20], 0.12, 0.4),
      scar: mat(shadeCol(look.skin, 0.6), 0.8),
      glove: mat(ex.has('gloves') ? [34, 30, 30] : look.accent || [240, 240, 240], ex.has('gloves') ? 0.35 : 0.8),
    };
    const bare = BARE_ARMS.has(st.top);
    const longSl = LONG_SLEEVES.has(st.top);
    const upperArmMat = bare ? M.skin : M.top;
    const foreArmMat = longSl ? M.top : M.skin;
    const sleeveK = longSl ? (st.top === 'coat' || st.top === 'hoodie' ? 1.2 : 1.12) : 1;
    const torsoMat = st.top === 'shirtless' ? M.skin : M.top;

    const zs = 0.118 * H * b * (st.female ? 0.9 : 1); // shoulder half width
    const zh = 0.052 * H * b * (dims.build > 1.3 ? 1.1 : 1); // hip joint half width
    this.z = { shF: zs, shB: -zs, hipF: zh, hipB: -zh };

    // --- arms -----------------------------------------------------------------------
    for (const side of ['F', 'B']) {
      const z = side === 'F' ? zs : -zs;
      const ua = this.seg('sh' + side, 'el' + side, z, z * 1.02);
      const ur = dims.uarmR;
      ua.add(this.mesh(limbGeo(dims.uarm, ur[0] * 1.18 * sleeveK, ur[1] * sleeveK, (bare ? 0.32 : 0.1) * dims.muscle, 0.35), upperArmMat));
      if (st.top === 'tee') {
        // short sleeve over the upper arm
        const sl = this.mesh(limbGeo(dims.uarm * 0.5, ur[0] * 1.32, ur[0] * 1.16, 0), M.top);
        ua.add(sl);
        ua.children[0].material = M.skin;
      }
      const fa = this.seg('el' + side, 'ha' + side, z * 1.02, z);
      const fr = dims.farmR;
      fa.add(this.mesh(limbGeo(dims.farm, fr[0] * sleeveK, fr[1] * sleeveK * (longSl ? 1.15 : 1), (longSl ? 0.05 : 0.22) * dims.muscle, 0.25), foreArmMat));
      if (longSl) {
        const cuff = this.mesh(new THREE.TorusGeometry(fr[1] * sleeveK * 1.12, fr[1] * 0.28, 8, 18), st.top === 'suit' ? M.top2 : M.top);
        cuff.rotation.x = Math.PI / 2; cuff.position.y = dims.farm * 0.96;
        fa.add(cuff);
      }
      if (ex.has('wraps')) {
        const wrap = this.mesh(limbGeo(dims.farm * 0.32, fr[1] * 1.12, fr[1] * 1.08, 0), M.glove);
        wrap.position.y = dims.farm * 0.7; fa.add(wrap);
      }
      // hand: a fist or an open hand, chosen per frame
      const hd = this.seg('ha' + side, 'fist' + side, z, z);
      const handMat = ex.has('gloves') || ex.has('wraps') ? M.glove : M.skin;
      const r = dims.hand;
      const fist = this.mesh(new THREE.SphereGeometry(r * 0.78, 14, 10), handMat);
      fist.scale.set(0.95, 1.05, 0.9); fist.position.y = r * 0.55;
      const knuckles = this.mesh(new THREE.CapsuleGeometry(r * 0.3, r * 0.9, 4, 10), handMat);
      knuckles.rotation.x = Math.PI / 2; knuckles.position.set(r * 0.1, r * 0.4, 0);
      fist.add(knuckles);
      const open = this.mesh(new THREE.CapsuleGeometry(r * 0.42, r * 1.25, 4, 10), handMat);
      open.scale.set(0.55, 1, 1.15); open.position.y = r * 0.95;
      const thumb = this.mesh(new THREE.CapsuleGeometry(r * 0.17, r * 0.55, 3, 8), handMat);
      thumb.position.set(r * 0.25, -r * 0.35, r * 0.35); thumb.rotation.z = -0.5;
      open.add(thumb);
      hd.add(fist, open);
      hd.userData.fist = fist; hd.userData.open = open; hd.userData.side = side;
    }

    // --- legs -----------------------------------------------------------------------
    const shorts = st.bottom === 'shorts';
    const baggy = st.bottom === 'baggy' || st.bottom === 'gi' ? 1.28 : st.bottom === 'tights' ? 1 : 1.1;
    for (const side of ['F', 'B']) {
      const z = side === 'F' ? zh : -zh;
      const th = this.seg('hip' + side, 'kn' + side, z, z * 1.1);
      const tr = dims.thighR, sr = dims.shinR;
      th.add(this.mesh(limbGeo(dims.thigh, tr[0] * baggy, tr[1] * baggy * 1.05, 0.12, 0.3), M.bottom));
      const sh = this.seg('kn' + side, 'an' + side, z * 1.1, z);
      if (shorts) {
        sh.add(this.mesh(limbGeo(dims.shin, sr[0], sr[1], 0.3 * dims.muscle, 0.25), M.skin));
        const hem = this.mesh(limbGeo(dims.thigh * 0.2, tr[1] * 1.25, tr[1] * 1.2, 0), M.bottom);
        hem.position.y = dims.thigh * 0.78; th.add(hem);
      } else {
        sh.add(this.mesh(limbGeo(dims.shin, sr[0] * baggy, sr[1] * baggy * (st.bottom === 'baggy' ? 1.35 : 1.08), 0.08, 0.25), M.bottom));
      }
      if (st.shoes === 'boots') {
        const boot = this.mesh(limbGeo(dims.shin * 0.38, sr[1] * 1.32, sr[1] * 1.22, 0), M.shoes);
        boot.position.y = dims.shin * 0.64; sh.add(boot);
      }
      const ft = this.seg('an' + side, 'toe' + side, z, z);
      const fl = dims.foot * 1.05, fr = dims.foot * 0.36;
      const bare = st.shoes === 'barefoot';
      const shoe = this.mesh(new THREE.CapsuleGeometry(fr, fl * 0.95, 4, 12), bare ? M.skin : M.shoes);
      shoe.scale.set(bare ? 0.75 : 1.05, 1, bare ? 0.8 : 1.05);
      shoe.position.set(-fr * 0.15, fl * 0.42, 0);
      ft.add(shoe);
      if (!bare) {
        const sole = this.mesh(new THREE.CapsuleGeometry(fr * 0.6, fl * 1.05, 3, 10), M.sole);
        sole.scale.set(0.55, 1, 1.75);
        sole.position.set(-fr * 0.78, fl * 0.42, 0);
        ft.add(sole);
      }
    }

    // --- torso ------------------------------------------------------------------------
    const L = dims.torso;
    const hips = (def.body && def.body.hips) || 1, belly = (def.body && def.body.belly) || 1, chest = (def.body && def.body.chest) || 1;
    const torso = this.seg('hip', 'neck', 0, 0);
    this.torso = torso;
    const fem = this.female ? 1 : 0;
    const hx = 0.072 * H * b * hips, hz = 0.105 * H * b * hips * (1 + fem * 0.06);
    const wx = 0.066 * H * b * belly, wz = 0.09 * H * b * (1 + (belly - 1) * 0.6) * (1 - fem * 0.12);
    const cx = 0.082 * H * b * chest * (st.top === 'shirtless' || st.top === 'tank' ? dims.muscle * 0.97 : 1), cz = zs * 1.02;
    const coat = st.top === 'coat' || st.top === 'hoodie' ? 1.07 : st.top === 'jacket' || st.top === 'suit' ? 1.05 : 1;
    const bo = (belly - 1) * 0.12 * H; // belly sticks out forward
    torso.add(this.mesh(loftGeo([
      { y: -0.2 * L, rx: hx * 0.55, rz: hz * 0.5 },
      { y: -0.12 * L, rx: hx * 0.92, rz: hz * 0.9 },
      { y: 0, rx: hx, rz: hz },
      { y: 0.12 * L, rx: (hx + wx) / 2 * 1.02, rz: (hz + wz) / 2 * 1.02, cx: bo * 0.3 },
      { y: 0.2 * L, rx: wx * 1.04, rz: wz * 1.04, cx: bo * 0.5 },
    ]), M.bottom));
    const abdomenMat = st.top === 'sports' ? M.skin : torsoMat;
    torso.add(this.mesh(loftGeo([
      { y: 0.14 * L, rx: wx, rz: wz, cx: bo * 0.45 },
      { y: 0.32 * L, rx: wx * coat * (1 + (belly - 1) * 0.6), rz: wz * coat, cx: bo },
      { y: 0.5 * L, rx: (wx + cx) / 2 * coat, rz: (wz + cz) / 2 * coat, cx: bo * 0.7 },
      { y: 0.6 * L, rx: cx * 0.95 * coat, rz: cz * 0.92 * coat, cx: bo * 0.3 },
    ]), abdomenMat));
    torso.add(this.mesh(loftGeo([
      { y: 0.55 * L, rx: cx * 0.93 * coat, rz: cz * 0.9 * coat, cx: bo * 0.3 },
      { y: 0.72 * L, rx: cx * coat, rz: cz * coat, cx: 0.012 * H },
      { y: 0.86 * L, rx: cx * 0.88 * coat, rz: cz * 1.03 * coat, cx: 0.006 * H },
      { y: 0.95 * L, rx: cx * 0.62, rz: cz * 0.85 },
      { y: 1.02 * L, rx: cx * 0.3, rz: cz * 0.35 },
    ]), torsoMat));
    if (this.female) {
      for (const s of [-1, 1]) {
        const bust = this.mesh(new THREE.SphereGeometry(cx * 0.46, 14, 10), torsoMat);
        bust.position.set(cx * 0.62, 0.7 * L, s * cz * 0.42); bust.scale.set(1, 0.9, 1);
        torso.add(bust);
      }
    }
    if (st.top === 'shirtless' || st.top === 'tank' || st.top === 'vest') {
      // pecs
      for (const s of [-1, 1]) {
        const pec = this.mesh(new THREE.SphereGeometry(cx * 0.5, 14, 10), st.top === 'tank' ? torsoMat : M.skin);
        pec.position.set(cx * 0.5, 0.75 * L, s * cz * 0.4); pec.scale.set(0.75, 0.75, 1.1);
        torso.add(pec);
      }
    }
    const front = (y0, y1, w, m, d = 1.02) => {
      // a strip on the front of the torso (open jacket, shirt, zip...)
      const g = new THREE.BoxGeometry(cx * 0.12, (y1 - y0) * L, w);
      const s = this.mesh(g, m);
      s.position.set(cx * d + bo * 0.4, (y0 + y1) / 2 * L, 0);
      torso.add(s);
      return s;
    };
    if (st.top === 'jacket' || st.top === 'coat' || st.top === 'vest') front(0.18, 0.9, cz * 0.5, st.top === 'vest' ? M.skin : M.top2, coat);
    if (st.top === 'suit') { front(0.55, 0.92, cz * 0.42, M.top2, coat); front(0.32, 0.88, cz * 0.12, M.accent, coat * 1.05); }
    if (st.top === 'gi') front(0.62, 0.95, cz * 0.3, M.skin, 0.98);
    if (st.top === 'hoodie') {
      const hood = this.mesh(new THREE.TorusGeometry(0.055 * H, 0.028 * H, 10, 20), M.top);
      hood.rotation.y = Math.PI / 2; hood.position.set(-0.035 * H, 1.0 * L, 0); hood.scale.set(1, 1.1, 1.3);
      torso.add(hood);
      const pocket = this.mesh(new THREE.BoxGeometry(cx * 0.2, 0.18 * L, cz * 0.95), M.top);
      pocket.position.set(wx * coat * 0.95 + bo, 0.3 * L, 0); torso.add(pocket);
      for (const s of [-1, 1]) {
        const cord = this.mesh(new THREE.CylinderGeometry(0.004 * H, 0.004 * H, 0.2 * L, 6), M.top2);
        cord.position.set(cx * coat * 0.98, 0.83 * L, s * cz * 0.18); torso.add(cord);
      }
    }
    if (st.top === 'jacket' || st.top === 'suit' || st.top === 'coat') {
      const collar = this.mesh(new THREE.TorusGeometry(0.05 * H, 0.014 * H, 8, 20), M.top);
      collar.rotation.x = Math.PI / 2; collar.position.y = 0.98 * L; collar.scale.set(1, 1.25, 1);
      torso.add(collar);
    }
    if (ex.has('belt') || st.top === 'gi') {
      const belt = this.mesh(new THREE.TorusGeometry(1, 0.06, 8, 26), st.top === 'gi' ? M.dark : M.dark);
      belt.rotation.x = Math.PI / 2; belt.position.set(bo * 0.45, 0.17 * L, 0);
      belt.scale.set(wx * 1.06, wz * 1.06, 0.6 * H / 300 * 12);
      torso.add(belt);
      const buckle = this.mesh(new THREE.BoxGeometry(0.012 * H, 0.03 * H, 0.04 * H), st.top === 'gi' ? M.dark : M.gold);
      buckle.position.set(wx * 1.08 + bo * 0.45, 0.17 * L, 0); torso.add(buckle);
    }
    if (ex.has('chain') || ex.has('dogtags')) {
      const ch = this.mesh(new THREE.TorusGeometry(0.06 * H, 0.0045 * H, 6, 28), ex.has('dogtags') ? M.silver : M.gold);
      ch.rotation.z = 0.5; ch.rotation.y = Math.PI / 2; ch.position.set(cx * 0.55, 0.82 * L, 0); ch.scale.set(1, 1.3, 1.5);
      torso.add(ch);
      if (ex.has('dogtags')) {
        const tag = this.mesh(new THREE.BoxGeometry(0.004 * H, 0.03 * H, 0.02 * H), M.silver);
        tag.position.set(cx * 1.0, 0.62 * L, 0.01 * H); torso.add(tag);
      }
    }

    // --- neck and head ---------------------------------------------------------------------
    const nk = this.seg('neck', 'head', 0, 0);
    const nr = 0.043 * H * Math.sqrt(b) * (dims.muscle > 1.1 ? 1.15 : 1) * (this.female ? 0.85 : 1);
    nk.add(this.mesh(limbGeo(dims.neck + dims.headR * 0.4, nr, nr * 0.9, 0), M.skin));
    this.neck = nk;
    if (ex.has('scarf')) {
      const sc = this.mesh(new THREE.TorusGeometry(nr * 1.25, nr * 0.55, 8, 18), M.top2);
      sc.rotation.x = Math.PI / 2; sc.position.y = nr * 0.6; nk.add(sc);
    }
    this.head = this.seg('neck', 'head', 0, 0, 'head');
    this.buildHead(this.head, dims.headR, look, M);

    // --- hair and cloth chains (world space) ----------------------------------------------
    this.chainMeshes = [];

    // shadows and render layers
    this.root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true; o.receiveShadow = true;
      o.layers.set(layer); o.layers.enable(LAYER_SHADOW);
    });
    for (const g of [this.head, this.neck]) g.traverse((o) => { if (o.isMesh) o.receiveShadow = false; });
    this.layer = layer;
  }

  mesh(geo, mat) { const m = new THREE.Mesh(geo, mat); return m; }

  /** A rigid part whose +Y axis follows the bone from joint a to joint b. */
  seg(a, b, za, zb, kind = 'limb') {
    const o = new THREE.Group();
    this.root.add(o);
    this.segs.push({ o, a, b, za, zb, kind });
    return o;
  }

  buildHead(g, r, look, M) {
    const st = look.style, ex = look.extras;
    // one smooth head: chin, jaw, cheeks, brow and skull lofted together (face toward +x)
    const fem = this.female ? 1 : 0;
    const jawK = fem ? 0.9 : 1.06;
    const skull = this.mesh(loftGeo([
      { y: -0.98 * r, rx: 0.3 * r, rz: 0.34 * r * jawK, cx: 0.5 * r },
      { y: -0.82 * r, rx: 0.5 * r, rz: 0.56 * r * jawK, cx: 0.38 * r },
      { y: -0.58 * r, rx: 0.7 * r, rz: 0.7 * r * jawK, cx: 0.24 * r },
      { y: -0.3 * r, rx: 0.86 * r, rz: 0.78 * r, cx: 0.13 * r },
      { y: 0.02 * r, rx: 0.93 * r, rz: 0.83 * r, cx: 0.07 * r },
      { y: 0.36 * r, rx: 0.97 * r, rz: 0.86 * r, cx: 0.0 },
      { y: 0.72 * r, rx: 0.86 * r, rz: 0.77 * r, cx: -0.06 * r },
      { y: 0.98 * r, rx: 0.56 * r, rz: 0.5 * r, cx: -0.1 * r },
      { y: 1.1 * r, rx: 0.2 * r, rz: 0.18 * r, cx: -0.1 * r },
    ], 32), M.skin);
    const nose = this.mesh(new THREE.ConeGeometry(r * 0.15, r * 0.36, 10), M.skin);
    nose.position.set(r * 1.0, -r * 0.08, 0); nose.rotation.z = 0.35; nose.scale.set(1.1, 1, 0.8);
    const tip = this.mesh(new THREE.SphereGeometry(r * 0.12, 10, 8), M.skin);
    tip.position.set(r * 1.06, -r * 0.22, 0);
    g.add(skull, nose, tip);
    // brow ridge
    const brow = this.mesh(new THREE.CapsuleGeometry(r * 0.12, r * 0.6, 4, 10), M.skin);
    brow.rotation.x = Math.PI / 2; brow.position.set(r * 0.86, r * 0.26, 0); brow.scale.set(1, 1, 0.8 + (1 - fem) * 0.2);
    g.add(brow);
    // ears
    for (const s of [-1, 1]) {
      const ear = this.mesh(new THREE.SphereGeometry(r * 0.2, 10, 8), M.skin);
      ear.position.set(-r * 0.05, -r * 0.08, s * r * 0.88); ear.scale.set(0.8, 1.15, 0.5);
      g.add(ear);
      if (ex.has('earring') && s > 0) {
        const ring = this.mesh(new THREE.TorusGeometry(r * 0.09, r * 0.025, 6, 14), M.gold);
        ring.position.set(-r * 0.02, -r * 0.33, r * 0.92); g.add(ring);
      }
    }
    // eyes, brows, mouth
    this.eyes = []; this.brows = [];
    for (const s of [-1, 1]) {
      const eye = this.mesh(new THREE.SphereGeometry(r * 0.13, 14, 10), M.eye);
      eye.position.set(r * 0.84, r * 0.1, s * r * 0.3); eye.scale.set(0.4, 0.75, 1);
      const iris = this.mesh(new THREE.SphereGeometry(r * 0.075, 12, 8), M.iris);
      iris.position.set(r * 0.095, 0, s * r * 0.01); iris.scale.set(0.5, 1, 1); eye.add(iris);
      const pupil = this.mesh(new THREE.SphereGeometry(r * 0.038, 8, 6), M.dark);
      pupil.position.set(r * 0.03, 0, 0); iris.add(pupil);
      g.add(eye); this.eyes.push(eye);
      const brow = this.mesh(new THREE.CapsuleGeometry(r * (fem ? 0.025 : 0.04), r * 0.26, 3, 8), M.hair);
      brow.position.set(r * 0.92, r * 0.3, s * r * 0.3); brow.rotation.x = Math.PI / 2 + s * 0.15;
      g.add(brow); this.brows.push(brow);
    }
    this.mouth = this.mesh(new THREE.CapsuleGeometry(r * 0.05, r * 0.3, 4, 8), M.lips);
    this.mouth.rotation.x = Math.PI / 2;
    this.mouth.position.set(r * 0.95, -r * 0.5, 0);
    g.add(this.mouth);
    if (ex.has('glasses')) {
      for (const s of [-1, 1]) {
        const lens = this.mesh(new THREE.BoxGeometry(r * 0.05, r * 0.24, r * 0.36), M.glass);
        lens.position.set(r * 0.92, r * 0.1, s * r * 0.33); g.add(lens);
      }
      const bridge = this.mesh(new THREE.BoxGeometry(r * 0.04, r * 0.04, r * 0.3), M.glass);
      bridge.position.set(r * 0.94, r * 0.16, 0); g.add(bridge);
      for (const s of [-1, 1]) {
        const arm = this.mesh(new THREE.BoxGeometry(r * 0.9, r * 0.035, r * 0.035), M.glass);
        arm.position.set(r * 0.45, r * 0.16, s * r * 0.82); g.add(arm);
      }
    }
    if (ex.has('scar')) {
      const sc = this.mesh(new THREE.BoxGeometry(r * 0.03, r * 0.42, r * 0.06), M.scar);
      sc.position.set(r * 0.82, r * 0.05, r * 0.5); sc.rotation.x = 0.35; g.add(sc);
    }
    // facial hair
    if (ex.has('beard')) {
      const bd = this.mesh(new THREE.SphereGeometry(r * 0.7, 20, 14, 0, Math.PI * 2, Math.PI * 0.35, Math.PI * 0.65), M.hair);
      bd.position.set(r * 0.33, -r * 0.4, 0); bd.scale.set(1.12, 0.95, 1.28); g.add(bd);
    }
    if (ex.has('goatee')) {
      const gt = this.mesh(new THREE.SphereGeometry(r * 0.2, 12, 10), M.hair);
      gt.position.set(r * 0.82, -r * 0.78, 0); gt.scale.set(0.9, 1.2, 1); g.add(gt);
    }
    if (ex.has('mustache') || ex.has('goatee')) {
      const mu = this.mesh(new THREE.CapsuleGeometry(r * 0.065, r * 0.36, 4, 8), M.hair);
      mu.rotation.x = Math.PI / 2; mu.position.set(r * 0.94, -r * 0.32, 0); g.add(mu);
    }
    // hair
    const hairMat = M.hair;
    const cap = (front, back, k = 1.04, m = hairMat) => { const c = this.mesh(capGeo(r * k, front, back), m); c.scale.set(1.0, 1.07, 0.92); c.position.y = r * 0.06; g.add(c); return c; };
    const D = Math.PI / 180;
    switch (st.hair) {
      case 'bald': break;
      case 'buzz': cap(50 * D, 112 * D, 1.015); break;
      case 'slick': { cap(48 * D, 118 * D, 1.05); hairMat.roughness = 0.38; break; }
      case 'spiky': {
        cap(55 * D, 115 * D, 1.05);
        for (let i = 0; i < 9; i++) {
          const a = (-20 + i * 14) * D, sd = ((i % 3) - 1) * 0.45;
          const cone = this.mesh(new THREE.ConeGeometry(r * 0.24, r * 0.75, 8), hairMat);
          const dir = new THREE.Vector3(-Math.sin(a + 0.6), Math.cos(a + 0.6), sd).normalize();
          cone.position.copy(dir).multiplyScalar(r * 0.95); cone.position.y += r * 0.08;
          cone.quaternion.setFromUnitVectors(Y_AXIS, dir.clone().add(new THREE.Vector3(-0.35, 0, 0)).normalize());
          g.add(cone);
        }
        break;
      }
      case 'mohawk': {
        for (let i = 0; i < 7; i++) {
          const a = (-30 + i * 22) * D;
          const fin = this.mesh(new THREE.BoxGeometry(r * 0.34, r * (0.55 + 0.1 * Math.sin(i)), r * 0.16), hairMat);
          fin.position.set(-Math.sin(a) * r * 1.02, Math.cos(a) * r * 1.02 + r * 0.06, 0); fin.rotation.z = a;
          g.add(fin);
        }
        break;
      }
      case 'cap': {
        const cm = this.M.top2;
        cap(40 * D, 100 * D, 1.09, cm);
        const brim = this.mesh(new THREE.CylinderGeometry(r * 0.62, r * 0.62, r * 0.06, 20), cm);
        const back = st.capBack;
        brim.scale.set(1.25, 1, 1.25); brim.position.set((back ? -1 : 1) * r * 0.82, r * 0.5, 0); brim.rotation.z = (back ? 1 : -1) * 0.12;
        g.add(brim);
        const button = this.mesh(new THREE.SphereGeometry(r * 0.09, 8, 6), cm);
        button.position.set(-r * 0.05, r * 1.17, 0); g.add(button);
        break;
      }
      case 'beanie': {
        cap(32 * D, 108 * D, 1.12, this.M.top2);
        const fold = this.mesh(new THREE.TorusGeometry(r * 1.06, r * 0.12, 8, 28), this.M.top2);
        fold.rotation.x = Math.PI / 2; fold.rotation.y = -0.5; fold.position.set(-r * 0.12, r * 0.32, 0); fold.scale.set(1, 0.92, 1);
        g.add(fold);
        break;
      }
      case 'bun': {
        cap(50 * D, 115 * D, 1.04);
        const bun = this.mesh(new THREE.SphereGeometry(r * 0.42, 16, 12), hairMat);
        bun.position.set(-r * 0.62, r * 0.82, 0); g.add(bun);
        break;
      }
      case 'bob': {
        cap(62 * D, 175 * D, 1.1);
        break;
      }
      case 'long': cap(56 * D, 170 * D, 1.08); break;
      case 'ponytail': cap(50 * D, 120 * D, 1.05); break;
      case 'dreads': cap(48 * D, 125 * D, 1.07); break;
      case 'afro': {
        const af = this.mesh(new THREE.SphereGeometry(r * 1.42, 24, 18), hairMat);
        af.position.set(-r * 0.18, r * 0.35, 0); g.add(af);
        break;
      }
      default: cap(52 * D, 115 * D, 1.04);
    }
    if (ex.has('headband')) {
      const hb = this.mesh(new THREE.TorusGeometry(r * 1.03, r * 0.075, 8, 30), this.M.accent);
      hb.rotation.x = Math.PI / 2; hb.rotation.y = -0.28; hb.position.y = r * 0.36; hb.scale.set(1, 0.9, 1);
      g.add(hb);
    }
  }

  /** Meshes for the hair, scarf and coat chains (built on first use). */
  ensureChains(chains) {
    if (!chains || this.chainMeshes.length) return;
    const look = this.look;
    for (const c of chains) {
      const m = c.col === 'hair' ? this.M.hair : c.col === 'accent' ? this.M.accent : c.col === 'top2' ? this.M.top2 : this.M.top;
      const parts = [];
      for (let i = 0; i < c.n - 1; i++) {
        const t = i / (c.n - 1);
        const w = c.w * (c.kind === 'tail' ? 1 - t * 0.7 : 1 - t * 0.25);
        let geo;
        if (c.kind === 'cloth') geo = new THREE.BoxGeometry(w * 0.22, 1, w * 2.4);
        else geo = new THREE.CapsuleGeometry(w * 0.5, 1, 3, 8);
        const mesh = new THREE.Mesh(geo, m);
        mesh.castShadow = true;
        mesh.layers.set(this.layer); mesh.layers.enable(LAYER_SHADOW);
        this.chainGroup.add(mesh);
        parts.push({ mesh, w });
      }
      this.chainMeshes.push({ c, parts });
    }
    void look;
  }

  /**
   * Pose the model. f: fighter-like object (pose, dims, x, y = height above
   * the floor, facing, flash, alpha, chains). chainBase: the 2D y of the
   * floor in the space the chains were simulated in.
   */
  update(f, j, chainBase, time = 0) {
    const pose = f.pose;
    this.root.position.set(f.x, f.y, 0);
    const sq = pose.v[P.sq] || 0;
    this.root.scale.set(f.facing * (1 + sq * 0.5), 1 - sq, 1);
    for (const s of this.segs) {
      const A = j[s.a], B = j[s.b];
      const o = s.o;
      if (s.kind === 'head') {
        o.position.set(B[0], -B[1], 0);
      } else {
        o.position.set(A[0], -A[1], s.za);
      }
      _v.set(B[0] - A[0], -(B[1] - A[1]), s.zb - s.za);
      const len = _v.length();
      if (len > 1e-4) o.quaternion.setFromUnitVectors(Y_AXIS, _v.multiplyScalar(1 / len));
      if (o.userData.fist) {
        const kind = o.userData.side === 'F' ? pose.hF : pose.hB;
        const isFist = !kind || kind === 'fist';
        o.userData.fist.visible = isFist; o.userData.open.visible = !isFist;
      }
    }
    // face
    const face = pose.face || 'normal';
    const eyeY = face === 'ko' ? 0.12 : face === 'hurt' ? 0.35 : face === 'shout' ? 1.05 : 0.85;
    const blink = face === 'normal' && (time * 0.37 % 1) > 0.975 ? 0.1 : eyeY;
    for (const e of this.eyes) e.scale.y = blink;
    this.mouth.scale.set(1, face === 'shout' ? 0.8 : 1, face === 'shout' ? 3 : face === 'hurt' ? 1.8 : 1);
    for (let i = 0; i < this.brows.length; i++) this.brows[i].rotation.x = Math.PI / 2 + (i ? 1 : -1) * (face === 'shout' ? -0.35 : face === 'hurt' ? 0.4 : 0.15);
    // chains
    if (f.chains && f.chains.length) {
      this.ensureChains(f.chains);
      const H = this.dims.H;
      for (const cm of this.chainMeshes) {
        const pts = cm.c.chain.p;
        const vis = cm.c.chain.init && pts.length;
        const z = cm.c.layer === 'front' ? 0.03 * H : cm.c.kind === 'cloth' ? -0.02 * H : -0.04 * H;
        for (let i = 0; i < cm.parts.length; i++) {
          const m = cm.parts[i].mesh;
          m.visible = !!vis;
          if (!vis) continue;
          const a = pts[i], b = pts[i + 1];
          _v.set(a[0], chainBase - a[1], z); _w.set(b[0], chainBase - b[1], z);
          m.position.copy(_v).add(_w).multiplyScalar(0.5);
          _w.sub(_v);
          const l = _w.length() || 1;
          m.quaternion.setFromUnitVectors(Y_AXIS, _w.multiplyScalar(1 / l));
          m.scale.set(1, l * 1.15, 1);
        }
      }
    }
    // hit flash, tint and fades
    const flash = f.flash > 0 ? Math.min(1, f.flash / 4) : 0;
    const tintKey = flash ? 'f' + flash : f.tintCol ? 't' + f.tintCol.join(',') + (f.tintAmt || 0.5) : '';
    if (tintKey !== this.flashState) {
      this.flashState = tintKey;
      for (const m of this.mats) {
        if (flash) { m.emissive.setRGB(1, 1, 1); m.emissiveIntensity = flash * 0.5; }
        else if (f.tintCol) { m.emissive.setRGB(f.tintCol[0] / 255, f.tintCol[1] / 255, f.tintCol[2] / 255); m.emissiveIntensity = (f.tintAmt || 0.5) * 0.7; }
        else { m.emissive.setRGB(0, 0, 0); m.emissiveIntensity = 0; }
      }
    }
    const alpha = f.alpha === undefined ? 1 : f.alpha;
    if (alpha !== this.alphaState) this.setAlpha(alpha);
  }

  setAlpha(a) {
    this.alphaState = a;
    for (const m of this.mats) {
      const t = a < 0.999;
      if (m.transparent !== t) { m.transparent = t; m.needsUpdate = true; }
      m.opacity = a;
    }
  }

  dispose() {
    const seen = new Set();
    for (const g of [this.root, this.chainGroup]) g.traverse((o) => { if (o.isMesh && !seen.has(o.geometry)) { seen.add(o.geometry); o.geometry.dispose(); } });
    for (const m of this.mats) m.dispose();
    this.root.removeFromParent(); this.chainGroup.removeFromParent();
  }
}

// --- the shared WebGL renderer ------------------------------------------------------------

export class Gfx3D {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.gl = new THREE.WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    this.gl.outputColorSpace = THREE.SRGBColorSpace;
    this.gl.toneMapping = THREE.ACESFilmicToneMapping;
    this.gl.toneMappingExposure = 1.15;
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = THREE.PCFShadowMap;
    this.gl.shadowMap.autoUpdate = false;
    this.gl.autoClear = false;
    this.gl.setPixelRatio(1);
    this.lost = false;
    this.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
    this.size = [0, 0];
    this.fight = new FightView(this);
    this.shadowSize = 2048;
  }

  /** Make the drawing buffer at least w x h device pixels (it only grows, then shrinks on big changes). */
  ensureSize(w, h) {
    w = Math.max(1, Math.ceil(w)); h = Math.max(1, Math.ceil(h));
    const [cw, ch] = this.size;
    if (w > cw || h > ch || w < cw * 0.6 || h < ch * 0.6) {
      this.size = [w, h];
      this.gl.setSize(w, h, false);
    }
  }

  setQuality(q) {
    const s = q >= 0.9 ? 2048 : q >= 0.7 ? 1536 : 1024;
    if (s !== this.shadowSize) { this.shadowSize = s; this.fight.setShadowSize(s); }
  }
}

// --- the fight scene ----------------------------------------------------------------------

class FightView {
  constructor(gfx) {
    this.gfx = gfx;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 10, 6000);
    this.models = new WeakMap();
    this.live = new Set();
    // lights
    this.hemi = new THREE.HemisphereLight(0x8090b0, 0x201818, 1);
    this.key = new THREE.DirectionalLight(0xffffff, 2);
    this.key.castShadow = true;
    const sc = this.key.shadow.camera;
    sc.left = -900; sc.right = 900; sc.top = 700; sc.bottom = -200; sc.near = 100; sc.far = 4000;
    sc.layers.set(LAYER_SHADOW);
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 1.5;
    this.key.shadow.radius = 3;
    this.rimL = new THREE.DirectionalLight(0xff40a0, 2.4);
    this.rimR = new THREE.DirectionalLight(0x40c0ff, 2.4);
    this.fill = new THREE.DirectionalLight(0xffffff, 0.35);
    this.glow = [0, 1, 2].map(() => { const l = new THREE.PointLight(0xffffff, 0, 900, 1.2); this.scene.add(l); return l; });
    this.scene.add(this.hemi, this.key, this.key.target, this.rimL, this.rimL.target, this.rimR, this.rimR.target, this.fill, this.fill.target);
    for (const l of [this.hemi, this.key, this.rimL, this.rimR, this.fill, ...this.glow]) { l.layers.enableAll(); }
    // floor that only shows shadows (the painted stage floor is underneath)
    this.shadowMat = new THREE.ShadowMaterial({ color: 0x000008, opacity: 0.55 });
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(6000, 3000), this.shadowMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.z = -500;
    this.floor.receiveShadow = true;
    this.floor.layers.set(LAYER_FLOOR);
    this.scene.add(this.floor);
    // full-screen quad that multiplies the frame so far by its opacity (reflection fade)
    this.fadeScene = new THREE.Scene();
    this.fadeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.fadeMat = new THREE.MeshBasicMaterial({
      color: 0x000000, transparent: true, opacity: 0.3, depthTest: false, depthWrite: false,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.SrcAlphaFactor,
    });
    this.fadeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.fadeMat));
    this.stage = null;
  }

  setShadowSize(s) {
    this.key.shadow.mapSize.set(s, s);
    if (this.key.shadow.map) { this.key.shadow.map.dispose(); this.key.shadow.map = null; }
  }

  modelFor(f, i) {
    let m = this.models.get(f);
    if (!m) {
      m = new FighterModel(f.def, f.look, f.dims, fighterLayer(i));
      this.models.set(f, m);
      this.scene.add(m.root, m.chainGroup);
      this.live.add(m);
    }
    return m;
  }

  /** Light the scene for a stage (StageRenderer). */
  setStage(stage) {
    if (stage === this.stage) return;
    this.stage = stage;
    const amb = stage ? stage.amb : 0.4;
    const tint = stage ? stage.tint : [1, 1, 1];
    const tc = new THREE.Color().setRGB(tint[0], tint[1], tint[2]);
    const rim = stage ? color(stage.rim) : new THREE.Color(0xff60a0);
    const indoor = stage && stage.T.indoor;
    this.hemi.color.copy(tc).lerp(new THREE.Color(0x8fa0c8), 0.3);
    this.hemi.groundColor.copy(rim).multiplyScalar(0.25).lerp(new THREE.Color(0x181214), 0.6);
    this.hemi.intensity = 0.55 + amb * 0.9;
    this.key.color.copy(tc).lerp(new THREE.Color(0xfff2e0), 0.5);
    this.key.intensity = 1.5 + amb * 1.6;
    this.rimL.color.copy(rim); this.rimR.color.copy(rim).lerp(new THREE.Color(0xa0c8ff), indoor ? 0.2 : 0.5);
    this.rimL.intensity = this.rimR.intensity = 1.4 + (1 - amb) * 1.8;
    this.fill.intensity = 0.25 + (1 - amb) * 0.2;
    this.shadowMat.opacity = 0.35 + amb * 0.25;
    const ld = stage ? stage.lightDir() : { x: -0.55, y: -0.83 };
    this.lightDir = new THREE.Vector3(ld.x, -ld.y, 0.75).normalize();
    this.refl = stage ? Math.min(0.42, (stage.T.reflect || 0) * 1.3 + (stage.S.weather === 'rain' || stage.S.weather === 'storm' ? 0.22 : 0) * (stage.S.weather === 'snow' ? 0.5 : 1)) : 0;
    this.vy = stage ? stage.T.vy : 250;
  }

  /**
   * Render the fighters. view: { w, camX, camY, scale, zoom: {z, x, y}, t }.
   * Returns the canvas holding the frame (w * scale by 720 * scale pixels from the top left).
   */
  render(fight, stage, view, fx) {
    const gfx = this.gfx, gl = gfx.gl;
    this.setStage(stage);
    const W = view.w, scale = view.scale;
    const pw = Math.max(1, Math.round(W * scale)), ph = Math.max(1, Math.round(VIEW_H * scale));
    gfx.ensureSize(pw, ph);
    // camera: same perspective as the painted floor (horizon at vy, distance ZP)
    const cam = this.camera;
    const camX = view.camX, Hc = FLOOR - this.vy;
    cam.position.set(camX, Hc, ZP);
    cam.rotation.set(0, 0, 0);
    cam.updateMatrixWorld();
    const py = this.vy - (view.camY || 0);
    const z = view.zoom ? view.zoom.z : 1, zx = view.zoom ? view.zoom.x : W / 2, zy = view.zoom ? view.zoom.y : VIEW_H / 2;
    const x0 = zx - zx / z, x1 = zx + (W - zx) / z, y0 = zy - zy / z, y1 = zy + (VIEW_H - zy) / z;
    const n = cam.near;
    cam.projectionMatrix.makePerspective(n * (x0 - W / 2) / ZP, n * (x1 - W / 2) / ZP, n * (py - y0) / ZP, n * (py - y1) / ZP, n, cam.far);
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    // lights follow the camera
    this.key.target.position.set(camX, 120, 0);
    this.key.position.copy(this.key.target.position).addScaledVector(this.lightDir, 1800);
    this.rimL.target.position.set(camX, 150, 0); this.rimL.position.set(camX - 900, 700, -700);
    this.rimR.target.position.set(camX, 150, 0); this.rimR.position.set(camX + 900, 600, -700);
    this.fill.target.position.set(camX, 150, 0); this.fill.position.set(camX, Hc, ZP);
    const sc = this.key.shadow.camera;
    sc.left = -W * 0.75; sc.right = W * 0.75; sc.updateProjectionMatrix();
    // fighters
    const seen = new Set();
    const order = fight.f[0].state === 'attack' || fight.f[0].state === 'special' || fight.f[0].state === 'throwing' ? [1, 0] : [0, 1];
    for (let i = 0; i < 2; i++) {
      const f = fight.f[i];
      const m = this.modelFor(f, i);
      seen.add(m);
      const show = f.pose && f.alpha > 0.01;
      m.root.visible = m.chainGroup.visible = !!show;
      if (!show) continue;
      f.j = solve(f.pose, f.dims, f.j);
      m.update(f, f.j, FLOOR, view.t || 0);
    }
    for (const m of this.live) if (!seen.has(m)) { m.dispose(); this.live.delete(m); }
    // glow lights: projectiles and super auras
    let gi = 0;
    for (const p of fight.projectiles) {
      if (gi >= this.glow.length || p.dead) continue;
      const l = this.glow[gi++];
      l.color.set(p.color || '#ffaa33');
      l.position.set(p.x, FLOOR - p.y, 90);
      l.intensity = (p.beam ? 900 : 520) * (view.lightK || 1);
    }
    for (const f of fight.f) {
      if (gi >= this.glow.length) break;
      const sup = (fight.superFreeze > 0 && fx && fx.superFlash && fight.f.indexOf(f) === fx.superFlash.side) || (f.state === 'special' && f.move && f.move.kind === 'super') || f.phase2;
      if (!sup || !f.pose) continue;
      const l = this.glow[gi++];
      l.color.set(f.phase2 ? '#ff2040' : f.def.fx);
      l.position.set(f.x - f.facing * 40, f.y + f.dims.H * 0.55, 120);
      l.intensity = 420 + Math.sin((view.t || 0) * 12) * 80;
    }
    for (; gi < this.glow.length; gi++) this.glow[gi].intensity = 0;

    // draw
    gl.setRenderTarget(null);
    gl.setViewport(0, gfx.size[1] - ph, pw, ph);
    gl.setScissor(0, gfx.size[1] - ph, pw, ph);
    gl.setScissorTest(true);
    gl.setClearColor(0x000000, 0);
    gl.clear(true, true, true);
    gl.shadowMap.needsUpdate = true;
    // reflections on wet and polished floors: the fighters mirrored under the floor plane
    if (this.refl > 0.06) {
      this.scene.scale.y = -1;
      this.scene.updateMatrixWorld(true);
      for (const i of order) {
        if (!this.modelFor(fight.f[i], i).root.visible) continue;
        gl.clearDepth();
        cam.layers.set(fighterLayer(i));
        gl.render(this.scene, cam);
      }
      this.scene.scale.y = 1;
      this.scene.updateMatrixWorld(true);
      // fade what was drawn so far (the reflection) to the floor's reflectivity
      this.fadeMat.opacity = this.refl;
      gl.render(this.fadeScene, this.fadeCam);
      gl.shadowMap.needsUpdate = true;
      gl.clearDepth();
    }
    cam.layers.set(LAYER_FLOOR);
    gl.render(this.scene, cam);
    for (const i of order) {
      gl.clearDepth();
      cam.layers.set(fighterLayer(i));
      gl.render(this.scene, cam);
    }
    gl.setScissorTest(false);
    return gfx.canvas;
  }
}

// --- showcase (select and versus screens) -------------------------------------------------

/** A turning 3D model of a fighter, rendered with the shared renderer into a 2D canvas. */
export class Showcase3D {
  constructor(gfx) {
    this.gfx = gfx;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(26, 1, 20, 5000);
    this.turn = new THREE.Group();
    this.scene.add(this.turn);
    const hemi = new THREE.HemisphereLight(0xb8c4ff, 0x2a1830, 1.3);
    const key = new THREE.DirectionalLight(0xfff0e0, 2.8);
    key.position.set(-300, 600, 600);
    key.castShadow = true;
    Object.assign(key.shadow.camera, { left: -300, right: 300, top: 500, bottom: -100, near: 10, far: 2000 });
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.bias = -0.0005; key.shadow.normalBias = 1.2;
    key.shadow.camera.layers.set(LAYER_SHADOW);
    this.rimA = new THREE.DirectionalLight(0xff40a0, 3.2); this.rimA.position.set(-500, 300, -500);
    this.rimB = new THREE.DirectionalLight(0x40c0ff, 3.2); this.rimB.position.set(500, 400, -400);
    this.scene.add(hemi, key, this.rimA, this.rimB);
    for (const l of [hemi, key, this.rimA, this.rimB]) l.layers.enableAll();
    // floor: glowing disc that also catches the shadow
    this.disc = new THREE.Mesh(new THREE.CircleGeometry(150, 48), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.18 }));
    this.disc.rotation.x = -Math.PI / 2;
    this.catcher = new THREE.Mesh(new THREE.CircleGeometry(220, 48), new THREE.ShadowMaterial({ opacity: 0.5 }));
    this.catcher.rotation.x = -Math.PI / 2; this.catcher.position.y = 0.5; this.catcher.receiveShadow = true;
    this.disc.layers.set(2); this.catcher.layers.set(2);
    this.scene.add(this.disc, this.catcher);
    this.model = null;
    this.key = null;
    this.angle = 0;
  }

  set(def, look, dims) {
    const k = def.id + '|' + look.top;
    if (k === this.key) return;
    if (this.model) this.model.dispose();
    this.key = k;
    this.model = new FighterModel(def, look, dims, 2);
    this.turn.add(this.model.root, this.model.chainGroup);
    this.disc.material.color.set(def.fx || '#ffcc33');
    this.rimA.color.set(def.fx || '#ff40a0');
  }

  /** Render into ctx (a 2D canvas of w x h device pixels). f: fighter-like object at the origin. */
  draw(ctx, w, h, f, t) {
    const gfx = this.gfx, gl = gfx.gl;
    if (!this.model) return;
    gfx.ensureSize(w, h);
    f.j = solve(f.pose, f.dims, f.j);
    this.model.update(f, f.j, 0, t);
    // a slow turn that shows the model in depth, facing the side it will fight on
    const facing = f.facing;
    this.angle = Math.sin(t * 0.55) * 0.75 + 0.35;
    this.turn.rotation.y = -this.angle * facing;
    const H = f.dims.H;
    this.camera.aspect = w / h;
    this.camera.fov = this.fov || 26;
    const dist = H * 3.6;
    this.camera.position.set(0, H * 0.62, dist);
    this.camera.lookAt(0, H * 0.48, 0);
    this.camera.updateProjectionMatrix();
    this.camera.layers.set(2);
    gl.setRenderTarget(null);
    gl.setViewport(0, gfx.size[1] - h, w, h);
    gl.setScissor(0, gfx.size[1] - h, w, h);
    gl.setScissorTest(true);
    gl.setClearColor(0x000000, 0);
    gl.clear(true, true, true);
    gl.shadowMap.needsUpdate = true;
    gl.render(this.scene, this.camera);
    gl.setScissorTest(false);
    ctx.drawImage(gfx.canvas, 0, 0, w, h, 0, 0, w, h);
  }

  dispose() { if (this.model) this.model.dispose(); this.model = null; this.key = null; }
}
