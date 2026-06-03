const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const { Pool } = require('pg');
const path = require('path');
const cors = require('cors');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── PostgreSQL ───────────────────────────────────────────────
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role TEXT DEFAULT 'member',
      status TEXT DEFAULT 'offline',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      icon TEXT DEFAULT '💬',
      owner_id TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS channels (
      id TEXT PRIMARY KEY,
      group_id TEXT,
      name TEXT NOT NULL,
      type TEXT DEFAULT 'text',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      channel_id TEXT,
      user_id TEXT,
      username TEXT,
      content TEXT,
      reactions JSONB DEFAULT '{}',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  // Admin user
  const admin = await pool.query('SELECT id FROM users WHERE id=$1', ['tkhr422']);
  if (admin.rows.length === 0) {
    const hash = await bcrypt.hash('tkhr0422', 10);
    await pool.query(
      'INSERT INTO users (id,username,password,role) VALUES ($1,$2,$3,$4)',
      ['tkhr422','tkhr422',hash,'admin']
    );
  }

  // Default group
  const grp = await pool.query('SELECT id FROM groups WHERE id=$1', ['general-group']);
  if (grp.rows.length === 0) {
    await pool.query(
      'INSERT INTO groups (id,name,icon,owner_id) VALUES ($1,$2,$3,$4)',
      ['general-group','General','🌐','tkhr422']
    );
    await pool.query(
      'INSERT INTO channels (id,group_id,name,type) VALUES ($1,$2,$3,$4),($5,$6,$7,$8),($9,$10,$11,$12)',
      ['general','general-group','general','text',
       'random','general-group','random','text',
       'voice-1','general-group','Voice Chat','voice']
    );
  }

  console.log('✅ Database initialized');
}

// ── Auth ─────────────────────────────────────────────────────
const sessions = {};
function createSession(userId) { const t=uuidv4(); sessions[t]=userId; return t; }
async function getUserByToken(token) {
  const userId = sessions[token];
  if (!userId) return null;
  const r = await pool.query('SELECT * FROM users WHERE id=$1', [userId]);
  return r.rows[0] || null;
}
function safeUser(u) { const {password,...s}=u; return s; }

// ── REST API ─────────────────────────────────────────────────

app.post('/api/register', async (req,res) => {
  const {username,password} = req.body;
  if (!username||!password) return res.status(400).json({error:'入力してください'});
  if (!/^[a-zA-Z0-9_]+$/.test(username)) return res.status(400).json({error:'IDは半角英数字のみ'});
  try {
    const hash = await bcrypt.hash(password,10);
    const r = await pool.query(
      'INSERT INTO users (id,username,password,role) VALUES ($1,$2,$3,$4) RETURNING *',
      [username,username,hash,'member']
    );
    const token = createSession(username);
    res.json({token, user: safeUser(r.rows[0])});
  } catch(e) {
    if (e.code==='23505') return res.status(409).json({error:'そのユーザー名は既に使われています'});
    res.status(500).json({error:'エラーが発生しました'});
  }
});

app.post('/api/login', async (req,res) => {
  const {username,password} = req.body;
  const r = await pool.query('SELECT * FROM users WHERE id=$1',[username]);
  if (!r.rows[0]) return res.status(401).json({error:'ユーザー名またはパスワードが違います'});
  const ok = await bcrypt.compare(password, r.rows[0].password);
  if (!ok) return res.status(401).json({error:'ユーザー名またはパスワードが違います'});
  const token = createSession(username);
  res.json({token, user: safeUser(r.rows[0])});
});

app.post('/api/logout', (req,res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (token) delete sessions[token];
  res.json({ok:true});
});

app.get('/api/me', async (req,res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = await getUserByToken(token);
  if (!user) return res.status(401).json({error:'Unauthorized'});
  res.json(safeUser(user));
});

app.get('/api/groups', async (req,res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!await getUserByToken(token)) return res.status(401).json({error:'Unauthorized'});
  const r = await pool.query('SELECT * FROM groups ORDER BY created_at ASC');
  res.json(r.rows.map(g=>({...g,ownerId:g.owner_id,createdAt:g.created_at})));
});

