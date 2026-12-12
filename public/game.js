import * as THREE from 'three';
import { io } from '/socket.io/socket.io.esm.min.js';

// Name labels are drawn on canvases, so wait (briefly) for the UI font.
await Promise.race([document.fonts.load('500 44px "Space Grotesk"'), new Promise(r => setTimeout(r, 1500))]);

const socket = io();
const $ = id => document.getElementById(id);
const PLAYER_R = 0.6, GUN_Y = 1.0, SCALE = 1.3, GUN_H = GUN_Y * SCALE, SECTORS = 16, THICK = 2.2;
const ACCENT = '#ff7a3d';

let myId = null, roomCode = null, radii = [18, 14.5, 11, 8, 5.5], state = null, lastPhase = null, needSync = false;
let phaseTotal = 1, phaseEndAt = 0, shrinkEndAt = 0;
const me = { x: 0, z: 0, a: 0 };

// ---------- Renderer ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();

// ---------- Golden-hour sky ----------
const SUN = new THREE.Vector3(-0.55, 0.3, -0.78).normalize();
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false,
  uniforms: { sunDir: { value: SUN } },
  vertexShader: `varying vec3 vDir;
    void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `varying vec3 vDir; uniform vec3 sunDir;
    void main() {
      float y = vDir.y;
      vec3 zenith = vec3(0.10, 0.15, 0.32), horizon = vec3(1.0, 0.64, 0.38), below = vec3(0.84, 0.69, 0.66);
      vec3 col = y > 0.0 ? mix(horizon, zenith, pow(y, 0.5)) : mix(horizon, below, pow(-y, 0.5));
      float s = max(dot(vDir, sunDir), 0.0);
      col += vec3(1.0, 0.72, 0.42) * pow(s, 6.0) * 0.5 + vec3(1.0, 0.92, 0.8) * pow(s, 600.0) * 2.0;
      gl_FragColor = vec4(col, 1.0);
    }`,
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(450, 32, 16), skyMat);
scene.add(sky);
{ // Warm reflections for brass and visors, taken from the sky itself
  const pm = new THREE.PMREMGenerator(renderer), envScene = new THREE.Scene();
  envScene.add(new THREE.Mesh(sky.geometry, skyMat));
  scene.environment = pm.fromScene(envScene, 0.04, 0.1, 1000).texture;
  scene.environmentIntensity = 0.55;
}
scene.fog = new THREE.Fog('#d6ada2', 70, 240);

scene.add(new THREE.HemisphereLight('#a9bce8', '#b97a52', 0.7));
const sunLight = new THREE.DirectionalLight('#ffd3a3', 3.2);
sunLight.position.set(-20, 34, -16);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
sunLight.shadow.bias = -0.0004;
sunLight.shadow.normalBias = 0.03;
Object.assign(sunLight.shadow.camera, { left: -24, right: 24, top: 24, bottom: -24, near: 1, far: 110 });
scene.add(sunLight);

// ---------- Cloud sea (one instanced mesh) ----------
const CLOUDS = 70, PUFFS = 7, cloudData = [];
const cloudMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 14, 10), new THREE.MeshLambertMaterial({ color: '#fff3e6', emissive: '#ecc7bb', emissiveIntensity: 0.45 }), CLOUDS * PUFFS);
for (let c = 0; c < CLOUDS; c++) {
  const r = 30 + Math.random() * 150, t = Math.random() * Math.PI * 2, speed = 0.6 + Math.random() * 0.8;
  const cx = Math.cos(t) * r, cy = -16 - Math.random() * 36, cz = Math.sin(t) * r;
  for (let j = 0; j < PUFFS; j++) {
    const s = 2.5 + Math.random() * 4;
    cloudData.push({ x: cx + (Math.random() - 0.5) * 12, y: cy + Math.random() * 2, z: cz + (Math.random() - 0.5) * 7, sx: s * 1.5, sy: s * 0.7, sz: s, speed });
  }
}
cloudMesh.frustumCulled = false;
scene.add(cloudMesh);
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _s = new THREE.Vector3();
function updateClouds(t) {
  cloudData.forEach((d, i) => {
    const x = (((d.x + t * d.speed + 190) % 380) + 380) % 380 - 190;
    cloudMesh.setMatrixAt(i, _m.compose(_v.set(x, d.y, d.z), _q, _s.set(d.sx, d.sy, d.sz)));
  });
  cloudMesh.instanceMatrix.needsUpdate = true;
}

// ---------- Camera ----------
const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
const camGoal = new THREE.Vector3();
function applyView() {
  const w = innerWidth, h = innerHeight;
  camera.aspect = w / h;
  // Menu: arena sits right of the card. Waiting room: nudge it left of the side panel.
  if (w > 900 && !myId) camera.setViewOffset(w, h, -w * 0.18, 0, w, h);
  else if (w > 900 && state?.phase === 'lobby') camera.setViewOffset(w, h, w * 0.08, 0, w, h);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
}
addEventListener('resize', applyView); applyView();
camera.position.set(0, 40, 40);

// ---------- Materials ----------
function stoneTexture() {
  const S = 256, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#cdb99b'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 9000; i++) {
    const s = 1 + Math.random() * 3;
    g.fillStyle = Math.random() > 0.5 ? `rgba(255,248,235,${Math.random() * 0.08})` : `rgba(60,40,20,${Math.random() * 0.09})`;
    g.fillRect(Math.random() * S, Math.random() * S, s, s);
  }
  g.strokeStyle = 'rgba(70,48,28,0.12)';
  for (let i = 0; i < 12; i++) {
    const pts = [[Math.random() * S, Math.random() * S]];
    for (let k = 0; k < 6; k++) pts.push([pts[k][0] + (Math.random() - 0.5) * 60, pts[k][1] + (Math.random() - 0.5) * 60]);
    g.lineWidth = 0.5 + Math.random();
    for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) { // draw 9x so the texture tiles seamlessly
      g.beginPath(); pts.forEach(([x, y], k) => (k ? g.lineTo : g.moveTo).call(g, x + ox, y + oy)); g.stroke();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(0.1, 0.1);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
const stone = stoneTexture();
const sideMat = new THREE.MeshStandardMaterial({ map: stone, color: '#8f7a66', roughness: 1 });
const brassMat = new THREE.MeshStandardMaterial({ color: '#d9a856', metalness: 0.9, roughness: 0.3 });

const glowTex = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
})();

// ---------- Arena: concentric bands of stone sectors, each band edged with a brass inlay ----------
const ringGroup = new THREE.Group(); scene.add(ringGroup);
let bands = [], bandMats = [], bandDropped = [];
const falling = [];

function sector(r0, r1, t0, t1) {
  const s = new THREE.Shape();
  s.absarc(0, 0, r1, t0, t1, false);
  if (r0 > 0) s.absarc(0, 0, r0, t1, t0, true); else s.lineTo(0, 0);
  return s;
}
function slab(shape, depth, cx, cz, lift, bevel) {
  const g = new THREE.ExtrudeGeometry(shape, { depth, curveSegments: 8, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1 });
  g.rotateX(Math.PI / 2); // shape (x,y) -> world (x,z); top face at y=0, slab hangs below
  g.translate(-cx, lift, -cz); // pivot at the piece centre so it tumbles when it falls
  return g;
}

function buildRing() {
  for (const f of falling) scene.remove(f.mesh);
  falling.length = 0;
  ringGroup.clear();
  bands = []; bandMats = []; bandDropped = [];
  radii.forEach((rOut, i) => {
    const rIn = radii[i + 1] ?? 0;
    const top = new THREE.MeshStandardMaterial({ map: stone, color: i % 2 ? '#ece2d2' : '#ffffff', roughness: 0.85, emissive: '#ff5a1f', emissiveIntensity: 0 });
    bandMats.push(top);
    const pieces = [];
    for (let s = 0; s < SECTORS; s++) {
      const t0 = (s / SECTORS) * Math.PI * 2, t1 = ((s + 1) / SECTORS) * Math.PI * 2;
      const tm = (t0 + t1) / 2, rm = rIn > 0 ? (rIn + rOut) / 2 : rOut * 0.6;
      const cx = Math.cos(tm) * rm, cz = Math.sin(tm) * rm;
      const mesh = new THREE.Mesh(slab(sector(rIn > 0 ? rIn + 0.1 : 0, rOut - 0.1, t0 + 0.004, t1 - 0.004), THICK, cx, cz, 0, 0.04), [top, sideMat]);
      mesh.position.set(cx, 0, cz);
      mesh.castShadow = mesh.receiveShadow = true;
      const rim = new THREE.Mesh(slab(sector(rOut - 0.42, rOut - 0.18, t0 + 0.01, t1 - 0.01), 0.05, cx, cz, 0.09, 0), brassMat);
      rim.receiveShadow = true;
      mesh.add(rim);
      ringGroup.add(mesh); pieces.push(mesh);
    }
    bands.push(pieces); bandDropped.push(false);
  });
}
buildRing();

function dropBand(i, animate) {
  if (bandDropped[i] || !bands[i]) return;
  bandDropped[i] = true;
  for (const mesh of bands[i]) {
    if (!animate) { ringGroup.remove(mesh); continue; }
    const out = mesh.position.clone().setY(0).normalize();
    falling.push({
      mesh, t: 0, delay: Math.random() * 0.35,
      vel: new THREE.Vector3(out.x * 2, 0, out.z * 2),
      spin: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(2.5),
    });
  }
}

// ---------- Avatars ----------
const avatars = new Map();
const helmetMat = new THREE.MeshStandardMaterial({ color: '#ece6dc', roughness: 0.35 });
const visorMat = new THREE.MeshStandardMaterial({ color: '#141822', metalness: 0.7, roughness: 0.12 });
const gearMat = new THREE.MeshStandardMaterial({ color: '#2a2e38', metalness: 0.6, roughness: 0.4 });

function label(name, color) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 128;
  const g = c.getContext('2d');
  g.font = '500 44px "Space Grotesk", system-ui, sans-serif';
  const w = Math.min(480, g.measureText(name).width + 84), x0 = (512 - w) / 2;
  g.fillStyle = 'rgba(11,13,20,0.8)'; g.beginPath(); g.roundRect(x0, 24, w, 80, 40); g.fill();
  g.fillStyle = color; g.beginPath(); g.arc(x0 + 40, 64, 11, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#eef0f5'; g.textBaseline = 'middle'; g.fillText(name, x0 + 62, 66);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sp.scale.set(3.4, 0.85, 1); sp.position.y = 2.5; sp.renderOrder = 10;
  return sp;
}

function makeAvatar(p) {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: p.color, roughness: 0.5, emissive: '#ffffff', emissiveIntensity: 0 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.4, 0.62, 6, 16), bodyMat);
  body.position.y = 0.78;
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.32, 24, 16), helmetMat);
  helmet.position.y = 1.55;
  // Visor band on the front (+x) of the helmet
  const visor = new THREE.Mesh(new THREE.SphereGeometry(0.335, 24, 12, Math.PI - 0.95, 1.9, Math.PI / 2 - 0.32, 0.5), visorMat);
  visor.position.y = 1.55;
  const pack = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.46, 0.42), gearMat);
  pack.position.set(-0.42, 0.95, 0);
  const gun = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.15, 0.15), gearMat);
  gun.position.set(0.55, GUN_Y, 0);
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.3, 12).rotateZ(Math.PI / 2), gearMat);
  barrel.position.set(0.98, GUN_Y, 0);
  const emitter = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.06, 16).rotateZ(Math.PI / 2), new THREE.MeshBasicMaterial({ color: p.color }));
  emitter.position.set(0.86, GUN_Y, 0);
  for (const m of [body, helmet, visor, pack, gun, barrel]) m.castShadow = true;
  g.add(body, helmet, visor, pack, gun, barrel, emitter, label(p.name, p.color));
  const hat = makeHat(p.hat, p.color);
  if (hat) g.add(hat);
  g.scale.setScalar(SCALE);
  g.visible = false;
  scene.add(g);
  const av = { g, bodyMat, x: 0, z: 0, a: 0, dying: 0, cause: null, wasAlive: p.alive, color: p.color, hat: p.hat };
  if (p.id === myId) {
    // You-are-here ring and a dashed aim line, both in the accent
    const mark = new THREE.Mesh(new THREE.RingGeometry(0.74, 0.86, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.9 }));
    mark.position.y = 0.12;
    g.add(mark);
    const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(1.2, GUN_Y, 0), new THREE.Vector3(45, GUN_Y, 0)]);
    av.aim = new THREE.Line(geo, new THREE.LineDashedMaterial({ color: ACCENT, dashSize: 0.5, gapSize: 0.35, transparent: true, opacity: 0.75 }));
    av.aim.computeLineDistances();
    g.add(av.aim);
  }
  avatars.set(p.id, av);
  return av;
}

// Hats sit on top of the helmet (helmet top is y = 1.87 before the avatar scale).
const goldMat = new THREE.MeshStandardMaterial({ color: '#e2b35c', metalness: 0.9, roughness: 0.28 });
function makeHat(kind, color) {
  const g = new THREE.Group(), tint = new THREE.MeshStandardMaterial({ color, roughness: 0.5 });
  const add = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; g.add(m); return m; };
  if (kind === 'cap') {
    add(new THREE.SphereGeometry(0.34, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), tint, 0, 1.6, 0);
    add(new THREE.BoxGeometry(0.3, 0.03, 0.42), tint, 0.32, 1.62, 0);
  } else if (kind === 'crown') {
    add(new THREE.CylinderGeometry(0.24, 0.24, 0.14, 24, 1, true), goldMat, 0, 1.92, 0).material.side = THREE.DoubleSide;
    for (let i = 0; i < 6; i++) { const t = (i / 6) * Math.PI * 2; add(new THREE.ConeGeometry(0.05, 0.13, 8), goldMat, Math.cos(t) * 0.24, 2.05, Math.sin(t) * 0.24); }
  } else if (kind === 'party') {
    add(new THREE.ConeGeometry(0.17, 0.46, 20), tint, 0, 2.08, 0).rotation.z = 0.15;
    add(new THREE.SphereGeometry(0.06, 12, 8), helmetMat, -0.035, 2.32, 0);
  } else if (kind === 'halo') {
    add(new THREE.TorusGeometry(0.24, 0.035, 10, 32), new THREE.MeshBasicMaterial({ color: '#ffe2a8' }), 0, 2.15, 0).rotation.x = Math.PI / 2;
  } else if (kind === 'antenna') {
    add(new THREE.CylinderGeometry(0.015, 0.015, 0.42, 8), gearMat, 0, 2.06, 0);
    add(new THREE.SphereGeometry(0.065, 16, 12), new THREE.MeshBasicMaterial({ color }), 0, 2.29, 0);
  } else return null;
  return g;
}

// ---------- Emotes ----------
const EMOTES = ['👋', '😂', '😎', '😮', '😡', '👍'];
const emoteTex = EMOTES.map(e => {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(11,13,20,0.85)'; g.beginPath(); g.roundRect(8, 8, 112, 104, 28); g.fill();
  g.beginPath(); g.moveTo(52, 110); g.lineTo(64, 124); g.lineTo(76, 110); g.fill(); // speech tail
  g.font = '64px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(e, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
});
function showEmote(id, i) {
  const av = avatars.get(id);
  if (!av || !emoteTex[i]) return;
  if (av.emote) av.g.remove(av.emote.sp);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: emoteTex[i], depthTest: false, transparent: true }));
  sp.position.y = 4.3; sp.renderOrder = 11; // above the name tag
  av.g.add(sp);
  av.emote = { sp, t: performance.now() };
}

// ---------- Footstep ripples ----------
const ripples = [], rippleGeo = new THREE.RingGeometry(0.5, 0.62, 40).rotateX(-Math.PI / 2);
function addRipple(x, z) {
  if (ripples.length > 60) return;
  const m = new THREE.Mesh(rippleGeo, new THREE.MeshBasicMaterial({ color: '#fff3e6', transparent: true, opacity: 0.7, depthWrite: false }));
  m.position.set(x, 0.14, z);
  scene.add(m); ripples.push({ m, t: 0 });
}

function killAvatar(id, cause) {
  const av = avatars.get(id);
  if (!av || av.dying) return;
  av.dying = performance.now(); av.cause = cause; av.vy = 0;
  if (cause === 'laser') sparks(av.g.position.x, GUN_H, av.g.position.z, ACCENT, 36, 8);
}

// ---------- Lasers and sparks ----------
const lasers = [], bursts = [];
const additive = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false });

function fireLaser(s) {
  const L = 60, g = new THREE.Group();
  const beam = (r, mat) => {
    const geo = new THREE.CylinderGeometry(r, r, L, 10, 1, true);
    geo.rotateZ(-Math.PI / 2); geo.translate(L / 2, 0, 0);
    return new THREE.Mesh(geo, mat);
  };
  g.add(beam(0.42, additive(s.color, 0.12)), beam(0.16, additive(s.color, 0.6)), beam(0.05, additive('#ffffff', 1)));
  const flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: s.color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  flash.scale.setScalar(2.4);
  g.add(flash);
  g.position.set(s.x + Math.cos(s.a) * 1.45, GUN_H, s.z + Math.sin(s.a) * 1.45);
  g.rotation.y = -s.a;
  const w = (state?.settings?.beam ?? 0.6) / 0.6; // thicker beams for the Wide setting
  g.scale.set(1, w, w); g.userData.w = w;
  g.children.forEach(m => { m.userData.op = m.material.opacity; });
  scene.add(g);
  lasers.push({ g, flash, t: 0 });
}

function sparks(x, y, z, color, n, speed) {
  const pos = new Float32Array(n * 3), vel = [];
  for (let i = 0; i < n; i++) {
    pos.set([x, y, z], i * 3);
    vel.push(new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5).normalize().multiplyScalar(speed * (0.4 + Math.random() * 0.6)));
  }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const pts = new THREE.Points(geo, new THREE.PointsMaterial({ map: glowTex, color, size: 0.5, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  scene.add(pts);
  bursts.push({ pts, vel, t: 0 });
}

// ---------- Sound ----------
let actx;
function sfx(type, vol = 0.3) {
  actx ??= new AudioContext();
  const t = actx.currentTime, o = actx.createOscillator(), gain = actx.createGain();
  if (type === 'zap') { o.type = 'sawtooth'; o.frequency.setValueAtTime(1400, t); o.frequency.exponentialRampToValueAtTime(70, t + 0.5); }
  else { o.type = 'triangle'; o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(30, t + 1.2); }
  gain.gain.setValueAtTime(vol, t); gain.gain.exponentialRampToValueAtTime(0.001, t + 1.2);
  o.connect(gain).connect(actx.destination); o.start(t); o.stop(t + 1.3);
}

// ---------- Music (synthesized live, no audio files) ----------
// calm: menu + waiting room groove. tense: during a round, below the laser sounds.
// div = steps per beat; a chord lasts 2 bars.
const hz = m => 440 * 2 ** ((m - 69) / 12); // MIDI note -> frequency
const TRACKS = {
  calm: { bpm: 96, div: 4, level: 1.6, chords: [[65, 69, 72, 76], [64, 67, 71, 74], [62, 65, 69, 72], [60, 64, 67, 71]] },
  tense: { bpm: 116, div: 2, level: 0.8, chords: [[50, 53, 57], [46, 50, 53], [43, 46, 50], [45, 49, 52]] },
};
const music = { on: localStorage.getItem('bf-music') !== 'off', want: 'calm', track: null, gain: null, step: 0, next: 0, noise: null };

function voice(type, freq, t, dur, peak, attack, out, cutoff = 20000, detune = 0) {
  const ctx = actx, o = ctx.createOscillator(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  o.type = type; o.frequency.value = freq; o.detune.value = detune;
  f.type = 'lowpass'; f.frequency.value = cutoff;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(f).connect(g).connect(out); o.start(t); o.stop(t + dur + 0.05);
}
// Noise burst: hats (highpass) and claps (bandpass)
function tick(t, peak, out, freq = 7000, type = 'highpass', dur = 0.05) {
  const ctx = actx, src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  src.buffer = music.noise; f.type = type; f.frequency.value = freq;
  g.gain.setValueAtTime(peak, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(out); src.start(t); src.stop(t + dur + 0.01);
}
function kick(t, peak, out) {
  const o = actx.createOscillator(), g = actx.createGain();
  o.frequency.setValueAtTime(130, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.18);
  g.gain.setValueAtTime(peak, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
  o.connect(g).connect(out); o.start(t); o.stop(t + 0.35);
}

function playStep(name, step, t, sd, out) {
  const tr = TRACKS[name], per = tr.div * 8; // steps per chord (2 bars)
  const chord = tr.chords[Math.floor(step / per) % tr.chords.length], s = step % 16, bar = Math.floor(step / 16);
  if (name === 'calm') {
    // Laid-back groove in sixteenths: kick, clap, offbeat hats, bouncy bass, syncopated stabs, a bell motif.
    if (s === 0 || s === 8 || (s === 10 && bar % 2)) kick(t, 0.55, out);
    if (s === 4 || s === 12) tick(t, 0.16, out, 1600, 'bandpass', 0.14);
    if (s % 4 === 2) tick(t, 0.09, out); else if (s % 2) tick(t, 0.03, out);
    const bass = { 0: 0, 3: 0, 6: 12, 10: 0, 12: 7, 14: 12 }[s];
    if (bass !== undefined) voice('square', hz(chord[0] - 24 + bass), t, sd * 1.8, 0.16, 0.005, out, 520);
    if (s === 2 || s === 7 || s === 11) for (const n of chord) voice('square', hz(n), t, sd * 1.5, 0.03, 0.005, out, 1800);
    if (s === 0) for (const n of chord) voice('sine', hz(n - 12), t, sd * 16, 0.035, 0.4, out); // soft bed
    const bell = [[0, 2], [6, 3], [12, 1]].find(([at]) => at === s);
    if (bell && bar % 2 === 1) voice('sine', hz(chord[bell[1]] + 12), t, 1.1, 0.09, 0.005, out);
  } else {
    if (s === 0) for (const n of chord) voice('triangle', hz(n), t, sd * 16 + 1, 0.1, 1, out, 600);
    voice('sawtooth', hz(chord[0] - 12), t, sd * 0.9, s % 4 === 0 ? 0.3 : 0.16, 0.01, out, 380);
    tick(t, s % 2 ? 0.08 : 0.04, out);
  }
}

function setTrack(name) {
  music.want = name;
  if (!actx || !music.on || music.track === name) return;
  const now = actx.currentTime;
  if (music.gain) { const old = music.gain; old.gain.setTargetAtTime(0, now, 0.4); setTimeout(() => old.disconnect(), 3000); }
  music.gain = actx.createGain();
  music.gain.gain.value = 0;
  music.gain.gain.setTargetAtTime(TRACKS[name].level, now, 0.6);
  if (!music.bus) { // compressor lets the music sit louder without clipping
    music.bus = actx.createDynamicsCompressor();
    music.bus.threshold.value = -20; music.bus.ratio.value = 8; music.bus.knee.value = 6;
    music.bus.connect(actx.destination);
  }
  music.gain.connect(music.bus);
  music.track = name; music.step = 0; music.next = now + 0.1;
}
function stopMusic() {
  if (music.gain) music.gain.gain.setTargetAtTime(0, actx.currentTime, 0.3);
  music.track = null; music.gain = null;
}

// Look-ahead scheduler: queue the next ~250ms of notes on the audio clock.
setInterval(() => {
  if (!music.track) return;
  const tr = TRACKS[music.track], sd = 60 / tr.bpm / tr.div; // one step = 1/div of a beat
  if (music.next < actx.currentTime - 0.1) music.next = actx.currentTime + 0.05; // tab was in background: skip, don't burst
  while (music.next < actx.currentTime + 0.25) {
    playStep(music.track, music.step++, music.next, sd, music.gain);
    music.next += sd;
  }
}, 60);

// Browsers only allow sound after a click or key press.
function unlockAudio() {
  actx ??= new AudioContext();
  actx.resume();
  if (!music.noise) {
    music.noise = actx.createBuffer(1, actx.sampleRate, actx.sampleRate);
    const d = music.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  setTrack(music.want);
}
addEventListener('pointerdown', unlockAudio, { once: true });
addEventListener('keydown', unlockAudio, { once: true });

const musicBtn = $('musicBtn');
musicBtn.setAttribute('aria-pressed', String(music.on));
musicBtn.onclick = () => {
  music.on = !music.on;
  localStorage.setItem('bf-music', music.on ? 'on' : 'off');
  musicBtn.setAttribute('aria-pressed', String(music.on));
  if (music.on) { unlockAudio(); setTrack(music.want); } else stopMusic();
};

// ---------- UI ----------
let bannerTimer;
function banner(title, sub = '', ms = 2200, tone = '') {
  const b = $('banner');
  $('bannerTitle').textContent = title; $('bannerSub').textContent = sub;
  b.classList.toggle('accent', tone === 'accent');
  b.classList.add('show');
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => b.classList.remove('show'), ms);
}
const listNames = n => n.length < 2 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n.at(-1)}`;
const nameOf = id => state?.players.find(p => p.id === id)?.name;

