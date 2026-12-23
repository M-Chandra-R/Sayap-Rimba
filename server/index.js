// Game server: serves the built client and runs battle royale rooms over WebSocket (/ws).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Heightfield } from '../src/heightfield.js';
import { TICK_HZ, EVENT_KINDS } from '../src/shared/rules.js';
import { Room } from './room.js';
import { Leaderboard } from './leaderboard.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 7777;
const DIST = path.resolve(process.env.STATIC_DIR || path.join(ROOT, 'dist'));
const DATA = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const ASSETS = fs.existsSync(path.join(DIST, 'assets', 'world.json')) ? path.join(DIST, 'assets') : path.join(ROOT, 'public', 'assets');

// the server needs the terrain for loot placement, spawns and bullet/terrain checks
const world = JSON.parse(fs.readFileSync(path.join(ASSETS, 'world.json'), 'utf8'));
const hbuf = fs.readFileSync(path.join(ASSETS, 'terrain_height.bin'));
const hf = new Heightfield(hbuf.buffer.slice(hbuf.byteOffset, hbuf.byteOffset + hbuf.byteLength), world);
const board = new Leaderboard(DATA);

// ---------------------------------------------------------------- static files
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.glb': 'model/gltf-binary', '.bin': 'application/octet-stream', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, players: clients.size }));
    return;
  }
  let file = path.resolve(DIST, `.${decodeURIComponent(url.pathname)}`);
  if (!file.startsWith(DIST)) {
    res.writeHead(403).end();
    return;
  }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  if (!fs.existsSync(file)) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Client belum di-build: jalankan "npm run build".');
    return;
  }
  const ext = path.extname(file);
  // hashed bundles can be cached forever; everything else is revalidated
  const immutable = /[\\/]assets[\\/].+-[\w-]{8}\.(js|css)$/.test(file);
  res.writeHead(200, {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  fs.createReadStream(file).pipe(res);
});

// ---------------------------------------------------------------- lobby + rooms
const clients = new Map();
const rooms = new Map();
let nextClient = 1;
let nextRoom = 1;

function createRoom(name, persistent = false, events = EVENT_KINDS) {
  const id = `r${nextRoom++}`;
  const room = new Room({ id, name, hf, world, board, persistent, events });
  rooms.set(id, room);
  return room;
}
// the always-on servers roll every quick event
createRoom('Hutan Utama', true);
createRoom('Lembah Air Terjun', true);

const cleanName = (s, max) => String(s ?? '').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, max);

function lobbyState() {
  return { t: 'rooms', rooms: [...rooms.values()].map((r) => r.summary()), board: board.top(10), online: clients.size };
}

function leaveRoom(c) {
  const room = c.room;
  if (!room) return;
  room.remove(c);
  if (!room.persistent && room.players.size === 0) rooms.delete(room.id);
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });

wss.on('connection', (ws, req) => {
  const c = {
    id: nextClient++, ws, room: null, name: null, baseName: null,
    // behind the nginx container the real address comes in X-Forwarded-For
    ip: String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket.remoteAddress,
    sendRaw: (s) => ws.readyState === 1 && ws.send(s),
    send: (o) => ws.readyState === 1 && ws.send(JSON.stringify(o)),
  };
  clients.set(c.id, c);

  ws.on('message', (data) => {
    let m;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'hello') {
      const name = cleanName(m.name, 16);
      if (name.length < 2) return c.send({ t: 'error', msg: 'Username minimal 2 huruf.' });
      c.baseName = c.name = name;
      c.send({ t: 'welcome', id: c.id, name });
      c.send(lobbyState());
      console.log(`+ ${name} (${c.ip})`);
      return;
    }
    if (!c.baseName) return;
    if (m.t === 'rooms') return c.send(lobbyState());
    if (m.t === 'create') {
      const name = cleanName(m.name, 24) || `Sarang ${c.baseName}`;
      if (rooms.size >= 20) return c.send({ t: 'error', msg: 'Terlalu banyak server aktif.' });
      // the creator picks which quick events may happen; anything unknown is dropped
      const events = Array.isArray(m.events) ? EVENT_KINDS.filter((k) => m.events.includes(k)) : EVENT_KINDS;
      leaveRoom(c);
      createRoom(name, false, events).add(c);
      return;
    }
    if (m.t === 'join') {
      const room = rooms.get(m.id);
      if (!room) return c.send({ t: 'error', msg: 'Server tidak ditemukan.' });
      if (room.full) return c.send({ t: 'error', msg: 'Server penuh.' });
      if (c.room === room) return;
      leaveRoom(c);
      room.add(c);
      return;
    }
    if (m.t === 'leave') {
      leaveRoom(c);
      c.send(lobbyState());
      return;
    }
    c.room?.handle(c, m);
  });

  ws.on('close', () => {
    leaveRoom(c);
    clients.delete(c.id);
    if (c.baseName) console.log(`- ${c.baseName}`);
  });
});

// ---------------------------------------------------------------- loops
let last = performance.now();
setInterval(() => {
  const t = performance.now();
  const dt = Math.min(0.2, (t - last) / 1000);
  last = t;
  for (const room of rooms.values()) room.tick(dt);
}, 1000 / TICK_HZ);

// players still in the lobby get a fresh server list every second
setInterval(() => {
  const s = JSON.stringify(lobbyState());
  for (const c of clients.values()) if (c.baseName && !c.room) c.sendRaw(s);
}, 1000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Sayap Rimba server: http://0.0.0.0:${PORT}  (static: ${DIST}, data: ${DATA})`);
});
