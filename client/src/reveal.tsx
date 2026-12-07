// Leaderboard reveal: animated board rows, the drumroll countdown, and the end-of-round summary.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { play } from './sounds';
import type { PublicState, RoundSummary } from '../../shared/types';
import { useServerNow } from './store';

/** Scores count up (in the old order) for this long... */
const COUNT_MS = 1400;
/** ...then hold briefly before the rows slide into their new places. */
const HOLD_MS = 350;
/** "+#" badges stay up this long after the change. */
const DELTA_MS = 6000;

export interface AnimItem { key: string; value: number; rank: number }

interface Anim {
  from: Map<string, AnimItem>;
  fromOrder: string[];
  start: number;
}

const ease = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Show a score with one decimal only if the final value has one. */
export function fmtScore(v: number, target = v): string {
  return Number.isInteger(target) ? String(Math.round(v)) : round1(v).toFixed(1);
}

/**
 * Animates a ranked list whenever its values change: every row's score counts up at once (with a
 * "+#" badge), then the rows re-sort. Everyone gets the same public update at the same moment, so
 * every screen animates together.
 */
export function useBoardAnimation(items: AnimItem[]) {
  const sig = items.map((i) => `${i.key}:${i.value}:${i.rank}`).join('|');
  const [settled, setSettled] = useState({ sig, items });
  const [anim, setAnim] = useState<Anim | null>(null);
  const [now, setNow] = useState(() => performance.now());

  // Start the animation during render (not in an effect) so the new values and order never
  // commit before the animation does.
  if (sig !== settled.sig) {
    const prev = settled.items;
    setSettled({ sig, items });
    setAnim({ from: new Map(prev.map((i) => [i.key, i])), fromOrder: prev.map((i) => i.key), start: performance.now() });
  }

  useEffect(() => {
    if (!anim) return;
    let raf = 0;
    const loop = () => {
      const t = performance.now();
      setNow(t);
      if (t - anim.start >= DELTA_MS) setAnim(null);
      else raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [anim]);

  const byKey = new Map(items.map((i) => [i.key, i]));
  const elapsed = anim ? now - anim.start : Infinity;
  const counting = !!anim && elapsed < COUNT_MS + HOLD_MS;
  const p = ease(elapsed / COUNT_MS);

  let order = items.map((i) => i.key);
  if (counting) {
    // Old order first; anyone new joins at the bottom until the re-sort.
    const fresh = order.filter((k) => !anim.from.has(k));
    order = [...anim.fromOrder.filter((k) => byKey.has(k)), ...fresh];
  }

  return {
    order,
    active: !!anim,
    /** Still counting up in the old order (before the re-sort). */
    counting,
    value(key: string): string {
      const to = byKey.get(key)?.value ?? 0;
      if (!anim) return fmtScore(to);
      const from = anim.from.get(key)?.value ?? 0;
      return fmtScore(from + (to - from) * p, to);
    },
    rank(key: string): number | string {
      if (counting) return anim.from.get(key)?.rank ?? '–';
      return byKey.get(key)?.rank ?? '';
    },
    /** The change to show in a badge, or null. */
    delta(key: string): number | null {
      if (!anim) return null;
      const d = round1((byKey.get(key)?.value ?? 0) - (anim.from.get(key)?.value ?? 0));
      return d === 0 ? null : d;
    },
    /** Rank movement once rows have re-sorted (positive = moved up). */
    moved(key: string): number {
      if (!anim || counting) return 0;
      const before = anim.from.get(key)?.rank;
      const after = byKey.get(key)?.rank;
      return before && after ? before - after : 0;
    },
  };
}

/**
 * FLIP: when the row order changes, slide each `[data-key]` row from where it was to where it is.
 * Rows that weren't shown before rise in from below.
 */
export function useFlip(container: RefObject<HTMLElement>, order: string[], enabled: boolean) {
  const tops = useRef(new Map<string, number>());
  const sig = order.join('|');
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const rows = [...el.querySelectorAll<HTMLElement>('[data-key]')];
    const next = new Map(rows.map((r) => [r.dataset.key!, r.getBoundingClientRect().top]));
    const prev = tops.current;
    tops.current = next;
    if (!enabled || prev.size === 0 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const moving: HTMLElement[] = [];
    for (const r of rows) {
      const before = prev.get(r.dataset.key!);
      const dy = before === undefined ? 28 : before - next.get(r.dataset.key!)!;
      if (Math.abs(dy) < 1) continue;
      r.style.transition = 'none';
      r.style.transform = `translateY(${dy}px)`;
      if (before === undefined) r.style.opacity = '0';
      moving.push(r);
    }
    if (!moving.length) return;
    void el.offsetHeight; // apply the starting positions before transitioning
    for (const r of moving) {
      r.style.transition = 'transform .9s cubic-bezier(.2,.8,.2,1), opacity .6s ease-out';
      r.style.transform = '';
      r.style.opacity = '';
    }
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function Delta({ d }: { d: number | null }) {
  if (d === null) return null;
  return <span className={'lb-delta' + (d < 0 ? ' neg' : '')}>{d > 0 ? '+' : '−'}{fmtScore(Math.abs(d))}</span>;
}

export function Moved({ n }: { n: number }) {
  if (!n) return null;
  return <span className={'lb-moved' + (n < 0 ? ' down' : '')} title={`${n > 0 ? 'Up' : 'Down'} ${Math.abs(n)}`}>{n > 0 ? '▲' : '▼'}{Math.abs(n)}</span>;
}

/** True while the host's reveal drumroll is counting down. */
export function useRevealCountdown(pub: PublicState): number | null {
  const now = useServerNow(100);
  const r = pub.round;
  if (!r?.revealAt || r.revealed) return null;
  return Math.max(0, r.revealAt - now);
}

/** Full-screen drumroll shown on every screen between "Reveal scores" and the board update. */
export function RevealCountdown({ pub, big = false }: { pub: PublicState; big?: boolean }) {
  const left = useRevealCountdown(pub);
  // Start the drumroll once per reveal, timed so its crash (and the tada) lands as the scores appear.
  // Skip the roll when the page loads with too little of the countdown left for it to make sense.
  const rolled = useRef<number | null>(null);
  const roundId = pub.round?.id ?? null;
  useEffect(() => {
    if (left === null || rolled.current === roundId) return;
    rolled.current = roundId;
    if (left > 1000) play('drumroll', { spanMs: left });
    if (left > 0) play('full', { delayMs: left });
  }, [left, roundId]);
  if (left === null) return null;
  const n = Math.ceil(left / 1000);
  const r = pub.round!;
  return (
    <div className={'reveal-backdrop' + (big ? ' big' : '')} role="status" aria-live="assertive">
      <div className="reveal-box">
        <div className="reveal-drum" aria-hidden="true">🥁</div>
        <div className="reveal-title">{r.final ? 'Final' : `Round ${r.id}`} scores coming in…</div>
        {n > 0 ? <div key={n} className="reveal-count">{n}</div> : <div className="reveal-count go">🎉</div>}
      </div>
    </div>
  );
}

const ORD = ['th', 'st', 'nd', 'rd'];
export function ordinal(n: number): string {
  const v = n % 100;
  return n + (ORD[(v - 20) % 10] || ORD[v] || ORD[0]);
}

function CountUp({ to, ms = 1200, delay = 0 }: { to: number; ms?: number; delay?: number }) {
  const [t0] = useState(() => performance.now() + delay);
  const [now, setNow] = useState(t0);
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const t = performance.now();
      setNow(t);
      if (t < t0 + ms) raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [t0, ms]);
  return <>{fmtScore(to * ease((now - t0) / ms), to)}</>;
}

/**
 * End-of-round card: how the round went and how it turned into leaderboard points. Stays up until
 * the next round starts; after the reveal it shows the player's new standing.
 */
export function RoundSummaryCard({ s, pub, meId }: { s: RoundSummary; pub: PublicState; meId: string }) {
  const r = pub.round;
  const revealed = !!r && r.id === s.roundId && !!r.revealed;
  const countdown = useRevealCountdown(pub);
  const mine = pub.leaderboard.find((x) => x.id === meId && x.hands > 0);
  const ranked = pub.leaderboard.filter((x) => x.hands > 0).length;

  // Remember the rank shown before the reveal so we can say how far they moved.
  const before = useRef<number | null>(null);
  if (!revealed) before.current = mine?.rank ?? null;
  const moved = revealed && mine && before.current ? before.current - mine.rank : 0;

  let step = 0;
  const line = () => ({ style: { animationDelay: `${0.15 + step++ * 0.35}s` } });
  const mult = s.multiplier ?? 1;
  const boosted = mult > 1;

  return (
    <section className="panel round-summary" aria-label={`Round ${s.roundId} summary`}>
      <div className="rs-head">
        <h2>{s.final ? '⭐ Final round complete!' : `Round ${s.roundId} complete!`}</h2>
        {s.provisional && <span className="chip">tables still finishing…</span>}
      </div>

      <div className="rs-stats" {...line()}>
        <Stat label="Hands" v={s.hands} />
        <Stat label="Round points" v={s.rawPoints} />
        <Stat label="Best hand" v={s.bestHand} />
        <Stat label="Busts" v={s.busts} />
        {s.fullyLoaded > 0 && <Stat label="Fully loaded" v={`🎰 ${s.fullyLoaded}`} />}
      </div>

      <div className="rs-convert">
        {s.mode === 'total' && (
          <div className="rs-line" {...line()}>
            <span><b>{s.rawPoints}</b> pts</span><Arrow /><Pts v={boosted ? s.rawPoints : s.points} delay={step * 350} small={boosted} />
          </div>
        )}
        {(s.mode === 'average' || s.mode === 'hybrid') && (
          <div className="rs-line" {...line()}>
            <span>
              <b>{s.rawPoints}</b> pts ÷ <b>{Math.max(s.hands, s.minHands ?? 1)}</b>{' '}
              {s.hands < (s.minHands ?? 0) ? <span className="muted small">(min hands)</span> : 'hands'}
            </span>
            <Arrow /><Pts v={s.average ?? s.points} delay={step * 350} small={s.mode === 'hybrid' || boosted} />
          </div>
        )}
        {(s.mode === 'placement' || s.mode === 'hybrid') && s.tables!.map((t, i) => (
          <div key={i} className="rs-line" {...line()}>
            <span>
              <b className={t.place === 1 ? 'rs-first' : ''}>{t.place === 1 ? '🥇 ' : ''}{ordinal(t.place)}</b> of {t.of}
              {s.tables!.length > 1 && ` (table ${i + 1})`}
            </span>
            <Arrow /><Pts v={t.points} delay={step * 350} small={s.mode === 'hybrid' || s.tables!.length > 1 || boosted} />
          </div>
        ))}
        {boosted && (
          <div className="rs-line" {...line()}>
            <span><b className="rs-first">⭐ Champions Table</b></span>
            <Arrow /><span className="rs-pts small rs-first">×{mult}</span>
          </div>
        )}
        {(s.mode === 'hybrid' || (s.mode === 'placement' && s.tables!.length > 1) || boosted) && (
          <div className="rs-line rs-sum" {...line()}>
            <span>Total</span><Arrow /><Pts v={s.points} delay={step * 350} />
          </div>
        )}
      </div>

      <div className="rs-foot" {...line()}>
        {revealed && mine ? (
          <>
            <span>Event total <b>{fmtScore(mine.total)}</b></span>
            <span className="rs-rank">#{mine.rank} <span className="muted small">of {ranked}</span></span>
            <Moved n={moved} />
          </>
        ) : countdown !== null ? (
          <span>🥁 Here come the scores…</span>
        ) : (
          <span>🔒 {s.final ? 'Head to the main room for the finale!' : 'Head back to the main room for the reveal!'}</span>
        )}
      </div>
    </section>
  );
}

function Stat({ label, v }: { label: string; v: number | string }) {
  return <div className="rs-stat"><div className="rs-stat-v">{v}</div><div className="rs-stat-l">{label}</div></div>;
}

function Arrow() {
  return <span className="rs-arrow" aria-hidden="true">→</span>;
}

function Pts({ v, delay, small = false }: { v: number; delay: number; small?: boolean }) {
  return (
    <span className={'rs-pts' + (small ? ' small' : '')}>
      +<CountUp to={v} delay={delay + 200} />{!small && <span className="rs-pts-l"> pts</span>}
    </span>
  );
}