$('name').value = localStorage.getItem('lr-name') || '';
const getName = () => { const n = $('name').value.trim(); localStorage.setItem('lr-name', n); return n; };
$('name').addEventListener('change', () => { getName(); hello(); });
$('createBtn').onclick = () => { if (!getName()) return ($('error').textContent = 'Enter a display name'); socket.emit('create', { name: getName() }); };
$('joinBtn').onclick = () => {
  if (!getName()) return ($('error').textContent = 'Enter a display name');
  if ($('code').value.trim().length !== 4) return ($('error').textContent = 'Enter the 4-letter code');
  socket.emit('join', { code: $('code').value, name: getName() });
};
$('code').addEventListener('keydown', e => e.key === 'Enter' && $('joinBtn').click());
$('name').addEventListener('keydown', e => e.key === 'Enter' && ($('code').value ? $('joinBtn') : $('createBtn')).click());
$('startBtn').onclick = () => socket.emit('start');
// Leave in place (no reload) so the audio context stays unlocked and the menu music keeps playing.
function leaveToMenu() {
  socket.emit('leave');
  myId = null; roomCode = null; state = null; lastPhase = null; needSync = false; shrinkEndAt = 0;
  $('chat').classList.add('hidden'); document.body.classList.remove('in-room'); $('chatInput').blur();
  for (const av of avatars.values()) scene.remove(av.g);
  avatars.clear();
  radii = [18, 14.5, 11, 8, 5.5]; buildRing();
  $('lobby').classList.add('hidden'); $('hud').classList.add('hidden'); $('outCard').classList.add('hidden'); $('banner').classList.remove('show');
  $('menu').classList.remove('hidden'); $('error').textContent = '';
  document.title = 'Blindfire';
  applyView();
  setTrack('calm');
}
$('leaveBtn').onclick = $('hudLeave').onclick = $('outLeave').onclick = leaveToMenu;
if (navigator.clipboard) {
  $('copyBtn').onclick = () => navigator.clipboard.writeText($('lobbyCode').textContent).then(() => {
    $('copyBtn').textContent = 'Copied';
    setTimeout(() => ($('copyBtn').textContent = 'Copy'), 1200);
  });
} else $('copyBtn').classList.add('hidden'); // clipboard needs https or localhost

