(() => {
  // ── ESTADO GLOBAL DO CLIENTE ──
  let token = localStorage.getItem("wd_token") || null;
  let currentUser = null;
  let socket = null;
  let svgCountries = null;
  const countryXY = new Map();
  let equipmentList = [];
  let gameState = null;
  let selectedCountryId = null;
  let authMode = "login"; // "login" | "register"
  let pickingSquareMode = false;
  let positionedXY = null;

  // Pan & Zoom do Mapa
  let mapScale = 1;
  let mapTranslate = { x: 0, y: 0 };
  let isDragging = false;
  let dragStart = { x: 0, y: 0 };

  // Chat
  let chatOpen = false;
  let unreadChat = 0;

  // Cartinhas diplomáticas
  let openLetterId = null;
  const dismissedReturnedIds = new Set();

  // Seleção do Mercado
  let selectedMarketItem = null; // { source: 'direct'|'listing', id, itemType, itemKey, label, stock, unitPrice }

  // Telefone WebRTC (até 5 pessoas na chamada)
  let phoneOpen = false;
  let activeCallId = null;
  let incomingCall = null;
  let localStream = null;
  let isMuted = false;
  const peers = new Map();
  const callParticipants = new Map();

  const fmt = (n) => new Intl.NumberFormat("pt-BR").format(Math.round(n || 0));
  const fmtComma = (n) => Number(n || 0).toFixed(1).replace(".", ",");

  // ── ELEMENTOS DOM ──
  const authScreen = document.getElementById("auth-screen");
  const gameScreen = document.getElementById("game-screen");
  const authForm = document.getElementById("auth-form");
  const tabLogin = document.getElementById("tab-login");
  const tabRegister = document.getElementById("tab-register");
  const registerTitleGroup = document.getElementById("register-title-group");
  const authError = document.getElementById("auth-error");

  // ── AUTENTICAÇÃO INTERNA (OPCIONAL) ──
  tabLogin.addEventListener("click", () => {
    authMode = "login";
    tabLogin.classList.add("active");
    tabRegister.classList.remove("active");
    registerTitleGroup.classList.add("hidden");
    document.getElementById("auth-submit").textContent = "Assumir Comando";
    authError.classList.add("hidden");
  });

  tabRegister.addEventListener("click", () => {
    authMode = "register";
    tabRegister.classList.add("active");
    tabLogin.classList.remove("active");
    registerTitleGroup.classList.remove("hidden");
    document.getElementById("auth-submit").textContent = "Criar Ditadura & Entrar";
    authError.classList.add("hidden");
  });

  document.getElementById("btn-open-auth").addEventListener("click", () => {
    authScreen.classList.remove("hidden");
  });

  document.getElementById("btn-close-auth").addEventListener("click", () => {
    authScreen.classList.add("hidden");
  });

  authForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    authError.classList.add("hidden");

    const username = document.getElementById("auth-username").value.trim();
    const dictatorTitle = document.getElementById("auth-title").value.trim();
    const password = document.getElementById("auth-password").value;

    const endpoint = authMode === "register" ? "/api/auth/register" : "/api/auth/login";
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, dictatorTitle, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        authError.textContent = data.error || "Erro na autenticação.";
        authError.classList.remove("hidden");
        return;
      }
      token = data.token;
      currentUser = { ...data.user, userId: data.user.id || data.user.userId, isGuest: false };
      localStorage.setItem("wd_token", token);
      if (socket) {
        location.reload();
      } else {
        enterGame();
      }
    } catch {
      authError.textContent = "Erro de conexão com o servidor.";
      authError.classList.remove("hidden");
    }
  });

  document.getElementById("btn-logout").addEventListener("click", async () => {
    if (token) {
      await fetch("/api/auth/logout", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    localStorage.removeItem("wd_token");
    location.reload();
  });

  async function tryAutoLogin() {
    if (token) {
      try {
        const res = await fetch("/api/auth/me", {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const data = await res.json();
          currentUser = data.user;
          enterGame();
          return;
        }
        localStorage.removeItem("wd_token");
        token = null;
      } catch {
        // fallback para convidado
      }
    }

    try {
      const res = await fetch("/api/auth/guest", { method: "POST" });
      const data = await res.json();
      token = data.token;
      currentUser = data.user;
      localStorage.setItem("wd_token", token);
      enterGame();
    } catch {
      authScreen.classList.remove("hidden");
    }
  }

  // ── INICIAR JOGO ──
  async function enterGame() {
    authScreen.classList.add("hidden");
    gameScreen.classList.remove("hidden");
    document.getElementById("player-badge").textContent = currentUser.dictatorTitle || currentUser.username;

    const btnOpenAuth = document.getElementById("btn-open-auth");
    const btnLogout = document.getElementById("btn-logout");
    if (currentUser.isGuest) {
      btnOpenAuth.classList.remove("hidden");
      btnLogout.classList.add("hidden");
    } else {
      btnOpenAuth.classList.add("hidden");
      btnLogout.classList.remove("hidden");
    }

    if (!svgCountries) {
      const res = await fetch("/api/world-map");
      const data = await res.json();
      svgCountries = data.svgCountries || [];
      equipmentList = data.equipmentList || [];
      renderBiomeLegend(data.biomes || []);
      renderRoomsList(data.rooms || []);
      initWorldMap();
      buildStaticEquipmentUI();
    }

    connectSocket();
  }

  function renderRoomsList(roomsList) {
    const sel = document.getElementById("room-selector");
    if (!sel || !roomsList.length) return;
    const current = sel.value || gameState?.roomId || "sala-1";
    sel.innerHTML = roomsList.map((r) => {
      const st = r.status === "waiting" ? "⏳ Aguardando" : r.status === "finished" ? "🏁 Fim" : "🔴 Em Jogo";
      return `<option value="${r.id}">${r.name} (${st} • ${r.playersCount} jog.)</option>`;
    }).join("");
    sel.value = current;
  }

  document.getElementById("room-selector").addEventListener("change", (e) => {
    const roomId = e.target.value;
    if (!socket) return;
    socket.emit("room:join", { roomId }, (res) => {
      if (res?.error) alert(res.error);
      else {
        selectedCountryId = null;
        document.getElementById("no-country-selected").classList.remove("hidden");
        document.getElementById("country-details").classList.add("hidden");
        document.getElementById("events-list").innerHTML = "";
      }
    });
  });

  function renderBiomeLegend(biomes) {
    const el = document.getElementById("biome-legend");
    if (!el) return;
    el.innerHTML = biomes.map((b) => `
      <div class="biome-legend-item" title="${b.summary}">
        <span class="biome-swatch" style="background:${b.color}"></span>
        <span>${b.name}</span>
      </div>
    `).join("");
  }

  // ── MAPA MUNDIAL INTERATIVO (SVG PRÉ-PROJETADO NO SERVIDOR) ──
  function initWorldMap() {
    const svg = document.getElementById("world-map");
    const width = 1100;
    const height = 560;
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);

    svg.innerHTML = "";

    const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
    const pattern = document.createElementNS("http://www.w3.org/2000/svg", "pattern");
    pattern.setAttribute("id", "grid-10k-pattern");
    pattern.setAttribute("width", String(width / 100));
    pattern.setAttribute("height", String(height / 100));
    pattern.setAttribute("patternUnits", "userSpaceOnUse");

    const pRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    pRect.setAttribute("width", String(width / 100));
    pRect.setAttribute("height", String(height / 100));
    pRect.setAttribute("fill", "none");
    pRect.setAttribute("stroke", "rgba(125, 211, 252, 0.16)");
    pRect.setAttribute("stroke-width", "0.35");
    pattern.appendChild(pRect);
    defs.appendChild(pattern);
    svg.appendChild(defs);

    const gMap = document.createElementNS("http://www.w3.org/2000/svg", "g");
    gMap.id = "map-viewport";

    const ocean = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    ocean.setAttribute("x", "0");
    ocean.setAttribute("y", "0");
    ocean.setAttribute("width", String(width));
    ocean.setAttribute("height", String(height));
    ocean.setAttribute("fill", "#0c3b6a");
    gMap.appendChild(ocean);

    const gCountries = document.createElementNS("http://www.w3.org/2000/svg", "g");
    gCountries.id = "countries-layer";

    const gGrid = document.createElementNS("http://www.w3.org/2000/svg", "g");
    gGrid.id = "grid-layer";
    const gridRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    gridRect.setAttribute("x", "0");
    gridRect.setAttribute("y", "0");
    gridRect.setAttribute("width", String(width));
    gridRect.setAttribute("height", String(height));
    gridRect.setAttribute("fill", "url(#grid-10k-pattern)");
    gridRect.setAttribute("pointer-events", "none");
    gGrid.appendChild(gridRect);

    const gCountryLabels = document.createElementNS("http://www.w3.org/2000/svg", "g");
    gCountryLabels.id = "country-labels-layer";

    const gCities = document.createElementNS("http://www.w3.org/2000/svg", "g");
    gCities.id = "cities-layer";

    const gFleets = document.createElementNS("http://www.w3.org/2000/svg", "g");
    gFleets.id = "fleets-layer";

    const gDispatches = document.createElementNS("http://www.w3.org/2000/svg", "g");
    gDispatches.id = "dispatches-layer";

    const tooltip = document.getElementById("map-tooltip");

    for (const cItem of svgCountries) {
      const id = cItem.id;
      countryXY.set(id, cItem.xy);

      const pathEl = document.createElementNS("http://www.w3.org/2000/svg", "path");
      pathEl.setAttribute("d", cItem.d || "");
      pathEl.setAttribute("class", "country-path");
      pathEl.setAttribute("fill", cItem.biome?.color || "#334155");
      pathEl.dataset.countryId = id;

      pathEl.addEventListener("click", (e) => {
        if (isDragging) return;
        if (pickingSquareMode) {
          const svgEl = document.getElementById("world-map");
          const pt = svgEl.createSVGPoint();
          pt.x = e.clientX;
          pt.y = e.clientY;
          const vp = document.getElementById("map-viewport");
          const ctm = vp.getScreenCTM().inverse();
          const svgPt = pt.matrixTransform(ctm);
          positionedXY = [Number(svgPt.x.toFixed(1)), Number(svgPt.y.toFixed(1))];
          pickingSquareMode = false;
          document.getElementById("war-target").value = id;
          updateWarCityOptions();
          document.getElementById("war-pos-label").textContent = `📍 Posicionado no quadrado (${positionedXY[0]}, ${positionedXY[1]})`;
          document.getElementById("btn-pick-square").textContent = "📍 Posicionar Tropas em Quadrado no Mapa";
          return;
        }
        selectCountry(id);
      });

      pathEl.addEventListener("mousemove", (e) => {
        if (!gameState) return;
        const c = gameState.countries[id];
        if (!c) return;
        tooltip.innerHTML = `
          <strong>${c.name}</strong> (${c.biome?.name || "Bioma"})<br/>
          Dono: ${c.ownerName}<br/>
          Área: ${fmt(c.areaKm2)} km² • Arável: ${fmt(c.arableKm2)} km²<br/>
          Soldados: ${c.soldiers !== null ? fmt(c.soldiers) : "🔒 Oculto"}
        `;
        tooltip.style.left = `${e.clientX + 14}px`;
        tooltip.style.top = `${e.clientY + 14}px`;
        tooltip.classList.remove("hidden");
      });

      pathEl.addEventListener("mouseleave", () => {
        tooltip.classList.add("hidden");
      });

      gCountries.appendChild(pathEl);

      const cLabel = document.createElementNS("http://www.w3.org/2000/svg", "text");
      cLabel.setAttribute("x", cItem.xy[0]);
      cLabel.setAttribute("y", cItem.xy[1]);
      const sizeClass = cItem.areaKm2 >= 900000 ? "" : cItem.areaKm2 >= 250000 ? "size-med" : "size-small";
      cLabel.setAttribute("class", `country-label ${sizeClass}`.trim());
      cLabel.textContent = cItem.name;
      gCountryLabels.appendChild(cLabel);

      for (const ct of (cItem.cities || [])) {
        const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        dot.setAttribute("cx", ct.xy[0]);
        dot.setAttribute("cy", ct.xy[1]);
        dot.setAttribute("r", "0.85");
        dot.setAttribute("class", "city-dot");
        dot.addEventListener("click", (e) => {
          e.stopPropagation();
          selectCountry(id);
        });
        dot.addEventListener("mousemove", (e) => {
          const liveC = gameState?.countries[id];
          const liveCity = liveC?.cities?.find((x) => x.id === ct.id) || ct;
          tooltip.innerHTML = `<strong>🏙️ ${liveCity.name}</strong> (${cItem.name})<br/>População: ${fmt(liveCity.population)}`;
          tooltip.style.left = `${e.clientX + 14}px`;
          tooltip.style.top = `${e.clientY + 14}px`;
          tooltip.classList.remove("hidden");
        });
        dot.addEventListener("mouseleave", () => tooltip.classList.add("hidden"));
        gCities.appendChild(dot);

        const lbl = document.createElementNS("http://www.w3.org/2000/svg", "text");
        lbl.setAttribute("x", ct.xy[0] + 1.8);
        lbl.setAttribute("y", ct.xy[1] + 0.9);
        lbl.setAttribute("class", "city-label");
        lbl.textContent = ct.name;
        gCities.appendChild(lbl);
      }
    }

    gMap.appendChild(gCountries);
    gMap.appendChild(gGrid);
    gMap.appendChild(gCountryLabels);
    gMap.appendChild(gCities);
    gMap.appendChild(gFleets);
    gMap.appendChild(gDispatches);

    // Quadrado / moldura limitadora em volta do mapa
    const mapFrame = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    mapFrame.setAttribute("x", "0");
    mapFrame.setAttribute("y", "0");
    mapFrame.setAttribute("width", String(width));
    mapFrame.setAttribute("height", String(height));
    mapFrame.setAttribute("fill", "none");
    mapFrame.setAttribute("stroke", "#1e293b");
    mapFrame.setAttribute("stroke-width", "4");
    mapFrame.setAttribute("pointer-events", "none");
    gMap.appendChild(mapFrame);

    svg.appendChild(gMap);

    document.getElementById("toggle-grid").onclick = () => {
      gGrid.classList.toggle("hidden");
    };

    svg.addEventListener("wheel", (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 0.85;
      mapScale = Math.max(1, Math.min(12, mapScale * factor));
      applyMapTransform();
    });

    svg.addEventListener("mousedown", (e) => {
      isDragging = false;
      dragStart = { x: e.clientX - mapTranslate.x, y: e.clientY - mapTranslate.y };
      const onMove = (ev) => {
        const dx = ev.clientX - dragStart.x;
        const dy = ev.clientY - dragStart.y;
        if (Math.abs(dx - mapTranslate.x) > 3 || Math.abs(dy - mapTranslate.y) > 3) {
          isDragging = true;
        }
        mapTranslate.x = dx;
        mapTranslate.y = dy;
        applyMapTransform();
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        setTimeout(() => { isDragging = false; }, 20);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });

    document.getElementById("zoom-in").onclick = () => { mapScale = Math.min(12, mapScale * 1.3); applyMapTransform(); };
    document.getElementById("zoom-out").onclick = () => { mapScale = Math.max(1, mapScale * 0.77); applyMapTransform(); };
    document.getElementById("zoom-reset").onclick = () => { mapScale = 1; mapTranslate = { x: 0, y: 0 }; applyMapTransform(); };

    // Movimentação suave do mapa com as teclas W, A, S, D
    const activeKeys = new Set();
    let keyPanRaf = null;

    function stepKeyPan() {
      const speed = 12;
      let moved = false;
      if (activeKeys.has("w") || activeKeys.has("arrowup")) { mapTranslate.y += speed; moved = true; }
      if (activeKeys.has("s") || activeKeys.has("arrowdown")) { mapTranslate.y -= speed; moved = true; }
      if (activeKeys.has("a") || activeKeys.has("arrowleft")) { mapTranslate.x += speed; moved = true; }
      if (activeKeys.has("d") || activeKeys.has("arrowright")) { mapTranslate.x -= speed; moved = true; }

      if (moved) {
        applyMapTransform();
        keyPanRaf = requestAnimationFrame(stepKeyPan);
      } else {
        keyPanRaf = null;
      }
    }

    window.addEventListener("keydown", (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const k = e.key.toLowerCase();
      if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(k)) {
        e.preventDefault();
        activeKeys.add(k);
        if (!keyPanRaf) keyPanRaf = requestAnimationFrame(stepKeyPan);
      }
    });

    window.addEventListener("keyup", (e) => {
      activeKeys.delete(e.key.toLowerCase());
    });
  }

  function applyMapTransform() {
    const vp = document.getElementById("map-viewport");
    if (vp) {
      const width = 1100;
      const height = 560;
      const margin = 25;
      const minX = width - width * mapScale - margin;
      const maxX = margin;
      const minY = height - height * mapScale - margin;
      const maxY = margin;

      mapTranslate.x = Math.max(minX, Math.min(maxX, mapTranslate.x));
      mapTranslate.y = Math.max(minY, Math.min(maxY, mapTranslate.y));

      vp.setAttribute("transform", `translate(${mapTranslate.x}, ${mapTranslate.y}) scale(${mapScale})`);
      vp.classList.toggle("zoomed-mid", mapScale >= 2.2);
      vp.classList.toggle("zoomed-high", mapScale >= 3.6);
      vp.classList.toggle("zoomed-max", mapScale >= 5.0);
    }
  }

  // ── SOCKET.IO ──
  function connectSocket() {
    socket = io({ auth: { token } });

    socket.on("game:state", (state) => {
      gameState = state;
      renderGameState();
    });

    socket.on("rooms:list", (roomsList) => {
      renderRoomsList(roomsList);
    });

    socket.on("game:event", (ev) => {
      const list = document.getElementById("events-list");
      const item = document.createElement("div");
      item.textContent = ev.message;
      list.prepend(item);
      while (list.children.length > 20) list.removeChild(list.lastChild);
    });

    socket.on("game:matchEnded", ({ winner, leaderboard, reason }) => {
      const modal = document.getElementById("match-end-modal");
      const winnerText = document.getElementById("winner-text");
      winnerText.textContent = reason
        ? reason
        : winner
          ? `Vencedor: ${winner.dictatorName} (${fmt(winner.totalKm2)} km² • ${winner.globalPct || 0}%)`
          : "Partida encerrada sem vencedores.";
      const fl = document.getElementById("final-leaderboard");
      fl.innerHTML = leaderboard.slice(0, 5).map((p, i) =>
        `<div>#${i + 1} <strong>${p.dictatorName}</strong> — ${p.globalPct || 0}% global • ${fmt(p.score)} pts</div>`
      ).join("");
      modal.classList.remove("hidden");
    });

    socket.on("chat:history", (msgs) => {
      const box = document.getElementById("chat-messages");
      box.innerHTML = "";
      msgs.forEach(appendChatMessage);
    });

    socket.on("chat:message", (msg) => {
      appendChatMessage(msg);
      if (!chatOpen && msg.senderId !== currentUser.userId) {
        unreadChat++;
        const badge = document.getElementById("chat-unread-badge");
        badge.textContent = unreadChat;
        badge.classList.remove("hidden");
      }
    });

    setupPhoneSocketListeners();
  }

  // ── RENDERIZAÇÃO DO ESTADO EM TEMPO REAL ──
  function renderGameState() {
    if (!gameState) return;

    const mins = Math.floor(gameState.matchRemainingSeconds / 60);
    const secs = gameState.matchRemainingSeconds % 60;
    document.getElementById("match-timer").textContent =
      `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;

    if (gameState.matchStatus !== "finished") {
      document.getElementById("match-end-modal").classList.add("hidden");
    } else {
      const rstEl = document.getElementById("auto-reset-text");
      if (rstEl) {
        rstEl.textContent = `🔄 Reiniciando toda a sala para o próximo jogo em ${gameState.resetCountdown || 0}s...`;
      }
    }

    const paths = document.querySelectorAll(".country-path");
    let myCountries = 0;
    let myKm2 = 0;
    let myArable = 0;

    paths.forEach((p) => {
      const id = p.dataset.countryId;
      const c = gameState.countries[id];
      if (!c) return;
      p.style.fill = c.ownerColor || c.biome?.color || "#334155";
      if (id === selectedCountryId) p.classList.add("selected");
      else p.classList.remove("selected");
    });

    Object.values(gameState.countries).forEach((c) => {
      if (c.ownerId === currentUser.userId) {
        myCountries++;
        myKm2 += c.areaKm2;
        myArable += c.arableKm2;
      }
    });

    document.getElementById("stat-countries").textContent = myCountries;
    document.getElementById("stat-km2").textContent = `${fmt(myKm2)} km²`;
    const globalPct = gameState.totalWorldKm2 ? ((myKm2 / gameState.totalWorldKm2) * 100).toFixed(2).replace(".", ",") : "0,00";
    document.getElementById("stat-global-pct").textContent = `${globalPct}% / 76,91%`;
    document.getElementById("stat-score").textContent = fmt(myKm2 + myArable * 2);

    const claimBanner = document.getElementById("claim-banner");
    if (myCountries > 0) {
      document.getElementById("start-match-topup")?.classList.add("hidden");
    }
    if (gameState.matchStatus === "waiting") {
      claimBanner.textContent = `⏳ ${gameState.roomName} aguardando: clique em um país para iniciar a partida!`;
      claimBanner.classList.remove("hidden");
    } else if (myCountries === 0) {
      claimBanner.textContent = "🏴 Clique em qualquer país neutro no mapa para iniciar seu regime como Ditador!";
      claimBanner.classList.remove("hidden");
    } else {
      claimBanner.classList.add("hidden");
    }

    renderDispatchesOnMap();
    renderFleetsOnMap();

    const lb = document.getElementById("leaderboard-list");
    lb.innerHTML = gameState.leaderboard.slice(0, 6).map((p, i) => `
      <div class="lb-row">
        <span>${i + 1}. <span class="lb-dot" style="background:${p.color}"></span>${p.dictatorName}</span>
        <strong>${p.globalPct || 0}%</strong>
      </div>
    `).join("") || `<div style="color:#64748b">Nenhum ditador ativo</div>`;

    updatePlayerSelects();
    renderLetterTopup();
    if (selectedCountryId) updateCountryPanel();
  }

  function renderFleetsOnMap() {
    const layer = document.getElementById("fleets-layer");
    if (!layer || !gameState) return;
    layer.innerHTML = "";

    for (const c of Object.values(gameState.countries)) {
      if (c.soldiers === null) continue; // Oculto pela Névoa de Guerra (sem espionagem/aliança)
      if (!c.ownerId && c.id !== selectedCountryId) continue;
      const xy = countryXY.get(c.id);
      if (!xy) continue;

      const eq = c.equipment || {};
      const navyTotal = (eq.destroyer || 0) + (eq.frigate || 0) + (eq.corvette || 0) + (eq.carrier || 0) + (eq.submarine || 0);
      const airTotal = (eq.attackAircraft || 0) + (eq.airSuperiority || 0);
      const soldiersShort = c.soldiers >= 1000 ? `${(c.soldiers / 1000).toFixed(1)}k` : c.soldiers;

      if (c.patrolling) {
        const ring = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        ring.setAttribute("cx", xy[0]);
        ring.setAttribute("cy", xy[1]);
        ring.setAttribute("r", "12");
        ring.setAttribute("fill", "none");
        ring.setAttribute("stroke", "#38bdf8");
        ring.setAttribute("stroke-width", "1.1");
        ring.setAttribute("stroke-dasharray", "3 2");
        layer.appendChild(ring);
      }

      const txt = document.createElementNS("http://www.w3.org/2000/svg", "text");
      txt.setAttribute("x", xy[0]);
      txt.setAttribute("y", xy[1] - 6);
      txt.setAttribute("text-anchor", "middle");
      txt.setAttribute("class", "fleet-map-badge");
      txt.textContent = `${c.patrolling ? "🚓 " : ""}🪖${soldiersShort} ⚓${navyTotal} ✈️${airTotal}`;
      layer.appendChild(txt);
    }
  }

  function renderDispatchesOnMap() {
    const layer = document.getElementById("dispatches-layer");
    if (!layer || !gameState) return;
    layer.innerHTML = "";

    for (const d of gameState.dispatches) {
      const p1 = countryXY.get(d.fromId);
      const p2 = d.posXY || countryXY.get(d.toId);
      if (!p1 || !p2) continue;

      const progress = 1 - d.remainingSeconds / d.totalSeconds;
      const cx = p1[0] + (p2[0] - p1[0]) * progress;
      const cy = p1[1] + (p2[1] - p1[1]) * progress;

      const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
      line.setAttribute("x1", p1[0]);
      line.setAttribute("y1", p1[1]);
      line.setAttribute("x2", p2[0]);
      line.setAttribute("y2", p2[1]);
      line.setAttribute("stroke", d.ownerColor || "#f97316");
      line.setAttribute("stroke-width", "1.6");
      line.setAttribute("stroke-dasharray", "4 3");
      layer.appendChild(line);

      const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      dot.setAttribute("cx", cx);
      dot.setAttribute("cy", cy);
      dot.setAttribute("r", "4.5");
      dot.setAttribute("fill", "#fbbf24");
      dot.setAttribute("stroke", "#000");
      dot.setAttribute("stroke-width", "1");
      layer.appendChild(dot);
    }

    for (const c of Object.values(gameState.countries)) {
      for (const occ of (c.occupyingForces || [])) {
        const xy = occ.posXY || countryXY.get(c.id);
        if (!xy) continue;

        const marker = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        marker.setAttribute("cx", xy[0]);
        marker.setAttribute("cy", xy[1]);
        marker.setAttribute("r", "3.5");
        marker.setAttribute("fill", occ.ownerColor || "#f97316");
        marker.setAttribute("stroke", "#fff");
        marker.setAttribute("stroke-width", "0.8");
        layer.appendChild(marker);

        const lbl = document.createElementNS("http://www.w3.org/2000/svg", "text");
        lbl.setAttribute("x", xy[0]);
        lbl.setAttribute("y", xy[1] - 5);
        lbl.setAttribute("text-anchor", "middle");
        lbl.setAttribute("class", "fleet-map-badge");
        lbl.textContent = `🚩 ${Math.floor(occ.capturedSquares)}/${c.totalSquares}`;
        layer.appendChild(lbl);
      }
    }

    // Cartinhas diplomáticas voando no mapa enquanto aguardam resposta
    for (const req of (gameState.treatyRequests || [])) {
      const p1 = req.fromCountryId ? countryXY.get(req.fromCountryId) : null;
      const p2 = req.toCountryId ? countryXY.get(req.toCountryId) : null;
      if (!p1 || !p2) continue;

      const progress = Math.min(1, ((req.totalSeconds || 60) - req.remainingSeconds) / 6);
      const lx = p1[0] + (p2[0] - p1[0]) * progress;
      const ly = p1[1] + (p2[1] - p1[1]) * progress;

      const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
      line.setAttribute("x1", p1[0]);
      line.setAttribute("y1", p1[1]);
      line.setAttribute("x2", p2[0]);
      line.setAttribute("y2", p2[1]);
      line.setAttribute("stroke", "#fbbf24");
      line.setAttribute("stroke-width", "1.1");
      line.setAttribute("stroke-dasharray", "3 3");
      layer.appendChild(line);

      const env = document.createElementNS("http://www.w3.org/2000/svg", "text");
      env.setAttribute("x", lx);
      env.setAttribute("y", ly);
      env.setAttribute("text-anchor", "middle");
      env.setAttribute("font-size", "9");
      env.textContent = "✉️";
      layer.appendChild(env);
    }
  }

  function selectCountry(id) {
    selectedCountryId = id;
    document.getElementById("spy-report-box")?.classList.add("hidden");
    updateCountryPanel();
    renderGameState();

    // Se o jogador ainda não tem país e clicou em um país neutro, mostra o botão top-up "Começar a Partida" no centro da tela
    const c = gameState?.countries[id];
    const myOwnedCount = gameState
      ? Object.values(gameState.countries).filter((x) => x.ownerId === currentUser.userId).length
      : 0;
    const topup = document.getElementById("start-match-topup");
    if (topup && c && !c.ownerId && myOwnedCount === 0) {
      document.getElementById("start-topup-country").textContent = c.name;
      document.getElementById("start-topup-info").textContent =
        `${c.biome?.name || ""} • ${fmt(c.areaKm2)} km² • ${fmt(c.arableKm2)} km² aráveis`;
      topup.classList.remove("hidden");
    }
  }

  document.getElementById("btn-close-start-topup").addEventListener("click", () => {
    document.getElementById("start-match-topup").classList.add("hidden");
  });

  document.getElementById("btn-start-match-topup").addEventListener("click", () => {
    if (!selectedCountryId) return;
    socket.emit("game:claimCountry", { countryId: selectedCountryId }, (res) => {
      if (res?.error) alert(res.error);
      else document.getElementById("start-match-topup").classList.add("hidden");
    });
  });

  function updateCountryPanel() {
    const c = gameState?.countries[selectedCountryId];
    if (!c) return;

    document.getElementById("no-country-selected").classList.add("hidden");
    document.getElementById("country-details").classList.remove("hidden");

    document.getElementById("c-name").textContent = c.name;
    document.getElementById("c-owner").textContent = `Regime: ${c.ownerName}`;

    const biomeBadge = document.getElementById("c-biome-badge");
    if (c.biome) {
      biomeBadge.innerHTML = `<span class="biome-swatch" style="background:${c.biome.color}; vertical-align:middle; margin-right:4px;"></span><strong>${c.biome.name}</strong><br/><span style="color:#94a3b8">${c.biome.summary}</span>`;
    } else {
      biomeBadge.textContent = "";
    }

    const occBadge = document.getElementById("c-occupying-badge");
    if (c.occupyingForces && c.occupyingForces.length > 0) {
      const occ = c.occupyingForces[0];
      occBadge.textContent = `🚩 ${occ.ownerName}: ${fmt(occ.soldiers)} homens tomando (${Math.floor(occ.capturedSquares)}/${c.totalSquares} quad.)`;
      occBadge.classList.remove("hidden");
    } else {
      occBadge.classList.add("hidden");
    }

    const annexBadge = document.getElementById("c-annex-badge");
    if (c.annexation) {
      annexBadge.textContent = `⏳ Anexando para ${c.annexation.newOwnerName}: ${c.annexation.remainingSeconds}s`;
      annexBadge.classList.remove("hidden");
    } else {
      annexBadge.classList.add("hidden");
    }

    const canSeeEco = c.money !== null;
    const canSeeMil = c.soldiers !== null;

    document.getElementById("c-money").textContent = canSeeEco ? `${fmt(c.money)} $` : "🔒 Oculto (Espione)";
    document.getElementById("c-food").textContent = canSeeEco ? fmt(c.food) : "🔒 Oculto";
    const fb = c.foodBalancePerSec;
    const foodBalEl = document.getElementById("c-food-bal");
    if (canSeeEco && fb !== null) {
      foodBalEl.textContent = `${fb >= 0 ? "+" : ""}${fb.toFixed(1)}/s (Pop + Forças)`;
      foodBalEl.style.color = fb >= 0 ? "#10b981" : "#f87171";
    } else {
      foodBalEl.textContent = "Nível Espionagem < 35%";
      foodBalEl.style.color = "#94a3b8";
    }
    document.getElementById("c-famine-warn").classList.toggle("hidden", !c.famine);
    document.getElementById("c-pop").textContent = fmt(c.population);
    document.getElementById("c-defense-bonus").textContent = canSeeMil ? `+${c.defenseBonusPct || 0}%` : "🔒 Oculto";
    document.getElementById("c-def-structures").textContent = canSeeMil
      ? `${c.defenseBases || 0} Bases • ${c.fortifications || 0} Fortif. (+${c.autoTrainPerSec || 0}/s)`
      : "Requer Espionagem ≥ 70%";
    document.getElementById("c-area").textContent = `${fmt(c.areaKm2)} km²`;
    document.getElementById("c-arable").textContent = `${fmt(c.arableKm2)} km² (${c.arablePct}%)`;
    document.getElementById("c-soldiers").textContent = canSeeMil ? fmt(c.soldiers) : "🔒 Oculto";
    document.getElementById("c-controlled-km2").textContent = canSeeMil
      ? `${fmt(c.controlledSquares)} / ${fmt(c.totalSquares)} quadrados`
      : `0 / ${fmt(c.totalSquares)} quad. (Oculto)`;

    const fleetBox = document.getElementById("c-fleet-overview");
    fleetBox.innerHTML = canSeeMil
      ? equipmentList.map((eq) => `
        <div class="fleet-chip">
          <span>${eq.branch === "navy" ? "⚓" : "✈️"} ${eq.label}</span>
          <strong>${c.equipment?.[eq.key] || 0}</strong>
        </div>
      `).join("")
      : `<span class="hint-text">🔒 Frota oculta. Espione até 70% (ou firme Aliança / Defesa Mútua) para visualizar.</span>`;

    const km2Grid = document.getElementById("c-km2-grid");
    const ratio = (canSeeMil && c.totalSquares > 0) ? Math.min(1, c.controlledSquares / c.totalSquares) : 0;
    const ownedSquares = Math.round(ratio * 100);
    let sqHtml = "";
    for (let i = 0; i < 100; i++) {
      sqHtml += `<div class="km2-sq ${i < ownedSquares ? "owned" : ""}"></div>`;
    }
    km2Grid.innerHTML = sqHtml;
    document.getElementById("c-km2-legend").textContent = canSeeMil
      ? `${fmt(c.controlledSquares)} de ${fmt(c.totalSquares)} quadrados dominados • Para anexar este país: ${fmt(c.requiredSoldiersToAnnex)} homens`
      : `Região de ${fmt(c.totalSquares)} quadrados • Para anexar: ${fmt(c.requiredSoldiersToAnnex)} homens`;

    const citiesList = document.getElementById("c-cities-list");
    citiesList.innerHTML = (c.cities || []).map((ct) => `
      <div class="city-row">
        <span>🏙️ ${ct.name}</span>
        <strong>${fmt(ct.population)} hab.</strong>
      </div>
    `).join("") || `<span class="hint-text">Sem cidades registradas</span>`;

    const isOwner = c.ownerId === currentUser.userId;
    const myOwnedCount = Object.values(gameState.countries).filter((x) => x.ownerId === currentUser.userId).length;

    const btnClaim = document.getElementById("btn-claim-country");
    if (!c.ownerId && myOwnedCount === 0) btnClaim.classList.remove("hidden");
    else btnClaim.classList.add("hidden");

    const ownerControls = document.getElementById("owner-controls");
    const foreignControls = document.getElementById("foreign-controls");

    if (isOwner) {
      ownerControls.classList.remove("hidden");
      foreignControls.classList.add("hidden");

      document.getElementById("c-factories").textContent = c.factories;
      document.getElementById("c-factory-cost").textContent = fmt(c.factoryCost);
      document.getElementById("c-farms").textContent = c.farms || 1;
      document.getElementById("c-farm-cost").textContent = fmt(c.farmCost);
      document.getElementById("c-base-cost").textContent = fmt(c.baseCost);
      document.getElementById("c-fort-cost").textContent = fmt(c.fortificationCost);
      document.getElementById("c-soldier-cost").textContent = fmt(c.soldierCost);
      document.getElementById("c-equip-cost").textContent = fmt(c.equipmentCost);

      const btnPatrol = document.getElementById("btn-toggle-patrol");
      btnPatrol.textContent = c.patrolling ? "🚓 Patrulhando (-comida/$)" : "🚓 Patrulhar (+15% def.)";

      const btnIntel = document.getElementById("btn-build-intel");
      btnIntel.textContent = c.intelligenceCenter ? "🕵️ Centro Intel. (Ativo)" : `🕵️ Centro Intel. (${fmt(c.espionageCost)} $)`;
      btnIntel.disabled = !!c.intelligenceCenter;

      const btnPauseTrain = document.getElementById("btn-pause-training");
      btnPauseTrain.textContent = c.trainingPaused
        ? "▶️ Retomar Treinamento de Soldados"
        : "⏸️ Pausar Treinamento de Soldados";

      const ecoBox = document.getElementById("c-eco-breakdown");
      const eb = c.ecoBreakdown;
      if (eb) {
        const netColor = eb.netPemPerSec >= 0 ? "#10b981" : "#f87171";
        ecoBox.innerHTML = `
          <div class="city-row"><span>🏗️ Construído:</span><strong>${c.factories} Fáb. • ${c.defenseBases} Bases • ${c.fortifications} Fort.</strong></div>
          <div class="city-row"><span>📈 Receita Economia:</span><strong style="color:#10b981">+${fmt(eb.incomePerSec)} $/s</strong></div>
          <div class="city-row"><span>🏘️ Subsistência Pop.:</span><strong style="color:#f87171">-${fmt(eb.subsistenceCostPerSec)} $/s</strong></div>
          <div class="city-row"><span>🚓 Patrulha Militar:</span><strong style="color:#f87171">-${fmt(eb.patrolCostPerSec)} $/s</strong></div>
          <div class="city-row"><span>🪖 Treino Auto (Bases/Fort.):</span><strong style="color:#f87171">-${fmt(eb.autoTrainCostPerSec)} $/s</strong></div>
          <div class="city-row"><span>💰 Saldo Líquido:</span><strong style="color:${netColor}">${eb.netPemPerSec >= 0 ? "+" : ""}${fmt(eb.netPemPerSec)} $/s</strong></div>
          <div class="city-row"><span>🌾 Comida (Prod / Pop / Forças):</span><strong>+${eb.foodProducedPerSec} / -${eb.popFoodPerSec} / -${eb.milFoodPerSec}/s</strong></div>
        `;
      }

      const trainQ = document.getElementById("c-train-queue");
      if (c.trainingQueue > 0) {
        const secs = Math.ceil(c.trainingQueue / 100);
        trainQ.textContent = `⏳ Treinando: ${fmt(c.trainingQueue)} homens (${secs}s restantes)`;
        trainQ.classList.remove("hidden");
      } else {
        trainQ.classList.add("hidden");
      }

      const prodQ = document.getElementById("c-prod-queue");
      if (c.productionQueue && c.productionQueue.length > 0) {
        const cur = c.productionQueue[0];
        prodQ.textContent = `⏳ Construindo ${cur.label}: ${cur.remainingSeconds}s (fila: ${c.productionQueue.length})`;
        prodQ.classList.remove("hidden");
      } else {
        prodQ.classList.add("hidden");
      }

      const ecoText = document.getElementById("input-eco-text");
      const agrText = document.getElementById("input-agr-text");
      if (document.activeElement !== ecoText && document.activeElement !== document.getElementById("input-eco-range")) {
        document.getElementById("input-eco-range").value = c.economyPoints;
        ecoText.value = fmtComma(c.economyPoints);
      }
      if (document.activeElement !== agrText && document.activeElement !== document.getElementById("input-agr-range")) {
        document.getElementById("input-agr-range").value = c.agriculturePoints;
        agrText.value = fmtComma(c.agriculturePoints);
      }

      for (const eq of equipmentList) {
        const countEl = document.getElementById(`eq-count-${eq.key}`);
        const btnEl = document.getElementById(`eq-btn-${eq.key}`);
        if (countEl) countEl.textContent = c.equipment[eq.key] || 0;
        if (btnEl) btnEl.disabled = eq.branch === "navy" && !c.coastal && eq.key !== "corvette";
      }

      const warSelect = document.getElementById("war-target");
      const prevVal = warSelect.value;
      const others = Object.values(gameState.countries)
        .filter((x) => x.id !== c.id)
        .sort((a, b) => a.name.localeCompare(b.name));
      warSelect.innerHTML = others.map((o) =>
        `<option value="${o.id}">${o.name} (${o.ownerId ? o.ownerName : "Neutro"})</option>`
      ).join("");
      if (prevVal && prevVal !== c.id) warSelect.value = prevVal;
      updateWarCityOptions();
      renderDiplomacyPanel(c);
      renderMarketPanel(c);
    } else {
      ownerControls.classList.add("hidden");
      foreignControls.classList.remove("hidden");
      document.getElementById("foreign-forces-summary").innerHTML =
        `<p class="hint-text">Inteligência: <strong>${c.intelLevel || 0}%</strong> • Defesa: ${c.soldiers !== null ? `${fmt(c.soldiers)} homens (+${c.defenseBonusPct || 0}%)` : "🔒 Oculta"} • ${c.coastal ? "Possui litoral" : "Sem litoral"}</p>`;
    }
  }

  function renderDiplomacyPanel(c) {
    if (!gameState) return;
    const others = gameState.players.filter((p) => p.userId !== currentUser.userId && p.online);
    const dipPlayerSel = document.getElementById("dip-target-player");
    const prevP = dipPlayerSel.value;
    dipPlayerSel.innerHTML = others.length
      ? others.map((p) => `<option value="${p.userId}">${p.dictatorTitle}</option>`).join("")
      : `<option value="">Nenhum outro ditador online</option>`;
    if (prevP && others.some((o) => o.userId === prevP)) dipPlayerSel.value = prevP;

    const passageSel = document.getElementById("dip-passage-country");
    const prevPass = passageSel.value;
    const allCountries = Object.values(gameState.countries)
      .filter((x) => x.id !== c.id && x.ownerId !== currentUser.userId)
      .sort((a, b) => a.name.localeCompare(b.name));
    passageSel.innerHTML = allCountries.map((x) => `<option value="${x.id}">${x.name}</option>`).join("");
    if (prevPass) passageSel.value = prevPass;

    const reqBox = document.getElementById("dip-requests-list");
    const myReqs = (gameState.treatyRequests || []).filter((r) => r.toUserId === currentUser.userId);
    reqBox.innerHTML = myReqs.map((r) => `
      <div class="city-row" style="align-items:center; gap:4px;">
        <span>${r.fromName}: <strong>${r.type}</strong> (${r.remainingSeconds}s)</span>
        <div>
          <button class="btn-action" onclick="window.__wdRespondTreaty('${r.id}', true)">Aceito</button>
          <button class="btn-action" onclick="window.__wdRespondTreaty('${r.id}', false)">Não Aceito</button>
        </div>
      </div>
    `).join("") || `<span class="hint-text">Nenhuma proposta pendente.</span>`;

    const trBox = document.getElementById("dip-treaties-list");
    const myTreaties = (gameState.treaties || []).filter((t) => t.userA === currentUser.userId || t.userB === currentUser.userId);
    const labels = {
      economic: "💰 Econômico (+2,39%)",
      defense: "🛡️ Defesa Mútua",
      nonAggression: "🕊️ Não Agressão",
      passage: "🛂 Passagem",
      alliance: "⭐ Aliança (Todos)",
    };
    trBox.innerHTML = myTreaties.map((t) => {
      const otherName = t.userA === currentUser.userId ? t.nameB : t.nameA;
      const leavingHtml = t.leaving
        ? `<div style="color:#fbbf24; font-size:10px;">⏳ ${t.leaving.byName} saindo da aliança (${t.leaving.remainingSeconds}s)</div>`
        : "";
      const btnLabel = t.type === "alliance" ? "Sair (5m)" : "✖";
      return `
        <div class="city-row" style="flex-direction:column; align-items:stretch; gap:4px;">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <span>${labels[t.type] || t.type} c/ ${otherName}</span>
            <button class="btn-action" style="flex:0" ${t.leaving ? "disabled" : ""} onclick="window.__wdCancelTreaty('${t.id}')">${btnLabel}</button>
          </div>
          ${leavingHtml}
        </div>
      `;
    }).join("") || `<span class="hint-text">Nenhum acordo ativo.</span>`;

    const warsBox = document.getElementById("dip-wars-list");
    const myWars = (gameState.wars || []).filter((w) => w.aggressorId === currentUser.userId || w.defenderId === currentUser.userId);
    warsBox.innerHTML = myWars.map((w) => {
      const pct = w.enemyInitialForce > 0 ? Math.min(100, (w.enemyLostForce / w.enemyInitialForce) * 100) : 100;
      return `
        <div class="city-row" style="flex-direction:column; gap:4px;">
          <div style="display:flex; justify-content:space-between; width:100%;">
            <span>⚔️ vs ${w.targetCountryName}</span>
            <strong>${pct.toFixed(1)}% / 5%</strong>
          </div>
          <button class="btn-action" onclick="window.__wdEndWar('${w.id}')">🕊️ Encerrar Guerra</button>
        </div>
      `;
    }).join("") || `<span class="hint-text">Nenhuma guerra ativa.</span>`;
  }

  window.__wdRespondTreaty = (requestId, accept) => {
    openLetterId = null;
    socket.emit("diplomacy:respond", { requestId, accept }, (res) => { if (res?.error) alert(res.error); });
  };
  window.__wdCancelTreaty = (treatyId) => {
    socket.emit("diplomacy:cancel", { treatyId }, (res) => { if (res?.error) alert(res.error); });
  };
  window.__wdEndWar = (warId) => {
    socket.emit("war:end", { warId }, (res) => { if (res?.error) alert(res.error); });
  };
  window.__wdToggleLetter = (requestId) => {
    openLetterId = openLetterId === requestId ? null : requestId;
    renderLetterTopup();
  };
  window.__wdDismissReturned = (id) => {
    dismissedReturnedIds.add(id);
    renderLetterTopup();
  };

  function renderLetterTopup() {
    const area = document.getElementById("letter-topup-area");
    if (!area || !gameState) return;

    const labels = {
      economic: "Acordo Econômico (+2,39%)",
      defense: "Defesa Mútua",
      nonAggression: "Pacto de Não Agressão",
      passage: "Direito de Passagem",
      alliance: "Aliança Completa (Todos)",
    };

    let html = "";

    // 1. Cartas devolvidas (não respondidas em 1 minuto) -> Top up em cima do telefone
    const returned = (gameState.returnedLetters || []).filter(
      (r) => r.fromUserId === currentUser.userId && !dismissedReturnedIds.has(r.id)
    );
    for (const r of returned) {
      html += `
        <div class="letter-card returned">
          <div class="letter-card-header">
            <span>✉️ ${r.toName}</span>
            <button class="icon-close" onclick="window.__wdDismissReturned('${r.id}')">✕</button>
          </div>
          <div style="color:#fca5a5; font-weight:700;">"${r.message}"</div>
          <div style="color:#94a3b8; font-size:10px; margin-top:2px;">(${labels[r.type] || r.type})</div>
        </div>
      `;
    }

    // 2. Cartas enviadas aguardando resposta
    const sent = (gameState.treatyRequests || []).filter((r) => r.fromUserId === currentUser.userId);
    for (const s of sent) {
      html += `
        <div class="letter-card">
          <div class="letter-card-header">
            <span>✉️ Enviando para ${s.toName}</span>
            <span style="color:#fbbf24;">${s.remainingSeconds}s</span>
          </div>
          <div style="color:#94a3b8;">${labels[s.type] || s.type}</div>
        </div>
      `;
    }

    // 3. Cartas recebidas -> Ícone da carta acima do telefone; ao clicar mostra Aceito / Não Aceito
    const incoming = (gameState.treatyRequests || []).filter((r) => r.toUserId === currentUser.userId);
    for (const inc of incoming) {
      if (openLetterId === inc.id) {
        html += `
          <div class="letter-card">
            <div class="letter-card-header">
              <span>✉️ Proposta de ${inc.fromName}</span>
              <span style="color:#fbbf24;">${inc.remainingSeconds}s</span>
            </div>
            <div style="margin-bottom:8px;">Tratado: <strong>${labels[inc.type] || inc.type}</strong></div>
            <div class="btn-row">
              <button class="btn-primary" style="flex:1; padding:6px;" onclick="window.__wdRespondTreaty('${inc.id}', true)">✅ Aceito</button>
              <button class="btn-danger" style="flex:1; padding:6px;" onclick="window.__wdRespondTreaty('${inc.id}', false)">❌ Não Aceito</button>
            </div>
          </div>
        `;
      } else {
        html += `
          <button class="letter-fab" onclick="window.__wdToggleLetter('${inc.id}')" title="Carta de ${inc.fromName} (${inc.remainingSeconds}s)">
            ✉️
            <span class="phone-badge">${inc.remainingSeconds}</span>
          </button>
        `;
      }
    }

    area.innerHTML = html;
  }

  document.getElementById("btn-propose-treaty").addEventListener("click", () => {
    const targetUserId = document.getElementById("dip-target-player").value;
    const type = document.getElementById("dip-type").value;
    if (!targetUserId) {
      alert("Selecione um ditador online.");
      return;
    }
    socket.emit("diplomacy:propose", { targetUserId, type }, (res) => {
      if (res?.error) alert(res.error);
    });
  });

  document.getElementById("btn-ask-passage").addEventListener("click", () => {
    const targetCountryId = document.getElementById("dip-passage-country").value;
    socket.emit("diplomacy:propose", { targetCountryId, type: "passage" }, (res) => {
      if (res?.error) alert(res.error);
    });
  });

  function buildStaticEquipmentUI() {
    const list = document.getElementById("equipment-build-list");
    const warGrid = document.getElementById("war-equip-inputs");
    list.innerHTML = "";
    warGrid.innerHTML = "";

    for (const eq of equipmentList) {
      const row = document.createElement("div");
      row.className = "equip-row";
      row.innerHTML = `
        <span>${eq.branch === "navy" ? "⚓" : "✈️"} ${eq.label} (${eq.buildTime}s • Peso ${eq.attackWeight}): <strong id="eq-count-${eq.key}">0</strong></span>
        <button id="eq-btn-${eq.key}" type="button">+1</button>
      `;
      row.querySelector("button").addEventListener("click", () => {
        socket.emit("game:buildEquipment", { countryId: selectedCountryId, equipKey: eq.key, quantity: 1 }, (res) => {
          if (res?.error) alert(res.error);
        });
      });
      list.appendChild(row);

      const wItem = document.createElement("div");
      wItem.className = "war-equip-item";
      wItem.innerHTML = `
        <label>${eq.label}</label>
        <input id="war-eq-${eq.key}" type="number" min="0" value="0" />
      `;
      warGrid.appendChild(wItem);
    }

    // Popular itens do Mercado para venda (Comida + Equipamentos Militares com preço real)
    const mktOptionsHtml = `<option value="food:food" data-price="1000">🌾 Comida (Ref: 1.000 $)</option>` +
      equipmentList.map((eq) =>
        `<option value="equipment:${eq.key}" data-price="${eq.realPricePem}">${eq.branch === "navy" ? "⚓" : "✈️"} ${eq.label} (Ref: ${fmt(eq.realPricePem)} $)</option>`
      ).join("");

    const mktSel = document.getElementById("mkt-item");
    if (mktSel) {
      mktSel.innerHTML = mktOptionsHtml;
      mktSel.addEventListener("change", () => {
        const opt = mktSel.selectedOptions[0];
        if (opt?.dataset?.price) {
          document.getElementById("mkt-price").value = opt.dataset.price;
        }
      });
    }
  }

  function renderMarketPanel(c) {
    const box = document.getElementById("mkt-listings");
    if (!box || !gameState) return;
    const listings = gameState.marketListings || [];
    const stockMap = gameState.globalMarketStock || {};
    const foodPrice = gameState.foodRealPricePem || 1000;

    let html = listings.map((l) => {
      const isMine = l.sellerUserId === currentUser.userId;
      const isSelected = selectedMarketItem?.source === "listing" && selectedMarketItem?.id === l.id;
      return `
        <div class="city-row" style="flex-direction:column; gap:4px; cursor:pointer; border:1px solid ${isSelected ? "#f97316" : "#f59e0b"}; background:${isSelected ? "rgba(249,115,22,0.15)" : "var(--surface)"};"
             onclick="${isMine ? "" : `window.__wdSelectMarketListing('${l.id}')`}">
          <div style="display:flex; justify-content:space-between; width:100%;">
            <span><strong>${l.itemLabel}</strong> (${l.sellerName})</span>
            <strong>${fmt(l.unitPrice)} $/un</strong>
          </div>
          <div style="display:flex; justify-content:space-between; width:100%; font-size:10px; color:#94a3b8;">
            <span>À venda: <strong>${fmt(l.quantity)} un.</strong></span>
            <span>Lote: ${fmt(l.totalPrice)} $</span>
          </div>
          ${isMine ? `<button class="btn-action" onclick="event.stopPropagation(); window.__wdCancelMarket('${l.id}')">✖ Cancelar Oferta</button>` : ""}
        </div>
      `;
    }).join("");

    // Comida no Mercado Global
    const foodStock = stockMap.food ?? 0;
    const foodSelected = selectedMarketItem?.source === "direct" && selectedMarketItem?.itemKey === "food";
    html += `
      <div class="city-row" style="flex-direction:column; gap:3px; cursor:pointer; border:1px solid ${foodSelected ? "#f97316" : "var(--border)"}; background:${foodSelected ? "rgba(249,115,22,0.15)" : "var(--surface)"};"
           onclick="window.__wdSelectMarketDirect('food','food','🌾 Comida',${foodStock},${foodPrice})">
        <div style="display:flex; justify-content:space-between; width:100%;">
          <span>🌾 <strong>Comida (Mercado Global)</strong></span>
          <strong>${fmt(foodPrice)} $/un</strong>
        </div>
        <div style="font-size:10px; color:#94a3b8;">À venda: <strong>${fmt(foodStock)} un.</strong></div>
      </div>
    `;

    // Equipamentos Militares no Mercado Global
    for (const eq of equipmentList) {
      const eqStock = stockMap[eq.key] ?? 0;
      const lockedNavy = eq.branch === "navy" && !c.coastal && eq.key !== "corvette";
      const isSel = selectedMarketItem?.source === "direct" && selectedMarketItem?.itemKey === eq.key;
      html += `
        <div class="city-row" style="flex-direction:column; gap:3px; cursor:${lockedNavy ? "not-allowed" : "pointer"}; opacity:${lockedNavy ? "0.5" : "1"}; border:1px solid ${isSel ? "#f97316" : "var(--border)"}; background:${isSel ? "rgba(249,115,22,0.15)" : "var(--surface)"};"
             onclick="${lockedNavy ? "" : `window.__wdSelectMarketDirect('equipment','${eq.key}','${eq.label}',${eqStock},${eq.realPricePem})`}">
          <div style="display:flex; justify-content:space-between; width:100%;">
            <span>${eq.branch === "navy" ? "⚓" : "✈️"} <strong>${eq.label}</strong> (Peso ${eq.attackWeight})</span>
            <strong>${fmt(eq.realPricePem)} $</strong>
          </div>
          <div style="font-size:10px; color:#94a3b8;">
            À venda: <strong>${fmt(eqStock)} un.</strong> ${lockedNavy ? "• 🔒 Requer litoral" : ""}
          </div>
        </div>
      `;
    }

    box.innerHTML = html;
    updateMarketSelectionUI();
  }

  function updateMarketSelectionUI() {
    const lbl = document.getElementById("mkt-selected-label");
    const qtyInput = document.getElementById("mkt-buy-qty");
    const totalEl = document.getElementById("mkt-buy-total");
    const btnBuy = document.getElementById("btn-market-buy-selected");

    if (!selectedMarketItem) {
      lbl.textContent = "Nenhum item selecionado";
      totalEl.textContent = "Total: 0 $";
      btnBuy.disabled = true;
      return;
    }

    // Sincronizar estoque atualizado
    if (selectedMarketItem.source === "direct") {
      const sKey = selectedMarketItem.itemType === "food" ? "food" : selectedMarketItem.itemKey;
      selectedMarketItem.stock = gameState?.globalMarketStock?.[sKey] ?? 0;
    }

    const isListing = selectedMarketItem.source === "listing";
    qtyInput.disabled = isListing;
    if (isListing) qtyInput.value = selectedMarketItem.stock;

    const qty = Math.max(1, Math.min(selectedMarketItem.stock || 1, Number(qtyInput.value) || 1));
    lbl.textContent = `Selecionado: ${selectedMarketItem.label} (À venda: ${fmt(selectedMarketItem.stock)} un.)`;
    totalEl.textContent = `Total: ${fmt(qty * selectedMarketItem.unitPrice)} $`;
    btnBuy.disabled = selectedMarketItem.stock <= 0;
  }

  window.__wdSelectMarketDirect = (itemType, itemKey, label, stock, unitPrice) => {
    selectedMarketItem = { source: "direct", itemType, itemKey, label, stock, unitPrice };
    document.getElementById("mkt-buy-qty").value = itemType === "food" ? 1000 : 1;
    renderMarketPanel(gameState.countries[selectedCountryId]);
  };

  window.__wdSelectMarketListing = (listingId) => {
    const l = (gameState?.marketListings || []).find((x) => x.id === listingId);
    if (!l) return;
    selectedMarketItem = {
      source: "listing",
      id: l.id,
      itemType: l.itemType,
      itemKey: l.itemKey,
      label: l.itemLabel,
      stock: l.quantity,
      unitPrice: l.unitPrice,
    };
    renderMarketPanel(gameState.countries[selectedCountryId]);
  };

  document.getElementById("mkt-buy-qty").addEventListener("input", updateMarketSelectionUI);

  document.getElementById("btn-market-buy-selected").addEventListener("click", () => {
    if (!selectedMarketItem) return;
    if (selectedMarketItem.source === "listing") {
      socket.emit("market:buy", { countryId: selectedCountryId, listingId: selectedMarketItem.id }, (res) => {
        if (res?.error) alert(res.error);
        else { selectedMarketItem = null; }
      });
    } else {
      const quantity = Number(document.getElementById("mkt-buy-qty").value);
      socket.emit("market:buyDirect", {
        countryId: selectedCountryId,
        itemType: selectedMarketItem.itemType,
        itemKey: selectedMarketItem.itemKey,
        quantity,
      }, (res) => {
        if (res?.error) alert(res.error);
      });
    }
  });

  window.__wdCancelMarket = (listingId) => {
    socket.emit("market:cancel", { listingId }, (res) => {
      if (res?.error) alert(res.error);
    });
  };

  document.getElementById("btn-market-sell").addEventListener("click", () => {
    const val = document.getElementById("mkt-item").value || "food:food";
    const [itemType, itemKey] = val.split(":");
    const quantity = Number(document.getElementById("mkt-qty").value);
    const unitPrice = Number(document.getElementById("mkt-price").value);
    socket.emit("market:sell", { countryId: selectedCountryId, itemType, itemKey, quantity, unitPrice }, (res) => {
      if (res?.error) alert(res.error);
    });
  });

  // ── CONTROLES DE COMANDO ──
  document.querySelectorAll(".cmd-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".cmd-tab").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".cmd-pane").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  document.getElementById("btn-claim-country").addEventListener("click", () => {
    socket.emit("game:claimCountry", { countryId: selectedCountryId }, (res) => {
      if (res?.error) alert(res.error);
    });
  });

  const ecoRange = document.getElementById("input-eco-range");
  const ecoText = document.getElementById("input-eco-text");
  const agrRange = document.getElementById("input-agr-range");
  const agrText = document.getElementById("input-agr-text");

  ecoRange.addEventListener("input", () => { ecoText.value = fmtComma(ecoRange.value); });
  agrRange.addEventListener("input", () => { agrText.value = fmtComma(agrRange.value); });
  ecoText.addEventListener("input", () => {
    const v = parseFloat(ecoText.value.replace(",", "."));
    if (!Number.isNaN(v)) ecoRange.value = Math.max(0, Math.min(10, v));
  });
  agrText.addEventListener("input", () => {
    const v = parseFloat(agrText.value.replace(",", "."));
    if (!Number.isNaN(v)) agrRange.value = Math.max(0, Math.min(10, v));
  });

  document.getElementById("btn-save-invest").addEventListener("click", () => {
    socket.emit("game:setInvestments", {
      countryId: selectedCountryId,
      economyPoints: ecoText.value,
      agriculturePoints: agrText.value,
    }, (res) => {
      if (res?.error) alert(res.error);
    });
  });

  document.querySelectorAll("[data-factory]").forEach((btn) => {
    btn.addEventListener("click", () => {
      socket.emit("game:buildFactory", {
        countryId: selectedCountryId,
        quantity: Number(btn.dataset.factory),
      }, (res) => {
        if (res?.error) alert(res.error);
      });
    });
  });

  document.querySelectorAll("[data-farm]").forEach((btn) => {
    btn.addEventListener("click", () => {
      socket.emit("game:buildFarm", {
        countryId: selectedCountryId,
        quantity: Number(btn.dataset.farm),
      }, (res) => {
        if (res?.error) alert(res.error);
      });
    });
  });

  document.getElementById("btn-build-base").addEventListener("click", () => {
    socket.emit("game:buildDefenseBase", { countryId: selectedCountryId, quantity: 1 }, (res) => {
      if (res?.error) alert(res.error);
    });
  });

  document.getElementById("btn-build-fort").addEventListener("click", () => {
    socket.emit("game:buildFortification", { countryId: selectedCountryId, quantity: 1 }, (res) => {
      if (res?.error) alert(res.error);
    });
  });

  document.getElementById("btn-toggle-patrol").addEventListener("click", () => {
    socket.emit("game:togglePatrol", { countryId: selectedCountryId }, (res) => {
      if (res?.error) alert(res.error);
    });
  });

  document.getElementById("btn-pause-training").addEventListener("click", () => {
    socket.emit("game:toggleTrainingPause", { countryId: selectedCountryId }, (res) => {
      if (res?.error) alert(res.error);
    });
  });

  document.getElementById("btn-build-intel").addEventListener("click", () => {
    socket.emit("game:buildIntelCenter", { countryId: selectedCountryId }, (res) => {
      if (res?.error) alert(res.error);
    });
  });

  document.getElementById("btn-spy-country").addEventListener("click", () => {
    const myFirst = Object.values(gameState.countries).find((c) => c.ownerId === currentUser.userId);
    if (!myFirst) {
      alert("Reivindique um país inicial primeiro!");
      return;
    }
    const box = document.getElementById("spy-report-box");
    socket.emit("game:spyCountry", { fromCountryId: myFirst.id, targetCountryId: selectedCountryId }, (res) => {
      if (res?.error) {
        box.innerHTML = `<strong style="color:#f87171;">${res.error}</strong>`;
        box.classList.remove("hidden");
        return;
      }
      const r = res.report;
      box.innerHTML = `
        <strong>🕵️ Espionagem: ${r.targetName} (Força: ${r.strength}%)</strong><br/>
        <div style="color:#93c5fd; margin-bottom:4px;">${r.strength < 70 ? "🔓 Economia revelada! Espione mais para revelar Tropas (70%) e Mensagens (100%)." : r.strength < 100 ? "🔓 Economia + Tropas/Frota reveladas! Espione mais para Cartas e Mensagens (100%)." : "🔓 Acesso Total (100%)!"}</div>
        <div><strong>✉️ Cartas (${r.letters.length}):</strong> ${r.letters.map((l) => `${l.fromName}→${l.toName} (${l.type})`).join(", ") || (r.strength < 100 ? "🔒 Requer 100%" : "Nenhuma")}</div>
        <div><strong>🤝 Alianças/Acordos (${r.alliances.length}):</strong> ${r.alliances.map((a) => `${a.nameA}↔${a.nameB} (${a.type})`).join(", ") || (r.strength < 100 ? "🔒 Requer 100%" : "Nenhum")}</div>
        <div><strong>📞 Ligações (${r.calls.length}):</strong> ${r.calls.map((c) => `${c.fromName}→${c.targetNames.join(",")}`).join(" | ") || (r.strength < 100 ? "🔒 Requer 100%" : "Nenhuma")}</div>
        <div><strong>💬 Mensagens (${r.messages.length}):</strong> ${r.messages.slice(-4).map((m) => `${m.senderName}: "${m.text}"`).join(" | ") || (r.strength < 100 ? "🔒 Requer 100%" : "Nenhuma")}</div>
      `;
      box.classList.remove("hidden");
    });
  });

  function updateWarCityOptions() {
    const targetId = document.getElementById("war-target").value;
    const citySel = document.getElementById("war-city");
    const prevCity = citySel.value;
    const target = gameState?.countries[targetId];
    const cities = target?.cities || [];
    citySel.innerHTML = `<option value="">Fronteira Geral (sem ataque urbano)</option>` +
      cities.map((ct) => `<option value="${ct.id}">🏙️ ${ct.name} (${fmt(ct.population)} hab. • -20%)</option>`).join("");
    if (prevCity && cities.some((ct) => ct.id === prevCity)) {
      citySel.value = prevCity;
    }
  }

  document.getElementById("war-target").addEventListener("change", () => {
    positionedXY = null;
    document.getElementById("war-pos-label").textContent = "Posição: Centro do país destino";
    updateWarCityOptions();
  });

  document.querySelectorAll("[data-soldiers]").forEach((btn) => {
    btn.addEventListener("click", () => {
      socket.emit("game:trainSoldiers", {
        countryId: selectedCountryId,
        quantity: Number(btn.dataset.soldiers),
      }, (res) => {
        if (res?.error) alert(res.error);
      });
    });
  });

  document.getElementById("btn-pick-square").addEventListener("click", () => {
    pickingSquareMode = !pickingSquareMode;
    document.getElementById("btn-pick-square").textContent = pickingSquareMode
      ? "🎯 Clique em um quadrado no mapa agora..."
      : "📍 Posicionar Tropas em Quadrado no Mapa";
  });

  document.getElementById("btn-launch-attack").addEventListener("click", () => {
    const toCountryId = document.getElementById("war-target").value;
    const targetCityId = document.getElementById("war-city").value || null;
    const soldiers = Number(document.getElementById("war-soldiers").value);
    const payload = { soldiers, targetCityId, posXY: positionedXY };
    for (const eq of equipmentList) {
      payload[eq.key] = Number(document.getElementById(`war-eq-${eq.key}`).value) || 0;
    }
    socket.emit("game:moveTroops", {
      fromCountryId: selectedCountryId,
      toCountryId,
      payload,
    }, (res) => {
      if (res?.error) alert(res.error);
    });
  });

  document.getElementById("btn-prepare-invasion").addEventListener("click", () => {
    const myFirst = Object.values(gameState.countries).find((c) => c.ownerId === currentUser.userId);
    if (!myFirst) {
      alert("Reivindique um país inicial primeiro!");
      return;
    }
    const targetId = selectedCountryId;
    selectCountry(myFirst.id);
    document.querySelector('.cmd-tab[data-tab="war"]').click();
    setTimeout(() => {
      document.getElementById("war-target").value = targetId;
      updateWarCityOptions();
    }, 50);
  });

  document.getElementById("btn-restart-match").addEventListener("click", () => {
    socket.emit("game:restartMatch", {}, (res) => {
      if (res?.error) alert(res.error);
    });
  });

  // ── CHAT NO CANTO SUPERIOR DIREITO ──
  const chatDrawer = document.getElementById("chat-drawer");
  document.getElementById("btn-toggle-chat").addEventListener("click", () => {
    chatOpen = !chatOpen;
    chatDrawer.classList.toggle("hidden", !chatOpen);
    if (chatOpen) {
      unreadChat = 0;
      document.getElementById("chat-unread-badge").classList.add("hidden");
    }
  });
  document.getElementById("btn-close-chat").addEventListener("click", () => {
    chatOpen = false;
    chatDrawer.classList.add("hidden");
  });

  document.getElementById("chat-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = document.getElementById("chat-input");
    const text = input.value.trim();
    if (!text) return;
    const targetUserId = document.getElementById("chat-target").value || null;
    socket.emit("chat:send", { text, targetUserId });
    input.value = "";
  });

  function appendChatMessage(msg) {
    const box = document.getElementById("chat-messages");
    const isOwn = msg.senderId === currentUser.userId;
    const div = document.createElement("div");
    div.className = `chat-msg ${isOwn ? "own" : "other"} ${msg.targetUserId ? "dm" : ""}`;
    const time = new Date(msg.timestamp).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    div.innerHTML = `
      <span class="chat-meta">${isOwn ? "Você" : msg.senderName}${msg.targetUserId ? " (Privado)" : ""} • ${time}</span>
      <div class="chat-bubble"></div>
    `;
    div.querySelector(".chat-bubble").textContent = msg.text;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }

  function updatePlayerSelects() {
    if (!gameState) return;
    const others = gameState.players.filter((p) => p.userId !== currentUser.userId && p.online && !p.isAI);

    const chatTarget = document.getElementById("chat-target");
    const prevChat = chatTarget.value;
    chatTarget.innerHTML = `<option value="">🌐 Chat Global (Todos)</option>` +
      others.map((p) => `<option value="${p.userId}">🔒 ${p.dictatorTitle}</option>`).join("");
    chatTarget.value = prevChat;

    const phoneList = document.getElementById("phone-player-list");
    const checked = new Set(Array.from(phoneList.querySelectorAll("input:checked")).map((i) => i.value));
    if (others.length === 0) {
      phoneList.innerHTML = `<p class="hint-text">Nenhum outro ditador online no momento.</p>`;
    } else {
      phoneList.innerHTML = others.map((p) => `
        <label class="phone-player-item">
          <input type="checkbox" value="${p.userId}" ${checked.has(p.userId) ? "checked" : ""} />
          <span>${p.dictatorTitle}</span>
        </label>
      `).join("");

      phoneList.querySelectorAll("input[type='checkbox']").forEach((cb) => {
        cb.addEventListener("change", () => {
          const totalChecked = phoneList.querySelectorAll("input:checked").length;
          if (totalChecked > 4) {
            cb.checked = false;
            alert("Máximo de 5 pessoas na chamada (você + 4 jogadores).");
          }
        });
      });
    }
  }

  // ── TELEFONE NO CANTO INFERIOR DIREITO (WEBRTC ATÉ 5 PESSOAS) ──
  const phonePanel = document.getElementById("phone-panel");
  document.getElementById("btn-toggle-phone").addEventListener("click", () => {
    phoneOpen = !phoneOpen;
    phonePanel.classList.toggle("hidden", !phoneOpen);
    document.getElementById("phone-badge").classList.add("hidden");
  });
  document.getElementById("btn-close-phone").addEventListener("click", () => {
    phoneOpen = false;
    phonePanel.classList.add("hidden");
  });

  async function ensureMicrophone() {
    if (localStream) return localStream;
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      return localStream;
    } catch {
      alert("Microfone não disponível ou permissão negada. A chamada continuará em modo escuta.");
      return null;
    }
  }

  function createPeer(remoteUserId, remoteName, isInitiator) {
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    });
    peers.set(remoteUserId, pc);
    callParticipants.set(remoteUserId, remoteName || "Ditador");
    renderCallParticipants();

    if (localStream) {
      localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));
    }

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        socket.emit("call:signal", {
          callId: activeCallId,
          toUserId: remoteUserId,
          signal: { candidate: e.candidate },
        });
      }
    };

    pc.ontrack = (e) => {
      let audio = document.getElementById(`audio-${remoteUserId}`);
      if (!audio) {
        audio = document.createElement("audio");
        audio.id = `audio-${remoteUserId}`;
        audio.autoplay = true;
        document.getElementById("remote-audios").appendChild(audio);
      }
      audio.srcObject = e.streams[0];
    };

    if (isInitiator) {
      pc.createOffer().then((offer) => {
        pc.setLocalDescription(offer);
        socket.emit("call:signal", {
          callId: activeCallId,
          toUserId: remoteUserId,
          signal: { sdp: offer },
        });
      });
    }
    return pc;
  }

  function renderCallParticipants() {
    const list = document.getElementById("call-participants-list");
    const items = [`<div>🎙️ Você (${currentUser.dictatorTitle})</div>`];
    for (const [, name] of callParticipants.entries()) {
      items.push(`<div>🔊 ${name}</div>`);
    }
    list.innerHTML = items.join("");
  }

  function showPhoneView(view) {
    document.getElementById("phone-idle-view").classList.toggle("hidden", view !== "idle");
    document.getElementById("phone-active-view").classList.toggle("hidden", view !== "active");
    document.getElementById("phone-incoming-view").classList.toggle("hidden", view !== "incoming");
  }

  document.getElementById("btn-start-call").addEventListener("click", async () => {
    const targetUserIds = Array.from(document.querySelectorAll("#phone-player-list input:checked")).map((i) => i.value);
    if (targetUserIds.length === 0) {
      alert("Selecione pelo menos 1 jogador para ligar.");
      return;
    }
    await ensureMicrophone();
    socket.emit("call:start", { targetUserIds }, (res) => {
      if (res?.error) {
        alert(res.error);
        return;
      }
      activeCallId = res.callId;
      callParticipants.clear();
      renderCallParticipants();
      showPhoneView("active");
    });
  });

  document.getElementById("btn-accept-call").addEventListener("click", async () => {
    if (!incomingCall) return;
    await ensureMicrophone();
    activeCallId = incomingCall.callId;
    socket.emit("call:accept", { callId: activeCallId }, (res) => {
      if (res?.error) {
        alert(res.error);
        showPhoneView("idle");
        return;
      }
      callParticipants.clear();
      for (const pid of res.existingParticipants || []) {
        const p = gameState?.players.find((x) => x.userId === pid);
        createPeer(pid, p?.dictatorTitle || "Ditador", true);
      }
      showPhoneView("active");
    });
  });

  document.getElementById("btn-reject-call").addEventListener("click", () => {
    if (incomingCall) {
      socket.emit("call:reject", { callId: incomingCall.callId });
      incomingCall = null;
    }
    showPhoneView("idle");
  });

  document.getElementById("btn-toggle-mute").addEventListener("click", () => {
    isMuted = !isMuted;
    if (localStream) {
      localStream.getAudioTracks().forEach((t) => { t.enabled = !isMuted; });
    }
    document.getElementById("btn-toggle-mute").textContent = isMuted ? "🔇 Desmutar" : "🎙️ Mutar";
  });

  document.getElementById("btn-hangup").addEventListener("click", endCallCleanup);

  function endCallCleanup() {
    if (activeCallId) {
      socket.emit("call:leave", { callId: activeCallId });
    }
    activeCallId = null;
    for (const pc of peers.values()) pc.close();
    peers.clear();
    callParticipants.clear();
    document.getElementById("remote-audios").innerHTML = "";
    showPhoneView("idle");
  }

  function setupPhoneSocketListeners() {
    socket.on("call:incoming", (data) => {
      if (activeCallId) return;
      incomingCall = data;
      document.getElementById("incoming-caller-name").textContent = data.fromName;
      showPhoneView("incoming");
      phoneOpen = true;
      phonePanel.classList.remove("hidden");
    });

    socket.on("call:userJoined", ({ userId, name }) => {
      if (!peers.has(userId)) {
        createPeer(userId, name, false);
      }
    });

    socket.on("call:signal", async ({ fromUserId, fromName, signal }) => {
      let pc = peers.get(fromUserId);
      if (!pc) pc = createPeer(fromUserId, fromName, false);

      if (signal.sdp) {
        await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        if (signal.sdp.type === "offer") {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit("call:signal", {
            callId: activeCallId,
            toUserId: fromUserId,
            signal: { sdp: answer },
          });
        }
      } else if (signal.candidate) {
        await pc.addIceCandidate(new RTCIceCandidate(signal.candidate)).catch(() => {});
      }
    });

    socket.on("call:userLeft", ({ userId }) => {
      const pc = peers.get(userId);
      if (pc) pc.close();
      peers.delete(userId);
      callParticipants.delete(userId);
      const audio = document.getElementById(`audio-${userId}`);
      if (audio) audio.remove();
      renderCallParticipants();
    });
  }

  tryAutoLogin();
})();
