// The single in-memory game store plus all the rules about players, tables and rounds.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type {
  AdminState, HandResult, HandState, HandView, Me, PublicState, Round, RoundSummary, Settings, TableView,
} from '../shared/types.js';
import {
  actorId, autoAct, autoFlipping, bank, collectCards, continueDeal, continueThrow, flip, forfeit, newHand, playOn,
  scoreOf, startDeal,
  type ActionResult,
} from './game/engine.js';
import { buildLeaderboards, playerRoundSummary } from './leaderboard.js';
import {
  FINAL_FX_MS, FLIGHT_STEP_MS, FULLY_LOADED_CELEBRATION_MS, SUMMARY_COUNTDOWN_MS, summaryRevealMs, summaryTotalMs,
} from '../shared/summary.js';

export const MAX_SEATS = 8;
export const MIN_PLAYERS = 2;
const DISCONNECTED_TURN_MS = 2000;
/** Pause between the cards a snowball's target flips, so everyone sees each one land. */
export const SNOWBALL_FLIP_MS = 1300;
/** Pause between the cards of the opening deal. */
export const DEAL_CARD_MS = 700;
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
/** Drumroll between the host pressing "Reveal scores" and the leaderboards updating. */
export const REVEAL_COUNTDOWN_MS = 3000;

export class GameError extends Error {}

/** Strip control, zero-width, and bidi override characters, then collapse whitespace. */
export function sanitizeText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
    .trim()
    .replace(/\s+/g, ' ');
}

export interface Player {
  id: string;
  /** Secret reconnect token; kept server-side and never included in client views. */
  token: string;
  name: string;
  dept: string;
  connected: boolean;
  tableId: string | null;
}

export interface Table {
  id: string;
  code: string;
  leaderId: string;
  seats: string[];
  status: 'waiting' | 'playing';
  hand: HandState | null;
  handNo: number;
  roundId: number;
  isChampions: boolean;
  closing: boolean;
  turnDeadline: number | null;
  nextHandAt: number | null;
  /** While a snowball is in flight or the opening deal is running: when the next card is flipped. */
  nextThrowAt?: number | null;
  /** Last hand event already accounted for when timing automatic cards. */
  timedSeq?: number;
  /** When the between-hands scoreboard starts (the hand end, plus any celebration). */
  handEndedAt?: number | null;
}

export interface Store {
  settings: Settings;
  players: Record<string, Player>;
  tables: Record<string, Table>;
  results: HandResult[];
  rounds: Round[];
}

export const DEFAULT_SETTINGS: Settings = {
  eventTitle: 'Jingle Jackpot',
  departments: ['Candy Canes', 'Gingerbread', 'Nutcrackers', 'Reindeer', 'Snowflakes', 'Tinsel'],
  roundMinutes: 15,
  scoringMode: 'hybrid',
  finalTableSize: 8,
  turnSeconds: 20,
  buzzer: 'finish',
  minHandsForAverage: 3,
  placementPoints: [10, 7, 5, 4, 3, 2, 1, 0],
  hybridBonus: [10, 5, 3],
  cardColors: 'mixed',
};

export function emptyStore(settings: Settings = DEFAULT_SETTINGS): Store {
  return { settings: structuredClone(settings), players: {}, tables: {}, results: [], rounds: [] };
}

export interface Dirty {
  public: boolean;
  admin: boolean;
  persist: boolean;
  /** Send public state right away instead of waiting out the usual throttle (the reveal moment). */
  urgent: boolean;
  tables: Set<string>;
  players: Set<string>;
}

export class Game {
  s: Store;
  dirty: Dirty = { public: true, admin: true, persist: false, urgent: false, tables: new Set(), players: new Set() };
  /** Raw points per `${roundId}|${playerId}` for quick table views. */
  private roundPoints = new Map<string, number>();
  /** Maps secret reconnect token -> player id. */
  private tokenIndex = new Map<string, string>();
  /** Called when a player is removed by the admin or a reset. */
  onPlayerRemoved: (pid: string) => void = () => {};
  rng: () => number = () => randomInt(0, 0x100000000) / 0x100000000;
  maxPlayers = Number(process.env.MAX_PLAYERS ?? 500);
  maxTables = Number(process.env.MAX_TABLES ?? 100);

