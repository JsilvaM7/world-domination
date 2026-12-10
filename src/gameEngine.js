const { v4: uuidv4 } = require("uuid");
const { loadWorldCountries } = require("./countriesData");

const MATCH_DURATION_SECONDS = 3600; // 1 hora máxima por partida
const ANNEXATION_SECONDS = 25; // Tempo de anexação após conquistar um país

const PLAYER_COLORS = [
  "#ef4444", "#3b82f6", "#10b981", "#f59e0b", "#8b5cf6",
  "#ec4899", "#06b6d4", "#84cc16", "#f97316", "#14b8a6",
  "#6366f1", "#eab308", "#d946ef", "#0ea5e9", "#22c55e",
];

const EQUIPMENT_LIST = [
  { key: "corvette", label: "Corveta", branch: "navy", power: 20, attackWeight: 180, realPricePem: 150000000, crew: 120, buildTime: 5 },
  { key: "frigate", label: "Fragata", branch: "navy", power: 32, attackWeight: 420, realPricePem: 450000000, crew: 250, buildTime: 8 },
  { key: "destroyer", label: "Destróier", branch: "navy", power: 45, attackWeight: 780, realPricePem: 1200000000, crew: 350, buildTime: 11 },
  { key: "submarine", label: "Submarino", branch: "navy", power: 55, attackWeight: 950, realPricePem: 1800000000, crew: 150, buildTime: 14 },
  { key: "carrier", label: "Porta-Aviões", branch: "navy", power: 90, attackWeight: 2500, realPricePem: 8500000000, crew: 2500, buildTime: 23 },
  { key: "attackAircraft", label: "Avião de Ataque", branch: "air", power: 40, attackWeight: 320, realPricePem: 65000000, crew: 4, buildTime: 10 },
  { key: "airSuperiority", label: "Superioridade Aérea", branch: "air", power: 50, attackWeight: 480, realPricePem: 110000000, crew: 2, buildTime: 13 },
];

const FOOD_REAL_PRICE_PEM = 1000;

const AI_PROFILES = [
  { id: "ai-1", name: "IA MarechalVex", color: "#a855f7", preferredCountry: "276" }, // Alemanha
  { id: "ai-2", name: "IA GeneralKael", color: "#ec4899", preferredCountry: "792" }, // Turquia
  { id: "ai-3", name: "IA AlmiranteZorn", color: "#06b6d4", preferredCountry: "032" }, // Argentina
  { id: "ai-4", name: "IA ChancelerNox", color: "#84cc16", preferredCountry: "818" }, // Egito
  { id: "ai-5", name: "IA EstrategistaSol", color: "#eab308", preferredCountry: "764" }, // Tailândia
];

class GameEngine {
  constructor(io, roomId = "sala-1", roomName = "Sala 1") {
    this.io = io;
    this.roomId = roomId;
    this.roomName = roomName;
    this.worldData = loadWorldCountries();
    this.players = new Map();
    this.countries = new Map();
    this.dispatches = [];
    this.chatMessages = [];
    this.callLogs = []; // { fromUserId, fromName, targetNames, timestamp }
    this.intelMap = new Map(); // observerUserId -> Map<targetCountryId, { strength }>
    this.treaties = [];
    this.treatyRequests = [];
    this.returnedLetters = [];
    this.wars = [];
    this.marketListings = []; // { id, sellerUserId, sellerName, sellerCountryId, itemType, itemKey, itemLabel, quantity, unitPrice }
    this.globalMarketStock = {
      food: 500000,
      corvette: 120,
      frigate: 85,
      destroyer: 50,
      submarine: 40,
      carrier: 12,
      attackAircraft: 150,
      airSuperiority: 100,
    };
    this.matchRemainingSeconds = MATCH_DURATION_SECONDS;
    this.matchStatus = "waiting"; // Só começa quando alguém reivindica um país
    this.winner = null;
    this.resetCountdown = 0;
    this.tickInterval = null;
    this.aiTickCounter = 0;

    this.initMatch();
  }

  emitRoom(event, payload) {
    this.io.to(this.roomId).emit(event, payload);
  }

  initMatch() {
    this.countries.clear();
    this.dispatches = [];
    this.intelMap.clear();
    this.treaties = [];
    this.treatyRequests = [];
    this.returnedLetters = [];
    this.wars = [];
    this.marketListings = []; // { id, sellerUserId, sellerName, sellerCountryId, itemType, itemKey, itemLabel, quantity, unitPrice }
    this.globalMarketStock = {
      food: 500000,
      corvette: 120,
      frigate: 85,
      destroyer: 50,
      submarine: 40,
      carrier: 12,
      attackAircraft: 150,
      airSuperiority: 100,
    };
    this.matchRemainingSeconds = MATCH_DURATION_SECONDS;
    this.matchStatus = "waiting";
    this.winner = null;
    this.resetCountdown = 0;
    this.aiTickCounter = 0;

    this.totalWorldKm2 = this.worldData.countries.reduce((acc, c) => acc + c.areaKm2, 0) || 1;
    const totalWorldKm2 = this.totalWorldKm2;

    for (const base of this.worldData.countries) {
      // Divide o mundo em ~10.000 quadrados proporcionais à área de cada país
      const totalSquares = Math.max(1, Math.round((base.areaKm2 / totalWorldKm2) * 10000));
      const initialSoldiers = Math.max(500, totalSquares * 300);
      const initialPopProd = base.population * 1000;

      this.countries.set(base.id, {
        id: base.id,
        name: base.name,
        englishName: base.englishName,
        areaKm2: base.areaKm2,
        totalSquares,
        arablePct: base.arablePct,
        arableKm2: base.arableKm2,
        coastal: base.coastal,
        neighbors: base.neighbors || [],
        biome: base.biome,
        centroid: base.centroid,
        cities: (base.cities || []).map((ct) => ({ ...ct })),

        ownerId: null,
        ownerName: "Governo Independente",
        ownerColor: base.biome ? base.biome.color : "#334155",
        annexation: null, // { newOwnerId, newOwnerName, newOwnerColor, remainingSeconds, totalSeconds }
        occupyingForces: [], // Tropas posicionadas no país invadido tomando quadrados pelo peso

        population: base.population,
        money: initialPopProd * 0.5,
        food: Math.round(base.arableKm2 * 10 + base.population * 0.01),
        famine: false,

        economyPoints: 5.0,
        agriculturePoints: 5.0,
        factories: 1,
        farms: 1, // Cada fazenda adiciona +0,89% à produção atual de comida
        factoryBonusPct: 0,

        defenseBases: 0, // +35% defesa cada
        fortifications: 0, // +10% defesa cada
        patrolling: false, // Patrulha ativa (+15% defesa)
        intelligenceCenter: false, // Protege contra espionagem (0,05% eco.)

        soldiers: initialSoldiers,
        trainingQueue: 0, // 1 segundo por tropa/soldado
        trainingPaused: false,
        productionQueue: [], // [{ equipKey, label, remainingSeconds, totalSeconds }]
        equipment: {
          destroyer: base.coastal ? 2 : 0,
          frigate: base.coastal ? 3 : 0,
          corvette: base.coastal ? 4 : 0,
          carrier: base.coastal && base.population > 50000000 ? 1 : 0,
          submarine: base.coastal ? 2 : 0,
          attackAircraft: 5,
          airSuperiority: 5,
        },
      });
    }

    let colorIdx = 0;
    for (const player of this.players.values()) {
      player.color = PLAYER_COLORS[colorIdx % PLAYER_COLORS.length];
      colorIdx++;
    }
  }

  start() {
    if (this.tickInterval) clearInterval(this.tickInterval);
    this.tickInterval = setInterval(() => this.tick(), 1000);
  }

  getPopulationProduction(country) {
    return country.population * 1000;
  }

  getFactoryCost(country) {
    return Math.round(this.getPopulationProduction(country) * 0.10);
  }

