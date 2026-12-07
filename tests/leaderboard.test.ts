import { describe, expect, it } from 'vitest';
import type { HandResult, Settings } from '../shared/types';
import { CHAMPIONS_MULTIPLIER, buildLeaderboards, playerRoundSummary } from '../server/leaderboard';

const base: Settings = {
  eventTitle: 'Jingle Jackpot',
  departments: [], roundMinutes: 15, scoringMode: 'total', finalTableSize: 8, turnSeconds: 20,
  buzzer: 'finish', minHandsForAverage: 3, placementPoints: [10, 7, 5, 3, 2, 1], hybridBonus: [10, 5, 3], cardColors: 'mixed',
};
const players = [
  { id: 'a', name: 'Ann', dept: 'Eng' },
  { id: 'b', name: 'Bob', dept: 'Eng' },
  { id: 'c', name: 'Cat', dept: 'Ops' },
  { id: 'd', name: 'Dan', dept: 'Ops' },
];
const r = (playerId: string, points: number, tableId = 't1', roundId = 1): HandResult =>
  ({ roundId, tableId, handNo: 1, playerId, points, busted: points === 0 });
const results = [
  r('a', 20), r('a', 10), r('a', 0), r('a', 10),
  r('b', 30),
  r('c', 15), r('c', 15),
  r('a', 5, 't2', 2), r('c', 25, 't2', 2),
];

describe('leaderboards', () => {
  it('total mode sums points across rounds', () => {
    const { leaderboard } = buildLeaderboards(players, results, base);
    const byId = Object.fromEntries(leaderboard.map((p) => [p.id, p]));
    expect(byId.a.total).toBe(45);
    expect(byId.a.rounds).toEqual({ 1: 40, 2: 5 });
    expect(byId.c.total).toBe(55);
    expect(leaderboard[0].id).toBe('c');
    expect(byId.d.total).toBe(0);
  });

  it('average mode divides by max(hands, minimum)', () => {
    const { leaderboard } = buildLeaderboards(players, results, { ...base, scoringMode: 'average' });
    const byId = Object.fromEntries(leaderboard.map((p) => [p.id, p]));
    expect(byId.a.rounds[1]).toBe(10); // 40 / 4
    expect(byId.b.rounds[1]).toBe(10); // 30 / max(1,3)
    expect(byId.c.rounds[1]).toBe(10); // 30 / max(2,3)
    expect(byId.c.rounds[2]).toBeCloseTo(8.3); // 25 / 3
  });

  it('placement mode awards points by finishing place per table, ties share', () => {
    const { leaderboard } = buildLeaderboards(players, results, { ...base, scoringMode: 'placement' });
    const byId = Object.fromEntries(leaderboard.map((p) => [p.id, p]));
    // round 1 table t1: a=40, b=30, c=30 -> a 10, b 7, c 7
    expect(byId.a.rounds[1]).toBe(10);
    expect(byId.b.rounds[1]).toBe(7);
    expect(byId.c.rounds[1]).toBe(7);
    // round 2 table t2: c=25, a=5
    expect(byId.c.rounds[2]).toBe(10);
    expect(byId.a.rounds[2]).toBe(7);
  });

  it('hybrid mode adds a placement bonus to the average per hand', () => {
    const { leaderboard } = buildLeaderboards(players, results, { ...base, scoringMode: 'hybrid' });
    const byId = Object.fromEntries(leaderboard.map((p) => [p.id, p]));
    // round 1 t1: a=40/4 + 1st, b=30/3 + tied 2nd, c=30/3 + tied 2nd
    expect(byId.a.rounds[1]).toBe(20);
    expect(byId.b.rounds[1]).toBe(15);
    expect(byId.c.rounds[1]).toBe(15);
    // round 2 t2: c=25/3 + 1st, a=5/3 + 2nd
    expect(byId.c.rounds[2]).toBeCloseTo(18.3);
    expect(byId.a.rounds[2]).toBeCloseTo(6.7);
  });

  it('hybrid mode: 4th place and below get no bonus', () => {
    const four = [r('a', 40), r('b', 30), r('c', 20), r('d', 10)];
    const { leaderboard } = buildLeaderboards(players, four, { ...base, scoringMode: 'hybrid', minHandsForAverage: 1 });
    expect(Object.fromEntries(leaderboard.map((p) => [p.id, p.total]))).toEqual({ a: 50, b: 35, c: 23, d: 10 });
  });

  it('house average counts only players who played', () => {
    const { departments } = buildLeaderboards(players, results, base);
    const eng = departments.find((d) => d.dept === 'Eng')!;
    const ops = departments.find((d) => d.dept === 'Ops')!;
    expect(eng.avg).toBe(37.5); // (45 + 30) / 2
    expect(ops.avg).toBe(55); // Dan has no hands
    expect(ops.players).toBe(1);
    expect(departments[0].dept).toBe('Ops');
  });

  it('ranks ties equally', () => {
    const { leaderboard } = buildLeaderboards(players, [r('a', 10), r('b', 10), r('c', 5)], base);
    expect(leaderboard.map((p) => p.rank)).toEqual([1, 1, 3, 4]);
  });

  it('counts busts and fully loaded hands across rounds', () => {
    const extra = [
      { ...r('b', 0, 't1', 1), busted: true },
      { ...r('c', 45, 't2', 2), fullyLoaded: true },
      { ...r('c', 40, 't3', 3), fullyLoaded: true },
    ];
    const { leaderboard } = buildLeaderboards(players, [...results, ...extra], base);
    const byId = Object.fromEntries(leaderboard.map((p) => [p.id, p]));
    expect(byId.a.busts).toBe(1); // round 1 zero-point hand
    expect(byId.b.busts).toBe(1);
    expect(byId.c.busts).toBe(0);
    expect(byId.c.fullyLoaded).toBe(2);
    expect(byId.a.fullyLoaded).toBe(0);
    expect(byId.d).toMatchObject({ hands: 0, busts: 0, fullyLoaded: 0 });
  });
});

