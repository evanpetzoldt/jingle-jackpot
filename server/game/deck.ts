import type { Card } from '../../shared/types.js';

export type Rng = () => number;

/** Copies of each number card: higher numbers are more common (riskier to repeat). */
export const NUMBER_COUNTS: Record<number, number> = {
  0: 1, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, 11: 11, 12: 12
};

export const SPECIALS: Omit<Card, 'id'>[] = [
  { kind: 'gift', value: 2 }, { kind: 'gift', value: 4 }, { kind: 'gift', value: 6 },
  { kind: 'gift', value: 8 }, { kind: 'gift', value: 10 },
  { kind: 'eggnog', value: 0 },
  { kind: 'mistletoe', value: 0 }, { kind: 'mistletoe', value: 0 }, { kind: 'mistletoe', value: 0 },
  { kind: 'snowball', value: 0 }, { kind: 'snowball', value: 0 }, { kind: 'snowball', value: 0 },
  { kind: 'frostbite', value: 0 }, { kind: 'frostbite', value: 0 }, { kind: 'frostbite', value: 0 },
];

export function buildDeck(): Card[] {
  const cards: Card[] = [];
  let id = 0;
  for (const [value, count] of Object.entries(NUMBER_COUNTS)) {
    for (let i = 0; i < count; i++) cards.push({ id: id++, kind: 'number', value: Number(value) });
  }
  for (const s of SPECIALS) cards.push({ id: id++, ...s });
  return cards;
}

export function shuffle<T>(arr: T[], rng: Rng = Math.random): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