  constructor(store: Store = emptyStore(), public now: () => number = Date.now) {
    this.s = store;
    this.s.settings = { ...DEFAULT_SETTINGS, ...store.settings };
    for (const p of Object.values(this.s.players)) {
      p.connected = false;
      if (!p.token) p.token = randomBytes(32).toString('hex');
      this.tokenIndex.set(p.token, p.id);
    }
    for (const r of this.s.results) this.addRoundPoints(r);
    // Rounds saved before scores had to be revealed were always public.
    for (const r of this.s.rounds) r.revealed ??= true;
    // Saves from before frostbite stored the pending snowball thrower as `pendingSnowball`.
    for (const t of Object.values(this.s.tables)) {
      const h = t.hand as (HandState & { pendingSnowball?: string | null }) | null;
      if (h && h.pending === undefined) {
        h.pending = h.pendingSnowball ? { playerId: h.pendingSnowball, card: 'snowball' } : null;
        delete h.pendingSnowball;
      }
    }
  }

  // ---------- helpers ----------

  private getPlayer(pid: string): Player | undefined {
    return typeof pid === 'string' && Object.hasOwn(this.s.players, pid) ? this.s.players[pid] : undefined;
  }

  private getTable(tid: string): Table | undefined {
    return typeof tid === 'string' && Object.hasOwn(this.s.tables, tid) ? this.s.tables[tid] : undefined;
  }

  hasPlayer(pid: string): boolean {
    return !!this.getPlayer(pid);
  }

  playerIdByToken(token: unknown): string | null {
    if (typeof token !== 'string' || token.length < 16 || token.length > 128) return null;
    const pid = this.tokenIndex.get(token);
    return pid && this.getPlayer(pid) ? pid : null;
  }

  private touchPublic() { this.dirty.public = this.dirty.admin = this.dirty.persist = true; }
  private touchTable(t: Table) { this.dirty.tables.add(t.id); this.dirty.admin = this.dirty.persist = true; }
  private touchPlayer(pid: string) { this.dirty.players.add(pid); this.dirty.admin = this.dirty.persist = true; }

  /** Re-send "me" (with its round summary) to everyone who scored in the latest round, once it's over. */
  private touchSummaries() {
    const r = this.s.rounds.at(-1);
    if (!r) return;
    const ids = new Set(this.s.results.filter((x) => x.roundId === r.id).map((x) => x.playerId));
    for (const pid of ids) if (this.getPlayer(pid)) this.touchPlayer(pid);
  }

  private addRoundPoints(r: HandResult) {
    const k = `${r.roundId}|${r.playerId}`;
    this.roundPoints.set(k, (this.roundPoints.get(k) ?? 0) + r.points);
  }

  player(pid: string): Player {
    const p = this.getPlayer(pid);
    if (!p) throw new GameError('Player not found. Please rejoin.');
    return p;
  }

  /** The round that is not yet ended, if any. */
  currentRound(): Round | null {
    const r = this.s.rounds.at(-1);
    return r && r.status !== 'ended' ? r : null;
  }

  private tableOf(pid: string): Table {
    const p = this.player(pid);
    const t = p.tableId ? this.getTable(p.tableId) : undefined;
    if (!t) throw new GameError("You're not at a table.");
    return t;
  }

  private newCode(): string {
    const used = new Set(Object.values(this.s.tables).map((t) => t.code));
    for (let attempt = 0; attempt < 1000; attempt++) {
      let code = '';
      for (let i = 0; i < 4; i++) code += CODE_LETTERS[Math.floor(this.rng() * CODE_LETTERS.length)];
      if (!used.has(code)) return code;
    }
    throw new GameError('Could not allocate a table code.');
  }

  // ---------- players ----------

  join(nameRaw: string, dept: string): Player {
    if (Object.keys(this.s.players).length >= this.maxPlayers) throw new GameError('This event is full.');
    const name = sanitizeText(nameRaw);
    if (name.length < 1 || name.length > 24) throw new GameError('Please enter a name (up to 24 characters).');
    if (typeof dept !== 'string' || !this.s.settings.departments.includes(dept)) throw new GameError('Please pick your house.');
    const lower = name.toLowerCase();
    if (Object.values(this.s.players).some((p) => p.name.toLowerCase() === lower)) {
      throw new GameError('That name is taken. Try adding your last initial.');
    }
    const p: Player = {
      id: randomUUID(), token: randomBytes(32).toString('hex'), name, dept, connected: true, tableId: null,
    };
    this.s.players[p.id] = p;
    this.tokenIndex.set(p.token, p.id);
    this.touchPublic();
    this.touchPlayer(p.id);
    return p;
  }

