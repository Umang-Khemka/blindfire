const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

// ---- Game tuning ----
const RADII = [18, 14.5, 11, 8, 5.5]; // ring radius per stage (shrinks inward)
const PLAYER_R = 0.6;                  // hit radius
const MOVE_MS = 15000;                 // free movement + aiming
const LOCK_MS = 4000;                  // frozen, aim only
const FIRE_MS = 4000;                  // lasers + reveal
const SHRINK_WARN_MS = 5000;           // edge flashes this long into the next move phase, then drops
const OVER_MS = 5000;                  // winner screen, then back to the waiting room
const LOBBY_SHOT_MS = 400;             // fire-rate limit for fun lasers in the waiting room
const MAX_PLAYERS = 12;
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
  const R = RADII[0] * 0.85, others = [...room.players.values()].filter(q => q !== p);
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
  for (const p of room.players.values()) { spawn(room, p); p.alive = true; }
  setPhase(room, 'move', MOVE_MS);
  io.to(room.code).emit('started', { radii: RADII });
}

// Is target t on shooter s's laser line (in front of s)?
function onLine(s, t) {
  if (t === s) return false;
  const dx = Math.cos(s.a), dz = Math.sin(s.a), vx = t.x - s.x, vz = t.z - s.z;
  return vx * dx + vz * dz > 0 && Math.abs(vx * dz - vz * dx) < PLAYER_R;
}

// Every alive shooter fires along its facing; everyone on a line dies (simultaneous, lasers pierce).
function resolveFire(room) {
  const alive = alivePlayers(room);
  const killed = new Set();
  const shots = alive.map(s => ({ id: s.id, x: s.x, z: s.z, a: s.a, color: s.color }));
  for (const s of alive) for (const t of alive) if (onLine(s, t)) killed.add(t.id);
  for (const id of killed) room.players.get(id).alive = false;
  room.lastKills = killed.size;
  io.to(room.code).emit('fire', { shots, killed: [...killed] });
}

function checkWin(room) {
  const alive = alivePlayers(room);
  if (alive.length > (room.solo ? 0 : 1)) return false;
  room.winner = alive[0] ? alive[0].name : null;
  setPhase(room, 'over', OVER_MS);
  io.to(room.code).emit('over', { winner: room.winner });
  return true;
}

function tick(room) {
  const now = Date.now();
  if (room.shrinkAt && now >= room.shrinkAt) {
    room.shrinkAt = 0;
    room.ringIndex++;
    const R = RADII[room.ringIndex];
    const fell = [];
    for (const p of alivePlayers(room)) {
      if (Math.hypot(p.x, p.z) > R - PLAYER_R * 0.5) { p.alive = false; fell.push({ id: p.id, x: p.x, z: p.z }); }
    }
    io.to(room.code).emit('shrink', { ringIndex: room.ringIndex, fell });
    if (checkWin(room)) return;
  }
  if (!room.phaseEnd || now < room.phaseEnd) return;
  if (room.phase === 'over') toLobby(room);
  else if (room.phase === 'move') setPhase(room, 'lock', LOCK_MS);
  else if (room.phase === 'lock') { resolveFire(room); setPhase(room, 'fire', FIRE_MS); }
  else if (room.phase === 'fire') {
    if (checkWin(room)) return;
    setPhase(room, 'move', MOVE_MS);
    if (room.lastKills === 0 && room.ringIndex < RADII.length - 1) room.shrinkAt = now + SHRINK_WARN_MS;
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
    players: [...room.players.values()].map(p => {
      const o = { id: p.id, name: p.name, color: p.color, alive: p.alive };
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
    const p = { id: socket.id, name: cleanName(name), color, x: 0, z: 0, a: 0, alive: false, lastShot: 0 };
    spawn(r, p);
    r.players.set(socket.id, p);
    room = r;
    socket.join(r.code);
    socket.emit('joined', { code: r.code, id: socket.id, radii: RADII });
    io.to(r.code).emit('feed', { name: p.name, color, kind: 'joined' });
  }

  socket.on('create', ({ name } = {}) => {
    if (room) return;
    const code = makeCode();
    const r = { code, hostId: socket.id, phase: 'lobby', phaseEnd: 0, ringIndex: 0, shrinkAt: 0, players: new Map(), winner: null };
    rooms.set(code, r);
    enter(r, name);
  });

  socket.on('join', ({ code, name } = {}) => {
    if (room) return;
    const r = rooms.get(String(code || '').toUpperCase().trim());
    if (!r) return socket.emit('err', 'No game with that code');
    enter(r, name);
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
    if (lobby || (p.alive && room.phase === 'move')) {
      const R = RADII[room.ringIndex] - PLAYER_R, d = Math.hypot(x, z);
      const k = d > R ? R / d : 1;
      p.x = x * k; p.z = z * k;
    }
    if (lobby || (p.alive && (room.phase === 'move' || room.phase === 'lock'))) p.a = a;
  });

  // Waiting-room lasers: just for fun, hits only flash the target.
  socket.on('shoot', () => {
    const p = room && room.players.get(socket.id);
    const now = Date.now();
    if (!p || room.phase !== 'lobby' || now - p.lastShot < LOBBY_SHOT_MS) return;
    p.lastShot = now;
    const hit = [...room.players.values()].filter(t => onLine(p, t)).map(t => t.id);
    io.to(room.code).emit('pew', { shot: { id: p.id, x: p.x, z: p.z, a: p.a, color: p.color }, hit });
  });

  // Leave button (stays connected, can create/join again) and closing the tab both end up here.
  function leaveRoom() {
    const r = room, p = r && r.players.get(socket.id);
    if (!p) return;
    room = null;
    socket.leave(r.code);
    r.players.delete(socket.id);
    io.to(r.code).emit('feed', { name: p.name, color: p.color, kind: 'left' });
    if (r.players.size === 0) return rooms.delete(r.code);
    if (r.hostId === socket.id) r.hostId = r.players.keys().next().value;
    if (!['lobby', 'over'].includes(r.phase)) checkWin(r);
  }
  socket.on('leave', leaveRoom);
  socket.on('disconnect', leaveRoom);
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Blindfire running on http://localhost:${PORT}`));
