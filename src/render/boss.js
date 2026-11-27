// Kiln: boss meshes (OWNER: C). The boss's hit body is bricks (drawn by bricks.js); this is the
// armour and frame around and behind them, at world.boss.x/y/angle (interpolated), with
// live collision geometry driving the visible openings. ART 8:
//   The Stoker   a furnace head: titanium brow and cheeks, matte throat, one heat-low port glow
//   The Crucible a rotating ring of titanium plates around a white-hot core
//   The Core     a sphere of contained white heat behind rotating titanium shields
// Procedural until F's models/<id>.glb is final in ARTKIT.READY; then the glTF scene replaces it,
// its materials swapped by name (titanium, matte, core, metal) for the renderer's own.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { FIELD } from '../core/constants.js';
import { PAL, coreMaterial } from './materials.js';
import { coreProtected, coreDamageFraction, CORE_COOL_HEAT, stokerThroat, orbitApertures, bossTrimKind } from './boss-feedback.js';

/**
 * The heart loses this share of its heat as the core breaks (0 at full health, all of it at the
 * last hit): a lasting change that reads at any size, where The Core's last-stage cracks are only
 * a few pixels on a desktop (review Oct 27). Well above the cooled look (CORE_COOL_HEAT).
 */
const SPENT_HEAT = 0.3;

/**
 * The Stoker's head (brow, dome and cheeks) is dark titanium warmed by the furnace. On the shared
 * titanium its broad frontal brow mirrored the kiln's cool overhead strip, key and rim lights and
 * read as a blue-grey slab (sRGB about 90, 104, 125), the brightest thing at the top of the screen
 * (review Oct 28). A darker warm tint, less reflection and a faint heat-low floor that keeps the
 * grazing bevels warm: about 44, 29, 21 on the brow at 1280 and 390, chosen in game by capture
 * (status/CLAUDE_STOKER_BROW.md). Uniform values only: it shares the titanium programs.
 */
export const STOKER_TITANIUM = Object.freeze({ color: 0x6e6450, envMapIntensity: 1.0, heat: 0.02 });

const HW = FIELD.W / 2;
const HH = FIELD.H / 2;

