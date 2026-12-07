import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server, type Socket } from 'socket.io';
import type { Ack, Settings } from '../shared/types.js';
import { applySecurityHeaders, clientIp, RateLimiter, requireStrongAdminKey, verifySecret } from './security.js';
import { Game, GameError, type Store } from './state.js';

const IS_PROD = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT ?? 3000);
const DATA_DIR = process.env.DATA_DIR ?? path.resolve('data');
const MAX_CONNECTIONS = Number(process.env.MAX_CONNECTIONS ?? 500);
let ADMIN_KEY: string;
try {
  ADMIN_KEY = requireStrongAdminKey(process.env.ADMIN_KEY, IS_PROD);
} catch (e) {
  console.error('[fatal]', e instanceof Error ? e.message : e);
  process.exit(1);
}
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const root = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(root, '../dist');

if (ADMIN_KEY === 'changeme') console.warn('[warn] ADMIN_KEY is not set; using "changeme".');

// ---------- persistence ----------

function load(): Store | undefined {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as Store;
  } catch {
    return undefined;
  }
}

function save(game: Game) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(game.s), { mode: 0o600 });
  fs.renameSync(tmp, STATE_FILE);
}

const stored = load();
const game = new Game(stored);
if (!stored) {
  const seed: Partial<Settings> = {};
  if (process.env.EVENT_TITLE?.trim()) seed.eventTitle = process.env.EVENT_TITLE;
  if (process.env.DEFAULT_HOUSES?.trim()) {
    const houses = process.env.DEFAULT_HOUSES.split(',').map((s) => s.trim()).filter(Boolean);
    if (houses.length) seed.departments = houses;
  }
  if (Object.keys(seed).length) game.updateSettings(seed);
}
console.log(`Loaded ${Object.keys(game.s.players).length} players, ${game.s.rounds.length} rounds.`);

// ---------- http ----------

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  applySecurityHeaders(res);
  next();
});
app.get('/healthz', (_req, res) => res.send('ok'));
app.use(express.static(DIST, { index: false, maxAge: '1h' }));
app.get('*', (_req, res) => res.sendFile(path.join(DIST, 'index.html')));
const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 10_000,
  pingTimeout: 8_000,
  maxHttpBufferSize: 16 * 1024,
});
io.use((_socket, next) => {
  if (io.of('/').sockets.size >= MAX_CONNECTIONS) return next(new Error('Server is busy.'));
  next();
});

// ---------- sockets ----------

const connections = new Map<string, number>();
const tableRoomOf = new Map<string, string | null>();
const adminFailByIp = new RateLimiter(5, 5 * 60_000);
const adminFailBySocket = new RateLimiter(5, 5 * 60_000);
const joinByIp = new RateLimiter(120, 60_000);
const tableJoinBySocket = new RateLimiter(10, 60_000);
const eventBySocket = new RateLimiter(60, 10_000);

function wrap<A extends unknown[]>(socket: Socket, fn: (...args: A) => unknown) {
  return (...args: [...A, Ack]) => {
    const ack = typeof args.at(-1) === 'function' ? (args.pop() as Ack) : () => {};
    try {
      if (!eventBySocket.take(socket.id)) throw new GameError('Slow down a bit and try again.');
      const data = fn(...(args as unknown as A));
      ack({ ok: true, data });
    } catch (e) {
      if (!(e instanceof GameError)) console.error(e);
      ack({ ok: false, error: e instanceof GameError ? e.message : 'Something went wrong.' });
    }
  };
}

function bindPlayer(socket: Socket, pid: string) {
  socket.data.pid = pid;
  socket.join(`p:${pid}`);
  connections.set(pid, (connections.get(pid) ?? 0) + 1);
  game.setConnected(pid, true);
  game.dirty.players.add(pid); // sends me + table on next flush
  tableRoomOf.delete(pid);
}

function requirePid(socket: Socket): string {
  const pid = socket.data.pid as string | undefined;
  if (!pid || !game.hasPlayer(pid)) throw new GameError('Please join first.');
  return pid;
}

function requireAdmin(socket: Socket) {
  if (!socket.data.admin) throw new GameError('Not authorized.');
}

game.onPlayerRemoved = (pid) => {
  io.to(`p:${pid}`).emit('removed');
  io.in(`p:${pid}`).disconnectSockets(true);
  connections.delete(pid);
  tableRoomOf.delete(pid);
};

