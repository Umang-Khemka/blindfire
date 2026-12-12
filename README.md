<p align="center">
  <img src="public/favicon.svg" width="72" alt="Blindfire logo">
</p>

<h1 align="center">Blindfire</h1>

<p align="center">
  A multiplayer hide-and-shoot game on an arena floating in the sky.<br>
  Everyone is invisible while they move. When the clock runs out, every gun fires at once.
</p>

<p align="center">
  <a href="https://blindfire.onrender.com"><b>Play now at blindfire.onrender.com</b></a>
</p>

<p align="center">
  <sub>Hosted on Render's free plan. If nobody has played for a while, the first load takes about a minute while the server wakes up.</sub>
</p>

<p align="center">
  <img src="docs/round.png" alt="A round in progress: lasers firing across the stone arena" width="800">
</p>

## How to play

1. One player **creates a game** and shares the 4-letter code. Friends **join** with the code and a display name.
2. In the **waiting room** everyone can walk around and fire practice lasers. Nobody is eliminated there. The host starts the game whenever they're ready, even alone.
3. Each round has three phases:

| Phase | Time | What happens |
| --- | --- | --- |
| Hide and aim | 15 s | Move and aim. You can only see yourself. |
| Locked | 4 s | You can't move, but you can still turn your gun. |
| Fire | 4 s | Every gun fires along the way it's facing. Everyone is revealed, and anyone in a beam's path is out. Beams go through every player in their line. |

4. **If nobody is hit**, the outer ring of the arena glows, trembles and falls away during the next round. Anyone still standing on it falls too. The arena can shrink four times.
5. **The last player standing wins.** After the winner screen, everyone goes back to the waiting room.

Eliminated players keep watching and can see where everyone is.

### Controls

| Key | Action |
| --- | --- |
| <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> / arrow keys | Move |
| Mouse | Aim |
| Click / <kbd>Space</kbd> | Practice shot (waiting room only) |
| Speaker button (top left) | Music on/off |

## Screenshots

| Menu | Waiting room |
| --- | --- |
| ![Menu with the arena floating above the clouds](docs/menu.png) | ![Waiting room with players walking around](docs/waiting-room.png) |

## Run it locally

You need [Node.js](https://nodejs.org) 18 or newer.

```bash
git clone https://github.com/Umang-Khemka/blindfire.git
cd blindfire
npm install
npm start
```

Open **http://localhost:3000**. To try it alone, open two browser tabs and join one from the other.

### Play with friends on the same Wi-Fi

1. Find your computer's local IP address (`ipconfig` on Windows, `ifconfig` or `ip a` on macOS/Linux), for example `192.168.1.5`.
2. Friends open `http://192.168.1.5:3000` in their browser.
3. If your firewall asks, allow Node.js on private networks.

The server uses port `3000` by default. Set the `PORT` environment variable to change it.

## How it works

- **Server** (`server.js`): Node.js, Express and Socket.IO. It runs the rooms, the round timers, hit detection and the shrinking arena. While players are hiding, each one is sent only their own position, so nobody can find hidden players by reading network traffic.
- **Client** (`public/`): plain HTML, CSS and [Three.js](https://threejs.org), with no build step. It draws the sky, the clouds, the stone-and-brass arena, the characters, the lasers and the falling pieces.
- **Music and sound:** synthesized live with the Web Audio API, so there are no audio files. The menu and waiting room play a calm loop. During a round a quieter, tense track takes over, so the laser sounds stay on top.

```
server.js          rooms, game loop, hit detection
test.js            bot test: hiding, waiting-room shots, a full round, the winner
public/
  index.html       menu, waiting room, game bar
  style.css        interface styles
  game.js          3D scene, input, networking
  favicon.svg      logo
```

### Tuning

Phase lengths, arena sizes and player limits are constants at the top of `server.js`:

```js
const RADII = [18, 14.5, 11, 8, 5.5]; // arena radius at each stage
const MOVE_MS = 15000;                 // hide and aim
const LOCK_MS = 4000;                  // locked, aim only
const FIRE_MS = 4000;                  // lasers and reveal
const MAX_PLAYERS = 12;
```

Movement speed (`SPEED`) is at the top of `public/game.js`.

### Tests

With the server running in one terminal:

```bash
npm test
```

Two bot players join a room. The test checks that hidden players aren't revealed, that waiting-room shots register a hit, that a laser eliminates the right player and the right player wins, and that everyone returns to the waiting room. It takes about 25 seconds.

## Known limits

- Each player's browser reports its own position, and the server only keeps it inside the arena. That's fine among friends, but a modified client could cheat.
- Players who join mid-game watch until the next game starts.
