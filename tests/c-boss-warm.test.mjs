// The L20 hitch (Nov 27): about one gate run in ten on level 20 showed a 131 ms frame 1.3 s into
// play. The Crucible's .glb arrived mid-level and boss.setModel showed it on the next frame, before
// the kit's shader warm-up had built its programs. Arrived models now wait, hidden but in the scene,
// until the warm-up at kit finish; then the boss swaps them in and renderer.stats.kitReady turns on
// (frametime.mjs waits for it). These tests hold the deferred swap, the placeholder on a miss, the
// warm-up seeing every trim variant, and the flag set once, after the warm-up.
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { test, assert } from './lib.mjs';

const threeURL = new URL('../vendor/three/0.160.0/build/three.module.js', import.meta.url).href;
const addonURL = new URL('../vendor/three/0.160.0/examples/jsm/', import.meta.url).href;
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(spec, ctx, next) {
  if (spec === 'three') return { url: ${JSON.stringify(threeURL)}, shortCircuit: true };
  if (spec.startsWith('three/addons/')) return { url: ${JSON.stringify(addonURL)} + spec.slice(13), shortCircuit: true };
  return next(spec, ctx);
}`)}`);
const THREE = await import(threeURL);
const { createBoss } = await import('../src/render/boss.js');

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

function kit() {
  const M = {
    titaniumP: new THREE.MeshStandardMaterial({ map: new THREE.Texture(), metalness: 0.9 }),
    matteP: new THREE.MeshStandardMaterial({ roughness: 1 }),
    darkMetalP: new THREE.MeshStandardMaterial({ metalness: 0.9 }),
    tex: { glow: new THREE.Texture(), crackle: new THREE.Texture(), crackleN: new THREE.Texture() },
  };
  const scene = new THREE.Scene();
  const boss = createBoss(scene, M);
  const root = scene.getObjectByName('boss');
  const [stoker, crucible, core] = root.children;
  return { M, scene, boss, root, placeholders: { stoker, crucible, core } };
}

/** A glTF-like scene, one mesh per material under each `part-` node, named as GLTFLoader names them. */
function model(parts) {
  const g = new THREE.Group();
  for (const [part, materials] of Object.entries(parts)) {
    const node = new THREE.Group();
    node.name = part;
    materials.forEach((name, k) => {
      const mat = new THREE.MeshStandardMaterial();
      mat.name = name;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
      mesh.name = `${part}_${k + 1}`;
      node.add(mesh);
    });
    g.add(node);
  }
  return g;
}

const bossWorld = (id) => ({ boss: { id }, level: { def: { boss: id } } });
const coreModel = () => model({ 'part-shell': ['titanium'], 'part-outer-shell': ['titanium'], 'part-heart': ['core'] });

test('an arriving boss model stays hidden behind its placeholder until commitModels', () => {
  const { boss, root, placeholders } = kit();
  boss.setWorld(bossWorld('core'));
  assert.equal(placeholders.core.visible, true);
  const glb = coreModel();
  boss.setModel('core', glb);
  assert.equal(glb.parent, root, 'staged in the scene, where the warm-up reaches it');
  assert.equal(glb.visible, false, 'not drawn before the warm-up');
  assert.equal(placeholders.core.visible, true, 'the placeholder stays on screen');
  assert.equal(root.position.z, -26, 'placeholder depth until the swap');
  boss.setWorld(bossWorld('core')); // a level (re)start in between must not show it either
  assert.equal(glb.visible, false);
  boss.commitModels();
  assert.equal(glb.visible, true);
  assert.equal(placeholders.core.visible, false);
  assert.equal(root.position.z, 0, 'model depth after the swap');
});

test('the staged model carries every trim variant it will draw, the outer ring among them', () => {
  const { boss, root } = kit();
  const glb = coreModel();
  boss.setModel('core', glb);
  // the warm-up compiles the scene with hidden objects made visible: list what it would see
  const keys = new Set();
  root.traverse((o) => { if (o.isMesh && o.material.customProgramCacheKey) keys.add(o.material.customProgramCacheKey()); });
  const shell = glb.getObjectByName('part-outer-shell_1').material.customProgramCacheKey();
  assert.equal(shell, 'kiln-boss-route-outer', 'core.glb outer shell takes the outer trim');
  assert.ok(keys.has('kiln-boss-route-outer') && keys.has('kiln-boss-route-inner'));
});

