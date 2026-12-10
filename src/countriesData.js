const fs = require("fs");
const path = require("path");
const topojson = require("topojson-client");
const d3Geo = require("d3-geo");

const EARTH_RADIUS_KM = 6371;

const BIOMES = {
  tropical: {
    key: "tropical",
    name: "Floresta Tropical",
    color: "#15803d",
    defenseBonus: 0.20,
    ecoMult: 0.95,
    agriMult: 1.15,
    subsistenceMult: 1.0,
    summary: "Guerra: +20% def. | Prod.: +15% agri, -5% ind. | Subsist.: 1,0x",
  },
  desert: {
    key: "desert",
    name: "Deserto / Árido",
    color: "#b45309",
    defenseBonus: -0.10,
    ecoMult: 1.10,
    agriMult: 0.60,
    subsistenceMult: 1.35,
    summary: "Guerra: -10% def. | Prod.: -40% agri, +10% eco. | Subsist.: +35%",
  },
  tundra: {
    key: "tundra",
    name: "Tundra / Ártico",
    color: "#475569",
    defenseBonus: 0.30,
    ecoMult: 0.90,
    agriMult: 0.50,
    subsistenceMult: 1.40,
    summary: "Guerra: +30% def. | Prod.: -50% agri, -10% eco. | Subsist.: +40%",
  },
  temperate: {
    key: "temperate",
    name: "Temperado / Planície",
    color: "#3f6212",
    defenseBonus: 0.0,
    ecoMult: 1.15,
    agriMult: 1.25,
    subsistenceMult: 0.85,
    summary: "Guerra: Padrão | Prod.: +25% agri, +15% eco. | Subsist.: -15%",
  },
  mountain: {
    key: "mountain",
    name: "Montanha / Cordilheira",
    color: "#78716c",
    defenseBonus: 0.40,
    ecoMult: 0.90,
    agriMult: 0.80,
    subsistenceMult: 1.20,
    summary: "Guerra: +40% def. | Prod.: -20% agri, -10% eco. | Subsist.: +20%",
  },
  savanna: {
    key: "savanna",
    name: "Savana / Semiárido",
    color: "#a16207",
    defenseBonus: 0.0,
    ecoMult: 1.0,
    agriMult: 1.05,
    subsistenceMult: 1.10,
    summary: "Guerra: Padrão | Prod.: +5% agri | Subsist.: +10%",
  },
};

const COUNTRY_BIOME_OVERRIDES = {
  "076": "tropical", "170": "tropical", "862": "tropical", "180": "tropical",
  "360": "tropical", "704": "tropical", "608": "tropical", "764": "tropical",
  "682": "desert", "012": "desert", "434": "desert", "818": "desert",
  "364": "desert", "729": "desert", "562": "desert", "148": "desert",
  "466": "desert", "376": "desert",
  "643": "tundra", "124": "tundra", "246": "tundra", "578": "tundra", "752": "tundra",
  "152": "mountain", "604": "mountain", "068": "mountain", "792": "mountain", "496": "mountain",
  "840": "temperate", "250": "temperate", "276": "temperate", "826": "temperate",
  "380": "temperate", "724": "temperate", "616": "temperate", "804": "temperate",
  "642": "temperate", "392": "temperate", "410": "temperate", "156": "temperate",
  "032": "temperate", "858": "temperate", "620": "temperate", "300": "temperate",
  "554": "temperate", "356": "tropical", "050": "tropical",
  "036": "savanna", "710": "savanna", "024": "savanna", "566": "savanna",
  "231": "savanna", "404": "savanna", "834": "savanna", "484": "savanna",
};

function inferBiome(id, lat) {
  if (COUNTRY_BIOME_OVERRIDES[id]) return BIOMES[COUNTRY_BIOME_OVERRIDES[id]];
  const absLat = Math.abs(lat || 0);
  if (absLat >= 58) return BIOMES.tundra;
  if (absLat >= 32) return BIOMES.temperate;
  if (absLat >= 18) return BIOMES.savanna;
  return BIOMES.tropical;
}

