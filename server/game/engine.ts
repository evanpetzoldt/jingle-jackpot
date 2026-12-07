// Pure game rules for one hand of Jingle Jackpot. Functions mutate the HandState passed in.
import type { Card, HandEvent, HandPlayer, HandState, TargetCardKind } from '../../shared/types.js';
import { buildDeck, shuffle, type Rng } from './deck.js';

/** Different number cards needed to be "fully loaded": +bonus and the hand ends at once. */
export const FULLY_LOADED_COUNT = 7;
export const FULLY_LOADED_BONUS = 15;
/** Cards a snowball's target must flip. */
export const SNOWBALL_FLIPS = 3;
const MAX_EVENTS = 12;

export type ActionResult = { ok: true } | { ok: false; error: string };

export function newHand(
  playerIds: string[],
  startIdx: number,
  deck: Card[] = shuffle(buildDeck()),
  discard: Card[] = [],
): HandState {
  return {
    deck,
    discard,
    players: playerIds.map((id) => ({ id, cards: [], status: 'active' })),
    turn: playerIds.length ? startIdx % playerIds.length : 0,
    pending: null,
    throwing: null,
    dealing: null,
    ended: playerIds.length === 0,
    events: [],
  };
}

/** Collect every card in play back to the discard pile (call before starting the next hand). */
export function collectCards(h: HandState): { deck: Card[]; discard: Card[] } {
  const discard = h.discard.slice();
  for (const p of h.players) {
    discard.push(...p.cards);
    if (p.bustCard) discard.push(p.bustCard);
  }
  return { deck: h.deck, discard };
}

export const numbersOf = (p: HandPlayer) => p.cards.filter((c) => c.kind === 'number').map((c) => c.value);
const has = (p: HandPlayer, kind: Card['kind']) => p.cards.some((c) => c.kind === kind);

export function scoreOf(p: HandPlayer): number {
  if (p.status === 'busted') return 0;
  const nums = numbersOf(p).reduce((a, b) => a + b, 0);
  const gifts = p.cards.filter((c) => c.kind === 'gift').reduce((a, c) => a + c.value, 0);
  const mult = has(p, 'eggnog') ? 2 : 1;
  return nums * mult + gifts + (p.status === 'full' ? FULLY_LOADED_BONUS : 0);
}

export const currentPlayer = (h: HandState): HandPlayer | undefined => h.players[h.turn];

function pushEvent(h: HandState, e: HandEvent) {
  h.eventSeq = (h.eventSeq ?? 0) + 1;
  h.events.push({ ...e, seq: h.eventSeq });
  if (h.events.length > MAX_EVENTS) h.events.splice(0, h.events.length - MAX_EVENTS);
}

/** Draw the top card for pid, reshuffling the discard pile into a new deck if it ran out. */
function draw(h: HandState, rng: Rng, pid: string): Card {
  if (h.deck.length === 0) {
    h.deck = h.discard.length ? shuffle(h.discard, rng) : shuffle(buildDeck(), rng);
    h.discard = [];
    pushEvent(h, { playerId: pid, kind: 'shuffle' });
  }
  return h.deck.pop()!;
}

function endHand(h: HandState) {
  h.ended = true;
  h.pending = null;
  h.throwing = null;
  h.throwStack = null;
  h.dealing = null;
  for (const p of h.players) if (p.status === 'active') p.status = 'banked';
}

function advance(h: HandState) {
  if (h.ended) return;
  const n = h.players.length;
  if (h.dealing) {
    // Mid-deal: dealing carries on (see continueDeal) unless nobody is left to deal to.
    if (h.dealing.left > 0 && h.players.some((p) => p.status === 'active')) return;
    // Deal done: the first player still in, from the deal's starting seat, takes the first turn.
    h.dealing = null;
    h.turn = (h.turn - 1 + n) % n;
  }
  for (let step = 1; step <= n; step++) {
    const idx = (h.turn + step) % n;
    if (h.players[idx].status === 'active') {
      h.turn = idx;
      return;
    }
  }
  endHand(h);
}

const otherActive = (h: HandState, pid: string) =>
  h.players.filter((p) => p.id !== pid && p.status === 'active');

/** Lock a player's cards in for the rest of the hand. */
function freeze(h: HandState, target: HandPlayer, card: Card, byId: string, auto?: boolean) {
  target.cards.push(card);
  target.status = 'frozen';
  pushEvent(h, { playerId: target.id, kind: 'frozen', card, byId, auto });
}

