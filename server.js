require("dotenv").config();
const crypto = require("crypto");
const { MongoClient } = require("mongodb");
const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const path = require("path");
const os = require("os");

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// ─── MongoDB ──────────────────────────────────────────────────────────────
const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017";
const DB_NAME = "typing_duel";

const mongo = new MongoClient(MONGO_URI);

let playersCollection;
let matchHistoryCollection;

async function connectMongo() {
  await mongo.connect();

  const db = mongo.db(DB_NAME);
  playersCollection = db.collection("players");
  matchHistoryCollection = db.collection("match_history");

  await playersCollection.createIndex({ name: 1 }, { unique: true });
  await playersCollection.createIndex({ sessionKey: 1 });
  await matchHistoryCollection.createIndex({ timestamp: -1 });
  await matchHistoryCollection.createIndex({ playerName: 1 });
  await matchHistoryCollection.createIndex({ isWinner: 1 });

  console.log("[mongo] Connected");
}

connectMongo().catch((err) => {
  console.error("[mongo] Failed to connect:", err);
  process.exit(1);
});

app.use(express.static(__dirname));
app.use(express.json());

// ─── API Routes ───────────────────────────────────────────────────────────────

// Get player stats and recent games
app.get("/api/player-stats/:name", async (req, res) => {
  try {
    const playerName = req.params.name;
    const games = await matchHistoryCollection
      .find({ playerName })
      .sort({ timestamp: -1 })
      .limit(100)
      .toArray();

    if (games.length === 0) {
      return res.json({
        playerName,
        totalGames: 0,
        wins: 0,
        avgWPM: 0,
        avgAccuracy: 0,
        recentGames: [],
        bestWPM: 0,
      });
    }

    const wins = games.filter((g) => g.isWinner).length;
    const avgWPM = Math.round(games.reduce((sum, g) => sum + g.wpm, 0) / games.length);
    const avgAccuracy = Math.round(games.reduce((sum, g) => sum + g.accuracy, 0) / games.length);
    const bestWPM = Math.max(...games.map((g) => g.wpm));

    res.json({
      playerName,
      totalGames: games.length,
      wins,
      winRate: Math.round((wins / games.length) * 100),
      avgWPM,
      avgAccuracy,
      bestWPM,
      recentGames: games.slice(0, 10),
    });
  } catch (err) {
    console.error("[api] Error fetching player stats:", err);
    res.status(500).json({ error: "Failed to fetch stats" });
  }
});

// Get recent games across all players
app.get("/api/recent-games", async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 20;
    const games = await matchHistoryCollection
      .find({})
      .sort({ timestamp: -1 })
      .limit(limit)
      .toArray();

    res.json({ games });
  } catch (err) {
    console.error("[api] Error fetching recent games:", err);
    res.status(500).json({ error: "Failed to fetch games" });
  }
});

// Get best performing players
app.get("/api/best-stats", async (req, res) => {
  try {
    const stats = await matchHistoryCollection
      .aggregate([
        {
          $group: {
            _id: "$playerName",
            totalGames: { $sum: 1 },
            wins: {
              $sum: { $cond: [{ $eq: ["$isWinner", true] }, 1, 0] },
            },
            avgWPM: { $avg: "$wpm" },
            avgAccuracy: { $avg: "$accuracy" },
            bestWPM: { $max: "$wpm" },
          },
        },
        {
          $addFields: {
            winRate: {
              $round: [{ $multiply: [{ $divide: ["$wins", "$totalGames"] }, 100] }, 0],
            },
          },
        },
        { $sort: { bestWPM: -1 } },
        { $limit: 10 },
      ])
      .toArray();

    res.json({ stats });
  } catch (err) {
    console.error("[api] Error fetching best stats:", err);
    res.status(500).json({ error: "Failed to fetch stats" });
  }
});


// ─── Sentence Cache ───────────────────────────────────────────────────────────
// We cache fetched sentences so we don't hammer APIs on every round
const sentenceCache = {
  easy: [],
  medium: [],
  hard: [],
};