// Dados reais aproximados (km², % terras aráveis, população, nome PT, se tem litoral)
// Chaves são os códigos ISO numéricos de 3 dígitos usados em world-atlas/countries-110m.json
const REAL_COUNTRY_STATS = {
  "076": { namePt: "Brasil", areaKm2: 8515767, arablePct: 0.085, pop: 215000000, coastal: true },
  "840": { namePt: "Estados Unidos", areaKm2: 9833517, arablePct: 0.168, pop: 334000000, coastal: true },
  "156": { namePt: "China", areaKm2: 9596961, arablePct: 0.127, pop: 1412000000, coastal: true },
  "643": { namePt: "Rússia", areaKm2: 17098242, arablePct: 0.074, pop: 144000000, coastal: true },
  "356": { namePt: "Índia", areaKm2: 3287263, arablePct: 0.528, pop: 1428000000, coastal: true },
  "124": { namePt: "Canadá", areaKm2: 9984670, arablePct: 0.047, pop: 40000000, coastal: true },
  "036": { namePt: "Austrália", areaKm2: 7692024, arablePct: 0.061, pop: 26500000, coastal: true },
  "032": { namePt: "Argentina", areaKm2: 2780400, arablePct: 0.145, pop: 46000000, coastal: true },
  "398": { namePt: "Cazaquistão", areaKm2: 2724900, arablePct: 0.109, pop: 20000000, coastal: false },
  "012": { namePt: "Argélia", areaKm2: 2381741, arablePct: 0.032, pop: 45000000, coastal: true },
  "180": { namePt: "RD Congo", areaKm2: 2344858, arablePct: 0.062, pop: 102000000, coastal: true },
  "682": { namePt: "Arábia Saudita", areaKm2: 2149690, arablePct: 0.016, pop: 36000000, coastal: true },
  "484": { namePt: "México", areaKm2: 1964375, arablePct: 0.118, pop: 128000000, coastal: true },
  "360": { namePt: "Indonésia", areaKm2: 1904569, arablePct: 0.145, pop: 277000000, coastal: true },
  "729": { namePt: "Sudão", areaKm2: 1861484, arablePct: 0.109, pop: 48000000, coastal: true },
  "434": { namePt: "Líbia", areaKm2: 1759540, arablePct: 0.01, pop: 7000000, coastal: true },
  "364": { namePt: "Irã", areaKm2: 1648195, arablePct: 0.098, pop: 89000000, coastal: true },
  "496": { namePt: "Mongólia", areaKm2: 1564116, arablePct: 0.008, pop: 3400000, coastal: false },
  "604": { namePt: "Peru", areaKm2: 1285216, arablePct: 0.031, pop: 34000000, coastal: true },
  "148": { namePt: "Chade", areaKm2: 1284000, arablePct: 0.041, pop: 18000000, coastal: false },
  "562": { namePt: "Níger", areaKm2: 1267000, arablePct: 0.14, pop: 27000000, coastal: false },
  "024": { namePt: "Angola", areaKm2: 1246700, arablePct: 0.041, pop: 36000000, coastal: true },
  "466": { namePt: "Mali", areaKm2: 1240192, arablePct: 0.056, pop: 23000000, coastal: false },
  "710": { namePt: "África do Sul", areaKm2: 1221037, arablePct: 0.099, pop: 60000000, coastal: true },
  "170": { namePt: "Colômbia", areaKm2: 1141748, arablePct: 0.068, pop: 52000000, coastal: true },
  "231": { namePt: "Etiópia", areaKm2: 1104300, arablePct: 0.145, pop: 126000000, coastal: false },
  "068": { namePt: "Bolívia", areaKm2: 1098581, arablePct: 0.041, pop: 12000000, coastal: false },
  "818": { namePt: "Egito", areaKm2: 1002450, arablePct: 0.035, pop: 112000000, coastal: true },
  "566": { namePt: "Nigéria", areaKm2: 923768, arablePct: 0.405, pop: 223000000, coastal: true },
  "862": { namePt: "Venezuela", areaKm2: 916445, arablePct: 0.031, pop: 29000000, coastal: true },
  "586": { namePt: "Paquistão", areaKm2: 881913, arablePct: 0.396, pop: 240000000, coastal: true },
  "792": { namePt: "Turquia", areaKm2: 783562, arablePct: 0.256, pop: 85000000, coastal: true },
  "152": { namePt: "Chile", areaKm2: 756102, arablePct: 0.017, pop: 19600000, coastal: true },
  "804": { namePt: "Ucrânia", areaKm2: 603550, arablePct: 0.568, pop: 37000000, coastal: true },
  "250": { namePt: "França", areaKm2: 551695, arablePct: 0.334, pop: 68000000, coastal: true },
  "724": { namePt: "Espanha", areaKm2: 505990, arablePct: 0.249, pop: 48000000, coastal: true },
  "764": { namePt: "Tailândia", areaKm2: 513120, arablePct: 0.329, pop: 71800000, coastal: true },
  "752": { namePt: "Suécia", areaKm2: 450295, arablePct: 0.062, pop: 10500000, coastal: true },
  "392": { namePt: "Japão", areaKm2: 377975, arablePct: 0.116, pop: 123000000, coastal: true },
  "276": { namePt: "Alemanha", areaKm2: 357022, arablePct: 0.335, pop: 84000000, coastal: true },
  "246": { namePt: "Finlândia", areaKm2: 338424, arablePct: 0.074, pop: 5600000, coastal: true },
  "578": { namePt: "Noruega", areaKm2: 323802, arablePct: 0.022, pop: 5500000, coastal: true },
  "616": { namePt: "Polônia", areaKm2: 312696, arablePct: 0.362, pop: 37000000, coastal: true },
  "380": { namePt: "Itália", areaKm2: 301340, arablePct: 0.236, pop: 59000000, coastal: true },
  "826": { namePt: "Reino Unido", areaKm2: 242495, arablePct: 0.251, pop: 67700000, coastal: true },
  "642": { namePt: "Romênia", areaKm2: 238397, arablePct: 0.388, pop: 19000000, coastal: true },
  "600": { namePt: "Paraguai", areaKm2: 406752, arablePct: 0.118, pop: 6800000, coastal: false },
  "858": { namePt: "Uruguai", areaKm2: 176215, arablePct: 0.113, pop: 3400000, coastal: true },
  "218": { namePt: "Equador", areaKm2: 283561, arablePct: 0.045, pop: 18000000, coastal: true },
  "410": { namePt: "Coreia do Sul", areaKm2: 100210, arablePct: 0.145, pop: 51700000, coastal: true },
  "408": { namePt: "Coreia do Norte", areaKm2: 120538, arablePct: 0.195, pop: 26000000, coastal: true },
  "620": { namePt: "Portugal", areaKm2: 92212, arablePct: 0.114, pop: 10400000, coastal: true },
  "300": { namePt: "Grécia", areaKm2: 131957, arablePct: 0.165, pop: 10400000, coastal: true },
  "554": { namePt: "Nova Zelândia", areaKm2: 268021, arablePct: 0.023, pop: 5200000, coastal: true },
  "050": { namePt: "Bangladesh", areaKm2: 147570, arablePct: 0.619, pop: 173000000, coastal: true },
  "704": { namePt: "Vietnã", areaKm2: 331212, arablePct: 0.22, pop: 99000000, coastal: true },
  "608": { namePt: "Filipinas", areaKm2: 300000, arablePct: 0.187, pop: 117000000, coastal: true },
  "504": { namePt: "Marrocos", areaKm2: 446550, arablePct: 0.181, pop: 37800000, coastal: true },
  "404": { namePt: "Quênia", areaKm2: 580367, arablePct: 0.102, pop: 55000000, coastal: true },
  "834": { namePt: "Tanzânia", areaKm2: 947303, arablePct: 0.152, pop: 67000000, coastal: true },
  "192": { namePt: "Cuba", areaKm2: 109884, arablePct: 0.281, pop: 11200000, coastal: true },
  "376": { namePt: "Israel", areaKm2: 22072, arablePct: 0.18, pop: 9700000, coastal: true },
};

