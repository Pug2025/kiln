// C10 (the fire answers the player) and C13 (fire the wall): the timing envelopes and the actual
// fire's CPU state. No WebGL: these fix the numbers, not the pixels (status/CLAUDE_FIRE_CLEAR.md).
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { test, assert, near } from './lib.mjs';
import {
  LOOK, clearFrontY, clearPassAge, clearBandGain, clearCellHeat, stokeAt, chokeAt,
} from '../src/render/look.js';

const threeURL = new URL('../vendor/three/0.160.0/build/three.module.js', import.meta.url).href;
const addonURL = new URL('../vendor/three/0.160.0/examples/jsm/', import.meta.url).href;
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(spec, ctx, next) {
  if (spec === 'three') return { url: ${JSON.stringify(threeURL)}, shortCircuit: true };
  if (spec.startsWith('three/addons/')) return { url: ${JSON.stringify(addonURL)} + spec.slice(13), shortCircuit: true };
  return next(spec, ctx);
}`)}`);
const THREE = await import(threeURL);
const { createFire } = await import('../src/render/fire.js');
const { createKiln } = await import('../src/render/kiln.js');

/** A fire past its intro, settled at a multiplier. */
function settled(mult = 1) {
  const fire = createFire(new THREE.Scene());
  fire.setReducedMotion(true); // intro 1, nothing else changes
  fire.setMult(mult);
  for (let i = 0; i < 240; i++) fire.update(i / 60, 1 / 60);
  return fire;
}
const run = (fire, seconds, from = 10) => { for (let i = 0, n = Math.round(seconds * 60); i < n; i++) fire.update(from + i / 60, 1 / 60); };

test('C10 contact flares are the small spec values: paddle .15, perfect .25, lost 1.0', () => {
  assert.equal(LOOK.FLARE_PADDLE, 0.15);
  assert.equal(LOOK.FLARE_PERFECT, 0.25);
  assert.equal(LOOK.FLARE_LOST, 1.0);
  const fire = settled(1);
  fire.flare(LOOK.FLARE_PADDLE);
  fire.update(10, 0);
  near(fire.st.flare, 0.15, 1e-12);
  fire.flare(LOOK.FLARE_PERFECT);
  near(fire.st.flare, 0.25, 1e-12, 'a perfect hit replaces the paddle flare, it does not stack');
  run(fire, LOOK.FLARE_HALF_S);
  near(fire.st.flare, 0.125, 0.002, 'still halving every 0.25 s');
});

test('C10 a single x1 paddle hit adds less than the step from x1 to x2 rest', () => {
  const lift = LOOK.FLARE_PADDLE * 0.9;
  const step = (LOOK.FIRE_BY_MULT[2] - LOOK.FIRE_BY_MULT[1]) * 0.86; // at the mean breath
  // the paddle flare is .135 of fire number at its peak and decays within a frame of the hit; the
  // measured band (status/CLAUDE_FIRE_CLEAR.md) is the accept, this pins the order of magnitude
  assert.ok(lift < step * 1.1, `${lift} vs ${step}`);
});

test('C10 deep-plane lift is 0 / .15 / .30 / .45 by multiplier, eased with the base', () => {
  assert.deepEqual(LOOK.DEEP_LIFT_BY_MULT, { 1: 0, 2: 0.15, 3: 0.3, 5: 0.45 });
  const tips = {};
  for (const m of [1, 2, 3, 5]) {
    const fire = settled(m);
    near(fire.st.lift, LOOK.DEEP_LIFT_BY_MULT[m], 1e-4, `x${m}`);
    tips[m] = fire.backM.uniforms.uTip.value - fire.main.uniforms.uTip.value * 0.9;
    near(tips[m], LOOK.DEEP_LIFT_BY_MULT[m], 1e-4, `x${m} deep tip carries the lift`);
  }
  const fire = settled(1);
  fire.setMult(5);
  fire.update(20, 0.1);
  assert.ok(fire.st.lift > 0 && fire.st.lift < 0.45, 'eases, never jumps');
  fire.reset(false);
  run(fire, 3);
  near(fire.st.lift, 0, 1e-4, 'reset returns the target to x1');
});