const CACHE_TARGET = 20; // Keep ~20 sentences per difficulty ready

// Difficulty → API config
// We use two free APIs:
//   • quotable.io  – real quotes, filterable by length
//   • random-word-api + glue – for when quotable is down (fallback)
const QUOTABLE_LENGTH = {
  easy: { minLength: 40, maxLength: 80 },
  medium: { minLength: 100, maxLength: 200 },
  hard: { minLength: 201, maxLength: 400 },
};

async function fetchQuotable(difficulty) {
  const { minLength, maxLength } = QUOTABLE_LENGTH[difficulty];
  const url = `https://api.quotable.io/quotes/random?limit=5&minLength=${minLength}&maxLength=${maxLength}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`quotable HTTP ${res.status}`);
  const data = await res.json();
  // data is an array of quote objects
  return data.map((q) => `${q.content} — ${q.author}`);
}

// Fallback: Wikiquote random page via Wikipedia summary API (plain English)
async function fetchWikipediaSentence() {
  const res = await fetch(
    "https://en.wikipedia.org/api/rest_v1/page/random/summary",
  );
  if (!res.ok) throw new Error(`wiki HTTP ${res.status}`);
  const data = await res.json();
  // extract a sentence of reasonable length from the extract
  const sentences = (data.extract || "").match(/[^.!?]+[.!?]+/g) || [];
  return sentences.filter((s) => s.trim().length > 40 && s.trim().length < 350);
}

async function replenishCache(difficulty) {
  if (sentenceCache[difficulty].length >= CACHE_TARGET) return;

  try {
    const sentences = await fetchQuotable(difficulty);
    sentenceCache[difficulty].push(...sentences);
    console.log(
      `[cache] ${difficulty}: +${sentences.length} (total ${sentenceCache[difficulty].length})`,
    );
  } catch (err) {
    console.warn(
      `[cache] quotable failed for ${difficulty}: ${err.message}. Trying Wikipedia fallback…`,
    );
    try {
      const fallback = await fetchWikipediaSentence();
      sentenceCache[difficulty].push(...fallback);
      console.log(`[cache] ${difficulty} fallback: +${fallback.length}`);
    } catch (err2) {
      console.warn(`[cache] fallback also failed: ${err2.message}`);
    }
  }
}

// Pre-warm cache at startup
async function warmCache() {
  console.log("[cache] Warming sentence cache from API…");
  await Promise.allSettled([
    replenishCache("easy"),
    replenishCache("medium"),
    replenishCache("hard"),
  ]);
  console.log("[cache] Warm-up done.");
}

warmCache();

// ─── Game State ───────────────────────────────────────────────────────────────
let gameRooms = {};
let playerRooms = {};

function getClientIP(req) {
  return (
    req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
    req.socket.remoteAddress ||
    "unknown"
  );
}

async function findPlayerByIdentity(ip, sessionKey) {
  if (!sessionKey) return null;

  return await playersCollection.findOne({
    ip,
    sessionKey,
  });
}

function getLocalIP() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === "IPv4" && !iface.internal) return iface.address;
    }
  }
  return "localhost";
}

function createRoom(roomId) {
  return {
    id: roomId,
    players: [],
    sentence: "",
    difficulty: "medium",
    state: "waiting", // waiting | countdown | playing | finished
    round: 1,
    maxRounds: 3,
    scores: {},
    startTime: null,
  };
}

async function getRandomSentence(difficulty = "medium") {
  // Replenish in background if running low
  if (sentenceCache[difficulty].length < 5) {
    replenishCache(difficulty).catch(() => {});
  }

  if (sentenceCache[difficulty].length > 0) {
    // Pop a random item from cache
    const idx = Math.floor(Math.random() * sentenceCache[difficulty].length);
    const [sentence] = sentenceCache[difficulty].splice(idx, 1);
    return sentence;
  }

  // Cache empty and API unavailable — fetch directly (blocking)
  try {
    const sentences = await fetchQuotable(difficulty);
    if (sentences.length > 0) {
      sentenceCache[difficulty].push(...sentences.slice(1));
      return sentences[0];
    }
  } catch (_) {}

  // Last resort hardcoded fallback (one per difficulty)
  const fallbacks = {
    easy: "The quick brown fox jumps over the lazy dog.",
    medium: "The only way to do great work is to love what you do.",
    hard: "Epistemological relativism challenges the notion of objective truth by suggesting that knowledge is contingent upon cultural and historical contexts.",
  };
  return fallbacks[difficulty] || fallbacks.medium;
}

async function startGame(room) {
  room.sentence = await getRandomSentence(room.difficulty);
  room.state = "playing";
  room.startTime = Date.now();

  room.players.forEach((p) => {
    p.progress = 0;
    p.typed = "";
    p.wpm = 0;
    p.accuracy = 100;
    p.finished = false;
    p.finishTime = null;
  });

  broadcastAll(room, {
    type: "game_start",
    sentence: room.sentence,
    round: room.round,
    maxRounds: room.maxRounds,
  });
}

function calculateWPM(typed, startTime) {
  const elapsed = (Date.now() - startTime) / 1000 / 60;
  const words = typed.length / 5;
  return elapsed > 0 ? Math.round(words / elapsed) : 0;
}

function calculateAccuracy(typed, sentence) {
  if (typed.length === 0) return 100;
  let correct = 0;
  for (let i = 0; i < typed.length; i++) {
    if (typed[i] === sentence[i]) correct++;
  }
  return Math.round((correct / typed.length) * 100);
}

function checkWinner(room) {
  const finished = room.players.filter((p) => p.finished);
  if (finished.length === 0) return null;
  finished.sort((a, b) => a.finishTime - b.finishTime);
  return finished[0];
}

async function endRound(room, winner) {
  room.state = "round_end";

  if (winner) {
    room.scores[winner.id] = (room.scores[winner.id] || 0) + 1;
  }

  const stats = room.players.map((p) => ({
    id: p.id,
    name: p.name,
    wpm: p.wpm,
    accuracy: p.accuracy,
    progress: p.progress,
    finished: p.finished,
    score: room.scores[p.id] || 0,
  }));

  // Store match history for each player
  const historyRecords = room.players.map((p) => ({
    playerId: p.id,
    playerName: p.name,
    roomId: room.id,
    round: room.round,
    maxRounds: room.maxRounds,
    winner: winner ? { id: winner.id, name: winner.name } : null,
    isWinner: winner ? winner.id === p.id : false,
    wpm: p.wpm,
    accuracy: p.accuracy,
    wrongCount: Math.max(0, p.typed.length - Array.from(p.typed).filter((c, i) => c === room.sentence[i]).length),
    progress: p.progress,
    timestamp: new Date(),
  }));

  try {
    await matchHistoryCollection.insertMany(historyRecords);
  } catch (err) {
    console.error("[history] Failed to store match history:", err);
  }

  broadcastAll(room, {
    type: "round_end",
    winner: winner ? { id: winner.id, name: winner.name } : null,
    stats,
    round: room.round,
    maxRounds: room.maxRounds,
    scores: room.scores,
  });

  const targetWins = Math.ceil(room.maxRounds / 2);
  const leadingScore = Math.max(...Object.values(room.scores), 0);

  if (leadingScore >= targetWins || room.round >= room.maxRounds) {
    setTimeout(() => endMatch(room), 3000);
  } else {
    room.round++;
    setTimeout(() => startCountdown(room), 5000);
  }
}

function endMatch(room) {
  const scores = room.scores;
  let matchWinner = null;
  let maxScore = -1;

  room.players.forEach((p) => {
    const score = scores[p.id] || 0;
    if (score > maxScore) {
      maxScore = score;
      matchWinner = p;
    } else if (score === maxScore) {
      matchWinner = null;
    }
  });

  broadcastAll(room, {
    type: "match_end",
    winner: matchWinner ? { id: matchWinner.id, name: matchWinner.name } : null,
    scores,
    players: room.players.map((p) => ({ id: p.id, name: p.name })),
  });

  setTimeout(() => {
    room.state = "waiting";
    room.round = 1;
    room.scores = {};
    room.players.forEach((p) => {
      p.ready = false;
      p.progress = 0;
    });
    broadcastAll(room, {
      type: "lobby",
      players: room.players.map((p) => ({ id: p.id, name: p.name })),
    });
  }, 8000);
}

function broadcast(room, message, excludeId = null) {
  room.players.forEach((player) => {
    if (player.id !== excludeId && player.ws.readyState === WebSocket.OPEN) {
      player.ws.send(JSON.stringify(message));
    }
  });
}

function broadcastAll(room, message) {
  broadcast(room, message);
}

function send(ws, message) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

function startCountdown(room) {
  room.state = "countdown";
  broadcastAll(room, { type: "countdown", count: 3 });

  let count = 2;
  const interval = setInterval(() => {
    if (count > 0) {
      broadcastAll(room, { type: "countdown", count });
      count--;
    } else {
      clearInterval(interval);
      startGame(room); // now async, but fire-and-forget is fine here
    }
  }, 1000);
}

// ─── WebSocket Connection Handler ─────────────────────────────────────────────
wss.on("connection", async (ws, req) => {
  const playerId = Math.random().toString(36).substr(2, 9);
  ws.playerId = playerId;
  ws.clientIP = getClientIP(req);

  send(ws, { type: "connected", id: playerId });

  ws.on("message", async (data) => {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }

    const room = playerRooms[playerId]
      ? gameRooms[playerRooms[playerId]]
      : null;
    const player = room ? room.players.find((p) => p.id === playerId) : null;

    switch (msg.type) {
      case "join": {
        const roomId = msg.roomId || "default";

        if (!gameRooms[roomId]) {
          gameRooms[roomId] = createRoom(roomId);
        }

        const targetRoom = gameRooms[roomId];

        if (targetRoom.players.length >= 10) {
          send(ws, {
            type: "error",
            message: "Room is full! (Max 10 players)",
          });
          return;
        }

        const sessionKey = msg.sessionKey;
        let playerRecord = await findPlayerByIdentity(ws.clientIP, sessionKey);

        let finalName;

        // Existing player
        if (playerRecord) {
          finalName = playerRecord.name;
        } else {
          const requestedName = (msg.name || "").trim();

          if (!requestedName) {
            send(ws, {
              type: "error",
              message: "Name is required",
            });
            return;
          }

          // validation
          if (!/^[a-zA-Z0-9 _-]{2,20}$/.test(requestedName)) {
            send(ws, {
              type: "error",
              message: "Invalid name",
            });
            return;
          }

          // duplicate prevention
          const existingName = await playersCollection.findOne({
            name: {
              $regex: `^${requestedName}$`,
              $options: "i",
            },
          });

          if (existingName) {
            send(ws, {
              type: "error",
              message: "Name already taken",
            });
            return;
          }

          const newSessionKey = crypto.randomUUID();

          playerRecord = {
            ip: ws.clientIP,
            sessionKey: newSessionKey,
            name: requestedName,
            createdAt: new Date(),
          };

          await playersCollection.insertOne(playerRecord);

          finalName = requestedName;

          send(ws, {
            type: "session_created",
            sessionKey: newSessionKey,
            name: finalName,
          });
        }

        const newPlayer = {
          id: playerId,
          ws,
          name: finalName,
          progress: 0,
          typed: "",
          wpm: 0,
          accuracy: 100,
          finished: false,
          finishTime: null,
          ready: false,
        };

        targetRoom.players.push(newPlayer);
        playerRooms[playerId] = roomId;

        send(ws, {
          type: "joined",
          id: playerId,
          roomId,
          name: finalName,
          players: targetRoom.players.map((p) => ({
            id: p.id,
            name: p.name,
          })),
        });

        broadcast(
          targetRoom,
          {
            type: "player_joined",
            player: {
              id: playerId,
              name: finalName,
            },
            players: targetRoom.players.map((p) => ({
              id: p.id,
              name: p.name,
            })),
          },
          playerId,
        );

        if (targetRoom.players.length >= 2 && targetRoom.state === "waiting") {
          if (targetRoom.startTimer) {
            clearTimeout(targetRoom.startTimer);
          }

          broadcastAll(targetRoom, {
            type: "lobby_update",
            message: `Starting in 10s… (${targetRoom.players.length} players)`,
            countdown: 10,
          });

          targetRoom.startTimer = setTimeout(() => {
            if (
              targetRoom.players.length >= 2 &&
              targetRoom.state === "waiting"
            ) {
              startCountdown(targetRoom);
            }
          }, 10000);
        }

        break;
      }

      case "start_game": {
        if (!room || room.state !== "waiting") return;
        if (room.players.length < 2) {
          send(ws, {
            type: "error",
            message: "Need at least 2 players to start!",
          });
          return;
        }
        if (room.startTimer) clearTimeout(room.startTimer);
        startCountdown(room);
        break;
      }

      case "progress": {
        if (!room || !player || room.state !== "playing") return;

        const typed = msg.typed || "";
        const sentence = room.sentence;

        let validTyped = "";
        for (let i = 0; i < typed.length && i < sentence.length; i++) {
          validTyped += typed[i];
        }

        player.typed = validTyped;
        player.progress = Math.round(
          (validTyped.length / sentence.length) * 100,
        );
        player.wpm = calculateWPM(validTyped, room.startTime);
        player.accuracy = calculateAccuracy(validTyped, sentence);

        if (validTyped === sentence && !player.finished) {
          player.finished = true;
          player.finishTime = Date.now();

          broadcast(
            room,
            {
              type: "opponent_progress",
              id: playerId,
              progress: 100,
              wpm: player.wpm,
              accuracy: player.accuracy,
              finished: true,
            },
            playerId,
          );

          const winner = checkWinner(room);
          if (winner) setTimeout(() => endRound(room, winner), 500);
        } else {
          broadcast(
            room,
            {
              type: "opponent_progress",
              id: playerId,
              progress: player.progress,
              wpm: player.wpm,
              accuracy: player.accuracy,
              finished: false,
            },
            playerId,
          );
        }

        send(ws, {
          type: "progress_ack",
          progress: player.progress,
          wpm: player.wpm,
          accuracy: player.accuracy,
        });
        break;
      }

      case "set_difficulty": {
        if (!room || room.state !== "waiting") return;
        room.difficulty = msg.difficulty || "medium";
        broadcastAll(room, {
          type: "difficulty_changed",
          difficulty: room.difficulty,
        });
        break;
      }

      case "chat": {
        if (!room || !player) return;
        broadcast(room, {
          type: "chat",
          name: player.name,
          message: msg.message.substring(0, 200),
        });
        break;
      }
    }
  });

  ws.on("close", () => {
    const roomId = playerRooms[playerId];
    if (roomId && gameRooms[roomId]) {
      const room = gameRooms[roomId];
      room.players = room.players.filter((p) => p.id !== playerId);

      broadcast(room, {
        type: "player_left",
        id: playerId,
        players: room.players.map((p) => ({ id: p.id, name: p.name })),
      });

      if (room.state === "playing" && room.players.length < 2) {
        room.state = "waiting";
        broadcastAll(room, {
          type: "game_paused",
          reason: "Opponent disconnected",
        });
      }

      if (room.players.length === 0) delete gameRooms[roomId];
    }
    delete playerRooms[playerId];
  });
});

const PORT = process.env.PORT || 4000;
server.listen(PORT, "0.0.0.0", () => {
  const localIP = getLocalIP();
  console.log("\n╔════════════════════════════════════════╗");
  console.log("║         TYPING DUEL SERVER             ║");
  console.log("╠════════════════════════════════════════╣");
  console.log(`║  Local:   http://localhost:${PORT}         ║`);
  console.log(`║  Network: http://${localIP}:${PORT}  ║`);
  console.log("║                                        ║");
  console.log("║  Share the Network URL with Player 2!  ║");
  console.log("╚════════════════════════════════════════╝\n");
});
