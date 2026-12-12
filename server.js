const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

// ---- Game tuning ----
const RADII = [18, 14.5, 11, 8, 5.5]; // ring radius per stage at arena size 1 (shrinks inward)
const PLAYER_R = 0.6;                  // body radius (keeps players inside the ring)
const FIRE_MS = 4000;                  // lasers + reveal
const SHRINK_WARN_MS = 5000;           // edge flashes this long into the next move phase, then drops
const OVER_MS = 5000;                  // winner screen, then back to the waiting room
const LOBBY_SHOT_MS = 400;             // fire-rate limit for fun lasers in the waiting room
const LOCK_GRACE_MS = 500;             // after the lock, still accept in-flight moves so the final spot matches the player's screen
const MAX_PLAYERS = 12;
const HATS = ['none', 'cap', 'crown', 'party', 'halo', 'antenna'];
const EMOTE_COUNT = 6;
const EMOTE_MS = 800;                  // emote rate limit
const STEP_DIST = 1.5;                 // distance walked per footstep ripple

// Host-chosen game settings: allowed values per key, first one is the default.
const SETTING_OPTIONS = {
  speed: [6, 4, 8],              // move speed, units/s
  turn: [0, 360, 120],           // max aim turn rate in deg/s, 0 = instant
  moveSec: [15, 10, 20, 30],     // hide-and-aim phase
  lockSec: [4, 2, 6],            // frozen, aim-only phase
  beam: [0.6, 0.4, 0.9],         // laser hit half-width
  pierce: [true, false],         // beam goes through everyone, or stops at the first player
  arena: [1, 0.8, 1.25],         // arena size multiplier
  shrink: ['nohit', 'always'],   // when the edge falls
  steps: [true, false],          // moving while hidden leaves ripples on the floor
};
const defaultSettings = () => Object.fromEntries(Object.entries(SETTING_OPTIONS).map(([k, v]) => [k, v[0]]));
const radiiFor = settings => RADII.map(r => +(r * settings.arena).toFixed(2));
// Toned to sit in the golden-hour scene while staying easy to tell apart.
const COLORS = ['#e5484d', '#3e8ed0', '#46a758', '#f0b429', '#8e6fd8', '#12a594',
  '#d6409f', '#a5c24a', '#e8e4dc', '#5b6ee1', '#c08b5c', '#f76b15'];

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.use('/fonts', express.static(path.join(__dirname, 'node_modules', '@fontsource')));
app.use('/three', express.static(path.join(__dirname, 'node_modules', 'three')));
const server = http.createServer(app);
const io = new Server(server);

const rooms = new Map();

// ---- Friends (no accounts): each browser keeps a friend code + secret key; lists live in the browser ----
const FRIEND_CODE = /^BF-[A-Z0-9]{6}$/;
const online = new Map();   // friend code -> socket
const codeKeys = new Map(); // friend code -> secret key; first claim wins until the server restarts
const CHAT_MAX = 200, CHAT_MS = 400, FRIEND_REQ_MS = 1000;
const inGame = room => ['move', 'lock', 'fire'].includes(room.phase);

function makeCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let c;
  do { c = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join(''); }
  while (rooms.has(c));
  return c;
}

function cleanName(n) {
  return String(n || '').replace(/[<>]/g, '').trim().slice(0, 16) || 'Player';
}

function alivePlayers(room) {
  return [...room.players.values()].filter(p => p.alive);
}

function setPhase(room, phase, ms) {
  room.phase = phase;
  room.phaseEnd = ms ? Date.now() + ms : 0;
}

function spawn(room, p) {
  const R = room.radii[0] * 0.85, others = [...room.players.values()].filter(q => q !== p);
  let x, z, tries = 0;
  do {
    const r = Math.sqrt(Math.random()) * R, t = Math.random() * Math.PI * 2;
    x = Math.cos(t) * r; z = Math.sin(t) * r;
  } while (tries++ < 50 && others.some(q => Math.hypot(q.x - x, q.z - z) < 3));
  Object.assign(p, { x, z, a: Math.random() * Math.PI * 2 });
}

// Waiting room: full ring, everyone visible, free roam + harmless lasers.
function toLobby(room) {
  room.ringIndex = 0;
  room.shrinkAt = 0;
  setPhase(room, 'lobby');
  for (const p of room.players.values()) { p.alive = false; spawn(room, p); }
}

