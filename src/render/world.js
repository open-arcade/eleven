// ELEVEN — 3D world renderer
// Stadium, pitch, procedural players, ball, broadcast cameras and goal effects.
// Pure Three.js, no external assets. Pitch coordinates: x along length (-52.5..52.5),
// z across width (-34..34), y up. Camera sits on the +z touchline side.

import * as THREE from '../../vendor/three.module.js';

/* ------------------------------------------------------------------ */
/* constants                                                           */
/* ------------------------------------------------------------------ */

const PITCH = {
  length: 105, width: 68, halfL: 52.5, halfW: 34,
  goalW: 7.32, goalH: 2.44, boxL: 16.5, boxW: 40.32,
  sixL: 5.5, sixW: 18.32, penSpot: 11, circleR: 9.15,
};

const BALL_R = 0.13;
const D2R = Math.PI / 180;

const SKINS = ['#f1c9a5', '#e0ac84', '#c88a62', '#a76a45', '#7d4f33', '#5c3a26', '#f6d6b8'];
const HAIRS = ['#1b1410', '#2a1a12', '#3d2a1a', '#0e0e10', '#6b4a2a', '#c9a15c', '#111111'];

const CROWD_COLORS = [
  0x8f3b3b, 0x8e919a, 0x3a5a8e, 0x9c8340, 0x33795a, 0x8d5634,
  0x61437f, 0x2a2e36, 0x6b7686, 0x9aa3ad, 0x8a3550, 0x2c5364,
];

/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const damp = (cur, target, lambda, dt) => cur + (target - cur) * (1 - Math.exp(-lambda * dt));

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas2d(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return { c, ctx: c.getContext('2d') };
}

function makeTexture(canvas, { srgb = true, repeat = null, aniso = 1 } = {}) {
  const t = new THREE.CanvasTexture(canvas);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat[0], repeat[1]);
  }
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}

/* ------------------------------------------------------------------ */
/* textures                                                            */
/* ------------------------------------------------------------------ */

function makePitchTexture(aniso) {
  const W = 2048, H = Math.round(W * (PITCH.width / PITCH.length)); // ~1327
  const { c, ctx } = canvas2d(W, H);
  const S = W / PITCH.length;                 // px per metre
  const X = (x) => ((x + PITCH.halfL) / PITCH.length) * W;
  const Z = (z) => ((z + PITCH.halfW) / PITCH.width) * H;
  const rnd = mulberry32(1337);

  // base grass
  ctx.fillStyle = '#1e6b33';
  ctx.fillRect(0, 0, W, H);

  // mowing stripes (bands across the width)
  const bands = 16;
  for (let i = 0; i < bands; i++) {
    const y0 = (i / bands) * H;
    const y1 = ((i + 1) / bands) * H;
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    if (i % 2 === 0) { g.addColorStop(0, '#237a3a'); g.addColorStop(1, '#1f7136'); }
    else { g.addColorStop(0, '#1b6630'); g.addColorStop(1, '#195e2c'); }
    ctx.fillStyle = g;
    ctx.fillRect(0, y0, W, y1 + 1);
  }

  // grass texture noise
  for (let i = 0; i < 16000; i++) {
    const x = rnd() * W, y = rnd() * H;
    const a = 0.02 + rnd() * 0.06;
    ctx.fillStyle = rnd() > 0.5 ? `rgba(255,255,255,${a * 0.5})` : `rgba(0,0,0,${a})`;
    ctx.fillRect(x, y, 1 + rnd() * 2, 1 + rnd() * 1.5);
  }
  // faint wear on the centre and goal areas
  const wear = ctx.createRadialGradient(X(0), Z(0), 10, X(0), Z(0), W * 0.35);
  wear.addColorStop(0, 'rgba(120,110,60,0.10)');
  wear.addColorStop(1, 'rgba(120,110,60,0)');
  ctx.fillStyle = wear;
  ctx.fillRect(0, 0, W, H);

  // markings
  const lw = Math.max(2.4, 0.12 * S);
  ctx.strokeStyle = 'rgba(245,250,245,0.92)';
  ctx.fillStyle = 'rgba(245,250,245,0.92)';
  ctx.lineWidth = lw;

  const stroke = (fn) => { ctx.beginPath(); fn(); ctx.stroke(); };

  // touchlines / goal lines
  stroke(() => ctx.rect(lw / 2, lw / 2, W - lw, H - lw));
  // halfway line
  stroke(() => { ctx.moveTo(X(0), lw / 2); ctx.lineTo(X(0), H - lw / 2); });
  // centre circle + spot
  stroke(() => ctx.arc(X(0), Z(0), PITCH.circleR * S, 0, Math.PI * 2));
  ctx.beginPath(); ctx.arc(X(0), Z(0), lw * 1.1, 0, Math.PI * 2); ctx.fill();

  for (const side of [-1, 1]) {
    const goalX = side * PITCH.halfL;
    const boxX = goalX - side * PITCH.boxL;
    const sixX = goalX - side * PITCH.sixL;
    const spotX = goalX - side * PITCH.penSpot;
    // penalty area
    ctx.beginPath();
    ctx.rect(X(Math.min(goalX, boxX)), Z(-PITCH.boxW / 2), Math.abs(X(boxX) - X(goalX)), PITCH.boxW * S);
    ctx.stroke();
    // six yard box
    ctx.beginPath();
    ctx.rect(X(Math.min(goalX, sixX)), Z(-PITCH.sixW / 2), Math.abs(X(sixX) - X(goalX)), PITCH.sixW * S);
    ctx.stroke();
    // penalty spot
    ctx.beginPath(); ctx.arc(X(spotX), Z(0), lw * 1.1, 0, Math.PI * 2); ctx.fill();
    // penalty arc (only outside the box)
    ctx.save();
    if (side < 0) ctx.beginPath(), ctx.rect(X(boxX), 0, W - X(boxX), H), ctx.clip();
    else ctx.beginPath(), ctx.rect(0, 0, X(boxX), H), ctx.clip();
    ctx.beginPath(); ctx.arc(X(spotX), Z(0), PITCH.circleR * S, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    // corner arcs (quarter circles inside the pitch)
    for (const zs of [-1, 1]) {
      const cx = X(goalX), cy = Z(zs * PITCH.halfW);
      let a0, a1;
      if (side > 0 && zs > 0) { a0 = Math.PI; a1 = Math.PI * 1.5; }
      else if (side > 0 && zs < 0) { a0 = Math.PI * 0.5; a1 = Math.PI; }
      else if (side < 0 && zs > 0) { a0 = Math.PI * 1.5; a1 = Math.PI * 2; }
      else { a0 = 0; a1 = Math.PI * 0.5; }
      ctx.beginPath();
      ctx.arc(cx, cy, 1 * S, a0, a1);
      ctx.stroke();
    }
    // goal line accent inside the goal mouth
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = lw * 0.8;
    ctx.beginPath();
    ctx.moveTo(X(goalX), Z(-PITCH.goalW / 2));
    ctx.lineTo(X(goalX), Z(PITCH.goalW / 2));
    ctx.stroke();
    ctx.restore();
  }

  return makeTexture(c, { aniso, repeat: null });
}

function makeGrassTexture(aniso) {
  const W = 512, H = 512;
  const { c, ctx } = canvas2d(W, H);
  ctx.fillStyle = '#174e27';
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 10; i++) {
    ctx.fillStyle = i % 2 ? 'rgba(35,110,55,0.55)' : 'rgba(20,80,40,0.55)';
    ctx.fillRect(0, (i / 10) * H, W, H / 10);
  }
  const rnd = mulberry32(97);
  for (let i = 0; i < 6000; i++) {
    ctx.fillStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.07)';
    ctx.fillRect(rnd() * W, rnd() * H, 2, 2);
  }
  return makeTexture(c, { aniso, repeat: [10, 7] });
}

