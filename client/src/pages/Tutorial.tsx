import { useCallback, useEffect, useMemo, useState } from 'react';
import type { HandPlayer, HandView, TableView } from '../../../shared/types';
import { FULLY_LOADED_CELEBRATION_MS } from '../../../shared/summary';
import { FULLY_LOADED_BONUS, numbersOf, scoreOf } from '../../../server/game/engine';
import { HowToPlay, SoundControl } from '../components';
import { useStore } from '../store';
import { INTRO_CAPTION, SEATS, buildTutorial, type Beat } from '../tutorialScript';
import { FullyLoaded } from './FullyLoaded';
import { RunningScoreboard } from './Scoreboard';
import { DeckPile, EventLog, PlayerHand } from './Table';
import { TableFx } from './TableFx';

/** How long a ghost button shows as pressed before its card is flipped. */
const PRESS_MS = 650;
/** Hold on the empty table before the first flip. */
const INTRO_MS = 5200;
/** Let the last card land and the pips fill before the celebration covers the table. */
const CELEBRATE_DELAY_MS = 1300;

const NAMES = Object.fromEntries(SEATS.map((s) => [s.id, s.name]));
type EndPhase = 'none' | 'celebrate' | 'scores';

/**
 * /how-to-play: a scripted sample hand played back with the real table components and
 * animations, a caption per beat, and "ghost" Flip/Bank buttons showing what each player clicks.
 */
