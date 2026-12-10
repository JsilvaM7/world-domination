const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const { v4: uuidv4 } = require("uuid");

const DATA_DIR = path.join(__dirname, "..", "data");
const USERS_FILE = path.join(DATA_DIR, "users.json");

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(USERS_FILE)) {
    fs.writeFileSync(USERS_FILE, JSON.stringify([], null, 2), "utf8");
  }
}

function loadUsers() {
  ensureDataDir();
  try {
    const raw = fs.readFileSync(USERS_FILE, "utf8");
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

function saveUsers(users) {
  ensureDataDir();
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), "utf8");
}

// Active in-memory sessions: token -> { userId, username, dictatorTitle }
const sessions = new Map();

function normalizeUsername(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-|-$/g, "");
}

async function registerUser({ username, dictatorTitle, password }) {
  const cleanName = String(username || "").trim();
  const slug = normalizeUsername(cleanName);

  if (!cleanName || !slug || cleanName.length < 2) {
    return { error: "Nome do ditador deve ter pelo menos 2 caracteres." };
  }
  if (!password || String(password).length < 6) {
    return { error: "A senha deve ter pelo menos 6 caracteres." };
  }

  const users = loadUsers();
  const exists = users.find((u) => u.slug === slug);
  if (exists) {
    return { error: "Este nome de ditador já está em uso." };
  }

  const passwordHash = await bcrypt.hash(String(password), 10);
  const user = {
    id: uuidv4(),
    username: cleanName,
    slug,
    dictatorTitle: String(dictatorTitle || `Ditador ${cleanName}`).trim(),
    passwordHash,
    createdAt: new Date().toISOString(),
  };

  users.push(user);
  saveUsers(users);

  const token = uuidv4();
  sessions.set(token, {
    userId: user.id,
    username: user.username,
    dictatorTitle: user.dictatorTitle,
  });

  return {
    token,
    user: {
      id: user.id,
      username: user.username,
      dictatorTitle: user.dictatorTitle,
    },
  };
}

async function loginUser({ username, password }) {
  const slug = normalizeUsername(username);
  if (!slug || !password) {
    return { error: "Informe o nome do ditador e a senha." };
  }

  const users = loadUsers();
  const user = users.find((u) => u.slug === slug);
  if (!user) {
    return { error: "Ditador não encontrado." };
  }

  const valid = await bcrypt.compare(String(password), user.passwordHash);
  if (!valid) {
    return { error: "Senha incorreta." };
  }

  const token = uuidv4();
  sessions.set(token, {
    userId: user.id,
    username: user.username,
    dictatorTitle: user.dictatorTitle,
  });

  return {
    token,
    user: {
      id: user.id,
      username: user.username,
      dictatorTitle: user.dictatorTitle,
    },
  };
}

function getSession(token) {
  if (!token) return null;
  return sessions.get(token) || null;
}

function createGuestSession() {
  const code = Math.floor(1000 + Math.random() * 9000);
  const token = uuidv4();
  const user = {
    userId: `guest-${uuidv4().slice(0, 8)}`,
    username: `Convidado-${code}`,
    dictatorTitle: `Ditador Convidado #${code}`,
    isGuest: true,
  };
  sessions.set(token, user);
  return { token, user };
}

function logoutSession(token) {
  if (token) sessions.delete(token);
}

function listRegisteredUsers() {
  return loadUsers().map((u) => ({
    id: u.id,
    username: u.username,
    dictatorTitle: u.dictatorTitle,
    createdAt: u.createdAt,
  }));
}

function deleteRegisteredUser(userId) {
  const users = loadUsers();
  const next = users.filter((u) => u.id !== userId);
  if (next.length === users.length) return false;
  saveUsers(next);
  return true;
}

module.exports = {
  registerUser,
  loginUser,
  createGuestSession,
  getSession,
  logoutSession,
  listRegisteredUsers,
  deleteRegisteredUser,
};
