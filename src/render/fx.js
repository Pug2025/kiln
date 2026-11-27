// Kiln: break fragments and burst particles (OWNER: C).
//
// Fragments (ART 8): a break throws 8 glass + 4 ceramic fragments (dodecahedra squashed to
// 6.75 x 4.5 x 1.95), tumble +-12 rad/s; ceramic ones glow #FFD9A8 at .6 * e^(-2.2 t) + .05 PER
// FRAGMENT (instanced attribute); all gone by 2.4 s.
// C19 debris (ART 15.3): a break the ball made sprays along the ball's travel in a +-65 degree cone,
// gravity 650, smoked-glass shards env .9, roughness .22, opacity .8, plus stretched sparks. A break
// with no ball (laser, explosion, Purge) keeps the old all-round spray.
// Bursts: CPU ring buffer of points for hit sparks; a point may be stretched along its velocity.
// Every pool is fixed: when the slot the ring would reuse is still live, the new particle is
// dropped (C rule: pools never grow, never steal a live particle).
// Decoration only, so Math.random is fine here (never game state).

import * as THREE from 'three';
import { FIELD, BALL, POOL } from '../core/constants.js';
import { LOOK } from './look.js';
import { PAL, PAL_VEC3 } from './materials.js';
import { withOutput } from './shaders.js';

const HW = FIELD.W / 2;
const HH = FIELD.H / 2;

/** C19 debris, C18 serve and loss, C22 wall streak: the numbers this module owns. */
export const DEBRIS = Object.freeze({
  CONE_DEG: 65, GRAVITY: 650, SPEED_MIN: 120, SPEED_MAX: 330,
  GLASS_ENV: 0.9, GLASS_ROUGH: 0.22, GLASS_OPACITY: 0.8, CHIP_PEAK: 0.6, CHIP_COOL: 2.2,
  SPARKS: 14, SPARK_SPEED: 300, SPARK_SIZE: 6, SPARK_STRETCH: 3.2, SPARK_GAIN: 0.85,
});
export const SERVE_FX = Object.freeze({ SPARKS: 8, SPEED: 70, SIZE: 4.5, LIFE: 0.45, GAIN: 0.7 });
export const LOST_FX = Object.freeze({
  SPARKS: 18, CONE_DEG: 55, SPEED: 300, SIZE: 8, LIFE: 0.9, GAIN: 0.8, STRETCH: 2.6, GRAVITY: 420,
  PUFF: 0, PUFF_SIZE: 22, PUFF_SPEED: 26, PUFF_LIFE: 1.1, PUFF_GAIN: 0.45, PUFF_COLD: 0.85,
});
export const WALL_FX = Object.freeze({ SPARKS: 5, SPEED: 300, SIZE: 22, LIFE: 0.45, GAIN: 0.85, STRETCH: 4 });

/**
 * A direction inside a cone of half-angle coneDeg around (dx, dy); u in [0, 1) picks the angle.
 * A zero direction returns false (the caller keeps its all-round spray).
 */
export function coneDirection(dx, dy, coneDeg, u, out) {
  const len = Math.sqrt(dx * dx + dy * dy);
  if (!(len > 1e-6)) return false;
  const a = Math.atan2(dy, dx) + (u * 2 - 1) * coneDeg * Math.PI / 180;
  out.x = Math.cos(a);
  out.y = Math.sin(a);
  return true;
}

// The burst points: aVel turns a spark along its screen motion; aStretch 1 is a round point.
const SPARK_VERT = `
  attribute float aLife; attribute float aSize; attribute float aGain; attribute float aCold; attribute float aStretch;
  attribute vec2 aVel;
  varying float vLife; varying float vGain; varying float vCold; varying float vStretch; varying vec2 vDir;
  uniform float uScale;
  void main(){ vLife = aLife; vGain = aGain; vCold = aCold; vStretch = aStretch;
    vec2 d = (modelViewMatrix * vec4(aVel, 0.0, 0.0)).xy;
    vDir = dot(d, d) > 1e-6 ? normalize(d) : vec2(1.0, 0.0);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * aLife * uScale / -mv.z; gl_Position = projectionMatrix * mv; }`;
