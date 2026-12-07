import { describe, expect, it } from 'vitest';
import { FINAL_FX_MS, FLIGHT_STEP_MS, FULLY_LOADED_CELEBRATION_MS, SUMMARY_COUNTDOWN_MS, summaryTotalMs } from '../shared/summary';
import { DEAL_CARD_MS, DEFAULT_SETTINGS, Game, REVEAL_COUNTDOWN_MS, SNOWBALL_FLIP_MS, emptyStore } from '../server/state';
import { actorId, autoFlipping } from '../server/game/engine';
import type { Card } from '../shared/types';

function setup(n = 4) {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms: number) => { t += ms; } };
  const g = new Game(emptyStore(), clock.now);
  const ids = Array.from(
    { length: n },
    (_, i) => g.join(`P${i}`, DEFAULT_SETTINGS.departments[i % 2]).id,
  );
  return { g, ids, clock };
}

type Clock = { advance: (ms: number) => void };
const num = (value: number, i: number): Card => ({ id: 5000 + i, kind: 'number', value });

/**
 * Redo the table's opening deal from a known deck (top card first): each player is dealt the next
 * card in seat order, then the rest of `cards` are left on top of the deck for play.
 */
function rigDeal(g: Game, tableId: string, clock: Clock, cards: Card[], run = true) {
  const t = g.s.tables[tableId];
  const h = t.hand!;
  for (const p of h.players) {
    p.cards = [];
    p.status = 'active';
    delete p.bustCard;
  }
  h.pending = h.throwing = null;
  h.events = [];
  h.deck = [...cards].reverse();
  h.dealing = { next: h.turn, left: h.players.length };
  t.turnDeadline = null;
  t.nextThrowAt = g.now() + DEAL_CARD_MS;
  if (!run) return;
  for (let i = 0; i < 50 && h.dealing; i++) {
    clock.advance(DEAL_CARD_MS);
    g.tick();
  }
  expect(h.dealing).toBeNull();
}

/** Play automatically until the table's current hand ends. */
function playHand(g: Game, tableId: string, clock: Clock) {
  for (let i = 0; i < 200; i++) {
    const t = g.s.tables[tableId];
    if (!t?.hand || t.hand.ended) return;
    if (autoFlipping(t.hand)) {
      clock.advance(FLIGHT_STEP_MS + SNOWBALL_FLIP_MS);
      g.tick();
      continue;
    }
    const a = actorId(t.hand)!;
    const hp = t.hand.players.find((p) => p.id === a)!;
    if (t.hand.pending) {
      const target = t.hand.players.find((p) => p.status === 'active' && p.id !== a)!;
      g.act(a, 'target', target.id);
    } else if (hp.cards.some((c) => c.kind === 'number') && i % 3 === 0) g.act(a, 'bank');
    else g.act(a, 'flip');
  }
  throw new Error('hand did not end');
}

