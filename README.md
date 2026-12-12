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

## Features

- **Hide and shoot blind:** everyone is invisible while moving, then every gun fires at once
- **A crumbling sky arena:** the outer ring breaks off and falls into the clouds when nobody is hit
- **Footstep ripples:** walking while hidden leaves ripples on the floor that give you away
- **Rooms with a code:** a free-roam waiting room with practice lasers, a join/leave feed, and a host who starts whenever they're ready
- **Host game settings:** speed, aim speed, phase times, laser width, piercing, arena size, when the edge falls, footsteps
- **Scoreboard and kill feed:** wins and kills for each player across games, and "Riya zapped Kabir" after every fire
- **Room chat:** once you're out, your messages only reach other spectators, so nobody can give away where the living are hiding
- **Friends:** a friend code for each browser, online status, one-click Join, and invites. No account needed
- **Looks and emotes:** 12 colors, 6 hats, and 6 emotes
- **Music and sound:** a groove in the menu and a quieter, tense track during rounds, all synthesized in the browser
- **How to play:** a short illustrated guide for first-time players

## How to play

1. One player **creates a game** and shares the 4-letter code. Friends **join** with the code and a display name.
2. In the **waiting room** everyone can walk around and fire practice lasers. Nobody is eliminated there. The host starts the game whenever they're ready, even alone.
3. Each round has three phases:

| Phase | Time | What happens |
| --- | --- | --- |
| Hide and aim | 15 s by default | Move and aim. You can only see yourself, but walking leaves ripples on the floor that everyone can see. Standing still keeps you hidden. |
| Locked | 4 s by default | You can't move, but you can still turn your gun. |
| Fire | 4 s | Every gun fires along the way it's facing. Everyone is revealed, and anyone in a beam's path is out. By default beams go through every player in their line. |

4. **If nobody is hit**, the outer ring of the arena glows, trembles and falls away during the next round. Anyone still standing on it falls too. The arena can shrink four times.
5. **The last player standing wins.** After the winner screen, everyone goes back to the waiting room.

Eliminated players keep watching and can see where everyone is. After every fire, the feed shows who zapped whom.

New players see a short illustrated **How to play** guide the first time they enter a waiting room. It can be reopened from the menu or the waiting room.

### In the waiting room

- **Players:** a scoreboard of wins and kills for each player, kept for as long as the room stays open, so you can play best-of-five.
- **Look:** pick any free color and a hat (cap, crown, party hat, halo or antenna).
- **Settings:** the host's game settings (below).
- **Emotes:** press <kbd>1</kbd>–<kbd>6</kbd> or click the emote bar to show a bubble above your character. Emotes work in the waiting room and on the winner screen, not while hiding.

### Chat

Press <kbd>Enter</kbd> to chat with your room, <kbd>Enter</kbd> again to send, <kbd>Esc</kbd> to cancel. In the waiting room and on the winner screen everyone sees everything. During a game, living players reach everyone, but eliminated players and spectators reach only each other, so they can't tip anyone off.

### Friends

Open the **friends** button next to the music button.

- Each browser gets its own friend code, like `BF-7K3QXM`. Share it, or press **Add friend** next to someone in a room's player list.
- They get a request and accept it. Both of you need the game open at the time.
- Your list shows who is online and which room they're in. **Join** takes you to their room, and **Invite** sends them a card to join yours.
- Friends are saved in your browser, with no account. A different browser or device starts with an empty list and a new code. Clearing site data removes them too.
- Only people who have you on their list too can see whether you're online.

### Game settings

Before each game, the host can change these in the waiting room. Everyone sees the choices, and they're locked once the game starts.

| Setting | Options (default in bold) |
| --- | --- |
| Move speed | Slow, **Normal**, Fast |
| Aim speed | Heavy, Smooth, **Instant**. How fast your gun can turn toward the mouse |
| Hide time | 10s, **15s**, 20s, 30s |
| Lock time | 2s, **4s**, 6s |
| Laser width | Thin, **Normal**, Wide. How close to a beam counts as a hit |
| Lasers | **Pierce** (hits everyone in the line), First hit (stops at the nearest player) |
| Arena | Small, **Medium**, Large |
| Edge falls | **No hits** (only after a round where nobody was hit), Every round |
| Footsteps | **Ripples** (walking while hidden leaves ripples), Silent |

### Controls

| Key | Action |
| --- | --- |
| <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> / arrow keys | Move |
| Mouse | Aim |
| Click / <kbd>Space</kbd> | Practice shot (waiting room only) |
| <kbd>1</kbd>–<kbd>6</kbd> | Emotes (waiting room and winner screen) |
| <kbd>Enter</kbd> | Chat |
| Speaker button (top left) | Music on/off |

## Screenshots

| Menu | Waiting room |
| --- | --- |
| ![Menu with the arena floating above the clouds](docs/menu.png) | ![Waiting room with three players showing emotes, and the Look tab open](docs/waiting-room.png) |
| **Footstep ripples** | **How to play** |
| ![A hidden player's footsteps leaving a trail of ripples during a round](docs/footsteps.png) | ![The four-step how-to-play guide](docs/how-to-play.png) |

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

- **Server** (`server.js`): Node.js, Express and Socket.IO. It runs the rooms, the round timers, hit detection, the shrinking arena, game settings and the scoreboard. While players are hiding, each one is sent only their own position, so nobody can find hidden players by reading network traffic.
- **Client** (`public/`): plain HTML, CSS and [Three.js](https://threejs.org), with no build step. It draws the sky, the clouds, the stone-and-brass arena, the characters and their hats, the lasers, the ripples and the falling pieces.
- **Music and sound:** synthesized live with the Web Audio API, so there are no audio files. The menu and waiting room play a laid-back groove. During a round a quieter, tense track takes over, so the laser sounds stay on top. Leaving a room doesn't reload the page, so the music keeps playing.

```
server.js          rooms, game loop, hit detection, settings, scores
test.js            bot test: settings, looks, emotes, hiding, ripples, a full round, scores
render.yaml        Render deployment config
public/
  index.html       menu, waiting room, game bar, how-to-play guide
  style.css        interface styles
  game.js          3D scene, input, networking, music
  favicon.svg      logo
docs/              README screenshots
```

### Tuning

Most rules are game settings the host picks in the waiting room (see above). To add options or change the defaults, edit `SETTING_OPTIONS` at the top of `server.js`; the first value in each list is the default. Add the matching button in the `SETTINGS` list in `public/game.js`.

Other constants at the top of `server.js` include the arena rings at each stage (`RADII`), the fire and winner-screen lengths, and `MAX_PLAYERS` (12).

### Tests

With the server running in one terminal:

```bash
npm test
```

Two bot players join a room. The test checks who hears spectator chat, friend requests, status and invites, host-only settings, colors and hats, emotes, that hidden players aren't revealed, that waiting-room shots register a hit, footstep ripples, that a laser eliminates the right player with the kill reported, the winner, the scoreboard, and that everyone returns to the waiting room. It takes about 25 seconds.

## Known limits

- Each player's browser reports its own position, and the server only keeps it inside the arena. That's fine among friends, but a modified client could cheat.
- Players who join mid-game watch until the next game starts.
