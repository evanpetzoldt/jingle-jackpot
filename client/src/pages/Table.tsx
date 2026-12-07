import { useEffect, useRef, useState } from 'react';
import type { HandEvent, HandPlayer, Me, PublicState, SeatView, TableView } from '../../../shared/types';
import { FULLY_LOADED_BONUS, FULLY_LOADED_COUNT, numbersOf, scoreOf } from '../../../server/game/engine';
import { CHAMPIONS_MULTIPLIER } from '../../../server/leaderboard';
import { CardView, HowToPlay, RoundBanner, cardLabel, useError } from '../components';
import { call, useServerNow } from '../store';
import { Header } from './Lobby';
import { HandSummary, RunningScoreboard } from './Scoreboard';
import { FullyLoaded } from './FullyLoaded';
import { TableFx } from './TableFx';
import { play } from '../sounds';
import { useFxHolds } from '../fxHold';

export default function Table({ me, table, pub }: { me: Me; table: TableView; pub: PublicState }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr, clearErr] = useError();
  const now = useServerNow(200);
  const isLeader = table.leaderId === me.id;
  const hand = table.hand;
  const names = Object.fromEntries(table.seats.map((s) => [s.id, s.name]));
  const seatById = Object.fromEntries(table.seats.map((s) => [s.id, s]));
  const paused = pub.round?.status === 'paused';

  async function run(event: string, ...args: unknown[]) {
    clearErr();
    setBusy(true);
    try { await call(event, ...args); } catch (e) { setErr(e); } finally { setBusy(false); }
  }

  // A snowball or frostbite flipped mid-throw pauses the throw until it's played.
  const throwing = hand && !hand.ended && !hand.pending ? hand.throwing : null;
  const dealing = hand && !hand.ended && !throwing && !hand.pending ? hand.dealing : null;
  const actor = hand && !hand.ended && !throwing && !dealing ? hand.pending?.playerId ?? hand.players[hand.turn]?.id : null;
  const myTurn = actor === me.id && !paused;
  const myHand = hand?.players.find((p) => p.id === me.id);
  const targeting = hand?.pending?.playerId === me.id ? hand.pending.card : null;
  const turnLeft = table.turnDeadline ? table.turnDeadline - now : 0;
  const fullyLoaded = hand?.players.find((p) => p.status === 'full');

  // A gentle ding when it becomes your turn (including having to aim a snowball or frostbite).
  const wasMyTurn = useRef(myTurn);
  useEffect(() => {
    if (myTurn && !wasMyTurn.current) play('turn');
    wasMyTurn.current = myTurn;
  }, [myTurn]);

  return (
    <div className="page">
      <Header me={me} title={pub.settings.eventTitle} />
      <RoundBanner pub={pub} atTable />
      <div className="table-head">
        <div>
          {table.isChampions ? (
            <div className="champs-title">⭐ Champions Table ⭐ <span className="chip">{CHAMPIONS_MULTIPLIER}× points</span></div>
          ) : (
            <div className="code-display">Table code <b>{table.code}</b></div>
          )}
          <div className="muted small">
            {table.seats.length} players · leader: {names[table.leaderId]}
            {table.handNo > 0 && ` · hand ${table.handNo}`}
          </div>
        </div>
        {!(table.isChampions && pub.round && pub.round.status !== 'ended') && (
          <button className="ghost" disabled={busy} onClick={() => confirm('Leave this table?') && run('table:leave')}>
            Leave table
          </button>
        )}
      </div>

      {table.status === 'waiting' && (
        <div className="panel waiting">
          <h3>Waiting for players</h3>
          <ul className="seat-list">
            {table.seats.map((s) => (
              <li key={s.id}>
                <Dot s={s} /> {s.name} <span className="muted">· {s.dept}</span>
                {s.id === table.leaderId && <span className="chip">leader</span>}
                {isLeader && s.id !== me.id && !table.isChampions && (
                  <button className="link" onClick={() => run('table:kick', s.id)}>remove</button>
                )}
              </li>
            ))}
          </ul>
          {isLeader ? (
            <button className="primary big" disabled={busy || table.seats.length < 2 || pub.round?.status !== 'active'}
              onClick={() => run('table:deal')}>
              {table.seats.length < 2 ? 'Need at least 2 players' : `Deal (${table.seats.length} players)`}
            </button>
          ) : (
            <p className="muted">Waiting for {names[table.leaderId]} to deal…</p>
          )}
        </div>
      )}

      {hand && (
        <>
          <div className="play-strip">
            <DeckPile count={hand.deckCount} />
            <div className="play-center">
              <div className="status-line">
                {paused ? (
                  <span>⏸ The host paused the game.</span>
                ) : hand.ended ? (
                  <span>
                    Hand over!{' '}
                    {table.closing ? 'That was the last hand of the round.' :
                      table.nextHandAt ? `Next hand in ${Math.max(0, Math.ceil((table.nextHandAt - now) / 1000))}…` : ''}
                  </span>
                ) : throwing ? (
                  <span className={throwing.targetId === me.id ? 'your-turn' : ''}>
                    ❄️ {throwing.byId === throwing.targetId
                      ? throwing.targetId === me.id ? 'You threw the snowball at yourself!' : `${names[throwing.targetId]} threw the snowball at themselves!`
                      : `${names[throwing.byId] ?? 'Someone'} hit ${throwing.targetId === me.id ? 'you' : names[throwing.targetId]} with a snowball!`}
                    {' '}{throwing.left} {throwing.left === 1 ? 'card' : 'cards'} to go…
                  </span>
                ) : dealing ? (
                  <span>🃏 Dealing everyone their first card…</span>
                ) : targeting === 'snowball' ? (
                  <span className="your-turn">
                    ❄️ You {hand.dealing && !hand.throwing ? 'were dealt' : 'flipped'} a snowball! Pick who to hit. They must flip 3 cards right away, stopping early if they bust. <TurnTimer ms={turnLeft} mine />
                  </span>
                ) : targeting === 'frostbite' ? (
                  <span className="your-turn">
                    🥶 You {hand.dealing && !hand.throwing ? 'were dealt' : 'flipped'} frostbite! Pick who to freeze. Their cards lock in and they're out for the rest of the hand, keeping their points. <TurnTimer ms={turnLeft} mine />
                  </span>
                ) : myTurn ? (
                  <span className="your-turn">🎅 Your turn! <TurnTimer ms={turnLeft} mine /></span>
                ) : (
                  <span>
                    {hand.pending
                      ? `${names[hand.pending.playerId]} ${hand.pending.card === 'snowball' ? 'is aiming a snowball' : 'is choosing who to freeze'}… `
                      : `${names[actor!]}'s turn `}
                    <TurnTimer ms={turnLeft} />
                  </span>
                )}
              </div>

              {targeting && (
                <div className="actions">
                  {hand.players
                    .filter((p) => p.status === 'active')
                    .map((p) => (
                      <button key={p.id} className={targeting === 'frostbite' ? 'primary frost' : 'primary'} disabled={busy}
                        onClick={() => run('game:target', p.id)}>
                        {targeting === 'frostbite' ? '🥶' : '❄️'} {p.id === me.id ? 'Myself' : names[p.id]}
                        {targeting === 'frostbite' && ` (${scoreOf(p)} pts)`}
                      </button>
                    ))}
                </div>
              )}
              {myTurn && !targeting && myHand && (
                <div className="actions">
                  <button className="primary big" disabled={busy} onClick={() => run('game:flip')}>Flip a card</button>
                  <button className="secondary big" disabled={busy || numbersOf(myHand).length === 0}
                    onClick={() => run('game:bank')}>
                    Bank {scoreOf(myHand)} pts
                  </button>
                </div>
              )}
              {err && <div className="error">{err}</div>}
            </div>
          </div>

          <div className="table-main">
            <RunningScoreboard table={table} meId={me.id} />
            <div className="hands">
              {meFirst(hand.players, me.id).map(({ p, i }) => (
                <PlayerHand key={p.id} p={p} seat={seatById[p.id]} isTurn={!hand.ended && i === hand.turn}
                  isMe={p.id === me.id} />
              ))}
            </div>
          </div>
          {hand.ended && fullyLoaded && <FullyLoaded table={table} player={fullyLoaded} meId={me.id} />}
          {hand.ended && <HandSummary table={table} hand={hand} meId={me.id} paused={paused} />}
          <TableFx events={hand.events} handNo={table.handNo} names={names} meId={me.id} />
          <EventLog events={hand.events} names={names} />
        </>
      )}
      {!hand && err && <div className="error">{err}</div>}
      <HowToPlay settings={pub.settings} />
    </div>
  );
}