describe('playerRoundSummary', () => {
  it('returns null for a player who did not play the round', () => {
    expect(playerRoundSummary('d', 1, results, base)).toBeNull();
    expect(playerRoundSummary('b', 2, results, base)).toBeNull();
  });

  it('total mode: leaderboard points equal raw points', () => {
    const s = playerRoundSummary('a', 1, results, base)!;
    expect(s).toMatchObject({ hands: 4, rawPoints: 40, busts: 1, bestHand: 20, points: 40, mode: 'total' });
  });

  it('average mode: divides by max(hands, minimum) and matches the leaderboard', () => {
    const settings = { ...base, scoringMode: 'average' as const };
    expect(playerRoundSummary('a', 1, results, settings)).toMatchObject({ points: 10, minHands: 3 });
    expect(playerRoundSummary('b', 1, results, settings)!.points).toBe(10); // 30 / max(1, 3)
    const lb = buildLeaderboards(players, results, settings).leaderboard;
    expect(lb.find((x) => x.id === 'c')!.rounds[1]).toBe(playerRoundSummary('c', 1, results, settings)!.points);
  });

  it('placement mode: lists place per table and sums placement points', () => {
    const settings = { ...base, scoringMode: 'placement' as const };
    // Round 1, t1: Ann 40, Bob 30, Cat 30 -> Ann 1st, Bob/Cat tie for 2nd.
    expect(playerRoundSummary('a', 1, results, settings)).toMatchObject({ points: 10, tables: [{ place: 1, of: 3, rawPoints: 40, points: 10 }] });
    expect(playerRoundSummary('b', 1, results, settings)!.tables).toEqual([{ place: 2, of: 3, rawPoints: 30, points: 7 }]);
    const multi = [...results, r('a', 50, 't3', 1), r('d', 10, 't3', 1)];
    const s = playerRoundSummary('a', 1, multi, settings)!;
    expect(s.tables).toHaveLength(2);
    expect(s.points).toBe(20);
    expect(buildLeaderboards(players, multi, settings).leaderboard.find((x) => x.id === 'a')!.rounds[1]).toBe(20);
  });

  it('hybrid mode: shows the average and bonus per table, matching the leaderboard', () => {
    const settings = { ...base, scoringMode: 'hybrid' as const };
    expect(playerRoundSummary('a', 1, results, settings)).toMatchObject({
      average: 10, minHands: 3, points: 20, tables: [{ place: 1, of: 3, rawPoints: 40, points: 10 }],
    });
    expect(playerRoundSummary('b', 1, results, settings)).toMatchObject({ average: 10, points: 15 });
    const lb = buildLeaderboards(players, results, settings).leaderboard;
    for (const id of ['a', 'c']) {
      expect(lb.find((x) => x.id === id)!.rounds[2]).toBe(playerRoundSummary(id, 2, results, settings)!.points);
    }
  });
});

