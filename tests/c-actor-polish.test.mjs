// Actor polish (ART 15.3 C14, C17, C18, C19, C21, C22, C24): the envelopes and pools, on the actual
// pinned Three modules in Node. No WebGL or rendered brightness is claimed here.
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { test, assert, near } from './lib.mjs';
import { BALL, FIELD } from '../src/core/constants.js';
import { LOOK } from '../src/render/look.js';
import { physicsWorld } from './fixtures/A/sim.mjs';
const THREE_URL = new URL('../vendor/three/0.160.0/build/three.module.js', import.meta.url).href;
const ADDONS = new URL('../vendor/three/0.160.0/examples/jsm/', import.meta.url).href;
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(spec, ctx, next) {
  if (spec === 'three') return {url:${JSON.stringify(THREE_URL)},shortCircuit:true};
  if (spec.startsWith('three/addons/')) return {url:${JSON.stringify(ADDONS)} + spec.slice(13),shortCircuit:true};
  return next(spec,ctx);
}`)}`);
const THREE = await import(THREE_URL);
const { createFx, coneDirection, DEBRIS, LOST_FX, SERVE_FX } = await import('../src/render/fx.js');
const { createActors, serveScale, bowOutScale, emberPopScale, ACTOR_FX } = await import('../src/render/actors.js');
const { createRig, stepBeatZoom, BEAT_ZOOM } = await import('../src/render/rig.js');
const { createTrail, FIRE_RIBBON } = await import('../src/render/trail.js');
const { glassMaterial, createNeutralTextures } = await import('../src/render/materials.js');
const context = { fillRect(){}, beginPath(){}, moveTo(){}, lineTo(){}, arc(){}, quadraticCurveTo(){}, bezierCurveTo(){}, stroke(){}, drawImage(){},
  getImageData(x, y, w, h) { return { data: new Uint8ClampedArray(w * h * 4).fill(255) }; } };
globalThis.document = { createElement() { return { getContext() { return context; } }; } };

const angleDeg = (ax, ay, bx, by) => Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / Math.hypot(ax, ay) / Math.hypot(bx, by)))) * 180 / Math.PI;
function fxWorld() {
  const fx = createFx(new THREE.Scene(), { tex: { crackle: new THREE.Texture() } });
  const balls = Array.from({ length: BALL.MAX }, () => ({ alive: false, held: false, vx: 0, vy: 0 }));
  return { fx, w: { balls } };
}

test('C18 serve scale grows 0 -> 1 over 220 ms without overshoot', () => {
  assert.equal(serveScale(0), 0);
  assert.equal(serveScale(-1), 0);
  assert.equal(serveScale(ACTOR_FX.SERVE_S), 1);
  assert.equal(serveScale(1e9), 1);
  let prev = 0;
  for (let ms = 1; ms <= 220; ms++) { const s = serveScale(ms / 1000); assert.ok(s >= prev && s <= 1); prev = s; }
  near(ACTOR_FX.SERVE_S, 0.22);
});

test('C18 a served ball and its outline scale in on the actual pools, then sit at full size', () => {
  const { world: w } = physicsWorld({ mode: 'bottom' });
  const scene = new THREE.Scene();
  const M = { titanium: new THREE.MeshStandardMaterial(), paddleGlass: glassMaterial(), darkMetalP: new THREE.MeshPhysicalMaterial(),
    core: new THREE.MeshStandardMaterial(), matteFree: new THREE.MeshStandardMaterial(), wallGlassI: glassMaterial(), tex: { glow: new THREE.Texture(), ...createNeutralTextures() } };
  const actors = createActors(scene, M);
  actors.setWorld(w, 10);
  const cores = scene.getObjectByName('ball-cores'), m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  const scaleAt = (t) => { actors.frame(w, 1, t, { st: { flare: 0 } }, 1 / 60); if (!cores.count) return 0; cores.getMatrixAt(0, m); m.decompose(p, q, s); return s.x; };
  assert.equal(scaleAt(10), 0, 'a new world forms its first ball from nothing');
  near(scaleAt(10.11), serveScale(0.11), 1e-6);
  near(scaleAt(10.3), w.balls[0].r / BALL.R, 1e-6);
  actors.serve(0, 20);
  near(scaleAt(20.05), serveScale(0.05) * w.balls[0].r / BALL.R, 1e-6);
  actors.serve(-1, 30); actors.serve(BALL.MAX, 30); // out of range ids are ignored
  near(scaleAt(30), w.balls[0].r / BALL.R, 1e-6);
  // C14 bow-out: once the level is cleared the ball bows and leaves
  w.phase = 'cleared';
  near(scaleAt(40), 1, 1e-6);
  assert.ok(scaleAt(40 + ACTOR_FX.BOW_S * ACTOR_FX.BOW_RISE) > 1.07);
  assert.equal(scaleAt(40 + ACTOR_FX.BOW_S + 0.01), 0, 'gone after 0.35 s');
  w.phase = 'play';
  near(scaleAt(41), w.balls[0].r / BALL.R, 1e-6, 'play again resets the bow');
});

