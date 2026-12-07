import { describe, expect, it } from 'vitest';
import type { Card, HandState } from '../shared/types';
import { buildDeck } from '../server/game/deck';
import {
  actorId, autoAct, autoFlipping, bank, collectCards, continueDeal, continueThrow, flip, forfeit, newHand, playOn,
  scoreOf, startDeal, FULLY_LOADED_BONUS,
} from '../server/game/engine';

let nextId = 1000;
const n = (value: number): Card => ({ id: nextId++, kind: 'number', value });
const sp = (kind: Card['kind'], value = 0): Card => ({ id: nextId++, kind, value });
/** Build a deck that draws cards in the given order. */
const stack = (...cards: Card[]) => cards.slice().reverse();
const rng0 = () => 0;
/** Flip every remaining card of a thrown snowball. */
const land = (h: HandState) => { while (h.throwing) continueThrow(h); };

describe('deck', () => {
  it('has 79 number cards and 15 specials', () => {
    const d = buildDeck();
    const count = (kind: Card['kind']) => d.filter((c) => c.kind === kind).length;
    expect(count('number')).toBe(79);
    expect(d.filter((c) => c.kind === 'gift').map((c) => c.value).sort((a, b) => a - b))
      .toEqual([2, 4, 6, 8, 10]);
    expect(count('snowball')).toBe(3);
    expect(count('mistletoe')).toBe(3);
    expect(count('frostbite')).toBe(3);
    expect(count('eggnog')).toBe(1);
    expect(d).toHaveLength(94);
    expect(new Set(d.map((c) => c.id)).size).toBe(94);
  });
});

describe('turns and banking', () => {
  it('rotates turns among active players and ends when all bank', () => {
    const h = newHand(['a', 'b'], 0, stack(n(3), n(5), n(7)));
    expect(flip(h, 'a').ok).toBe(true);
    expect(flip(h, 'a').ok).toBe(false); // not a's turn
    expect(flip(h, 'b').ok).toBe(true);
    expect(bank(h, 'a').ok).toBe(true);
    expect(h.turn).toBe(1);
    expect(flip(h, 'b').ok).toBe(true); // b alone keeps flipping
    expect(bank(h, 'b').ok).toBe(true);
    expect(h.ended).toBe(true);
    expect(scoreOf(h.players[0])).toBe(3);
    expect(scoreOf(h.players[1])).toBe(12);
  });

  it('requires a number card before banking', () => {
    const h = newHand(['a', 'b'], 0, stack(sp('gift', 4)));
    expect(bank(h, 'a').ok).toBe(false);
  });

  it('starts at the dealer offset', () => {
    expect(newHand(['a', 'b', 'c'], 4).turn).toBe(1);
  });
});

describe('busting', () => {
  it('busts on a duplicate number and scores 0', () => {
    const h = newHand(['a'], 0, stack(n(5), n(5)));
    flip(h, 'a');
    flip(h, 'a');
    expect(h.players[0].status).toBe('busted');
    expect(scoreOf(h.players[0])).toBe(0);
    expect(h.ended).toBe(true);
  });

  it('mistletoe saves one bust and is used up', () => {
    const h = newHand(['a'], 0, stack(sp('mistletoe'), n(5), n(5), n(5)));
    flip(h, 'a');
    flip(h, 'a');
    flip(h, 'a');
    expect(h.players[0].status).toBe('active');
    expect(h.events.at(-1)!.kind).toBe('saved');
    expect(h.players[0].cards.map((c) => c.kind)).toEqual(['number']);
    flip(h, 'a');
    expect(h.players[0].status).toBe('busted');
  });

  it('mistletoes stack: each one saves one bust', () => {
    const h = newHand(['a'], 0, stack(sp('mistletoe'), sp('mistletoe'), n(5), n(5), n(5), n(5)));
    flip(h, 'a');
    flip(h, 'a');
    expect(h.players[0].cards.map((c) => c.kind)).toEqual(['mistletoe', 'mistletoe']);
    expect(h.events.at(-1)!.kind).toBe('add');
    flip(h, 'a');
    flip(h, 'a');
    expect(h.events.at(-1)!.kind).toBe('saved');
    expect(h.players[0].cards.map((c) => c.kind)).toEqual(['mistletoe', 'number']);
    flip(h, 'a');
    expect(h.events.at(-1)!.kind).toBe('saved');
    expect(h.players[0].cards.map((c) => c.kind)).toEqual(['number']);
    flip(h, 'a');
    expect(h.players[0].status).toBe('busted');
  });
});