// One feed line from parts: { dot: color } or { text, cls }.
function feed(parts) {
  const li = document.createElement('li');
  for (const part of parts) {
    const el = document.createElement('span');
    if (part.dot) { el.className = 'dot'; el.style.background = part.dot; }
    else { el.textContent = part.text; if (part.cls) el.className = part.cls; }
    li.append(el);
  }
  $('feed').append(li);
  while ($('feed').children.length > 6) $('feed').firstChild.remove();
  setTimeout(() => { li.style.opacity = 0; setTimeout(() => li.remove(), 400); }, 6000);
}
const player = id => state?.players.find(p => p.id === id);
socket.on('feed', ({ name, color, kind }) => feed([{ dot: color }, { text: name }, { text: kind, cls: kind }]));
socket.on('ripple', ({ x, z }) => addRipple(x, z));
socket.on('emote', ({ id, i }) => showEmote(id, i));

socket.on('err', msg => { $('error').textContent = msg; $('lobbyMsg').textContent = msg; });
socket.on('joined', d => {
  myId = d.id; roomCode = d.code; radii = d.radii; buildRing(); needSync = true;
  $('chatLog').replaceChildren(); $('chat').classList.remove('hidden'); document.body.classList.add('in-room');
  $('menu').classList.add('hidden');
  $('lobbyCode').textContent = d.code;
  document.title = `Blindfire · ${d.code}`;
  selectTab('players');
  if (!localStorage.getItem('bf-howto')) openHow();
  applyView();
});
socket.on('disconnect', () => banner('Connection lost', 'Refresh the page to rejoin', 1e9));