// Cidades reais principais por código ISO do país [nome, lon, lat, população]
const REAL_CITIES_BY_COUNTRY = {
  "076": [
    { name: "São Paulo", coords: [-46.63, -23.55], pop: 12300000 },
    { name: "Rio de Janeiro", coords: [-43.17, -22.91], pop: 6750000 },
    { name: "Brasília", coords: [-47.88, -15.79], pop: 3050000 },
    { name: "Salvador", coords: [-38.50, -12.97], pop: 2900000 },
  ],
  "840": [
    { name: "Nova York", coords: [-74.01, 40.71], pop: 8800000 },
    { name: "Los Angeles", coords: [-118.24, 34.05], pop: 3900000 },
    { name: "Chicago", coords: [-87.63, 41.88], pop: 2700000 },
    { name: "Washington D.C.", coords: [-77.04, 38.91], pop: 710000 },
  ],
  "156": [
    { name: "Xangai", coords: [121.47, 31.23], pop: 24800000 },
    { name: "Pequim", coords: [116.40, 39.90], pop: 21800000 },
    { name: "Guangzhou", coords: [113.26, 23.13], pop: 18600000 },
  ],
  "643": [
    { name: "Moscou", coords: [37.62, 55.75], pop: 13100000 },
    { name: "São Petersburgo", coords: [30.31, 59.93], pop: 5600000 },
    { name: "Novosibirsk", coords: [82.92, 55.03], pop: 1630000 },
  ],
  "356": [
    { name: "Mumbai", coords: [72.88, 19.08], pop: 20700000 },
    { name: "Nova Déli", coords: [77.21, 28.61], pop: 16800000 },
    { name: "Bangalore", coords: [77.59, 12.97], pop: 12700000 },
  ],
  "124": [
    { name: "Toronto", coords: [-79.38, 43.65], pop: 2930000 },
    { name: "Montreal", coords: [-73.57, 45.50], pop: 1780000 },
    { name: "Ottawa", coords: [-75.70, 45.42], pop: 1010000 },
  ],
  "036": [
    { name: "Sydney", coords: [151.21, -33.87], pop: 5310000 },
    { name: "Melbourne", coords: [144.96, -37.81], pop: 5070000 },
    { name: "Camberra", coords: [149.13, -35.28], pop: 450000 },
  ],
  "032": [
    { name: "Buenos Aires", coords: [-58.38, -34.60], pop: 3120000 },
    { name: "Córdoba", coords: [-64.18, -31.42], pop: 1560000 },
  ],
  "484": [
    { name: "Cidade do México", coords: [-99.13, 19.43], pop: 9200000 },
    { name: "Guadalajara", coords: [-103.35, 20.66], pop: 1490000 },
  ],
  "250": [
    { name: "Paris", coords: [2.35, 48.86], pop: 2160000 },
    { name: "Marselha", coords: [5.37, 43.30], pop: 870000 },
  ],
  "276": [
    { name: "Berlim", coords: [13.40, 52.52], pop: 3750000 },
    { name: "Munique", coords: [11.58, 48.14], pop: 1510000 },
  ],
  "826": [
    { name: "Londres", coords: [-0.13, 51.51], pop: 8980000 },
    { name: "Manchester", coords: [-2.24, 53.48], pop: 550000 },
  ],
  "380": [
    { name: "Roma", coords: [12.50, 41.90], pop: 2870000 },
    { name: "Milão", coords: [9.19, 45.46], pop: 1370000 },
  ],
  "724": [
    { name: "Madri", coords: [-3.70, 40.42], pop: 3220000 },
    { name: "Barcelona", coords: [2.17, 41.38], pop: 1620000 },
  ],
  "392": [
    { name: "Tóquio", coords: [139.69, 35.69], pop: 13960000 },
    { name: "Osaka", coords: [135.50, 34.69], pop: 2750000 },
  ],
  "818": [
    { name: "Cairo", coords: [31.24, 30.04], pop: 10100000 },
    { name: "Alexandria", coords: [29.92, 31.20], pop: 5200000 },
  ],
  "710": [
    { name: "Joanesburgo", coords: [28.05, -26.20], pop: 5630000 },
    { name: "Cidade do Cabo", coords: [18.42, -33.92], pop: 4610000 },
  ],
  "792": [
    { name: "Istambul", coords: [28.98, 41.01], pop: 15460000 },
    { name: "Ancara", coords: [32.86, 39.93], pop: 5660000 },
  ],
  "804": [
    { name: "Kiev", coords: [30.52, 50.45], pop: 2960000 },
    { name: "Odessa", coords: [30.72, 46.48], pop: 1010000 },
  ],
  "620": [
    { name: "Lisboa", coords: [-9.14, 38.72], pop: 545000 },
    { name: "Porto", coords: [-8.63, 41.16], pop: 232000 },
  ],
  "410": [
    { name: "Seul", coords: [126.98, 37.57], pop: 9770000 },
  ],
  "364": [
    { name: "Teerã", coords: [51.39, 35.69], pop: 8700000 },
  ],
  "682": [
    { name: "Riade", coords: [46.68, 24.71], pop: 7670000 },
  ],
  "566": [
    { name: "Lagos", coords: [3.38, 6.52], pop: 15380000 },
  ],
  "170": [
    { name: "Bogotá", coords: [-74.07, 4.71], pop: 7900000 },
  ],
  "604": [
    { name: "Lima", coords: [-77.04, -12.05], pop: 9750000 },
  ],
  "152": [
    { name: "Santiago", coords: [-70.67, -33.45], pop: 6250000 },
  ],
  "858": [
    { name: "Montevidéu", coords: [-56.16, -34.90], pop: 1380000 },
  ],
  "600": [
    { name: "Assunção", coords: [-57.58, -25.26], pop: 525000 },
  ],
};