function startGame(room) {
  room.ringIndex = 0;
  room.shrinkAt = 0;
  room.winner = null;
  room.solo = room.players.size === 1; // solo practice: play until you fall off
  for (const p of room.players.values()) { p.x = p.z = 1e9; } // so spawn spacing ignores lobby spots
  for (const p of room.players.values()) { spawn(room, p); p.alive = true; p.sx = p.x; p.sz = p.z; }
  setPhase(room, 'move', room.settings.moveSec * 1000);
  io.to(room.code).emit('started', { radii: room.radii });
}

// Ids of targets on shooter s's laser line (in front of s), nearest first; only the nearest if lasers don't pierce.
function hitsBy(room, s, targets) {
  const dx = Math.cos(s.a), dz = Math.sin(s.a), w = room.settings.beam;
  const ids = targets.filter(t => t !== s)
    .map(t => { const vx = t.x - s.x, vz = t.z - s.z; return { id: t.id, along: vx * dx + vz * dz, off: Math.abs(vx * dz - vz * dx) }; })
    .filter(h => h.along > 0 && h.off < w)
    .sort((a, b) => a.along - b.along)
    .map(h => h.id);
  return room.settings.pierce ? ids : ids.slice(0, 1);
}

// Every alive shooter fires along its facing at the same moment.
function resolveFire(room) {
  const alive = alivePlayers(room);
  const killed = new Set(), kills = [];
  const shots = alive.map(s => ({ id: s.id, x: s.x, z: s.z, a: s.a, color: s.color }));
  for (const s of alive) {
    for (const id of hitsBy(room, s, alive)) { killed.add(id); kills.push({ by: s.id, victim: id }); s.kills++; }
  }
  for (const id of killed) room.players.get(id).alive = false;
  room.lastKills = killed.size;
  io.to(room.code).emit('fire', { shots, killed: [...killed], kills });
}

function checkWin(room) {
  const alive = alivePlayers(room);
  if (alive.length > (room.solo ? 0 : 1)) return false;
  room.winner = alive[0] ? alive[0].name : null;
  if (alive[0] && !room.solo) alive[0].wins++; // scoreboard lasts as long as the room
  setPhase(room, 'over', OVER_MS);
  io.to(room.code).emit('over', { winner: room.winner });
  return true;
}

function tick(room) {
  const now = Date.now();
  if (room.shrinkAt && now >= room.shrinkAt) {
    room.shrinkAt = 0;
    room.ringIndex++;
    const R = room.radii[room.ringIndex];
    const fell = [];
    for (const p of alivePlayers(room)) {
      if (Math.hypot(p.x, p.z) > R - PLAYER_R * 0.5) { p.alive = false; fell.push({ id: p.id, x: p.x, z: p.z }); }
    }
    io.to(room.code).emit('shrink', { ringIndex: room.ringIndex, fell });
    if (checkWin(room)) return;
  }
  if (!room.phaseEnd || now < room.phaseEnd) return;
  if (room.phase === 'over') toLobby(room);
  else if (room.phase === 'move') {
    setPhase(room, 'lock', room.settings.lockSec * 1000);
    room.lockAt = now;
    for (const p of room.players.values()) { p.lockX = p.x; p.lockZ = p.z; }
  }
  else if (room.phase === 'lock') { resolveFire(room); setPhase(room, 'fire', FIRE_MS); }
  else if (room.phase === 'fire') {
    if (checkWin(room)) return;
    setPhase(room, 'move', room.settings.moveSec * 1000);
    const shrink = room.lastKills === 0 || room.settings.shrink === 'always';
    if (shrink && room.ringIndex < RADII.length - 1) room.shrinkAt = now + SHRINK_WARN_MS;
  }
}

function snapshotFor(room, viewer) {
  const reveal = ['fire', 'over', 'lobby'].includes(room.phase) || !viewer.alive;
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    timeLeft: room.phaseEnd ? Math.max(0, room.phaseEnd - Date.now()) : 0,
    ringIndex: room.ringIndex,
    shrinkIn: room.shrinkAt ? Math.max(0, room.shrinkAt - Date.now()) : null,
    winner: room.winner,
    settings: room.settings,
    radii: room.radii,
    players: [...room.players.values()].map(p => {
      const o = { id: p.id, code: p.code, name: p.name, color: p.color, hat: p.hat, alive: p.alive, wins: p.wins, kills: p.kills };
      if (reveal || p.id === viewer.id) Object.assign(o, { x: p.x, z: p.z, a: p.a });
      return o;
    }),
  };
}

setInterval(() => {
  for (const room of rooms.values()) {
    tick(room);
    for (const p of room.players.values()) io.to(p.id).emit('state', snapshotFor(room, p));
  }
}, 66);