// Fresh full ring, everyone standing, my position taken from the server's new spawn.
function resetWorld() {
  buildRing(); needSync = true;
  for (const av of avatars.values()) { av.dying = 0; av.g.rotation.set(0, 0, 0); av.g.position.y = 0; av.bodyMat.emissiveIntensity = 0; }
}
let playedThisGame = false; // false = joined mid-game, so watching rather than eliminated
socket.on('started', d => { radii = d.radii; resetWorld(); playedThisGame = true; });

socket.on('pew', ({ shot, hit }) => {
  fireLaser(shot);
  sfx('zap', shot.id === myId ? 0.2 : 0.08);
  for (const id of hit) {
    const av = avatars.get(id);
    if (av) { av.flash = performance.now(); sparks(av.g.position.x, GUN_H, av.g.position.z, shot.color, 14, 5); }
  }
});

socket.on('fire', ({ shots, killed, kills = [] }) => {
  for (const k of kills) {
    const a = player(k.by), v = player(k.victim);
    if (a && v) feed([{ dot: a.color }, { text: a.name }, { text: 'zapped', cls: 'verb' }, { dot: v.color }, { text: v.name }]);
  }
  banner('Fire', '', 1200, 'accent');
  sfx('zap');
  shots.forEach(fireLaser);
  for (const s of shots) {
    const av = avatars.get(s.id);
    if (av) { av.x = s.x; av.z = s.z; av.a = s.a; av.g.position.set(s.x, 0, s.z); av.g.rotation.y = -s.a; }
  }
  for (const id of killed) killAvatar(id, 'laser');
  setTimeout(() => {
    if (!state) return; // left during the reveal
    const names = killed.map(nameOf).filter(Boolean);
    if (names.length) banner(`${listNames(names)} ${names.length > 1 ? 'are' : 'is'} out`, `${state.players.filter(p => p.alive).length} left standing`);
    else banner('Nobody was hit', 'Every shot missed');
  }, 1300);
});

