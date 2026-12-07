// Things the table shouldn't show yet because the animation that reveals them hasn't landed:
// a card still flying off the deck, a bust whose card is still in the air, a snowball in flight.
// TableFx holds them when it queues the animations; the scoreboard, hand scores and event log
// read the holds so they don't give the result away early.
import { useSyncExternalStore } from 'react';
import type { HandEvent, HandPlayer } from '../../shared/types';

/** Events that change a player's status (so the status is held along with the event). */
const OUTCOME_KINDS = new Set<HandEvent['kind']>(['bust', 'full', 'frozen']);

/** Hold key -> how many holds are active on it. */
const held = new Map<string, number>();
let version = 0;
const listeners = new Set<() => void>();

function bump() {
  version++;
  listeners.forEach((l) => l());
}

function keysOf(e: HandEvent): string[] {
  const keys = [`e:${e.seq}`];
  if (e.card) keys.push(`c:${e.card.id}`);
  if (OUTCOME_KINDS.has(e.kind)) keys.push(`p:${e.playerId}`);
  return keys;
}

/** Keep an event's result off the table for ms (until its animation lands). */
export function holdEvent(e: HandEvent, ms: number) {
  if (ms <= 0 || e.seq === undefined) return;
  const keys = keysOf(e);
  for (const k of keys) held.set(k, (held.get(k) ?? 0) + 1);
  bump();
  setTimeout(() => {
    for (const k of keys) {
      const n = (held.get(k) ?? 1) - 1;
      if (n > 0) held.set(k, n);
      else held.delete(k);
    }
    bump();
  }, ms);
}

export interface FxHolds {
  /** The event's animation hasn't landed yet. */
  event(e: HandEvent): boolean;
  /** The player's hand as it looks on the table right now: without cards still in the air, and not yet busted / frozen / fully loaded if that card hasn't landed. */
  visible(p: HandPlayer): HandPlayer;
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

export function useFxHolds(): FxHolds {
  useSyncExternalStore(subscribe, () => version, () => 0);
  return {
    event: (e) => held.has(`e:${e.seq}`),
    visible: (p) => {
      if (held.size === 0) return p;
      const cards = p.cards.filter((c) => !held.has(`c:${c.id}`));
      const status = held.has(`p:${p.id}`) ? 'active' : p.status;
      return cards.length === p.cards.length && status === p.status ? p : { ...p, cards, status };
    },
  };
}