  getFarmCost(country) {
    // Custo da fazenda varia conforme a dificuldade do bioma (deserto/tundra mais caros para irrigar/estufas)
    const biome = country.biome || { subsistenceMult: 1, agriMult: 1 };
    const biomeDifficulty = Math.max(0.85, biome.subsistenceMult / Math.max(0.4, biome.agriMult));
    return Math.round(this.getPopulationProduction(country) * 0.05 * biomeDifficulty);
  }

  getEquipmentCost(country) {
    return Math.round(this.getPopulationProduction(country) * 0.005);
  }

  getSoldierCost(country) {
    return Math.max(100, Math.round(this.getPopulationProduction(country) * 0.001));
  }

  getBaseCost(country) {
    return Math.round(this.getPopulationProduction(country) * 0.08);
  }

  getFortificationCost(country) {
    return Math.round(this.getPopulationProduction(country) * 0.025);
  }

  getDefenseMultiplier(country) {
    const biomeDef = country.biome ? country.biome.defenseBonus : 0;
    const patrolBonus = country.patrolling ? 0.15 : 0;
    return Math.max(0.5, 1 + (country.defenseBases * 0.35) + (country.fortifications * 0.10) + patrolBonus + biomeDef);
  }

  getEspionageCost(country) {
    // Custo reduzido: 0,005% (0.00005) da produção da economia do país
    return Math.max(10, Math.round(this.getPopulationProduction(country) * 0.00005));
  }

  registerPlayer(user) {
    let player = this.players.get(user.userId);
    if (!player) {
      const color = PLAYER_COLORS[this.players.size % PLAYER_COLORS.length];
      player = {
        userId: user.userId,
        username: user.username,
        dictatorTitle: user.dictatorTitle,
        color,
        online: true,
      };
      this.players.set(user.userId, player);
    } else {
      player.online = true;
    }
    return player;
  }

  setPlayerOnline(userId, online) {
    const p = this.players.get(userId);
    if (p) p.online = online;
  }

  claimCountry(userId, countryId) {
    const player = this.players.get(userId);
    if (!player) return { error: "Jogador não autenticado." };

    const country = this.countries.get(countryId);
    if (!country) return { error: "País não encontrado." };

    if (country.ownerId && country.ownerId !== userId) {
      return { error: "Este país já pertence a outro ditador!" };
    }

    const ownedCount = Array.from(this.countries.values()).filter((c) => c.ownerId === userId).length;
    if (ownedCount > 0 && country.ownerId === null) {
      return { error: "Você já comanda uma nação! Para expandir, envie tropas para conquistar outros países." };
    }

    country.ownerId = userId;
    country.ownerName = player.dictatorTitle || player.username;
    country.ownerColor = player.color;

    // O jogo só começa quando alguém reivindica um país!
    if (this.matchStatus === "waiting") {
      this.matchStatus = "running";
      this.spawnAIDictators();
      this.emitRoom("game:event", {
        type: "info",
        message: `🏁 ${country.ownerName} reivindicou ${country.name}! A partida de 60 minutos na ${this.roomName} começou com 5 Ditadores de IA!`,
        timestamp: Date.now(),
      });
    }

    return { ok: true, country };
  }

  spawnAIDictators() {
    for (const ai of AI_PROFILES) {
      let c = this.countries.get(ai.preferredCountry);
      if (!c || c.ownerId) {
        c = Array.from(this.countries.values()).find((x) => !x.ownerId && x.areaKm2 > 150000);
      }
      if (!c) continue;

      this.players.set(ai.id, {
        userId: ai.id,
        username: ai.name,
        dictatorTitle: ai.name,
        color: ai.color,
        online: true,
        isAI: true,
      });

      c.ownerId = ai.id;
      c.ownerName = ai.name;
      c.ownerColor = ai.color;
      c.economyPoints = 5.5;
      c.agriculturePoints = 5.5;
    }
  }

  // IA calibrada (foco normal: vence jogador casual <= 12 anos, mas perde para > 12 anos atento)
  runAITick() {
    this.aiTickCounter += 1;
    if (this.aiTickCounter % 12 !== 0) return; // Age a cada 12 segundos

    for (const ai of AI_PROFILES) {
      const myCountries = Array.from(this.countries.values()).filter((c) => c.ownerId === ai.id);
      if (myCountries.length === 0) continue;

      const main = myCountries[0];

      // 1. Economia e agricultura moderadas (não otimiza ao máximo)
      main.economyPoints = 5.5;
      main.agriculturePoints = 5.5;

      // 2. Constrói fábricas/bases apenas com folga financeira
      const facCost = this.getFactoryCost(main);
      if (main.money > facCost * 2.5 && main.factories < 8) {
        this.buildFactory(ai.id, main.id, 1);
      }
      const baseCost = this.getBaseCost(main);
      if (main.money > baseCost * 3 && main.defenseBases < 2) {
        this.buildDefenseBase(ai.id, main.id, 1);
      }

      // 3. Treina soldados regularmente
      const solCost = this.getSoldierCost(main);
      if (main.money > solCost * 1500 && main.trainingQueue === 0) {
        this.trainSoldiers(ai.id, main.id, 1000);
      }

      // 4. Constrói unidades navais/aéreas básicas se tiver folga
      const eqCost = this.getEquipmentCost(main);
      if (main.money > eqCost * 4 && main.productionQueue.length === 0) {
        this.buildEquipment(ai.id, main.id, main.coastal ? "frigate" : "corvette", 1);
      }

      // 5. Ataca países vizinhos ou próximos mais fracos se tiver tropas suficientes
      if (this.aiTickCounter % 24 === 0 && main.soldiers > 8000) {
        const candidates = (main.neighbors || [])
          .map((id) => this.countries.get(id))
          .filter((t) => t && t.ownerId !== ai.id && !this.hasTreaty(ai.id, t.ownerId, "nonAggression"));

        const target = candidates.find((t) => {
          const needed = t.totalSquares * 1000 + t.soldiers * 1.15;
          return main.soldiers * 0.65 >= needed;
        });

        if (target) {
          const sendSoldiers = Math.floor(main.soldiers * 0.6);
          this.moveTroops(ai.id, main.id, target.id, { soldiers: sendSoldiers });
        }
      }
    }
  }

  setInvestments(userId, countryId, economyPoints, agriculturePoints) {
    const country = this.countries.get(countryId);
    if (!country || country.ownerId !== userId) {
      return { error: "Você não controla este país." };
    }

    const parsePt = (v) => (typeof v === "number" ? v : parseFloat(String(v).replace(",", ".")));
    const eco = parsePt(economyPoints);
    const agr = parsePt(agriculturePoints);

    if (Number.isNaN(eco) || eco < 0 || eco > 10) return { error: "Economia deve ser entre 0 e 10." };
    if (Number.isNaN(agr) || agr < 0 || agr > 10) return { error: "Agricultura deve ser entre 0 e 10." };

    country.economyPoints = Number(eco.toFixed(2));
    country.agriculturePoints = Number(agr.toFixed(2));
    return { ok: true, country };
  }

  buildFactory(userId, countryId, quantity = 1) {
    const country = this.countries.get(countryId);
    if (!country || country.ownerId !== userId) return { error: "Você não controla este país." };
    const qty = Math.max(1, Math.min(100, Math.floor(Number(quantity) || 1)));
    const totalCost = this.getFactoryCost(country) * qty;
    if (country.money < totalCost) return { error: `Moeda insuficiente. Necessário: ${this.formatNum(totalCost)} $.` };

    country.money -= totalCost;
    country.factories += qty;
    return { ok: true, country };
  }

  buildFarm(userId, countryId, quantity = 1) {
    const country = this.countries.get(countryId);
    if (!country || country.ownerId !== userId) return { error: "Você não controla este país." };
    const qty = Math.max(1, Math.min(100, Math.floor(Number(quantity) || 1)));
    const totalCost = this.getFarmCost(country) * qty;
    if (country.money < totalCost) return { error: `Moeda insuficiente. Necessário: ${this.formatNum(totalCost)} $.` };

    country.money -= totalCost;
    country.farms += qty;
    return { ok: true, country };
  }

