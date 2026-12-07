import type { DeptRow, HandResult, PlayerRow, RoundSummary, Settings } from '../shared/types.js';

export interface LbPlayer {
  id: string;
  name: string;
  dept: string;
}

/** Leaderboard score multiplier for players at the Champions Table. */
export const CHAMPIONS_MULTIPLIER = 3;

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Finishing place (1-based) per player from their raw points at one table. Ties share the better place. */
function placesAt(players: Map<string, number>): Map<string, number> {
  const sorted = [...players.entries()].sort((a, b) => b[1] - a[1]);
  const out = new Map<string, number>();
  let place = 1;
  sorted.forEach(([pid, pts], i) => {
    if (i > 0 && pts < sorted[i - 1][1]) place = i + 1;
    out.set(pid, place);
  });
  return out;
}

/** Average-per-hand points (unrounded): raw points ÷ max(hands, minimum hands). */
function averagePoints(points: number, hands: number, settings: Settings): number {
  return points / Math.max(hands, settings.minHandsForAverage, 1);
}

/** Points per finishing place: placement points, or the hybrid-mode bonus. */
function placeTable(settings: Settings): number[] {
  return settings.scoringMode === 'hybrid' ? settings.hybridBonus : settings.placementPoints;
}

/** Score per player per round, according to the scoring mode. */
export function roundScores(results: HandResult[], settings: Settings): Map<string, Map<number, number>> {
  // Aggregate raw points and hand counts per (player, round), and per (round, table, player).
  const raw = new Map<string, Map<number, { points: number; hands: number }>>();
  const byTable = new Map<string, Map<string, number>>(); // "round|table" -> player -> points
  const champions = new Set<string>(); // "player|round"
  for (const r of results) {
    let pr = raw.get(r.playerId);
    if (!pr) raw.set(r.playerId, (pr = new Map()));
    const agg = pr.get(r.roundId) ?? { points: 0, hands: 0 };
    agg.points += r.points;
    agg.hands += 1;
    pr.set(r.roundId, agg);

    const key = `${r.roundId}|${r.tableId}`;
    let t = byTable.get(key);
    if (!t) byTable.set(key, (t = new Map()));
    t.set(r.playerId, (t.get(r.playerId) ?? 0) + r.points);

    if (r.isChampions) champions.add(`${r.playerId}|${r.roundId}`);
  }

  const out = new Map<string, Map<number, number>>();
  const add = (pid: string, roundId: number, v: number) => {
    let m = out.get(pid);
    if (!m) out.set(pid, (m = new Map()));
    m.set(roundId, round1((m.get(roundId) ?? 0) + v));
  };

  const mode = settings.scoringMode;
  if (mode !== 'placement') {
    for (const [pid, rounds] of raw) {
      for (const [roundId, { points, hands }] of rounds) {
        add(pid, roundId, mode === 'total' ? points : averagePoints(points, hands, settings));
      }
    }
  }
  if (mode === 'placement' || mode === 'hybrid') {
    const table = placeTable(settings);
    for (const [key, players] of byTable) {
      const roundId = Number(key.split('|')[0]);
      for (const [pid, place] of placesAt(players)) add(pid, roundId, table[place - 1] ?? 0);
    }
  }
  for (const [pid, rounds] of out) {
    for (const [roundId, score] of rounds) {
      if (champions.has(`${pid}|${roundId}`)) rounds.set(roundId, round1(score * CHAMPIONS_MULTIPLIER));
    }
  }
  return out;
}

export function buildLeaderboards(
  players: LbPlayer[],
  results: HandResult[],
  settings: Settings,
): { leaderboard: PlayerRow[]; departments: DeptRow[] } {
  const scores = roundScores(results, settings);
  const counts = new Map<string, { hands: number; busts: number; fullyLoaded: number }>();
  for (const r of results) {
    const c = counts.get(r.playerId) ?? { hands: 0, busts: 0, fullyLoaded: 0 };
    c.hands += 1;
    if (r.busted) c.busts += 1;
    if (r.fullyLoaded) c.fullyLoaded += 1;
    counts.set(r.playerId, c);
  }

  const rows: PlayerRow[] = players.map((p) => {
    const rounds: Record<number, number> = {};
    let total = 0;
    for (const [rid, v] of scores.get(p.id) ?? []) {
      rounds[rid] = v;
      total += v;
    }
    const c = counts.get(p.id) ?? { hands: 0, busts: 0, fullyLoaded: 0 };
    return { id: p.id, name: p.name, dept: p.dept, rounds, total: round1(total), ...c, rank: 0 };
  });
  rows.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  rows.forEach((r, i) => (r.rank = i > 0 && r.total === rows[i - 1].total ? rows[i - 1].rank : i + 1));

  // House average over players who have played at least one hand.
  const depts = new Map<string, { sum: number; n: number }>();
  for (const r of rows) {
    if (r.hands === 0) continue;
    const d = depts.get(r.dept) ?? { sum: 0, n: 0 };
    d.sum += r.total;
    d.n += 1;
    depts.set(r.dept, d);
  }
  const departments: DeptRow[] = [...depts.entries()]
    .map(([dept, { sum, n }]) => ({ dept, avg: round1(sum / n), players: n, rank: 0 }))
    .sort((a, b) => b.avg - a.avg || a.dept.localeCompare(b.dept));
  departments.forEach((d, i) => (d.rank = i > 0 && d.avg === departments[i - 1].avg ? departments[i - 1].rank : i + 1));

  return { leaderboard: rows, departments };
}

/** One player's results for one round and how they convert to leaderboard points. Null if they didn't play. */
export function playerRoundSummary(
  playerId: string,
  roundId: number,
  results: HandResult[],
  settings: Settings,
): Omit<RoundSummary, 'final' | 'provisional'> | null {
  const inRound = results.filter((r) => r.roundId === roundId);
  const mine = inRound.filter((r) => r.playerId === playerId);
  if (mine.length === 0) return null;
  const rawPoints = mine.reduce((a, r) => a + r.points, 0);
  const hands = mine.length;
  const mult = mine.some((r) => r.isChampions) ? CHAMPIONS_MULTIPLIER : 1;
  const base = {
    roundId, mode: settings.scoringMode, hands, rawPoints,
    busts: mine.filter((r) => r.busted).length,
    fullyLoaded: mine.filter((r) => r.fullyLoaded).length,
    bestHand: Math.max(...mine.map((r) => r.points)),
    ...(mult > 1 ? { multiplier: mult } : {}),
  };
  const mode = settings.scoringMode;
  if (mode === 'total') return { ...base, points: round1(round1(rawPoints) * mult) };
  const minHands = settings.minHandsForAverage;
  const average = round1(averagePoints(rawPoints, hands, settings));
  if (mode === 'average') return { ...base, minHands, average, points: round1(average * mult) };

  const table = placeTable(settings);
  const tables: NonNullable<RoundSummary['tables']> = [];
  for (const tableId of new Set(mine.map((r) => r.tableId))) {
    const totals = new Map<string, number>();
    for (const r of inRound) if (r.tableId === tableId) totals.set(r.playerId, (totals.get(r.playerId) ?? 0) + r.points);
    const place = placesAt(totals).get(playerId)!;
    tables.push({ place, of: totals.size, rawPoints: totals.get(playerId)!, points: table[place - 1] ?? 0 });
  }
  const placePoints = tables.reduce((a, t) => a + t.points, 0);
  if (mode === 'placement') return { ...base, tables, points: round1(round1(placePoints) * mult) };
  return { ...base, minHands, average, tables, points: round1(round1(average + placePoints) * mult) };
}
