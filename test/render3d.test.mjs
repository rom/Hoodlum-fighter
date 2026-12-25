// The 3D fighter models: every fighter and costume builds, and posing a
// model through real fights keeps every part at a finite position, inside a
// sane distance of the fighter, with the near limbs in front of the far ones.
// (Rendering itself needs WebGL and is checked in a browser.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FighterModel } from '../web/js/render3d.js';
import { Fight, Fighter, FLOOR } from '../web/js/engine.js';
import { CpuController } from '../web/js/ai.js';
import { ALL } from '../web/js/fighters.js';
import { makeDims, makeLook, solve } from '../web/js/rig.js';

function checkModel(m, f, label) {
  m.root.updateMatrixWorld(true);
  m.chainGroup.updateMatrixWorld(true);
  const reach = f.dims.H * 2.2;
  for (const g of [m.root, m.chainGroup]) {
    g.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      const e = o.matrixWorld.elements;
      for (const v of e) assert.ok(Number.isFinite(v), `${label}: finite transform`);
      const dx = e[12] - f.x, dy = e[13] - f.y;
      assert.ok(Math.hypot(dx, dy) < reach, `${label}: part within reach (${dx.toFixed(0)}, ${dy.toFixed(0)})`);
    });
  }
}

test('every fighter and costume builds a 3D model with layers and shadows', () => {
  for (const def of ALL) {
    for (let alt = 0; alt < 4; alt++) {
      const dims = makeDims(def.body), look = makeLook(def, alt);
      const m = new FighterModel(def, look, dims, 2);
      let meshes = 0;
      m.root.traverse((o) => {
        if (!o.isMesh) return;
        meshes++;
        assert.ok(o.castShadow, `${def.id}: casts shadows`);
        assert.ok(o.layers.isEnabled(2) && o.layers.isEnabled(4), `${def.id}: render and shadow layers`);
        assert.ok(o.geometry.attributes.position.count > 0, `${def.id}: geometry`);
      });
      assert.ok(meshes >= 30, `${def.id}: ${meshes} meshes`);
      // the near shoulder is in front of the body, the far one behind
      assert.ok(m.z.shF > 0 && m.z.shB < 0 && m.z.hipF > 0 && m.z.hipB < 0, `${def.id}: limb depth`);
      m.dispose();
    }
  }
});

test('models follow the skeleton through whole CPU fights', () => {
  for (let k = 0; k < ALL.length; k += 2) {
    const a = ALL[k], b = ALL[(k + 7) % ALL.length];
    const fight = new Fight({ f1: new Fighter(a, { side: 0 }), f2: new Fighter(b, { side: 1, cpu: true }), roundsToWin: 1, roundTime: 30, viewW: 1280 });
    let seed = 7 + k;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const cpus = fight.f.map((f) => { const c = new CpuController('hard', 30, rnd); f.ctrl = () => c.read(); return c; });
    const models = fight.f.map((f, i) => new FighterModel(f.def, f.look, f.dims, 2 + i));
    let frames = 0;
    while (fight.phase !== 'over' && frames < 60 * 40) {
      cpus[0].update(fight, fight.f[0], fight.f[1]);
      cpus[1].update(fight, fight.f[1], fight.f[0]);
      fight.step();
      fight.events.length = 0;
      frames++;
      if (frames % 3) continue;
      fight.f.forEach((f, i) => {
        if (!f.pose) return;
        f.j = solve(f.pose, f.dims, f.j);
        models[i].update(f, f.j, FLOOR, frames / 60);
        checkModel(models[i], f, `${f.def.id} ${f.state}`);
      });
    }
    assert.ok(frames > 60, 'fight ran');
    for (const m of models) m.dispose();
  }
});

test('hit flash and fades change the materials and come back', () => {
  const def = ALL[0];
  const dims = makeDims(def.body), look = makeLook(def, 0);
  const m = new FighterModel(def, look, dims, 2);
  const f = new Fighter(def, { side: 0 });
  const fight = new Fight({ f1: f, f2: new Fighter(ALL[1], { side: 1 }), roundsToWin: 1, viewW: 1280 });
  fight.step();
  f.j = solve(f.pose, f.dims, f.j);
  f.flash = 4; f.alpha = 0.5;
  m.update(f, f.j, FLOOR, 0);
  assert.ok(m.mats.every((x) => x.emissiveIntensity > 0.3 && x.transparent && x.opacity === 0.5));
  f.flash = 0; f.alpha = 1;
  m.update(f, f.j, FLOOR, 0);
  assert.ok(m.mats.every((x) => x.emissiveIntensity === 0 && !x.transparent && x.opacity === 1));
});