function makeBallTexture(aniso) {
  const S = 512;
  const { c, ctx } = canvas2d(S, S);
  ctx.fillStyle = '#f7f7f2';
  ctx.fillRect(0, 0, S, S);
  // classic panel look — pentagons on a white ball
  const pentagon = (cx, cy, r, rot = 0) => {
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = rot + (i / 5) * Math.PI * 2 - Math.PI / 2;
      const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = '#14161a';
    ctx.fill();
  };
  pentagon(S * 0.5, S * 0.5, S * 0.13, 0.2);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 - Math.PI / 2;
    pentagon(S * 0.5 + Math.cos(a) * S * 0.37, S * 0.5 + Math.sin(a) * S * 0.37, S * 0.09, a);
  }
  ctx.strokeStyle = 'rgba(20,22,26,0.35)';
  ctx.lineWidth = 5;
  for (let i = 0; i < 6; i++) {
    ctx.beginPath();
    ctx.arc(S * 0.5, S * 0.5, S * (0.16 + i * 0.07), 0, Math.PI * 2);
    ctx.stroke();
  }
  const t = makeTexture(c, { aniso });
  return t;
}

function makeNetTexture() {
  const S = 256;
  const { c, ctx } = canvas2d(S, S);
  ctx.clearRect(0, 0, S, S);
  ctx.strokeStyle = 'rgba(250,250,250,0.9)';
  ctx.lineWidth = 1.4;
  const n = 16;
  for (let i = 0; i <= n; i++) {
    const p = (i / n) * S;
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, S); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(S, p); ctx.stroke();
  }
  const t = makeTexture(c, { repeat: [4, 1] });
  return t;
}

function makeAdTexture() {
  const W = 2048, H = 128;
  const { c, ctx } = canvas2d(W, H);
  const g = ctx.createLinearGradient(0, 0, W, 0);
  g.addColorStop(0, '#070b14');
  g.addColorStop(0.5, '#0d1526');
  g.addColorStop(1, '#070b14');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#5eead4';
  ctx.fillRect(0, 0, W, 4);
  ctx.fillRect(0, H - 4, W, 4);

  const words = ['ELEVEN', 'PRECISION PLAY', 'ELEVEN', 'THE LEAGUE', 'ONE GAME'];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let x = 40;
  for (let i = 0; i < words.length; i++) {
    ctx.font = `italic 900 ${i % 2 ? 34 : 52}px "Segoe UI", Arial, sans-serif`;
    ctx.fillStyle = i % 2 ? 'rgba(220,240,255,0.55)' : '#eaf6ff';
    ctx.fillText(words[i], x + 170, H / 2 + 4);
    x += 400;
  }
  return makeTexture(c, { repeat: [1, 1] });
}

function makeNumberTexture(number, name) {
  const W = 192, H = 224;
  const { c, ctx } = canvas2d(W, H);
  ctx.clearRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 34px Arial, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  const label = (name || '').toUpperCase().slice(0, 9);
  ctx.fillText(label, W / 2, 34);
  ctx.font = '900 132px Arial, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = 8;
  ctx.fillText(String(number ?? ''), W / 2, 128);
  return makeTexture(c);
}

let BLOB_TEX = null;
function blobTexture() {
  if (!BLOB_TEX) BLOB_TEX = makeBlobTexture();
  return BLOB_TEX;
}