  // ── MERCADO GLOBAL (COMPRA E VENDA DE COMIDA E EQUIPAMENTOS MILITARES) ──
  createMarketListing(userId, countryId, { itemType, itemKey, quantity, unitPrice }) {
    const country = this.countries.get(countryId);
    if (!country || country.ownerId !== userId) return { error: "Você não controla este país." };

    const qty = Math.max(1, Math.floor(Number(quantity) || 0));
    const price = Math.max(1, Math.round(Number(unitPrice) || 0));

    let itemLabel = "Comida";
    if (itemType === "food") {
      if (country.food < qty) return { error: "Comida insuficiente para colocar à venda." };
      country.food -= qty;
    } else if (itemType === "equipment") {
      const spec = EQUIPMENT_LIST.find((e) => e.key === itemKey);
      if (!spec) return { error: "Equipamento inválido." };
      if ((country.equipment[itemKey] || 0) < qty) return { error: `Quantidade insuficiente de ${spec.label}.` };
      country.equipment[itemKey] -= qty;
      itemLabel = spec.label;
    } else {
      return { error: "Tipo de item inválido." };
    }

    const listing = {
      id: uuidv4(),
      sellerUserId: userId,
      sellerName: country.ownerName,
      sellerCountryId: country.id,
      sellerCountryName: country.name,
      itemType,
      itemKey: itemType === "food" ? "food" : itemKey,
      itemLabel,
      quantity: qty,
      unitPrice: price,
      totalPrice: qty * price,
    };
    this.marketListings.push(listing);
    return { ok: true, listing };
  }

  buyMarketListing(userId, buyerCountryId, listingId) {
    const buyer = this.countries.get(buyerCountryId);
    if (!buyer || buyer.ownerId !== userId) return { error: "Selecione um país seu para comprar." };

    const idx = this.marketListings.findIndex((l) => l.id === listingId);
    if (idx === -1) return { error: "Oferta não encontrada ou já vendida." };
    const listing = this.marketListings[idx];

    if (listing.sellerUserId === userId) return { error: "Você não pode comprar sua própria oferta." };
    if (buyer.money < listing.totalPrice) {
      return { error: `Moeda insuficiente. Necessário: ${this.formatNum(listing.totalPrice)} $.` };
    }

    const seller = this.countries.get(listing.sellerCountryId);
    buyer.money -= listing.totalPrice;
    if (seller) seller.money += listing.totalPrice;

    if (listing.itemType === "food") {
      buyer.food += listing.quantity;
    } else {
      buyer.equipment[listing.itemKey] = (buyer.equipment[listing.itemKey] || 0) + listing.quantity;
    }

    this.marketListings.splice(idx, 1);
    this.emitRoom("game:event", {
      type: "market",
      message: `🛒 ${buyer.ownerName} comprou ${this.formatNum(listing.quantity)}x ${listing.itemLabel} de ${listing.sellerName} por ${this.formatNum(listing.totalPrice)} $!`,
      timestamp: Date.now(),
    });
    return { ok: true };
  }

  cancelMarketListing(userId, listingId) {
    const idx = this.marketListings.findIndex((l) => l.id === listingId && l.sellerUserId === userId);
    if (idx === -1) return { error: "Oferta não encontrada." };
    const listing = this.marketListings[idx];
    const seller = this.countries.get(listing.sellerCountryId);
    if (seller) {
      if (listing.itemType === "food") seller.food += listing.quantity;
      else seller.equipment[listing.itemKey] = (seller.equipment[listing.itemKey] || 0) + listing.quantity;
    }
    this.marketListings.splice(idx, 1);
    return { ok: true };
  }

  // Compra direta do Mercado Internacional (estoque global com preços reais)
  buyFromGlobalMarket(userId, buyerCountryId, { itemType, itemKey, quantity }) {
    const buyer = this.countries.get(buyerCountryId);
    if (!buyer || buyer.ownerId !== userId) return { error: "Selecione um país seu para comprar." };

    const qty = Math.max(1, Math.floor(Number(quantity) || 0));
    let unitPrice = FOOD_REAL_PRICE_PEM;
    let itemLabel = "Comida";

    if (itemType === "equipment") {
      const spec = EQUIPMENT_LIST.find((e) => e.key === itemKey);
      if (!spec) return { error: "Equipamento inválido." };
      if (spec.branch === "navy" && !buyer.coastal && spec.key !== "corvette") {
        return { error: "Países sem acesso ao mar só podem comprar Corvetas na Marinha." };
      }
      unitPrice = spec.realPricePem;
      itemLabel = spec.label;
    } else if (itemType !== "food") {
      return { error: "Item inválido." };
    }

    const stockKey = itemType === "food" ? "food" : itemKey;
    const available = this.globalMarketStock[stockKey] || 0;
    if (qty > available) {
      return { error: `Estoque insuficiente no mercado. Disponível: ${this.formatNum(available)} un.` };
    }

    const totalCost = qty * unitPrice;
    if (buyer.money < totalCost) {
      return { error: `Moeda insuficiente. Necessário: ${this.formatNum(totalCost)} $.` };
    }

    this.globalMarketStock[stockKey] = available - qty;
    buyer.money -= totalCost;
    if (itemType === "food") {
      buyer.food += qty;
    } else {
      buyer.equipment[itemKey] = (buyer.equipment[itemKey] || 0) + qty;
    }

    this.emitRoom("game:event", {
      type: "market",
      message: `🛒 ${buyer.ownerName} comprou ${this.formatNum(qty)}x ${itemLabel} no Mercado Global por ${this.formatNum(totalCost)} $!`,
      timestamp: Date.now(),
    });
    return { ok: true };
  }

  buildDefenseBase(userId, countryId, quantity = 1) {
    const country = this.countries.get(countryId);
    if (!country || country.ownerId !== userId) return { error: "Você não controla este país." };
    const qty = Math.max(1, Math.min(20, Math.floor(Number(quantity) || 1)));
    const totalCost = this.getBaseCost(country) * qty;
    if (country.money < totalCost) return { error: `Moeda insuficiente. Necessário: ${this.formatNum(totalCost)} $.` };

    country.money -= totalCost;
    country.defenseBases += qty;
    return { ok: true, country };
  }

  buildFortification(userId, countryId, quantity = 1) {
    const country = this.countries.get(countryId);
    if (!country || country.ownerId !== userId) return { error: "Você não controla este país." };
    const qty = Math.max(1, Math.min(50, Math.floor(Number(quantity) || 1)));
    const totalCost = this.getFortificationCost(country) * qty;
    if (country.money < totalCost) return { error: `Moeda insuficiente. Necessário: ${this.formatNum(totalCost)} $.` };

    country.money -= totalCost;
    country.fortifications += qty;
    return { ok: true, country };
  }

  togglePatrol(userId, countryId) {
    const country = this.countries.get(countryId);
    if (!country || country.ownerId !== userId) return { error: "Você não controla este país." };
    country.patrolling = !country.patrolling;
    return { ok: true, patrolling: country.patrolling };
  }

  toggleTrainingPause(userId, countryId) {
    const country = this.countries.get(countryId);
    if (!country || country.ownerId !== userId) return { error: "Você não controla este país." };
    country.trainingPaused = !country.trainingPaused;
    return { ok: true, trainingPaused: country.trainingPaused };
  }

  buildIntelligenceCenter(userId, countryId) {
    const country = this.countries.get(countryId);
    if (!country || country.ownerId !== userId) return { error: "Você não controla este país." };
    if (country.intelligenceCenter) return { error: "Este país já possui um Centro de Inteligência ativo." };
    const cost = this.getEspionageCost(country);
    if (country.money < cost) return { error: `Moeda insuficiente. Necessário: ${this.formatNum(cost)} $ (0,005% da economia).` };

    country.money -= cost;
    country.intelligenceCenter = true;
    return { ok: true, country };
  }

