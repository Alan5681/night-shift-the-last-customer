import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { Server } from 'socket.io';
import dotenv from 'dotenv';

dotenv.config();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required. Start PostgreSQL with docker compose or set DATABASE_URL.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: isProd && !process.env.DATABASE_URL.includes('localhost') ? { rejectUnauthorized: false } : false,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000
});

await pool.query(`
  CREATE TABLE IF NOT EXISTS player_profiles (
    player_id UUID PRIMARY KEY,
    display_name VARCHAR(24) NOT NULL DEFAULT 'Night Worker',
    cosmetics JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS campaign_saves (
    player_id UUID PRIMARY KEY REFERENCES player_profiles(player_id) ON DELETE CASCADE,
    completed_nights INTEGER NOT NULL DEFAULT 0,
    unlocked_maps JSONB NOT NULL DEFAULT '["store"]'::jsonb,
    achievements JSONB NOT NULL DEFAULT '[]'::jsonb,
    save_data JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
`);

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.ALLOWED_ORIGIN ? process.env.ALLOWED_ORIGIN.split(',').map(value => value.trim()).filter(Boolean) : false, credentials: true },
  pingInterval: 25_000,
  pingTimeout: 20_000,
  maxHttpBufferSize: 1e5
});
app.use(express.json({ limit: '64kb' }));
app.use(express.static(path.join(ROOT, 'dist'), { maxAge: isProd ? '1h' : 0 }));

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, service: 'night-shift', database: 'connected', multiplayer: true });
  } catch (error) {
    console.error('Health check database error:', error.message);
    res.status(503).json({ ok: false, database: 'disconnected' });
  }
});

app.get('/api/save/:playerId', async (req, res) => {
  if (!isUuid(req.params.playerId)) return res.status(400).json({ error: 'Invalid player id.' });
  try {
    const result = await pool.query(
      `SELECT p.player_id, p.display_name, p.cosmetics, s.completed_nights, s.unlocked_maps, s.achievements, s.save_data
       FROM player_profiles p LEFT JOIN campaign_saves s ON s.player_id = p.player_id WHERE p.player_id = $1`,
      [req.params.playerId]
    );
    if (!result.rowCount) return res.json({ exists: false });
    res.json({ exists: true, profile: result.rows[0] });
  } catch (error) {
    console.error('Load save failed:', error.message);
    res.status(500).json({ error: 'Could not load save.' });
  }
});