  setConnected(pid: string, connected: boolean) {
    const p = this.getPlayer(pid);
    if (!p || p.connected === connected) return;
    p.connected = connected;
    this.dirty.public = this.dirty.admin = true;
    const t = p.tableId ? this.getTable(p.tableId) : undefined;
    if (t) {
      this.touchTable(t);
      // Speed up the turn of a player who just dropped.
      if (!connected && t.hand && actorId(t.hand) === pid && t.turnDeadline) {
        t.turnDeadline = Math.min(t.turnDeadline, this.now() + DISCONNECTED_TURN_MS);
      }
    }
  }

  // ---------- tables ----------

  private requireOpenRound(): Round {
    const r = this.currentRound();
    if (!r || r.status === 'ending') throw new GameError('Tables open when the host starts a round.');
    return r;
  }

  createTable(pid: string): Table {
    const round = this.requireOpenRound();
    const p = this.player(pid);
    if (p.tableId) throw new GameError("You're already at a table.");
    if (Object.keys(this.s.tables).length >= this.maxTables) throw new GameError('Too many open tables right now.');
    const t: Table = {
      id: randomUUID(), code: this.newCode(), leaderId: pid, seats: [pid], status: 'waiting', hand: null,
      handNo: 0, roundId: round.id, isChampions: false, closing: false, turnDeadline: null, nextHandAt: null,
    };
    this.s.tables[t.id] = t;
    p.tableId = t.id;
    this.touchTable(t);
    this.touchPlayer(pid);
    this.touchPublic();
    return t;
  }

  joinTable(pid: string, codeRaw: string): Table {
    this.requireOpenRound();
    const p = this.player(pid);
    if (p.tableId) throw new GameError("You're already at a table.");
    if (typeof codeRaw !== 'string') throw new GameError('No table with that code. Check with your table leader.');
    const code = codeRaw.trim().toUpperCase();
    const t = Object.values(this.s.tables).find((x) => x.code === code);
    if (!t || t.closing) throw new GameError('No table with that code. Check with your table leader.');
    if (t.isChampions) throw new GameError('The Champions Table is invite-only.');
    if (t.seats.length >= MAX_SEATS) throw new GameError(`That table is full (${MAX_SEATS} players max).`);
    t.seats.push(pid);
    p.tableId = t.id;
    this.touchTable(t);
    this.touchPlayer(pid);
    return t;
  }

  leaveTable(pid: string) {
    const t = this.tableOf(pid);
    if (t.isChampions && this.currentRound()) throw new GameError('Champions stay at the Champions Table!');
    this.removeFromTable(pid);
  }

  kickFromTable(leaderId: string, targetId: string) {
    const t = this.tableOf(leaderId);
    if (t.leaderId !== leaderId) throw new GameError('Only the table leader can remove players.');
    if (t.isChampions) throw new GameError('Players cannot be removed from the Champions Table.');
    if (t.status !== 'waiting') throw new GameError('Players can only be removed before the hand is dealt.');
    if (typeof targetId !== 'string' || targetId === leaderId || !t.seats.includes(targetId)) {
      throw new GameError('That player is not at your table.');
    }
    this.removeFromTable(targetId);
  }

  private removeFromTable(pid: string) {
    const p = this.player(pid);
    const t = p.tableId ? this.getTable(p.tableId) : undefined;
    p.tableId = null;
    this.touchPlayer(pid);
    if (!t) return;
    t.seats = t.seats.filter((id) => id !== pid);
    if (t.seats.length === 0) {
      this.deleteTable(t);
      return;
    }
    if (t.leaderId === pid) t.leaderId = t.seats[0];
    if (t.hand && !t.hand.ended) {
      forfeit(t.hand, pid);
      this.afterAction(t);
    }
    this.touchTable(t);
  }

