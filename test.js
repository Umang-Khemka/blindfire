// Self-check: 2 bots, A aims at B -> B eliminated at fire, A wins. Run with the server up: node test.js
const { io } = require('socket.io-client');
const assert = require('assert');
const URL = process.env.URL || 'http://localhost:3000';
const a = io(URL), b = io(URL);
let stA, stB, started = false;
a.on('state', s => (stA = s));
b.on('state', s => (stB = s));

const feed = [];
a.on('feed', f => feed.push(`${f.name} ${f.kind}`));

// Solo start must work, and leaving must announce "left" to the room.
const solo = io(URL), watcher = io(URL);
solo.emit('create', { name: 'Solo' });
solo.on('joined', ({ code }) => {
  solo.emit('start');
  solo.on('started', () => watcher.emit('join', { code, name: 'Watcher' }));
});
watcher.on('joined', () => setTimeout(() => solo.disconnect(), 200));
const soloDone = new Promise(res => watcher.on('feed', f => f.kind === 'left' && f.name === 'Solo' && res()));

a.emit('create', { name: 'Alice' });
a.on('joined', ({ code }) => b.emit('join', { code, name: 'Bob' }));
// Waiting room: both move, Bob shoots Alice -> pew reports the hit, nobody dies.
b.on('joined', () => {
  // Settings: only the host, only allowed values.
  b.emit('settings', { key: 'speed', value: 8 });      // not host -> ignored
  a.emit('settings', { key: 'moveSec', value: 999 });  // not an option -> ignored
  a.emit('settings', { key: 'pierce', value: false }); // valid
  a.emit('settings', { key: 'arena', value: 1.25 });   // valid, resizes the arena
  a.emit('input', { x: 0, z: 0, a: 0 });
  b.emit('input', { x: 5, z: 0, a: Math.PI });
  setTimeout(() => b.emit('shoot'), 200);
});
let pewOk = false;
a.on('pew', ({ hit }) => {
  assert.deepStrictEqual(hit, [a.id], 'lobby laser should hit Alice');
  const st = stA.settings;
  assert.strictEqual(st.speed, 6, 'non-host cannot change settings');
  assert.strictEqual(st.moveSec, 15, 'invalid value rejected');
  assert.strictEqual(st.pierce, false);
  assert.strictEqual(stA.radii[0], 22.5, 'arena size scales the rings');
  // Looks: Bob can't take Alice's color, but can take a free one and a hat. Emotes reach the room.
  const aliceColor = stA.players.find(p => p.id === a.id).color;
  b.emit('look', { color: aliceColor });
  b.emit('look', { color: '#12a594', hat: 'crown' });
  b.emit('emote', 2);
  setTimeout(() => {
    const bob = stA.players.find(p => p.id === b.id);
    assert.strictEqual(bob.color, '#12a594', 'free color taken, taken color refused');
    assert.strictEqual(bob.hat, 'crown');
    assert.deepStrictEqual(emotes, [{ id: b.id, i: 2 }], 'emote broadcast');
    pewOk = true;
    a.emit('start');
  }, 300);
});
const emotes = [], ripples = [];
a.on('emote', e => emotes.push(e));
a.on('ripple', r => ripples.push(r));

a.on('started', () => {
  started = true;
  setTimeout(() => {
    const meB = stB.players.find(p => p.id === b.id);
    // Hidden check: A must not see B's position during the move phase
    assert.strictEqual(stA.players.find(p => p.id === b.id).x, undefined, 'B should be hidden from A');
    a.emit('input', { x: 0, z: 0, a: 0 });   // A at centre, facing +x
    b.emit('input', { x: 5, z: 0.2, a: Math.PI / 2 }); // B on A's line, facing away
    b.emit('input', { x: 8, z: 0.2, a: Math.PI / 2 }); // walks 3 units: must leave a footstep ripple
    console.log('positions set, waiting for fire...', meB.name);
  }, 500);
});

// Lock grace: moves still in flight when the lock starts are accepted, but only a short walking distance.
let lockSent = false;
b.on('state', st => {
  if (st.phase !== 'lock' || lockSent) return;
  lockSent = true;
  b.emit('input', { x: 8.4, z: 0.2, a: Math.PI / 2 });  // Bob's real final spot, arriving just after the lock
  a.emit('input', { x: -20, z: 0, a: 0 });             // Alice tries to teleport 20 units: capped
});

a.on('fire', ({ killed, kills, shots }) => {
  const shotOf = id => shots.find(s => s.id === id);
  assert.ok(Math.abs(shotOf(b.id).x - 8.4) < 0.01, 'final spot sent right after the lock is used for firing');
  const ax = shotOf(a.id).x;
  assert.ok(ax < 0 && ax > -4, `late move capped to a short walk (got ${ax})`);
  assert.deepStrictEqual(killed, [b.id], 'only B should die');
  assert.deepStrictEqual(kills, [{ by: a.id, victim: b.id }], 'kill feed: Alice zapped Bob');
  assert.ok(ripples.some(r => Math.abs(r.x - 8) < 0.01), 'walking left a ripple');
});
a.on('over', ({ winner }) => {
  console.log('winner:', winner);
  assert.strictEqual(winner, 'Alice');
  assert.ok(feed.includes('Bob joined'), 'feed should announce Bob joined');
  assert.ok(pewOk);
  // After the winner screen everyone is back in the roamable waiting room.
  setTimeout(() => {
    assert.strictEqual(stA.phase, 'lobby');
    const alice = stA.players.find(p => p.id === a.id);
    assert.strictEqual(alice.wins, 1, 'scoreboard: Alice has 1 win');
    assert.strictEqual(alice.kills, 1, 'scoreboard: Alice has 1 kill');
    assert.ok(stA.players.every(p => p.x !== undefined), 'everyone visible in waiting room');
    soloDone.then(() => { console.log('PASS'); process.exit(0); });
  }, 5600);
});
setTimeout(() => { console.error('TIMEOUT', started); process.exit(1); }, 45000);

