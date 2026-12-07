import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Card, HandEvent, HandEventKind } from '../../../shared/types';
import { CardView } from '../components';
import { play, soundForEvent, type SoundName } from '../sounds';
import { FLIGHT_MS, FLIGHT_STEP_MS } from '../../../shared/summary';
import { holdEvent } from '../fxHold';

export { FLIGHT_MS };
/** How long a flipped card takes to fly from the deck to a hand. */
export const DEAL_MS = 520;
/** How long a flipped card that doesn't stay in the hand lingers before vanishing. */
const LINGER_MS = 450;
/** How long the reshuffle riffle runs. */
const SHUFFLE_MS = 1300;
/** How long each effect stays on screen in total. */
const FX_MS = {
  snowball: FLIGHT_MS + 1000, frost: FLIGHT_MS + 1300, saved: 2300, deal: DEAL_MS + LINGER_MS, shuffle: SHUFFLE_MS,
} as const;
/** How long later effects in the same update wait for this one before starting. */
const STEP_MS: Partial<Record<FxKind, number>> = { snowball: FLIGHT_STEP_MS, frost: FLIGHT_STEP_MS, deal: DEAL_MS + 80, shuffle: SHUFFLE_MS - 150 };
/** Don't let a backlog of queued effects fall further behind the game than this. */
const MAX_BACKLOG_MS = 1500;

/** Events where a card was flipped off the top of the deck. */
const FLIP_KINDS = new Set<HandEventKind>(['add', 'bust', 'saved', 'full', 'snowball', 'thrown', 'frostbite', 'discarded']);
/** ...and of those, the ones where the card stays in the player's hand. */
const KEEP_KINDS = new Set<HandEventKind>(['add', 'bust', 'full', 'thrown']);

type FxKind = keyof typeof FX_MS;
interface Box { left: number; top: number; width: number; height: number }
interface Fx {
  id: number;
  kind: FxKind;
  targetId: string;
  /** Where the projectile starts (center point); null for effects that stay in one place. */
  from: { x: number; y: number } | null;
  to: Box;
  card?: Card;
  /** Deal: the card stays in the hand (and lands on its spot) rather than going to the discard pile. */
  keep?: boolean;
  bust?: boolean;
  label: string;
}
/** An effect waiting to start; it measures the page when it starts, since things may have moved. */
interface Queued { id: number; at: number; make: () => Omit<Fx, 'id'> | null }

const MISTLETOE: Card = { id: -1, kind: 'mistletoe', value: 0 };

