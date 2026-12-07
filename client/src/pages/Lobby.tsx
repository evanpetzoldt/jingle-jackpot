import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Me, PublicState } from '../../../shared/types';
import { CHAMPIONS_MULTIPLIER } from '../../../server/leaderboard';
import { DeptBoard, HowToPlay, PlayerBoard, RoundBanner, SCORING_LABEL, SoundControl, StandingsNote, StatBoards, useError } from '../components';
import { call } from '../store';
import { useSoundSettings } from '../sounds';
import { RevealCountdown, RoundSummaryCard, useRevealCountdown } from '../reveal';

export default function Lobby({ me, pub, discardedHand = false }: { me: Me; pub: PublicState; discardedHand?: boolean }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr, clearErr] = useError();
  const sound = useSoundSettings();
  const r = pub.round;
  const tablesOpen = r && (r.status === 'active' || r.status === 'paused');
  // When the drumroll starts, bring the leaderboards into view for the big moment.
  const boards = useRef<HTMLDivElement>(null);
  const revealing = useRevealCountdown(pub) !== null;
  useEffect(() => {
    if (revealing) boards.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [revealing]);

  async function run(fn: () => Promise<unknown>) {
    clearErr();
    setBusy(true);
    try { await fn(); } catch (e) { setErr(e); } finally { setBusy(false); }
  }
  const join = (e: FormEvent) => { e.preventDefault(); run(() => call('table:join', code)); };

  return (
    <div className="page lobby">
      <Header me={me} title={pub.settings.eventTitle} />
      <RoundBanner pub={pub} />
      {discardedHand && (
        <div className="discard-note" role="status">
          <span aria-hidden="true">⏰</span> <span>Time ran out — the unfinished hand at your table was discarded.</span>
        </div>
      )}
      {me.roundSummary && <RoundSummaryCard s={me.roundSummary} pub={pub} meId={me.id} />}
      {tablesOpen && (
        <div className="panel table-actions">
          <div>
            <h3>Table leader?</h3>
            <p className="muted">Start a table, then read the code out loud in your breakout room.</p>
            <button className="primary" disabled={busy} onClick={() => run(() => call('table:create'))}>Start a table</button>
          </div>
          <div className="divider">or</div>
          <form onSubmit={join}>
            <h3>Join a table</h3>
            <p className="muted">Enter the 4-letter code from your table leader.</p>
            <div className="row">
              <input className="code-input" value={code} maxLength={4} placeholder="ABCD"
                onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))} />
              <button className="primary" disabled={busy || code.length !== 4}>Join</button>
            </div>
          </form>
          {err && <div className="error full">{err}</div>}
        </div>
      )}
      {tablesOpen && (
        <p className="muted small center-text">
          {sound.enabled ? '🎧 Headphones recommended.' : '🔇 Sound effects are off: tap 🔇 at the top to turn them on (headphones recommended).'}
        </p>
      )}
      {r?.final === false && r.status === 'ended' && r.revealed && (
        <p className="muted center-text">
          ⭐ marks the current top {pub.settings.finalTableSize}: they'll play at the Champions Table ({CHAMPIONS_MULTIPLIER}× points) in the final round.
        </p>
      )}
      <StandingsNote pub={pub} />
      <div className="boards" ref={boards}>
        <PlayerBoard pub={pub} meId={me.id} />
        <DeptBoard pub={pub} myDept={me.dept} />
      </div>
      <StatBoards pub={pub} />
      <p className="muted small center-text">Scoring: {SCORING_LABEL[pub.settings.scoringMode]} · {pub.onlineCount} players online</p>
      <HowToPlay settings={pub.settings} />
      <RevealCountdown pub={pub} />
    </div>
  );
}

export function Header({ me, title = 'Jingle Jackpot' }: { me: Me; title?: string }) {
  return (
    <header className="topbar">
      <span className="brand">🎁 {title}</span>
      <span className="topbar-right">
        <span className="who">{me.name} · <span className="muted">{me.dept}</span></span>
        <SoundControl />
      </span>
    </header>
  );
}