test('C10 the combo-step stoke rises to +.5 and is gone by 0.4 s', () => {
  assert.equal(stokeAt(-0.01), 0);
  assert.equal(stokeAt(0), 0);
  near(stokeAt(LOOK.STOKE_ATTACK_S), 0.5, 1e-12);
  assert.ok(stokeAt(0.2) > 0 && stokeAt(0.2) < 0.5);
  assert.ok(stokeAt(0.39) < 0.01);
  assert.equal(stokeAt(0.4), 0);
  for (let a = LOOK.STOKE_ATTACK_S; a < 0.4; a += 0.02) assert.ok(stokeAt(a + 0.02) <= stokeAt(a) + 1e-12, 'decays monotonically');
  const fire = settled(2), v0 = fire.st.value;
  fire.stoke();
  let peak = 0;
  for (let i = 0; i < 30; i++) { fire.update(10 + i / 60, 1 / 60); peak = Math.max(peak, fire.st.stoke); }
  assert.ok(peak > 0.45 && peak <= 0.5, `stoke peak ${peak}`);
  assert.equal(fire.st.stoke, 0, 'over after 0.5 s');
  assert.equal(fire.st.stokeAge, -1);
  assert.ok(Math.abs(fire.st.value - v0) < 0.2, 'back to breathing');
});

test('C10 lost ball: flare 1.0 for 0.12 s, then base .30 for 0.9 s, back over 0.6 s', () => {
  assert.equal(chokeAt(0), 0);
  assert.equal(chokeAt(0.11), 0, 'the flare burns first');
  near(chokeAt(0.22), 1, 1e-12);
  assert.equal(chokeAt(0.5), 1);
  assert.equal(chokeAt(1.0), 1);
  near(chokeAt(0.12 + 0.9 + 0.3), 0.5, 1e-12, 'halfway back at 0.3 s of the 0.6 s return');
  assert.equal(chokeAt(1.62), 0);
  const fire = settled(1);
  fire.lost();
  run(fire, 0.1);
  near(fire.st.flare, 1, 1e-12, 'held for the 0.12 s flare');
  assert.ok(fire.st.climb > 0.99, 'the lost flare may climb (away from the paddle)');
  run(fire, 0.3, 11);
  assert.ok(fire.st.flare < 0.05, `the flare cuts quickly after 0.12 s (${fire.st.flare})`);
  assert.equal(fire.st.choke, 1);
  const choked = fire.main.uniforms.uIntensity.value;
  run(fire, 0.5, 12);
  // value = base(.30) * breath: under the x1 rest at the same breath
  assert.ok(fire.st.value <= LOOK.CHOKE_BASE * 1.05 + 1e-9, `choked value ${fire.st.value}`);
  assert.ok(choked < 0.45);
  run(fire, 1.0, 13);
  assert.equal(fire.st.choke, 0);
  assert.equal(fire.st.chokeAge, -1, 'the choke ends by itself');
  assert.ok(fire.st.value > LOOK.CHOKE_BASE * 1.3, 'the fire is back');
  fire.lost();
  fire.reset(false);
  assert.equal(fire.st.chokeAge, -1);
  assert.equal(fire.st.choke, 0);
});

test('C13 the clear front climbs field y 1080 -> 0 in 0.7 s, in step with the brick sweep', () => {
  assert.equal(LOOK.CLEAR_SWEEP_S, 0.7);
  assert.equal(clearFrontY(-1), 1080);
  assert.equal(clearFrontY(0), 1080);
  near(clearFrontY(0.35), 540, 1e-9);
  assert.equal(clearFrontY(0.7), 0);
  assert.equal(clearFrontY(5), 0);
  for (const y of [1080, 900, 540, 120, 0]) near(clearFrontY(clearPassAge(y)), y, 1e-9, `front at ${y}`);
  assert.equal(clearPassAge(1200), 0);
  assert.equal(clearPassAge(-50), 0.7);
});