describe('Game', () => {
  it('rejects duplicate names and unknown houses', () => {
    const { g } = setup(1);
    expect(() => g.join('p0', DEFAULT_SETTINGS.departments[1])).toThrow(/taken/);
    expect(() => g.join('New', 'Nope')).toThrow(/house/);
  });

  it('only opens tables during a round', () => {
    const { g, ids } = setup();
    expect(() => g.createTable(ids[0])).toThrow();
    g.startRound(false);
    const t = g.createTable(ids[0]);
    expect(() => g.joinTable(ids[1], 'zzzz')).toThrow(/code/);
    g.joinTable(ids[1], t.code.toLowerCase());
    expect(() => g.deal(ids[1])).toThrow(/leader/);
    g.deal(ids[0]);
    expect(g.s.tables[t.id].status).toBe('playing');
  });

  it('records results at hand end and auto-deals the next hand', () => {
    const { g, ids, clock } = setup();
    g.startRound(false);
    const t = g.createTable(ids[0]);
    ids.slice(1).forEach((id) => g.joinTable(id, t.code));
    g.deal(ids[0]);
    playHand(g, t.id, clock);
    expect(g.s.results).toHaveLength(4);
    const tbl = g.s.tables[t.id];
    expect(tbl.nextHandAt! - tbl.handEndedAt!).toBe(summaryTotalMs(4));
    clock.advance(tbl.nextHandAt! - clock.now() - 1);
    g.tick();
    expect(tbl.handNo).toBe(1);
    clock.advance(1);
    g.tick();
    expect(g.s.tables[t.id].handNo).toBe(2);
    expect(g.s.tables[t.id].hand!.ended).toBe(false);
  });

  it('waits for the fully loaded celebration before the scoreboard', () => {
    const { g, ids, clock } = setup(2);
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.deal(ids[0]);
    const h = g.s.tables[t.id].hand!;
    // Seat 0 gets 1..7 (fully loaded on the 13th card); seat 1 gets 8..12, 0. The deal is the first two.
    const order = [1, 8, 2, 9, 3, 10, 4, 11, 5, 12, 6, 0, 7];
    rigDeal(g, t.id, clock, order.map(num));
    for (let i = 2; i < order.length; i++) g.act(actorId(h)!, 'flip');
    expect(h.players[0].status).toBe('full');
    const tbl = g.s.tables[t.id];
    expect(tbl.handEndedAt! - clock.now()).toBe(FULLY_LOADED_CELEBRATION_MS);
    expect(tbl.nextHandAt! - tbl.handEndedAt!).toBe(summaryTotalMs(2));
  });

  it('lets the last bust animate before the scoreboard', () => {
    const { g, ids, clock } = setup(2);
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.deal(ids[0]);
    const h = g.s.tables[t.id].hand!;
    // Seat 0 is dealt a 5 and banks; seat 1 is dealt a 7, flips 7 again and busts, ending the hand.
    rigDeal(g, t.id, clock, [5, 7, 7].map(num));
    g.act(actorId(h)!, 'bank');
    g.act(actorId(h)!, 'flip');
    expect(h.ended).toBe(true);
    expect(h.players[1].status).toBe('busted');
    const tbl = g.s.tables[t.id];
    expect(tbl.handEndedAt! - clock.now()).toBe(FINAL_FX_MS);
    expect(tbl.nextHandAt! - tbl.handEndedAt!).toBe(summaryTotalMs(2));
  });

  it('deals everyone a first card, one at a time, before anyone can act', () => {
    const { g, ids, clock } = setup(3);
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.joinTable(ids[2], t.code);
    g.deal(ids[0]);
    const tbl = g.s.tables[t.id];
    rigDeal(g, t.id, clock, [num(4, 0), num(5, 1), num(6, 2)], false);
    const h = tbl.hand!;
    const dealt = () => h.players.map((p) => p.cards.length);
    expect(actorId(h)).toBeNull();
    expect(() => g.act(ids[0], 'flip')).toThrow(/deal/);
    expect(() => g.act(ids[0], 'bank')).toThrow(/deal/);
    clock.advance(DEAL_CARD_MS);
    g.tick();
    expect(dealt()).toEqual([1, 0, 0]);
    expect(tbl.turnDeadline).toBeNull();
    clock.advance(DEAL_CARD_MS);
    g.tick();
    clock.advance(DEAL_CARD_MS);
    g.tick();
    expect(dealt()).toEqual([1, 1, 1]);
    expect(h.events.every((e) => e.dealt)).toBe(true);
    expect(h.dealing).toBeNull();
    expect(actorId(h)).toBe(ids[0]);
    expect(tbl.turnDeadline).not.toBeNull();
  });

  it('deals the first card as soon as the hand starts', () => {
    const { g, ids } = setup(2);
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.deal(ids[0]);
    const h = g.s.tables[t.id].hand!;
    expect(h.events.filter((e) => e.dealt)).toHaveLength(1);
  });

  it('resolves a snowball dealt in the opening deal before dealing on', () => {
    const { g, ids, clock } = setup(3);
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.joinTable(ids[2], t.code);
    g.deal(ids[0]);
    const tbl = g.s.tables[t.id];
    const h = tbl.hand!;
    // Seat 0 is dealt a snowball and throws it at seat 2, who flips 1, 2, 3; then seats 1 and 2 are dealt.
    rigDeal(g, t.id, clock, [{ id: 7000, kind: 'snowball', value: 0 }, ...[1, 2, 3, 8, 9, 10].map(num)], false);
    clock.advance(DEAL_CARD_MS);
    g.tick();
    expect(h.pending).toEqual({ playerId: ids[0], card: 'snowball' });
    expect(actorId(h)).toBe(ids[0]);
    expect(tbl.turnDeadline).not.toBeNull();
    // Dealing waits for the target pick.
    clock.advance(DEAL_CARD_MS * 3);
    g.tick();
    expect(h.players[1].cards).toHaveLength(0);
    g.act(ids[0], 'target', ids[2]);
    // The next card waits for the snowball to land first.
    clock.advance(FLIGHT_STEP_MS);
    for (let i = 0; i < 2; i++) { clock.advance(SNOWBALL_FLIP_MS); g.tick(); }
    expect(h.throwing).toBeNull();
    expect(h.players[2].cards.map((c) => c.value)).toEqual([1, 2, 3]);
    expect(h.dealing).not.toBeNull();
    clock.advance(DEAL_CARD_MS);
    g.tick();
    clock.advance(DEAL_CARD_MS);
    g.tick();
    expect(h.players[1].cards.map((c) => c.value)).toEqual([8]);
    expect(h.players[2].cards.map((c) => c.value)).toEqual([1, 2, 3, 9]);
    expect(h.dealing).toBeNull();
    // Seat 0 (who only holds a discarded snowball) takes the first turn and can't bank yet.
    expect(actorId(h)).toBe(ids[0]);
    expect(() => g.act(ids[0], 'bank')).toThrow(/number/);
  });

  it('flips a snowball target\'s cards one at a time', () => {
    const { g, ids, clock } = setup(2);
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.deal(ids[0]);
    const tbl = g.s.tables[t.id];
    const h = tbl.hand!;
    rigDeal(g, t.id, clock, [num(10, 0), num(11, 1), { id: 6000, kind: 'snowball', value: 0 }, num(1, 2), num(2, 3), num(3, 4)]);
    const thrower = actorId(h)!;
    const target = ids.find((id) => id !== thrower)!;
    const targetCards = () => h.players.find((p) => p.id === target)!.cards.length;
    g.act(thrower, 'flip');
    g.act(thrower, 'target', target);
    expect(targetCards()).toBe(2);
    expect(tbl.turnDeadline).toBeNull();
    expect(() => g.act(target, 'flip')).toThrow(/snowball/);
    // The second card waits for the snowball to land, then the usual gap; the third only the usual gap.
    clock.advance(FLIGHT_STEP_MS + SNOWBALL_FLIP_MS - 1);
    g.tick();
    expect(targetCards()).toBe(2);
    clock.advance(1);
    g.tick();
    expect(targetCards()).toBe(3);
    clock.advance(SNOWBALL_FLIP_MS);
    g.tick();
    expect(targetCards()).toBe(4);
    expect(h.throwing).toBeNull();
    expect(actorId(h)).toBe(target);
    expect(tbl.turnDeadline).not.toBeNull();
  });

  it('auto-acts when the turn timer expires', () => {
    const { g, ids, clock } = setup(2);
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.deal(ids[0]);
    rigDeal(g, t.id, clock, [num(4, 0), num(5, 1)]);
    const before = g.s.tables[t.id].hand!.events.length;
    clock.advance(21_000);
    g.tick();
    expect(g.s.tables[t.id].hand!.events.length).toBeGreaterThan(before);
    expect(g.s.tables[t.id].hand!.events.at(-1)!.auto).toBe(true);
  });

  it('finish mode: buzzer lets the current hand finish, plays the hand-end summary, then closes the table and ends the round', () => {
    const { g, ids, clock } = setup();
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.deal(ids[0]);
    clock.advance(15 * 60_000 + 1);
    g.tick();
    expect(g.currentRound()!.status).toBe('ending');
    expect(g.s.tables[t.id].closing).toBe(true);
    playHand(g, t.id, clock);
    const tbl = g.s.tables[t.id];
    expect(tbl).toBeDefined();
    expect(tbl.closing).toBe(true);
    expect(tbl.handEndedAt).not.toBeNull();
    expect(tbl.nextHandAt! - tbl.handEndedAt!).toBe(summaryTotalMs(2));
    expect(g.s.rounds[0].status).toBe('ending');
    expect(g.s.results.length).toBe(2);
    clock.advance(tbl.nextHandAt! - clock.now() - 1);
    g.tick();
    expect(g.s.tables[t.id]).toBeDefined();
    expect(g.s.rounds[0].status).toBe('ending');
    clock.advance(1);
    g.tick();
    expect(g.s.tables[t.id]).toBeUndefined();
    expect(g.s.rounds[0].status).toBe('ended');
    expect(g.s.players[ids[0]].tableId).toBeNull();
  });

  it('finish mode: closing hand with 7-card jackpot plays celebration and summary before ending round', () => {
    const { g, ids, clock } = setup(2);
    g.updateSettings({ roundMinutes: 1 });
    const r = g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.deal(ids[0]);
    const h = g.s.tables[t.id].hand!;
    const order = [1, 8, 2, 9, 3, 10, 4, 11, 5, 12, 6, 0, 7];
    clock.advance(50_000);
    rigDeal(g, t.id, clock, order.map(num));
    clock.advance(r.endsAt - clock.now());
    g.tick();
    expect(g.s.tables[t.id].closing).toBe(true);
    for (let i = 2; i < order.length; i++) g.act(actorId(h)!, 'flip');
    expect(h.players[0].status).toBe('full');
    const tbl = g.s.tables[t.id];
    expect(tbl).toBeDefined();
    expect(tbl.handEndedAt! - clock.now()).toBe(FULLY_LOADED_CELEBRATION_MS);
    expect(tbl.nextHandAt! - tbl.handEndedAt!).toBe(summaryTotalMs(2));
    const tv = g.tableView(t.id)!;
    expect(tv.closing).toBe(true);
    expect(tv.handEndedAt).toBe(tbl.handEndedAt);
    expect(tv.nextHandAt).toBe(tbl.nextHandAt);
    expect(() => g.revealScores()).toThrow(/Wait for the last/);
    clock.advance(tbl.nextHandAt! - clock.now() - 1);
    g.tick();
    expect(g.s.tables[t.id]).toBeDefined();
    expect(g.s.rounds[0].status).toBe('ending');
    g.dirty.urgent = false;
    clock.advance(1);
    g.tick();
    expect(g.s.tables[t.id]).toBeUndefined();
    expect(g.s.rounds[0].status).toBe('ended');
    expect(g.dirty.urgent).toBe(true);
  });

  it('finish mode: closing hand ending on a bust waits for final fx and summary before ending round', () => {
    const { g, ids, clock } = setup(2);
    g.updateSettings({ roundMinutes: 1 });
    const r = g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.deal(ids[0]);
    const h = g.s.tables[t.id].hand!;
    clock.advance(50_000);
    rigDeal(g, t.id, clock, [5, 7, 7].map(num));
    clock.advance(r.endsAt - clock.now());
    g.tick();
    expect(g.s.tables[t.id].closing).toBe(true);
    g.act(actorId(h)!, 'bank');
    g.act(actorId(h)!, 'flip');
    expect(h.ended).toBe(true);
    expect(h.players[1].status).toBe('busted');
    const tbl = g.s.tables[t.id];
    expect(tbl.handEndedAt! - clock.now()).toBe(FINAL_FX_MS);
    expect(tbl.nextHandAt! - tbl.handEndedAt!).toBe(summaryTotalMs(2));
    clock.advance(tbl.nextHandAt! - clock.now());
    g.tick();
    expect(g.s.tables[t.id]).toBeUndefined();
    expect(g.s.rounds[0].status).toBe('ended');
  });

  it('finish mode: timer expiring mid-celebration keeps the summary running and closes instead of dealing next hand', () => {
    const { g, ids, clock } = setup(2);
    g.updateSettings({ roundMinutes: 1 });
    const r = g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.deal(ids[0]);
    const h = g.s.tables[t.id].hand!;
    const order = [1, 8, 2, 9, 3, 10, 4, 11, 5, 12, 6, 0, 7];
    rigDeal(g, t.id, clock, order.map(num));
    clock.advance(r.endsAt - clock.now() - 1000);
    for (let i = 2; i < order.length; i++) g.act(actorId(h)!, 'flip');
    const tbl = g.s.tables[t.id];
    const origEndedAt = tbl.handEndedAt!;
    const origNextHandAt = tbl.nextHandAt!;
    clock.advance(1000);
    g.tick();
    expect(r.status).toBe('ending');
    expect(tbl.closing).toBe(true);
    expect(tbl.handEndedAt).toBe(origEndedAt);
    expect(tbl.nextHandAt).toBe(origNextHandAt);
    clock.advance(origNextHandAt - clock.now() - 1);
    g.tick();
    expect(g.s.tables[t.id]).toBeDefined();
    expect(tbl.handNo).toBe(1);
    clock.advance(1);
    g.tick();
    expect(g.s.tables[t.id]).toBeUndefined();
    expect(r.status).toBe('ended');
  });

  it('finish mode: ending a round paused during a hand-end summary finishes with a countdown', () => {
    const { g, ids, clock } = setup(2);
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.deal(ids[0]);
    playHand(g, t.id, clock);
    g.pause();
    clock.advance(60_000);
    g.endRound();
    const tbl = g.s.tables[t.id];
    expect(g.currentRound()!.status).toBe('ending');
    expect(tbl.closing).toBe(true);
    expect(tbl.nextHandAt).toBe(clock.now() + SUMMARY_COUNTDOWN_MS);
    clock.advance(SUMMARY_COUNTDOWN_MS - 1);
    g.tick();
    expect(g.s.tables[t.id]).toBeDefined();
    clock.advance(1);
    g.tick();
    expect(g.s.tables[t.id]).toBeUndefined();
    expect(g.s.rounds[0].status).toBe('ended');
  });

  it('finish mode: waiting tables close immediately on endRound', () => {
    const { g, ids } = setup(2);
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.endRound();
    expect(g.s.tables[t.id]).toBeUndefined();
    expect(g.s.rounds[0].status).toBe('ended');
  });

  it('discard mode: closes mid-summary tables immediately on endRound', () => {
    const { g, ids, clock } = setup(2);
    g.updateSettings({ buzzer: 'discard' });
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.deal(ids[0]);
    playHand(g, t.id, clock);
    expect(g.s.tables[t.id].hand!.ended).toBe(true);
    g.endRound();
    expect(g.s.tables[t.id]).toBeUndefined();
    expect(g.s.rounds[0].status).toBe('ended');
    expect(g.s.results).toHaveLength(2);
  });

  it('card colors setting is validated and shared publicly', () => {
    const { g } = setup();
    expect(g.publicState().settings.cardColors).toBe('mixed');
    g.updateSettings({ cardColors: 'green' });
    expect(g.publicState().settings.cardColors).toBe('green');
    expect(() => g.updateSettings({ cardColors: 'blue' as never })).toThrow(/card colors/);
  });

  it('resetSettings restores defaults but keeps players and results', () => {
    const { g, ids } = setup();
    g.updateSettings({ roundMinutes: 42, cardColors: 'red', departments: ['Only One'] });
    g.s.results.push({ roundId: 1, tableId: 'x', handNo: 1, playerId: ids[0], points: 5, busted: false });
    g.resetSettings();
    expect(g.s.settings).toEqual(DEFAULT_SETTINGS);
    expect(g.s.settings).not.toBe(DEFAULT_SETTINGS);
    expect(Object.keys(g.s.players)).toHaveLength(ids.length);
    expect(g.s.results).toHaveLength(1);
  });

  it('discard mode: buzzer closes tables immediately', () => {
    const { g, ids } = setup();
    g.updateSettings({ buzzer: 'discard' });
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.deal(ids[0]);
    g.endRound();
    expect(g.s.tables[t.id]).toBeUndefined();
    expect(g.s.rounds[0].status).toBe('ended');
    expect(g.s.results).toHaveLength(0);
  });

  it('final round seats the top N at a Champions Table they cannot leave', () => {
    const { g, ids } = setup(6);
    g.updateSettings({ finalTableSize: 3 });
    g.s.rounds.push({ id: 1, final: false, status: 'ended', startedAt: 0, endsAt: 0 });
    ids.forEach((id, i) => g.s.results.push({ roundId: 1, tableId: 'x', handNo: 1, playerId: id, points: i * 10, busted: false }));
    g.startRound(true);
    const champ = Object.values(g.s.tables).find((t) => t.isChampions)!;
    expect(champ.seats).toEqual([ids[5], ids[4], ids[3]]);
    expect(champ.leaderId).toBe(ids[5]);
    expect(() => g.leaveTable(ids[5])).toThrow(/Champions/);
    expect(() => g.joinTable(ids[0], champ.code)).toThrow(/invite/);
    const other = g.createTable(ids[0]);
    expect(other.isChampions).toBe(false);
  });

  it('pause freezes the clock; resume restores remaining time', () => {
    const { g, clock } = setup();
    const r = g.startRound(false);
    clock.advance(60_000);
    g.pause();
    clock.advance(10 * 60_000);
    g.tick();
    expect(r.status).toBe('paused');
    g.resume();
    expect(r.endsAt - clock.now()).toBe(14 * 60_000);
  });

  it('leader leaving passes leadership; leaving mid-hand forfeits', () => {
    const { g, ids, clock } = setup(3);
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.joinTable(ids[2], t.code);
    g.deal(ids[0]);
    rigDeal(g, t.id, clock, [num(4, 0), num(5, 1), num(6, 2)]);
    g.leaveTable(ids[0]);
    const tt = g.s.tables[t.id];
    expect(tt.leaderId).toBe(ids[1]);
    expect(tt.hand!.players[0].status).toBe('busted');
    expect(actorId(tt.hand!)).toBe(ids[1]);
  });

  it('admin remove player drops their scores', () => {
    const { g, ids } = setup(2);
    g.s.results.push({ roundId: 1, tableId: 'x', handNo: 1, playerId: ids[0], points: 50, busted: false });
    g.adminRemovePlayer(ids[0]);
    expect(g.s.results).toHaveLength(0);
    expect(g.publicState().playerCount).toBe(1);
  });

  it('survives a JSON round-trip (restart)', () => {
    const { g, ids } = setup(2);
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.deal(ids[0]);
    const g2 = new Game(JSON.parse(JSON.stringify(g.s)));
    expect(g2.s.tables[t.id].hand!.players).toHaveLength(2);
    expect(g2.s.players[ids[0]].connected).toBe(false);
    expect(g2.tableView(t.id)!.seats).toHaveLength(2);
  });

  it('keeps a round off the public leaderboards until the host reveals it', () => {
    const { g, ids, clock } = setup(2);
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.deal(ids[0]);
    playHand(g, t.id, clock);
    const total = (gg: Game) => gg.publicState().leaderboard.reduce((a, x) => a + x.total + x.hands, 0);
    expect(g.s.results.length).toBe(2);
    expect(total(g)).toBe(0); // hidden while the round runs
    expect(g.meView(ids[0])!.roundSummary).toBeNull();

    expect(() => g.revealScores()).toThrow(/End the round/);
    g.endRound();
    clock.advance(g.s.tables[t.id].nextHandAt! - clock.now());
    g.tick();
    expect(g.s.rounds[0].status).toBe('ended');
    const sum = g.meView(ids[0])!.roundSummary!;
    expect(sum).toMatchObject({ roundId: 1, hands: 1, provisional: false, mode: 'hybrid' });
    expect(total(g)).toBe(0); // still hidden after the round ends

    g.dirty.urgent = false;
    g.revealScores();
    expect(g.dirty.urgent).toBe(true);
    expect(() => g.revealScores()).toThrow(/under way/);
    clock.advance(REVEAL_COUNTDOWN_MS - 1);
    g.tick();
    expect(total(g)).toBe(0); // drumroll
    clock.advance(1);
    g.tick();
    expect(g.s.rounds[0].revealed).toBe(true);
    expect(total(g)).toBeGreaterThan(0);
    expect(() => g.revealScores()).toThrow(/already revealed/);

    // Starting the next round clears the summary.
    g.startRound(false);
    expect(g.meView(ids[0])!.roundSummary).toBeNull();
  });

  it('starting the next round reveals an unrevealed one; old saves count as revealed', () => {
    const { g, ids, clock } = setup(2);
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.deal(ids[0]);
    playHand(g, t.id, clock);
    g.endRound();
    clock.advance(g.s.tables[t.id].nextHandAt! - clock.now());
    g.tick();
    expect(g.s.rounds[0].revealed).toBe(false);
    const saved = JSON.parse(JSON.stringify(g.s));
    g.startRound(false);
    expect(g.s.rounds[0].revealed).toBe(true);
    expect(g.publicState().leaderboard.some((x) => x.hands > 0)).toBe(true);

    delete saved.rounds[0].revealed;
    const g2 = new Game(saved);
    expect(g2.s.rounds[0].revealed).toBe(true);
  });

  it('multiplies Champions Table final round scores by 3x on leaderboard and round summary, keeping in-table points raw', () => {
    const { g, ids, clock } = setup(4);
    g.updateSettings({ finalTableSize: 2 });

    // Round 1: all 4 players at one table establish top 2 (ids[0] and ids[1]).
    g.startRound(false);
    const t1 = g.createTable(ids[0]);
    ids.slice(1).forEach((id) => g.joinTable(id, t1.code));
    g.deal(ids[0]);
    rigDeal(g, t1.id, clock, [12, 11, 2, 1].map(num));
    for (let i = 0; i < 4; i++) g.act(ids[i], 'bank');
    g.endRound();
    clock.advance(g.s.tables[t1.id].nextHandAt! - clock.now());
    g.tick();
    g.revealScores();
    clock.advance(REVEAL_COUNTDOWN_MS);
    g.tick();

    // Round 2 (Final): Champions Table (ids[0], ids[1]) and regular table (ids[2], ids[3]) score identical raw points.
    g.startRound(true);
    const champ = Object.values(g.s.tables).find((t) => t.isChampions)!;
    expect(champ.seats).toEqual([ids[0], ids[1]]);
    const reg = g.createTable(ids[2]);
    g.joinTable(ids[3], reg.code);

    g.deal(ids[0]);
    rigDeal(g, champ.id, clock, [9, 6].map(num));
    g.act(ids[0], 'bank');
    g.act(ids[1], 'bank');

    g.deal(ids[2]);
    rigDeal(g, reg.id, clock, [9, 6].map(num));
    g.act(ids[2], 'bank');
    g.act(ids[3], 'bank');

    const r2Results = g.s.results.filter((r) => r.roundId === 2);
    expect(r2Results.filter((r) => r.tableId === champ.id).every((r) => r.isChampions === true)).toBe(true);
    expect(r2Results.filter((r) => r.tableId === reg.id).every((r) => r.isChampions === false)).toBe(true);

    // In-table running scoreboard stays raw (unmultiplied) during play.
    expect(g.tableView(champ.id)!.seats.map((s) => s.roundPoints)).toEqual([9, 6]);
    expect(g.tableView(reg.id)!.seats.map((s) => s.roundPoints)).toEqual([9, 6]);

    g.endRound();
    const wait = Math.max(g.s.tables[champ.id].nextHandAt!, g.s.tables[reg.id].nextHandAt!) - clock.now();
    clock.advance(wait);
    g.tick();
    expect(g.s.rounds[1].status).toBe('ended');

    // End-of-round summaries show 3x multiplier for Champions Table and none for regular table.
    expect(g.meView(ids[0])!.roundSummary).toMatchObject({
      roundId: 2, final: true, rawPoints: 9, average: 3, multiplier: 3,
      tables: [{ place: 1, of: 2, rawPoints: 9, points: 10 }], points: 39,
    });
    expect(g.meView(ids[2])!.roundSummary).toMatchObject({
      roundId: 2, final: true, rawPoints: 9, average: 3,
      tables: [{ place: 1, of: 2, rawPoints: 9, points: 10 }], points: 13,
    });
    expect(g.meView(ids[2])!.roundSummary!.multiplier).toBeUndefined();

    // After reveal, final leaderboard and persisted JSON round-trip retain 3x vs 1x scores.
    g.revealScores();
    clock.advance(REVEAL_COUNTDOWN_MS);
    g.tick();
    const byId = Object.fromEntries(g.publicState().leaderboard.map((p) => [p.id, p]));
    expect(byId[ids[0]].rounds).toEqual({ 1: 14, 2: 39 });
    expect(byId[ids[0]].total).toBe(53);
    expect(byId[ids[1]].rounds).toEqual({ 1: 8.7, 2: 21 });
    expect(byId[ids[1]].total).toBe(29.7);
    expect(byId[ids[2]].rounds).toEqual({ 1: 3.7, 2: 13 });
    expect(byId[ids[2]].total).toBe(16.7);
    expect(byId[ids[3]].rounds).toEqual({ 1: 0.3, 2: 7 });
    expect(byId[ids[3]].total).toBe(7.3);

    const g2 = new Game(JSON.parse(JSON.stringify(g.s)));
    expect(g2.publicState().leaderboard).toEqual(g.publicState().leaderboard);
  });

  it('rejects prototype keys and ignores Object.prototype properties', () => {
    const { g } = setup(1);
    for (const bad of ['__proto__', 'constructor', 'toString']) {
      expect(g.hasPlayer(bad)).toBe(false);
      expect(g.playerIdByToken(bad)).toBeNull();
      expect(g.meView(bad)).toBeNull();
      expect(g.tableView(bad)).toBeNull();
      expect(() => g.player(bad)).toThrow(/not found/);
      expect(() => g.setConnected(bad, true)).not.toThrow();
    }
    expect(({} as Record<string, unknown>).connected).toBeUndefined();
    expect(({} as Record<string, unknown>).tableId).toBeUndefined();
  });

  it('authenticates reconnects via secret player token without leaking tokens in views', () => {
    const g = new Game(emptyStore());
    const p1 = g.join('Alice', DEFAULT_SETTINGS.departments[0]);
    const p2 = g.join('Bob', DEFAULT_SETTINGS.departments[0]);
    g.startRound(false);
    const t = g.createTable(p1.id);
    g.joinTable(p2.id, t.code);

    expect(p1.token).toMatch(/^[0-9a-f]{64}$/);
    expect(g.playerIdByToken(p1.token)).toBe(p1.id);
    expect(g.playerIdByToken(p1.id)).toBeNull();

    const viewsJson = JSON.stringify([g.publicState(), g.meView(p1.id), g.tableView(t.id), g.adminState()]);
    expect(viewsJson).not.toContain(p1.token);
    expect(viewsJson).not.toContain(p2.token);

    // Legacy JSON save without token gets backfilled on load.
    const saved = JSON.parse(JSON.stringify(g.s));
    delete saved.players[p1.id].token;
    const restored = new Game(saved);
    const backfilled = restored.player(p1.id).token;
    expect(backfilled).toMatch(/^[0-9a-f]{64}$/);
    expect(restored.playerIdByToken(backfilled)).toBe(p1.id);
    expect(restored.playerIdByToken(p1.id)).toBeNull();

    // Token invalidation on adminRemovePlayer and reset.
    restored.adminRemovePlayer(p1.id);
    expect(restored.playerIdByToken(backfilled)).toBeNull();
    expect(restored.playerIdByToken(p2.token)).toBe(p2.id);
    restored.reset();
    expect(restored.playerIdByToken(p2.token)).toBeNull();
  });

  it('allows kick only at waiting normal tables, blocking Champions Table and active hands', () => {
    const { g, ids } = setup(4);
    g.startRound(false);
    const t = g.createTable(ids[0]);
    g.joinTable(ids[1], t.code);
    g.joinTable(ids[2], t.code);
    g.kickFromTable(ids[0], ids[2]);
    expect(g.s.tables[t.id].seats).toEqual([ids[0], ids[1]]);

    g.deal(ids[0]);
    expect(() => g.kickFromTable(ids[0], ids[1])).toThrow(/before the hand is dealt/);
    g.endRound();
    // Close remaining table by finishing its hand or removing it.
    g.adminRemoveTable(t.id);

    // Champions Table cannot kick even while waiting.
    g.updateSettings({ finalTableSize: 2 });
    g.s.results.push(
      { roundId: 1, tableId: 'x', handNo: 1, playerId: ids[0], points: 20, busted: false },
      { roundId: 1, tableId: 'x', handNo: 1, playerId: ids[1], points: 10, busted: false },
    );
    g.startRound(true);
    const champ = Object.values(g.s.tables).find((x) => x.isChampions)!;
    expect(champ.status).toBe('waiting');
    expect(() => g.kickFromTable(champ.leaderId, champ.seats[1])).toThrow(/Champions Table/);
  });

  it('enforces maxPlayers, maxTables, input sanitization, and configurable eventTitle', () => {
    const g = new Game(emptyStore());
    g.maxPlayers = 2;
    g.maxTables = 1;

    // Invisible-only name rejected; control/zero-width/bidi chars stripped.
    expect(() => g.join('\u200B\u202E\u0007  ', DEFAULT_SETTINGS.departments[0])).toThrow(/enter a name/);
    const p1 = g.join('Ali\u200Bce\u202E\x00  ', DEFAULT_SETTINGS.departments[0]);
    expect(p1.name).toBe('Alice');
    const p2 = g.join('Bob', DEFAULT_SETTINGS.departments[0]);
    expect(() => g.join('Carol', DEFAULT_SETTINGS.departments[0])).toThrow(/full/);

    g.startRound(false);
    g.createTable(p1.id);
    expect(() => g.createTable(p2.id)).toThrow(/Too many open tables/);

    g.updateSettings({ eventTitle: '  Winter\u200B Fest  ' });
    expect(g.publicState().settings.eventTitle).toBe('Winter Fest');
    expect(() => g.updateSettings({ eventTitle: '\u200B  ' })).toThrow(/1-40/);
    expect(() => g.updateSettings({ eventTitle: 'x'.repeat(41) })).toThrow(/1-40/);

    g.resetSettings();
    expect(g.publicState().settings.eventTitle).toBe(DEFAULT_SETTINGS.eventTitle);
  });
});