function handEl(pid: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.hand[data-pid="${CSS.escape(pid)}"]`);
}
const deckEl = () => document.querySelector<HTMLElement>('.deck-pile .deck-stack');
const cardEl = (pid: string, cardId: number) =>
  handEl(pid)?.querySelector<HTMLElement>(`[data-cid="${cardId}"]`) ?? null;

function boxOf(el: HTMLElement): Box {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}
const center = (b: Box) => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 });

/** Keep a hand looking un-busted for ms (set outside React, which leaves unknown attributes alone). */
function holdBust(pid: string, ms: number) {
  const hand = handEl(pid);
  if (!hand || ms <= 0) return;
  hand.setAttribute('data-fx-hold', '');
  setTimeout(() => hand.removeAttribute('data-fx-hold'), ms);
}

/** Sound for an event, and how long after its animation starts to play it (outcomes play when the card or projectile lands). */
export function soundCue(e: HandEvent): { name: SoundName; offsetMs: number } | null {
  const name = soundForEvent(e);
  if (!name) return null;
  const offsetMs = e.kind === 'bust' || e.kind === 'saved' ? DEAL_MS
    : e.kind === 'throw' || e.kind === 'frozen' ? FLIGHT_MS : 0;
  return { name, offsetMs };
}
/** With animations off, sounds in one update are spaced this far apart. */
const QUIET_STEP_MS = 250;

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/**
 * One-shot animations for the table: cards flying off the deck, reshuffles, cards played on
 * players (snowball, frostbite) and mistletoe saves. Watches the hand's event list for events it
 * hasn't seen yet and plays them in order; events already present when the table first renders
 * (e.g. after a reconnect) are not replayed.
 */
export function TableFx({ events, handNo, names, meId }: {
  events: HandEvent[]; handNo: number; names: Record<string, string>; meId: string;
}) {
  const [queue, setQueue] = useState<Queued[]>([]);
  const seen = useRef<{ handNo: number; seq: number } | null>(null);
  const nextId = useRef(1);
  /** When the last queued effect's turn is over (performance.now() time). */
  const busyUntil = useRef(0);

  // Layout effect: the hands for this render are in the DOM, so new cards can be hidden before paint.
  useLayoutEffect(() => {
    const maxSeq = events.at(-1)?.seq ?? 0;
    const prev = seen.current;
    seen.current = { handNo, seq: maxSeq };
    // Events already there on first render (e.g. after a reconnect) don't replay, sound included.
    if (!prev) return;
    const since = prev.handNo === handNo ? prev.seq : 0;
    const now = performance.now();
    const sound = (e: HandEvent, startMs: number) => {
      const cue = soundCue(e);
      if (cue) play(cue.name, { mine: e.playerId === meId, delayMs: startMs - now + cue.offsetMs });
    };
    if (reducedMotion()) {
      // No animations to sync with: still play the sounds, just spaced out.
      let i = 0;
      for (const e of events) {
        const cue = (e.seq ?? 0) > since ? soundCue(e) : null;
        if (cue) play(cue.name, { mine: e.playerId === meId, delayMs: QUIET_STEP_MS * i++ });
      }
      return;
    }
    let at = Math.min(Math.max(now, busyUntil.current), now + MAX_BACKLOG_MS);
    const added: Queued[] = [];
    const push = (kind: FxKind, make: Queued['make']) => {
      added.push({ id: nextId.current++, at, make });
      at += STEP_MS[kind] ?? 0;
    };

    for (const e of events) {
      if ((e.seq ?? 0) <= since) continue;
      // Each event's first animation starts at `at`; its sound is timed from there.
      sound(e, at);
      // Keep the result off the scoreboard and log until the card or projectile lands.
      const flips = !!e.card && FLIP_KINDS.has(e.kind);
      holdEvent(e, at - now + (flips ? DEAL_MS : e.kind === 'throw' || e.kind === 'frozen' ? FLIGHT_MS : 0));
      const who = e.playerId === meId ? 'You' : names[e.playerId] ?? 'Someone';

      if (e.kind === 'shuffle') {
        push('shuffle', () => {
          const deck = deckEl();
          return deck && { kind: 'shuffle', targetId: e.playerId, from: null, to: boxOf(deck), label: 'Reshuffle!' };
        });
      }

      if (flips) {
        const card = e.card!;
        const keep = KEEP_KINDS.has(e.kind);
        // Hide the real card until the flying one lands on its spot.
        const real = keep ? cardEl(e.playerId, card.id) : null;
        real?.animate([{ opacity: 0 }, { opacity: 0 }], { duration: at - now + DEAL_MS });
        // Hold off the hand's busted look until the card that busted it lands (CSS: .hand[data-fx-hold]).
        if (e.kind === 'bust') holdBust(e.playerId, at - now + DEAL_MS);
        push('deal', () => {
          const deck = deckEl();
          const spot = (keep && cardEl(e.playerId, card.id)) || handEl(e.playerId);
          if (!deck || !spot) return null;
          return { kind: 'deal', targetId: e.playerId, from: center(boxOf(deck)), to: boxOf(spot), card, keep: keep && spot !== handEl(e.playerId), bust: e.kind === 'bust', label: '' };
        });
      }

      const kind: FxKind | null = e.kind === 'throw' ? 'snowball' : e.kind === 'frozen' ? 'frost' : e.kind === 'saved' ? 'saved' : null;
      if (!kind) continue;
      push(kind, () => {
        const target = handEl(e.playerId);
        if (!target) return null;
        const to = boxOf(target);
        let from: Fx['from'] = null;
        if (kind !== 'saved') {
          const thrower = e.byId && e.byId !== e.playerId ? handEl(e.byId) : null;
          // Played on themselves: it drops in from above their own hand.
          from = thrower ? center(boxOf(thrower)) : { x: to.left + to.width / 2, y: to.top - 180 };
        }
        const label = kind === 'snowball' ? 'SPLAT!' : kind === 'frost' ? 'FROZEN!' : `${who} ${e.playerId === meId ? 'were' : 'was'} saved!`;
        return { kind, targetId: e.playerId, from, to, card: e.card, label };
      });
    }
    busyUntil.current = at;
    if (added.length) setQueue((cur) => [...cur, ...added]);
  }, [events, handNo, names, meId]);

  const remove = (id: number) => setQueue((cur) => cur.filter((q) => q.id !== id));

  return (
    <div className="fx-layer" aria-hidden="true">
      {queue.map((q) => <Pending key={q.id} q={q} onDone={() => remove(q.id)} />)}
    </div>
  );
}

/** Waits for a queued effect's start time, measures the page, then plays it. */
function Pending({ q, onDone }: { q: Queued; onDone: () => void }) {
  const [fx, setFx] = useState<Fx | null>(null);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  useEffect(() => {
    const start = () => {
      const made = q.make();
      if (made) setFx({ ...made, id: q.id });
      else doneRef.current();
    };
    const wait = q.at - performance.now();
    if (wait <= 0) { start(); return; }
    const timer = setTimeout(start, wait);
    return () => clearTimeout(timer);
  }, [q]);

  if (!fx) return null;
  if (fx.kind === 'deal') return <Deal fx={fx} onDone={onDone} />;
  if (fx.kind === 'shuffle') return <Shuffle fx={fx} onDone={onDone} />;
  return <Effect fx={fx} onDone={onDone} />;
}

/** Call onDone after the effect's run time, without restarting the timer when onDone changes. */
function useDoneTimer(fx: Fx, onDone: () => void) {
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  useEffect(() => {
    const timer = setTimeout(() => doneRef.current(), FX_MS[fx.kind]);
    return () => clearTimeout(timer);
  }, [fx]);
}

/** A card flies off the deck in an arc, flipping face-up on the way, and lands in the hand. */
function Deal({ fx, onDone }: { fx: Fx; onDone: () => void }) {
  const flyRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  useDoneTimer(fx, onDone);

  useEffect(() => {
    const fly = flyRef.current;
    const inner = innerRef.current;
    if (!fly || !inner || !fx.from) return;
    const to = center(fx.to);
    const dx = to.x - fx.from.x;
    const dy = to.y - fx.from.y;
    const lift = Math.max(30, Math.min(120, 30 + Math.hypot(dx, dy) * 0.15, Math.min(fx.from.y, to.y) - 40));
    const endTilt = fx.bust ? 8 : 0;
    const frames = Array.from({ length: 11 }, (_, i) => {
      const t = i / 10;
      const y = dy * t - lift * 4 * t * (1 - t);
      return { offset: t, transform: `translate(${dx * t}px, ${y}px) rotate(${-14 * Math.sin(Math.PI * t) + endTilt * t}deg) scale(${1 + 0.35 * Math.sin(Math.PI * t)})` };
    });
    const anims = [
      fly.animate(frames, { duration: DEAL_MS, easing: 'cubic-bezier(.3,.1,.3,1)', fill: 'forwards' }),
      inner.animate([{ transform: 'rotateY(180deg)' }, { transform: 'rotateY(180deg)', offset: 0.15 }, { transform: 'rotateY(0deg)' }],
        { duration: DEAL_MS, easing: 'ease-in-out', fill: 'forwards' }),
      // Then vanish: at once if the real card is now showing on that spot, or after a beat if it was discarded.
      fly.animate(fx.keep ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }],
        { duration: fx.keep ? 1 : LINGER_MS, delay: DEAL_MS, fill: 'forwards' }),
    ];
    // The deck gives a little hop as the card leaves it.
    const deck = deckEl();
    if (deck) anims.push(deck.animate([{ transform: 'none' }, { transform: 'translateY(-4px)' }, { transform: 'none' }], { duration: 220, easing: 'ease-out' }));
    return () => anims.forEach((a) => a.cancel());
  }, [fx]);

  if (!fx.from || !fx.card) return null;
  return (
    <div ref={flyRef} className="fx-deal" style={{ left: fx.from.x, top: fx.from.y }}>
      <div ref={innerRef} className="fx-deal-inner">
        <div className="fx-deal-face"><CardView card={fx.card} /></div>
        <div className="fx-deal-back"><div className="card-back" /></div>
      </div>
    </div>
  );
}

/** The deck splits into two halves and riffles back together. */
function Shuffle({ fx, onDone }: { fx: Fx; onDone: () => void }) {
  useDoneTimer(fx, onDone);
  const c = center(fx.to);
  return (
    <div className="fx-shuffle" style={{ left: c.x, top: c.y }}>
      {Array.from({ length: 10 }, (_, i) => (
        <div key={i} className={'card-back fx-riffle ' + (i % 2 ? 'r' : 'l')}
          style={{ animationDelay: `${Math.floor(i / 2) * 45}ms`, ['--lift' as string]: `${-i * 1.5}px`, zIndex: i }} />
      ))}
      <div className="fx-label fx-label-shuffle">🔀 {fx.label}</div>
    </div>
  );
}

function Effect({ fx, onDone }: { fx: Fx; onDone: () => void }) {
  const projRef = useRef<HTMLDivElement>(null);
  useDoneTimer(fx, onDone);

  useEffect(() => {
    const anims: Animation[] = [];
    const { to, from } = fx;
    const { x: tx, y: ty } = center(to);

    if (from && projRef.current) {
      // Parabolic arc from thrower to target, sampled so the keyframes trace a smooth curve.
      const dx = tx - from.x;
      const dy = ty - from.y;
      // Arc height grows with distance, but the peak stays on screen.
      const room = Math.min(from.y, ty) - 24;
      const lift = Math.max(0, Math.min(180, 50 + Math.hypot(dx, dy) * 0.3, room));
      const spin = fx.kind === 'snowball' ? 540 : 720;
      const frames = Array.from({ length: 13 }, (_, i) => {
        const t = i / 12;
        const y = dy * t - lift * 4 * t * (1 - t);
        return { offset: t, transform: `translate(${dx * t}px, ${y}px) rotate(${spin * t}deg) scale(${1 + 0.45 * Math.sin(Math.PI * t)})` };
      });
      anims.push(projRef.current.animate(frames, { duration: FLIGHT_MS, easing: 'linear', fill: 'forwards' }));
    }

    // Knock the target hand about when the card lands (WAAPI leaves React's className alone).
    const hand = handEl(fx.targetId);
    if (hand) {
      const delay = from ? FLIGHT_MS : 250;
      const keyframes: Keyframe[] = fx.kind === 'saved'
        ? [{ transform: 'none' }, { transform: 'scale(1.04)' }, { transform: 'none' }]
        : [{ transform: 'none' }, { transform: 'translate(-9px, 3px) rotate(-1.5deg)' }, { transform: 'translate(8px, -3px) rotate(1.2deg)' },
          { transform: 'translate(-5px, 2px)' }, { transform: 'translate(3px, -1px)' }, { transform: 'none' }];
      anims.push(hand.animate(keyframes, { duration: fx.kind === 'saved' ? 700 : 450, delay, easing: 'ease-out', composite: 'add' }));
    }
    return () => anims.forEach((a) => a.cancel());
  }, [fx]);

  const box = { left: fx.to.left, top: fx.to.top, width: fx.to.width, height: fx.to.height };
  const landDelay = { animationDelay: `${FLIGHT_MS}ms` };

  if (fx.kind === 'saved') {
    return (
      <div className="fx-on-hand fx-saved" style={box}>
        <div className="fx-saved-glow" />
        <div className="fx-saved-stage">
          <div className="fx-saved-dupe"><CardView card={fx.card ?? MISTLETOE} bust /></div>
          <div className="fx-saved-sprig"><CardView card={MISTLETOE} /></div>
        </div>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <span key={i} className="fx-heart" style={{ left: `${18 + i * 13}%`, animationDelay: `${600 + (i % 3) * 140 + i * 40}ms` }}>
            {i % 2 ? '💕' : '💋'}
          </span>
        ))}
        <div className="fx-label fx-label-saved">🌿 {fx.label}</div>
      </div>
    );
  }

  const frost = fx.kind === 'frost';
  return (
    <>
      {fx.from && (
        <div ref={projRef} className={'fx-proj ' + (frost ? 'fx-shard' : 'fx-ball')} style={{ left: fx.from.x, top: fx.from.y }}>
          {frost ? '🧊' : ''}
        </div>
      )}
      <div className={'fx-on-hand ' + (frost ? 'fx-frost' : 'fx-splat')} style={box}>
        {frost && <div className="fx-frost-sheet" style={landDelay} />}
        <div className="fx-burst" style={{ left: '50%', top: '50%' }}>
          {Array.from({ length: 12 }, (_, i) => (
            <span key={i} style={{
              ...landDelay,
              ['--a' as string]: `${i * 30 + (i % 2) * 12}deg`,
              ['--d' as string]: `${(frost ? 70 : 55) + (i % 3) * 22}px`,
            }}>{frost ? (i % 2 ? '❄' : '✦') : ''}</span>
          ))}
        </div>
        <div className={'fx-label ' + (frost ? 'fx-label-frost' : 'fx-label-splat')} style={landDelay}>
          {frost ? '🥶 ' : '❄️ '}{fx.label}
        </div>
      </div>
    </>
  );
}