io.on('connection', socket => {
  let room = null;

  function enter(r, name) {
    if (r.players.size >= MAX_PLAYERS) return socket.emit('err', 'Room is full');
    const used = new Set([...r.players.values()].map(p => p.color));
    const color = COLORS.find(c => !used.has(c)) || COLORS[0];
    // Joining mid-game = spectator until next round.
    const p = { id: socket.id, code: socket.data.code || null, name: cleanName(name), color, hat: 'none', x: 0, z: 0, a: 0, alive: false, lastShot: 0, lastEmote: 0, lastChat: 0, wins: 0, kills: 0 };
    socket.data.name = p.name;
    spawn(r, p);
    r.players.set(socket.id, p);
    room = r;
    socket.data.room = r;
    socket.join(r.code);
    socket.emit('joined', { code: r.code, id: socket.id, radii: r.radii });
    io.to(r.code).emit('feed', { name: p.name, color, kind: 'joined' });
  }

  socket.on('create', ({ name } = {}) => {
    if (room) return;
    const code = makeCode();
    const settings = defaultSettings();
    const r = { code, hostId: socket.id, phase: 'lobby', phaseEnd: 0, ringIndex: 0, shrinkAt: 0, players: new Map(), winner: null, settings, radii: radiiFor(settings) };
    rooms.set(code, r);
    enter(r, name);
  });

  socket.on('join', ({ code, name } = {}) => {
    if (room) return;
    const r = rooms.get(String(code || '').toUpperCase().trim());
    if (!r) return socket.emit('err', 'No game with that code');
    enter(r, name);
  });

  // Host changes one setting, only in the waiting room, only to an allowed value.
  socket.on('settings', ({ key, value } = {}) => {
    if (!room || room.hostId !== socket.id || room.phase !== 'lobby') return;
    if (!SETTING_OPTIONS[key]?.includes(value)) return;
    room.settings[key] = value;
    if (key === 'arena') room.radii = radiiFor(room.settings);
  });

  socket.on('start', () => {
    if (!room || room.hostId !== socket.id || !['lobby', 'over'].includes(room.phase)) return;
    startGame(room);
  });

  // shortcut: client-authoritative movement (only clamped to the ring), fine for friends; add server-side speed checks if cheating matters.
  socket.on('input', ({ x, z, a } = {}) => {
    const p = room && room.players.get(socket.id);
    if (!p || ![x, z, a].every(Number.isFinite)) return;
    const lobby = room.phase === 'lobby';
    const grace = p.alive && room.phase === 'lock' && Date.now() - room.lockAt < LOCK_GRACE_MS;
    if (grace) {
      // Late moves: only as far as the player could walk in the grace window.
      const max = room.settings.speed * (LOCK_GRACE_MS + 100) / 1000, dx = x - p.lockX, dz = z - p.lockZ, d = Math.hypot(dx, dz);
      if (d > max) { x = p.lockX + dx * max / d; z = p.lockZ + dz * max / d; }
    }
    if (lobby || (p.alive && room.phase === 'move') || grace) {
      const R = room.radii[room.ringIndex] - PLAYER_R, d = Math.hypot(x, z);
      const k = d > R ? R / d : 1;
      p.x = x * k; p.z = z * k;
      // Footsteps: a hidden player walking leaves a ripple (position only, not who) every STEP_DIST.
      if (!lobby && room.settings.steps && Math.hypot(p.x - p.sx, p.z - p.sz) > STEP_DIST) {
        p.sx = p.x; p.sz = p.z;
        io.to(room.code).emit('ripple', { x: p.x, z: p.z });
      }
    }
    if (lobby || (p.alive && (room.phase === 'move' || room.phase === 'lock'))) p.a = a;
  });

  // Waiting-room lasers: just for fun, hits only flash the target.
  socket.on('shoot', () => {
    const p = room && room.players.get(socket.id);
    const now = Date.now();
    if (!p || room.phase !== 'lobby' || now - p.lastShot < LOBBY_SHOT_MS) return;
    p.lastShot = now;
    const hit = hitsBy(room, p, [...room.players.values()]);
    io.to(room.code).emit('pew', { shot: { id: p.id, x: p.x, z: p.z, a: p.a, color: p.color }, hit });
  });

  // Waiting room only: pick a free color and a hat.
  socket.on('look', ({ color, hat } = {}) => {
    const p = room && room.players.get(socket.id);
    if (!p || room.phase !== 'lobby') return;
    if (COLORS.includes(color) && ![...room.players.values()].some(q => q !== p && q.color === color)) p.color = color;
    if (HATS.includes(hat)) p.hat = hat;
  });

  // Emotes in the waiting room and on the winner screen (never while hiding: it would give you away).
  socket.on('emote', i => {
    const p = room && room.players.get(socket.id), now = Date.now();
    if (!p || !['lobby', 'over'].includes(room.phase) || !Number.isInteger(i) || i < 0 || i >= EMOTE_COUNT || now - p.lastEmote < EMOTE_MS) return;
    p.lastEmote = now;
    io.to(room.code).emit('emote', { id: p.id, i });
  });

  // Chat. During a game, eliminated players and spectators only reach each other, so they can't tip off the living.
  socket.on('chat', text => {
    const p = room && room.players.get(socket.id), now = Date.now();
    if (!p || typeof text !== 'string' || now - p.lastChat < CHAT_MS) return;
    text = text.trim().slice(0, CHAT_MAX);
    if (!text) return;
    p.lastChat = now;
    const watching = inGame(room) && !p.alive;
    const msg = { id: p.id, name: p.name, color: p.color, text, watching };
    for (const q of room.players.values()) if (!watching || !q.alive) io.to(q.id).emit('chat', msg);
  });

  // ---- Friends ----
  socket.on('hello', ({ code, key, name, friends } = {}) => {
    if (!FRIEND_CODE.test(code) || typeof key !== 'string' || key.length < 16 || key.length > 64) return;
    const known = codeKeys.get(code);
    if (known && known !== key) return socket.emit('codeTaken');
    codeKeys.set(code, key);
    if (socket.data.code && socket.data.code !== code && online.get(socket.data.code) === socket) online.delete(socket.data.code);
    online.set(code, socket); // newest tab wins
    socket.data.code = code;
    if (name) socket.data.name = cleanName(name);
    socket.data.friends = new Set(Array.isArray(friends) ? friends.filter(c => FRIEND_CODE.test(c)).slice(0, 200) : []);
    socket.data.reqFrom ??= new Set();
    const p = room && room.players.get(socket.id);
    if (p) p.code = code;
  });
  socket.on('myFriends', list => {
    if (Array.isArray(list)) socket.data.friends = new Set(list.filter(c => FRIEND_CODE.test(c)).slice(0, 200));
  });

  // Status only for people who have me on their list too (a code alone reveals nothing).
  socket.on('friends', (codes, ack) => {
    if (!Array.isArray(codes) || typeof ack !== 'function' || !socket.data.code) return;
    const out = {};
    for (const c of codes.slice(0, 200)) {
      const s = online.get(c);
      if (!s || !s.data.friends?.has(socket.data.code)) { out[c] = { online: false }; continue; }
      const r = s.data.room;
      out[c] = { online: true, name: s.data.name || null, room: r ? r.code : null, playing: r ? inGame(r) : false };
    }
    ack(out);
  });

  socket.on('friendReq', ({ to } = {}, ack = () => {}) => {
    const me = socket.data.code, now = Date.now();
    if (!me || !FRIEND_CODE.test(to) || to === me) return ack('invalid');
    if (now - (socket.data.lastReq || 0) < FRIEND_REQ_MS) return ack('slow');
    socket.data.lastReq = now;
    const t = online.get(to);
    if (!t) return ack('offline');
    t.data.reqFrom.add(me);
    t.emit('friendReq', { code: me, name: socket.data.name || 'Player' });
    ack('sent');
  });
  socket.on('friendAccept', ({ to } = {}) => {
    const me = socket.data.code;
    if (!me || !socket.data.reqFrom?.has(to)) return; // can only accept a real request
    socket.data.reqFrom.delete(to);
    online.get(to)?.emit('friendAccepted', { code: me, name: socket.data.name || 'Player' });
  });
  socket.on('invite', ({ to } = {}) => {
    const me = socket.data.code, t = online.get(to);
    if (!me || !room || !t || !t.data.friends?.has(me)) return;
    t.emit('invite', { code: me, name: socket.data.name || 'Player', room: room.code });
  });

  // Leave button (stays connected, can create/join again) and closing the tab both end up here.
  function leaveRoom() {
    const r = room, p = r && r.players.get(socket.id);
    if (!p) return;
    room = null;
    socket.data.room = null;
    socket.leave(r.code);
    r.players.delete(socket.id);
    io.to(r.code).emit('feed', { name: p.name, color: p.color, kind: 'left' });
    if (r.players.size === 0) return rooms.delete(r.code);
    if (r.hostId === socket.id) r.hostId = r.players.keys().next().value;
    if (!['lobby', 'over'].includes(r.phase)) checkWin(r);
  }
  socket.on('leave', leaveRoom);
  socket.on('disconnect', () => {
    leaveRoom();
    if (socket.data.code && online.get(socket.data.code) === socket) online.delete(socket.data.code);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Blindfire running on http://localhost:${PORT}`));