  spyCountry(userId, fromCountryId, targetCountryId) {
    const from = this.countries.get(fromCountryId);
    const target = this.countries.get(targetCountryId);
    if (!from || from.ownerId !== userId) return { error: "Selecione um país seu para enviar o espião." };
    if (!target || target.id === from.id) return { error: "País alvo inválido." };

    const spyCost = this.getEspionageCost(from);
    if (from.money < spyCost) {
      return { error: `Moeda insuficiente para espionagem. Necessário: ${this.formatNum(spyCost)} $ (0,005% da economia).` };
    }
    from.money -= spyCost;

    // Verificar se o alvo possui Centro de Inteligência para barrar a espionagem (0,05%)
    if (target.intelligenceCenter) {
      const defCost = this.getEspionageCost(target);
      if (target.money >= defCost) {
        target.money -= defCost;
        this.emitRoom("game:event", {
          type: "intel",
          message: `🛡️ Centro de Inteligência de ${target.name} barrou uma tentativa de espionagem de ${from.ownerName}!`,
          timestamp: Date.now(),
        });
        return {
          blocked: true,
          error: `🛡️ Espionagem barrada pelo Centro de Inteligência de ${target.name}!`,
        };
      }
    }

    // Aumentar força/nível de espionagem sobre o país alvo (+35% por missão, até 100%)
    if (!this.intelMap.has(userId)) this.intelMap.set(userId, new Map());
    const userIntel = this.intelMap.get(userId);
    const prevStrength = userIntel.get(target.id)?.strength || 0;
    const newStrength = Math.min(100, prevStrength + 35);
    userIntel.set(target.id, { strength: newStrength, updatedAt: Date.now() });

    const targetOwnerId = target.ownerId;
    const letters = (newStrength >= 100 && targetOwnerId)
      ? this.treatyRequests.filter((r) => r.fromUserId === targetOwnerId || r.toUserId === targetOwnerId)
      : [];
    const alliances = (newStrength >= 100 && targetOwnerId)
      ? this.treaties.filter((t) => t.userA === targetOwnerId || t.userB === targetOwnerId)
      : [];
    const messages = (newStrength >= 100 && targetOwnerId)
      ? this.chatMessages.filter((m) => m.senderId === targetOwnerId || m.targetUserId === targetOwnerId).slice(-15)
      : [];
    const calls = (newStrength >= 100 && targetOwnerId)
      ? this.callLogs.filter((c) => c.fromUserId === targetOwnerId || c.targetUserIds.includes(targetOwnerId)).slice(-10)
      : [];

    return {
      ok: true,
      report: {
        targetName: target.name,
        ownerName: target.ownerName,
        strength: newStrength,
        letters,
        alliances,
        messages,
        calls,
      },
    };
  }

  getIntelLevel(viewerUserId, country) {
    if (!viewerUserId) return 0;
    if (country.ownerId === viewerUserId) return 100;
    // Aliados ou Pacto de Defesa Mútua veem tropas e economia um do outro!
    if (country.ownerId && (this.hasTreaty(viewerUserId, country.ownerId, "defense") || this.hasTreaty(viewerUserId, country.ownerId, "alliance"))) {
      return 100;
    }
    return this.intelMap.get(viewerUserId)?.get(country.id)?.strength || 0;
  }

  // Cada tropa (100 homens) leva 1 segundo para treinar (10s = 1.000 homens = 1 quadrado)
  trainSoldiers(userId, countryId, quantity = 1000) {
    const country = this.countries.get(countryId);
    if (!country || country.ownerId !== userId) return { error: "Você não controla este país." };
    const qty = Math.max(100, Math.min(500000, Math.floor(Number(quantity) || 100)));
    const totalCost = this.getSoldierCost(country) * qty;
    if (country.money < totalCost) return { error: `Moeda insuficiente. Necessário: ${this.formatNum(totalCost)} $.` };

    country.money -= totalCost;
    country.trainingQueue += qty;
    return { ok: true, country };
  }

  // Países sem acesso ao mar só podem construir Corvetas
  buildEquipment(userId, countryId, equipKey, quantity = 1) {
    const country = this.countries.get(countryId);
    if (!country || country.ownerId !== userId) return { error: "Você não controla este país." };
    const spec = EQUIPMENT_LIST.find((e) => e.key === equipKey);
    if (!spec) return { error: "Equipamento inválido." };
    if (spec.branch === "navy" && !country.coastal && spec.key !== "corvette") {
      return { error: "Países sem acesso ao mar só podem construir Corvetas na Marinha." };
    }

    const qty = Math.max(1, Math.min(20, Math.floor(Number(quantity) || 1)));
    const totalCost = this.getEquipmentCost(country) * qty;
    if (country.money < totalCost) return { error: `Moeda insuficiente. Necessário: ${this.formatNum(totalCost)} $.` };

    country.money -= totalCost;
    for (let i = 0; i < qty; i++) {
      country.productionQueue.push({
        equipKey: spec.key,
        label: spec.label,
        remainingSeconds: spec.buildTime,
        totalSeconds: spec.buildTime,
      });
    }
    return { ok: true, country };
  }

  // ── DIPLOMACIA: ACORDOS, ALIANÇAS, DIREITO DE PASSAGEM E GUERRAS ──
  hasTreaty(userA, userB, type) {
    if (!userA || !userB) return false;
    return this.treaties.some(
      (t) =>
        ((t.userA === userA && t.userB === userB) || (t.userA === userB && t.userB === userA)) &&
        (t.type === type || (t.type === "alliance" && ["economic", "defense", "nonAggression", "passage"].includes(type)))
    );
  }

  getEconomicTreatyBonus(userId) {
    if (!userId) return 0;
    const count = this.treaties.filter(
      (t) => (t.userA === userId || t.userB === userId) && (t.type === "economic" || t.type === "alliance")
    ).length;
    return count * 0.0239; // Acelera a economia em 2,39% por acordo
  }

  hasPassageTo(userId, targetCountry) {
    if (targetCountry.coastal) return true;
    const neighbors = targetCountry.neighbors || [];
    for (const nId of neighbors) {
      const nb = this.countries.get(nId);
      if (!nb) continue;
      if (nb.ownerId === userId) return true; // Já faz fronteira com país seu
      if (nb.ownerId && this.hasTreaty(userId, nb.ownerId, "passage")) return true;
      if (!nb.ownerId && this.treaties.some((t) => t.userA === userId && t.countryIdB === nId && t.type === "passage")) {
        return true;
      }
    }
    return false;
  }

  proposeTreaty(userId, { targetUserId, targetCountryId, type }) {
    const player = this.players.get(userId);
    if (!player) return { error: "Jogador não encontrado." };
    const validTypes = ["economic", "defense", "nonAggression", "passage", "alliance"];
    if (!validTypes.includes(type)) return { error: "Tipo de acordo inválido." };

    // Pedido de Direito de Passagem para país independente (IA) ao redor
    if (!targetUserId && targetCountryId && type === "passage") {
      const c = this.countries.get(targetCountryId);
      if (!c) return { error: "País não encontrado." };
      this.treaties.push({
        id: uuidv4(),
        type: "passage",
        userA: userId,
        userB: null,
        nameA: player.dictatorTitle,
        nameB: c.name,
        countryIdB: c.id,
      });
      this.emitRoom("game:event", {
        type: "diplomacy",
        message: `🛂 ${c.name} concedeu Direito de Passagem para ${player.dictatorTitle}!`,
        timestamp: Date.now(),
      });
      return { ok: true };
    }

    if (!targetUserId || targetUserId === userId) return { error: "Selecione outro ditador." };
    const targetPlayer = this.players.get(targetUserId);
    if (!targetPlayer) return { error: "Ditador alvo não encontrado." };

    if (this.hasTreaty(userId, targetUserId, type)) {
      return { error: "Este acordo já está ativo entre vocês." };
    }

    const fromCountry = Array.from(this.countries.values()).find((c) => c.ownerId === userId);
    const toCountry = Array.from(this.countries.values()).find((c) => c.ownerId === targetUserId);

    const req = {
      id: uuidv4(),
      type,
      fromUserId: userId,
      fromName: player.dictatorTitle,
      toUserId: targetUserId,
      toName: targetPlayer.dictatorTitle,
      fromCountryId: fromCountry ? fromCountry.id : null,
      toCountryId: toCountry ? toCountry.id : null,
      remainingSeconds: 60, // 1 minuto para responder antes da carta voltar
      totalSeconds: 60,
    };
    this.treatyRequests.push(req);
    return { ok: true, request: req };
  }