describe('scoring', () => {
  it('eggnog doubles numbers, gifts add after', () => {
    const h = newHand(['a'], 0, stack(n(4), sp('eggnog'), n(6), sp('gift', 6)));
    for (let i = 0; i < 4; i++) flip(h, 'a');
    bank(h, 'a');
    expect(scoreOf(h.players[0])).toBe((4 + 6) * 2 + 6);
  });

  it('7 different numbers is fully loaded: ends the hand with a bonus', () => {
    const h = newHand(['a', 'b'], 0, stack(n(1), n(9), n(2), n(3), n(4), n(5), n(6), n(7)));
    // a flips every turn, b banks after first flip
    flip(h, 'a'); flip(h, 'b'); flip(h, 'a');
    expect(bank(h, 'b').ok).toBe(true);
    for (let i = 0; i < 4; i++) flip(h, 'a');
    expect(h.ended).toBe(false); // 6 different numbers is not enough
    flip(h, 'a');
    expect(h.ended).toBe(true);
    expect(h.players[0].status).toBe('full');
    expect(h.events.at(-1)!.kind).toBe('full');
    expect(scoreOf(h.players[0])).toBe(1 + 2 + 3 + 4 + 5 + 6 + 7 + FULLY_LOADED_BONUS);
    expect(scoreOf(h.players[1])).toBe(9);
  });

  it('fully loaded banks players who were still active', () => {
    const h = newHand(['a', 'b'], 0, stack(
      n(1), n(9), n(2), n(8), n(3), n(7), n(4), n(6), n(5), n(10), n(6), n(11), n(7)));
    for (let i = 0; i < 13 && !h.ended; i++) flip(h, i % 2 === 0 ? 'a' : 'b');
    expect(h.players[0].status).toBe('full');
    expect(h.players[1].status).toBe('banked');
    expect(scoreOf(h.players[1])).toBe(9 + 8 + 7 + 6 + 10 + 11);
  });
});

