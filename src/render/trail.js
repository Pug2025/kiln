// Kiln: pooled speed streaks and the Fire-ball trail (OWNER: C). ART 9.3 and 15.3 C17: while Fire is
// active each ball trails a flame ribbon 120 units long, width 24 -> 0, from the edge of the ball's
// dark outline, intensity following the speed tier. Calm look (item 19): the root is as bright as
// the ball and no brighter, the body stays well under it. CPU ribbon from each ball's recent path,
// written in place.

import * as THREE from 'three';
import { FIELD, BALL } from '../core/constants.js';
import { LOOK } from './look.js';
import { PAL_VEC3 } from './materials.js';
import { NOISE, withOutput } from './shaders.js';

const HW = FIELD.W / 2;
const HH = FIELD.H / 2;
const HIST = 48; // a sample every 3 units: 144 units of path, enough for the root offset plus LEN
const SEG = 16;
const LEN = 120;
const WIDTH = 24;
/** C17: the ribbon's numbers, for tests. ROOT is where it starts behind the ball's centre. */
export const FIRE_RIBBON = Object.freeze({ LEN, WIDTH, HIST, SEG, ROOT: LOOK.BALL_HALO / 2 - 2, ROOT_GAIN: 1.0, BODY_GAIN: 0.9 });

export const BALL_STREAK = Object.freeze({ LENGTH: 30, SPEED: 0.04, MAX_LENGTH: 64, WIDTH: 6, OPACITY: 0.20, BOOST: 1.15 });

/** The streak ends at the drawn ball's rear edge. Field velocity is inverted with scene Y. */
export function ballStreakPose(ball, alpha, out) {
  if (!ball?.alive || ball.held || ball.sealed >= 0 || !Number.isFinite(alpha)) return false;
  if (!Number.isFinite(ball.px) || !Number.isFinite(ball.py) || !Number.isFinite(ball.x) ||
      !Number.isFinite(ball.y) || !Number.isFinite(ball.r) || !(ball.r > 0)) return false;
  // Math.sqrt, not Math.hypot: V8 boxes a builtin call's fractional arguments every frame (item 21)
  const speed = Math.sqrt(ball.vx * ball.vx + ball.vy * ball.vy);
  if (!(speed > 0) || !Number.isFinite(speed)) return false;
  const x = ball.px + (ball.x - ball.px) * alpha;
  const y = ball.py + (ball.y - ball.py) * alpha;
  const length = Math.min(BALL_STREAK.MAX_LENGTH, (BALL_STREAK.LENGTH + BALL_STREAK.SPEED * speed) * (ball.boostMs > 0 ? BALL_STREAK.BOOST : 1));
  const rear = ball.r + length / 2;
  out.x = x - HW - ball.vx / speed * rear;
  out.y = HH - y + ball.vy / speed * rear;
  out.rotation = Math.atan2(-ball.vy, ball.vx);
  out.length = length;
  return true;
}

