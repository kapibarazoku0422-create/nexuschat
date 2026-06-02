const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const path = require('path');
const cors = require('cors');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── Data paths ──────────────────────────────────────────────
const DATA_DIR = path.join(__dirname, 'data');
const USERS_FILE   = path.join(DATA_DIR, 'users.json');
const GROUPS_FILE  = path.join(DATA_DIR, 'groups.json');
const MESSAGES_FILE = path.join(DATA_DIR, 'messages.json');
const CHANNELS_FILE = path.join(DATA_DIR, 'channels.json');

function readJSON(file, def) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return def; }
}
function writeJSON(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

// ── Seed initial data ────────────────────────────────────────
function initData() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR);

  // Admin user
  if (!fs.existsSync(USERS_FILE)) {
    const hash = bcrypt.hashSync('tkhr0422', 10);
    writeJSON(USERS_FILE, [{
      id: 'tkhr422',
      username: 'tkhr422',
      password: hash,
      role: 'admin',
      avatar: null,
      status: 'online',
      createdAt: new Date().toISOString()
    }]);
  }

  // Default group & channels
  if (!fs.existsSync(GROUPS_FILE)) {
    writeJSON(GROUPS_FILE, [{
      id: 'general-group',
      name: 'General',
      icon: '🌐',
      ownerId: 'tkhr422',
      createdAt: new Date().toISOString()
    }]);
  }
  if (!fs.existsSync(CHANNELS_FILE)) {
    writeJSON(CHANNELS_FILE, [
      { id: 'general', groupId: 'general-group', name: 'general', type: 'text', createdAt: new Date().toISOString() },
      { id: 'random',  groupId: 'general-group', name: 'random',  type: 'text', createdAt: new Date().toISOString() },
      { id: 'voice-1', groupId: 'general-group', name: 'Voice Chat', type: 'voice', createdAt: new Date().toISOString() }
    ]);
  }
  if (!fs.existsSync(MESSAGES_FILE)) writeJSON(MESSAGES_FILE, []);
}
initData();

// ── Auth helpers ─────────────────────────────────────────────
const sessions = {}; // token -> userId

function createSession(userId) {
  const token = uuidv4();
  sessions[token] = userId;
  return token;
}
function getUserByToken(token) {
  const userId = sessions[token];
  if (!userId) return null;
  const users = readJSON(USERS_FILE, []);
  return users.find(u => u.id === userId) || null;
}

// ── REST API ─────────────────────────────────────────────────

// Register
app.post('/api/register', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'ユーザー名とパスワードが必要です' });
  const users = readJSON(USERS_FILE, []);
  if (users.find(u => u.id === username)) return res.status(409).json({ error: 'そのユーザー名は既に使われています' });
  const hash = await bcrypt.hash(password, 10);
  const newUser = {
    id: username,
    username,
    password: hash,
    role: 'member',
    avatar: null,
    status: 'online',
    createdAt: new Date().toISOString()
  };
  users.push(newUser);
  writeJSON(USERS_FILE, users);
  const token = createSession(username);
  res.json({ token, user: safeUser(newUser) });
});

// Login
app.post('/api/login', async (req, res) => {
  const { username, password } = req.body;
  const users = readJSON(USERS_FILE, []);
  const user = users.find(u => u.id === username);
  if (!user) return res.status(401).json({ error: 'ユーザー名またはパスワードが違います' });
  const ok = await bcrypt.compare(password, user.password);
  if (!ok) return res.status(401).json({ error: 'ユーザー名またはパスワードが違います' });
  const token = createSession(user.id);
  res.json({ token, user: safeUser(user) });
});

// Logout
app.post('/api/logout', (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (token) delete sessions[token];
  res.json({ ok: true });
});

// Me
app.get('/api/me', (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = getUserByToken(token);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  res.json(safeUser(user));
});

// Groups
app.get('/api/groups', (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!getUserByToken(token)) return res.status(401).json({ error: 'Unauthorized' });
  res.json(readJSON(GROUPS_FILE, []));
});