/** Rotate hand order so the viewer's hand is first, keeping original indices (used for turn). */
function meFirst(players: HandPlayer[], meId: string): { p: HandPlayer; i: number }[] {
  const indexed = players.map((p, i) => ({ p, i }));
  const start = players.findIndex((p) => p.id === meId);
  return start <= 0 ? indexed : [...indexed.slice(start), ...indexed.slice(0, start)];
}

function Dot({ s }: { s: SeatView }) {
  return <span className={'dot ' + (s.connected ? 'on' : 'off')} title={s.connected ? 'online' : 'offline'} />;
}

/** The draw pile: a stack of card backs that thins out as it runs down, with a count badge. */
export function DeckPile({ count }: { count: number }) {
  const layers = count === 0 ? 0 : count > 40 ? 4 : count > 15 ? 3 : count > 5 ? 2 : 1;
  const state = count === 0 ? ' empty' : count <= 5 ? ' low' : '';
  return (
    <div className={'deck-pile' + state}
      title={count === 0 ? 'The deck is empty: the discards get shuffled into a new deck on the next flip' : `${count} cards left in the deck`}>
      <div className="deck-stack">
        {Array.from({ length: layers }, (_, i) => (
          <div key={i} className="card-back" style={{ ['--i' as string]: layers - 1 - i }} />
        ))}
        <span key={count} className="deck-count">{count}</span>
      </div>
    </div>
  );
}