socket.on('shrink', ({ fell }) => {
  sfx('rumble');
  dropBand(state ? state.ringIndex : 0, true); // state still holds the pre-shrink ring index
  for (const f of fell) {
    const av = avatars.get(f.id);
    if (av) { av.x = f.x; av.z = f.z; av.g.position.set(f.x, 0, f.z); }
    killAvatar(f.id, 'fall');
  }
  for (const f of fell) { const v = player(f.id); if (v) feed([{ dot: v.color }, { text: v.name }, { text: 'fell', cls: 'left' }]); }
  const names = fell.map(f => nameOf(f.id)).filter(Boolean);
  if (names.length) banner(`${listNames(names)} fell`, 'They were standing on the edge');
});

socket.on('over', ({ winner }) => {
  if (winner) banner(`${winner} wins`, 'Back to the waiting room in a moment', 5000, 'accent');
  else banner('No one survived', 'Back to the waiting room in a moment', 5000);
});

// ---------- Game settings (host edits in the waiting room; everyone sees them) ----------
const SETTINGS = [
  { key: 'speed', label: 'Move speed', options: [[4, 'Slow'], [6, 'Normal'], [8, 'Fast']] },
  { key: 'turn', label: 'Aim speed', options: [[120, 'Heavy'], [360, 'Smooth'], [0, 'Instant']] },
  { key: 'moveSec', label: 'Hide time', options: [[10, '10s'], [15, '15s'], [20, '20s'], [30, '30s']] },
  { key: 'lockSec', label: 'Lock time', options: [[2, '2s'], [4, '4s'], [6, '6s']] },
  { key: 'beam', label: 'Laser width', options: [[0.4, 'Thin'], [0.6, 'Normal'], [0.9, 'Wide']] },
  { key: 'pierce', label: 'Lasers', options: [[true, 'Pierce'], [false, 'First hit']] },
  { key: 'arena', label: 'Arena', options: [[0.8, 'Small'], [1, 'Medium'], [1.25, 'Large']] },
  { key: 'shrink', label: 'Edge falls', options: [['nohit', 'No hits'], ['always', 'Every round']] },
  { key: 'steps', label: 'Footsteps', options: [[true, 'Ripples'], [false, 'Silent']] },
];
const settingButtons = [];
$('settings').append(...SETTINGS.map(({ key, label, options }) => {
  const row = document.createElement('div'); row.className = 'setting'; row.setAttribute('role', 'group'); row.setAttribute('aria-label', label);
  const name = document.createElement('span'); name.textContent = label;
  const seg = document.createElement('div'); seg.className = 'seg';
  for (const [value, text] of options) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = text;
    b.onclick = () => socket.emit('settings', { key, value });
    settingButtons.push({ b, key, value });
    seg.append(b);
  }
  row.append(name, seg);
  return row;
}));
function renderSettings(host) {
  const st = state.settings;
  for (const { b, key, value } of settingButtons) { b.setAttribute('aria-pressed', String(st[key] === value)); b.disabled = !host; }
  $('settingsNote').textContent = host ? 'Only you can change these' : 'Set by the host';
  $('rules').textContent = `Each round you're hidden for ${st.moveSec} seconds, then locked for ${st.lockSec} seconds while every gun fires. ` +
    (st.shrink === 'always' ? 'The outer ring falls away every round.' : 'If nobody is hit, the outer ring falls away.');
}

// ---------- Look: color + hat (waiting room) ----------
const COLORS = ['#e5484d', '#3e8ed0', '#46a758', '#f0b429', '#8e6fd8', '#12a594', '#d6409f', '#a5c24a', '#e8e4dc', '#5b6ee1', '#c08b5c', '#f76b15'];
const COLOR_NAMES = ['Red', 'Blue', 'Green', 'Gold', 'Violet', 'Teal', 'Pink', 'Lime', 'Bone', 'Indigo', 'Tan', 'Orange'];
const HATS = [['none', 'None'], ['cap', 'Cap'], ['crown', 'Crown'], ['party', 'Party hat'], ['halo', 'Halo'], ['antenna', 'Antenna']];
const swatchBtns = COLORS.map((c, i) => {
  const b = document.createElement('button'); b.type = 'button'; b.style.background = c; b.setAttribute('aria-label', COLOR_NAMES[i]); b.title = COLOR_NAMES[i];
  b.onclick = () => socket.emit('look', { color: c });
  return b;
});
$('swatches').append(...swatchBtns);
const hatBtns = HATS.map(([kind, text]) => {
  const b = document.createElement('button'); b.type = 'button'; b.textContent = text;
  b.onclick = () => socket.emit('look', { hat: kind });
  return b;
});
$('hats').append(...hatBtns);
function renderLook() {
  const mine = player(myId);
  if (!mine) return;
  swatchBtns.forEach((b, i) => {
    b.setAttribute('aria-pressed', String(mine.color === COLORS[i]));
    b.disabled = state.players.some(p => p.id !== myId && p.color === COLORS[i]); // taken
  });
  hatBtns.forEach((b, i) => b.setAttribute('aria-pressed', String(mine.hat === HATS[i][0])));
}

// Tabs: Players / Look / Settings
const tabs = ['players', 'look', 'settings'];
function selectTab(name) {
  for (const t of tabs) {
    const on = t === name;
    $('tab-' + t).setAttribute('aria-selected', String(on)); $('tab-' + t).tabIndex = on ? 0 : -1;
    $('pane-' + t).hidden = !on;
  }
}
tabs.forEach((t, i) => {
  $('tab-' + t).onclick = () => selectTab(t);
  $('tab-' + t).onkeydown = e => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (d) { const n = tabs[(i + d + tabs.length) % tabs.length]; selectTab(n); $('tab-' + n).focus(); }
  };
});

// Emote bar (also keys 1-6)
const sendEmote = i => ['lobby', 'over'].includes(state?.phase) && socket.emit('emote', i);
$('emoteBar').append(...EMOTES.map((e, i) => {
  const b = document.createElement('button'); b.type = 'button'; b.textContent = e; b.setAttribute('aria-label', `Emote ${i + 1}`);
  const k = document.createElement('span'); k.textContent = i + 1; b.append(k);
  b.onclick = () => sendEmote(i);
  return b;
}));

// How to play: opens by itself the first time someone enters a waiting room
const openHow = () => { $('howto').classList.remove('hidden'); $('howOk').focus(); };
const closeHow = () => { $('howto').classList.add('hidden'); localStorage.setItem('bf-howto', 'seen'); };
$('howBtnMenu').onclick = $('howBtnLobby').onclick = openHow;
$('howClose').onclick = $('howOk').onclick = closeHow;
$('howto').onclick = e => { if (e.target === $('howto')) closeHow(); };
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('howto').classList.contains('hidden')) closeHow(); });

