// Simulates N players at tables of ~7 playing random moves.
// Usage: URL=http://localhost:3000 ADMIN_KEY=changeme BOTS=70 SECONDS=60 npm run loadtest
// WARNING: this starts and ends a round and adds bot players. Reset the event afterwards.
import { io, type Socket } from 'socket.io-client';
import type { AdminState, PublicState, TableView } from '../shared/types';

const URL = process.env.URL ?? 'http://localhost:3000';
const ADMIN_KEY = process.env.ADMIN_KEY ?? 'changeme';
const BOTS = Number(process.env.BOTS ?? 70);
const SECONDS = Number(process.env.SECONDS ?? 60);
const TABLE_SIZE = 7;

const latencies: number[] = [];
let errors = 0;
let actions = 0;
let disconnects = 0;
let stopping = false;

function call(s: Socket, event: string, ...args: unknown[]): Promise<any> {
  const t0 = performance.now();
  return new Promise((resolve, reject) => {
    s.timeout(10_000).emit(event, ...args, (err: Error | null, res: any) => {
      latencies.push(performance.now() - t0);
      if (err) return reject(err);
      if (!res.ok) return reject(new Error(res.error));
      resolve(res.data);
    });
  });
}

const connect = () =>
  new Promise<{ s: Socket; pub: PublicState }>((resolve, reject) => {
    const s = io(URL, { transports: ['websocket'] });
    const onPublic = (pub: PublicState) => {
      s.off('connect_error', onError);
      resolve({ s, pub });
    };
    const onError = (err: Error) => {
      s.off('public', onPublic);
      s.close();
      reject(err);
    };
    s.once('public', onPublic);
    s.once('connect_error', onError);
    s.on('disconnect', (reason) => {
      if (!stopping) {
        disconnects++;
        console.error('disconnect:', reason);
      }
    });
  });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const actorOf = (h: NonNullable<TableView['hand']>) =>
  h.pending?.playerId ?? (h.throwing || h.dealing ? null : h.players[h.turn]?.id ?? null);

async function main() {
  const { s: admin, pub: adminPub } = await connect();
  console.log(
    `Connected to ${URL} (players=${adminPub.playerCount} online=${adminPub.onlineCount} tables=${adminPub.tableCount} round=${adminPub.round ? `#${adminPub.round.id} ${adminPub.round.status}` : 'none'} roundMinutes=${adminPub.settings.roundMinutes}m turnSeconds=${adminPub.settings.turnSeconds}s)`,
  );
  if (adminPub.onlineCount > 0 && !process.env.FORCE) {
    console.error(`Refusing to run: ${adminPub.onlineCount} player(s) currently online. Set FORCE=1 to override.`);
    stopping = true;
    admin.close();
    process.exit(1);
  }
  if (adminPub.round && (adminPub.round.status === 'paused' || adminPub.round.status === 'ending')) {
    console.error(`Refusing to run: round #${adminPub.round.id} is currently ${adminPub.round.status}.`);
    stopping = true;
    admin.close();
    process.exit(1);
  }

  let latestAdmin: AdminState | null = null;
  admin.on('admin', (a: AdminState) => { latestAdmin = a; });
  await call(admin, 'admin:auth', ADMIN_KEY);
  const depts = adminPub.settings.departments;
  try { await call(admin, 'admin:startRound', false); } catch (e) { console.log('startRound:', (e as Error).message); }

  const tJoin0 = performance.now();
  const stamp = Date.now().toString(36).slice(-4);
  const bots = await Promise.all(Array.from({ length: BOTS }, async (_, i) => {
    const { s } = await connect();
    const { id } = await call(s, 'join', `Bot ${stamp}-${i}`, depts[i % depts.length]);
    return { s, id };
  }));
  console.log(`${BOTS} bots joined in ${Math.round(performance.now() - tJoin0)}ms`);

  const seenEndedHands = new Set<string>();
  let handsEnded = 0;

  for (const b of bots) {
    let pending = false;
    let latest: TableView | null = null;
    let actedOn: TableView | null = null;

    async function maybeAct() {
      if (stopping || pending) return;
      const snap = latest;
      const h = snap?.hand;
      if (!h || h.ended) return;
      if (actorOf(h) !== b.id) return;

      pending = true;
      actedOn = snap;
      try {
        await sleep(200 + Math.random() * 1200);
        const curSnap = latest;
        const cur = curSnap?.hand;
        if (stopping || !cur || cur.ended) return;
        if (actorOf(cur) !== b.id) return;
        const me = cur.players.find((p) => p.id === b.id);
        if (!me) return;

        actedOn = curSnap;
        if (cur.pending?.playerId === b.id) {
          const target = cur.players.find((p) => p.id !== b.id && p.status === 'active') ?? me;
          await call(b.s, 'game:target', target.id);
        } else if (me.cards.some((c) => c.kind === 'number') && Math.random() < 0.35) {
          await call(b.s, 'game:bank');
        } else {
          await call(b.s, 'game:flip');
        }
        actions++;
      } catch (e) {
        const msg = (e as Error).message;
        // A stale view can race with the server; that's expected occasionally.
        if (!/turn|over|snowball|frostbite|play on|deal|No hand in progress|not at a table|out of this hand|still in the hand/.test(msg)) {
          errors++;
          console.error(msg);
        }
      } finally {
        pending = false;
        if (!stopping && latest && latest !== actedOn) void maybeAct();
      }
    }

    b.s.on('table', (t: TableView | null) => {
      latest = t;
      if (t?.hand?.ended) {
        const key = `${t.id}:${t.handNo}`;
        if (!seenEndedHands.has(key)) {
          seenEndedHands.add(key);
          handsEnded++;
        }
      }
      void maybeAct();
    });
  }

  const tDeal0 = performance.now();
  let tablesDealt = 0;
  for (let i = 0; i < bots.length; i += TABLE_SIZE) {
    const group = bots.slice(i, i + TABLE_SIZE);
    if (group.length < 2) break;
    const code = await call(group[0].s, 'table:create');
    for (const b of group.slice(1)) await call(b.s, 'table:join', code);
    await call(group[0].s, 'table:deal');
    tablesDealt++;
  }
  console.log(`${tablesDealt} tables dealt in ${Math.round(performance.now() - tDeal0)}ms`);

  await sleep(SECONDS * 1000);
  try { await call(admin, 'admin:endRound'); } catch { /* already ended */ }
  await sleep(3000);
  latencies.sort((a, b) => a - b);
  const pct = (p: number) => latencies[Math.floor(latencies.length * p)]?.toFixed(1) ?? '0.0';
  console.log(
    `actions=${actions} handsEnded=${handsEnded} unexpectedErrors=${errors} disconnects=${disconnects} acks=${latencies.length} p50=${pct(0.5)}ms p95=${pct(0.95)}ms p99=${pct(0.99)}ms max=${latencies.at(-1)?.toFixed(1) ?? '0.0'}ms`,
  );
  const adminState = latestAdmin as AdminState | null;
  if (adminState) {
    console.log(
      `serverState: players=${adminState.players.length} tables=${adminState.tables.length} results=${adminState.resultCount}`,
    );
  }
  stopping = true;
  bots.forEach((b) => b.s.close());
  admin.close();
  process.exit(errors || disconnects ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