export function createBoss(scene, M) {
  const root = new THREE.Group();
  root.name = 'boss';
  root.position.z = -26;
  root.visible = false;
  scene.add(root);

  // The model is dressing behind the live collision cells. Its throat/petals must leave the
  // same routes visibly open; shader cuts retain the cowl, flues, shoulders and curved hardware.
  // Upload-only values stay flat, like the shared palette, to avoid scalar boxing per draw.
  // Inner and outer rings keep distinct buffers because both uniforms can be live together.
  const trimOrigin = { value: new Float32Array(2) };
  const throat = { value: new Float32Array([-182, 182, -40]) };
  const innerGaps = { value: new Float32Array(8) };
  const outerGaps = { value: new Float32Array(8) };
  const trimCache = new Map();
  const trimSources = [];
  function trimMaterial(base, kind) {
    const key = `${base.uuid}:${kind}`;
    if (trimCache.has(key)) return trimCache.get(key);
    const mat = base.clone();
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uBossOrigin = trimOrigin;
      sh.uniforms.uBossThroat = throat;
      sh.uniforms.uBossApertures = kind === 'outer' ? outerGaps : innerGaps;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vBossScene;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvBossScene = (modelMatrix * vec4(transformed, 1.0)).xy;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vBossScene; uniform vec2 uBossOrigin; uniform vec3 uBossThroat; uniform vec4 uBossApertures[2];')
        .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
          vec2 bossLocal = vBossScene - uBossOrigin;
          ${kind === 'throat' ? `
            if (bossLocal.x > uBossThroat.x && bossLocal.x < uBossThroat.y && bossLocal.y < uBossThroat.z) discard;
          ` : `
            vec2 bossRay = normalize(vec2(bossLocal.x, -bossLocal.y) + vec2(0.00001));
            for (int g = 0; g < 2; g++) {
              if (uBossApertures[g].w > 0.5 && dot(bossRay, uBossApertures[g].xy) > uBossApertures[g].z) discard;
            }
          `}`);
    };
    mat.customProgramCacheKey = () => `kiln-boss-route-${kind}`;
    trimCache.set(key, mat);
    trimSources.push({ mat, base });
    return mat;
  }

  const hotCore = coreMaterial(M.tex, { instanced: false, heat: 1.25 });
  M.bossCore = hotCore;
  const glowMat = new THREE.MeshBasicMaterial({
    map: M.tex.glow, color: PAL.heatLo.clone(), transparent: true, opacity: 0.6,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });

  // ---- The Stoker ----
  // Its own titanium twin: the arena lip, the Crucible's ring and The Core's shields keep M.titaniumP.
  const stokerTi = M.titaniumP.clone();
  stokerTi.name = 'stoker-titanium';
  stokerTi.color.setHex(STOKER_TITANIUM.color);
  stokerTi.envMapIntensity = STOKER_TITANIUM.envMapIntensity;
  stokerTi.emissive.copy(PAL.heatLoRest).multiplyScalar(STOKER_TITANIUM.heat);
  const stoker = new THREE.Group();
  {
    const brow = new THREE.Mesh(new RoundedBoxGeometry(460, 46, 30, 3, 6), stokerTi);
    brow.position.set(0, 120, 0);
    const cheekGeo = new RoundedBoxGeometry(46, 230, 30, 3, 6);
    const cl = new THREE.Mesh(cheekGeo, stokerTi);
    const cr = new THREE.Mesh(cheekGeo, stokerTi);
    cl.position.set(-230, 10, 0);
    cr.position.set(230, 10, 0);
    const lining = new THREE.Mesh(new THREE.PlaneGeometry(420, 210), trimMaterial(M.matteP, 'throat'));
    lining.position.set(0, 10, -14);
    const jaw = new THREE.Mesh(new RoundedBoxGeometry(400, 30, 26, 3, 6), M.darkMetalP);
    jaw.position.set(0, -100, 0);
    const port = new THREE.Mesh(new THREE.PlaneGeometry(160, 160), glowMat);
    port.position.set(0, 40, -10);
    jaw.visible = false; // a whole-width moving bar suggests an opening the per-cell physics lacks
    stoker.add(brow, cl, cr, lining, jaw, port);
    stoker.userData = { jaw, port };
  }

  // ---- The Crucible ----
  const crucible = new THREE.Group();
  {
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(48, 3), hotCore);
    const ring = new THREE.Group();
    const plateGeo = new RoundedBoxGeometry(70, 26, 22, 2, 5);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const p = new THREE.Mesh(plateGeo, trimMaterial(M.titaniumP, 'inner'));
      p.position.set(Math.cos(a) * 150, Math.sin(a) * 150, 0);
      p.rotation.z = a + Math.PI / 2;
      ring.add(p);
    }
    const halo = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), glowMat);
    halo.position.z = -20;
    crucible.add(halo, core, ring);
    crucible.userData = { ring, core };
  }

  // ---- The Core ----
  const coreBoss = new THREE.Group();
  {
    const heart = new THREE.Mesh(new THREE.IcosahedronGeometry(70, 3), hotCore);
    const shields = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      const s = new THREE.Mesh(new THREE.TorusGeometry(115, 14, 8, 48, Math.PI * 0.5), trimMaterial(M.titaniumP, 'inner'));
      s.rotation.z = (i / 3) * Math.PI * 2;
      shields.add(s);
    }
    const outer = new THREE.Mesh(new THREE.TorusGeometry(150, 4, 8, 96), M.matteP);
    const halo = new THREE.Mesh(new THREE.PlaneGeometry(340, 340), glowMat);
    halo.position.z = -30;
    coreBoss.add(halo, heart, shields, outer);
    coreBoss.userData = { shields, heart };
  }

  const placeholders = { stoker, crucible, core: coreBoss };
  const models = {};
  // Arrived scenes wait here, in the scene but hidden, until the kit's shader warm-up has built
  // their programs (the 'outer' trim among them); commitModels() then lets pick() show them.
  // Shown on arrival, the first draw compiled them in a live frame (L20 hitch, 131 ms).
  const pending = {};
  for (const k in placeholders) {
    placeholders[k].visible = false;
    root.add(placeholders[k]);
  }
  let current = null;
  let id = '';

  // F's `ember` material: the dim heat behind the weak-point cells, breathing with the boss, always
  // far below the W cells (ARTKIT "Boss meshes")
  const emberMat = new THREE.MeshStandardMaterial({ color: 0x0b0b0c, roughness: 0.8, metalness: 0, envMapIntensity: 0.2 });
  emberMat.emissive.copy(PAL.heatLo);
  emberMat.emissiveIntensity = 0.28;
  // a hidden carrier so the boot shader warm-up compiles it before the glb arrives
  const emberWarm = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), emberMat);
  emberWarm.visible = false;
  root.add(emberWarm);

  /**
   * Stage a loaded glTF scene for a boss id: materials replaced by name, and the `part-<name>`
   * nodes kept for the per-node drive (never turn the whole scene: cradle and frame are static).
   * It stays hidden, the placeholder on screen, until commitModels() after the warm-up.
   */
  function setModel(bossId, gltfScene) {
    const parts = {};
    gltfScene.traverse((o) => {
      if (o.name && o.name.startsWith('part-') && !/_\d+$/.test(o.name)) parts[o.name] = o;
      if (!o.isMesh) return;
      const n = (o.material && o.material.name || '').toLowerCase();
      if (n.includes('titanium')) o.material = bossId === 'stoker' ? stokerTi : M.titaniumP;
      else if (n.includes('matte')) o.material = M.matteP;
      else if (n.includes('ember')) o.material = emberMat;
      else if (n.includes('core')) o.material = hotCore;
      else if (n.includes('metal')) o.material = M.darkMetalP;
      let part = o;
      while (part && !part.name?.startsWith('part-')) part = part.parent;
      const partName = part?.name || o.name;
      const trim = bossTrimKind(bossId, partName, n);
      if (trim) o.material = trimMaterial(o.material, trim);
    });
    // The six live jaw bricks alone define which individual routes are open.
    if (bossId === 'stoker' && parts['part-jaw']) parts['part-jaw'].visible = false;
    gltfScene.userData.parts = parts;
    gltfScene.visible = false;
    root.add(gltfScene);
    pending[bossId] = gltfScene;
  }

  /** After a warm-up that covered every staged scene: swap them in (placeholders stay for misses). */
  function commitModels() {
    let swapped = false;
    for (const k in pending) {
      models[k] = pending[k];
      delete pending[k];
      if (k === id) swapped = true;
    }
    if (swapped) pick();
  }

  function pick() {
    for (const k in placeholders) placeholders[k].visible = false;
    for (const k in models) models[k].visible = false;
    current = models[id] || placeholders[id] || null;
    if (current) current.visible = true;
    // F's meshes are built around the brick plane (rims come forward to z +13); placeholders sit back
    root.position.z = current && current.userData.parts ? 0 : -26;
  }

  /** ARTKIT turning-part drive; Stoker's live jaw cells alone define each opening. */
  function driveModel(parts, B, ang) {
    const ring = parts['part-ring'];
    if (ring) ring.rotation.z = -ang;
    const s1 = parts['part-shell'], s2 = parts['part-shell-s2'], s3 = parts['part-shell-s3'], so = parts['part-outer-shell'];
    if (s1) { s1.visible = B.phase <= 1; s1.rotation.z = -ang; }
    if (s2) { s2.visible = B.phase === 2; s2.rotation.z = -ang; }
    if (s3) { s3.visible = B.phase >= 3; s3.rotation.z = -ang; }
    if (so) { so.visible = B.phase >= 3; so.rotation.z = -((B.data && B.data.angle2) || 0); }
  }

  return {
    setModel,
    commitModels,
    refreshMaps() {
      // Model and texture loads finish in either order. Keep the trimmed twins on the final
      // obsidian/brushed maps before the kit's shader warm-up, with no per-frame polling.
      for (const { mat, base } of trimSources) {
        mat.map = base.map;
        mat.normalMap = base.normalMap;
        if (mat.normalScale && base.normalScale) mat.normalScale.copy(base.normalScale);
        mat.needsUpdate = true;
      }
    },

    setWorld(world) {
      id = world.boss && world.boss.id ? world.boss.id : (world.level.def.boss || '');
      pick();
      root.visible = !!current;
    },

    frame(world, alpha, t, fire) {
      const B = world.boss;
      if (!B || !B.active || !current) {
        root.visible = false;
        if (B && B.id && B.id !== id) { id = B.id; pick(); }
        return;
      }
      if (B.id !== id) { id = B.id; pick(); }
      root.visible = true;
      root.position.x = B.px + (B.x - B.px) * alpha - HW;
      root.position.y = HH - (B.py + (B.y - B.py) * alpha);
      trimOrigin.value[0] = root.position.x;
      trimOrigin.value[1] = root.position.y;
      if (B.id === 'stoker') {
        stokerThroat(world, throat.value);
      } else {
        orbitApertures(world, alpha, 0, innerGaps.value);
        orbitApertures(world, alpha, 1, outerGaps.value);
      }
      const ang = B.pangle + (B.angle - B.pangle) * alpha;
      const open = Math.max(0, Math.min(1, B.open || 0));
      // molten, only the very centre whitening: a big white-hot sphere outshone the ball (ART 8:
      // the ball is always the brightest thing); The Core's heart is the largest, so the coolest
      const big = B.id === 'core', cold = coreProtected(world);
      const spent = 1 - SPENT_HEAT * coreDamageFraction(world);
      hotCore.userData.u.uHeatValue.value = cold ? CORE_COOL_HEAT : ((big ? 0.9 : 0.98) + 0.08 * Math.sin(t * 2.2)) * spent + (big ? 0.12 : 0.15) * fire;
      emberMat.emissiveIntensity = cold ? 0.025 : 0.22 + 0.04 * Math.sin(t * 2.2) + 0.1 * fire + 0.08 * open;
      if (current.userData.parts) {
        driveModel(current.userData.parts, B, ang);
      } else if (current === stoker) {
        glowMat.opacity = cold ? 0.03 : 0.35 + 0.35 * fire + 0.3 * open;
      } else if (current === crucible) {
        crucible.userData.ring.rotation.z = -ang;
        glowMat.opacity = cold ? 0.03 : 0.45 + 0.3 * fire;
      } else if (current === coreBoss) {
        const sh = coreBoss.userData.shields;
        sh.rotation.z = -ang;
        sh.scale.setScalar(1 + open * 0.35);
        glowMat.opacity = cold ? 0.03 : 0.5 + 0.3 * fire + 0.2 * open;
      } else {
        current.rotation.z = -ang;
      }
    },
  };
}
