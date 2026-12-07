import { useEffect, useState } from 'react';
import type { HandPlayer, HandView, SeatView, TableView } from '../../../shared/types';
import { scoreOf } from '../../../server/game/engine';
import { SUMMARY_INTRO_MS, SUMMARY_STEP_MS, summaryRevealMs } from '../../../shared/summary';
import { useServerNow } from '../store';
import { useFxHolds } from '../fxHold';

const ROW_H = 52;
const COUNT_UP_MS = 450;

/** Compact round standings shown while a hand is being played. */
export function RunningScoreboard({ table, meId }: { table: TableView; meId: string }) {
  const hand = table.hand;
  // Cards (and busts) show here when they land on the table, not before.
  const holds = useFxHolds();
  const inHand = new Map(hand?.players.map((p) => [p.id, holds.visible(p)]) ?? []);
  // The hand isn't shown as over while its last card is still in the air.
  const ended = !!hand?.ended && hand.players.every((p) => inHand.get(p.id) === p);
  const rows = table.seats
    .map((s) => ({ seat: s, hp: inHand.get(s.id) }))
    .sort((a, b) => b.seat.roundPoints - a.seat.roundPoints || a.seat.name.localeCompare(b.seat.name));
  const actor = hand && !hand.ended ? hand.pending?.playerId ?? hand.players[hand.turn]?.id : null;
  let rank = 0;
  let last = -1;
  return (
    <div className="scoreboard">
      <div className="sb-title">Round score</div>
      <ol className="sb-rows">
        {rows.map(({ seat, hp }, i) => {
          if (seat.roundPoints !== last) { rank = i + 1; last = seat.roundPoints; }
          return (
            <li key={seat.id} className={(seat.id === meId ? 'me ' : '') + (seat.id === actor ? 'acting' : '')}>
              <span className="sb-rank">{rank}</span>
              <span className="sb-name">
                <span className="sb-who">
                  <span className="sb-who-name">{seat.name}{seat.id === meId && ' (you)'}</span>
                  {hp && <Mistletoe hp={hp} />}
                </span>
                {seat.dept && <span className="sb-dept">{seat.dept}</span>}
              </span>
              <span className="sb-hand">{hp && <InHand hp={hp} ended={ended} />}</span>
              <span className="sb-total">{seat.roundPoints}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** 🌿 next to anyone holding a mistletoe (with a count if they hold more than one). */
function Mistletoe({ hp }: { hp: HandPlayer }) {
  const n = hp.cards.filter((c) => c.kind === 'mistletoe').length;
  if (n === 0 || hp.status === 'busted') return null;
  const label = n === 1 ? 'Holding a mistletoe: saved from one bust' : `Holding ${n} mistletoes: saved from ${n} busts`;
  return <span className="sb-mistletoe" title={label} aria-label={label}>🌿{n > 1 && `×${n}`}</span>;
}

function InHand({ hp, ended }: { hp: HandPlayer; ended: boolean }) {
  if (hp.status === 'busted') return <span className="sb-bust">busted</span>;
  const pts = scoreOf(hp);
  if (hp.status === 'active' && !ended) {
    return pts > 0 ? <span className="sb-live" title="Not banked yet">+{pts}?</span> : null;
  }
  return <span className="sb-banked">+{pts}</span>;
}

/**
 * Between-hands overlay: shows everyone's round total before this hand, then reveals each
 * player's "+#" (or "Busted!") one at a time, re-sorts, and counts down to the next hand.
 * Timing is derived from server timestamps so every player sees the same thing.
 */
export function HandSummary({ table, hand, meId, paused }: {
  table: TableView; hand: HandView; meId: string; paused: boolean;
}) {
  const now = useServerNow(50);
  const [hidden, setHidden] = useState(false);
  useEffect(() => setHidden(false), [table.handEndedAt]);
  if (!table.handEndedAt || !table.nextHandAt) return null;
  if (now < table.handEndedAt) return null; // the fully loaded celebration is still showing

  const seatById = new Map(table.seats.map((s) => [s.id, s]));
  const elapsed = now - table.handEndedAt;
  const n = hand.players.length;
  const allRevealed = elapsed >= SUMMARY_INTRO_MS + (n - 1) * SUMMARY_STEP_MS + COUNT_UP_MS;
  const countdown = Math.max(0, Math.ceil((table.nextHandAt - now) / 1000));
  const showCountdown = elapsed >= summaryRevealMs(n);

  const rows = hand.players.map((hp, i) => {
    const seat = seatById.get(hp.id);
    const total = seat?.roundPoints ?? 0;
    const pts = scoreOf(hp);
    const prev = total - pts;
    const since = elapsed - (SUMMARY_INTRO_MS + i * SUMMARY_STEP_MS);
    const revealed = since >= 0;
    const shown = revealed ? prev + Math.round(pts * Math.min(1, since / COUNT_UP_MS)) : prev;
    return { hp, seat, pts, prev, revealed, shown, total };
  });
  // Order by the standings before this hand, then re-sort once every score is in.
  const order = [...rows].sort((a, b) =>
    allRevealed
      ? b.total - a.total || b.pts - a.pts
      : b.prev - a.prev || (a.seat?.name ?? '').localeCompare(b.seat?.name ?? ''),
  );
  const slot = new Map(order.map((r, i) => [r.hp.id, i]));

  if (hidden) {
    const peekStatus = table.closing
      ? (countdown > 0 ? `leaderboard in ${countdown}` : 'round over')
      : `next hand in ${countdown}`;
    return (
      <button className="summary-peek primary gold" onClick={() => setHidden(false)}>
        Show scores · {peekStatus}
      </button>
    );
  }

  return (
    <div className="summary-backdrop" role="dialog" aria-label={`Hand ${table.handNo} results`}>
      <div className="summary panel">
        <div className="summary-head">
          <h3>Hand {table.handNo} results {table.closing && <span className="chip">Final hand</span>}</h3>
          <button className="link" onClick={() => setHidden(true)}>see table</button>
        </div>
        <div className="summary-rows" style={{ height: n * ROW_H }}>
          {rows.map((r) => {
            const place = slot.get(r.hp.id)!;
            const busted = r.hp.status === 'busted';
            return (
              <div key={r.hp.id}
                className={'summary-row' + (r.hp.id === meId ? ' me' : '') + (r.revealed ? ' revealed' : '')
                  + (r.hp.status === 'full' ? ' full' : '')}
                style={{ transform: `translateY(${place * ROW_H}px)`, height: ROW_H - 6 }}>
                <span className="sr-rank">{allRevealed ? place + 1 : ''}</span>
                <span className="sr-name">{r.seat?.name ?? '(left)'}{r.hp.id === meId && ' (you)'}</span>
                <span className="sr-delta">
                  {r.revealed && (busted
                    ? <span className="delta bust">Busted!</span>
                    : <span className={'delta' + (r.hp.status === 'full' ? ' full' : '')}>
                        +{r.pts}{r.hp.status === 'full' && ' 🎉'}
                      </span>)}
                </span>
                <span className="sr-total">{r.shown}</span>
              </div>
            );
          })}
        </div>
        <div className="summary-foot">
          {paused ? (
            <span>⏸ The host paused the game.</span>
          ) : showCountdown ? (
            table.closing ? (
              countdown > 0
                ? <>Round over · leaderboard in <span key={countdown} className="countdown">{countdown}</span></>
                : <span className="muted">Heading to leaderboard…</span>
            ) : (
              <>Next hand in <span key={countdown} className="countdown">{countdown}</span></>
            )
          ) : (
            <span className="muted">{table.closing ? 'Adding up final scores…' : 'Adding up scores…'}</span>
          )}
        </div>
      </div>
    </div>
  );
}