function renderLobby() {
  const host = state.hostId === myId;
  $('count').textContent = `${state.players.length} in room`;
  const ranked = [...state.players].sort((a, b) => b.wins - a.wins || b.kills - a.kills);
  $('playerList').replaceChildren(...ranked.map(p => {
    const li = document.createElement('li'); li.className = 'score-row';
    const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = p.color;
    const nm = document.createElement('span'); nm.className = 'name'; nm.textContent = p.name;
    const tag = document.createElement('span'); tag.className = 'meta tag';
    tag.textContent = [p.id === state.hostId && 'host', p.id === myId && 'you'].filter(Boolean).join(' · ');
    nm.append(tag);
    if (p.code && p.code !== myCode && !friendOf(p.code)) {
      const add = document.createElement('button'); add.className = 'btn ghost small add';
      add.textContent = requested.has(p.code) ? 'Sent' : 'Add friend';
      add.disabled = requested.has(p.code);
      add.onclick = () => sendRequest(p.code);
      nm.append(add);
    }
    const w = document.createElement('span'); w.className = 'num'; w.textContent = p.wins;
    const k = document.createElement('span'); k.className = 'num'; k.textContent = p.kills;
    li.append(dot, nm, w, k);
    return li;
  }));
  renderLook();
  $('startBtn').classList.toggle('hidden', !host);
  $('lobbyMsg').textContent = host ? 'Start whenever you’re ready. You can also play alone' : 'Waiting for the host to start';
  renderSettings(host);
}

socket.on('state', s => {
  if (!myId) return; // a snapshot still in flight after leaving
  state = s;
  setTrack(['move', 'lock', 'fire'].includes(s.phase) ? 'tense' : 'calm');
  const mine = s.players.find(p => p.id === myId);
  const now = performance.now();
  phaseEndAt = now + s.timeLeft;
  shrinkEndAt = s.shrinkIn != null ? now + s.shrinkIn : 0;

  if (s.phase !== lastPhase) {
    phaseTotal = Math.max(1, s.timeLeft);
    if (s.phase === 'move') {
      if (lastPhase === 'fire' && s.shrinkIn != null) banner('Nobody was hit', 'The outer ring drops in 5 seconds. Move inward', 3200, 'accent');
      else if (lastPhase === 'fire') banner('Hide and aim', 'New round. Find a new spot');
      else banner('Hide and aim', 'Nobody can see you. Pick a spot and line up a shot', 2600);
    }
    if (s.phase === 'lock' && mine?.alive) {
      banner('Locked in place', 'You can still turn your gun', 2000);
      socket.emit('input', me); // send the exact spot we stopped on, so the server's final position matches the screen
    }
    if (s.phase === 'lobby') playedThisGame = false;
    if (s.phase === 'lobby' && lastPhase !== null) resetWorld();
    lastPhase = s.phase;
    applyView();
  }

  if (s.radii && s.radii.join() !== radii.join()) { radii = s.radii; buildRing(); } // host changed arena size
  for (let i = 0; i < s.ringIndex; i++) dropBand(i, false); // catch up if joined mid-game

  if (needSync && mine && mine.x !== undefined) { me.x = mine.x; me.z = mine.z; me.a = mine.a; needSync = false; }

  for (const p of s.players) {
    let av = avatars.get(p.id) || makeAvatar(p);
    if (av.color !== p.color || av.hat !== p.hat) { // look changed in the waiting room: rebuild, keep pose
      scene.remove(av.g);
      const fresh = makeAvatar(p);
      fresh.g.position.copy(av.g.position); fresh.g.rotation.copy(av.g.rotation); fresh.g.visible = av.g.visible;
      Object.assign(fresh, { x: av.x, z: av.z, a: av.a, hasPos: av.hasPos });
      av = fresh;
    }
    // Everyone is "not alive" in the waiting room; that's not a death, so no death animation there.
    if (av.wasAlive && !p.alive && !av.dying && s.phase !== 'lobby') killAvatar(p.id, 'laser');
    av.wasAlive = p.alive;
    av.hasPos = p.x !== undefined;
    if (av.hasPos && p.id !== myId) { av.x = p.x; av.z = p.z; av.a = p.a; }
  }
  for (const [id, av] of avatars) if (!s.players.some(p => p.id === id)) { scene.remove(av.g); avatars.delete(id); }

  const inGame = ['move', 'lock', 'fire'].includes(s.phase);
  $('hud').classList.toggle('hidden', !inGame && s.phase !== 'over');
  const watching = mine && !mine.alive && inGame; // eliminated or joined mid-game: spectate or go home
  $('outCard').classList.toggle('hidden', !watching);
  if (watching) {
    $('outTitle').textContent = playedThisGame ? 'You’re out' : 'Game in progress';
    $('outText').textContent = playedThisGame
      ? 'Keep watching. You’ll be back in this room’s waiting room when the game ends.'
      : 'Watch this game. You’ll join the waiting room when it ends.';
  }
  $('chatInput').placeholder = watching ? 'Only other spectators see this' : 'Press Enter to chat';
  $('lobby').classList.toggle('hidden', s.phase !== 'lobby');
  if (s.phase === 'lobby') renderLobby();
  $('phase').textContent = { move: 'Hide and aim', lock: 'Locked', fire: 'Firing', over: 'Game over' }[s.phase] || '';
  const alive = s.players.filter(p => p.alive).length;
  $('alive').textContent = mine && !mine.alive && inGame ? `Spectating · ${alive} alive` : `${alive} alive`;
});

// ---------- Input ----------
const keys = new Set();
addEventListener('keydown', e => { if (e.target.tagName !== 'INPUT') keys.add(e.key.toLowerCase()); });
addEventListener('keyup', e => keys.delete(e.key.toLowerCase()));
addEventListener('blur', () => keys.clear());
const mouse = new THREE.Vector2(), ray = new THREE.Raycaster(), aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -GUN_H);
addEventListener('pointermove', e => { mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1); });
// Waiting room: click or Space to shoot a harmless laser.
const shoot = () => state?.phase === 'lobby' && socket.emit('shoot');
renderer.domElement.addEventListener('pointerdown', e => e.button === 0 && shoot());
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || !$('howto').classList.contains('hidden')) return;
  if (e.key === 'Enter' && roomCode && e.target === document.body) { e.preventDefault(); keys.clear(); $('chatInput').focus(); return; }
  if (e.code === 'Space') { e.preventDefault(); shoot(); }
  if (/^Digit[1-6]$/.test(e.code)) sendEmote(+e.code.slice(5) - 1);
});

let sendAcc = 0;
function updateMe(dt) {
  const mine = state?.players.find(p => p.id === myId);
  if (!mine || needSync) return false;
  const lobby = state.phase === 'lobby';
  if (!lobby && !(mine.alive && ['move', 'lock'].includes(state.phase))) return false;
  if (lobby || state.phase === 'move') {
    let vx = 0, vz = 0;
    if (keys.has('w') || keys.has('arrowup')) vz -= 1;
    if (keys.has('s') || keys.has('arrowdown')) vz += 1;
    if (keys.has('a') || keys.has('arrowleft')) vx -= 1;
    if (keys.has('d') || keys.has('arrowright')) vx += 1;
    const len = Math.hypot(vx, vz);
    const speed = state.settings?.speed ?? 6;
    if (len) { me.x += (vx / len) * speed * dt; me.z += (vz / len) * speed * dt; }
    const R = radii[state.ringIndex] - PLAYER_R, d = Math.hypot(me.x, me.z);
    if (d > R) { me.x *= R / d; me.z *= R / d; }
  }
  ray.setFromCamera(mouse, camera);
  const hit = new THREE.Vector3();
  if (ray.ray.intersectPlane(aimPlane, hit)) {
    const target = Math.atan2(hit.z - me.z, hit.x - me.x), turn = state.settings?.turn ?? 0;
    const diff = Math.atan2(Math.sin(target - me.a), Math.cos(target - me.a));
    const max = turn ? (turn * Math.PI / 180) * dt : Infinity; // aim speed: degrees per second, 0 = instant
    me.a += Math.max(-max, Math.min(max, diff));
  }
  sendAcc += dt;
  if (sendAcc > 0.05) { sendAcc = 0; socket.emit('input', me); }
  return true;
}