let cachedWorldData = null;

function loadWorldCountries() {
  if (cachedWorldData) return cachedWorldData;

  const atlasPath = require.resolve("world-atlas/countries-110m.json");
  const topology = JSON.parse(fs.readFileSync(atlasPath, "utf8"));
  const geojson = topojson.feature(topology, topology.objects.countries);

  // Filtrar Antártida (010) para foco nos países jogáveis
  const features = geojson.features.filter((f) => String(f.id) !== "010");
  const filteredCollection = { type: "FeatureCollection", features };

  const projection = d3Geo.geoNaturalEarth1().fitExtent(
    [[15, 15], [1085, 545]],
    filteredCollection
  );
  const pathGen = d3Geo.geoPath().projection(projection);

  const countries = features.map((feature, idx) => {
    const id = String(feature.id || `UNK-${idx}`).padStart(3, "0");
    const rawName = feature.properties?.name || `País ${id}`;
    const stats = REAL_COUNTRY_STATS[id];

    const steradians = d3Geo.geoArea(feature);
    const computedKm2 = Math.max(1000, Math.round(steradians * EARTH_RADIUS_KM * EARTH_RADIUS_KM));
    const centroid = d3Geo.geoCentroid(feature); // [lon, lat]
    const projected = projection(centroid) || [550, 280];
    const svgPath = pathGen(feature) || "";

    const areaKm2 = stats ? stats.areaKm2 : computedKm2;
    const arablePct = stats ? stats.arablePct : 0.12 + ((idx % 15) * 0.015);
    const arableKm2 = Math.round(areaKm2 * arablePct);
    const population = stats ? stats.pop : Math.max(500000, Math.round(areaKm2 * 18));
    const coastal = stats ? stats.coastal : true;
    const namePt = stats ? stats.namePt : rawName;
    const biome = inferBiome(id, centroid[1]);

    const rawCities = REAL_CITIES_BY_COUNTRY[id] || [
      {
        name: `Capital de ${namePt}`,
        coords: [Number((centroid[0] || 0).toFixed(2)), Number((centroid[1] || 0).toFixed(2))],
        pop: Math.max(50000, Math.round(population * 0.18)),
      },
    ];

    const cities = rawCities.map((ct, cIdx) => {
      const cProj = projection(ct.coords) || projected;
      return {
        id: `${id}-city-${cIdx}`,
        name: ct.name,
        population: ct.pop,
        coords: ct.coords,
        xy: [
          Number((cProj[0] || 550).toFixed(1)),
          Number((cProj[1] || 280).toFixed(1)),
        ],
      };
    });

    return {
      id,
      name: namePt,
      englishName: rawName,
      areaKm2,
      arablePct: Number((arablePct * 100).toFixed(1)),
      arableKm2,
      population,
      coastal,
      biome,
      cities,
      centroid: [
        Number((centroid[0] || 0).toFixed(2)),
        Number((centroid[1] || 0).toFixed(2)),
      ],
      xy: [
        Number((projected[0] || 550).toFixed(1)),
        Number((projected[1] || 280).toFixed(1)),
      ],
      svgPath,
    };
  });

  // Calcular vizinhos próximos (para direito de passagem em países sem litoral)
  for (let i = 0; i < countries.length; i++) {
    const a = countries[i];
    const dists = [];
    for (let j = 0; j < countries.length; j++) {
      if (i === j) continue;
      const b = countries[j];
      const dx = a.centroid[0] - b.centroid[0];
      const dy = a.centroid[1] - b.centroid[1];
      dists.push({ id: b.id, dist: dx * dx + dy * dy });
    }
    dists.sort((x, y) => x.dist - y.dist);
    a.neighbors = dists.slice(0, 4).map((d) => d.id);
  }

  cachedWorldData = {
    geojson: filteredCollection,
    countries,
    svgCountries: countries.map((c) => ({
      id: c.id,
      name: c.name,
      areaKm2: c.areaKm2,
      d: c.svgPath,
      xy: c.xy,
      biome: c.biome,
      cities: c.cities,
    })),
    biomes: Object.values(BIOMES),
  };

  return cachedWorldData;
}

module.exports = { loadWorldCountries, BIOMES };