  private deleteTable(t: Table) {
    for (const pid of t.seats) {
      const p = this.getPlayer(pid);
      if (p && p.tableId === t.id) {
        p.tableId = null;
        this.touchPlayer(pid);
      }
    }
    delete this.s.tables[t.id];
    this.dirty.tables.add(t.id);
    this.touchPublic();
    this.finishRoundIfDone();
  }

  deal(pid: string) {
    const t = this.tableOf(pid);
    const round = this.currentRound();
    if (t.leaderId !== pid) throw new GameError('Only the table leader can deal.');
    if (!round || round.status !== 'active') throw new GameError('The round is not running.');
    if (t.status === 'playing') throw new GameError('Already playing.');
    if (t.seats.length < MIN_PLAYERS) throw new GameError(`Need at least ${MIN_PLAYERS} players to deal.`);
    this.startHand(t);
  }

  private startHand(t: Table) {
    const prev = t.hand ? collectCards(t.hand) : undefined;
    t.hand = newHand(t.seats.slice(), t.handNo, prev?.deck, prev?.discard);
    t.handNo += 1;
    t.status = 'playing';
    t.nextHandAt = null;
    t.handEndedAt = null;
    t.timedSeq = 0;
    startDeal(t.hand);
    continueDeal(t.hand, this.rng);
    this.afterAction(t);
  }

  /** Delay before the next automatic card (snowball flips are slower so each one can be seen). */
  private autoFlipMs(h: HandState) {
    return h.throwing ? SNOWBALL_FLIP_MS : DEAL_CARD_MS;
  }

  /**
   * Extra wait when the latest action threw a snowball or frostbite: clients show it flying before
   * the card that came with it, so the next card waits that long too and the cards stay evenly spaced.
   */
  private flightMs(t: Table, h: HandState) {
    const from = t.timedSeq ?? 0;
    t.timedSeq = h.eventSeq ?? 0;
    return h.events.some((e) => (e.seq ?? 0) > from && (e.kind === 'throw' || e.kind === 'frozen')) ? FLIGHT_STEP_MS : 0;
  }

  private adjustDeadlineForDisconnect(t: Table) {
    const actor = t.hand ? actorId(t.hand) : null;
    if (actor && !this.getPlayer(actor)?.connected && t.turnDeadline) {
      t.turnDeadline = Math.min(t.turnDeadline, this.now() + DISCONNECTED_TURN_MS);
    }
  }

  // ---------- game actions ----------

  act(pid: string, action: 'flip' | 'bank' | 'target', targetId?: string) {
    const t = this.tableOf(pid);
    if (this.currentRound()?.status === 'paused') throw new GameError('The round is paused.');
    if (!t.hand || t.hand.ended) throw new GameError('No hand in progress.');
    let res: ActionResult;
    if (action === 'flip') res = flip(t.hand, pid, this.rng);
    else if (action === 'bank') res = bank(t.hand, pid);
    else {
      if (typeof targetId !== 'string') throw new GameError('Pick a player who is still in the hand.');
      res = playOn(t.hand, pid, targetId, this.rng);
    }
    if (!res.ok) throw new GameError(res.error);
    this.afterAction(t);
  }

  private afterAction(t: Table) {
    const h = t.hand!;
    this.touchTable(t);
    const flight = this.flightMs(t, h);
    if (autoFlipping(h)) {
      t.turnDeadline = null;
      t.nextThrowAt = this.now() + flight + this.autoFlipMs(h);
      return;
    }
    t.nextThrowAt = null;
    if (!h.ended) {
      t.turnDeadline = this.now() + this.s.settings.turnSeconds * 1000;
      this.adjustDeadlineForDisconnect(t);
      return;
    }
    // Hand over: record results.
    t.turnDeadline = null;
    for (const hp of h.players) {
      const r: HandResult = {
        roundId: t.roundId, tableId: t.id, handNo: t.handNo, playerId: hp.id,
        points: scoreOf(hp), busted: hp.status === 'busted', fullyLoaded: hp.status === 'full',
        isChampions: t.isChampions,
      };
      this.s.results.push(r);
      this.addRoundPoints(r);
    }
    this.touchPublic();
    if (this.currentRound()?.status === 'ending') this.touchSummaries();
    // The scoreboard starts after the celebration if someone ended the hand fully loaded,
    // or after the last card's animation if the hand ended on a bust or freeze.
    const last = h.events.at(-1)?.kind;
    const wait = h.players.some((p) => p.status === 'full') ? FULLY_LOADED_CELEBRATION_MS
      : last === 'bust' || last === 'frozen' ? FINAL_FX_MS : 0;
    t.handEndedAt = this.now() + wait;
    t.nextHandAt = t.handEndedAt + summaryTotalMs(h.players.length);
  }