function makeBlobTexture() {
  const S = 128;
  const { c, ctx } = canvas2d(S, S);
  const g = ctx.createRadialGradient(S / 2, S / 2, 2, S / 2, S / 2, S / 2);
  g.addColorStop(0, 'rgba(0,0,0,0.55)');
  g.addColorStop(0.55, 'rgba(0,0,0,0.25)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  return makeTexture(c);
}

function makeSkinMaterialMap() {
  const map = new Map();
  return (color) => {
    if (!map.has(color)) {
      map.set(color, new THREE.MeshStandardMaterial({ color, roughness: 0.82, metalness: 0.02 }));
    }
    return map.get(color);
  };
}

/* ------------------------------------------------------------------ */
/* player rig                                                          */
/* ------------------------------------------------------------------ */

const SHARED = {
  geometries: new Map(),
  materials: new Map(),
};

function geo(key, factory) {
  if (!SHARED.geometries.has(key)) SHARED.geometries.set(key, factory());
  return SHARED.geometries.get(key);
}

function mat(color, opts = {}) {
  const key = color + '|' + JSON.stringify(opts);
  if (!SHARED.materials.has(key)) {
    SHARED.materials.set(key, new THREE.MeshStandardMaterial({
      color, roughness: opts.roughness ?? 0.72, metalness: opts.metalness ?? 0.03,
      emissive: opts.emissive ?? 0x000000, emissiveIntensity: opts.emissiveIntensity ?? 1,
    }));
  }
  return SHARED.materials.get(key);
}

function makePlayerRig(view) {
  const kit = view.kit || {};
  const seed = hashString(view.id || 'x');
  const skin = SKINS[seed % SKINS.length];
  const hair = HAIRS[(seed >>> 3) % HAIRS.length];
  const primary = kit.primary || '#e5e7eb';
  const secondary = kit.secondary || '#0f172a';

  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const skinMat = mat(skin, { roughness: 0.85 });
  const jerseyMat = mat(primary, { roughness: 0.7 });
  const shortsMat = mat(secondary, { roughness: 0.72 });

  const torso = new THREE.Mesh(
    geo('torso', () => new THREE.BoxGeometry(0.44, 0.62, 0.27)),
    jerseyMat
  );
  torso.position.y = 1.27;
  torso.castShadow = true;
  body.add(torso);

  const shoulders = new THREE.Mesh(
    geo('shoulders', () => new THREE.BoxGeometry(0.5, 0.14, 0.28)),
    jerseyMat
  );
  shoulders.position.y = 1.52;
  shoulders.castShadow = true;
  body.add(shoulders);

  const shorts = new THREE.Mesh(
    geo('shorts', () => new THREE.BoxGeometry(0.42, 0.26, 0.29)),
    shortsMat
  );
  shorts.position.y = 0.89;
  shorts.castShadow = true;
  body.add(shorts);

  const neck = new THREE.Mesh(geo('neck', () => new THREE.CylinderGeometry(0.06, 0.07, 0.1, 8)), skinMat);
  neck.position.y = 1.6;
  body.add(neck);

  const head = new THREE.Mesh(geo('head', () => new THREE.SphereGeometry(0.135, 12, 10)), skinMat);
  head.position.y = 1.72;
  head.castShadow = true;
  body.add(head);

  const hairMesh = new THREE.Mesh(
    geo('hair', () => new THREE.SphereGeometry(0.138, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55)),
    mat(hair, { roughness: 0.95 })
  );
  hairMesh.position.y = 1.735;
  body.add(hairMesh);

  // number on the back
  if (kit.number != null) {
    const numTex = makeNumberTexture(kit.number, kit.name || '');
    const numMat = new THREE.MeshBasicMaterial({ map: numTex, transparent: true, depthWrite: false });
    const num = new THREE.Mesh(geo('numplane', () => new THREE.PlaneGeometry(0.3, 0.35)), numMat);
    num.position.set(0, 1.3, -0.142);
    num.rotation.y = Math.PI;
    body.add(num);
    root.userData.numMat = numMat;
    root.userData.numTex = numTex;
  }

  // limbs (forward = +z, so swing about x)
  const makeLeg = (side) => {
    const hip = new THREE.Group();
    hip.position.set(0.11 * side, 0.9, 0);
    body.add(hip);
    const thigh = new THREE.Mesh(geo('thigh', () => new THREE.BoxGeometry(0.16, 0.44, 0.18)), shortsMat);
    thigh.position.y = -0.22;
    thigh.castShadow = true;
    hip.add(thigh);
    const knee = new THREE.Group();
    knee.position.y = -0.44;
    hip.add(knee);
    const shin = new THREE.Mesh(geo('shin', () => new THREE.BoxGeometry(0.14, 0.4, 0.16)), mat(primary, { roughness: 0.8 }));
    shin.position.y = -0.2;
    shin.castShadow = true;
    knee.add(shin);
    const boot = new THREE.Mesh(geo('boot', () => new THREE.BoxGeometry(0.16, 0.1, 0.29)), mat('#111318', { roughness: 0.5 }));
    boot.position.set(0, -0.42, 0.06);
    boot.castShadow = true;
    knee.add(boot);
    return { hip, knee };
  };
  const legL = makeLeg(-1);
  const legR = makeLeg(1);

  const makeArm = (side) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(0.27 * side, 1.48, 0);
    shoulder.rotation.z = 0.08 * side;
    body.add(shoulder);
    const sleeve = new THREE.Mesh(geo('sleeve', () => new THREE.BoxGeometry(0.15, 0.2, 0.17)), jerseyMat);
    sleeve.position.y = -0.09;
    sleeve.castShadow = true;
    shoulder.add(sleeve);
    const arm = new THREE.Mesh(geo('arm', () => new THREE.BoxGeometry(0.12, 0.42, 0.14)), skinMat);
    arm.position.y = -0.4;
    arm.castShadow = true;
    shoulder.add(arm);
    return shoulder;
  };
  const armL = makeArm(-1);
  const armR = makeArm(1);

  // control ring
  const ring = new THREE.Mesh(
    geo('ring', () => new THREE.RingGeometry(0.5, 0.62, 28)),
    new THREE.MeshBasicMaterial({ color: 0x64e6ff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false })
  );
  ring.renderOrder = 2;
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.02;
  ring.visible = false;
  root.add(ring);

  // soft blob shadow (in addition to real shadows, helps on low quality)
  const blob = new THREE.Mesh(
    geo('blob', () => new THREE.PlaneGeometry(1.25, 1.25)),
    new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false, opacity: 0.4 })
  );
  blob.rotation.x = -Math.PI / 2;
  blob.position.y = 0.012;
  root.add(blob);

  const rig = {
    id: view.id,
    group: root,
    body,
    legL, legR, armL, armR,
    ring, blob,
    pose: {
      hipL: 0, hipR: 0, kneeL: 0, kneeR: 0, armL: 0, armR: 0,
      lean: 0, bodyY: 0, bodyTilt: 0, rotZ: 0, rotX: 0,
    },
    phase: Math.random() * Math.PI * 2,
    team: view.team,
    sig: kitSig(view),
    celebrateTime: 0,
  };
  return rig;
}

function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function kitSig(view) {
  const k = view.kit || {};
  return `${view.team}|${k.primary}|${k.secondary}|${k.number}|${k.name}`;
}