// ---------- HUD timer (the draining ring) ----------
const ARC = 2 * Math.PI * 17;
function updateHud(now) {
  if (!state || $('hud').classList.contains('hidden')) return;
  const left = Math.max(0, phaseEndAt - now);
  $('timerArc').style.strokeDashoffset = ARC * (1 - (state.phase === 'over' ? 0 : left / phaseTotal));
  $('timer').textContent = state.phase === 'over' ? '' : Math.ceil(left / 1000);
  $('sub').textContent = shrinkEndAt ? `Edge drops in ${Math.max(0, Math.ceil((shrinkEndAt - now) / 1000))}s` : '';
}

// ---------- Loop ----------
const clock = new THREE.Clock();
const angLerp = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;

renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05), now = performance.now(), t = now / 1000;

  updateClouds(t);
  ringGroup.position.y = Math.sin(t * 0.6) * 0.15; // gentle float

  // Camera: slow orbit behind the menu, fixed overhead view once in a room
  if (!myId) { const a = t * 0.05; camGoal.set(Math.sin(a) * 40, 30, Math.cos(a) * 40); camera.position.copy(camGoal); }
  else {
    const d = 44 * Math.max(1, 1.25 / camera.aspect);
    camGoal.set(0, d * 0.82, d * 0.57);
    camera.position.lerp(camGoal, 1 - Math.exp(-3 * dt));
  }
  camera.lookAt(0, -1, 0);

  // Crumbling-edge warning: ember pulse that speeds up, plus a tremble
  const warnLeft = shrinkEndAt ? Math.max(0, shrinkEndAt - now) : null;
  bandMats.forEach((m, i) => {
    m.emissiveIntensity = warnLeft != null && i === state.ringIndex ? 0.3 + 0.3 * Math.sin(t * (6 + (5000 - warnLeft) / 400)) : 0;
  });
  if (warnLeft != null) for (const mesh of bands[state.ringIndex] || []) mesh.position.y = (Math.random() - 0.5) * 0.06;

  for (let i = falling.length - 1; i >= 0; i--) {
    const f = falling[i];
    f.t += dt;
    if (f.t < f.delay) { f.mesh.position.y = (Math.random() - 0.5) * 0.15; continue; }
    if (f.mesh.parent !== scene) scene.attach(f.mesh);
    f.vel.y -= 22 * dt;
    f.mesh.position.addScaledVector(f.vel, dt);
    f.mesh.rotation.x += f.spin.x * dt; f.mesh.rotation.y += f.spin.y * dt; f.mesh.rotation.z += f.spin.z * dt;
    if (f.t > 6) { scene.remove(f.mesh); falling.splice(i, 1); }
  }

  const controlling = updateMe(dt);
  const k = 1 - Math.exp(-14 * dt);
  for (const [id, av] of avatars) {
    const p = state?.players.find(q => q.id === id);
    if (!p) continue;
    const isMe = id === myId;
    if (isMe && controlling) { av.x = me.x; av.z = me.z; av.a = me.a; }
    else if (isMe && av.hasPos && !av.dying) { av.x = p.x; av.z = p.z; av.a = p.a; }

    const dyingFor = av.dying ? (now - av.dying) / 1000 : 0;
    av.g.visible = state.phase === 'lobby'
      ? av.hasPos
      : (av.hasPos || av.dying > 0) && (p.alive || (av.dying && dyingFor < 3));

    if (av.dying) {
      if (av.cause === 'fall') {
        av.vy -= 22 * dt; av.g.position.y += av.vy * dt; av.g.rotation.x += dt * 3;
      } else {
        av.bodyMat.emissiveIntensity = Math.max(0, 1 - dyingFor * 1.5);
        av.g.rotation.z = -Math.min(Math.PI / 2, dyingFor * 4);
        if (dyingFor > 1) av.g.position.y -= dt * 0.8;
      }
      continue;
    }
    if (isMe && controlling) { av.g.position.set(av.x, 0, av.z); av.g.rotation.y = -av.a; }
    else {
      av.g.position.x += (av.x - av.g.position.x) * k;
      av.g.position.z += (av.z - av.g.position.z) * k;
      av.g.rotation.y = -angLerp(-av.g.rotation.y, av.a, k);
    }
    const fl = av.flash ? Math.max(0, 1 - (now - av.flash) / 400) : 0; // waiting-room hit flash + hop
    av.bodyMat.emissiveIntensity = fl;
    av.g.position.y = ringGroup.position.y + Math.sin(fl * Math.PI) * 0.6;
    if (av.aim) av.aim.visible = controlling;
  }

  for (let i = lasers.length - 1; i >= 0; i--) {
    const l = lasers[i];
    l.t += dt;
    const f = Math.max(0, 1 - l.t / 1.4);
    l.g.scale.set(1, f * l.g.userData.w, f * l.g.userData.w);
    l.g.children.forEach(m => { m.material.opacity = m.userData.op * f; });
    l.flash.material.opacity = Math.max(0, 1 - l.t / 0.25);
    if (l.t > 1.4) { scene.remove(l.g); lasers.splice(i, 1); }
  }

  for (let i = bursts.length - 1; i >= 0; i--) {
    const b = bursts[i], pos = b.pts.geometry.attributes.position;
    b.t += dt;
    b.vel.forEach((v, j) => { v.y -= 14 * dt; pos.setXYZ(j, pos.getX(j) + v.x * dt, pos.getY(j) + v.y * dt, pos.getZ(j) + v.z * dt); });
    pos.needsUpdate = true;
    b.pts.material.opacity = Math.max(0, 1 - b.t / 0.8);
    if (b.t > 0.8) { scene.remove(b.pts); bursts.splice(i, 1); }
  }

  for (let i = ripples.length - 1; i >= 0; i--) {
    const r = ripples[i];
    r.t += dt;
    r.m.scale.setScalar(1 + r.t * 2.4);
    r.m.material.opacity = 0.7 * Math.max(0, 1 - r.t / 1.1);
    r.m.position.y = ringGroup.position.y + 0.14;
    if (r.t > 1.1) { scene.remove(r.m); r.m.material.dispose(); ripples.splice(i, 1); }
  }

  for (const av of avatars.values()) {
    if (!av.emote) continue;
    const age = (now - av.emote.t) / 1000;
    av.emote.sp.scale.setScalar(Math.min(1, age * 6) * 2.2); // quick pop in
    av.emote.sp.material.opacity = age > 1.8 ? Math.max(0, 1 - (age - 1.8) / 0.4) : 1;
    if (age > 2.2) { av.g.remove(av.emote.sp); av.emote = null; }
  }

  updateHud(now);
  renderer.render(scene, camera);
});

// ---------- Chat ----------
// The server decides who hears what: during a game, the eliminated and spectators only reach each other.
$('chatInput').addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key === 'Escape') return e.target.blur();
  if (e.key !== 'Enter') return;
  const text = e.target.value.trim();
  if (text) socket.emit('chat', text);
  e.target.value = '';
  e.target.blur();
});
$('chatInput').addEventListener('focus', () => keys.clear());
socket.on('chat', ({ name, color, text, watching }) => {
  const li = document.createElement('li');
  const dot = document.createElement('span'); dot.className = 'dot'; dot.style.cssText = `display:inline-block;margin-right:6px;background:${color}`;
  const who = document.createElement('span'); who.className = 'who'; who.textContent = name;
  li.append(dot);
  if (watching) { const t = document.createElement('span'); t.className = 'out-tag'; t.textContent = 'spectator'; li.append(t); }
  li.append(who, document.createTextNode(text));
  const log = $('chatLog'), atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 24;
  log.append(li);
  while (log.children.length > 60) log.firstChild.remove();
  if (atBottom) log.scrollTop = log.scrollHeight;
});