  // ---------- rounds (admin) ----------

  startRound(final: boolean): Round {
    if (this.currentRound()) throw new GameError('A round is already in progress.');
    for (const t of Object.values(this.s.tables)) this.deleteTable(t);
    // Starting the next round makes the last one's scores public, revealed or not.
    const prev = this.s.rounds.at(-1);
    if (prev && !prev.revealed) {
      prev.revealed = true;
      prev.revealAt ??= this.now();
    }
    this.touchSummaries(); // clears the last round's summary
    const now = this.now();
    const round: Round = {
      id: this.s.rounds.length + 1, final, status: 'active', startedAt: now,
      endsAt: now + this.s.settings.roundMinutes * 60_000, revealed: false,
    };
    this.s.rounds.push(round);
    if (final) {
      const champs = this.championIds();
      if (champs.length >= MIN_PLAYERS) {
        const t: Table = {
          id: randomUUID(), code: this.newCode(), leaderId: champs[0], seats: champs, status: 'waiting',
          hand: null, handNo: 0, roundId: round.id, isChampions: true, closing: false, turnDeadline: null,
          nextHandAt: null,
        };
        this.s.tables[t.id] = t;
        for (const pid of champs) {
          const p = this.getPlayer(pid);
          if (p) {
            p.tableId = t.id;
            this.touchPlayer(pid);
          }
        }
        this.touchTable(t);
      }
    }
    this.touchPublic();
    return round;
  }

  /** Top N players (who have played) by event total. */
  championIds(): string[] {
    const { leaderboard } = this.leaderboards();
    return leaderboard.filter((r) => r.hands > 0).slice(0, this.s.settings.finalTableSize).map((r) => r.id);
  }

  pause() {
    const r = this.currentRound();
    if (!r || r.status !== 'active') throw new GameError('No running round to pause.');
    r.status = 'paused';
    r.remainingMs = Math.max(0, r.endsAt - this.now());
    this.touchPublic();
    for (const t of Object.values(this.s.tables)) this.touchTable(t);
  }

  resume() {
    const r = this.currentRound();
    if (!r || r.status !== 'paused') throw new GameError('The round is not paused.');
    const now = this.now();
    r.status = 'active';
    r.endsAt = now + (r.remainingMs ?? 0);
    delete r.remainingMs;
    for (const t of Object.values(this.s.tables)) {
      if (t.hand && autoFlipping(t.hand)) t.nextThrowAt = now + this.autoFlipMs(t.hand);
      else if (t.hand && !t.hand.ended) t.turnDeadline = now + this.s.settings.turnSeconds * 1000;
      if (t.nextHandAt && t.hand) {
        // Skip straight to the countdown: show every player's points as already revealed.
        t.handEndedAt = now - summaryRevealMs(t.hand.players.length);
        t.nextHandAt = now + SUMMARY_COUNTDOWN_MS;
      }
      this.touchTable(t);
    }
    this.touchPublic();
  }

  /** Buzzer: stop the round (also called when the clock runs out). */
  endRound() {
    const r = this.currentRound();
    if (!r || r.status === 'ending') throw new GameError('No running round to end.');
    const wasPaused = r.status === 'paused';
    const now = this.now();
    r.status = 'ending';
    r.endsAt = Math.min(r.endsAt, now);
    delete r.remainingMs;
    for (const t of Object.values(this.s.tables)) {
      const midHand = !!(t.hand && !t.hand.ended);
      const inSummary = !!(t.hand?.ended && t.nextHandAt);
      if (this.s.settings.buzzer === 'finish' && (midHand || inSummary)) {
        t.closing = true;
        if (midHand) {
          t.nextHandAt = null;
          if (wasPaused && autoFlipping(t.hand!)) t.nextThrowAt = now + this.autoFlipMs(t.hand!);
          else if ((wasPaused || !t.turnDeadline) && !autoFlipping(t.hand!)) {
            t.turnDeadline = now + this.s.settings.turnSeconds * 1000;
            this.adjustDeadlineForDisconnect(t);
          }
        } else if (wasPaused) {
          // Table was paused during its hand-end summary: skip straight to the closing countdown.
          t.handEndedAt = now - summaryRevealMs(t.hand!.players.length);
          t.nextHandAt = now + SUMMARY_COUNTDOWN_MS;
        }
        this.touchTable(t);
      } else {
        this.deleteTable(t);
      }
    }
    this.touchSummaries();
    this.finishRoundIfDone();
    this.touchPublic();
    this.dirty.urgent = true;
  }