describe('snowball', () => {
  it('lets the flipper throw a card at another active player, who flips 3 cards', () => {
    const h = newHand(['a', 'b', 'c'], 0, stack(sp('snowball'), n(8), n(2), sp('gift', 10)));
    flip(h, 'a');
    expect(h.pending).toEqual({ playerId: 'a', card: 'snowball' });
    expect(flip(h, 'b').ok).toBe(false);
    expect(playOn(h, 'a', 'nobody').ok).toBe(false);
    expect(playOn(h, 'a', 'c').ok).toBe(true);
    // Cards land one at a time; nobody can act until the last one.
    expect(h.players[2].cards.map((c) => c.value)).toEqual([8]);
    expect(h.throwing).toMatchObject({ targetId: 'c', byId: 'a', left: 2 });
    expect(flip(h, 'b').ok).toBe(false);
    continueThrow(h);
    expect(h.players[2].cards.map((c) => c.value)).toEqual([8, 2]);
    continueThrow(h);
    expect(h.throwing).toBeNull();
    expect(h.players[2].cards.map((c) => c.value)).toEqual([8, 2, 10]);
    expect(h.events.filter((e) => e.kind === 'thrown')).toHaveLength(3);
    expect(h.turn).toBe(1);
  });

  it('logs the throw before the target flips, and numbers every event', () => {
    const h = newHand(['a', 'b'], 0, stack(sp('snowball'), n(8), n(2), n(3)));
    flip(h, 'a');
    playOn(h, 'a', 'b');
    land(h);
    expect(h.events.map((e) => e.kind)).toEqual(['snowball', 'throw', 'thrown', 'thrown', 'thrown']);
    expect(h.events[1]).toMatchObject({ playerId: 'b', byId: 'a' });
    expect(h.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  it('can make the target bust, which stops the flips early', () => {
    const h = newHand(['a', 'b'], 1, stack(n(8), sp('snowball'), n(3), n(8), n(5)));
    flip(h, 'b');
    flip(h, 'a');
    playOn(h, 'a', 'b');
    land(h);
    expect(h.players[1].status).toBe('busted');
    expect(h.players[1].cards.map((c) => c.value)).toEqual([8, 3]);
    expect(h.deck.map((c) => c.value)).toEqual([5]); // third card never drawn
  });

  it('stops early when the target becomes fully loaded', () => {
    const h = newHand(['a', 'b'], 1, stack(
      n(1), n(2), n(3), n(4), n(5), n(6), n(7), n(8), n(9), n(10), sp('snowball'), n(11), n(12), n(0)));
    for (let i = 0; i < 5; i++) { flip(h, 'b'); flip(h, 'a'); } // a: 2,4,6,8,10  b: 1,3,5,7,9
    flip(h, 'b'); // b flips the snowball
    playOn(h, 'b', 'a'); // a flips 11, 12: seven different numbers
    land(h);
    expect(h.players[0].status).toBe('full');
    expect(h.ended).toBe(true);
    expect(h.deck.map((c) => c.value)).toEqual([0]);
  });

  it('can be thrown at yourself', () => {
    const h = newHand(['a', 'b'], 0, stack(sp('snowball'), n(1), n(2), n(3), n(4)));
    flip(h, 'a');
    expect(playOn(h, 'a', 'a').ok).toBe(true);
    land(h);
    expect(h.players[0].cards.map((c) => c.value)).toEqual([1, 2, 3]);
    expect(h.events.at(-1)).toMatchObject({ kind: 'thrown', playerId: 'a', byId: 'a' });
    expect(h.turn).toBe(1);
  });

  it('is thrown at the flipper automatically when nobody else is active', () => {
    const h = newHand(['a', 'b'], 0, stack(n(5), n(6), n(7), sp('snowball'), n(1), n(2), n(3), n(4)));
    flip(h, 'a'); flip(h, 'b');
    flip(h, 'a'); // a: 5,7
    bank(h, 'b');
    flip(h, 'a'); // snowball, a is the only one left
    expect(h.pending).toBeNull();
    expect(h.throwing).toMatchObject({ targetId: 'a', byId: 'a' });
    land(h);
    expect(h.players[0].cards.map((c) => c.value)).toEqual([5, 7, 1, 2, 3]);
    expect(h.turn).toBe(0);
  });

  it('auto play throws it at the flipper if everyone else left while it was pending', () => {
    const h = newHand(['a', 'b'], 0, stack(sp('snowball'), n(1), n(2), n(3)));
    flip(h, 'a');
    forfeit(h, 'b');
    autoAct(h, rng0);
    land(h);
    expect(h.players[0].cards.map((c) => c.value)).toEqual([1, 2, 3]);
  });

  it('a snowball flipped during a throw is thrown before the rest of the first throw', () => {
    const h = newHand(['a', 'b', 'c'], 0, stack(sp('snowball'), sp('snowball'), n(1), n(2), n(3), n(4), n(5)));
    flip(h, 'a');
    playOn(h, 'a', 'b'); // b flips the second snowball first
    expect(h.pending).toEqual({ playerId: 'b', card: 'snowball' });
    expect(h.throwing).toMatchObject({ targetId: 'b', left: 2 });
    expect(autoFlipping(h)).toBe(false);
    expect(actorId(h)).toBe('b');
    expect(continueThrow(h)).toBe(false); // the first throw waits
    expect(playOn(h, 'b', 'c').ok).toBe(true);
    expect(h.throwing).toMatchObject({ targetId: 'c', byId: 'b', left: 2 });
    land(h);
    expect(h.players[2].cards.map((c) => c.value)).toEqual([1, 2, 3]);
    expect(h.players[1].cards.map((c) => c.value)).toEqual([4, 5]);
    expect(h.throwStack).toBeNull();
    expect(h.turn).toBe(1);
  });

  it('auto play throws a snowball flipped during a throw, then the throw carries on', () => {
    const h = newHand(['a', 'b'], 0, stack(sp('snowball'), n(1), sp('snowball'), n(2), n(3), n(4), n(5)));
    flip(h, 'a');
    playOn(h, 'a', 'b'); // b: 1
    continueThrow(h); // b flips a snowball
    expect(h.pending).toEqual({ playerId: 'b', card: 'snowball' });
    autoAct(h, rng0); // thrown at a: 2
    land(h); // a: 3, 4, then b: 5
    expect(h.players[0].cards.map((c) => c.value)).toEqual([2, 3, 4]);
    expect(h.players[1].cards.map((c) => c.value)).toEqual([1, 5]);
    expect(h.turn).toBe(1);
  });
});

describe('frostbite', () => {
  it('freezes another player: their cards lock in and they keep their points', () => {
    const h = newHand(['a', 'b', 'c'], 0, stack(n(3), n(7), n(5), sp('frostbite'), n(9)));
    flip(h, 'a'); flip(h, 'b'); flip(h, 'c'); // a:3 b:7 c:5
    flip(h, 'a'); // frostbite
    expect(h.pending).toEqual({ playerId: 'a', card: 'frostbite' });
    expect(flip(h, 'b').ok).toBe(false);
    expect(playOn(h, 'a', 'b').ok).toBe(true);
    expect(h.players[1].status).toBe('frozen');
    expect(h.players[1].cards.map((c) => c.kind)).toEqual(['number', 'frostbite']);
    expect(scoreOf(h.players[1])).toBe(7);
    expect(h.events.at(-1)).toMatchObject({ kind: 'frozen', playerId: 'b', byId: 'a' });
    expect(h.turn).toBe(2); // b is skipped from now on
    flip(h, 'c');
    expect(h.turn).toBe(0);
  });

  it('can be played on yourself while someone else is still in', () => {
    const h = newHand(['a', 'b'], 0, stack(n(6), n(2), sp('frostbite')));
    flip(h, 'a'); flip(h, 'b');
    flip(h, 'a');
    expect(h.pending).toEqual({ playerId: 'a', card: 'frostbite' });
    expect(playOn(h, 'a', 'a').ok).toBe(true);
    expect(h.pending).toBeNull();
    expect(h.players[0].status).toBe('frozen');
    expect(h.players[0].cards.map((c) => c.kind)).toEqual(['number', 'frostbite']);
    expect(scoreOf(h.players[0])).toBe(6);
    expect(h.events.at(-1)).toMatchObject({ kind: 'frozen', playerId: 'a', byId: 'a' });
    expect(h.players[1].status).toBe('active');
    expect(h.turn).toBe(1);
  });

  it('cannot target a player who is out of the hand', () => {
    const h = newHand(['a', 'b', 'c'], 0, stack(n(4), sp('frostbite')));
    flip(h, 'a');
    bank(h, 'b'); // b has no numbers: bank fails
    flip(h, 'b'); // b: frostbite
    playOn(h, 'b', 'a'); // freeze a
    expect(playOn(h, 'c', 'a').ok).toBe(false);
    expect(h.players[0].status).toBe('frozen');
  });

  it('freezes the flipper automatically when nobody else is still in', () => {
    const h = newHand(['a', 'b'], 0, stack(n(3), n(4), n(5), sp('frostbite')));
    flip(h, 'a'); flip(h, 'b');
    bank(h, 'a');
    flip(h, 'b'); // b: 4,5
    flip(h, 'b'); // frostbite, nobody else active
    expect(h.pending).toBeNull();
    expect(h.players[1].status).toBe('frozen');
    expect(scoreOf(h.players[1])).toBe(9);
    expect(h.ended).toBe(true);
  });

  it('flipped during a throw is played before the rest of the throw', () => {
    const h = newHand(['a', 'b', 'c'], 0, stack(sp('snowball'), n(1), sp('frostbite'), n(2)));
    flip(h, 'a');
    playOn(h, 'a', 'b'); // b: 1
    continueThrow(h); // b flips frostbite
    expect(h.pending).toEqual({ playerId: 'b', card: 'frostbite' });
    expect(continueThrow(h)).toBe(false);
    expect(playOn(h, 'b', 'c').ok).toBe(true);
    expect(h.players[2].status).toBe('frozen');
    expect(h.throwing).toMatchObject({ targetId: 'b', left: 1 });
    land(h);
    expect(h.players[1].cards.map((c) => c.value)).toEqual([1, 2]);
    expect(h.turn).toBe(1);
  });

  it('ends the throw if its target freezes themselves', () => {
    const h = newHand(['a', 'b'], 0, stack(sp('snowball'), sp('frostbite'), n(1)));
    flip(h, 'a');
    playOn(h, 'a', 'b');
    playOn(h, 'b', 'b');
    expect(h.players[1].status).toBe('frozen');
    expect(h.throwing).toBeNull();
    expect(h.deck.map((c) => c.value)).toEqual([1]);
    expect(h.turn).toBe(0);
  });

  it('a frozen player with no numbers scores 0', () => {
    const h = newHand(['a', 'b'], 0, stack(sp('frostbite')));
    flip(h, 'a');
    playOn(h, 'a', 'b');
    expect(scoreOf(h.players[1])).toBe(0);
  });

  it('auto play freezes the other player holding the most points', () => {
    const h = newHand(['a', 'b', 'c'], 0, stack(n(1), n(4), n(9), sp('frostbite')));
    flip(h, 'a'); flip(h, 'b'); flip(h, 'c');
    flip(h, 'a');
    autoAct(h, rng0);
    expect(h.players[2].status).toBe('frozen');
    expect(h.events.at(-1)!.auto).toBe(true);
  });

  it('auto play freezes the flipper if everyone else left while it was pending', () => {
    const h = newHand(['a', 'b'], 0, stack(sp('frostbite')));
    flip(h, 'a');
    forfeit(h, 'b');
    autoAct(h, rng0);
    expect(h.players[0].status).toBe('frozen');
    expect(h.ended).toBe(true);
  });
});

describe('auto actions and leaving', () => {
  it('auto flips with no numbers, auto banks otherwise', () => {
    const h = newHand(['a', 'b'], 0, stack(n(2), n(3)));
    autoAct(h, rng0);
    expect(h.players[0].cards).toHaveLength(1);
    autoAct(h, rng0); // b flips
    autoAct(h, rng0); // a banks
    expect(h.players[0].status).toBe('banked');
  });

  it('auto throws a pending snowball', () => {
    const h = newHand(['a', 'b'], 0, stack(sp('snowball'), n(4), n(5), n(6)));
    flip(h, 'a');
    autoAct(h, rng0);
    autoAct(h, rng0); // auto play also lands the rest of the throw
    autoAct(h, rng0);
    expect(h.throwing).toBeNull();
    expect(h.players[1].cards).toHaveLength(3);
  });

  it('forfeit on your turn passes the turn', () => {
    const h = newHand(['a', 'b', 'c'], 0);
    forfeit(h, 'a');
    expect(h.players[0].status).toBe('busted');
    expect(h.turn).toBe(1);
  });

  it('reshuffles the discard pile when the deck runs out', () => {
    const h = newHand(['a'], 0, stack(n(1)), [n(2)]);
    flip(h, 'a');
    flip(h, 'a');
    expect(h.players[0].cards.map((c) => c.value)).toEqual([1, 2]);
    // The shuffle is announced just before the flip it made possible.
    expect(h.events.map((e) => e.kind)).toEqual(['add', 'shuffle', 'add']);
    const { discard } = collectCards(h);
    expect(discard).toHaveLength(2);
  });
});

describe('opening deal', () => {
  /** Start a hand and run its deal until it pauses (target pick or snowball) or finishes. */
  const deal = (h: HandState) => { while (continueDeal(h)); };
  const dealt = (ids: string[], start: number, ...cards: Card[]) => {
    const h = newHand(ids, start, stack(...cards));
    startDeal(h);
    return h;
  };

  it('deals one card to each player from the starting seat, then that seat plays first', () => {
    const h = dealt(['a', 'b', 'c'], 1, n(4), n(5), n(6));
    expect(autoFlipping(h)).toBe(true);
    expect(actorId(h)).toBeNull();
    expect(flip(h, 'b').ok).toBe(false);
    deal(h);
    expect(h.players.map((p) => p.cards.map((c) => c.value))).toEqual([[6], [4], [5]]);
    expect(h.events.every((e) => e.dealt && e.kind === 'add')).toBe(true);
    expect(h.dealing).toBeNull();
    expect(actorId(h)).toBe('b');
  });

  it('pauses for a dealt frostbite, then deals on and skips the frozen player', () => {
    const h = dealt(['a', 'b', 'c'], 0, sp('frostbite'), n(5), n(6));
    deal(h);
    expect(h.pending).toEqual({ playerId: 'a', card: 'frostbite' });
    expect(autoFlipping(h)).toBe(false);
    expect(actorId(h)).toBe('a');
    expect(playOn(h, 'a', 'c').ok).toBe(true);
    expect(h.players[2].status).toBe('frozen');
    deal(h);
    expect(h.players[1].cards.map((c) => c.value)).toEqual([5]);
    expect(h.players[2].cards.map((c) => c.kind)).toEqual(['frostbite']);
    expect(h.deck.map((c) => c.value)).toEqual([6]);
    expect(actorId(h)).toBe('a');
  });

  it('a dealt special that keeps you in leaves you needing a number before banking', () => {
    const h = dealt(['a', 'b'], 0, sp('gift', 4), n(5), n(7));
    deal(h);
    expect(actorId(h)).toBe('a');
    expect(bank(h, 'a').ok).toBe(false);
    // Timeout: with no number yet, the safe default is to flip.
    autoAct(h);
    expect(h.players[0].cards.map((c) => c.value)).toEqual([4, 7]);
  });

  it('a player knocked out during the deal is skipped, and the next player in takes the first turn', () => {
    // 'a' is dealt a snowball, throws it at themselves and busts on the second 5.
    const h = dealt(['a', 'b'], 0, sp('snowball'), n(5), n(5), n(8));
    deal(h);
    playOn(h, 'a', 'a');
    land(h);
    expect(h.players[0].status).toBe('busted');
    expect(h.dealing).not.toBeNull();
    deal(h);
    expect(h.players[1].cards.map((c) => c.value)).toEqual([8]);
    expect(actorId(h)).toBe('b');
  });

  it('autoAct deals the next card while dealing', () => {
    const h = dealt(['a', 'b'], 0, n(3), n(4));
    autoAct(h);
    expect(h.players[0].cards).toHaveLength(1);
    expect(h.dealing).not.toBeNull();
    autoAct(h);
    expect(h.dealing).toBeNull();
  });
});