export default function Tutorial() {
  const { frames, beats } = useMemo(buildTutorial, []);
  const { offset, pub } = useStore();
  /** Index into frames of the table on screen. */
  const [shown, setShown] = useState(0);
  /** Beat whose button is being pressed (the table still shows the frame before it). */
  const [pressing, setPressing] = useState<number | null>(null);
  const [playing, setPlaying] = useState(true);
  /** Bumped to throw away queued animations (replay, stepping back). */
  const [fxKey, setFxKey] = useState(0);
  const [endPhase, setEndPhase] = useState<EndPhase>('none');
  const [endedAt, setEndedAt] = useState(0);
  const atEnd = shown >= beats.length;

  const title = pub?.settings.eventTitle ?? 'Jingle Jackpot';
  useEffect(() => { document.title = `How to play · ${title}`; }, [title]);

  // Pressed button → apply the beat.
  useEffect(() => {
    if (pressing === null) return;
    const t = setTimeout(() => { setShown(pressing + 1); setPressing(null); }, PRESS_MS);
    return () => clearTimeout(t);
  }, [pressing]);

  const startBeat = useCallback((i: number) => {
    if (i >= beats.length) return;
    if (beats[i].action.t === 'continue') setShown(i + 1);
    else setPressing(i);
  }, [beats]);

  // Autoplay: hold on each beat long enough to read it, then start the next one.
  useEffect(() => {
    if (!playing || pressing !== null) return;
    if (atEnd) { setPlaying(false); return; }
    const hold = shown === 0 ? INTRO_MS : beats[shown - 1].ms;
    const t = setTimeout(() => startBeat(shown), hold);
    return () => clearTimeout(t);
  }, [playing, pressing, shown, atEnd, beats, startBeat]);

  // After the last beat: let the card land, celebrate, then show the scores.
  useEffect(() => {
    setEndPhase('none');
    if (!atEnd) return;
    const a = setTimeout(() => {
      setEndedAt(Date.now() + offset + FULLY_LOADED_CELEBRATION_MS);
      setEndPhase('celebrate');
    }, CELEBRATE_DELAY_MS);
    const b = setTimeout(() => setEndPhase('scores'), CELEBRATE_DELAY_MS + FULLY_LOADED_CELEBRATION_MS);
    return () => { clearTimeout(a); clearTimeout(b); };
    // offset only matters at the moment the celebration starts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atEnd, fxKey]);

  const replay = useCallback(() => {
    setPressing(null);
    setShown(0);
    setFxKey((k) => k + 1);
    setPlaying(true);
  }, []);
  const back = useCallback(() => {
    setPlaying(false);
    setPressing(null);
    setShown((s) => Math.max(0, s - (pressing === null ? 1 : 0)));
    setFxKey((k) => k + 1);
  }, [pressing]);
  const next = useCallback(() => {
    setPlaying(false);
    if (pressing !== null) { setShown(pressing + 1); setPressing(null); }
    else startBeat(shown);
  }, [pressing, shown, startBeat]);
  const togglePlay = useCallback(() => {
    if (atEnd) replay();
    else setPlaying((p) => !p);
  }, [atEnd, replay]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest('button, input, select, textarea, summary')) return;
      if (e.key === ' ') { e.preventDefault(); togglePlay(); }
      else if (e.key === 'ArrowRight') next();
      else if (e.key === 'ArrowLeft') back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, next, back]);

  const hand = frames[shown];
  const pressedBeat = pressing === null ? null : beats[pressing];
  const captionIdx = pressing ?? shown - 1;
  const caption = captionIdx < 0 ? INTRO_CAPTION : beats[captionIdx].caption;
  const table: TableView = {
    serverNow: Date.now() + offset,
    id: 'tutorial',
    code: 'DEMO',
    leaderId: 'alice',
    isChampions: false,
    status: 'playing',
    closing: false,
    handNo: 1,
    seats: SEATS.map((s) => {
      const p = hand.players.find((x) => x.id === s.id);
      return { ...s, roundPoints: hand.ended && p ? scoreOf(p) : 0 };
    }),
    hand,
    turnDeadline: null,
    nextHandAt: null,
    handEndedAt: endedAt,
  };
  const fullyLoaded = hand.players.find((p) => p.status === 'full');

  return (
    <div className="page tutorial">
      <div className="topbar">
        <span className="brand">🎁 How to play {title}</span>
        <span className="topbar-right">
          <a href="/">Back to the game →</a>
          <SoundControl />
        </span>
      </div>

      <div className="tut-caption panel" aria-live="polite">
        <div key={captionIdx} className="tut-caption-text">{caption}</div>
        <div className="tut-controls">
          <button className="ghost" onClick={replay} title="Start over">⏮ Replay</button>
          <button className="ghost" onClick={back} disabled={shown === 0 && pressing === null} title="Back (←)">◀ Back</button>
          <button className="primary" onClick={togglePlay} title="Play / pause (space)">
            {atEnd ? '↻ Watch again' : playing ? '⏸ Pause' : '▶ Play'}
          </button>
          <button className="ghost" onClick={next} disabled={atEnd} title="Next (→)">Next ▶</button>
          <span className="tut-progress" aria-label={`Step ${shown} of ${beats.length}`}>
            <span style={{ width: `${(shown / beats.length) * 100}%` }} />
          </span>
        </div>
      </div>

      <div className="play-strip">
        <DeckPile count={hand.deckCount} />
        <div className="play-center">
          <div className="status-line"><Status hand={hand} /></div>
          <GhostButtons hand={hand} pressed={pressedBeat} />
        </div>
      </div>

      <div className="table-main">
        <RunningScoreboard table={table} meId="" />
        <div className="hands">
          {hand.players.map((p, i) => (
            <PlayerHand key={p.id} p={p} seat={table.seats[i]} isTurn={!hand.ended && i === hand.turn} isMe={false} />
          ))}
        </div>
      </div>
      <TableFx key={fxKey} events={hand.events} handNo={fxKey} names={NAMES} meId="" />
      <EventLog events={hand.events} names={NAMES} />
      <HowToPlay settings={pub?.settings} />

      {endPhase === 'celebrate' && fullyLoaded && <FullyLoaded table={table} player={fullyLoaded} meId="" />}
      {endPhase === 'scores' && <FinalScores hand={hand} onReplay={replay} onClose={() => setEndPhase('none')} />}
    </div>
  );
}