  private finishRoundIfDone() {
    const r = this.currentRound();
    if (r?.status === 'ending' && Object.keys(this.s.tables).length === 0) {
      r.status = 'ended';
      this.touchSummaries();
      this.touchPublic();
      this.dirty.urgent = true;
    }
  }

  /** Host: start the drumroll; the round's scores go public on every screen when it ends. */
  revealScores() {
    const r = this.s.rounds.at(-1);
    if (!r) throw new GameError('No round to reveal.');
    if (r.revealed) throw new GameError(`Round ${r.id} scores are already revealed.`);
    if (r.revealAt) throw new GameError('The reveal is already under way.');
    if (r.status !== 'ended') {
      const left = Object.keys(this.s.tables).length;
      throw new GameError(r.status === 'ending'
        ? `Wait for the last ${left === 1 ? 'table' : `${left} tables`} to finish (or close them below).`
        : 'End the round before revealing its scores.');
    }
    r.revealAt = this.now() + REVEAL_COUNTDOWN_MS;
    this.touchPublic();
    this.dirty.urgent = true;
  }

  /** Advance timers. Call often (e.g. every 250ms). */
  tick() {
    const now = this.now();
    const last = this.s.rounds.at(-1);
    if (last && !last.revealed && last.revealAt && now >= last.revealAt) {
      last.revealed = true;
      this.touchPublic();
      this.dirty.urgent = true;
    }
    const r = this.currentRound();
    if (r?.status === 'paused') return;
    if (r?.status === 'active' && now >= r.endsAt) this.endRound();
    for (const t of Object.values(this.s.tables)) {
      if (!this.getTable(t.id)) continue;
      if (t.hand && autoFlipping(t.hand)) {
        if (now >= (t.nextThrowAt ?? 0)) {
          if (t.hand.throwing) continueThrow(t.hand, this.rng);
          else continueDeal(t.hand, this.rng);
          this.afterAction(t);
        }
      } else if (t.hand && !t.hand.ended && t.turnDeadline && now >= t.turnDeadline) {
        autoAct(t.hand, this.rng);
        this.afterAction(t);
      } else if (t.hand?.ended && (!t.nextHandAt || now >= t.nextHandAt)) {
        if (t.closing) {
          this.deleteTable(t);
        } else if (t.nextHandAt) {
          t.nextHandAt = null;
          if (r?.status === 'active' && t.seats.length >= MIN_PLAYERS) this.startHand(t);
          else {
            t.status = 'waiting';
            this.touchTable(t);
          }
        }
      }
    }
    this.finishRoundIfDone();
  }

  // ---------- admin ----------