/** One modest tapered plane per ordinary moving ball; Fire keeps its separate path ribbon. */
export function createBallStreaks(scene) {
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uHeatLo: { value: PAL_VEC3.heatLo }, uHeatHi: { value: PAL_VEC3.heatHi },
      uOpacity: { value: BALL_STREAK.OPACITY } },
    vertexShader: `varying vec2 vUv;
      void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
    fragmentShader: withOutput(`precision highp float; varying vec2 vUv;
      uniform vec3 uHeatLo, uHeatHi; uniform float uOpacity;
      void main(){
        float across = abs(vUv.y - 0.5) * 2.0 / max(vUv.x, 0.001);
        float body = (1.0 - smoothstep(0.1, 1.0, across)) * smoothstep(0.0, 0.2, vUv.x);
        vec3 col = mix(uHeatLo * 0.45, uHeatHi * 0.65, smoothstep(0.1, 0.95, vUv.x));
        gl_FragColor = vec4(col, body * uOpacity);
      }`),
  });
  const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, BALL.MAX);
  mesh.name = 'ball-speed-streaks';
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.renderOrder = 8;
  mesh.count = 0;
  scene.add(mesh);
  const pose = {}, matrix = new THREE.Matrix4(), pos = new THREE.Vector3(), scale = new THREE.Vector3();
  const rotation = new THREE.Quaternion(), axis = new THREE.Vector3(0, 0, 1);
  return {
    reset() { mesh.count = 0; },
    // A held serve compiles this empty pool without drawing it. Reflect before the first launch.
    warmPrograms(gl) {
      const programs = gl.properties.get(mat).programs;
      if (!programs) return;
      for (const program of programs.values()) { program.getUniforms(); program.getAttributes(); }
    },
    frame(world, alpha) {
      let n = 0;
      if (!world.effects.fire) for (let i = 0; i < world.balls.length && n < BALL.MAX; i++) {
        if (!ballStreakPose(world.balls[i], alpha, pose)) continue;
        pos.set(pose.x, pose.y, -1);
        scale.set(pose.length, BALL_STREAK.WIDTH, 1);
        rotation.setFromAxisAngle(axis, pose.rotation);
        matrix.compose(pos, rotation, scale);
        mesh.setMatrixAt(n++, matrix);
      }
      mesh.count = n;
      if (n) mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

export function createTrail(scene) {
  const NB = BALL.MAX;
  const hx = new Float32Array(NB * HIST), hy = new Float32Array(NB * HIST);
  const hn = new Int32Array(NB), hHead = new Int32Array(NB);
  const vPerBall = (SEG + 1) * 2;
  const posArr = new Float32Array(NB * vPerBall * 3);
  const uvArr = new Float32Array(NB * vPerBall * 2);
  const gainArr = new Float32Array(NB * vPerBall);
  const idx = [];
  for (let b = 0; b < NB; b++) {
    for (let s = 0; s < SEG; s++) {
      const o = b * vPerBall + s * 2;
      idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
    }
    for (let s = 0; s <= SEG; s++) {
      const o = b * vPerBall + s * 2;
      uvArr[o * 2] = s / SEG; uvArr[o * 2 + 1] = 0;
      uvArr[(o + 1) * 2] = s / SEG; uvArr[(o + 1) * 2 + 1] = 1;
    }
  }
  const geo = new THREE.BufferGeometry();
  const posA = new THREE.BufferAttribute(posArr, 3).setUsage(THREE.DynamicDrawUsage);
  const gainA = new THREE.BufferAttribute(gainArr, 1).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posA);
  geo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  geo.setAttribute('aGain', gainA);
  geo.setIndex(idx);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: { uTime: { value: 0 }, uHeatLo: { value: PAL_VEC3.heatLo }, uHeatHi: { value: PAL_VEC3.heatHi } },
    vertexShader: `attribute float aGain; varying vec2 vUv; varying float vGain;
      void main(){ vUv = uv; vGain = aGain; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: withOutput(`precision highp float; varying vec2 vUv; varying float vGain; uniform float uTime; uniform vec3 uHeatLo, uHeatHi;
      ${NOISE}
      void main(){
        float along = vUv.x; float across = abs(vUv.y - 0.5) * 2.0;
        float n = fbm(vec2(along * 4.0 - uTime * 6.0, vUv.y * 3.0 + uTime * 1.3), 3);
        float body = (1.0 - smoothstep(0.35 + 0.4 * n, 1.0, across)) * (1.0 - along) * smoothstep(0.0, 0.04, along + 0.02);
        vec3 col = mix(uHeatHi, uHeatLo, smoothstep(0.04, 0.55, along)) * ${FIRE_RIBBON.BODY_GAIN.toFixed(2)};
        col = mix(col, uHeatHi * ${FIRE_RIBBON.ROOT_GAIN.toFixed(2)}, (1.0 - smoothstep(0.0, 0.1, along)) * (1.0 - across));
        float a = body * (0.55 + 0.45 * n) * vGain;
        gl_FragColor = vec4(col * a, a);
      }`),
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 8;
  mesh.visible = false;
  scene.add(mesh);

  return {
    reset() {
      hn.fill(0);
      mesh.visible = false;
    },

    frame(world, alpha, t) {
      const on = !!world.effects.fire;
      mat.uniforms.uTime.value = t;
      let any = false;
      for (let b = 0; b < NB; b++) {
        const ball = world.balls[b];
        const base = b * vPerBall;
        const live = on && ball && ball.alive && !ball.held && ball.sealed < 0 && world.phase !== 'cleared';
        if (!live) {
          hn[b] = 0;
          for (let v = 0; v < vPerBall; v++) gainArr[base + v] = 0;
          continue;
        }
        any = true;
        const x = ball.px + (ball.x - ball.px) * alpha - HW;
        const y = HH - (ball.py + (ball.y - ball.py) * alpha);
        // record the path (a new sample every 3 units of travel; a teleport restarts it)
        const k0 = b * HIST;
        let d2 = 0;
        if (hn[b] > 0) {
          const dx = x - hx[k0 + hHead[b]], dy = y - hy[k0 + hHead[b]];
          d2 = dx * dx + dy * dy;
          if (d2 > 80 * 80) hn[b] = 0; // a teleport (portal) restarts the ribbon, no smear
        }
        if (hn[b] === 0 || d2 >= 9) {
          hHead[b] = (hHead[b] + 1) % HIST;
          hx[k0 + hHead[b]] = x;
          hy[k0 + hHead[b]] = y;
          if (hn[b] < HIST) hn[b]++;
        }
        // walk back along the path for LEN units, writing SEG + 1 cross sections
        const gain = 0.55 + 0.45 * Math.min(1, (ball.tier || 0) / 5);
        // segStart = path length at the start of segment j, so a section part-way along a segment
        // never counts that segment twice (the old walk advanced at most one sample per section)
        let px = x, py = y, walked = 0, segStart = 0, j = 0, dirx = 0, diry = 1;
        for (let sIdx = 0; sIdx <= SEG; sIdx++) {
          const want = FIRE_RIBBON.ROOT + (sIdx / SEG) * LEN;
          while (walked < want && j < hn[b] - 1) {
            const a = (hHead[b] - j + HIST) % HIST, c = (hHead[b] - j - 1 + HIST) % HIST;
            const ax = j === 0 ? x : hx[k0 + a], ay = j === 0 ? y : hy[k0 + a];
            const sx = hx[k0 + c] - ax, sy = hy[k0 + c] - ay;
            const sl = Math.sqrt(sx * sx + sy * sy); // not Math.hypot (boxed arguments, item 21)
            if (sl < 1e-4) { j++; continue; }
            dirx = -sx / sl; diry = -sy / sl;
            if (segStart + sl >= want) {
              const f = (want - segStart) / sl;
              px = ax + sx * f;
              py = ay + sy * f;
              walked = want;
              break;
            }
            segStart += sl;
            walked = segStart;
            px = hx[k0 + c];
            py = hy[k0 + c];
            j++;
          }
          const w = (WIDTH / 2) * (1 - sIdx / SEG);
          const o = base + sIdx * 2;
          posArr[o * 3] = px - diry * w; posArr[o * 3 + 1] = py + dirx * w; posArr[o * 3 + 2] = -1;
          posArr[(o + 1) * 3] = px + diry * w; posArr[(o + 1) * 3 + 1] = py - dirx * w; posArr[(o + 1) * 3 + 2] = -1;
          const g = walked >= want - 0.01 ? gain : 0;
          gainArr[o] = g;
          gainArr[o + 1] = g;
        }
      }
      mesh.visible = any;
      if (any) {
        posA.needsUpdate = true;
        gainA.needsUpdate = true;
      }
    },
  };
}