  respondTreaty(userId, requestId, accept) {
    const idx = this.treatyRequests.findIndex((r) => r.id === requestId && r.toUserId === userId);
    if (idx === -1) return { error: "Proposta não encontrada." };
    const req = this.treatyRequests[idx];
    this.treatyRequests.splice(idx, 1);

    if (accept) {
      this.treaties.push({
        id: uuidv4(),
        type: req.type,
        userA: req.fromUserId,
        userB: req.toUserId,
        nameA: req.fromName,
        nameB: req.toName,
      });
      const labels = {
        economic: "Acordo Econômico (+2,39%)",
        defense: "Defesa Mútua",
        nonAggression: "Não Agressão",
        passage: "Direito de Passagem",
        alliance: "Aliança Completa (Econômico +2,39%, Defesa Mútua e Não Agressão)",
      };
      this.emitRoom("game:event", {
        type: "diplomacy",
        message: `🤝 ${req.fromName} e ${req.toName} firmaram: ${labels[req.type]}!`,
        timestamp: Date.now(),
      });
    }
    return { ok: true };
  }

  cancelTreaty(userId, treatyId) {
    const idx = this.treaties.findIndex((t) => t.id === treatyId && (t.userA === userId || t.userB === userId));
    if (idx === -1) return { error: "Acordo não encontrado." };
    const treaty = this.treaties[idx];

    // Se for Aliança, sair leva 5 minutos (300s) e quem está na aliança vê ao vivo
    if (treaty.type === "alliance") {
      if (treaty.leaving) {
        return { error: `Saída da aliança já em andamento (${treaty.leaving.remainingSeconds}s restantes).` };
      }
      const p = this.players.get(userId);
      treaty.leaving = {
        byUserId: userId,
        byName: p?.dictatorTitle || "Ditador",
        remainingSeconds: 300,
      };
      this.emitRoom("game:event", {
        type: "diplomacy",
        message: `⏳ ${treaty.leaving.byName} pediu para sair da Aliança! Será encerrada em 5 minutos (300s).`,
        timestamp: Date.now(),
      });
      return { ok: true, leaving: true };
    }

    this.treaties.splice(idx, 1);
    return { ok: true };
  }

  getCountryTotalForce(country) {
    let equipUnits = 0;
    for (const eq of EQUIPMENT_LIST) {
      equipUnits += (country.equipment[eq.key] || 0) * eq.power;
    }
    return country.soldiers + equipUnits;
  }

  endWar(userId, warId) {
    const idx = this.wars.findIndex((w) => w.id === warId && (w.aggressorId === userId || w.defenderId === userId));
    if (idx === -1) return { error: "Guerra não encontrada." };
    const war = this.wars[idx];
    const pct = war.enemyInitialForce > 0 ? (war.enemyLostForce / war.enemyInitialForce) * 100 : 100;
    if (pct < 5) {
      return {
        error: `A guerra só pode terminar após destruir pelo menos 5% das forças inimigas (atual: ${pct.toFixed(1)}%, contando Exército, Marinha e Força Aérea).`,
      };
    }
    this.wars.splice(idx, 1);
    this.emitRoom("game:event", {
      type: "diplomacy",
      message: `🕊️ Guerra encerrada entre ${war.aggressorName} e ${war.defenderName} (${pct.toFixed(1)}% das forças destruídas)!`,
      timestamp: Date.now(),
    });
    return { ok: true };
  }

  moveTroops(userId, fromCountryId, toCountryId, payload) {
    if (this.matchStatus !== "running") return { error: "A partida já foi encerrada." };
    const from = this.countries.get(fromCountryId);
    const to = this.countries.get(toCountryId);

    if (!from || from.ownerId !== userId) return { error: "Você não controla o país de origem." };
    if (!to || fromCountryId === toCountryId) return { error: "País de destino inválido." };

    if (to.ownerId && to.ownerId !== userId) {
      if (this.hasTreaty(userId, to.ownerId, "nonAggression")) {
        return { error: "Você possui um Pacto de Não Agressão ou Aliança com este ditador!" };
      }
    }

    if (to.ownerId !== userId && !this.hasPassageTo(userId, to)) {
      return {
        error: `${to.name} não tem acesso ao mar! Peça Direito de Passagem a um dos países vizinhos ao redor na aba Diplomacia.`,
      };
    }

    // Registrar guerra ativa se for ataque contra outro país
    if (to.ownerId !== userId) {
      const existingWar = this.wars.find(
        (w) => w.targetCountryId === to.id && w.aggressorId === userId
      );
      if (!existingWar) {
        const enemyForce = Math.max(100, this.getCountryTotalForce(to));
        this.wars.push({
          id: uuidv4(),
          aggressorId: userId,
          aggressorName: from.ownerName,
          defenderId: to.ownerId || `ai-${to.id}`,
          defenderName: to.ownerName,
          targetCountryId: to.id,
          targetCountryName: to.name,
          enemyInitialForce: enemyForce,
          enemyLostForce: 0,
        });

        // Acionar Defesa Mútua se o defensor tiver aliados
        if (to.ownerId) {
          for (const t of this.treaties) {
            if ((t.type === "defense" || t.type === "alliance") && (t.userA === to.ownerId || t.userB === to.ownerId)) {
              const allyId = t.userA === to.ownerId ? t.userB : t.userA;
              const ally = this.players.get(allyId);
              if (ally) {
                this.emitRoom("game:event", {
                  type: "war",
                  message: `🚨 Defesa Mútua acionada! ${ally.dictatorTitle} entrou na guerra ao lado de ${to.ownerName}!`,
                  timestamp: Date.now(),
                });
              }
            }
          }
        }
      }
    }

    const soldiers = Math.max(0, Math.floor(Number(payload.soldiers) || 0));
    if (soldiers <= 0 || soldiers > from.soldiers) return { error: "Quantidade de soldados inválida." };

    const sentEquip = {};
    for (const eq of EQUIPMENT_LIST) {
      const count = Math.max(0, Math.floor(Number(payload[eq.key]) || 0));
      if (count > (from.equipment[eq.key] || 0)) return { error: `Quantidade insuficiente de ${eq.label}.` };
      if (count > 0) {
        sentEquip[eq.key] = count;
        from.equipment[eq.key] -= count;
      }
    }

    from.soldiers -= soldiers;

    const targetCity = payload.targetCityId
      ? (to.cities || []).find((ct) => ct.id === payload.targetCityId)
      : null;

    const dx = to.centroid[0] - from.centroid[0];
    const dy = to.centroid[1] - from.centroid[1];
    const dist = Math.sqrt(dx * dx + dy * dy);
    const travelSeconds = Math.max(4, Math.min(18, Math.round(4 + dist / 15)));

    const dispatch = {
      id: uuidv4(),
      ownerId: userId,
      ownerName: from.ownerName,
      ownerColor: from.ownerColor,
      fromId: from.id,
      fromName: from.name,
      toId: to.id,
      toName: to.name,
      targetCityId: targetCity ? targetCity.id : null,
      targetCityName: targetCity ? targetCity.name : null,
      posXY: Array.isArray(payload.posXY) ? payload.posXY : null,
      fromCentroid: from.centroid,
      toCentroid: to.centroid,
      soldiers,
      equipment: sentEquip,
      totalSeconds: travelSeconds,
      remainingSeconds: travelSeconds,
    };

    this.dispatches.push(dispatch);
    return { ok: true, dispatch };
  }