/** Apply a drawn card to a player. Returns the card kind if the player must now pick a target. */
function applyCard(
  h: HandState, p: HandPlayer, card: Card, byId?: string, auto?: boolean, dealt?: boolean,
): TargetCardKind | null {
  const base = { playerId: p.id, card, byId, auto, ...(dealt && { dealt }) };
  switch (card.kind) {
    case 'number': {
      if (numbersOf(p).includes(card.value)) {
        const mistletoe = p.cards.find((c) => c.kind === 'mistletoe');
        if (mistletoe) {
          p.cards = p.cards.filter((c) => c !== mistletoe);
          h.discard.push(mistletoe, card);
          pushEvent(h, { ...base, kind: 'saved' });
        } else {
          p.status = 'busted';
          p.bustCard = card;
          pushEvent(h, { ...base, kind: 'bust' });
        }
        return null;
      }
      p.cards.push(card);
      if (new Set(numbersOf(p)).size >= FULLY_LOADED_COUNT) {
        p.status = 'full';
        pushEvent(h, { ...base, kind: 'full' });
        endHand(h);
      } else {
        pushEvent(h, { ...base, kind: byId ? 'thrown' : 'add' });
      }
      return null;
    }
    case 'gift':
    case 'mistletoe': // mistletoes stack: each one saves one bust
      p.cards.push(card);
      pushEvent(h, { ...base, kind: byId ? 'thrown' : 'add' });
      return null;
    case 'eggnog':
      if (has(p, card.kind)) {
        h.discard.push(card);
        pushEvent(h, { ...base, kind: 'discarded' });
      } else {
        p.cards.push(card);
        pushEvent(h, { ...base, kind: byId ? 'thrown' : 'add' });
      }
      return null;
    case 'snowball':
      h.discard.push(card);
      pushEvent(h, { ...base, kind: 'snowball' });
      return 'snowball';
    case 'frostbite':
      if (otherActive(h, p.id).length === 0) {
        // Nobody else to pick: the flipper freezes themselves.
        freeze(h, p, card, p.id, auto);
        return null;
      }
      h.discard.push(card);
      pushEvent(h, { ...base, kind: 'frostbite' });
      return 'frostbite';
  }
}

function checkTurn(h: HandState, pid: string): ActionResult {
  if (h.ended) return { ok: false, error: 'This hand is over.' };
  if (h.pending) return { ok: false, error: `Waiting for a ${h.pending.card} to be played.` };
  if (h.throwing) return { ok: false, error: 'Wait for the snowball to land.' };
  if (h.dealing) return { ok: false, error: 'Wait for the deal to finish.' };
  const p = currentPlayer(h);
  if (!p || p.id !== pid) return { ok: false, error: "It's not your turn." };
  if (p.status !== 'active') return { ok: false, error: "You're out of this hand." };
  return { ok: true };
}

/** p flipped a snowball or frostbite: they must pick a target before anything else happens. */
function setPending(h: HandState, p: HandPlayer, card: TargetCardKind, rng: Rng, auto?: boolean) {
  h.pending = { playerId: p.id, card };
  // Nobody else to pick: the flipper has to throw the snowball at themselves.
  if (card === 'snowball' && otherActive(h, p.id).length === 0) playOn(h, p.id, p.id, rng, auto);
}

/** Flip the top card to p (by choice or dealt), then set up a target pick or move play on. */
function flipTo(h: HandState, p: HandPlayer, rng: Rng, auto: boolean, dealt?: boolean) {
  const card = applyCard(h, p, draw(h, rng, p.id), undefined, auto, dealt);
  if (card) setPending(h, p, card, rng, auto);
  else advance(h);
}

export function flip(h: HandState, pid: string, rng: Rng = Math.random, auto = false): ActionResult {
  const check = checkTurn(h, pid);
  if (!check.ok) return check;
  flipTo(h, currentPlayer(h)!, rng, auto);
  return { ok: true };
}

/**
 * Begin the opening deal: every player gets one card, in seat order from the player whose turn
 * it is, before anyone can flip or bank. Deal the cards with continueDeal.
 */
export function startDeal(h: HandState) {
  if (h.ended || h.players.length === 0) return;
  h.dealing = { next: h.turn, left: h.players.length };
}

/**
 * Deal the next opening card. A snowball or frostbite dealt is resolved (target picked, snowball
 * landed) before dealing carries on; players knocked out by then are skipped. When the last card
 * is dealt, the first turn starts. Returns false if there's nothing to deal right now.
 */
export function continueDeal(h: HandState, rng: Rng = Math.random): boolean {
  const d = h.dealing;
  if (!d || h.ended || h.pending || h.throwing) return false;
  while (d.left > 0) {
    const p = h.players[d.next];
    d.next = (d.next + 1) % h.players.length;
    d.left -= 1;
    if (p.status !== 'active') continue;
    flipTo(h, p, rng, false, true);
    return true;
  }
  advance(h);
  return true;
}

export function bank(h: HandState, pid: string, auto = false): ActionResult {
  const check = checkTurn(h, pid);
  if (!check.ok) return check;
  const p = currentPlayer(h)!;
  if (numbersOf(p).length === 0) return { ok: false, error: 'Flip at least one number card before banking.' };
  p.status = 'banked';
  pushEvent(h, { playerId: pid, kind: 'bank', auto });
  advance(h);
  return { ok: true };
}

