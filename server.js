const http = require("http");
const fs = require("fs");
const path = require("path");
const express = require("express");
const { Server } = require("socket.io");
const { registerUser, loginUser, createGuestSession, getSession, logoutSession, listRegisteredUsers, deleteRegisteredUser } = require("./src/auth");
const { loadWorldCountries } = require("./src/countriesData");
const { GameEngine, EQUIPMENT_LIST } = require("./src/gameEngine");

const PORT = parseInt(process.env.PORT || "3000", 10);

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// ── 10 Salas Independentes do Jogo (cada uma só começa quando alguém reivindica um país) ──
const rooms = new Map();
for (let i = 1; i <= 10; i++) {
  const id = `sala-${i}`;
  const eng = new GameEngine(io, id, `Sala ${i}`);
  eng.start();
  rooms.set(id, eng);
}

function getRoomsSummary() {
  return Array.from(rooms.values()).map((eng) => ({
    id: eng.roomId,
    name: eng.roomName,
    status: eng.matchStatus,
    remainingSeconds: eng.matchRemainingSeconds,
    playersCount: Array.from(eng.players.values()).filter((p) => p.online && !p.isAI).length,
  }));
}

// ── Rotas de Autenticação Interna (sem provedores externos) ──
app.post("/api/auth/register", async (req, res) => {
  const result = await registerUser(req.body || {});
  if (result.error) return res.status(400).json({ error: result.error });
  res.json(result);
});

app.post("/api/auth/login", async (req, res) => {
  const result = await loginUser(req.body || {});
  if (result.error) return res.status(401).json({ error: result.error });
  res.json(result);
});

app.post("/api/auth/guest", (req, res) => {
  const result = createGuestSession();
  res.json(result);
});

app.get("/api/auth/me", (req, res) => {
  const token = req.headers.authorization?.replace("Bearer ", "");
  const session = getSession(token);
  if (!session) return res.status(401).json({ error: "Não autenticado" });
  res.json({ user: session });
});

app.post("/api/auth/logout", (req, res) => {
  const token = req.headers.authorization?.replace("Bearer ", "");
  logoutSession(token);
  res.json({ ok: true });
});

// ── Contador de Acessos ao Jogo (persistido em data/stats.json) ──
const STATS_FILE = path.join(__dirname, "data", "stats.json");
function loadStats() {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const dir = path.dirname(STATS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(STATS_FILE)) {
      const s = JSON.parse(fs.readFileSync(STATS_FILE, "utf8"));
      if (s.todayDate !== today) {
        s.todayDate = today;
        s.todayVisits = 0;
      }
      return s;
    }
  } catch {}
  return { totalVisits: 0, todayVisits: 0, todayDate: today };
}
let gameStats = loadStats();
function recordGameAccess() {
  const today = new Date().toISOString().slice(0, 10);
  if (gameStats.todayDate !== today) {
    gameStats.todayDate = today;
    gameStats.todayVisits = 0;
  }
  gameStats.totalVisits += 1;
  gameStats.todayVisits += 1;
  try {
    fs.writeFileSync(STATS_FILE, JSON.stringify(gameStats, null, 2), "utf8");
  } catch {}
}

// ── Rota do Mapa Mundial SVG Pré-calculado (100% local, sem CDN) ──
app.get("/api/world-map", (req, res) => {
  recordGameAccess();
  const { svgCountries, biomes } = loadWorldCountries();
  res.json({ svgCountries, biomes, equipmentList: EQUIPMENT_LIST, rooms: getRoomsSummary() });
});

app.get("/api/rooms", (req, res) => {
  res.json({ rooms: getRoomsSummary() });
});

// ── Rotas do Painel Admin (estilo 11hr) ──
const adminTokens = new Set();
const ADMIN_PASS = (process.env.ADMIN_PASSWORD || "admin123").trim();