// ---------- Friends: a code per browser, no accounts; the list is saved in this browser ----------
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars, so bytes % 32 is unbiased
const randStr = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => CODE_CHARS[b % 32]).join('');
const FRIEND_RE = /^BF-[A-Z0-9]{6}$/;
let myCode = localStorage.getItem('bf-code'), myKey = localStorage.getItem('bf-key');
function newIdentity() {
  myCode = 'BF-' + randStr(6); myKey = randStr(32);
  localStorage.setItem('bf-code', myCode); localStorage.setItem('bf-key', myKey);
}
if (!FRIEND_RE.test(myCode || '') || !myKey) newIdentity();
let friends = [];
try { friends = JSON.parse(localStorage.getItem('bf-friends') || '[]').filter(f => FRIEND_RE.test(f?.code)); } catch { friends = []; }
let friendStatus = {};
const requested = new Set();
const friendOf = code => friends.find(f => f.code === code);
const saveFriends = () => { localStorage.setItem('bf-friends', JSON.stringify(friends)); socket.emit('myFriends', friends.map(f => f.code)); renderFriends(); };
function hello() {
  socket.emit('hello', { code: myCode, key: myKey, name: localStorage.getItem('lr-name') || '', friends: friends.map(f => f.code) });
}
socket.on('connect', () => { hello(); pollFriends(); });
socket.on('codeTaken', () => { newIdentity(); hello(); renderFriends(); }); // another browser already owns this code

function pollFriends() {
  if (!friends.length) return renderFriends();
  socket.emit('friends', friends.map(f => f.code), res => {
    friendStatus = res || {};
    for (const f of friends) if (friendStatus[f.code]?.name) f.name = friendStatus[f.code].name;
    localStorage.setItem('bf-friends', JSON.stringify(friends));
    renderFriends();
  });
}
setInterval(pollFriends, 5000);

function addFriend(code, name) {
  const f = friendOf(code);
  if (f) f.name = name || f.name; else friends.push({ code, name: name || code });
  requested.delete(code);
  saveFriends(); pollFriends();
  if (state?.phase === 'lobby') renderLobby();
}
function sendRequest(raw) {
  let code = String(raw || '').trim().toUpperCase().replace(/\s/g, '');
  if (/^[A-Z0-9]{6}$/.test(code)) code = 'BF-' + code;
  const msg = t => ($('friendMsg').textContent = t);
  if (!FRIEND_RE.test(code)) return msg('Friend codes look like BF-7K3QXM');
  if (code === myCode) return msg('That’s your own code');
  if (friendOf(code)) return msg('You’re already friends');
  socket.emit('friendReq', { to: code }, res => {
    if (res === 'sent') { requested.add(code); msg(`Request sent to ${code}`); $('friendCode').value = ''; if (state?.phase === 'lobby') renderLobby(); }
    else if (res === 'offline') msg('Nobody with that code is online. They need the game open to accept');
    else if (res === 'slow') msg('One moment, then try again');
    else msg('Check the code and try again');
  });
}
socket.on('friendAccepted', ({ code, name }) => {
  if (!requested.has(code) && !friendOf(code)) return; // only people we asked
  addFriend(code, name);
  feed([{ text: name }, { text: 'is now your friend', cls: 'joined' }]);
});

// Requests and invites show as small cards in the corner.
function notice(text, actions, ms = 30000) {
  const el = document.createElement('div'); el.className = 'notice';
  const p = document.createElement('p'); p.textContent = text;
  const acts = document.createElement('div'); acts.className = 'acts';
  const close = () => el.remove();
  for (const [label, kind, fn] of actions) {
    const b = document.createElement('button'); b.className = `btn small ${kind}`; b.textContent = label;
    b.onclick = () => { close(); fn?.(); };
    acts.append(b);
  }
  el.append(p, acts);
  $('notices').append(el);
  while ($('notices').children.length > 3) $('notices').firstChild.remove();
  setTimeout(close, ms);
}
socket.on('friendReq', ({ code, name }) => {
  if (friendOf(code)) return socket.emit('friendAccept', { to: code }); // they lost their list: re-add quietly
  notice(`${name} wants to be friends`, [
    ['Accept', 'primary', () => { addFriend(code, name); socket.emit('friendAccept', { to: code }); }],
    ['Ignore', 'ghost'],
  ]);
});
socket.on('invite', ({ code, name, room }) => {
  if (room === roomCode) return;
  notice(`${name} invited you to room ${room}`, [['Join', 'primary', () => joinRoom(room)], ['Dismiss', 'ghost']]);
});

function joinRoom(code) {
  if (code === roomCode) return;
  const name = localStorage.getItem('lr-name') || $('name').value.trim();
  if (myId) leaveToMenu();
  if (!name) { $('code').value = code; $('error').textContent = 'Enter a display name, then join'; return $('name').focus(); }
  socket.emit('join', { code, name });
}

function renderFriends() {
  $('myCode').textContent = myCode;
  const online = friends.filter(f => friendStatus[f.code]?.online).length;
  $('friendsOnline').textContent = online;
  $('friendsOnline').classList.toggle('hidden', !online);
  if (!friends.length) {
    const li = document.createElement('li'); li.className = 'empty';
    li.textContent = 'No friends yet. Share your code, or use Add friend in a room’s player list';
    return $('friendList').replaceChildren(li);
  }
  const rank = f => (friendStatus[f.code]?.online ? 0 : 1);
  $('friendList').replaceChildren(...[...friends].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).map(f => {
    const st = friendStatus[f.code] || { online: false };
    const li = document.createElement('li');
    const dot = document.createElement('span'); dot.className = 'dot ' + (st.online ? 'on' : 'off');
    const who = document.createElement('span'); who.className = 'who';
    const nm = document.createElement('span'); nm.textContent = f.name;
    const sub = document.createElement('span'); sub.className = 'meta';
    sub.textContent = !st.online ? `Offline · ${f.code}` : !st.room ? 'Online' : st.room === roomCode ? 'In your room' : `${st.playing ? 'Playing' : 'Waiting'} in ${st.room}`;
    who.append(nm, sub);
    const acts = document.createElement('span'); acts.className = 'acts';
    const btn = (label, kind, fn) => { const b = document.createElement('button'); b.className = `btn small ${kind}`; b.textContent = label; b.onclick = fn; acts.append(b); return b; };
    if (st.online && st.room && st.room !== roomCode) btn('Join', 'secondary', () => { closeFriends(); joinRoom(st.room); });
    if (st.online && roomCode && st.room !== roomCode) btn('Invite', 'secondary', e => { socket.emit('invite', { to: f.code }); e.target.textContent = 'Invited'; e.target.disabled = true; });
    btn('Remove', 'ghost', () => { friends = friends.filter(x => x.code !== f.code); saveFriends(); }).setAttribute('aria-label', `Remove ${f.name}`);
    li.append(dot, who, acts);
    return li;
  }));
}
const openFriends = () => { $('friends').classList.remove('hidden'); $('friendsBtn').setAttribute('aria-expanded', 'true'); $('friendMsg').textContent = ''; pollFriends(); };
const closeFriends = () => { $('friends').classList.add('hidden'); $('friendsBtn').setAttribute('aria-expanded', 'false'); };
$('friendsBtn').onclick = () => ($('friends').classList.contains('hidden') ? openFriends() : closeFriends());
$('friendsClose').onclick = closeFriends;
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('friends').classList.contains('hidden')) closeFriends(); });
$('friendAdd').onclick = () => sendRequest($('friendCode').value);
$('friendCode').addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') sendRequest(e.target.value); });
if (navigator.clipboard) {
  $('myCodeCopy').onclick = () => navigator.clipboard.writeText(myCode).then(() => {
    $('myCodeCopy').textContent = 'Copied'; setTimeout(() => ($('myCodeCopy').textContent = 'Copy'), 1200);
  });
} else $('myCodeCopy').classList.add('hidden');
renderFriends();