app.post('/api/groups', async (req,res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = await getUserByToken(token);
  if (!user) return res.status(401).json({error:'Unauthorized'});
  if (user.role!=='admin') return res.status(403).json({error:'管理者のみグループを作成できます'});
  const {name,icon} = req.body;
  if (!name) return res.status(400).json({error:'グループ名が必要です'});
  const id = uuidv4();
  const r = await pool.query(
    'INSERT INTO groups (id,name,icon,owner_id) VALUES ($1,$2,$3,$4) RETURNING *',
    [id,name,icon||'💬',user.id]
  );
  const group = {...r.rows[0],ownerId:r.rows[0].owner_id,createdAt:r.rows[0].created_at};
  const chId = uuidv4();
  await pool.query('INSERT INTO channels (id,group_id,name,type) VALUES ($1,$2,$3,$4)',[chId,id,'general','text']);
  const ch = (await pool.query('SELECT * FROM channels WHERE id=$1',[chId])).rows[0];
  broadcast({type:'GROUP_CREATED',group});
  broadcast({type:'CHANNEL_CREATED',channel:{...ch,groupId:ch.group_id,createdAt:ch.created_at}});
  res.json(group);
});

app.delete('/api/groups/:id', async (req,res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = await getUserByToken(token);
  if (!user||user.role!=='admin') return res.status(403).json({error:'Forbidden'});
  await pool.query('DELETE FROM messages WHERE channel_id IN (SELECT id FROM channels WHERE group_id=$1)',[req.params.id]);
  await pool.query('DELETE FROM channels WHERE group_id=$1',[req.params.id]);
  await pool.query('DELETE FROM groups WHERE id=$1',[req.params.id]);
  broadcast({type:'GROUP_DELETED',groupId:req.params.id});
  res.json({ok:true});
});

app.get('/api/channels', async (req,res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!await getUserByToken(token)) return res.status(401).json({error:'Unauthorized'});
  const {groupId} = req.query;
  const r = groupId
    ? await pool.query('SELECT * FROM channels WHERE group_id=$1 ORDER BY created_at ASC',[groupId])
    : await pool.query('SELECT * FROM channels ORDER BY created_at ASC');
  res.json(r.rows.map(c=>({...c,groupId:c.group_id,createdAt:c.created_at})));
});

app.post('/api/channels', async (req,res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = await getUserByToken(token);
  if (!user||user.role!=='admin') return res.status(403).json({error:'管理者のみチャンネルを作成できます'});
  const {groupId,name,type} = req.body;
  if (!groupId||!name) return res.status(400).json({error:'必要な情報が不足しています'});
  const id = uuidv4();
  const r = await pool.query(
    'INSERT INTO channels (id,group_id,name,type) VALUES ($1,$2,$3,$4) RETURNING *',
    [id,groupId,name,type||'text']
  );
  const ch = {...r.rows[0],groupId:r.rows[0].group_id,createdAt:r.rows[0].created_at};
  broadcast({type:'CHANNEL_CREATED',channel:ch});
  res.json(ch);
});

app.delete('/api/channels/:id', async (req,res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = await getUserByToken(token);
  if (!user||user.role!=='admin') return res.status(403).json({error:'Forbidden'});
  await pool.query('DELETE FROM messages WHERE channel_id=$1',[req.params.id]);
  await pool.query('DELETE FROM channels WHERE id=$1',[req.params.id]);
  broadcast({type:'CHANNEL_DELETED',channelId:req.params.id});
  res.json({ok:true});
});

app.get('/api/messages', async (req,res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!await getUserByToken(token)) return res.status(401).json({error:'Unauthorized'});
  const {channelId} = req.query;
  const r = channelId
    ? await pool.query('SELECT * FROM messages WHERE channel_id=$1 ORDER BY created_at ASC LIMIT 200',[channelId])
    : await pool.query('SELECT * FROM messages ORDER BY created_at ASC LIMIT 200');
  res.json(r.rows.map(m=>({...m,channelId:m.channel_id,userId:m.user_id,createdAt:m.created_at})));
});