app.put('/api/save/:playerId', async (req, res) => {
  const playerId = req.params.playerId;
  if (!isUuid(playerId)) return res.status(400).json({ error: 'Invalid player id.' });
  const body = req.body || {};
  const displayName = cleanName(body.displayName || 'Night Worker');
  const completedNights = Math.max(0, Math.min(5, Number(body.completedNights) || 0));
  const cosmetics = safeObject(body.cosmetics);
  const unlockedMaps = safeStringArray(body.unlockedMaps, ['store'], ['store', 'supermarket', 'motel', 'facility']);
  const achievements = safeStringArray(body.achievements, [], null);
  const saveData = safeObject(body.saveData);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO player_profiles (player_id, display_name, cosmetics, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (player_id) DO UPDATE SET display_name = EXCLUDED.display_name, cosmetics = EXCLUDED.cosmetics, updated_at = NOW()`,
      [playerId, displayName, JSON.stringify(cosmetics)]
    );
    await client.query(
      `INSERT INTO campaign_saves (player_id, completed_nights, unlocked_maps, achievements, save_data, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (player_id) DO UPDATE SET completed_nights = GREATEST(campaign_saves.completed_nights, EXCLUDED.completed_nights),
         unlocked_maps = EXCLUDED.unlocked_maps, achievements = EXCLUDED.achievements, save_data = EXCLUDED.save_data, updated_at = NOW()`,
      [playerId, completedNights, JSON.stringify(unlockedMaps), JSON.stringify(achievements), JSON.stringify(saveData)]
    );
    await client.query('COMMIT');
    res.json({ ok: true, savedAt: new Date().toISOString() });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Save failed:', error.message);
    res.status(500).json({ error: 'Could not save progression.' });
  } finally {
    client.release();
  }
});

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(ROOT, 'dist', 'index.html'));
});

const lobbies = new Map();
const TASKS = new Set(['scan-1', 'scan-2', 'scan-3', 'restock-1', 'restock-2', 'clean-1', 'inspect-phone', 'check-cameras', 'lock-front-door']);
const MAPS = new Set(['store', 'supermarket', 'motel', 'facility']);

function isUuid(value) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value)); }
function cleanName(value) { return String(value).replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 24) || 'Night Worker'; }
function safeObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const encoded = JSON.stringify(value);
  if (encoded.length > 10_000) return {};
  return JSON.parse(encoded);
}
function safeStringArray(value, fallback, allowed) {
  if (!Array.isArray(value)) return fallback;
  return [...new Set(value.filter(v => typeof v === 'string' && (!allowed || allowed.includes(v))).slice(0, 100))];
}
function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = Array.from(randomBytes(6), b => chars[b % chars.length]).join('');
  } while (lobbies.has(code));
  return code;
}
function roomPublic(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    started: room.started,
    map: room.map,
    night: room.night,
    players: [...room.players.values()].map(p => ({ id: p.id, name: p.name, ready: p.ready, connected: p.connected, x: p.x, z: p.z, yaw: p.yaw, color: p.color, dead: p.dead }))
  };
}
function emitRoom(room) { io.to(room.code).emit('room:update', roomPublic(room)); }
function findRoomByPlayer(playerId) {
  for (const room of lobbies.values()) if (room.players.has(playerId)) return room;
  return null;
}
function addPlayer(socket, room, data) {
  const playerId = isUuid(data.playerId) ? data.playerId : randomUUID();
  const existing = room.players.get(playerId);
  if (!existing && room.players.size >= 4) throw new Error('This lobby is full.');
  if (existing?.socketId && existing.socketId !== socket.id) {
    const previous = io.sockets.sockets.get(existing.socketId);
    previous?.leave(room.code);
  }
  const player = existing || {
    id: playerId, name: cleanName(data.name || 'Night Worker'), ready: false,
    x: -1.8 + room.players.size * 1.2, z: 10, yaw: 0,
    color: ['#d8e1ec', '#c6a48a', '#9eaec6', '#a8b99a'][room.players.size],
    input: { forward: 0, strafe: 0 }, dead: false,
    connected: true, disconnectedAt: null, spectating: false
  };
  player.name = cleanName(data.name || player.name);
  player.socketId = socket.id;
  player.connected = true;
  player.disconnectedAt = null;
  room.players.set(playerId, player);
  socket.data.playerId = playerId;
  socket.data.roomCode = room.code;
  socket.join(room.code);
  emitRoom(room);
  return player;
}
function joinRoom(socket, code, data) {
  const room = lobbies.get(String(code || '').trim().toUpperCase());
  if (!room) throw new Error('Lobby code not found.');
  if (room.started && !room.players.has(data.playerId)) throw new Error('That shift has already started.');
  const player = addPlayer(socket, room, data);
  socket.emit('lobby:joined', { room: roomPublic(room), playerId: player.id });
  return room;
}

io.on('connection', socket => {
  socket.emit('server:hello', { version: '0.1.0', online: true });

  socket.on('lobby:create', (data = {}, ack = () => {}) => {
    try {
      const code = makeCode();
      const room = {
        code, hostId: null, players: new Map(), started: false,
        map: MAPS.has(data.map) ? data.map : 'store', night: Math.max(1, Math.min(5, Number(data.night) || 1)),
        completedTasks: new Set(), createdAt: Date.now(), startedAt: null,
        enemy: { active: false, x: 0, z: -9, targetId: null, mode: 'dormant' },
        shiftSeconds: 360, lastHorrorAt: 0, horrorSeed: Math.random()
      };
      lobbies.set(code, room);
      const player = addPlayer(socket, room, data);
      room.hostId = player.id;
      socket.emit('lobby:joined', { room: roomPublic(room), playerId: player.id });
      ack({ ok: true, room: roomPublic(room), playerId: player.id });
    } catch (error) { ack({ ok: false, error: error.message }); }
  });

  socket.on('lobby:join', (data = {}, ack = () => {}) => {
    try {
      const room = joinRoom(socket, data.code, data);
      ack({ ok: true, room: roomPublic(room), playerId: socket.data.playerId });
    } catch (error) { ack({ ok: false, error: error.message }); }
  });

  socket.on('lobby:quick-match', (data = {}, ack = () => {}) => {
    try {
      let room = [...lobbies.values()].find(r => !r.started && r.players.size < 4 && r.map === (MAPS.has(data.map) ? data.map : 'store'));
      if (!room) {
        const code = makeCode();
        room = { code, hostId: null, players: new Map(), started: false, map: 'store', night: 1,
          completedTasks: new Set(), createdAt: Date.now(), startedAt: null,
          enemy: { active: false, x: 0, z: -9, targetId: null, mode: 'dormant' }, shiftSeconds: 360, lastHorrorAt: 0, horrorSeed: Math.random() };
        lobbies.set(code, room);
      }
      const player = addPlayer(socket, room, data);
      if (!room.hostId) room.hostId = player.id;
      socket.emit('lobby:joined', { room: roomPublic(room), playerId: player.id });
      ack({ ok: true, room: roomPublic(room), playerId: player.id });
    } catch (error) { ack({ ok: false, error: error.message }); }
  });

  socket.on('lobby:resume', (data = {}, ack = () => {}) => {
    try {
      const room = findRoomByPlayer(data.playerId);
      if (!room || room.code !== String(data.code || '').toUpperCase()) throw new Error('Your previous lobby is no longer available.');
      const player = addPlayer(socket, room, data);
      socket.emit('lobby:joined', { room: roomPublic(room), playerId: player.id, resumed: true });
      socket.emit('game:snapshot', gameSnapshot(room));
      ack({ ok: true, room: roomPublic(room), playerId: player.id });
    } catch (error) { ack({ ok: false, error: error.message }); }
  });

  socket.on('lobby:leave', (ack = () => {}) => {
    const room = lobbies.get(socket.data.roomCode);
    if (!room) return ack({ ok: true });
    const playerId = socket.data.playerId;
    room.players.delete(playerId);
    socket.leave(room.code);
    if (room.hostId === playerId) room.hostId = room.players.keys().next().value || null;
    if (room.players.size === 0) lobbies.delete(room.code); else emitRoom(room);
    socket.data.roomCode = null;
    socket.data.playerId = null;
    ack({ ok: true });
  });

  socket.on('player:ready', (ready, ack = () => {}) => {
    const room = lobbies.get(socket.data.roomCode);
    const player = room?.players.get(socket.data.playerId);
    if (!room || !player || room.started) return ack({ ok: false, error: 'Lobby is not accepting ready changes.' });
    player.ready = Boolean(ready);
    emitRoom(room);
    ack({ ok: true });
  });

  socket.on('lobby:settings', (data = {}, ack = () => {}) => {
    const room = lobbies.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.data.playerId || room.started) return ack({ ok: false, error: 'Only the host can change lobby settings.' });
    if (MAPS.has(data.map)) room.map = data.map;
    if (Number.isInteger(data.night)) room.night = Math.max(1, Math.min(5, data.night));
    emitRoom(room);
    ack({ ok: true });
  });

  socket.on('game:start', (ack = () => {}) => {
    const room = lobbies.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.data.playerId) return ack({ ok: false, error: 'Only the host can start the shift.' });
    if (room.started) return ack({ ok: true });
    if ([...room.players.values()].some(p => p.connected && !p.ready)) return ack({ ok: false, error: 'Everyone must ready up first.' });
    room.started = true;
    room.startedAt = Date.now();
    room.completedTasks.clear();
    io.to(room.code).emit('game:started', gameSnapshot(room));
    emitRoom(room);
    ack({ ok: true });
  });

  socket.on('player:input', data => {
    const room = lobbies.get(socket.data.roomCode);
    const player = room?.players.get(socket.data.playerId);
    if (!room?.started || !player || player.dead || player.spectating) return;
    const legacyForward=Number(Boolean(data?.forward))-Number(Boolean(data?.back));
    const legacyStrafe=Number(Boolean(data?.right))-Number(Boolean(data?.left));
    const forward=typeof data?.forward === 'number' && Number.isFinite(data.forward) ? data.forward : legacyForward;
    const strafe=typeof data?.strafe === 'number' && Number.isFinite(data.strafe) ? data.strafe : legacyStrafe;
    player.input={forward:Math.max(-1,Math.min(1,forward)),strafe:Math.max(-1,Math.min(1,strafe))};
    player.yaw = Number.isFinite(data?.yaw) ? data.yaw : player.yaw;
  });

  socket.on('task:complete', (taskId, ack = () => {}) => {
    const room = lobbies.get(socket.data.roomCode);
    if (!room?.started || !TASKS.has(taskId)) return ack({ ok: false, error: 'Invalid task.' });
    if (room.completedTasks.has(taskId)) return ack({ ok: true, duplicate: true });
    room.completedTasks.add(taskId);
    io.to(room.code).emit('task:updated', { taskId, completed: [...room.completedTasks] });
    ack({ ok: true });
  });

  socket.on('player:down', (_data, ack = () => {}) => {
    const room = lobbies.get(socket.data.roomCode);
    const player = room?.players.get(socket.data.playerId);
    if (!room || !player) return ack({ ok: false });
    player.dead = true;
    emitRoom(room);
    ack({ ok: true });
  });

  socket.on('player:revive', (targetId, ack = () => {}) => {
    const room = lobbies.get(socket.data.roomCode);
    const player = room?.players.get(socket.data.playerId);
    const target = room?.players.get(targetId);
    if (!room || !player || !target || target.id === player.id || !target.dead) return ack({ ok: false, error: 'Cannot revive that player.' });
    const distance = Math.hypot(player.x - target.x, player.z - target.z);
    if (distance > 3) return ack({ ok: false, error: 'Move closer to your teammate.' });
    target.dead = false;
    io.to(room.code).emit('player:revived', { playerId: target.id });
    emitRoom(room);
    ack({ ok: true });
  });

  socket.on('chat:message', message => {
    const room = lobbies.get(socket.data.roomCode);
    const player = room?.players.get(socket.data.playerId);
    if (!room || !player) return;
    const text = String(message || '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 240);
    if (text) io.to(room.code).emit('chat:message', { playerId: player.id, name: player.name, text, at: Date.now() });
  });

  socket.on('disconnect', () => {
    const room = lobbies.get(socket.data.roomCode);
    const player = room?.players.get(socket.data.playerId);
    if (room && player) {
      player.connected = false;
      player.disconnectedAt = Date.now();
      player.input = { forward: false, back: false, left: false, right: false };
      emitRoom(room);
    }
  });
});

function gameSnapshot(room) {
  return { code: room.code, map: room.map, night: room.night, completedTasks: [...room.completedTasks],
    elapsed: room.startedAt ? Math.max(0, (Date.now() - room.startedAt) / 1000) : 0, enemy: room.enemy,
    players: [...room.players.values()].map(p => ({ id: p.id, name: p.name, x: p.x, z: p.z, yaw: p.yaw, color: p.color, dead: p.dead, connected: p.connected })) };
}

// 20 Hz authoritative movement and enemy simulation. Clients send input intent, not positions.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of lobbies) {
    for (const [id, player] of room.players) {
      if (!player.connected && player.disconnectedAt && now - player.disconnectedAt > 45_000) room.players.delete(id);
    }
    if (room.players.size === 0) { lobbies.delete(code); continue; }
    if (!room.started) continue;
    const dt = 0.05;
    for (const player of room.players.values()) {
      if (!player.connected || player.dead) continue;
      const forward=Number(player.input.forward)||0;
      const strafe=Number(player.input.strafe)||0;
      const length = Math.hypot(forward, strafe) || 1;
      const speed = 3.6 * dt;
      const f = forward / length, s = strafe / length;
      // Keep authoritative co-op movement aligned with the client's camera axes.
      const dx = (-Math.sin(player.yaw) * f + Math.cos(player.yaw) * s) * speed;
      const dz = (-Math.cos(player.yaw) * f - Math.sin(player.yaw) * s) * speed;
      // Collision volumes mirror the static store geometry. The same test is
      // used for players and the server-authoritative creature in co-op.
      const solidRects = [
        // Five merchandise shelving units.
        [-6.325, -4.075, -4.95, -1.45], [-1.125, 1.125, -4.95, -1.45],
        [4.075, 6.325, -4.95, -1.45], [-6.325, -4.075, 0.45, 3.95],
        [4.075, 6.325, 0.45, 3.95],
        // Checkout counter, phone desk, security desk and staff-only partition.
        [-3.7, 3.7, 7.675, 9.125], [-9.8, -7.6, 7.2, 8.4],
        [6.7, 9.3, 7.15, 8.45], [-8.92, -8.68, -12.05, -7.55]
      ];
      const blocked = (x, z, radius = 0.36) =>
        x < -12.05 || x > 12.05 || z < -12.05 || z > 12.05 ||
        solidRects.some(([x1, x2, z1, z2]) =>
          x > x1 - radius && x < x2 + radius && z > z1 - radius && z < z2 + radius);
      const nx = player.x + dx;
      const nz = player.z + dz;
      if (!blocked(nx, player.z)) player.x = nx;
      if (!blocked(player.x, nz)) player.z = nz;
    }

    const elapsed = room.startedAt ? (now - room.startedAt) / 1000 : 0;
    if (room.night >= 2 && elapsed > 75 && !room.enemy.active) {
      room.enemy.active = true;
      room.enemy.mode = 'searching';
      io.to(code).emit('horror:event', { kind: 'presence', message: 'Something moved between the aisles.' });
    }
    if (room.enemy.active) {
      const targets = [...room.players.values()].filter(p => p.connected && !p.dead);
      if (targets.length) {
        targets.sort((a, b) => Math.hypot(a.x - room.enemy.x, a.z - room.enemy.z) - Math.hypot(b.x - room.enemy.x, b.z - room.enemy.z));
        const target = targets[0];
        room.enemy.targetId = target.id;
        const dx = target.x - room.enemy.x, dz = target.z - room.enemy.z;
        const dist = Math.hypot(dx, dz) || 1;
        const speed = room.night >= 4 ? 1.35 : 0.82;
        if (dist > 1.35) {
          const enemyRadius = 0.48;
          const enemyX = room.enemy.x + dx / dist * speed * dt;
          const enemyZ = room.enemy.z + dz / dist * speed * dt;
          if (!blocked(enemyX, room.enemy.z, enemyRadius)) room.enemy.x = enemyX;
          if (!blocked(room.enemy.x, enemyZ, enemyRadius)) room.enemy.z = enemyZ;
          room.enemy.mode = dist < 6 ? 'hunting' : 'searching';
        } else {
          room.enemy.mode = 'attack';
          if (!target.dead && now - (room.enemy.lastAttack || 0) > 5_000) {
            room.enemy.lastAttack = now;
            io.to(target.socketId).emit('player:hit', { damage: 25, source: 'The Customer' });
          }
        }
      }
    }
    if (now - room.lastSnapshotAt > 50) {
      room.lastSnapshotAt = now;
      io.to(code).emit('game:snapshot', gameSnapshot(room));
    }
    if (elapsed >= room.shiftSeconds) {
      room.started = false;
      room.startedAt = null;
      room.enemy.active = false;
      io.to(code).emit('game:night-complete', { night: room.night, completedTasks: [...room.completedTasks] });
      emitRoom(room);
    }
  }
}, 50);

server.listen(PORT, '0.0.0.0', () => console.log(`NIGHT SHIFT server listening on ${PORT}`));
process.on('SIGTERM', async () => { await pool.end(); server.close(() => process.exit(0)); });
