// ART 15 C7 (glints): glass specular is capped at .8 and the arena wall glass at .6, so a glint
// keeps its shape with bloom on and off and never smears white. The cap is a uniform on the one
// shared 'kiln-glass' program: no new shader variant, nothing new for the warm-up to build.
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { test, assert, near } from './lib.mjs';

const threeURL = new URL('../vendor/three/0.160.0/build/three.module.js', import.meta.url).href;
const addonURL = new URL('../vendor/three/0.160.0/examples/jsm/', import.meta.url).href;
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(spec, ctx, next) {
  if (spec === 'three') return { url: ${JSON.stringify(threeURL)}, shortCircuit: true };
  if (spec.startsWith('three/addons/')) return { url: ${JSON.stringify(addonURL)} + spec.slice(13), shortCircuit: true };
  return next(spec, ctx);
}`)}`);
const THREE = await import(threeURL);
const { glassMaterial, GLASS_SPEC_MAX, WALL_GLASS_SPEC_MAX } = await import('../src/render/materials.js');

function compiled(m) {
  const sh = { uniforms: {}, vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader };
  m.onBeforeCompile(sh);
  return sh;
}

test('glass caps: .8 by default, .6 for the walls, on the same program', () => {
  assert.equal(GLASS_SPEC_MAX, 0.8);
  assert.equal(WALL_GLASS_SPEC_MAX, 0.6);
  const glass = glassMaterial(), wall = glassMaterial({ specMax: WALL_GLASS_SPEC_MAX });
  assert.equal(glass.userData.u.uSpecMax.value, 0.8);
  assert.equal(wall.userData.u.uSpecMax.value, 0.6);
  assert.equal(glass.customProgramCacheKey(), wall.customProgramCacheKey(), 'one program');
  const a = compiled(glass), b = compiled(wall);
  assert.equal(a.fragmentShader, b.fragmentShader, 'identical shader text: the cap is only a uniform value');
  assert.equal(a.uniforms.uSpecMax.value, 0.8);
  assert.match(a.fragmentShader, /uniform float uAlphaMin, uAlphaMax, uFade, uSpecMax;/);
  // the cap applies after the clearcoat lobe joins the specular, before the premultiplied write
  const fs = a.fragmentShader;
  const cap = fs.indexOf('spec *= min(1.0, uSpecMax / max(max(spec.r, max(spec.g, spec.b)), 1e-4));');
  assert.ok(cap > fs.indexOf('clearcoatSpecularDirect + clearcoatSpecularIndirect') && cap < fs.indexOf('gl_FragColor = vec4(spec * uFade'));
});

test('the cap scales a glint as a whole: hue and falloff kept, peak at the cap, dim light untouched', () => {
  const capped = (rgb, max) => { const k = Math.min(1, max / Math.max(rgb[0], rgb[1], rgb[2], 1e-4)); return rgb.map((c) => c * k); };
  const hot = capped([2.4, 2.0, 1.6], 0.8);
  near(Math.max(...hot), 0.8, 1e-9);
  near(hot[1] / hot[0], 2.0 / 2.4, 1e-9, 'hue kept');
  assert.deepEqual(capped([0.3, 0.25, 0.2], 0.6), [0.3, 0.25, 0.2], 'below the cap: unchanged');
});

test('the arena walls use the wall cap; drop shells, paddle and other glass keep the glass cap', () => {
  const src = readFileSync(new URL('../src/render/materials.js', import.meta.url), 'utf8');
  assert.match(src, /wallGlass: glassMaterial\(\{[^}]*specMax: WALL_GLASS_SPEC_MAX \}\)/);
  assert.equal((src.match(/WALL_GLASS_SPEC_MAX/g) || []).length, 2, 'declared once, used once (the walls)');
});