test('C14 bow-out rises to at most 1.08 and is gone at 0.35 s', () => {
  assert.equal(bowOutScale(-1), 1);
  assert.equal(bowOutScale(0), 1);
  let peak = 0;
  for (let ms = 0; ms <= 350; ms++) peak = Math.max(peak, bowOutScale(ms / 1000));
  near(peak, ACTOR_FX.BOW_PEAK, 1e-3);
  assert.equal(bowOutScale(ACTOR_FX.BOW_S), 0);
  near(ACTOR_FX.BOW_S, 0.35);
});

test('C21 ember pop overshoots to 1.12 and settles to 1 by 180 ms, continuously', () => {
  assert.equal(emberPopScale(0), 0);
  assert.equal(emberPopScale(180), 1);
  assert.equal(emberPopScale(5000), 1);
  let peak = 0, prev = 0;
  for (let ms = 0; ms <= 180; ms += 0.5) {
    const v = emberPopScale(ms);
    assert.ok(Math.abs(v - prev) < 0.06, `no jump at ${ms} ms`);
    peak = Math.max(peak, v); prev = v;
  }
  near(peak, ACTOR_FX.POP_PEAK, 1e-3);
});

test('C19 cone directions stay within +-65 degrees of the ball and a zero direction is refused', () => {
  const out = { x: 0, y: 0 };
  for (const [dx, dy] of [[1, 0], [0.3, -0.9], [-0.7, 0.7], [0, 1]]) {
    for (let i = 0; i <= 200; i++) {
      assert.ok(coneDirection(dx, dy, DEBRIS.CONE_DEG, i / 200 * 0.999999, out));
      near(Math.hypot(out.x, out.y), 1, 1e-9);
      assert.ok(angleDeg(out.x, out.y, dx, dy) <= DEBRIS.CONE_DEG + 1e-6);
    }
  }
  assert.equal(coneDirection(0, 0, 65, 0.5, out), false);
  assert.equal(DEBRIS.GRAVITY, 650);
  assert.ok((DEBRIS.CHIP_PEAK + 0.05) <= 0.67, 'hot chips stay under .67x the ball (heat-high x 1)');
  assert.deepEqual([DEBRIS.GLASS_ENV, DEBRIS.GLASS_ROUGH, DEBRIS.GLASS_OPACITY], [0.9, 0.22, 0.8]);
});

test('C19 a ball-made break sprays fragments and stretched sparks along the ball, a ball-less one all round', () => {
  const { fx, w } = fxWorld();
  Object.assign(w.balls[2], { alive: true, vx: 300, vy: -400 }); // up and right in the field (y down)
  fx.frame(1 / 60, 1, w);
  fx.aim(17, 2);
  fx.breakAt(0, 0, 60, 30, 1, 0.5, false, 17);
  const P = fx._pools, sx = 300, sy = 400; // scene-space travel (y up)
  let frags = 0;
  for (const pool of [P.glass, P.ceramic]) for (let k = 0; k < pool.n; k++) if (pool.on[k]) {
    frags++;
    assert.ok(angleDeg(pool.vx[k], pool.vy[k], sx, sy) <= DEBRIS.CONE_DEG + 1e-6, 'fragment inside the cone');
  }
  assert.equal(frags, LOOK.FRAG_GLASS + LOOK.FRAG_CERAMIC);
  let sparks = 0;
  for (let k = 0; k < P.life.length; k++) if (P.life[k] > 0) {
    sparks++;
    assert.ok(angleDeg(P.vel[k * 2], P.vel[k * 2 + 1], sx, sy) <= DEBRIS.CONE_DEG + 1e-6, 'spark inside the cone');
    near(P.stretch[k], DEBRIS.SPARK_STRETCH); assert.ok(P.gain[k] <= 0.85 + 1e-6);
  }
  assert.equal(sparks, DEBRIS.SPARKS);
  // the aim is used once: the same brick broken again without a ball sprays all round
  fx.clear();
  fx.breakAt(0, 0, 60, 30, 2, 0.5, false, 17);
  let below = 0;
  for (let k = 0; k < P.life.length; k++) if (P.life[k] > 0 && angleDeg(P.vel[k * 2], P.vel[k * 2 + 1], sx, sy) > DEBRIS.CONE_DEG) below++;
  assert.ok(below > 0, 'no aim: the old all-round spray');
  // a ball that is not live leaves no aim
  fx.clear(); fx.frame(1 / 60, 3, w); w.balls[2].alive = false; fx.frame(1 / 60, 3, w);
  fx.aim(18, 2); fx.aim(99999, 2); fx.aim(-1, 2);
  fx.breakAt(0, 0, 60, 30, 3, 0.5, false, 18);
  assert.equal(fx.live().bursts, 26);
});