  resolveDispatch(dispatch) {
    const target = this.countries.get(dispatch.toId);
    const origin = this.countries.get(dispatch.fromId);
    if (!target) return;

    if (target.ownerId === dispatch.ownerId) {
      target.soldiers += dispatch.soldiers;
      for (const [k, v] of Object.entries(dispatch.equipment)) {
        target.equipment[k] = (target.equipment[k] || 0) + v;
      }
      return;
    }

    // Se atacar pela cidade: perde-se pelo menos 20% da população daquela cidade
    let cityLossMsg = "";
    if (dispatch.targetCityId) {
      const city = (target.cities || []).find((ct) => ct.id === dispatch.targetCityId);
      if (city && city.population > 0) {
        const lostCityPop = Math.max(1, Math.round(city.population * 0.20));
        city.population = Math.max(0, city.population - lostCityPop);
        target.population = Math.max(1000, target.population - lostCityPop);
        cityLossMsg = ` 🏙️ Ataque em ${city.name} causou -${this.formatNum(lostCityPop)} hab. (20% da cidade).`;
      }
    }

    // Combate Aéreo e Naval usando peso de ataque realista de cada equipamento
    let airAttackPower = 0;
    let navyAttackPower = 0;
    for (const eq of EQUIPMENT_LIST) {
      const count = dispatch.equipment[eq.key] || 0;
      const w = eq.attackWeight || eq.power;
      if (eq.branch === "air") airAttackPower += count * w;
      if (eq.branch === "navy") navyAttackPower += count * w;
    }

    let airDefPower = 0;
    let navyDefPower = 0;
    for (const eq of EQUIPMENT_LIST) {
      const count = target.equipment[eq.key] || 0;
      const w = eq.attackWeight || eq.power;
      if (eq.branch === "air") airDefPower += count * w;
      if (eq.branch === "navy") navyDefPower += count * w;
    }

    const netSupport = Math.max(0, (airAttackPower - airDefPower * 0.6) + (target.coastal ? (navyAttackPower - navyDefPower * 0.6) : 0));
    const defenderSupportLoss = Math.min(target.soldiers, Math.floor(netSupport * 1.2));
    target.soldiers -= defenderSupportLoss;
    target.population = Math.max(1000, target.population - defenderSupportLoss);

    // Atrito nos equipamentos (fragata/navio destruído reduz população pela tripulação)
    let enemyEquipPowerLost = 0;
    for (const eq of EQUIPMENT_LIST) {
      const atkCount = dispatch.equipment[eq.key] || 0;
      const defCount = target.equipment[eq.key] || 0;
      if (atkCount > 0 && defCount > 0) {
        const lostAtk = Math.min(atkCount, Math.ceil(defCount * 0.35));
        const lostDef = Math.min(defCount, Math.ceil(atkCount * 0.45));
        dispatch.equipment[eq.key] = atkCount - lostAtk;
        target.equipment[eq.key] = defCount - lostDef;
        enemyEquipPowerLost += lostDef * eq.power;

        if (origin && lostAtk > 0) {
          origin.population = Math.max(1000, origin.population - lostAtk * eq.crew);
        }
        if (lostDef > 0) {
          target.population = Math.max(1000, target.population - lostDef * eq.crew);
        }
      }
    }

    // Atualizar perdas na guerra (Exército + Marinha + Força Aérea)
    const activeWar = this.wars.find((w) => w.targetCountryId === target.id && w.aggressorId === dispatch.ownerId);
    if (activeWar) {
      activeWar.enemyLostForce += defenderSupportLoss + enemyEquipPowerLost;
    }

    // Bônus de defesa: Bases (+35%) e Fortificações (+10%)
    const defMult = this.getDefenseMultiplier(target);
    const atkSoldiers = dispatch.soldiers;
    const defSoldiers = target.soldiers;
    const effectiveDef = Math.round(defSoldiers * defMult);

    if (atkSoldiers > effectiveDef) {
      const atkLost = Math.min(atkSoldiers, Math.floor(effectiveDef * 0.85));
      const surviving = Math.max(100, atkSoldiers - atkLost);

      // Cada homem perdido reduz a população
      if (origin) origin.population = Math.max(1000, origin.population - atkLost);
      target.population = Math.max(1000, target.population - defSoldiers);
      if (activeWar) activeWar.enemyLostForce += defSoldiers;
      target.soldiers = 0;

      // Tropas sobreviventes FICAM posicionadas no local/quadrado do país invadido!
      let occ = target.occupyingForces.find((o) => o.ownerId === dispatch.ownerId);
      if (!occ) {
        occ = {
          ownerId: dispatch.ownerId,
          ownerName: dispatch.ownerName,
          ownerColor: dispatch.ownerColor,
          soldiers: 0,
          equipment: {},
          posXY: dispatch.posXY || null,
          capturedSquares: 0,
        };
        target.occupyingForces.push(occ);
      }
      occ.soldiers += surviving;
      if (dispatch.posXY) occ.posXY = dispatch.posXY;
      for (const [k, v] of Object.entries(dispatch.equipment)) {
        occ.equipment[k] = (occ.equipment[k] || 0) + v;
      }

      this.emitRoom("game:event", {
        type: "conquest",
        message: `🚩 Tropas de ${dispatch.ownerName} (${this.formatNum(occ.soldiers)} homens) desembarcaram em ${target.name} e estão tomando a região!${cityLossMsg}`,
        timestamp: Date.now(),
      });
    } else {
      const defLost = Math.min(defSoldiers, Math.floor(atkSoldiers / defMult * 0.85));
      target.soldiers = Math.max(0, defSoldiers - defLost);

      if (origin) origin.population = Math.max(1000, origin.population - atkSoldiers);
      target.population = Math.max(1000, target.population - defLost);
      if (activeWar) activeWar.enemyLostForce += defLost;

      this.emitRoom("game:event", {
        type: "defense",
        message: `🛡️ ${target.name} (+${Math.round((defMult - 1) * 100)}% def.) repeliu ${dispatch.ownerName}!${cityLossMsg}`,
        timestamp: Date.now(),
      });
    }
  }