function requireAdmin(req, res, next) {
  const token = req.headers["x-admin-token"];
  if (!token || !adminTokens.has(token)) {
    return res.status(401).json({ error: "Acesso administrativo não autorizado." });
  }
  next();
}

app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "admin.html"));
});

app.post("/api/admin/login", (req, res) => {
  const { password } = req.body || {};
  if (String(password || "").trim() !== ADMIN_PASS) {
    return res.status(401).json({ error: "Senha de administrador incorreta." });
  }
  const token = `adm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  adminTokens.add(token);
  res.json({ ok: true, token });
});

app.get("/api/admin/overview", requireAdmin, (req, res) => {
  const roomId = req.query.roomId || "sala-1";
  const engine = rooms.get(roomId) || rooms.get("sala-1");
  const roomSummary = getRoomsSummary().map((r) => {
    const eng = rooms.get(r.id);
    const top = eng.getLeaderboard()[0] || null;
    return { ...r, leader: top };
  });

  const countries = Array.from(engine.countries.values()).map((c) => ({
    id: c.id,
    name: c.name,
    ownerName: c.ownerName,
    ownerId: c.ownerId,
    money: Math.round(c.money),
    food: Math.round(c.food),
    population: c.population,
    soldiers: c.soldiers,
    factories: c.factories,
    farms: c.farms,
    defenseBases: c.defenseBases,
    fortifications: c.fortifications,
  }));

  res.json({
    stats: {
      totalVisits: gameStats.totalVisits,
      todayVisits: gameStats.todayVisits,
      onlineNow: userSockets.size,
      totalAccounts: listRegisteredUsers().length,
    },
    rooms: roomSummary,
    currentRoom: {
      id: engine.roomId,
      name: engine.roomName,
      status: engine.matchStatus,
      remainingSeconds: engine.matchRemainingSeconds,
    },
    countries,
    players: Array.from(engine.players.values()),
    registeredUsers: listRegisteredUsers(),
    marketListings: engine.marketListings,
    chatMessages: engine.chatMessages.slice(-40),
  });
});

app.post("/api/admin/user/delete", requireAdmin, (req, res) => {
  const { userId } = req.body || {};
  if (!userId) return res.status(400).json({ error: "userId inválido." });
  deleteRegisteredUser(userId);
  res.json({ ok: true });
});

app.post("/api/admin/room/restart", requireAdmin, (req, res) => {
  const { roomId } = req.body || {};
  const engine = rooms.get(roomId);
  if (!engine) return res.status(404).json({ error: "Sala não encontrada." });
  engine.initMatch();
  engine.emitStateToRoom();
  io.emit("rooms:list", getRoomsSummary());
  res.json({ ok: true });
});

app.post("/api/admin/room/broadcast", requireAdmin, (req, res) => {
  const { roomId, message } = req.body || {};
  const engine = rooms.get(roomId);
  if (!engine || !message) return res.status(400).json({ error: "Sala ou mensagem inválida." });
  engine.emitRoom("game:event", {
    type: "admin",
    message: `📢 [ADMIN]: ${String(message).trim()}`,
    timestamp: Date.now(),
  });
  res.json({ ok: true });
});

app.post("/api/admin/country/update", requireAdmin, (req, res) => {
  const { roomId, countryId, money, food, population, soldiers, factories, farms, defenseBases, fortifications } = req.body || {};
  const engine = rooms.get(roomId);
  if (!engine) return res.status(404).json({ error: "Sala não encontrada." });
  const c = engine.countries.get(countryId);
  if (!c) return res.status(404).json({ error: "País não encontrado." });

  if (money !== undefined) c.money = Math.max(0, Number(money) || 0);
  if (food !== undefined) c.food = Math.max(0, Number(food) || 0);
  if (population !== undefined) c.population = Math.max(1000, Number(population) || 1000);
  if (soldiers !== undefined) c.soldiers = Math.max(0, Number(soldiers) || 0);
  if (factories !== undefined) c.factories = Math.max(0, Number(factories) || 0);
  if (farms !== undefined) c.farms = Math.max(0, Number(farms) || 0);
  if (defenseBases !== undefined) c.defenseBases = Math.max(0, Number(defenseBases) || 0);
  if (fortifications !== undefined) c.fortifications = Math.max(0, Number(fortifications) || 0);

  engine.emitStateToRoom();
  res.json({ ok: true });
});

app.post("/api/admin/market/delete", requireAdmin, (req, res) => {
  const { roomId, listingId } = req.body || {};
  const engine = rooms.get(roomId);
  if (!engine) return res.status(404).json({ error: "Sala não encontrada." });
  engine.marketListings = engine.marketListings.filter((l) => l.id !== listingId);
  engine.emitStateToRoom();
  res.json({ ok: true });
});

// ── Mapeamento de Sockets e Chamadas de Voz (até 5 pessoas) ──
const userSockets = new Map(); // userId -> Set<socket.id>
const activeCalls = new Map(); // callId -> { id, hostId, participants: Set<userId> }

io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  const session = getSession(token);
  if (!session) {
    return next(new Error("Sessão inválida ou expirada."));
  }
  socket.user = session;
  next();
});

function emitToUser(userId, event, payload) {
  const set = userSockets.get(userId);
  if (!set) return;
  for (const sid of set) {
    io.to(sid).emit(event, payload);
  }
}

io.on("connection", (socket) => {
  const user = socket.user;
  socket.roomId = "sala-1";
  socket.join(socket.roomId);

  const getEngine = () => rooms.get(socket.roomId) || rooms.get("sala-1");
  getEngine().registerPlayer(user);

  if (!userSockets.has(user.userId)) {
    userSockets.set(user.userId, new Set());
  }
  userSockets.get(user.userId).add(socket.id);

  // Enviar estado inicial, lista de salas e histórico do chat
  socket.emit("game:state", getEngine().getPublicState(user.userId));
  socket.emit("rooms:list", getRoomsSummary());
  socket.emit("chat:history", getEngine().chatMessages.slice(-80));

  socket.on("room:join", ({ roomId }, cb) => {
    if (!rooms.has(roomId)) {
      if (cb) cb({ error: "Sala inválida." });
      return;
    }
    const prevEngine = getEngine();
    prevEngine.setPlayerOnline(user.userId, false);
    socket.leave(socket.roomId);

    socket.roomId = roomId;
    socket.join(roomId);
    const nextEngine = getEngine();
    nextEngine.registerPlayer(user);

    socket.emit("game:state", nextEngine.getPublicState(user.userId));
    socket.emit("chat:history", nextEngine.chatMessages.slice(-80));
    io.emit("rooms:list", getRoomsSummary());
    if (cb) cb({ ok: true, roomId });
  });

  // ── Ações do Jogo em Tempo Real ──
  socket.on("game:claimCountry", ({ countryId }, cb) => {
    const engine = getEngine();
    const res = engine.claimCountry(user.userId, countryId);
    if (cb) cb(res);
    if (res.ok) {
      engine.emitStateToRoom();
      io.emit("rooms:list", getRoomsSummary());
    }
  });

  socket.on("game:setInvestments", ({ countryId, economyPoints, agriculturePoints }, cb) => {
    const engine = getEngine();
    const res = engine.setInvestments(user.userId, countryId, economyPoints, agriculturePoints);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("game:buildFactory", ({ countryId, quantity }, cb) => {
    const engine = getEngine();
    const res = engine.buildFactory(user.userId, countryId, quantity);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("game:buildFarm", ({ countryId, quantity }, cb) => {
    const engine = getEngine();
    const res = engine.buildFarm(user.userId, countryId, quantity);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("market:sell", (payload, cb) => {
    const engine = getEngine();
    const res = engine.createMarketListing(user.userId, payload.countryId, payload);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("market:buy", ({ countryId, listingId }, cb) => {
    const engine = getEngine();
    const res = engine.buyMarketListing(user.userId, countryId, listingId);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("market:cancel", ({ listingId }, cb) => {
    const engine = getEngine();
    const res = engine.cancelMarketListing(user.userId, listingId);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("market:buyDirect", (payload, cb) => {
    const engine = getEngine();
    const res = engine.buyFromGlobalMarket(user.userId, payload.countryId, payload);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("game:buildDefenseBase", ({ countryId, quantity }, cb) => {
    const engine = getEngine();
    const res = engine.buildDefenseBase(user.userId, countryId, quantity);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("game:buildFortification", ({ countryId, quantity }, cb) => {
    const engine = getEngine();
    const res = engine.buildFortification(user.userId, countryId, quantity);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("game:togglePatrol", ({ countryId }, cb) => {
    const engine = getEngine();
    const res = engine.togglePatrol(user.userId, countryId);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("game:toggleTrainingPause", ({ countryId }, cb) => {
    const engine = getEngine();
    const res = engine.toggleTrainingPause(user.userId, countryId);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("game:buildIntelCenter", ({ countryId }, cb) => {
    const engine = getEngine();
    const res = engine.buildIntelligenceCenter(user.userId, countryId);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("game:spyCountry", ({ fromCountryId, targetCountryId }, cb) => {
    const engine = getEngine();
    const res = engine.spyCountry(user.userId, fromCountryId, targetCountryId);
    if (cb) cb(res);
    engine.emitStateToRoom();
  });

  socket.on("game:trainSoldiers", ({ countryId, quantity }, cb) => {
    const engine = getEngine();
    const res = engine.trainSoldiers(user.userId, countryId, quantity);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("game:buildEquipment", ({ countryId, equipKey, quantity }, cb) => {
    const engine = getEngine();
    const res = engine.buildEquipment(user.userId, countryId, equipKey, quantity);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("game:moveTroops", ({ fromCountryId, toCountryId, payload }, cb) => {
    const engine = getEngine();
    const res = engine.moveTroops(user.userId, fromCountryId, toCountryId, payload);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("diplomacy:propose", (payload, cb) => {
    const engine = getEngine();
    const res = engine.proposeTreaty(user.userId, payload || {});
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("diplomacy:respond", ({ requestId, accept }, cb) => {
    const engine = getEngine();
    const res = engine.respondTreaty(user.userId, requestId, accept);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("diplomacy:cancel", ({ treatyId }, cb) => {
    const engine = getEngine();
    const res = engine.cancelTreaty(user.userId, treatyId);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("war:end", ({ warId }, cb) => {
    const engine = getEngine();
    const res = engine.endWar(user.userId, warId);
    if (cb) cb(res);
    if (res.ok) engine.emitStateToRoom();
  });

  socket.on("game:restartMatch", (_, cb) => {
    const engine = getEngine();
    if (engine.matchStatus === "finished") {
      engine.initMatch();
      engine.emitStateToRoom();
      io.to(socket.roomId).emit("game:event", {
        type: "info",
        message: "🌍 Nova partida pronta! Reivindique um país para iniciar os 60 minutos.",
        timestamp: Date.now(),
      });
      io.emit("rooms:list", getRoomsSummary());
      if (cb) cb({ ok: true });
    } else {
      if (cb) cb({ error: "A partida atual ainda está em andamento." });
    }
  });

  // ── Chat no Canto Superior Direito ──
  socket.on("chat:send", ({ text, targetUserId }) => {
    const engine = getEngine();
    const clean = String(text || "").trim().slice(0, 400);
    if (!clean) return;

    const msg = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      senderId: user.userId,
      senderName: user.dictatorTitle || user.username,
      targetUserId: targetUserId || null,
      text: clean,
      timestamp: Date.now(),
    };

    engine.chatMessages.push(msg);
    if (engine.chatMessages.length > 200) engine.chatMessages.shift();

    if (targetUserId) {
      emitToUser(user.userId, "chat:message", msg);
      emitToUser(targetUserId, "chat:message", msg);
    } else {
      io.to(socket.roomId).emit("chat:message", msg);
    }
  });

  // ── Telefone (Chamada de Voz WebRTC para até 5 pessoas) ──
  socket.on("call:start", ({ targetUserIds }, cb) => {
    const uniqueTargets = Array.from(new Set(targetUserIds || []))
      .filter((id) => id && id !== user.userId)
      .slice(0, 4); // Host + até 4 convidados = máximo 5 pessoas na chamada

    if (uniqueTargets.length === 0) {
      if (cb) cb({ error: "Selecione pelo menos 1 jogador (máx. 5 na chamada)." });
      return;
    }

    const callId = `call-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const call = {
      id: callId,
      hostId: user.userId,
      hostName: user.dictatorTitle || user.username,
      participants: new Set([user.userId]),
    };
    activeCalls.set(callId, call);

    const engine = getEngine();
    const targetNames = uniqueTargets.map((id) => engine.players.get(id)?.dictatorTitle || "Ditador");
    engine.callLogs.push({
      fromUserId: user.userId,
      fromName: user.dictatorTitle || user.username,
      targetUserIds: uniqueTargets,
      targetNames,
      timestamp: Date.now(),
    });
    if (engine.callLogs.length > 50) engine.callLogs.shift();

    for (const targetId of uniqueTargets) {
      emitToUser(targetId, "call:incoming", {
        callId,
        fromUserId: user.userId,
        fromName: user.dictatorTitle || user.username,
      });
    }

    if (cb) cb({ ok: true, callId });
  });

  socket.on("call:accept", ({ callId }, cb) => {
    const call = activeCalls.get(callId);
    if (!call) {
      if (cb) cb({ error: "Chamada encerrada ou inexistente." });
      return;
    }
    if (call.participants.size >= 5) {
      if (cb) cb({ error: "Chamada lotada (limite máximo de 5 pessoas)." });
      return;
    }

    const existingParticipants = Array.from(call.participants);
    call.participants.add(user.userId);

    // Notificar participantes existentes para iniciarem peer WebRTC
    for (const pid of existingParticipants) {
      emitToUser(pid, "call:userJoined", {
        callId,
        userId: user.userId,
        name: user.dictatorTitle || user.username,
      });
    }

    if (cb) cb({ ok: true, existingParticipants });
  });

  socket.on("call:reject", ({ callId }) => {
    const call = activeCalls.get(callId);
    if (!call) return;
    for (const pid of call.participants) {
      emitToUser(pid, "call:userRejected", {
        callId,
        userId: user.userId,
        name: user.dictatorTitle || user.username,
      });
    }
  });

  socket.on("call:signal", ({ callId, toUserId, signal }) => {
    emitToUser(toUserId, "call:signal", {
      callId,
      fromUserId: user.userId,
      fromName: user.dictatorTitle || user.username,
      signal,
    });
  });

  socket.on("call:leave", ({ callId }) => {
    const call = activeCalls.get(callId);
    if (!call) return;
    call.participants.delete(user.userId);
    for (const pid of call.participants) {
      emitToUser(pid, "call:userLeft", {
        callId,
        userId: user.userId,
      });
    }
    if (call.participants.size === 0) {
      activeCalls.delete(callId);
    }
  });

  socket.on("disconnect", () => {
    const set = userSockets.get(user.userId);
    if (set) {
      set.delete(socket.id);
      if (set.size === 0) {
        userSockets.delete(user.userId);
        getEngine().setPlayerOnline(user.userId, false);
        io.emit("rooms:list", getRoomsSummary());
      }
    }
  });
});

server.listen(PORT, () => {
  console.log(`🌍 World Domination rodando em http://localhost:${PORT}`);
});