app.post('/api/groups', (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = getUserByToken(token);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  if (user.role !== 'admin') return res.status(403).json({ error: '管理者のみグループを作成できます' });
  const { name, icon } = req.body;
  if (!name) return res.status(400).json({ error: 'グループ名が必要です' });
  const groups = readJSON(GROUPS_FILE, []);
  const group = { id: uuidv4(), name, icon: icon || '💬', ownerId: user.id, createdAt: new Date().toISOString() };
  groups.push(group);
  writeJSON(GROUPS_FILE, groups);
  // Create default channel
  const channels = readJSON(CHANNELS_FILE, []);
  channels.push({ id: uuidv4(), groupId: group.id, name: 'general', type: 'text', createdAt: new Date().toISOString() });
  writeJSON(CHANNELS_FILE, channels);
  broadcast({ type: 'GROUP_CREATED', group });
  res.json(group);
});

app.delete('/api/groups/:id', (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = getUserByToken(token);
  if (!user || user.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
  let groups = readJSON(GROUPS_FILE, []);
  groups = groups.filter(g => g.id !== req.params.id);
  writeJSON(GROUPS_FILE, groups);
  let channels = readJSON(CHANNELS_FILE, []);
  const removedChannelIds = channels.filter(c => c.groupId === req.params.id).map(c => c.id);
  channels = channels.filter(c => c.groupId !== req.params.id);
  writeJSON(CHANNELS_FILE, channels);
  let messages = readJSON(MESSAGES_FILE, []);
  messages = messages.filter(m => !removedChannelIds.includes(m.channelId));
  writeJSON(MESSAGES_FILE, messages);
  broadcast({ type: 'GROUP_DELETED', groupId: req.params.id });
  res.json({ ok: true });
});

// Channels
app.get('/api/channels', (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!getUserByToken(token)) return res.status(401).json({ error: 'Unauthorized' });
  const { groupId } = req.query;
  let channels = readJSON(CHANNELS_FILE, []);
  if (groupId) channels = channels.filter(c => c.groupId === groupId);
  res.json(channels);
});

app.post('/api/channels', (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = getUserByToken(token);
  if (!user || user.role !== 'admin') return res.status(403).json({ error: '管理者のみチャンネルを作成できます' });
  const { groupId, name, type } = req.body;
  if (!groupId || !name) return res.status(400).json({ error: '必要な情報が不足しています' });
  const channels = readJSON(CHANNELS_FILE, []);
  const ch = { id: uuidv4(), groupId, name, type: type || 'text', createdAt: new Date().toISOString() };
  channels.push(ch);
  writeJSON(CHANNELS_FILE, channels);
  broadcast({ type: 'CHANNEL_CREATED', channel: ch });
  res.json(ch);
});

app.delete('/api/channels/:id', (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = getUserByToken(token);
  if (!user || user.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
  let channels = readJSON(CHANNELS_FILE, []);
  channels = channels.filter(c => c.id !== req.params.id);
  writeJSON(CHANNELS_FILE, channels);
  let messages = readJSON(MESSAGES_FILE, []);
  messages = messages.filter(m => m.channelId !== req.params.id);
  writeJSON(MESSAGES_FILE, messages);
  broadcast({ type: 'CHANNEL_DELETED', channelId: req.params.id });
  res.json({ ok: true });
});

// Messages
app.get('/api/messages', (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!getUserByToken(token)) return res.status(401).json({ error: 'Unauthorized' });
  const { channelId } = req.query;
  let messages = readJSON(MESSAGES_FILE, []);
  if (channelId) messages = messages.filter(m => m.channelId === channelId);
  res.json(messages.slice(-200)); // last 200
});

