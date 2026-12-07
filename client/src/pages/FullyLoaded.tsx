import { useEffect, useMemo } from 'react';
import type { HandPlayer, TableView } from '../../../shared/types';
import { FULLY_LOADED_BONUS } from '../../../server/game/engine';
import { CardView } from '../components';
import { useServerNow } from '../store';
import { play } from '../sounds';
import { FULLY_LOADED_CELEBRATION_MS } from '../../../shared/summary';

const TITLE = 'FULLY LOADED!';
const CONFETTI_COLORS = ['#e3b341', '#c8323c', '#2f7d4f', '#ffffff', '#5aa9e6', '#f28c28'];
const FADE_MS = 400;

/** True if the celebration began moments ago (so a page reloaded partway through doesn't replay the tada). */
export function celebrationJustStarted(leftMs: number): boolean {
  return leftMs > FULLY_LOADED_CELEBRATION_MS - 1000;
}

/**
 * Full-screen celebration when someone gets 7 different numbers. Shown to everyone at the
 * table from the moment the hand ends until the server's scoreboard start time (handEndedAt).
 */
export function FullyLoaded({ table, player, meId }: { table: TableView; player: HandPlayer; meId: string }) {
  const now = useServerNow(100);
  const confetti = useMemo(() => makeConfetti(80), []);
  const left = (table.handEndedAt ?? 0) - now;
  const isMe = player.id === meId;
  // The tada plays as the screen appears, so sound and picture start together.
  useEffect(() => {
    if (celebrationJustStarted(left)) play('full', { mine: isMe });
    // Once, when the celebration screen first mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (left <= 0) return null;

  const name = table.seats.find((s) => s.id === player.id)?.name ?? 'Someone';
  const numbers = player.cards.filter((c) => c.kind === 'number').sort((a, b) => a.value - b.value);

  return (
    <div className={'fl-backdrop' + (left < FADE_MS ? ' leaving' : '')} role="alert" aria-label={`${name} is fully loaded`}>
      <div className="fl-rays" />
      <div className="fl-confetti" aria-hidden>
        {confetti.map((c, i) => (
          <span key={i} style={{
            left: `${c.x}%`, background: c.color, width: c.w, height: c.w * 1.6,
            animationDelay: `${c.delay}s`, animationDuration: `${c.dur}s`,
            ['--sway' as string]: `${c.sway}px`, ['--spin' as string]: `${c.spin}deg`,
          }} />
        ))}
      </div>
      <div className="fl-content">
        <div className="fl-title">
          {[...TITLE].map((ch, i) => (
            <span key={i} style={{ animationDelay: `${0.15 + i * 0.045}s` }}>{ch === ' ' ? '\u00a0' : ch}</span>
          ))}
        </div>
        <div className="fl-name">
          🎉 {isMe ? 'You' : name} got 7 different numbers! 🎉
        </div>
        <div className="fl-cards">
          {numbers.map((c, i) => (
            <div key={c.id} className="fl-card" style={{ animationDelay: `${0.8 + i * 0.12}s` }}>
              <CardView card={c} />
            </div>
          ))}
        </div>
        <div className="fl-bonus">+{FULLY_LOADED_BONUS} BONUS</div>
      </div>
    </div>
  );
}

function makeConfetti(n: number) {
  // Deterministic pseudo-random so re-renders don't reshuffle the pieces.
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  return Array.from({ length: n }, () => ({
    x: rnd() * 100,
    w: 6 + rnd() * 7,
    delay: rnd() * 1.4,
    dur: 2 + rnd() * 1.6,
    sway: (rnd() - 0.5) * 160,
    spin: 360 + rnd() * 720,
    color: CONFETTI_COLORS[Math.floor(rnd() * CONFETTI_COLORS.length)],
  }));
}