io.on('connection', (socket) => {
  const ip = clientIp(socket.handshake.headers, socket.handshake.address, IS_PROD || process.env.TRUST_PROXY === '1');
  const pid = game.playerIdByToken(socket.handshake.auth?.playerToken);
  if (pid) bindPlayer(socket, pid);
  socket.emit('public', game.publicState());
  if (!socket.data.pid) socket.emit('me', null);

  socket.on('join', wrap(socket, (name: string, dept: string) => {
    if (!joinByIp.take(ip)) throw new GameError('Too many join attempts. Try again shortly.');
    if (socket.data.pid && game.hasPlayer(socket.data.pid)) throw new GameError('Already joined.');
    const p = game.join(name, dept);
    bindPlayer(socket, p.id);
    return { id: p.id, token: p.token };
  }));

  socket.on('table:create', wrap(socket, () => game.createTable(requirePid(socket)).code));
  socket.on('table:join', wrap(socket, (code: string) => {
    if (!tableJoinBySocket.take(socket.id)) throw new GameError('Too many table code attempts. Wait a moment.');
    return game.joinTable(requirePid(socket), code).code;
  }));
  socket.on('table:leave', wrap(socket, () => game.leaveTable(requirePid(socket))));
  socket.on('table:kick', wrap(socket, (target: string) => game.kickFromTable(requirePid(socket), target)));
  socket.on('table:deal', wrap(socket, () => game.deal(requirePid(socket))));
  socket.on('game:flip', wrap(socket, () => game.act(requirePid(socket), 'flip')));
  socket.on('game:bank', wrap(socket, () => game.act(requirePid(socket), 'bank')));
  socket.on('game:target', wrap(socket, (target: string) => game.act(requirePid(socket), 'target', target)));

  // admin
  socket.on('admin:auth', wrap(socket, (key: string) => {
    if (adminFailByIp.isLimited(ip) || adminFailBySocket.isLimited(socket.id)) {
      throw new GameError('Too many failed admin login attempts. Try again later.');
    }
    if (!verifySecret(key, ADMIN_KEY)) {
      adminFailByIp.take(ip);
      adminFailBySocket.take(socket.id);
      throw new GameError('Wrong admin key.');
    }
    adminFailBySocket.reset(socket.id);
    socket.data.admin = true;
    socket.join('admin');
    socket.emit('admin', game.adminState());
  }));
  const admin = <A extends unknown[]>(event: string, fn: (...args: A) => unknown) =>
    socket.on(event, wrap(socket, (...args: A) => {
      requireAdmin(socket);
      const out = fn(...args);
      save(game);
      return out;
    }));
  admin('admin:settings', (patch: Partial<Settings>) => game.updateSettings(patch));
  admin('admin:startRound', (final: boolean) => game.startRound(!!final));
  admin('admin:endRound', () => game.endRound());
  admin('admin:pause', () => game.pause());
  admin('admin:resume', () => game.resume());
  admin('admin:reveal', () => game.revealScores());
  admin('admin:removePlayer', (id: string) => game.adminRemovePlayer(id));
  admin('admin:renamePlayer', (id: string, name: string, dept?: string) => game.adminRenamePlayer(id, name, dept));
  admin('admin:removeTable', (id: string) => game.adminRemoveTable(id));
  admin('admin:reset', () => game.reset());
  admin('admin:resetSettings', () => game.resetSettings());

  socket.on('disconnect', () => {
    adminFailBySocket.reset(socket.id);
    tableJoinBySocket.reset(socket.id);
    eventBySocket.reset(socket.id);
    const id = socket.data.pid as string | undefined;
    if (!id) return;
    const n = (connections.get(id) ?? 1) - 1;
    if (n <= 0) {
      connections.delete(id);
      game.setConnected(id, false);
    } else connections.set(id, n);
  });
});

// ---------- flush loop: push changes to clients ----------

let lastPublic = 0;
let lastAdmin = 0;
let lastSave = Date.now();

function flush() {
  game.tick();
  const now = Date.now();
  const d = game.dirty;

  // Players whose seat changed: move their sockets between table rooms, send "me".
  for (const pid of d.players) {
    const me = game.meView(pid);
    if (!me) continue;
    const prev = tableRoomOf.get(pid);
    const next = me.tableId ? `t:${me.tableId}` : null;
    if (prev !== next) {
      if (prev) io.in(`p:${pid}`).socketsLeave(prev);
      if (next) io.in(`p:${pid}`).socketsJoin(next);
      tableRoomOf.set(pid, next);
      io.to(`p:${pid}`).emit('table', me.tableId ? game.tableView(me.tableId) : null);
    }
    io.to(`p:${pid}`).emit('me', me);
  }
  d.players.clear();

  for (const tid of d.tables) io.to(`t:${tid}`).emit('table', game.tableView(tid));
  d.tables.clear();

  if (d.public && (d.urgent || now - lastPublic >= 1000)) {
    io.emit('public', game.publicState());
    d.public = d.urgent = false;
    lastPublic = now;
  }
  if (d.admin && now - lastAdmin >= 1000) {
    io.to('admin').emit('admin', game.adminState());
    d.admin = false;
    lastAdmin = now;
  }
  if (d.persist && now - lastSave >= 3000) {
    try {
      save(game);
    } catch (e) {
      console.error('Save failed', e);
    }
    d.persist = false;
    lastSave = now;
  }
}
setInterval(flush, 100);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    try {
      save(game);
    } finally {
      process.exit(0);
    }
  });
}

server.listen(PORT, () => console.log(`Jingle Jackpot listening on http://localhost:${PORT}`));