app.delete('/api/messages/:id', async (req,res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = await getUserByToken(token);
  if (!user) return res.status(401).json({error:'Unauthorized'});
  const r = await pool.query('SELECT * FROM messages WHERE id=$1',[req.params.id]);
  if (!r.rows[0]) return res.status(404).json({error:'Not found'});
  if (r.rows[0].user_id!==user.id && user.role!=='admin') return res.status(403).json({error:'Forbidden'});
  await pool.query('DELETE FROM messages WHERE id=$1',[req.params.id]);
  broadcast({type:'MESSAGE_DELETED',messageId:req.params.id,channelId:r.rows[0].channel_id});
  res.json({ok:true});
});

app.get('/api/users', async (req,res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = await getUserByToken(token);
  if (!user||user.role!=='admin') return res.status(403).json({error:'Forbidden'});
  const r = await pool.query('SELECT * FROM users ORDER BY created_at ASC');
  res.json(r.rows.map(safeUser));
});

app.delete('/api/users/:id', async (req,res) => {
  const token = req.headers.authorization?.split(' ')[1];
  const user = await getUserByToken(token);
  if (!user||user.role!=='admin') return res.status(403).json({error:'Forbidden'});
  if (req.params.id==='tkhr422') return res.status(403).json({error:'管理者は削除できません'});
  await pool.query('DELETE FROM users WHERE id=$1',[req.params.id]);
  res.json({ok:true});
});

// ── WebSocket ─────────────────────────────────────────────────
const clients = new Map();

function broadcast(data, exceptWs=null) {
  const str = JSON.stringify(data);
  wss.clients.forEach(ws => {
    if (ws!==exceptWs && ws.readyState===WebSocket.OPEN) ws.send(str);
  });
}

wss.on('connection', (ws) => {
  ws.on('message', async (raw) => {
    let msg; try { msg=JSON.parse(raw); } catch { return; }

    if (msg.type==='AUTH') {
      const user = await getUserByToken(msg.token);
      if (!user) { ws.send(JSON.stringify({type:'AUTH_ERROR'})); return; }
      clients.set(ws, {userId:user.id,username:user.username,role:user.role});
      await pool.query('UPDATE users SET status=$1 WHERE id=$2',['online',user.id]);
      ws.send(JSON.stringify({type:'AUTH_OK'}));
      broadcast({type:'USER_STATUS',userId:user.id,status:'online'});
      return;
    }

    const client = clients.get(ws);
    if (!client) return;

    if (msg.type==='MESSAGE') {
      const id = uuidv4();
      const r = await pool.query(
        'INSERT INTO messages (id,channel_id,user_id,username,content,reactions) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
        [id,msg.channelId,client.userId,client.username,msg.content,'{}']
      );
      const m = r.rows[0];
      broadcast({type:'NEW_MESSAGE',message:{
        id:m.id,channelId:m.channel_id,userId:m.user_id,
        username:m.username,content:m.content,reactions:m.reactions,createdAt:m.created_at
      }});
    }

    if (msg.type==='REACTION') {
      const r = await pool.query('SELECT * FROM messages WHERE id=$1',[msg.messageId]);
      if (!r.rows[0]) return;
      const reactions = r.rows[0].reactions || {};
      if (!reactions[msg.emoji]) reactions[msg.emoji]=[];
      const idx = reactions[msg.emoji].indexOf(client.userId);
      if (idx===-1) reactions[msg.emoji].push(client.userId);
      else reactions[msg.emoji].splice(idx,1);
      if (reactions[msg.emoji].length===0) delete reactions[msg.emoji];
      await pool.query('UPDATE messages SET reactions=$1 WHERE id=$2',[JSON.stringify(reactions),msg.messageId]);
      broadcast({type:'REACTION_UPDATE',messageId:msg.messageId,reactions,channelId:r.rows[0].channel_id});
    }

    if (msg.type==='TYPING') {
      broadcast({type:'TYPING',channelId:msg.channelId,userId:client.userId,username:client.username},ws);
    }
  });

  ws.on('close', async () => {
    const client = clients.get(ws);
    if (client) {
      await pool.query('UPDATE users SET status=$1 WHERE id=$2',['offline',client.userId]);
      broadcast({type:'USER_STATUS',userId:client.userId,status:'offline'});
      clients.delete(ws);
    }
  });
});

// ── Start ─────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', async () => {
  await initDB();
  console.log(`✅  Chat server running → http://0.0.0.0:${PORT}`);
});