test('C18 and C22: loss, serve and wall sparks, halved in Lite', () => {
  const { fx, w } = fxWorld();
  Object.assign(w.balls[0], { alive: true, vx: 0, vy: 500 }); // falling out of a bottom field
  fx.frame(1 / 60, 1, w);
  fx.lost(0, -540, 0);
  const P = fx._pools;
  let up = 0, n = 0;
  for (let k = 0; k < P.life.length; k++) if (P.life[k] > 0) { n++; if (P.vel[k * 2 + 1] > 0) up++; }
  assert.equal(n, LOST_FX.SPARKS + LOST_FX.PUFF);
  assert.equal(up, n, 'everything goes back into the kiln, against the fall');
  fx.clear(); fx.serve(0, 0); assert.equal(fx.live().bursts, SERVE_FX.SPARKS);
  fx.clear(); fx.frame(1 / 60, 1, w); fx.wall(-350, 0, 0, 0);
  let streak = 0;
  for (let k = 0; k < P.life.length; k++) if (P.life[k] > 0) {
    streak++;
    assert.equal(P.vel[k * 2], 0, 'a side-wall streak runs along the wall');
    assert.ok(P.gain[k] <= 0.85 + 1e-6, 'C22: <= .85');
    assert.ok(P.stretch[k] > 1);
  }
  assert.equal(streak, 5);
  fx.setLite(true);
  fx.clear(); fx.lost(0, -540, 0); assert.equal(fx.live().bursts, Math.ceil(LOST_FX.SPARKS / 2) + Math.ceil(LOST_FX.PUFF / 2));
  fx.clear(); fx.serve(0, 0); assert.equal(fx.live().bursts, SERVE_FX.SPARKS / 2);
});

test('pools never grow and a full pool drops new particles instead of stealing live ones', () => {
  const { fx } = fxWorld();
  const P = fx._pools, lens = [P.life.length, P.vel.length, P.glass.n, P.ceramic.n];
  for (let i = 0; i < 200; i++) { fx.burst(0, 0, 0, 30, 1, 200, 6); fx.breakAt(0, 0, 60, 30, 1, 0.5, false, -1); fx.lost(0, 0, -1); }
  const live = fx.live();
  assert.equal(live.bursts, live.burstCap);
  assert.equal(live.glass, live.glassCap); assert.equal(live.ceramic, live.ceramicCap);
  assert.deepEqual([P.life.length, P.vel.length, P.glass.n, P.ceramic.n], lens);
  const first = P.vel[0];
  fx.burst(0, 0, 0, 10, 1, 999, 6);
  assert.equal(P.vel[0], first, 'the oldest live point was not overwritten');
  for (let i = 0; i < 200; i++) fx.frame(1 / 60, 1 + i / 60);
  fx.burst(0, 0, 0, 5, 1, 100, 6);
  assert.equal(fx.live().bursts, 5, 'after the pool drained, new sparks spawn again');
});