  tick() {
    if (this.matchStatus === "finished") {
      this.resetCountdown = Math.max(0, (this.resetCountdown || 0) - 1);
      if (this.resetCountdown <= 0) {
        this.initMatch();
        this.emitRoom("game:event", {
          type: "info",
          message: `🔄 ${this.roomName} reiniciada para o próximo jogo! Reivindique um país para começar.`,
          timestamp: Date.now(),
        });
      }
      this.emitStateToRoom();
      return;
    }

    if (this.matchStatus !== "running") return;

    this.matchRemainingSeconds = Math.max(0, this.matchRemainingSeconds - 1);
    this.runAITick();

    for (const country of this.countries.values()) {
      const biome = country.biome || { ecoMult: 1, agriMult: 1, subsistenceMult: 1 };

      // 1. Economia: 1000 PEM por habitante + aceleração de 1% por fábrica * bioma * acordos econômicos (+2,39%)
      country.factoryBonusPct += (country.factories * 1) / 60;
      const ecoTreatyBonus = 1 + this.getEconomicTreatyBonus(country.ownerId);
      const economyMult = (1 + country.economyPoints * 0.1) * (1 + country.factories * 0.01) * biome.ecoMult * ecoTreatyBonus;
      const subsistenceCostPerSec = (country.population * 120 * biome.subsistenceMult) / 60;

      // Custo operacional de patrulha (combustível, logística e manutenção de tropas, navios e aviões)
      let equipPowerSum = 0;
      let militaryPersonnel = country.soldiers;
      for (const eq of EQUIPMENT_LIST) {
        const cnt = country.equipment[eq.key] || 0;
        militaryPersonnel += cnt * eq.crew;
        equipPowerSum += cnt * eq.power;
      }
      const patrolEcoCostPerSec = country.patrolling
        ? ((country.soldiers * 25 + equipPowerSum * 800) / 60)
        : 0;

      const incomePerSec = (country.population * 1000 * economyMult) / 60;
      country.money = Math.max(0, country.money + incomePerSec - subsistenceCostPerSec - patrolEcoCostPerSec);

      // 2. Comida & Fome (fazendas adicionam +0,89% cada à produção atual pelo bioma)
      const farmMult = 1 + (country.farms || 0) * 0.0089;
      const foodProducedPerSec = (country.arableKm2 * (0.2 + country.agriculturePoints * 0.15) * biome.agriMult * farmMult) / 60;
      const popFoodConsumedPerSec = (country.population * 0.00005 * biome.subsistenceMult) / 60;
      const patrolFoodMult = country.patrolling ? 1.75 : 1.0;
      const milFoodConsumedPerSec = (militaryPersonnel * 0.00015 * biome.subsistenceMult * patrolFoodMult) / 60;
      const totalFoodConsumedPerSec = popFoodConsumedPerSec + milFoodConsumedPerSec;

      country.foodBalancePerSec = foodProducedPerSec - totalFoodConsumedPerSec;
      country.militaryPersonnel = militaryPersonnel;
      country.food = Math.max(0, country.food + country.foodBalancePerSec);

      if (country.food <= 0) {
        country.famine = true;
        // Fome reduz população
        country.population = Math.max(1000, Math.round(country.population * (1 - 0.005 / 60)));
      } else {
        country.famine = false;
        // 3. Agricultura: +2% população por 5 minutos por ponto
        if (country.agriculturePoints > 0) {
          const popGrowthPerSec = (0.02 * country.agriculturePoints) / 300;
          country.population = Math.round(country.population * (1 + popGrowthPerSec));
        }
      }

      // 4. Fila de treinamento do Exército + Treinamento Automático (respeita pausa)
      let autoTrainCostPerSec = 0;
      if (!country.trainingPaused) {
        if (country.trainingQueue > 0) {
          const batch = Math.min(country.trainingQueue, 100);
          country.trainingQueue -= batch;
          country.soldiers += batch;
        }

        const autoTarget = (country.defenseBases * 20) + (country.fortifications * 30);
        if (autoTarget > 0) {
          const unitCost = this.getSoldierCost(country);
          const affordable = Math.min(autoTarget, Math.floor(country.money / unitCost));
          if (affordable > 0) {
            autoTrainCostPerSec = affordable * unitCost;
            country.money -= autoTrainCostPerSec;
            country.soldiers += affordable;
          }
          country.autoTrainPerSec = affordable;
        } else {
          country.autoTrainPerSec = 0;
        }
      } else {
        country.autoTrainPerSec = 0;
      }

      country.ecoBreakdown = {
        incomePerSec: Math.round(incomePerSec),
        subsistenceCostPerSec: Math.round(subsistenceCostPerSec),
        patrolCostPerSec: Math.round(patrolEcoCostPerSec),
        autoTrainCostPerSec: Math.round(autoTrainCostPerSec),
        netPemPerSec: Math.round(incomePerSec - subsistenceCostPerSec - patrolEcoCostPerSec - autoTrainCostPerSec),
        foodProducedPerSec: Number(foodProducedPerSec.toFixed(1)),
        popFoodPerSec: Number(popFoodConsumedPerSec.toFixed(1)),
        milFoodPerSec: Number(milFoodConsumedPerSec.toFixed(1)),
      };

      // 5. Fila de produção Naval & Aérea (5s+ conforme força)
      if (country.productionQueue.length > 0) {
        const currentItem = country.productionQueue[0];
        currentItem.remainingSeconds -= 1;
        if (currentItem.remainingSeconds <= 0) {
          country.equipment[currentItem.equipKey] = (country.equipment[currentItem.equipKey] || 0) + 1;
          country.productionQueue.shift();
        }
      }

      // 6. Tropas posicionadas no país vão tomando os quadrados com base no seu peso
      if (country.occupyingForces.length > 0 && !country.annexation) {
        const occ = country.occupyingForces[0];
        let equipWeight = 0;
        for (const eq of EQUIPMENT_LIST) {
          equipWeight += (occ.equipment[eq.key] || 0) * eq.power * 40;
        }
        const totalWeight = occ.soldiers + equipWeight;
        const maxHoldableSquares = Math.min(country.totalSquares, Math.floor(occ.soldiers / 1000));
        const captureRatePerSec = Math.max(0.25, totalWeight / 4000);

        if (occ.capturedSquares < maxHoldableSquares) {
          occ.capturedSquares = Math.min(maxHoldableSquares, occ.capturedSquares + captureRatePerSec);
        }

        // Quando dominar todos os quadrados da região, inicia a anexação!
        if (occ.capturedSquares >= country.totalSquares && occ.soldiers >= country.totalSquares * 1000) {
          country.soldiers = occ.soldiers;
          for (const [k, v] of Object.entries(occ.equipment)) {
            country.equipment[k] = (country.equipment[k] || 0) + v;
          }
          country.occupyingForces.shift();
          country.annexation = {
            newOwnerId: occ.ownerId,
            newOwnerName: occ.ownerName,
            newOwnerColor: occ.ownerColor,
            remainingSeconds: ANNEXATION_SECONDS,
            totalSeconds: ANNEXATION_SECONDS,
          };
          this.emitRoom("game:event", {
            type: "conquest",
            message: `⚔️ ${occ.ownerName} tomou todos os ${country.totalSquares} quadrados de ${country.name}! Anexação em ${ANNEXATION_SECONDS}s.`,
            timestamp: Date.now(),
          });
        }
      }

      // 7. Tempo de Anexação do país conquistado (só conclui se a guerra atingiu >= 5% das forças inimigas destruídas)
      if (country.annexation) {
        const war = this.wars.find((w) => w.targetCountryId === country.id && w.aggressorId === country.annexation.newOwnerId);
        const pct = war && war.enemyInitialForce > 0 ? (war.enemyLostForce / war.enemyInitialForce) * 100 : 100;
        if (pct >= 5) {
          country.annexation.remainingSeconds -= 1;
          if (country.annexation.remainingSeconds <= 0) {
            country.ownerId = country.annexation.newOwnerId;
            country.ownerName = country.annexation.newOwnerName;
            country.ownerColor = country.annexation.newOwnerColor;
            country.annexation = null;
            if (war) {
              this.wars = this.wars.filter((w) => w.id !== war.id);
            }

            this.emitRoom("game:event", {
              type: "annexed",
              message: `🏴 ${country.ownerName} concluiu a anexação de ${country.name}!`,
              timestamp: Date.now(),
            });
          }
        }
      }
    }

    // Atualizar contagem de saída das alianças (5 minutos = 300s)
    const remainingTreaties = [];
    for (const t of this.treaties) {
      if (t.leaving) {
        t.leaving.remainingSeconds -= 1;
        if (t.leaving.remainingSeconds <= 0) {
          this.emitRoom("game:event", {
            type: "diplomacy",
            message: `💔 ${t.leaving.byName} concluiu a saída da Aliança entre ${t.nameA} e ${t.nameB}.`,
            timestamp: Date.now(),
          });
          continue;
        }
      }
      remainingTreaties.push(t);
    }
    this.treaties = remainingTreaties;

    // Atualizar cartas de proposta diplomática (1 minuto = 60s para responder)
    const activeReqs = [];
    for (const req of this.treatyRequests) {
      req.remainingSeconds -= 1;
      if (req.remainingSeconds <= 0) {
        this.returnedLetters.push({
          id: uuidv4(),
          fromUserId: req.fromUserId,
          toName: req.toName,
          type: req.type,
          message: "Não obtivemos resposta",
          timestamp: Date.now(),
        });
        if (this.returnedLetters.length > 20) this.returnedLetters.shift();
        this.emitRoom("game:event", {
          type: "diplomacy",
          message: `✉️ Carta para ${req.toName} voltou: "Não obtivemos resposta".`,
          timestamp: Date.now(),
        });
      } else {
        activeReqs.push(req);
      }
    }
    this.treatyRequests = activeReqs;

    // Atualizar movimentos de tropas
    const remainingDispatches = [];
    for (const d of this.dispatches) {
      d.remainingSeconds -= 1;
      if (d.remainingSeconds <= 0) {
        this.resolveDispatch(d);
      } else {
        remainingDispatches.push(d);
      }
    }
    this.dispatches = remainingDispatches;

    // Verificar vitória imediata por 76,91% do território global ou fim do tempo (1 hora)
    const ranking = this.getLeaderboard();
    const topPlayer = ranking[0];
    if (topPlayer && topPlayer.globalPct >= 76.91) {
      this.matchStatus = "finished";
      this.resetCountdown = 10;
      this.winner = topPlayer;
      this.emitRoom("game:matchEnded", {
        winner: this.winner,
        leaderboard: ranking,
        reason: `🏆 ${topPlayer.dictatorName} dominou ${topPlayer.globalPct.toFixed(2)}% do território global (meta: 76,91%) e venceu o World Domination!`,
      });
    } else if (this.matchRemainingSeconds <= 0) {
      // Se o tempo estourar sem ninguém atingir 76,91%, ganha quem tiver mais território (km²)
      const byTerritory = [...ranking].sort((a, b) => b.totalKm2 - a.totalKm2);
      this.matchStatus = "finished";
      this.resetCountdown = 10;
      this.winner = byTerritory[0] || null;
      this.emitRoom("game:matchEnded", {
        winner: this.winner,
        leaderboard: byTerritory,
        reason: this.winner
          ? `⏰ Tempo esgotado! Vencedor por maior território: ${this.winner.dictatorName} (${this.formatNum(this.winner.totalKm2)} km² • ${this.winner.globalPct}%)!`
          : "⏰ Tempo esgotado sem vencedores.",
      });
    }

    this.emitStateToRoom();
  }