function TurnTimer({ ms, mine = false }: { ms: number; mine?: boolean }) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  // Tick through the last 5 seconds of your own turn.
  useEffect(() => {
    if (mine && s >= 1 && s <= 5) play('tick');
  }, [mine, s]);
  return <span className={'timer' + (s <= 5 ? ' low' : '')}>{s}s</span>;
}

const STATUS_LABEL: Record<string, string> = {
  active: '', banked: 'Banked', busted: 'Busted!', full: `Fully loaded! +${FULLY_LOADED_BONUS}`, frozen: 'Frozen 🥶',
};

export function PlayerHand({ p, seat, isTurn, isMe }: { p: HandPlayer; seat?: SeatView; isTurn: boolean; isMe: boolean }) {
  // Score and pips follow the cards that have landed, not ones still flying in.
  const shown = useFxHolds().visible(p);
  const unique = new Set(numbersOf(shown)).size;
  return (
    <div data-pid={p.id} className={`hand ${p.status}${isTurn ? ' turn' : ''}${isMe ? ' mine' : ''}`}>
      <div className="hand-head">
        <span className="hand-name">{seat && <Dot s={seat} />} {seat?.name ?? '(left)'}{isMe && ' (you)'}</span>
        <span className="hand-score">{scoreOf(shown)}</span>
      </div>
      <div className="cards">
        {p.cards.length === 0 && !p.bustCard && <span className="muted small">No cards yet</span>}
        {p.cards.map((c) => <CardView key={c.id} card={c} />)}
        {p.bustCard && <CardView card={p.bustCard} bust />}
      </div>
      <div className="hand-foot">
        <span className={'pips' + (p.status === 'active' && unique === FULLY_LOADED_COUNT - 1 ? ' almost' : '')} title={`${unique} of ${FULLY_LOADED_COUNT} different numbers`}>
          {Array.from({ length: FULLY_LOADED_COUNT }, (_, i) => <span key={i} className={i < unique ? 'pip on' : 'pip'} />)}
        </span>
        <span className="chip-status">{STATUS_LABEL[p.status]}</span>
      </div>
      <div className="runner" aria-hidden="true"><i /><i /></div>
      {p.status === 'banked' && (
        <span className="bank-check" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        </span>
      )}
    </div>
  );
}

function describe(e: HandEvent, names: Record<string, string>): string {
  const who = names[e.playerId] ?? 'Someone';
  const card = e.card ? cardLabel(e.card) : '';
  const auto = e.auto ? ' (auto)' : '';
  switch (e.kind) {
    case 'add': return e.dealt ? `🃏 ${who} was dealt ${card}` : `${who} flipped ${card}${auto}`;
    case 'bust': return `💥 ${who} ${e.dealt ? 'was dealt' : 'flipped'} another ${card} and busted${auto}`;
    case 'saved': return `🌿 Mistletoe saved ${who} from a second ${card}`;
    case 'full': return `🎉 ${who} flipped ${card} and is FULLY LOADED! +${FULLY_LOADED_BONUS} and the hand ends`;
    case 'snowball': return `❄️ ${who} ${e.dealt ? 'was dealt' : 'flipped'} a snowball`;
    case 'throw': return e.byId === e.playerId
      ? `❄️ ${who} threw the snowball at themselves${auto}`
      : `❄️ ${names[e.byId!] ?? 'Someone'} threw a snowball at ${who}${auto}`;
    case 'thrown': return e.byId === e.playerId
      ? `❄️ ${who} hit themselves and flipped ${card}${auto}`
      : `❄️ ${names[e.byId!] ?? 'Someone'} hit ${who}, who flipped ${card}${auto}`;
    case 'discarded': return `${who} ${e.dealt ? 'was dealt' : 'flipped'} ${card}, which has no effect`;
    case 'bank': return `💰 ${who} banked${auto}`;
    case 'shuffle': return '🔀 The deck ran out, so the discards were shuffled into a new deck';
    case 'frostbite': return `🥶 ${who} ${e.dealt ? 'was dealt' : 'flipped'} frostbite`;
    case 'frozen': return e.byId === e.playerId
      ? `🥶 ${who} froze themselves and locked in their points${auto}`
      : `🥶 ${names[e.byId!] ?? 'Someone'} froze ${who}, locking in their points${auto}`;
  }
}

export function EventLog({ events, names }: { events: HandEvent[]; names: Record<string, string> }) {
  const holds = useFxHolds();
  // Events appear once their card or projectile has landed.
  events = events.filter((e) => !holds.event(e));
  if (!events.length) return null;
  return (
    <ul className="log">
      {events.slice(-6).reverse().map((e, i) => <li key={e.seq ?? events.length - i} className={i === 0 ? 'latest' : ''}>{describe(e, names)}</li>)}
    </ul>
  );
}