/** Play a pending snowball or frostbite on a target player. */
export function playOn(h: HandState, pid: string, targetId: string, rng: Rng = Math.random, auto = false): ActionResult {
  if (h.ended) return { ok: false, error: 'This hand is over.' };
  const pending = h.pending;
  if (!pending || pending.playerId !== pid) return { ok: false, error: 'You have no card to play on someone.' };
  const target = h.players.find((p) => p.id === targetId);
  if (!target || target.status !== 'active') return { ok: false, error: 'Pick a player who is still in the hand.' };
  h.pending = null;
  if (pending.card === 'frostbite') {
    // The card went to discard when flipped; move it to the target's cards so everyone can see it.
    const card = h.discard.pop()!;
    freeze(h, target, card, pid, auto);
  } else {
    // A snowball flipped during another throw: that throw waits until this one has landed.
    if (h.throwing) (h.throwStack ??= []).push(h.throwing);
    // The target flips up to SNOWBALL_FLIPS cards one at a time (see continueThrow): flip the first now.
    h.throwing = { targetId, byId: pid, left: SNOWBALL_FLIPS, auto };
    pushEvent(h, { playerId: targetId, kind: 'throw', byId: pid, auto });
    continueThrow(h, rng);
    return { ok: true };
  }
  if (h.throwing) settleThrow(h);
  else advance(h);
  return { ok: true };
}

/**
 * End throws that are done (target out of the hand or no cards left), resuming the throw that was
 * interrupted by each one. Once no throw is left, play moves on.
 */
function settleThrow(h: HandState) {
  while (h.throwing) {
    const t = h.throwing;
    const target = h.players.find((p) => p.id === t.targetId);
    if (!h.ended && target?.status === 'active' && t.left > 0) return;
    h.throwing = h.throwStack?.pop() ?? null;
  }
  h.throwStack = null;
  advance(h);
}

/**
 * Flip the next card of a thrown snowball. A snowball or frostbite flipped this way pauses the throw
 * until the target has played it. The throw ends early if the target busts or the hand ends; then
 * play moves on. Returns false if no snowball is in flight (or one is waiting on a target pick).
 */
export function continueThrow(h: HandState, rng: Rng = Math.random): boolean {
  const t = h.throwing;
  if (!t || h.ended || h.pending) return false;
  const target = h.players.find((p) => p.id === t.targetId);
  if (target?.status === 'active' && t.left > 0) {
    t.left -= 1;
    const card = applyCard(h, target, draw(h, rng, target.id), t.byId, t.auto);
    if (card) {
      setPending(h, target, card, rng, t.auto);
      return true;
    }
  }
  settleThrow(h);
  return true;
}

/** Remove a player from the hand (left the table): they score 0. */
export function forfeit(h: HandState, pid: string) {
  const p = h.players.find((x) => x.id === pid);
  if (!p || h.ended) return;
  const wasTurn = currentPlayer(h)?.id === pid;
  if (p.status === 'active') p.status = 'busted';
  if (h.pending?.playerId === pid) {
    h.pending = null;
    if (h.throwing) settleThrow(h);
    else advance(h);
  } else if (h.throwing) {
    // The turn moves on when the throw finishes.
    if (!h.players.some((x) => x.status === 'active')) endHand(h);
  } else if (wasTurn) {
    advance(h);
  } else if (!h.players.some((x) => x.status === 'active')) {
    endHand(h);
  }
}

/** Timeout / disconnected player: take the safe default action. */
export function autoAct(h: HandState, rng: Rng = Math.random): ActionResult {
  if (h.ended) return { ok: false, error: 'Hand over.' };
  if (h.throwing && !h.pending) {
    continueThrow(h, rng);
    return { ok: true };
  }
  if (h.dealing && !h.pending) {
    continueDeal(h, rng);
    return { ok: true };
  }
  if (h.pending) {
    const by = h.pending.playerId;
    const others = otherActive(h, by);
    if (others.length === 0) {
      // Everyone else left while the card was pending: it has to be played on the flipper.
      return playOn(h, by, by, rng, true);
    }
    if (h.pending.card === 'frostbite') {
      // Freeze whoever else is holding the most points.
      const t = others.reduce((best, p) => (scoreOf(p) > scoreOf(best) ? p : best), others[0]);
      return playOn(h, by, t.id, rng, true);
    }
    const t = others[Math.floor(rng() * others.length)];
    return playOn(h, by, t.id, rng, true);
  }
  const p = currentPlayer(h)!;
  return numbersOf(p).length === 0 ? flip(h, p.id, rng, true) : bank(h, p.id, true);
}

/** The player who currently needs to act (card player picking a target, or turn holder). */
export function actorId(h: HandState): string | null {
  if (h.ended) return null;
  if (h.pending) return h.pending.playerId;
  if (h.throwing) return null;
  return h.dealing ? null : currentPlayer(h)?.id ?? null;
}

/** True while cards are being flipped without anyone acting (opening deal or a snowball in flight). */
export const autoFlipping = (h: HandState) => !h.ended && !h.pending && (!!h.throwing || !!h.dealing);