app.delete('/api/messages/:id', (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = getUserByToken(token);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  let messages = readJSON(MESSAGES_FILE, []);
  const msg = messages.find(m => m.id === req.params.id);
  if (!msg) return res.status(404).json({ error: 'Not found' });
  if (msg.userId !== user.id && user.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
  messages = messages.filter(m => m.id !== req.params.id);
  writeJSON(MESSAGES_FILE, messages);
  broadcast({ type: 'MESSAGE_DELETED', messageId: req.params.id, channelId: msg.channelId });
  res.json({ ok: true });
});

// Users list (admin)
app.get('/api/users', (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = getUserByToken(token);
  if (!user || user.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
  res.json(readJSON(USERS_FILE, []).map(safeUser));
});

app.delete('/api/users/:id', (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = getUserByToken(token);
  if (!user || user.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
  if (req.params.id === 'tkhr422') return res.status(403).json({ error: '管理者は削除できません' });
  let users = readJSON(USERS_FILE, []);
  users = users.filter(u => u.id !== req.params.id);
  writeJSON(USERS_FILE, users);
  res.json({ ok: true });
});

function safeUser(u) {
  const { password, ...safe } = u;
  return safe;
}

// ── WebSocket ────────────────────────────────────────────────
const clients = new Map(); // ws -> { userId, username }

function broadcast(data, exceptWs = null) {
  const str = JSON.stringify(data);
  wss.clients.forEach(ws => {
    if (ws !== exceptWs && ws.readyState === WebSocket.OPEN) ws.send(str);
  });
}

wss.on('connection', (ws, req) => {
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'AUTH') {
      const user = getUserByToken(msg.token);
      if (!user) { ws.send(JSON.stringify({ type: 'AUTH_ERROR' })); return; }
      clients.set(ws, { userId: user.id, username: user.username, role: user.role });
      // Update status
      const users = readJSON(USERS_FILE, []);
      const u = users.find(x => x.id === user.id);
      if (u) { u.status = 'online'; writeJSON(USERS_FILE, users); }
      ws.send(JSON.stringify({ type: 'AUTH_OK' }));
      broadcast({ type: 'USER_STATUS', userId: user.id, status: 'online' });
      return;
    }

    const client = clients.get(ws);
    if (!client) return;

    if (msg.type === 'MESSAGE') {
      const messages = readJSON(MESSAGES_FILE, []);
      const newMsg = {
        id: uuidv4(),
        channelId: msg.channelId,
        userId: client.userId,
        username: client.username,
        content: msg.content,
        reactions: {},
        createdAt: new Date().toISOString()
      };
      messages.push(newMsg);
      writeJSON(MESSAGES_FILE, messages);
      broadcast({ type: 'NEW_MESSAGE', message: newMsg });
    }

    if (msg.type === 'REACTION') {
      const messages = readJSON(MESSAGES_FILE, []);
      const m = messages.find(x => x.id === msg.messageId);
      if (m) {
        if (!m.reactions[msg.emoji]) m.reactions[msg.emoji] = [];
        const idx = m.reactions[msg.emoji].indexOf(client.userId);
        if (idx === -1) m.reactions[msg.emoji].push(client.userId);
        else m.reactions[msg.emoji].splice(idx, 1);
        if (m.reactions[msg.emoji].length === 0) delete m.reactions[msg.emoji];
        writeJSON(MESSAGES_FILE, messages);
        broadcast({ type: 'REACTION_UPDATE', messageId: m.id, reactions: m.reactions, channelId: m.channelId });
      }
    }

    if (msg.type === 'TYPING') {
      broadcast({ type: 'TYPING', channelId: msg.channelId, userId: client.userId, username: client.username }, ws);
    }
  });

  ws.on('close', () => {
    const client = clients.get(ws);
    if (client) {
      const users = readJSON(USERS_FILE, []);
      const u = users.find(x => x.id === client.userId);
      if (u) { u.status = 'offline'; writeJSON(USERS_FILE, users); }
      broadcast({ type: 'USER_STATUS', userId: client.userId, status: 'offline' });
      clients.delete(ws);
    }
  });
});

// ── Start ────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`✅  Chat server running → http://0.0.0.0:${PORT}`);
  console.log(`   Admin: tkhr422 / tkhr0422`);
});