  updateSettings(patch: Partial<Settings>) {
    if (!patch || typeof patch !== 'object') throw new GameError('Invalid settings.');
    const s = { ...this.s.settings };
    const num = (v: unknown, min: number, max: number, name: string) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n < min || n > max) throw new GameError(`${name} must be between ${min} and ${max}.`);
      return n;
    };
    if (patch.eventTitle !== undefined) {
      const title = sanitizeText(patch.eventTitle);
      if (title.length < 1 || title.length > 40) throw new GameError('Event title must be 1-40 characters.');
      s.eventTitle = title;
    }
    if (patch.departments !== undefined) {
      if (!Array.isArray(patch.departments)) throw new GameError('Invalid houses.');
      const list = [...new Set(patch.departments.map((d) => sanitizeText(d)).filter(Boolean))];
      if (list.length === 0) throw new GameError('Add at least one house.');
      if (list.length > 50) throw new GameError('Too many houses (50 max).');
      if (list.some((d) => d.length > 40)) throw new GameError('House names must be 40 characters or fewer.');
      s.departments = list;
    }
    if (patch.roundMinutes !== undefined) s.roundMinutes = num(patch.roundMinutes, 1, 120, 'Round length');
    if (patch.turnSeconds !== undefined) s.turnSeconds = num(patch.turnSeconds, 5, 120, 'Turn timeout');
    if (patch.finalTableSize !== undefined) s.finalTableSize = Math.round(num(patch.finalTableSize, 2, MAX_SEATS, 'Final table size'));
    if (patch.minHandsForAverage !== undefined) s.minHandsForAverage = Math.round(num(patch.minHandsForAverage, 1, 50, 'Minimum hands'));
    if (patch.scoringMode !== undefined) {
      if (!['hybrid', 'total', 'average', 'placement'].includes(patch.scoringMode)) throw new GameError('Unknown scoring mode.');
      s.scoringMode = patch.scoringMode;
    }
    if (patch.buzzer !== undefined) {
      if (!['finish', 'discard'].includes(patch.buzzer)) throw new GameError('Unknown buzzer mode.');
      s.buzzer = patch.buzzer;
    }
    if (patch.placementPoints !== undefined) {
      if (!Array.isArray(patch.placementPoints)) throw new GameError('Invalid placement points.');
      if (patch.placementPoints.length > 20) throw new GameError('Too many placement values.');
      const pts = patch.placementPoints.map((v) => num(v, 0, 1000, 'Placement points'));
      if (pts.length === 0) throw new GameError('Add at least one placement value.');
      s.placementPoints = pts;
    }
    if (patch.hybridBonus !== undefined) {
      if (!Array.isArray(patch.hybridBonus)) throw new GameError('Invalid placement bonus.');
      if (patch.hybridBonus.length > 20) throw new GameError('Too many placement values.');
      s.hybridBonus = patch.hybridBonus.map((v) => num(v, 0, 1000, 'Placement bonus'));
    }
    if (patch.cardColors !== undefined) {
      if (!['mixed', 'green', 'red'].includes(patch.cardColors)) throw new GameError('Unknown card colors.');
      s.cardColors = patch.cardColors;
    }
    this.s.settings = s;
    this.touchPublic();
    this.touchSummaries();
  }

  /** Put every setting (including houses) back to the code defaults. Game data is kept. */
  resetSettings() {
    this.s.settings = structuredClone(DEFAULT_SETTINGS);
    this.touchPublic();
  }

  adminRemovePlayer(pid: string) {
    const p = this.player(pid);
    this.removeFromTable(pid);
    this.tokenIndex.delete(p.token);
    delete this.s.players[pid];
    this.s.results = this.s.results.filter((r) => r.playerId !== pid);
    this.roundPoints.clear();
    for (const r of this.s.results) this.addRoundPoints(r);
    this.touchPublic();
    this.onPlayerRemoved(pid);
  }

  adminRenamePlayer(pid: string, nameRaw: string, dept?: string) {
    const p = this.player(pid);
    const name = sanitizeText(nameRaw);
    if (!name || name.length > 24) throw new GameError('Name must be 1-24 characters.');
    if (Object.values(this.s.players).some((x) => x.id !== pid && x.name.toLowerCase() === name.toLowerCase())) {
      throw new GameError('That name is taken.');
    }
    if (dept !== undefined) {
      if (typeof dept !== 'string' || !this.s.settings.departments.includes(dept)) throw new GameError('Unknown house.');
      p.dept = dept;
    }
    p.name = name;
    this.touchPlayer(pid);
    const t = p.tableId ? this.getTable(p.tableId) : undefined;
    if (t) this.touchTable(t);
    this.touchPublic();
  }

  adminRemoveTable(tableId: string) {
    const t = this.getTable(tableId);
    if (!t) throw new GameError('Table not found.');
    this.deleteTable(t);
    this.finishRoundIfDone();
  }

  reset() {
    const ids = Object.keys(this.s.players);
    this.s = emptyStore(this.s.settings);
    this.tokenIndex.clear();
    this.roundPoints.clear();
    this.dirty.tables.clear();
    this.dirty.players.clear();
    this.touchPublic();
    ids.forEach((id) => this.onPlayerRemoved(id));
  }

  // ---------- views ----------

  /** Leaderboards from revealed rounds only (`all` includes rounds still waiting to be revealed). */
  leaderboards(all = false) {
    const hidden = new Set(this.s.rounds.filter((r) => !r.revealed).map((r) => r.id));
    const results = all || hidden.size === 0 ? this.s.results : this.s.results.filter((r) => !hidden.has(r.roundId));
    return buildLeaderboards(Object.values(this.s.players), results, this.s.settings);
  }

  publicState(): PublicState {
    const { leaderboard, departments } = this.leaderboards();
    const { settings } = this.s;
    const round = this.s.rounds.at(-1) ?? null;
    const champTable = Object.values(this.s.tables).find((t) => t.isChampions);
    return {
      serverNow: this.now(),
      round,
      roundsPlayed: this.s.rounds.filter((r) => r.status === 'ended').length,
      settings: {
        eventTitle: settings.eventTitle, departments: settings.departments, scoringMode: settings.scoringMode,
        finalTableSize: settings.finalTableSize, roundMinutes: settings.roundMinutes, turnSeconds: settings.turnSeconds,
        cardColors: settings.cardColors, minHandsForAverage: settings.minHandsForAverage,
        placementPoints: settings.placementPoints, hybridBonus: settings.hybridBonus,
      },
      leaderboard,
      departments,
      playerCount: leaderboard.length,
      onlineCount: Object.values(this.s.players).filter((p) => p.connected).length,
      tableCount: Object.keys(this.s.tables).length,
      championIds: champTable ? champTable.seats : round?.final ? [] : this.championIds(),
    };
  }

  meView(pid: string): Me | null {
    const p = this.getPlayer(pid);
    return p ? { id: p.id, name: p.name, dept: p.dept, tableId: p.tableId, roundSummary: this.roundSummary(pid) } : null;
  }

  private roundSummary(pid: string): RoundSummary | null {
    const r = this.s.rounds.at(-1);
    if (!r || (r.status !== 'ending' && r.status !== 'ended')) return null;
    const sum = playerRoundSummary(pid, r.id, this.s.results, this.s.settings);
    return sum && { ...sum, final: r.final, provisional: r.status === 'ending' };
  }

  tableView(tableId: string): TableView | null {
    const t = this.getTable(tableId);
    if (!t) return null;
    const hand: HandView | null = t.hand
      ? {
          players: t.hand.players, turn: t.hand.turn, pending: t.hand.pending, throwing: t.hand.throwing ?? null,
          dealing: t.hand.dealing ?? null,
          ended: t.hand.ended, events: t.hand.events, deckCount: t.hand.deck.length,
        }
      : null;
    // Include players who left mid-hand so their cards still render.
    const ids = new Set([...t.seats, ...(t.hand?.players.map((p) => p.id) ?? [])]);
    return {
      serverNow: this.now(),
      id: t.id, code: t.code, leaderId: t.leaderId, isChampions: t.isChampions, status: t.status,
      closing: t.closing, handNo: t.handNo,
      seats: [...ids].map((id) => {
        const p = this.getPlayer(id);
        return {
          id, name: p?.name ?? '(left)', dept: p?.dept ?? '', connected: !!p?.connected && t.seats.includes(id),
          roundPoints: this.roundPoints.get(`${t.roundId}|${id}`) ?? 0,
        };
      }),
      hand,
      turnDeadline: t.turnDeadline,
      nextHandAt: t.nextHandAt,
      handEndedAt: t.nextHandAt ? t.handEndedAt ?? null : null,
    };
  }

  adminState(): AdminState {
    return {
      settings: this.s.settings,
      players: Object.values(this.s.players)
        .map((p) => ({
          id: p.id, name: p.name, dept: p.dept, connected: p.connected,
          tableCode: p.tableId ? this.getTable(p.tableId)?.code ?? null : null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      tables: Object.values(this.s.tables).map((t) => ({
        id: t.id, code: t.code, leaderName: this.getPlayer(t.leaderId)?.name ?? '?', seats: t.seats.length,
        status: t.status, handNo: t.handNo, isChampions: t.isChampions, closing: t.closing,
      })),
      rounds: this.s.rounds,
      resultCount: this.s.results.length,
    };
  }
}
