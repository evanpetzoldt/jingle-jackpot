// The scripted sample hand for the /how-to-play page. The deck is stacked so the hand plays out
// exactly as written, and every beat runs through the real engine, so the demo can't drift from
// the rules (tests/tutorial.test.ts fails if a rules change breaks the script).
import type { Card, CardKind, HandView, SeatView } from '../../shared/types';
import { bank, continueThrow, flip, newHand, playOn } from '../../server/game/engine';
import { buildDeck, shuffle } from '../../server/game/deck';

export const SEATS: SeatView[] = [
  { id: 'alice', name: 'Alice', dept: '', connected: true, roundPoints: 0 },
  { id: 'bob', name: 'Bob', dept: '', connected: true, roundPoints: 0 },
  { id: 'carol', name: 'Carol', dept: '', connected: true, roundPoints: 0 },
];
type Pid = 'alice' | 'bob' | 'carol';

export type TutorialAction =
  | { t: 'flip'; pid: Pid }
  | { t: 'bank'; pid: Pid }
  /** Throw a pending snowball (or play a frostbite) on a target. */
  | { t: 'target'; pid: Pid; target: Pid }
  /** The next card of a snowball in flight (no button: it flips by itself). */
  | { t: 'continue' };

interface BeatDef {
  action: TutorialAction;
  /** The card the action flips off the deck, if any (number value or special kind). */
  draws?: number | CardKind;
  caption: string;
  /** How long to hold this beat on screen; defaults to a reading-speed estimate. */
  ms?: number;
}

export const INTRO_CAPTION =
  "Meet Alice, Bob and Carol. On your turn you either Flip a card or Bank your points. Flip a number you already have and you bust: 0 points for the hand!";

const BEATS: BeatDef[] = [
  { action: { t: 'flip', pid: 'alice' }, draws: 3, caption: 'Alice flips a card: a 3.' },
  { action: { t: 'flip', pid: 'bob' }, draws: 5, caption: 'Bob flips a 5.' },
  { action: { t: 'flip', pid: 'carol' }, draws: 10, caption: 'Carol flips a 10. Big numbers are worth more, but the deck has more copies of them, so they are more likely to repeat.' },
  { action: { t: 'flip', pid: 'alice' }, draws: 11, caption: 'Alice flips an 11: 14 points so far. The dots under each hand count different numbers. Get 7 and you are Fully loaded!' },
  { action: { t: 'flip', pid: 'bob' }, draws: 'mistletoe', caption: 'Bob flips 🌿 Mistletoe. He keeps it, and it will save him from one bust.' },
  { action: { t: 'flip', pid: 'carol' }, draws: 8, caption: 'Carol flips an 8. She has 18 points.' },
  { action: { t: 'flip', pid: 'alice' }, draws: 'snowball', caption: 'Alice flips a ❄️ Snowball! She gets to throw it at any player still in the hand.' },
  { action: { t: 'target', pid: 'alice', target: 'carol' }, draws: 12, caption: 'Alice throws it at Carol, who has to flip 3 cards right away. Card 1: a 12.' },
  { action: { t: 'continue' }, draws: 6, caption: 'Card 2: a 6. Carol is up to 36 points…' },
  { action: { t: 'continue' }, draws: 10, caption: 'Card 3: another 10! Carol already has a 10, so she busts and scores 0 this hand.', ms: 4800 },
  { action: { t: 'flip', pid: 'bob' }, draws: 5, caption: 'Bob flips another 5. That would be a bust, but his Mistletoe saves him! Both cards go to the discard pile.', ms: 5200 },
  { action: { t: 'flip', pid: 'alice' }, draws: 'eggnog', caption: 'Alice flips 🥛 Eggnog, which doubles her numbers: (3 + 11) × 2 = 28 points.' },
  { action: { t: 'flip', pid: 'bob' }, draws: 3, caption: "Bob flips a 3. Alice's 3 doesn't matter: only the cards in your own hand can bust you." },
  { action: { t: 'bank', pid: 'alice' }, caption: 'Alice decides 28 is plenty and banks. Her points are safe, and she sits out the rest of the hand.' },
  { action: { t: 'flip', pid: 'bob' }, draws: 9, caption: 'Bob is the only one left, so he can keep flipping as long as he dares. A 9…', ms: 3200 },
  { action: { t: 'flip', pid: 'bob' }, draws: 10, caption: '…a 10…', ms: 2200 },
  { action: { t: 'flip', pid: 'bob' }, draws: 11, caption: '…an 11. Five different numbers and 38 points. Push his luck?', ms: 3400 },
  { action: { t: 'flip', pid: 'bob' }, draws: 0, caption: 'A 0! It is worth nothing, but it is a new number: 6 down, 1 to go.', ms: 3800 },
  { action: { t: 'flip', pid: 'bob' }, draws: 4, caption: 'A 4: seven different numbers! Bob is Fully loaded: +15 bonus, and the hand ends at once.', ms: 2200 },
];

export interface Beat {
  action: TutorialAction;
  caption: string;
  ms: number;
}

export interface Tutorial {
  /** frames[0] is the empty table; frames[i + 1] is the table after beats[i]. */
  frames: HandView[];
  beats: Beat[];
}

/** Hold time for a caption: long enough to read it and watch the animation. */
const readMs = (caption: string) => Math.max(2600, 1400 + caption.length * 38);

/** Small seeded RNG so the face-down rest of the deck is the same every time. */
function seeded(seed: number) {
  return () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
}

/** A full deck with the script's cards on top, in draw order (the engine draws from the end). */
function stackedDeck(): Card[] {
  const rest = buildDeck();
  const top: Card[] = [];
  for (const b of BEATS) {
    if (b.draws === undefined) continue;
    const i = rest.findIndex((c) =>
      typeof b.draws === 'number' ? c.kind === 'number' && c.value === b.draws : c.kind === b.draws);
    if (i < 0) throw new Error(`Tutorial script: the deck has no card left for ${b.draws}`);
    top.push(...rest.splice(i, 1));
  }
  return [...shuffle(rest, seeded(42)), ...top.reverse()];
}

function apply(h: ReturnType<typeof newHand>, a: TutorialAction) {
  const res =
    a.t === 'flip' ? flip(h, a.pid) :
    a.t === 'bank' ? bank(h, a.pid) :
    a.t === 'target' ? playOn(h, a.pid, a.target) :
    continueThrow(h) ? { ok: true as const } : { ok: false as const, error: 'No snowball in flight' };
  if (!res.ok) throw new Error(`Tutorial script: ${JSON.stringify(a)} failed: ${res.error}`);
}

function view(h: ReturnType<typeof newHand>): HandView {
  return structuredClone({
    players: h.players,
    turn: h.turn,
    pending: h.pending,
    throwing: h.throwing ?? null,
    dealing: h.dealing ?? null,
    ended: h.ended,
    events: h.events,
    deckCount: h.deck.length,
  });
}

export function buildTutorial(): Tutorial {
  const h = newHand(SEATS.map((s) => s.id), 0, stackedDeck());
  const frames = [view(h)];
  for (const b of BEATS) {
    apply(h, b.action);
    frames.push(view(h));
  }
  return { frames, beats: BEATS.map((b) => ({ action: b.action, caption: b.caption, ms: b.ms ?? readMs(b.caption) })) };
}
