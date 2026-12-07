import { useRef, useState } from 'react';
import type { Card, PublicState } from '../../shared/types';
import { fmtClock, useServerNow } from './store';
import { Delta, Moved, ordinal, useBoardAnimation, useFlip } from './reveal';
import { play, setSoundSettings, useSoundSettings } from './sounds';
import { FULLY_LOADED_BONUS, FULLY_LOADED_COUNT } from '../../server/game/engine';
import { NUMBER_COUNTS, SPECIALS } from '../../server/game/deck';
import { CHAMPIONS_MULTIPLIER } from '../../server/leaderboard';

const specialCount = (kind: Card['kind']) => SPECIALS.filter((c) => c.kind === kind).length;
const DECK_SIZE = Object.values(NUMBER_COUNTS).reduce((a, n) => a + n, 0) + SPECIALS.length;

export const SCORING_LABEL: Record<string, string> = {
  hybrid: 'Average per hand + placement bonus',
  total: 'Total points',
  average: 'Average points per hand',
  placement: 'Table placement points',
};

export function RoundBanner({ pub, big = false, atTable = false }: { pub: PublicState; big?: boolean; atTable?: boolean }) {
  const now = useServerNow();
  const r = pub.round;
  let title: string;
  let sub = '';
  let cls = 'banner';
  if (!r) {
    title = `Welcome to ${pub.settings.eventTitle}!`;
    sub = 'The host will start round 1 soon.';
  } else {
    const name = r.final ? 'Final round' : `Round ${r.id}`;
    if (r.status === 'active') {
      title = `${name} · ${fmtClock(r.endsAt - now)} left`;
      sub = atTable ? '' : 'Start or join a table with the people in your breakout room.';
      cls += ' live';
      if (r.endsAt - now < 60_000) cls += ' urgent';
    } else if (r.status === 'paused') {
      title = `${name} · paused (${fmtClock(r.remainingMs ?? 0)} left)`;
      cls += ' paused';
    } else if (r.status === 'ending') {
      title = `${name} · time's up!`;
      sub = atTable ? 'Last hand of the round!' : 'Tables are finishing their last hands…';
      cls += ' urgent';
    } else {
      title = `${name} complete`;
      if (!r.revealed) {
        sub = r.revealAt ? '🥁 Revealing the scores…' : 'Head back to the main room: the host will reveal the scores!';
        cls += ' paused';
      } else sub = r.final ? 'Thanks for playing! Happy holidays! 🎄' : 'Head back to the main room. Next round coming up!';
    }
  }
  return (
    <div className={cls + (big ? ' big' : '')}>
      <div className="banner-title">{title}</div>
      {sub && <div className="banner-sub">{sub}</div>}
    </div>
  );
}

/**
 * Shown above the leaderboards while the latest round's scores are still hidden, so it's clear the
 * standings are from before that round and its scores are still to come.
 */
export function StandingsNote({ pub, big = false }: { pub: PublicState; big?: boolean }) {
  const r = pub.round;
  if (!r || r.revealed) return null;
  const name = r.final ? 'Final round' : `Round ${r.id}`;
  const asOf = r.id > 1 ? <>Standings below are <b>as of the end of Round {r.id - 1}</b>.</> : <>No scores are on the leaderboards yet.</>;
  const next = r.revealAt ? <><b>{name}</b> scores are being added right now…</>
    : r.status === 'ended' ? <><b>{name}</b> scores are in and will be added when the host reveals them. Stay tuned!</>
    : <><b>{name}</b> scores will be added when the host reveals them after the round.</>;
  return (
    <div className={'standings-note' + (big ? ' big' : '')} role="note">
      <span aria-hidden="true">🔒</span> <span>{asOf} {next}</span>
    </div>
  );
}