const SPARK_FRAG = withOutput(`
  precision highp float; varying float vLife; varying float vGain; varying float vCold; varying float vStretch; varying vec2 vDir;
  uniform vec3 uHeatLo, uHeatHi;
  void main(){ if (vLife < 0.03) discard;
    vec2 p = gl_PointCoord - 0.5; p.y = -p.y;
    float r = length(vec2(dot(p, vDir), dot(p, vec2(-vDir.y, vDir.x)) * vStretch));
    float d = smoothstep(0.5, 0.1, r);
    vec3 c = mix(mix(uHeatLo, uHeatHi, vLife * vLife), vec3(0.28, 0.31, 0.35), vCold);
    gl_FragColor = vec4(c * d * vGain * vLife, d * vLife); }`);

function pool(n) {
  return {
    n,
    head: 0,
    on: new Uint8Array(n),
    x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n),
    vx: new Float32Array(n), vy: new Float32Array(n), vz: new Float32Array(n),
    rx: new Float32Array(n), ry: new Float32Array(n), wx: new Float32Array(n), wy: new Float32Array(n),
    s: new Float32Array(n), t0: new Float32Array(n), heat: new Float32Array(n),
  };
}

export function createFx(scene, M) {
  const root = new THREE.Group();
  root.name = 'fx';
  scene.add(root);

  // ---------------------------------------------------------------- fragments
  const fragGeo = new THREE.DodecahedronGeometry(1, 0);
  fragGeo.scale(LOOK.FRAG_SIZE[0], LOOK.FRAG_SIZE[1], LOOK.FRAG_SIZE[2]);
  const NG = Math.round(LOOK.FRAG_POOL * 2 / 3), NC = LOOK.FRAG_POOL - NG;
  // C19: smoked glass that glints, never a white smear (shard glints <= .67x the ball)
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x15171c, roughness: DEBRIS.GLASS_ROUGH, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.12,
    envMapIntensity: DEBRIS.GLASS_ENV, transparent: true, opacity: DEBRIS.GLASS_OPACITY,
  });
  const glass = new THREE.InstancedMesh(fragGeo, glassMat, NG);
  glass.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  glass.frustumCulled = false;
  glass.count = 0;
  glass.renderOrder = 6;

  const cg = fragGeo.clone().scale(0.7, 0.8, 1.2);
  const glowAttr = new THREE.InstancedBufferAttribute(new Float32Array(NC), 1);
  glowAttr.setUsage(THREE.DynamicDrawUsage);
  cg.setAttribute('aGlow', glowAttr);
  const ceramicMat = new THREE.MeshStandardMaterial({
    color: 0x2a2c30, map: M.tex.crackle, roughness: 0.75, metalness: 0.05,
    emissive: PAL.heatHi.clone(), emissiveIntensity: 1, envMapIntensity: 0.5,
  });
  ceramicMat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aGlow; varying float vGlow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = aGlow;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vGlow;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vGlow;');
  };
  ceramicMat.customProgramCacheKey = () => 'kiln-frag-ceramic';
  M.fragCeramic = ceramicMat;
  const ceramic = new THREE.InstancedMesh(cg, ceramicMat, NC);
  ceramic.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  ceramic.frustumCulled = false;
  ceramic.count = 0;
  root.add(glass, ceramic);

  const PG = pool(NG), PC = pool(NC);

  // ---------------------------------------------------------------- burst points
  const NB = 480;
  const bpos = new Float32Array(NB * 3), blife = new Float32Array(NB), bsize = new Float32Array(NB);
  const bvel = new Float32Array(NB * 2), bdecay = new Float32Array(NB), bgain = new Float32Array(NB);
  const bcold = new Float32Array(NB), bstretch = new Float32Array(NB).fill(1), bgrav = new Float32Array(NB);
  const bg = new THREE.BufferGeometry();
  const bposA = new THREE.BufferAttribute(bpos, 3).setUsage(THREE.DynamicDrawUsage);
  const blifeA = new THREE.BufferAttribute(blife, 1).setUsage(THREE.DynamicDrawUsage);
  const bsizeA = new THREE.BufferAttribute(bsize, 1).setUsage(THREE.DynamicDrawUsage);
  const bgainA = new THREE.BufferAttribute(bgain, 1).setUsage(THREE.DynamicDrawUsage);
  const bcoldA = new THREE.BufferAttribute(bcold, 1).setUsage(THREE.DynamicDrawUsage);
  const bstretchA = new THREE.BufferAttribute(bstretch, 1).setUsage(THREE.DynamicDrawUsage);
  const bvelA = new THREE.BufferAttribute(bvel, 2).setUsage(THREE.DynamicDrawUsage);
  bg.setAttribute('position', bposA);
  bg.setAttribute('aLife', blifeA);
  bg.setAttribute('aSize', bsizeA);
  bg.setAttribute('aGain', bgainA);
  bg.setAttribute('aCold', bcoldA);
  bg.setAttribute('aStretch', bstretchA);
  bg.setAttribute('aVel', bvelA);
  // per point gain (review 2026-10-22, ART 14: bloom only on the ball, molten cores, fire and the
  // rupture): hit sparks LOOK.BURST_GAIN keep heat-high under 0.85 linear, the ball's own trail
  // dots LOOK.TRAIL_GAIN may cross the bloom threshold
  const burstMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uScale: { value: 1 }, uHeatLo: { value: PAL_VEC3.heatLo }, uHeatHi: { value: PAL_VEC3.heatHi } },
    vertexShader: SPARK_VERT,
    fragmentShader: SPARK_FRAG,
  });
  const bursts = new THREE.Points(bg, burstMat);
  bursts.frustumCulled = false;
  bursts.renderOrder = 9;
  root.add(bursts);
  let bhead = 0;
  let bliveAny = false;
  let lite = false;
  const liteN = (n) => (lite ? Math.ceil(n / 2) : n);

  // Each ball's velocity at the end of the last frame (field units, y down): the drain reads it
  // before this frame's bounce reached the renderer, so debris follows the ball INTO the brick.
  const ballVx = new Float32Array(BALL.MAX), ballVy = new Float32Array(BALL.MAX);
  const ballOn = new Uint8Array(BALL.MAX);
  // per brick: the scene-space travel of the ball that broke it, until its rupture ends
  const aimX = new Float32Array(POOL.BRICKS), aimY = new Float32Array(POOL.BRICKS);
  const aimOn = new Uint8Array(POOL.BRICKS);
  const dir = { x: 0, y: 0 };

  const m4 = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const eul = new THREE.Euler();

  function spawnFrag(P, cx, cy, w, h, isCore, t, heat, ax, ay) {
    const k = P.head;
    if (P.on[k]) return false; // the pool is full: drop, never steal a live fragment
    P.head = (P.head + 1) % P.n;
    P.on[k] = 1;
    P.x[k] = cx + (Math.random() - 0.5) * w * 0.9;
    P.y[k] = cy + (Math.random() - 0.5) * h * 0.8;
    P.z[k] = isCore ? 0 : LOOK.SHELL.d / 2 - 2;
    if (coneDirection(ax, ay, DEBRIS.CONE_DEG, Math.random(), dir)) {
      const sp = DEBRIS.SPEED_MIN + Math.random() * (DEBRIS.SPEED_MAX - DEBRIS.SPEED_MIN);
      P.vx[k] = dir.x * sp;
      P.vy[k] = dir.y * sp;
    } else {
      const a = Math.random() * Math.PI * 2, sp = 90 + Math.random() * 220;
      P.vx[k] = Math.cos(a) * sp;
      P.vy[k] = Math.sin(a) * sp + 140;
    }
    P.vz[k] = 80 + Math.random() * 160;
    P.rx[k] = Math.random() * 6;
    P.ry[k] = Math.random() * 6;
    P.wx[k] = (Math.random() - 0.5) * 2 * LOOK.FRAG_TUMBLE;
    P.wy[k] = (Math.random() - 0.5) * 2 * LOOK.FRAG_TUMBLE;
    P.s[k] = 0.7 + Math.random() * 0.6;
    P.t0[k] = t;
    P.heat[k] = heat;
    return true;
  }

  /** One burst point; false when the ring's next slot is still live (the point is dropped). */
  function point(x, y, z, vx, vy, size, life, gain, cold, stretch, grav) {
    const k = bhead;
    if (blife[k] > 0) return false;
    bhead = (bhead + 1) % NB;
    bpos[k * 3] = x;
    bpos[k * 3 + 1] = y;
    bpos[k * 3 + 2] = z;
    blife[k] = 1;
    bgain[k] = gain;
    bcold[k] = cold;
    bdecay[k] = 2.4 / life;
    bsize[k] = size;
    bvel[k * 2] = vx;
    bvel[k * 2 + 1] = vy;
    bstretch[k] = stretch;
    bgrav[k] = grav;
    bliveAny = true;
    return true;
  }

  /** n points in a cone of coneDeg around (dx, dy) (scene space); a zero direction sprays all round. */
  function spray(x, y, z, n, dx, dy, coneDeg, speed, size, life, gain, cold, stretch, grav) {
    for (let i = 0; i < n; i++) {
      if (!coneDirection(dx, dy, coneDeg, Math.random(), dir)) {
        const a = Math.random() * Math.PI * 2;
        dir.x = Math.cos(a);
        dir.y = Math.sin(a);
      }
      const s = speed * (0.45 + Math.random() * 0.75);
      if (!point(x, y, z, dir.x * s, dir.y * s, size * (0.7 + Math.random() * 0.6), life, gain, cold, stretch, grav)) return;
    }
  }

  /** The last known travel of ball i in scene space (y up); false when unknown. */
  function ballDir(i, out) {
    if (!(i >= 0 && i < BALL.MAX) || !ballOn[i]) return false;
    const len = Math.sqrt(ballVx[i] * ballVx[i] + ballVy[i] * ballVy[i]);
    if (!(len > 1e-3)) return false;
    out.x = ballVx[i] / len;
    out.y = -ballVy[i] / len;
    return true;
  }

  function stepPool(P, mesh, dt, t, attr) {
    let n = 0;
    for (let k = 0; k < P.n; k++) {
      if (!P.on[k]) continue;
      const el = t - P.t0[k];
      if (el >= LOOK.FRAG_LIFE_S) { P.on[k] = 0; continue; }
      P.x[k] += P.vx[k] * dt;
      P.y[k] += P.vy[k] * dt;
      P.z[k] += P.vz[k] * dt;
      P.vy[k] -= DEBRIS.GRAVITY * dt;
      P.vz[k] -= 120 * dt;
      P.rx[k] += P.wx[k] * dt;
      P.ry[k] += P.wy[k] * dt;
      const fade = el > LOOK.FRAG_LIFE_S - 0.4 ? (LOOK.FRAG_LIFE_S - el) / 0.4 : 1;
      const s = P.s[k] * fade;
      pos.set(P.x[k], P.y[k], P.z[k]);
      quat.setFromEuler(eul.set(P.rx[k], P.ry[k], 0));
      scl.set(s, s, s);
      m4.compose(pos, quat, scl);
      mesh.setMatrixAt(n, m4);
      // C19 calm: hot ceramic chips peak at DEBRIS.CHIP_PEAK (<= .67x the ball) and cool fast,
      // so nothing white lingers in the brick field (was 2.2 e^(-1.6 t) x up to 1.6)
      if (attr) attr.array[n] = (DEBRIS.CHIP_PEAK * Math.exp(-DEBRIS.CHIP_COOL * el) + 0.05) * Math.min(1, 0.5 + P.heat[k]);
      n++;
    }
    mesh.count = n;
    if (n) mesh.instanceMatrix.needsUpdate = true;
    if (attr && n) attr.needsUpdate = true;
  }

  return {
    root,

    /**
     * C19: a broken brick's fragments and sparks; cx, cy in scene units. `brick` is the id fx.aim
     * saw broken: when a ball broke it, everything sprays along the ball's travel.
     */
    breakAt(cx, cy, w, h, t, heat, rotated, brick = -1) {
      const ww = rotated ? h : w, hh = rotated ? w : h;
      let ax = 0, ay = 0;
      if (brick >= 0 && brick < POOL.BRICKS && aimOn[brick]) {
        ax = aimX[brick];
        ay = aimY[brick];
        aimOn[brick] = 0;
      }
      for (let i = 0; i < LOOK.FRAG_GLASS; i++) if (!spawnFrag(PG, cx, cy, ww, hh, false, t, heat, ax, ay)) break;
      for (let i = 0; i < LOOK.FRAG_CERAMIC; i++) if (!spawnFrag(PC, cx, cy, ww, hh, true, t, heat, ax, ay)) break;
      if (ax !== 0 || ay !== 0) {
        spray(cx, cy, 10, liteN(DEBRIS.SPARKS), ax, ay, DEBRIS.CONE_DEG, DEBRIS.SPARK_SPEED, DEBRIS.SPARK_SIZE,
          0.9, DEBRIS.SPARK_GAIN, 0, DEBRIS.SPARK_STRETCH, -DEBRIS.GRAVITY);
      } else this.burst(cx, cy, 10, 26, 1.2, 240, 8);
    },

    /** C19: remember which way ball `ball` was travelling as it broke brick `brick`. */
    aim(brick, ball) {
      if (!(brick >= 0 && brick < POOL.BRICKS)) return;
      if (ballDir(ball, dir)) {
        aimX[brick] = dir.x;
        aimY[brick] = dir.y;
        aimOn[brick] = 1;
      } else aimOn[brick] = 0;
    },

    /** C18: the serve. A small ring of sparks as the ball forms on the paddle. */
    serve(x, y) {
      spray(x, y, 6, liteN(SERVE_FX.SPARKS), 0, 0, 180, SERVE_FX.SPEED, SERVE_FX.SIZE, SERVE_FX.LIFE, SERVE_FX.GAIN, 0, 1, 90);
    },

    /**
     * C18: a lost ball. Sparks thrown back into the kiln against its travel, then a slow graphite
     * puff where it left.
     */
    lost(x, y, ball) {
      // from the edge it crossed (the lip), not from wherever the last step left it
      x = Math.max(-HW, Math.min(HW, x));
      y = Math.max(-HH, Math.min(HH, y));
      let dx = 0, dy = 1;
      if (ballDir(ball, dir)) { dx = -dir.x; dy = -dir.y; }
      spray(x, y, 24, liteN(LOST_FX.SPARKS), dx, dy, LOST_FX.CONE_DEG, LOST_FX.SPEED, LOST_FX.SIZE, LOST_FX.LIFE,
        LOST_FX.GAIN, 0, LOST_FX.STRETCH, -LOST_FX.GRAVITY);
      spray(x, y, 20, liteN(LOST_FX.PUFF), dx, dy, 80, LOST_FX.PUFF_SPEED, LOST_FX.PUFF_SIZE, LOST_FX.PUFF_LIFE,
        LOST_FX.PUFF_GAIN, LOST_FX.PUFF_COLD, 1, 30);
    },

    /**
     * C22: a heat-high spark streak inside the glass where the ball struck a wall. side = WALL_HIT a
     * (0 left, 1 right, 2 top, 4 bottom); x, y = scene contact. The sparks run along the wall the
     * way the ball was going.
     */
    wall(x, y, side, ball) {
      const vertical = side === 0 || side === 1;
      const reach = BALL.R + 6; // from the ball's centre into the middle of the 12-unit glass
      const gx = side === 0 ? x - reach : side === 1 ? x + reach : x;
      const gy = side === 2 ? y + reach : side === 4 ? y - reach : y;
      let along = 1;
      if (ballDir(ball, dir)) along = (vertical ? dir.y : dir.x) < 0 ? -1 : 1;
      const n = liteN(WALL_FX.SPARKS);
      for (let i = 0; i < n; i++) {
        const s = WALL_FX.SPEED * (0.5 + Math.random() * 0.7) * (i === n - 1 ? -0.5 : 1) * along;
        if (!point(gx, gy, 16, vertical ? 0 : s, vertical ? s : 0, WALL_FX.SIZE * (0.8 + Math.random() * 0.4),
          WALL_FX.LIFE, WALL_FX.GAIN, 0, WALL_FX.STRETCH, 0)) return;
      }
    },

    /** n burst points at a world position; gain LOOK.BURST_GAIN keeps them under the bloom threshold. */
    burst(x, y, z, n, spread, speed, size, life = 1, gain = LOOK.BURST_GAIN, cold = 0) {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2, s = speed * (0.3 + Math.random());
        if (!point(x, y, z, Math.cos(a) * s * spread, Math.sin(a) * s * spread, size * (0.6 + Math.random() * 0.8),
          life, gain, cold, 1, 90)) return;
      }
    },

    /** Lite keeps every effect with about half the new sparks. */
    setLite(on) {
      lite = !!on;
    },

    /** Tests: the fixed pools themselves (read only). */
    _pools: { glass: PG, ceramic: PC, life: blife, vel: bvel, stretch: bstretch, gain: bgain },

    /** Tests and QA: live particles in each fixed pool. */
    live(out = {}) {
      let b = 0, g = 0, c = 0;
      for (let i = 0; i < NB; i++) if (blife[i] > 0) b++;
      for (let i = 0; i < PG.n; i++) if (PG.on[i]) g++;
      for (let i = 0; i < PC.n; i++) if (PC.on[i]) c++;
      out.bursts = b; out.glass = g; out.ceramic = c;
      out.burstCap = NB; out.glassCap = PG.n; out.ceramicCap = PC.n;
      return out;
    },

    /** A short carbon-grey contact, deliberately separate from a successful molten core hit. */
    blocked(x, y) {
      this.burst(x, y, 8, 4, 0.7, 55, 5, 0.28, 0.55, 1);
    },

    /**
     * Permanent boss armour: a pale, very short metal tick, mostly neutral so warm stays the colour
     * of damage (review Oct 27: warm armour sparks read as a smaller damage burst). Not the core's
     * slow grey puff either: smaller, quicker and lighter.
     */
    armour(x, y) {
      this.burst(x, y, 8, 4, 0.8, 150, 3.5, 0.16, 1, 0.75);
    },

    setScale(s) {
      burstMat.uniforms.uScale.value = s;
    },

    clear() {
      PG.on.fill(0);
      PC.on.fill(0);
      blife.fill(0);
      aimOn.fill(0);
      ballOn.fill(0);
      glass.count = 0;
      ceramic.count = 0;
      blifeA.needsUpdate = true;
    },

    /**
     * dt = effect seconds (slowed during the last-brick beat), t = renderer seconds. `world`, when
     * given, records each ball's velocity for the next frame's events (fx.aim, lost, wall).
     */
    frame(dt, t, world) {
      stepPool(PG, glass, dt, t, null);
      stepPool(PC, ceramic, dt, t, glowAttr);
      if (bliveAny) {
        let any = false;
        for (let i = 0; i < NB; i++) {
          if (blife[i] <= 0) continue;
          blife[i] -= dt * bdecay[i];
          bpos[i * 3] += bvel[i * 2] * dt;
          bpos[i * 3 + 1] += bvel[i * 2 + 1] * dt;
          bvel[i * 2 + 1] += bgrav[i] * dt;
          if (blife[i] < 0) blife[i] = 0;
          else any = true;
        }
        bposA.needsUpdate = true;
        blifeA.needsUpdate = true;
        bsizeA.needsUpdate = true;
        bgainA.needsUpdate = true;
        bcoldA.needsUpdate = true;
        bstretchA.needsUpdate = true;
        bvelA.needsUpdate = true;
        bliveAny = any;
      }
      const balls = world && world.balls;
      if (balls) {
        for (let i = 0; i < BALL.MAX; i++) {
          const b = balls[i];
          const on = !!b && b.alive && !b.held;
          ballOn[i] = on ? 1 : 0;
          if (on) { ballVx[i] = b.vx; ballVy[i] = b.vy; }
        }
      }
    },
  };
}

export { HW, HH };