function Status({ hand }: { hand: HandView }) {
  if (hand.ended) return <span>Hand over!</span>;
  const t = hand.pending ? null : hand.throwing;
  if (t) {
    return <span>❄️ {NAMES[t.byId]} hit {NAMES[t.targetId]} with a snowball! {t.left} {t.left === 1 ? 'card' : 'cards'} to go…</span>;
  }
  if (hand.pending) return <span className="your-turn">❄️ {NAMES[hand.pending.playerId]} is aiming a snowball…</span>;
  return <span className="your-turn">🎅 {NAMES[hand.players[hand.turn].id]}'s turn</span>;
}

/** What the acting player sees on their screen, with the button they click lit up. */
function GhostButtons({ hand, pressed }: { hand: HandView; pressed: Beat | null }) {
  if (hand.ended || (hand.throwing && !hand.pending)) return <div className="actions tut-ghost" />;
  const actorId = hand.pending?.playerId ?? hand.players[hand.turn].id;
  const actor = hand.players.find((p) => p.id === actorId)!;
  const a = pressed?.action;
  const cls = (base: string, on: boolean) => `${base} tut-btn${on ? ' pressed' : ''}`;
  return (
    <div className="actions tut-ghost" aria-hidden="true">
      <span className="tut-ghost-label">{NAMES[actorId]}'s buttons</span>
      {hand.pending ? (
        hand.players.filter((p) => p.status === 'active').map((p) => (
          <button key={p.id} tabIndex={-1} className={cls('primary', a?.t === 'target' && a.target === p.id)}>
            ❄️ {p.id === actorId ? 'Myself' : NAMES[p.id]}
          </button>
        ))
      ) : (
        <>
          <button tabIndex={-1} className={cls('primary big', a?.t === 'flip')}>Flip a card</button>
          <button tabIndex={-1} className={cls('secondary big', a?.t === 'bank')} disabled={numbersOf(actor).length === 0}>
            Bank {scoreOf(actor)} pts
          </button>
        </>
      )}
    </div>
  );
}

/** How a player's hand score adds up, e.g. "(3 + 11) × 2 Eggnog". */
function scoreMath(p: HandPlayer): string {
  if (p.status === 'busted') return 'Busted';
  const nums = numbersOf(p);
  const sum = nums.reduce((a, b) => a + b, 0);
  const eggnog = p.cards.some((c) => c.kind === 'eggnog');
  const gifts = p.cards.filter((c) => c.kind === 'gift').map((c) => c.value);
  let s = nums.join(' + ');
  if (eggnog) s = `(${s}) × 2 Eggnog`;
  else if (nums.length > 1) s += ` = ${sum}`;
  if (gifts.length) s += gifts.map((g) => ` + ${g} Gift`).join('');
  if (p.status === 'full') s += `, +${FULLY_LOADED_BONUS} Fully loaded`;
  return s;
}

function FinalScores({ hand, onReplay, onClose }: { hand: HandView; onReplay: () => void; onClose: () => void }) {
  const rows = [...hand.players].sort((a, b) => scoreOf(b) - scoreOf(a));
  return (
    <div className="summary-backdrop" role="dialog" aria-label="Sample hand results">
      <div className="summary panel tut-final">
        <h3>Hand results</h3>
        <ol className="tut-final-rows">
          {rows.map((p) => (
            <li key={p.id} className={p.status}>
              <span className="tut-final-name">{NAMES[p.id]}</span>
              <span className="tut-final-math">{scoreMath(p)}</span>
              <span className="tut-final-pts">{scoreOf(p)}{p.status === 'full' && ' 🎉'}</span>
            </li>
          ))}
        </ol>
        <p className="muted small">
          This hand had no 🎁 Gift or 🥶 Frostbite cards. They're explained in the full rules under the table.
          Each hand's points add up over the round, and the top scores win!
        </p>
        <div className="actions">
          <button className="primary gold" onClick={onReplay}>↻ Watch again</button>
          <button className="ghost dark" onClick={onClose}>See the table</button>
          <a className="tut-play" href="/">Play now →</a>
        </div>
      </div>
    </div>
  );
}
