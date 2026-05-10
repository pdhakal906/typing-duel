# ⌨️ TYPING DUEL — LAN Multiplayer Typing Game

A real-time 2-player typing race game over your local network. Built with Node.js + WebSockets.

---

## 🚀 Quick Start

### Prerequisites
- [Node.js](https://nodejs.org/) v14 or newer

### Install & Run

```bash
# 1. Install dependencies
npm install

# 2. Start the server
node server.js
```

The terminal will display:
```
╔════════════════════════════════════════╗
║         TYPING DUEL SERVER             ║
╠════════════════════════════════════════╣
║  Local:   http://localhost:3000        ║
║  Network: http://192.168.x.x:3000     ║
║                                        ║
║  Share the Network URL with Player 2!  ║
╚════════════════════════════════════════╝
```

### Multiplayer Setup

| Player | Action |
|--------|--------|
| **Player 1 (host)** | Open `http://localhost:3000` in browser |
| **Player 2** | Open `http://192.168.x.x:3000` (shown in terminal) in browser |

> Both players must be on the **same WiFi / LAN network**.

---

## 🎮 How to Play

1. **Enter your name** and a **Room ID** (use the same Room ID on both devices)
2. Click **CONNECT & READY**
3. When both players join, a **3-2-1-GO!** countdown begins
4. A sentence appears — **type it as fast and accurately as possible**
5. First to complete the sentence wins the round
6. **Best of 3 rounds** wins the match

---

## 🎯 Difficulty Levels

| Level | Description |
|-------|-------------|
| **Easy** | Short pangrams and simple sentences (~40–60 chars) |
| **Medium** | Motivational quotes and longer phrases (~80–120 chars) |
| **Hard** | Technical and complex sentences with long words (~130–180 chars) |

---

## 🏗️ Architecture

```
typing-duel/
├── server.js          # Node.js WebSocket server
├── client/
│   └── index.html     # Single-file client (HTML + CSS + JS)
└── package.json
```

**Server responsibilities:**
- Accepts WebSocket connections
- Manages game rooms (up to 2 players each)
- Sends countdown & sentence to both players simultaneously
- Validates progress server-side (anti-cheat)
- Calculates WPM & accuracy
- Determines round/match winners
- Handles disconnections gracefully

**Client responsibilities:**
- Renders the sentence with character-level feedback
- Captures keystrokes and sends progress updates
- Displays opponent progress in real-time
- Shows live WPM, accuracy, and progress bars

---

## ⚙️ Game Mechanics

- **Character-by-character validation** — errors are highlighted in red
- **Backspace** works normally
- **Anti-cheat** — server validates all progress, ignores impossible completions
- **WPM calculation** — based on characters typed ÷ 5 ÷ elapsed minutes
- **Accuracy** — correct characters ÷ total typed × 100

---

## 🔧 Configuration

Edit the top of `server.js` to customize:

```js
const SENTENCES = { easy: [...], medium: [...], hard: [...] }
// Add your own sentences here!
```

Change default port:
```bash
PORT=8080 node server.js
```

---

## 🌐 Optional: Public Play (Port Forwarding)

To play over the internet (not just LAN):
1. Forward port 3000 on your router to your machine's local IP
2. Share your public IP with friends
3. They connect to `http://YOUR_PUBLIC_IP:3000`

---

## 📦 Dependencies

- [`ws`](https://github.com/websockets/ws) — WebSocket server
- [`express`](https://expressjs.com/) — Static file serving

---

## 🗺️ Roadmap / Optional Enhancements

- [ ] Power-ups (slow opponent, blur screen)
- [ ] Sound effects (keystrokes, win/lose jingle)
- [ ] Persistent leaderboard
- [ ] Custom sentence input
- [ ] Mobile keyboard optimization
- [ ] Spectator mode
- [ ] Chat between rounds