  emitStateToRoom() {
    const roomSockets = this.io.sockets.adapter.rooms.get(this.roomId);
    if (!roomSockets) return;
    for (const sid of roomSockets) {
      const sock = this.io.sockets.sockets.get(sid);
      if (sock && sock.user) {
        sock.emit("game:state", this.getPublicState(sock.user.userId));
      }
    }
  }

  getLeaderboard() {
    const byOwner = new Map();

    for (const country of this.countries.values()) {
      if (!country.ownerId) continue;
      if (!byOwner.has(country.ownerId)) {
        byOwner.set(country.ownerId, {
          userId: country.ownerId,
          dictatorName: country.ownerName,
          color: country.ownerColor,
          countriesCount: 0,
          totalKm2: 0,
          totalArableKm2: 0,
          garrisonedKm2: 0,
          totalPopulation: 0,
          score: 0,
        });
      }
      const entry = byOwner.get(country.ownerId);
      entry.countriesCount += 1;
      entry.totalKm2 += country.areaKm2;
      entry.totalArableKm2 += country.arableKm2;
      entry.garrisonedKm2 += Math.min(country.areaKm2, Math.floor(country.soldiers / 10));
      entry.totalPopulation += country.population;
      entry.score = Math.round(entry.totalKm2 + entry.totalArableKm2 * 2);
    }

    return Array.from(byOwner.values())
      .map((e) => ({
        ...e,
        globalPct: Number(((e.totalKm2 / (this.totalWorldKm2 || 1)) * 100).toFixed(2)),
      }))
      .sort((a, b) => b.score - a.score);
  }

  getPublicState(viewerUserId = null) {
    const countriesObj = {};
    for (const [id, c] of this.countries.entries()) {
      const intelLevel = this.getIntelLevel(viewerUserId, c);
      const canSeeEco = intelLevel >= 35;
      const canSeeMil = intelLevel >= 70;

      countriesObj[id] = {
        id: c.id,
        name: c.name,
        areaKm2: c.areaKm2,
        arablePct: c.arablePct,
        arableKm2: c.arableKm2,
        coastal: c.coastal,
        neighbors: c.neighbors,
        biome: c.biome,
        centroid: c.centroid,
        cities: c.cities,
        ownerId: c.ownerId,
        ownerName: c.ownerName,
        ownerColor: c.ownerColor,
        annexation: c.annexation,
        occupyingForces: c.occupyingForces,
        population: c.population,
        intelLevel,

        // Economia oculta até Espionagem Nível 1 (35%) ou Aliança/Defesa Mútua
        money: canSeeEco ? Math.round(c.money) : null,
        food: canSeeEco ? Math.round(c.food) : null,
        foodBalancePerSec: canSeeEco ? Number((c.foodBalancePerSec || 0).toFixed(2)) : null,
        famine: canSeeEco ? c.famine : false,
        economyPoints: canSeeEco ? c.economyPoints : null,
        agriculturePoints: canSeeEco ? c.agriculturePoints : null,
        factories: canSeeEco ? c.factories : null,
        farms: canSeeEco ? c.farms : null,
        farmCost: this.getFarmCost(c),
        ecoBreakdown: canSeeEco ? c.ecoBreakdown : null,

        // Tropas, Marinha, Força Aérea e Defesas ocultas até Espionagem Nível 2 (70%) ou Aliança/Defesa Mútua
        militaryPersonnel: canSeeMil ? (c.militaryPersonnel || c.soldiers) : null,
        autoTrainPerSec: canSeeMil ? (c.autoTrainPerSec || 0) : null,
        defenseBases: canSeeMil ? c.defenseBases : null,
        fortifications: canSeeMil ? c.fortifications : null,
        patrolling: canSeeMil ? c.patrolling : false,
        intelligenceCenter: c.ownerId === viewerUserId ? c.intelligenceCenter : null,
        espionageCost: this.getEspionageCost(c),
        defenseBonusPct: canSeeMil ? Math.round((this.getDefenseMultiplier(c) - 1) * 100) : null,
        soldiers: canSeeMil ? c.soldiers : null,
        trainingQueue: c.ownerId === viewerUserId ? c.trainingQueue : 0,
        trainingPaused: c.ownerId === viewerUserId ? c.trainingPaused : false,
        productionQueue: c.ownerId === viewerUserId ? c.productionQueue : [],
        totalSquares: c.totalSquares,
        controlledSquares: canSeeMil ? Math.min(c.totalSquares, Math.floor(c.soldiers / 1000)) : null,
        requiredSoldiersToAnnex: c.totalSquares * 1000,
        controlledKm2: canSeeMil ? Math.min(c.areaKm2, Math.floor(c.soldiers / 1000) * Math.round(c.areaKm2 / c.totalSquares)) : null,
        equipment: canSeeMil ? c.equipment : null,
        factoryCost: this.getFactoryCost(c),
        baseCost: this.getBaseCost(c),
        fortificationCost: this.getFortificationCost(c),
        equipmentCost: this.getEquipmentCost(c),
        soldierCost: this.getSoldierCost(c),
      };
    }

    return {
      roomId: this.roomId,
      roomName: this.roomName,
      totalWorldKm2: this.totalWorldKm2,
      matchRemainingSeconds: this.matchRemainingSeconds,
      matchStatus: this.matchStatus,
      resetCountdown: this.resetCountdown,
      winner: this.winner,
      countries: countriesObj,
      dispatches: this.dispatches,
      treaties: this.treaties,
      treatyRequests: this.treatyRequests,
      returnedLetters: this.returnedLetters,
      wars: this.wars,
      marketListings: this.marketListings,
      globalMarketStock: this.globalMarketStock,
      foodRealPricePem: FOOD_REAL_PRICE_PEM,
      leaderboard: this.getLeaderboard(),
      players: Array.from(this.players.values()),
    };
  }

  formatNum(n) {
    return new Intl.NumberFormat("pt-BR").format(Math.round(n));
  }
}

module.exports = { GameEngine, EQUIPMENT_LIST };