export function PlayerBoard({ pub, meId, limit = 15 }: { pub: PublicState; meId?: string; limit?: number }) {
  const rows = pub.leaderboard.filter((r) => r.hands > 0);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const a = useBoardAnimation(rows.map((r) => ({ key: r.id, value: r.total, rank: r.rank })));
  const body = useRef<HTMLTableSectionElement>(null);
  const top = a.order.slice(0, limit);
  // Hold the old stars until the rows re-sort so they don't give the new top N away early.
  const shownChamps = useRef(pub.championIds);
  if (!a.counting) shownChamps.current = pub.championIds;
  const champs = new Set(shownChamps.current);
  useFlip(body, top, a.active);
  const mine = meId && byId.has(meId) && !top.includes(meId) ? byId.get(meId)! : undefined;
  const row = (id: string, cls = '') => {
    const r = byId.get(id)!;
    return (
      <tr key={id} data-key={id} className={(id === meId ? 'me ' : '') + cls}>
        <td>{a.rank(id)}</td>
        <td>{r.name}{champs.has(id) && <span title="Champions Table" className="star"> ⭐</span>}<Moved n={a.moved(id)} /></td>
        <td className="muted">{r.dept}</td>
        <td className="num"><Delta d={a.delta(id)} />{a.value(id)}</td>
      </tr>
    );
  };
  return (
    <div className={'board' + (a.active ? ' revealing' : '')}>
      <h3>🏆 Top Players</h3>
      {rows.length === 0 ? (
        <p className="muted">No scores yet.</p>
      ) : (
        <table>
          <thead>
            <tr><th>#</th><th>Name</th><th>House</th><th className="num">Score</th></tr>
          </thead>
          <tbody ref={body}>
            {top.map((id) => row(id))}
            {mine && (
              <>
                <tr className="gap"><td colSpan={4}>⋯</td></tr>
                {row(mine.id)}
              </>
            )}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function DeptBoard({ pub, myDept }: { pub: PublicState; myDept?: string }) {
  const byDept = new Map(pub.departments.map((d) => [d.dept, d]));
  const a = useBoardAnimation(pub.departments.map((d) => ({ key: d.dept, value: d.avg, rank: d.rank })));
  const body = useRef<HTMLTableSectionElement>(null);
  useFlip(body, a.order, a.active);
  return (
    <div className={'board' + (a.active ? ' revealing' : '')}>
      <h3>🏰 House Standings <span className="muted small">(average per player)</span></h3>
      {pub.departments.length === 0 ? (
        <p className="muted">No scores yet.</p>
      ) : (
        <table>
          <thead>
            <tr><th>#</th><th>House</th><th className="num">Players</th><th className="num">Avg</th></tr>
          </thead>
          <tbody ref={body}>
            {a.order.map((dept) => {
              const d = byDept.get(dept)!;
              return (
                <tr key={dept} data-key={dept} className={dept === myDept ? 'me' : ''}>
                  <td>{a.rank(dept)}</td><td>{dept}<Moved n={a.moved(dept)} /></td>
                  <td className="num muted">{d.players}</td>
                  <td className="num"><Delta d={a.delta(dept)} />{a.value(dept)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

type StatRow = PublicState['leaderboard'][number];

/** One small top-N stat table. Rows tie (share a rank) when their values are equal. */
function StatBoard({ title, rows, value, unit }: {
  title: string; rows: StatRow[]; value: (r: StatRow) => number; unit: string;
}) {
  let rank = 0;
  return (
    <div className="board">
      <h3>{title}</h3>
      {rows.length === 0 ? (
        <p className="muted">No stats yet.</p>
      ) : (
        <table>
          <tbody>
            {rows.map((r, i) => {
              if (i === 0 || value(r) !== value(rows[i - 1])) rank = i + 1;
              return (
                <tr key={r.id}>
                  <td>{rank}</td>
                  <td>{r.name}<div className="muted small">{r.dept}</div></td>
                  <td className="num">{value(r)} <span className="muted small">{unit}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Fewest busts / most busts / most fully loaded, top 3 each, across all rounds. */
export function StatBoards({ pub, limit = 3 }: { pub: PublicState; limit?: number }) {
  const played = pub.leaderboard.filter((r) => r.hands > 0);
  const byName = (a: StatRow, b: StatRow) => a.name.localeCompare(b.name);
  // Fewest busts: among equal bust counts, whoever played more hands ranks higher.
  const fewest = [...played].sort((a, b) => a.busts - b.busts || b.hands - a.hands || byName(a, b)).slice(0, limit);
  const most = played.filter((r) => r.busts > 0)
    .sort((a, b) => b.busts - a.busts || a.hands - b.hands || byName(a, b)).slice(0, limit);
  const loaded = played.filter((r) => r.fullyLoaded > 0)
    .sort((a, b) => b.fullyLoaded - a.fullyLoaded || a.hands - b.hands || byName(a, b)).slice(0, limit);
  return (
    <div className="stat-boards">
      <StatBoard title="🛡️ Fewest Busts" rows={fewest} value={(r) => r.busts} unit="busts" />
      <StatBoard title="💥 Most Busts" rows={most} value={(r) => r.busts} unit="busts" />
      <StatBoard title="🎰 Most Fully Loaded" rows={loaded} value={(r) => r.fullyLoaded} unit="×" />
    </div>
  );
}

const SPECIAL: Record<string, { icon: string; label: string }> = {
  gift: { icon: '🎁', label: 'Gift' },
  eggnog: { icon: '🥛', label: 'Eggnog ×2' },
  mistletoe: { icon: '🌿', label: 'Mistletoe' },
  snowball: { icon: '❄️', label: 'Snowball' },
  frostbite: { icon: '🥶', label: 'Frostbite' },
};

export function cardLabel(c: Card): string {
  if (c.kind === 'number') return String(c.value);
  if (c.kind === 'gift') return `Gift +${c.value}`;
  return SPECIAL[c.kind].label;
}

export function CardView({ card, bust = false, small = false }: { card: Card; bust?: boolean; small?: boolean }) {
  const cls = `card ${card.kind} v${card.value}${bust ? ' bust' : ''}${small ? ' small' : ''}`;
  if (card.kind === 'number') {
    return <div className={cls} data-cid={card.id}><span className="corner">{card.value}</span><span className="big">{card.value}</span></div>;
  }
  const s = SPECIAL[card.kind];
  return (
    <div className={cls} data-cid={card.id} title={cardLabel(card)}>
      <span className="icon">{s.icon}</span>
      <span className="lbl">{card.kind === 'gift' ? `+${card.value}` : s.label}</span>
    </div>
  );
}

/** "1st 10, 2nd 7, 3rd 5" from a points-per-place list, leaving off trailing zeros. */
function placeList(points: number[], plus = false): string {
  let n = points.length;
  while (n > 0 && !points[n - 1]) n--;
  return points.slice(0, n).map((v, i) => `${ordinal(i + 1)} ${plus ? '+' : ''}${v}`).join(', ');
}

/** How round scores become leaderboard points, for the scoring mode the host picked. */
function ScoringRules({ s }: { s: PublicState['settings'] }) {
  const min = s.minHandsForAverage;
  const average = (
    <>
      your <b>average points per hand</b>: your round score ÷ the hands you played (busts count as hands worth 0)
      {min > 1 && <>. Fewer than {min} hands still divides by {min}, so keep playing</>}
    </>
  );
  const places = s.scoringMode === 'hybrid' ? placeList(s.hybridBonus, true) : placeList(s.placementPoints);
  return (
    <>
      <h4>Scoring and the leaderboards</h4>
      <ul>
        <li>The <b>round score</b> shown at your table is the total of your hand scores so far this round.</li>
        {s.scoringMode === 'total' && (
          <li>When the round ends, your <b>leaderboard points</b> are simply your round score: every point you bank counts.</li>
        )}
        {s.scoringMode === 'average' && (
          <li>When the round ends, your <b>leaderboard points</b> are {average}.</li>
        )}
        {s.scoringMode === 'placement' && (
          <li>
            When the round ends, your <b>leaderboard points</b> come from where your round score places you at your table: {places}
            {' '}(no points below that). Ties share the better place.
          </li>
        )}
        {s.scoringMode === 'hybrid' && (
          <>
            <li>When the round ends, your <b>leaderboard points</b> are {average}…</li>
            <li>…plus a <b>placement bonus</b> for where your round score places you at your table: {places}. Ties share the better place.</li>
          </>
        )}
        <li>Round scores stay off the leaderboards until the host <b>reveals</b> them after the round. Your <b>event total</b> is your leaderboard points from every round added up.</li>
        <li>🏰 <b>House standings</b> are the average event total of each house's players (everyone who has played a hand), so every player counts.</li>
        <li>⭐ The <b>top {s.finalTableSize}</b> players after the regular rounds play the final round together at the Champions Table, where leaderboard points count for <b>{CHAMPIONS_MULTIPLIER}×</b>.</li>
      </ul>
    </>
  );
}

export function HowToPlay({ open = false, settings }: { open?: boolean; settings?: PublicState['settings'] }) {
  return (
    <details className="howto" open={open}>
      <summary>How to play {settings?.eventTitle ?? 'Jingle Jackpot'}</summary>
      {!window.location.pathname.startsWith('/how-to-play') && (
        <p><a className="howto-watch" href="/how-to-play" target="_blank" rel="noopener">▶ Watch a sample hand</a></p>
      )}
      <ul>
        <li>Each hand starts with everyone being <b>dealt one card</b>. A snowball or frostbite dealt is played right away, before the deal goes on.</li>
        <li>On your turn, <b>Flip</b> a card or <b>Bank</b> the points you have.</li>
        <li>Flip a number you <b>already have</b> and you <b>bust</b>: 0 points this hand.</li>
        <li>Your score is the sum of your numbers with any Gift modifiers and Fully loaded bonus.</li>
        <li>Get <b>{FULLY_LOADED_COUNT} different numbers</b> and you're <b>Fully loaded!</b> You get a <b>+{FULLY_LOADED_BONUS} bonus</b> and the hand ends at once.</li>
        <li>The hand ends when everyone has banked, busted, been frozen, or hits Fully loaded!</li>
        <li>Snooze and you lose: if your turn timer runs out, you bank automatically.</li>
      </ul>
      {settings && <ScoringRules s={settings} />}
      <h4>The deck ({DECK_SIZE} cards)</h4>
      <ul>
        <li>
          <b>Number cards</b>:{' '}
          {Object.entries(NUMBER_COUNTS).map(([n, count]) => `${n}×${count}`).join(', ')}.
          Higher numbers are worth more but are more likely to repeat.
        </li>
      </ul>
      <h4>Special cards</h4>
      <ul>
        <li>🎁 <b>Gift</b> (×{specialCount('gift')}): one each of {SPECIALS.filter((c) => c.kind === 'gift').map((c) => `+${c.value}`).join(', ')} points.</li>
        <li>🥛 <b>Eggnog</b> (×{specialCount('eggnog')}): doubles the value of your non-Gift cards.</li>
        <li>🌿 <b>Mistletoe</b> (×{specialCount('mistletoe')}): saves you from one bust (each one you hold saves one).</li>
        <li>🥶 <b>Frostbite</b> (×{specialCount('frostbite')}): pick any player still in the hand, including yourself (if you're the last one in, it freezes you). Their cards lock in and they're out for the rest of the hand, keeping their points.</li>
        <li>❄️ <b>Snowball</b> (×{specialCount('snowball')}): throw it at any player still in, yourself included (you have to if you're the last one left). They must flip 3 cards right away (they stop early if they bust). If they flip a snowball or frostbite, they play it before flipping the rest.</li>
      </ul>
    </details>
  );
}

export function useError(): [string, (e: unknown) => void, () => void] {
  const [err, setErr] = useState('');
  return [err, (e) => setErr(e instanceof Error ? e.message : String(e)), () => setErr('')];
}

export function ConnectionDot({ connected }: { connected: boolean }) {
  return connected ? null : <div className="offline">Reconnecting…</div>;
}

/** 🔊/🔇 toggle plus a volume slider (hidden while muted). Settings are saved in this browser. */
export function SoundControl({ className = '' }: { className?: string }) {
  const { enabled, volume } = useSoundSettings();
  const preview = () => play('bank');
  return (
    <span className={'sound-ctl ' + className}>
      <button type="button" className="sound-toggle"
        aria-label={enabled ? 'Mute sounds' : 'Turn sounds on'} title={enabled ? 'Mute sounds' : 'Turn sounds on'}
        onClick={() => { setSoundSettings({ enabled: !enabled }); if (!enabled) preview(); }}>
        {enabled ? '🔊' : '🔇'}
      </button>
      {enabled && (
        <input type="range" min={0} max={1} step={0.05} value={volume} aria-label="Sound volume"
          onChange={(e) => setSoundSettings({ volume: Number(e.target.value) })}
          onPointerUp={preview} onKeyUp={preview} />
      )}
    </span>
  );
}