test('C14 zoom reaches 1.3 within 0.1 s, holds, and eases out over 0.45 s on real time', () => {
  const st = { zoom: 1, zk: 1, zFrom: 1, zPeak: 1, zIn: false }, dt = 1 / 60;
  let f = 0;
  while (st.zoom < 1.3 - 1e-9) { stepBeatZoom(st, 1.3, dt); f++; assert.ok(f < 100); }
  assert.ok(f * dt <= BEAT_ZOOM.IN_S + 1e-9, `in ${f} frames`);
  for (let i = 0; i < 30; i++) near(stepBeatZoom(st, 1.3, dt), 1.3);
  let prev = st.zoom, frames = 0;
  while (st.zoom > 1) { const z = stepBeatZoom(st, 1, dt); assert.ok(z <= prev + 1e-12 && prev - z < 0.03); prev = z; frames++; assert.ok(frames < 100); }
  near(frames * dt, BEAT_ZOOM.OUT_S, dt);
  // the rig uses it, and reduce motion keeps the camera still
  const cam = new THREE.PerspectiveCamera(35, 1, 10, 8000), rig = createRig(cam);
  rig.resize(1280, 800);
  const fx = { zoom: 1.3, zoomX: 360, zoomY: 300 };
  for (let i = 0; i < 6; i++) rig.update(i * dt, dt, 360, fx);
  near(rig.st.zoom, 1.3, 1e-9);
  rig.st.reduceMotion = true; rig.update(1, dt, 360, { zoom: 1 }); rig.update(1, BEAT_ZOOM.OUT_S, 360, { zoom: 1.3 });
  assert.equal(rig.st.zoom, 1);
});

test('C14 renderer runs effects, ruptures and bursts on the slowed clock while the fire keeps real time', () => {
  const src = readFileSync(new URL('../src/render/renderer.js', import.meta.url), 'utf8');
  const a = src.indexOf('      const dt = Math.min(0.1'), b = src.indexOf('      if (w !== world) api.setWorld(w);', a);
  assert.ok(a > 0 && b > a);
  const step = new Function('env', `with (env) { ${src.slice(a, b)}; return { dt, lag }; }`);
  for (const [phase, scale, slowed] of [['clearing', 0.25, true], ['play', 0.25, false], ['clearing', 1, false]]) {
    const env = { t: 100, shaderOrigin: 40, realDt: 1 / 64, w: { phase, timeScale: scale } };
    const { lag } = step(env);
    near(env.t, 100 + (slowed ? 0.25 : 1) / 64, 1e-12, phase);
    near(env.t - env.shaderOrigin, 60 + 1 / 64, 1e-12, 'shader time advances in real time');
    near(1 / 64 - lag, (slowed ? 0.25 : 1) / 64, 1e-12, 'fx dt');
  }
  assert.ok(src.includes('fx.frame(dt - lag, t, w)'));
});

test('C17 Fire ribbon starts at the outline edge and reaches at least 80 units behind the ball', () => {
  const scene = new THREE.Scene(), trail = createTrail(scene);
  const ribbon = scene.children.find(o => o.geometry?.attributes?.aGain);
  const { world: w } = physicsWorld({ mode: 'bottom' });
  w.effects.fire = 1;
  const b = w.balls[0];
  Object.assign(b, { alive: true, held: false, sealed: -1, x: 360, y: 900, px: 360, py: 900, vx: 0, vy: -480, tier: 3 });
  for (let i = 0; i < 80; i++) { b.py = b.y; b.y -= 4; trail.frame(w, 1, i / 60); }
  assert.equal(ribbon.visible, true);
  const pos = ribbon.geometry.attributes.position.array, gain = ribbon.geometry.attributes.aGain.array;
  const bx = b.x - FIELD.W / 2, by = FIELD.H / 2 - b.y;
  let near0 = Infinity, far = 0;
  for (let v = 0; v < (FIRE_RIBBON.SEG + 1) * 2; v++) {
    if (gain[v] <= 0) continue;
    const d = Math.hypot((pos[v * 3] - bx), pos[v * 3 + 1] - by);
    near0 = Math.min(near0, d); far = Math.max(far, d);
  }
  assert.ok(far >= 80 + FIRE_RIBBON.ROOT - 1, `flame reaches ${far.toFixed(1)} units back`);
  near(near0, Math.hypot(FIRE_RIBBON.ROOT, FIRE_RIBBON.WIDTH / 2), 0.5);
  assert.deepEqual([FIRE_RIBBON.LEN, FIRE_RIBBON.WIDTH], [120, 24]);
  near(FIRE_RIBBON.ROOT + 2, LOOK.BALL_HALO / 2, 1e-9);
  w.phase = 'cleared'; trail.frame(w, 1, 2);
  assert.equal(ribbon.visible, false, 'no flame on a bowing ball');
});