test('C13 the front envelope: in over 0.08 s, full through the climb, out by 0.82 s; a thin line under the bloom threshold', () => {
  assert.equal(clearBandGain(-0.01), 0);
  assert.equal(clearBandGain(0), 0);
  near(clearBandGain(0.04), 0.5, 1e-12);
  assert.equal(clearBandGain(0.3), 1);
  assert.ok(clearBandGain(0.7) > 0 && clearBandGain(0.7) < 1);
  assert.equal(clearBandGain(0.83), 0);
  assert.ok(LOOK.CLEAR_LINE_W * 2.4 <= 10, 'the line is about 6 to 10 units across');
  assert.ok(LOOK.CLEAR_TRAIL <= 0.34, 'the trail starts at a third of the line');
  assert.ok(Math.exp(-0.12 * 1080 / LOOK.CLEAR_TRAIL_TAU) < 0.02, 'and is gone within 12% of the field');
  assert.ok(LOOK.CLEAR_WALL_LINE <= 0.5, 'wall line <= .5');
  assert.ok(LOOK.CLEAR_LINE * 0.75 < LOOK.BLOOM_THRESHOLD && LOOK.CLEAR_WALL_LINE < LOOK.BLOOM_THRESHOLD);
});

test('C13 cells and the lip line run 0 -> peak -> rest as the front passes', () => {
  assert.equal(clearCellHeat(-0.1), 0);
  near(clearCellHeat(0.3), LOOK.CLEAR_PEAK, 1e-12);
  assert.equal(clearCellHeat(1), LOOK.CLEAR_REST);
  assert.equal(clearCellHeat(3), LOOK.CLEAR_REST);
  near(clearCellHeat(0.3, LOOK.CLEAR_LIP_PEAK, LOOK.CLEAR_LIP_REST), 1.4, 1e-12);
  near(clearCellHeat(5, LOOK.CLEAR_LIP_PEAK, LOOK.CLEAR_LIP_REST), 0.2, 1e-12);
});

test('C13 the actual kiln drives the plate front, crown and lip line, and a new world resets them', () => {
  const scene = new THREE.Scene(), plain = new THREE.MeshBasicMaterial();
  const kiln = createKiln(scene, { wallGlass: plain, titaniumP: plain, ribs: plain, pillars: plain, grate: plain.clone(), tex: { glow: new THREE.Texture() } });
  kiln.setMode('bottom', { ceilingY: 450 });
  const plate = kiln.plate.material.uniforms;
  assert.equal(kiln.clearTopY, 450, 'a lintel is the crown');
  assert.equal(plate.uFrontA.value, 0);
  assert.equal(kiln.clearAge(5), -1);
  kiln.fireWall(100);
  kiln.update(100.35, 0.6, 1, 0, 1);
  near(plate.uFront.value, 540, 1e-6);
  assert.equal(plate.uFrontA.value, 1);
  near(kiln.clearAge(100.35), 0.35, 1e-9);
  const edge = scene.children.find((o) => o.isMesh && o.geometry?.parameters?.height === 0.8);
  kiln.update(100 + 0.3 * LOOK.CLEAR_CELL_S, 0.6, 1, 0, 1);
  assert.ok(edge.material.color.r > 1.3, 'the lip line peaks near 1.4 heat');
  kiln.update(103, 0.6, 1, 0, 1);
  assert.equal(plate.uFrontA.value, 0, 'calm after the climb');
  assert.ok(edge.material.color.r > 0.15 && edge.material.color.r < 0.3, 'the lip line rests at .2');
  kiln.setMode('bottom', { ceilingY: 0 });
  assert.equal(kiln.clearAge(103), -1);
  assert.ok(edge.material.color.r < 0.1, 'a new world starts with a cold lip');
  const src = kiln.plate.material.fragmentShader;
  assert.ok(src.includes('uFrontA > 0.0'), 'the band costs a branch when idle');
});

test('C10/C13 renderer wiring: last ball chokes, a step stokes, the clear fires kiln and releases 40 sparks', () => {
  const src = readFileSync(new URL('../src/render/renderer.js', import.meta.url), 'utf8');
  assert.match(src, /case EV\.OUT_OF_BALLS:\s*fire\.lost\(\);/);
  assert.match(src, /case EV\.COMBO_STEP:\s*fire\.stoke\(\);/);
  assert.match(src, /kiln\.fireWall\(t\);/);
  assert.match(src, /headroom\.clear\(t \+ clearPassAge\(kiln\.clearTopY\)\)/);
  assert.equal(LOOK.CLEAR_SPARKS, 40);
  assert.ok(LOOK.CLEAR_SPARKS_LITE < LOOK.CLEAR_SPARKS, 'lite gets the cheaper form');
});