function disposeRig(rig) {
  if (rig.group.parent) rig.group.parent.remove(rig.group);
  if (rig.group.userData.numTex) rig.group.userData.numTex.dispose();
  if (rig.group.userData.numMat) rig.group.userData.numMat.dispose();
  if (rig.ring) rig.ring.material.dispose();
  if (rig.blob) rig.blob.material.dispose();
}

/* ------------------------------------------------------------------ */
/* main factory                                                        */
/* ------------------------------------------------------------------ */

export function createWorld(container) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x04070f);
  scene.fog = new THREE.Fog(0x060b16, 130, 340);

  const camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.3, 900);
  camera.position.set(0, 30, 64);

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
    alpha: false,
    stencil: false,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  renderer.domElement.style.touchAction = 'none';
  container.appendChild(renderer.domElement);

  const canvas = renderer.domElement;
  const onLost = (e) => { e.preventDefault(); };
  canvas.addEventListener('webglcontextlost', onLost, false);
  canvas.addEventListener('webglcontextrestored', () => { renderer.resetState(); }, false);

  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const disposables = [];

  /* ---------------- lighting ---------------- */
  const hemi = new THREE.HemisphereLight(0xbfd4ff, 0x0a1a12, 0.75);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff3dd, 2.1);
  sun.position.set(38, 78, 30);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -70;
  sun.shadow.camera.right = 70;
  sun.shadow.camera.top = 70;
  sun.shadow.camera.bottom = -70;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 220;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.02;
  sun.shadow.camera.updateProjectionMatrix();
  scene.add(sun);
  scene.add(sun.target);

  const rim = new THREE.DirectionalLight(0x8fb8ff, 0.85);
  rim.position.set(-50, 40, -45);
  scene.add(rim);

  // warm floodlight wash from the corners
  const floodWarm = new THREE.PointLight(0xffe6b0, 45, 190, 2);
  floodWarm.position.set(60, 34, 44);
  scene.add(floodWarm);
  const floodCool = new THREE.PointLight(0xa9c8ff, 40, 190, 2);
  floodCool.position.set(-60, 34, -44);
  scene.add(floodCool);

  /* ---------------- sky ---------------- */
  const skyGeo = new THREE.SphereGeometry(520, 32, 16);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      top: { value: new THREE.Color(0x030711) },
      mid: { value: new THREE.Color(0x0b1730) },
      bottom: { value: new THREE.Color(0x13233f) },
    },
    vertexShader: `
      varying vec3 vPos;
      void main() {
        vPos = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec3 vPos;
      uniform vec3 top; uniform vec3 mid; uniform vec3 bottom;
      void main() {
        float h = normalize(vPos).y;
        vec3 col = mix(bottom, mid, smoothstep(-0.15, 0.22, h));
        col = mix(col, top, smoothstep(0.2, 0.8, h));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(skyGeo, skyMat);
  scene.add(sky);
  disposables.push(skyGeo, skyMat);

  /* ---------------- pitch ---------------- */
  const pitchTex = makePitchTexture(aniso);
  const pitchMat = new THREE.MeshStandardMaterial({ map: pitchTex, roughness: 0.94, metalness: 0 });
  const pitchGeo = new THREE.PlaneGeometry(PITCH.length, PITCH.width);
  const pitch = new THREE.Mesh(pitchGeo, pitchMat);
  pitch.rotation.x = -Math.PI / 2;
  pitch.receiveShadow = true;
  pitch.position.y = 0;
  scene.add(pitch);
  disposables.push(pitchTex, pitchMat, pitchGeo);

  const apronTex = makeGrassTexture(aniso);
  const apronMat = new THREE.MeshStandardMaterial({ map: apronTex, roughness: 1, metalness: 0 });
  const apronGeo = new THREE.PlaneGeometry(142, 104);
  const apron = new THREE.Mesh(apronGeo, apronMat);
  apron.rotation.x = -Math.PI / 2;
  apron.position.y = -0.02;
  apron.receiveShadow = true;
  scene.add(apron);
  disposables.push(apronTex, apronMat, apronGeo);

  /* ---------------- goals ---------------- */
  const postGeo = new THREE.CylinderGeometry(0.065, 0.065, PITCH.goalH, 10);
  const crossGeo = new THREE.CylinderGeometry(0.065, 0.065, PITCH.goalW, 10);
  const postMat = new THREE.MeshStandardMaterial({ color: 0xf6fbff, roughness: 0.45, metalness: 0.1, emissive: 0x1a2633, emissiveIntensity: 0.6 });
  const netTex = makeNetTexture();
  const netMat = new THREE.MeshBasicMaterial({ map: netTex, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false });
  const netDepth = 1.9;

  for (const side of [-1, 1]) {
    const gx = side * PITCH.halfL;
    const goal = new THREE.Group();

    for (const zs of [-1, 1]) {
      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set(gx, PITCH.goalH / 2, zs * PITCH.goalW / 2);
      post.castShadow = true;
      goal.add(post);
    }
    const bar = new THREE.Mesh(crossGeo, postMat);
    bar.rotation.x = Math.PI / 2;
    bar.position.set(gx, PITCH.goalH, 0);
    bar.castShadow = true;
    goal.add(bar);

    // nets
    const back = new THREE.Mesh(new THREE.PlaneGeometry(PITCH.goalW, PITCH.goalH), netMat);
    back.position.set(gx + side * netDepth, PITCH.goalH / 2, 0);
    back.rotation.y = side * Math.PI / 2;
    goal.add(back);

    for (const zs of [-1, 1]) {
      const sideNet = new THREE.Mesh(new THREE.PlaneGeometry(netDepth, PITCH.goalH), netMat);
      sideNet.position.set(gx + side * netDepth / 2, PITCH.goalH / 2, zs * PITCH.goalW / 2);
      goal.add(sideNet);
    }

    const topNet = new THREE.Mesh(new THREE.PlaneGeometry(PITCH.goalW, netDepth), netMat);
    topNet.rotation.x = -Math.PI / 2;
    topNet.position.set(gx + side * netDepth / 2, PITCH.goalH, 0);
    goal.add(topNet);

    // ground frame
    const frameMat = new THREE.MeshStandardMaterial({ color: 0xdfe9f5, roughness: 0.6 });
    for (const zs of [-1, 1]) {
      const barBottom = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, netDepth, 8), frameMat);
      barBottom.rotation.z = Math.PI / 2;
      barBottom.position.set(gx + side * netDepth / 2, 0.05, zs * PITCH.goalW / 2);
      goal.add(barBottom);
    }
    scene.add(goal);
  }

  /* ---------------- advertising boards ---------------- */
  const adTex = makeAdTexture();
  const adMat = new THREE.MeshStandardMaterial({
    map: adTex, roughness: 0.4, metalness: 0.15, side: THREE.DoubleSide,
    emissive: 0xffffff, emissiveMap: adTex, emissiveIntensity: 0.55,
  });
  const adBoards = [];
  const adSpecs = [
    { pos: [0, 0.62, PITCH.halfW + 7], rot: 0, len: 108 },
    { pos: [0, 0.62, -PITCH.halfW - 7], rot: Math.PI, len: 108 },
    { pos: [PITCH.halfL + 7, 0.62, 0], rot: -Math.PI / 2, len: 64 },
    { pos: [-PITCH.halfL - 7, 0.62, 0], rot: Math.PI / 2, len: 64 },
  ];
  for (const spec of adSpecs) {
    const g = new THREE.PlaneGeometry(spec.len, 1.2);
    const m = adMat.clone();
    const board = new THREE.Mesh(g, m);
    board.position.set(...spec.pos);
    board.rotation.y = spec.rot;
    scene.add(board);
    adBoards.push(m);
    disposables.push(g, m);
  }
  disposables.push(adTex, adMat);

  /* ---------------- stands, crowd, roof ---------------- */
  const concreteMat = new THREE.MeshStandardMaterial({ color: 0x131a25, roughness: 0.9 });
  const seatMat = new THREE.MeshStandardMaterial({ color: 0x1b2433, roughness: 0.8 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x090e17, roughness: 0.95 });
  const crowdGeo = new THREE.BoxGeometry(0.34, 0.4, 0.26);
  const crowdMat = new THREE.MeshLambertMaterial({ color: 0x656b78 });

  const crowdPositions = [];
  const rnd = mulberry32(424242);

  function standSection(side, axis) {
    // axis: 'z' for touchline stands, 'x' for goal-end stands
    const rows = 15;
    const start = axis === 'z' ? 42 : 60;
    const span = axis === 'z' ? 126 : 92;
    const along = axis === 'z' ? 'x' : 'z';
    for (let r = 0; r < rows; r++) {
      const h = 1.1;
      const depth = 1.55;
      const dist = start + r * 1.5;
      const y = 1.05 + r * 1.02;
      const g = axis === 'z'
        ? new THREE.BoxGeometry(span, h, depth)
        : new THREE.BoxGeometry(depth, h, span);
      const step = new THREE.Mesh(g, r % 2 ? concreteMat : seatMat);
      step.receiveShadow = true;
      if (axis === 'z') step.position.set(0, y, side * dist);
      else step.position.set(side * dist, y, 0);
      scene.add(step);
      disposables.push(g);

      // crowd on this row
      const n = Math.floor(span / 1.05);
      for (let i = 0; i < n; i++) {
        if (rnd() < 0.16) continue; // empty seats
        const t = (i / (n - 1) - 0.5) * (span - 2);
        const jitter = (rnd() - 0.5) * 0.45;
        const px = axis === 'z' ? t + jitter : side * (dist - 0.1) + (rnd() - 0.5) * 0.5;
        const pz = axis === 'z' ? side * (dist - 0.1) + (rnd() - 0.5) * 0.5 : t + jitter;
        crowdPositions.push({ x: px, y: y + 0.72 + rnd() * 0.08, z: pz, c: CROWD_COLORS[(rnd() * CROWD_COLORS.length) | 0] });
      }
    }

    // roof
    const roofGeo = axis === 'z'
      ? new THREE.BoxGeometry(span + 20, 0.6, 22)
      : new THREE.BoxGeometry(22, 0.6, span + 20);
    const roof = new THREE.Mesh(roofGeo, roofMat);
    if (axis === 'z') roof.position.set(0, 19, side * (start + 22));
    else roof.position.set(side * (start + 22), 19, 0);
    scene.add(roof);
    disposables.push(roofGeo);
  }

  standSection(1, 'z');
  standSection(-1, 'z');
  standSection(1, 'x');
  standSection(-1, 'x');

  const crowd = new THREE.InstancedMesh(crowdGeo, crowdMat, crowdPositions.length);
  crowd.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  for (let i = 0; i < crowdPositions.length; i++) {
    const p = crowdPositions[i];
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(0, rnd() * Math.PI * 2, 0);
    dummy.scale.setScalar(0.85 + rnd() * 0.4);
    dummy.updateMatrix();
    crowd.setMatrixAt(i, dummy.matrix);
    col.setHex(p.c);
    crowd.setColorAt(i, col);
  }
  crowd.instanceMatrix.needsUpdate = true;
  if (crowd.instanceColor) crowd.instanceColor.needsUpdate = true;
  crowd.frustumCulled = false;
  scene.add(crowd);
  disposables.push(crowdGeo, crowdMat);

  // gentle crowd bob via a shared time uniform
  const crowdUniforms = { uTime: { value: 0 } };
  crowdMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = crowdUniforms.uTime;
    shader.vertexShader = 'uniform float uTime;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
       #ifdef USE_INSTANCING
         float seed = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.53;
         transformed.y += sin(uTime * 1.7 + seed) * 0.035;
       #endif
      `
    );
  };
  crowdMat.customProgramCacheKey = () => 'crowdBob';

  // floodlight pylons
  const pylonMat = new THREE.MeshStandardMaterial({ color: 0x1b2230, roughness: 0.7, metalness: 0.4 });
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xe9f4ff });
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const pylon = new THREE.Group();
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.55, 30, 8), pylonMat);
      mast.position.y = 15;
      pylon.add(mast);
      const headGroup = new THREE.Group();
      headGroup.position.y = 30.4;
      const head = new THREE.Mesh(new THREE.BoxGeometry(7, 2.4, 0.7), pylonMat);
      headGroup.add(head);
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 2; j++) {
          const lamp = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.7), lampMat);
          lamp.position.set(-2.4 + i * 1.6, -0.4 + j * 0.9, 0.37);
          headGroup.add(lamp);
        }
      }
      pylon.add(headGroup);
      pylon.position.set(sx * 72, 0, sz * 44);
      headGroup.rotation.y = Math.atan2(-sx * 72, -sz * 44);
      scene.add(pylon);
      disposables.push(mast.geometry, head.geometry);
    }
  }
  disposables.push(pylonMat, lampMat);

  /* ---------------- ball ---------------- */
  const ballTex = makeBallTexture(aniso);
  const ballGeo = new THREE.SphereGeometry(BALL_R, 18, 14);
  const ballMat = new THREE.MeshStandardMaterial({ map: ballTex, roughness: 0.45, metalness: 0.02 });
  const ball = new THREE.Mesh(ballGeo, ballMat);
  ball.castShadow = true;
  ball.position.set(0, BALL_R, 0);
  scene.add(ball);
  disposables.push(ballTex, ballGeo, ballMat);

  const ballShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(BALL_R * 3.4, BALL_R * 3.4),
    new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false, opacity: 0.55 })
  );
  ballShadow.rotation.x = -Math.PI / 2;
  ballShadow.position.y = 0.014;
  scene.add(ballShadow);

  /* ---------------- goal effects ---------------- */
  const flashLight = new THREE.PointLight(0xbff4ff, 0, 80, 2);
  flashLight.position.set(52, 8, 0);
  scene.add(flashLight);

  const CONF = 220;
  const confGeo = new THREE.PlaneGeometry(0.16, 0.3);
  const confMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.95 });
  const confetti = new THREE.InstancedMesh(confGeo, confMat, CONF);
  confetti.frustumCulled = false;
  confetti.visible = false;
  scene.add(confetti);
  disposables.push(confGeo, confMat);

  const parts = [];
  for (let i = 0; i < CONF; i++) {
    parts.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, rot: 0, vr: 0, life: 0 });
    confetti.setColorAt(i, col.setHex(CROWD_COLORS[i % CROWD_COLORS.length]));
  }
  if (confetti.instanceColor) confetti.instanceColor.needsUpdate = true;

  let confettiTime = 0;
  let flash = 0;

  function confettiBurst(sideSign) {
    const gx = sideSign * PITCH.halfL;
    for (const p of parts) {
      p.active = true;
      p.x = gx + (rnd() - 0.5) * 10;
      p.y = 2 + rnd() * 5;
      p.z = (rnd() - 0.5) * 14;
      p.vx = (rnd() - 0.5) * 6;
      p.vy = 1.5 + rnd() * 4.5;
      p.vz = (rnd() - 0.5) * 6;
      p.rot = rnd() * Math.PI;
      p.vr = (rnd() - 0.5) * 8;
      p.life = 2.4 + rnd() * 2.2;
    }
    confetti.visible = true;
    confettiTime = 0;
  }

  function updateEffects(dt) {
    crowdUniforms.uTime.value += dt;
    if (flash > 0) {
      flash = Math.max(0, flash - dt * 1.4);
      flashLight.intensity = flash * 90;
      for (const m of adBoards) m.emissiveIntensity = 0.55 + flash * 2.2;
    } else {
      flashLight.intensity = 0;
    }
    if (!confetti.visible) return;
    confettiTime += dt;
    let any = false;
    for (let i = 0; i < CONF; i++) {
      const p = parts[i];
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) { p.active = false; dummy.position.set(0, -50, 0); dummy.scale.setScalar(0.001); dummy.updateMatrix(); confetti.setMatrixAt(i, dummy.matrix); continue; }
      any = true;
      p.vy -= 7.5 * dt;
      p.vx *= 1 - 0.8 * dt;
      p.vz *= 1 - 0.8 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (p.y < 0.1) { p.y = 0.1; p.vy = 0; p.vx *= 0.7; p.vz *= 0.7; }
      p.rot += p.vr * dt;
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(p.rot, p.rot * 0.7, p.rot * 0.3);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      confetti.setMatrixAt(i, dummy.matrix);
    }
    confetti.instanceMatrix.needsUpdate = true;
    if (!any && confettiTime > 0.5) confetti.visible = false;
  }

  function clearEffects() {
    confetti.visible = false;
    flash = 0;
    flashLight.intensity = 0;
    for (const m of adBoards) m.emissiveIntensity = 0.55;
    for (const p of parts) p.active = false;
  }

  /* ---------------- players ---------------- */
  const rigs = new Map();
  const viewTmp = { players: [] };

  function syncRoster(players) {
    const seen = new Set();
    for (const p of players) {
      seen.add(p.id);
      let rig = rigs.get(p.id);
      const sig = kitSig(p);
      if (rig && rig.sig !== sig) { disposeRig(rig); rigs.delete(p.id); rig = null; }
      if (!rig) {
        rig = makePlayerRig(p);
        rigs.set(p.id, rig);
        scene.add(rig.group);
      }
    }
    for (const [id, rig] of rigs) {
      if (!seen.has(id)) {
        disposeRig(rig);
        rigs.delete(id);
      }
    }
  }

  function applyPlayerPose(rig, p, dt) {
    const speed = Math.max(0, Math.min(9.2, p.speed || 0));
    const moving = speed > 0.25;
    const kick = clamp(p.kick || 0, 0, 1);
    const tackle = clamp(p.tackle || 0, 0, 1);
    const dive = clamp(p.dive || 0, 0, 1);
    const celeb = clamp(p.celebrate || 0, 0, 1);
    const touch = clamp(p.touch || 0, 0, 1);
    const plant = clamp(p.plant || 0, 0, 1);

    // run cadence
    rig.phase += dt * (1.6 + speed * 1.35);
    const swing = Math.min(0.75, speed * 0.105);
    const s = Math.sin(rig.phase);
    const cs = Math.cos(rig.phase);

    let hipL = moving ? s * swing : Math.sin(rig.phase * 0.5) * 0.02;
    let hipR = moving ? -s * swing : Math.sin(rig.phase * 0.5 + 1) * 0.02;
    let kneeL = Math.max(0, s) * 0.95 * Math.min(1, speed / 4);
    let kneeR = Math.max(0, -s) * 0.95 * Math.min(1, speed / 4);
    let armL = -s * swing * 1.05;
    let armR = s * swing * 1.05;
    let armLift = 0;
    let lean = Math.min(0.22, speed * 0.024);
    let bodyY = Math.abs(cs) * 0.028 * (speed / 6);
    let bodyTilt = 0, rootRotZ = 0, rootRotX = 0, rootY = p.y || 0;

    // The foot that touched the ball lifts and meets it.
    if (touch > 0.02) {
      const sw = Math.sin((1 - touch) * Math.PI);
      if (p.touchFoot) { hipR -= 0.55 * sw; kneeR += 0.45 * sw; }
      else { hipL -= 0.55 * sw; kneeL += 0.45 * sw; }
      bodyTilt += (p.touchFoot ? 1 : -1) * 0.07 * sw;
    }
    // Weight shift into turns, and a small crouch on a planted cut.
    bodyTilt += clamp((p.lateral || 0) * -0.42, -0.22, 0.22);
    bodyTilt += clamp((p.lean || 0) * 1.4, -0.14, 0.14);
    bodyY -= plant * 0.05;

    // kick animation
    if (kick > 0) {
      const prog = 1 - kick;
      const sw = Math.sin(Math.min(1, prog * 1.15) * Math.PI);
      hipR = -1.45 * sw;
      kneeR = 0.4 * sw;
      hipL = 0.22 * sw;
      armL = -0.7 * sw;
      armR = 0.4 * sw;
      lean = 0.16 * sw;
    }

    // sliding tackle
    if (tackle > 0) {
      bodyY -= 0.55 * tackle;
      rootRotX = -0.22 * tackle;
      hipL = -1.25 * tackle;
      hipR = -1.0 * tackle;
      kneeL = 0.25 * tackle;
      kneeR = 0.35 * tackle;
      armL = -1.1 * tackle;
      armR = 0.6 * tackle;
      lean = -0.35 * tackle;
    }

    // goalkeeper dive
    if (dive > 0) {
      const side = (p.ballDx ?? 1) >= 0 ? 1 : -1;
      rootRotZ = -side * 1.15 * dive;
      rootY += 0.75 * dive;
      armL = -2.5 * dive;
      armR = -2.5 * dive;
      hipL = -0.5 * dive;
      hipR = -0.3 * dive;
      kneeL = 0.2;
      kneeR = 0.35;
    }

    // celebration
    if (celeb > 0.02) {
      armL = -2.55 * celeb;
      armR = -2.55 * celeb;
      hipL = -0.15 * celeb;
      hipR = 0.15 * celeb;
      kneeL = 0.2 * celeb;
      kneeR = 0.2 * celeb;
      rootY += Math.abs(Math.sin(rig.celebrateTime * 8)) * 0.22 * celeb;
      rig.celebrateTime += dt;
    } else {
      rig.celebrateTime = 0;
    }

    // airborne (headers / jumps)
    if (p.y && p.y > 0.05) {
      hipL = -0.7;
      hipR = -0.4;
      kneeL = 0.6;
      kneeR = 0.5;
      armL = -1.4;
      armR = -1.4;
    }

    // smooth pose
    const k = 1 - Math.exp(-16 * dt);
    const po = rig.pose;
    po.hipL += (hipL - po.hipL) * k;
    po.hipR += (hipR - po.hipR) * k;
    po.kneeL += (kneeL - po.kneeL) * k;
    po.kneeR += (kneeR - po.kneeR) * k;
    po.armL += (armL - po.armL) * k;
    po.armR += (armR - po.armR) * k;
    po.lean += (lean - po.lean) * k;
    po.bodyTilt += (bodyTilt - po.bodyTilt) * k;
    po.bodyY += (bodyY - po.bodyY) * k;
    po.rotZ += (rootRotZ - po.rotZ) * k;
    po.rotX += (rootRotX - po.rotX) * k;

    rig.legL.hip.rotation.x = po.hipL;
    rig.legR.hip.rotation.x = po.hipR;
    rig.legL.knee.rotation.x = po.kneeL;
    rig.legR.knee.rotation.x = po.kneeR;
    rig.armL.rotation.x = po.armL;
    rig.armR.rotation.x = po.armR;
    rig.armL.rotation.z = 0.08 + Math.abs(po.armL) * 0.05;
    rig.armR.rotation.z = -0.08 - Math.abs(po.armR) * 0.05;

    rig.body.rotation.x = po.lean;
    rig.body.position.y = po.bodyY;
    rig.body.rotation.z = po.bodyTilt;

    rig.group.position.set(p.x || 0, rootY + po.bodyY * 0.4, p.z || 0);
    const facing = Number.isFinite(p.facing) ? p.facing : 0;
    rig.group.rotation.set(po.rotX, Math.PI / 2 - facing, po.rotZ);
    rig.ring.visible = !!p.isControlled;

    // blob shadow fades when airborne
    const air = clamp((p.y || 0) / 2.5, 0, 1);
    rig.blob.material.opacity = 0.4 * (1 - air * 0.8);
    const bs = 1 + (p.y || 0) * 0.25;
    rig.blob.scale.set(bs, bs, 1);
  }

  function updatePlayers(players, dt) {
    for (const p of players) {
      const rig = rigs.get(p.id);
      if (rig) applyPlayerPose(rig, p, dt);
    }
  }

  /* ---------------- camera ---------------- */
  let mode = 'broadcast';
  let hasView = false;
  let lastView = null;
  const camPos = new THREE.Vector3(0, 30, 64);
  const camLook = new THREE.Vector3(0, 0, 0);
  const targetPos = new THREE.Vector3();
  const targetLook = new THREE.Vector3();
  const tmpAxis = new THREE.Vector3(0, 1, 0);
  const tmpQ = new THREE.Quaternion();
  let orbitAngle = 0.4;
  let goalDir = 1;
  let initialised = false;
  let curMode = 'broadcast';

  function desiredCamera(view, dt) {
    const b = view && view.ball ? view.ball : { x: 0, z: 0, vx: 0, vz: 0 };
    const vx = b.vx || 0;
    const vz = b.vz || 0;

    if (mode === 'menu' || mode === 'orbit') {
      if (mode === 'menu') orbitAngle += dt * 0.045;
      else orbitAngle += dt * 0.11;
      const r = mode === 'menu' ? 76 : 68;
      targetPos.set(Math.cos(orbitAngle) * r, 24 + Math.sin(orbitAngle * 0.7) * 4, Math.sin(orbitAngle) * r);
      targetLook.set(0, 3, 0);
      return;
    }

    if (mode === 'goal') {
      const gx = goalDir * PITCH.halfL;
      targetPos.set(gx - goalDir * 15, 7.5, 13);
      targetLook.set(gx - goalDir * 2, 1.6, 0);
      return;
    }

    if (mode === 'follow') {
      targetPos.set(b.x - (vx > 0 ? 8 : -8), 13, 30);
      targetLook.set(b.x + vx * 0.25, 1.2 + (b.y || 0) * 0.5, b.z * 0.5);
      return;
    }

    // broadcast: elevated on the +z touchline, tracking the ball along the length.
    // Closer than before so touches, dribbles and tackles read clearly, while
    // the whole far side and both boxes stay in view.
    const px = clamp(b.x * 0.86, -36, 36);
    const pz = 37 + clamp(b.z, -12, 12) * 0.16;
    targetPos.set(px, 16.2, pz);
    targetLook.set(
      clamp(b.x + vx * 0.32, -50, 50),
      1.0 + (b.y || 0) * 0.2,
      clamp(b.z + vz * 0.22, -28, 28)
    );
  }

  function updateCamera(dt, view) {
    desiredCamera(view, dt);
    if (!initialised) {
      camPos.copy(targetPos);
      camLook.copy(targetLook);
      initialised = true;
    }
    const posLambda = mode === 'goal' ? 2.4 : 5.5;
    const lookLambda = mode === 'goal' ? 3.0 : 7.5;
    camPos.x = damp(camPos.x, targetPos.x, posLambda, dt);
    camPos.y = damp(camPos.y, targetPos.y, posLambda, dt);
    camPos.z = damp(camPos.z, targetPos.z, posLambda, dt);
    camLook.x = damp(camLook.x, targetLook.x, lookLambda, dt);
    camLook.y = damp(camLook.y, targetLook.y, lookLambda, dt);
    camLook.z = damp(camLook.z, targetLook.z, lookLambda, dt);

    camera.position.copy(camPos);
    camera.lookAt(camLook);
    curMode = mode;
  }

  /* ---------------- view feed ---------------- */
  function setView(view, dt) {
    if (!view) return;
    lastView = view;
    hasView = true;
    const delta = clamp(dt || 1 / 60, 0, 0.06);

    if (Array.isArray(view.players)) {
      syncRoster(view.players);
      updatePlayers(view.players, delta);
    }

    if (view.ball) {
      const b = view.ball;
      ball.position.set(b.x || 0, Math.max(BALL_R, b.y || 0) , b.z || 0);
      // Visual rolling follows the ball's real horizontal velocity.
      ball.rotation.z -= (b.vx || 0) * (delta || 0) * 2.1;
      ball.rotation.x += (b.vz || 0) * (delta || 0) * 2.1;
      ballShadow.position.set(b.x || 0, 0.014, b.z || 0);
      const air = clamp((b.y || 0) / 3, 0, 1);
      ballShadow.material.opacity = 0.55 * (1 - air * 0.85);
      const bs = 1 + (b.y || 0) * 0.4;
      ballShadow.scale.set(bs, bs, 1);
      const speed = Math.hypot(b.vx || 0, b.vz || 0);
      if (speed > 0.2) {
        tmpAxis.set(b.vz || 0, 0, -(b.vx || 0));
        if (tmpAxis.lengthSq() < 1e-6) tmpAxis.set(1, 0, 0); else tmpAxis.normalize();
        tmpQ.setFromAxisAngle(tmpAxis, (speed * delta) / BALL_R);
        ball.quaternion.premultiply(tmpQ);
      }
    }

    if (view.phase === 'menu') {
      // ambient menu camera
    }
  }

  /* ---------------- public API ---------------- */
  function resize(w, h) {
    const width = Math.max(1, w | 0), height = Math.max(1, h | 0);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.fov = camera.aspect < 0.9 ? 54 : camera.aspect < 1.3 ? 47 : 42;
    camera.updateProjectionMatrix();
    camera.updateProjectionMatrix();
  }

  function render(dt) {
    const delta = clamp(dt || 1 / 60, 0, 0.06);
    updateEffects(delta);
    updateCamera(delta, lastView);
    renderer.render(scene, camera);
  }

  function setCameraMode(next) {
    if (!next || next === mode) return;
    mode = next;
  }

  function goalFx(teamIndex) {
    goalDir = teamIndex === 1 ? -1 : 1;
    flash = 1;
    flashLight.position.set(goalDir * PITCH.halfL, 8, 0);
    setCameraMode('goal');
    confettiBurst(goalDir);
  }

  function kickoffFx() {
    clearEffects();
    setCameraMode('broadcast');
  }

  function resetFx() {
    clearEffects();
  }

  function dispose() {
    for (const [, rig] of rigs) disposeRig(rig);
    rigs.clear();
    canvas.removeEventListener('webglcontextlost', onLost);
    for (const d of disposables) {
      if (d && typeof d.dispose === 'function') d.dispose();
    }
    // Shared rig geometry/material caches stay alive for any later world instance.
    ballShadow.material.dispose();
    ballShadow.geometry.dispose();
    renderer.dispose();
    if (canvas.parentElement) canvas.parentElement.removeChild(canvas);
  }

  // initial size
  resize(container.clientWidth || 960, container.clientHeight || 540);

  return {
    scene,
    camera,
    renderer,
    resize,
    setCameraMode,
    render,
    setView,
    kickoffFx,
    goalFx,
    resetFx,
    dispose,
  };
}