test('a model that failed to load keeps its placeholder; the ones that arrived still swap in', () => {
  const { boss, placeholders } = kit();
  boss.setWorld(bossWorld('core'));
  const crucible = model({ 'part-ring': ['titanium'], 'part-core': ['titanium', 'ember'] });
  boss.setModel('crucible', crucible); // core.glb never arrives
  boss.commitModels();
  assert.equal(placeholders.core.visible, true, 'no model: the placeholder stays');
  assert.equal(crucible.visible, false, 'another boss model is not shown on this level');
  boss.setWorld(bossWorld('crucible'));
  assert.equal(crucible.visible, true, 'the arrived model is in use on its level');
  assert.equal(placeholders.crucible.visible, false);
  boss.commitModels(); // nothing staged: no change
  assert.equal(crucible.visible, true);
});

// The renderer's real startKit and finishKit, with loadKit and warmUp controlled.
const source = readFileSync(new URL('../src/render/renderer.js', import.meta.url), 'utf8');
const start = source.indexOf('  function startKit() {'), end = source.indexOf('\n  // ---- per-frame helpers', start);
assert.ok(start >= 0 && end > start);

function renderer({ fail = false } = {}) {
  const { boss, placeholders } = kit();
  boss.setWorld(bossWorld('crucible'));
  const trace = [], glb = model({ 'part-ring': ['titanium'] });
  let sets = 0, ready = false, hooks = null, finish = null;
  const stats = {};
  Object.defineProperty(stats, 'kitReady', { get: () => ready, set: (v) => { sets++; ready = v; } });
  const env = {
    kitStarted: false, disposed: false, M: {}, gl: { capabilities: { getMaxAnisotropy: () => 8 } }, glWatch: { lost: false },
    actors: { setDropAtlas() {} }, headroomAssets: { configure() {} }, backdrop: null, stats, console: { warn() {} },
    boss: {
      setModel: (...a) => boss.setModel(...a), refreshMaps() { trace.push('maps'); },
      commitModels() { trace.push('commit'); assert.equal(ready, false, 'commit before the flag'); boss.commitModels(); },
    },
    warmUp() {
      trace.push('warm');
      assert.equal(glb.visible, false, 'the model is still hidden while its programs are built');
      assert.equal(ready, false, 'the flag waits for the warm-up');
    },
    loadKit(h) { trace.push('load'); hooks = h; return new Promise((resolve, reject) => { finish = fail ? reject : resolve; }); },
  };
  const run = new Function('env', `with(env){ ${source.slice(start, end)} return startKit; }`)(env);
  return { run, trace, glb, placeholders, env, hooks: () => hooks, finish: (v) => finish(v), sets: () => sets, ready: () => ready };
}

test('kit finish warms, then swaps the model in, then sets stats.kitReady exactly once', async () => {
  const r = renderer();
  r.run(); r.run();
  r.hooks().onModel('crucible', r.glb);
  await flush();
  assert.equal(r.glb.visible, false, 'arrived, kit still loading: placeholder on screen');
  assert.equal(r.placeholders.crucible.visible, true);
  assert.equal(r.ready(), false);
  r.finish(new Set());
  await flush();
  assert.deepEqual(r.trace, ['load', 'maps', 'warm', 'commit']);
  assert.equal(r.glb.visible, true);
  assert.equal(r.placeholders.crucible.visible, false);
  assert.equal(r.ready(), true);
  assert.equal(r.sets(), 1, 'set once');
  r.run(); await flush();
  assert.equal(r.sets(), 1, 'a second start never repeats it');
});

test('a kit that rejects still warms, swaps what arrived and reports ready; a disposed renderer does nothing', async () => {
  const r = renderer({ fail: true });
  r.run();
  r.hooks().onModel('crucible', r.glb);
  r.finish(new Error('injected kit failure'));
  await flush();
  assert.deepEqual(r.trace, ['load', 'maps', 'warm', 'commit']);
  assert.equal(r.glb.visible, true);
  assert.equal(r.sets(), 1);

  const d = renderer();
  d.run();
  d.hooks().onModel('crucible', d.glb);
  d.env.disposed = true;
  d.finish(new Set());
  await flush();
  assert.deepEqual(d.trace, ['load']);
  assert.equal(d.ready(), false);
  assert.equal(d.sets(), 0);
});