describe('champions table 3x scoring', () => {
  const champ = (playerId: string, points: number, tableId = 'tc', roundId = 2): HandResult =>
    ({ ...r(playerId, points, tableId, roundId), isChampions: true });

  // Round 1 regular table + Round 2 split between Champions Table (a, b) and regular table (c, d).
  const mixed: HandResult[] = [
    r('a', 30, 't1', 1), r('b', 20, 't1', 1), r('c', 10, 't1', 1), r('d', 5, 't1', 1),
    champ('a', 25, 'tc', 2), champ('b', 15, 'tc', 2),
    r('c', 25, 'tr', 2), r('d', 15, 'tr', 2),
  ];

  it('multiplies champions table scores by 3 across all scoring modes while keeping regular tables 1x', () => {
    expect(CHAMPIONS_MULTIPLIER).toBe(3);

    // total: a=30 + 25*3=105, c=10 + 25=35
    const totalLb = buildLeaderboards(players, mixed, { ...base, scoringMode: 'total' }).leaderboard;
    const totalById = Object.fromEntries(totalLb.map((p) => [p.id, p]));
    expect(totalById.a.rounds).toEqual({ 1: 30, 2: 75 });
    expect(totalById.a.total).toBe(105);
    expect(totalById.b.rounds).toEqual({ 1: 20, 2: 45 });
    expect(totalById.c.rounds).toEqual({ 1: 10, 2: 25 });
    expect(totalById.d.rounds).toEqual({ 1: 5, 2: 15 });

    // average: 25 / 3 = 8.3 -> 8.3 * 3 = 24.9 at champions, 8.3 at regular
    const avgSettings: Settings = { ...base, scoringMode: 'average' };
    const avgLb = buildLeaderboards(players, mixed, avgSettings).leaderboard;
    const avgById = Object.fromEntries(avgLb.map((p) => [p.id, p]));
    expect(avgById.a.rounds[2]).toBe(24.9);
    expect(avgById.c.rounds[2]).toBe(8.3);
    expect(playerRoundSummary('a', 2, mixed, avgSettings)).toMatchObject({
      rawPoints: 25, average: 8.3, multiplier: 3, points: 24.9,
    });
    expect(playerRoundSummary('c', 2, mixed, avgSettings)).toMatchObject({
      rawPoints: 25, average: 8.3, points: 8.3,
    });
    expect(playerRoundSummary('c', 2, mixed, avgSettings)!.multiplier).toBeUndefined();

    // placement: 1st = 10 -> 30 at champions, 10 at regular
    const placeSettings: Settings = { ...base, scoringMode: 'placement' };
    const placeLb = buildLeaderboards(players, mixed, placeSettings).leaderboard;
    const placeById = Object.fromEntries(placeLb.map((p) => [p.id, p]));
    expect(placeById.a.rounds[2]).toBe(30);
    expect(placeById.b.rounds[2]).toBe(21);
    expect(placeById.c.rounds[2]).toBe(10);
    expect(placeById.d.rounds[2]).toBe(7);
    expect(playerRoundSummary('a', 2, mixed, placeSettings)).toMatchObject({
      multiplier: 3, tables: [{ place: 1, of: 2, rawPoints: 25, points: 10 }], points: 30,
    });

    // hybrid: 8.3 + 10 = 18.3 -> 18.3 * 3 = 54.9 at champions, 18.3 at regular
    const hybridSettings: Settings = { ...base, scoringMode: 'hybrid' };
    const hybridLb = buildLeaderboards(players, mixed, hybridSettings).leaderboard;
    const hybridById = Object.fromEntries(hybridLb.map((p) => [p.id, p]));
    expect(hybridById.a.rounds[2]).toBe(54.9);
    expect(hybridById.b.rounds[2]).toBe(30); // (15/3 + 5) * 3
    expect(hybridById.c.rounds[2]).toBe(18.3);
    expect(hybridById.d.rounds[2]).toBe(10); // 15/3 + 5
    expect(playerRoundSummary('a', 2, mixed, hybridSettings)).toMatchObject({
      rawPoints: 25, average: 8.3, multiplier: 3,
      tables: [{ place: 1, of: 2, rawPoints: 25, points: 10 }], points: 54.9,
    });
  });

  it('house averages reflect the 3x champions table points and missing isChampions defaults to 1x', () => {
    const { departments } = buildLeaderboards(players, mixed, { ...base, scoringMode: 'total' });
    const eng = departments.find((d) => d.dept === 'Eng')!;
    const ops = departments.find((d) => d.dept === 'Ops')!;
    expect(eng.avg).toBe(85); // ((30 + 75) + (20 + 45)) / 2
    expect(ops.avg).toBe(27.5); // ((10 + 25) + (5 + 15)) / 2

    const legacy = [r('a', 20, 't1', 1), r('b', 10, 't1', 1)];
    expect(legacy.every((x) => x.isChampions === undefined)).toBe(true);
    const { leaderboard } = buildLeaderboards(players.slice(0, 2), legacy, { ...base, scoringMode: 'total' });
    expect(leaderboard.map((p) => p.total)).toEqual([20, 10]);
  });
});
