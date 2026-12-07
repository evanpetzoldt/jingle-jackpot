import { useEffect, useState } from 'react';
import type { AdminState, BuzzerMode, CardColors, ScoringMode, Settings } from '../../../shared/types';
import { CHAMPIONS_MULTIPLIER } from '../../../server/leaderboard';
import { RoundBanner, SCORING_LABEL, useError } from '../components';
import { call, useStore } from '../store';

const KEY_STORE = 'jj_adminKey';

function getStoredKey(): string {
  try { return sessionStorage.getItem(KEY_STORE) ?? ''; } catch { return ''; }
}
function setStoredKey(k: string | null) {
  try {
    if (k) sessionStorage.setItem(KEY_STORE, k);
    else sessionStorage.removeItem(KEY_STORE);
  } catch { /* storage unavailable */ }
}

export default function Admin() {
  const st = useStore();
  const [key, setKey] = useState(getStoredKey);
  const [authed, setAuthed] = useState(false);
  const [err, setErr, clearErr] = useError();

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.has('key')) {
      params.delete('key');
      const qs = params.toString();
      history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
    }
  }, []);

  const eventTitle = st.pub?.settings.eventTitle ?? 'Jingle Jackpot';
  useEffect(() => { document.title = `Host controls · ${eventTitle}`; }, [eventTitle]);

  async function auth(k: string) {
    clearErr();
    try {
      await call('admin:auth', k);
      setStoredKey(k);
      setAuthed(true);
    } catch (e) {
      setStoredKey(null);
      setAuthed(false);
      setErr(e);
    }
  }
  // Re-authenticate on reconnect using only a previously accepted key from sessionStorage.
  useEffect(() => {
    const stored = getStoredKey();
    if (stored && st.connected) auth(stored);
  }, [st.connected]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!authed || !st.admin || !st.pub) {
    return (
      <div className="page narrow">
        <h1>Host controls</h1>
        <form className="panel" onSubmit={(e) => { e.preventDefault(); auth(key); }}>
          <label>Admin key <input type="password" value={key} onChange={(e) => setKey(e.target.value)} /></label>
          {err && <div className="error">{err}</div>}
          <button className="primary">Enter</button>
        </form>
      </div>
    );
  }
  return <AdminPanel admin={st.admin} />;
}

function AdminPanel({ admin }: { admin: AdminState }) {
  const { pub } = useStore();
  const [err, setErr, clearErr] = useError();
  const [msg, setMsg] = useState('');
  const r = pub!.round;
  const inRound = r && r.status !== 'ended';

  async function run(event: string, ...args: unknown[]) {
    clearErr();
    setMsg('');
    try { await call(event, ...args); setMsg('Done ✓'); setTimeout(() => setMsg(''), 2000); } catch (e) { setErr(e); }
  }

  const unseated = admin.players.filter((p) => p.connected && !p.tableCode);
  const roundsDone = admin.rounds.filter((x) => x.status === 'ended').length;

  return (
    <div className="page admin">
      <header className="topbar">
        <span className="brand">🎁 Host controls</span>
        <a href="/display" target="_blank" rel="noreferrer">Open leaderboard display ↗</a>
      </header>
      <RoundBanner pub={pub!} />
      {err && <div className="error">{err}</div>}
      {msg && <div className="ok">{msg}</div>}

      <section className="panel">
        <h3>Round controls</h3>
        {r && !r.revealed && r.status !== 'active' && r.status !== 'paused' && (
          <div className="reveal-ctl">
            <button className="primary gold big" disabled={r.status !== 'ended' || !!r.revealAt} onClick={() => run('admin:reveal')}>
              {r.revealAt ? '🥁 Revealing…' : `🥁 Reveal ${r.final ? 'final' : `round ${r.id}`} scores`}
            </button>
            <span className="muted small">
              {r.status === 'ending'
                ? `Waiting for ${admin.tables.length} table(s) to finish their last hand. Close them below to skip ahead.`
                : 'Everyone sees a 3-second drumroll, then every leaderboard updates at the same time.'}
            </span>
          </div>
        )}
        <div className="row wrap">
          <button className="primary" disabled={!!inRound} onClick={() => run('admin:startRound', false)}>
            ▶ Start round {admin.rounds.length + 1} ({admin.settings.roundMinutes} min)
          </button>
          <button className="primary gold" disabled={!!inRound}
            onClick={() => confirm(`Start the FINAL round? The top ${admin.settings.finalTableSize} players go to the Champions Table (${CHAMPIONS_MULTIPLIER}× points).`) && run('admin:startRound', true)}>
            ⭐ Start final round
          </button>
          {r?.status === 'active' && <button onClick={() => run('admin:pause')}>⏸ Pause</button>}
          {r?.status === 'paused' && <button onClick={() => run('admin:resume')}>▶ Resume</button>}
          {(r?.status === 'active' || r?.status === 'paused') && (
            <button className="danger" onClick={() => confirm('End the round now?') && run('admin:endRound')}>⏹ End round now</button>
          )}
        </div>
        {r?.status === 'ended' && !r.revealed && !r.revealAt && (
          <p className="muted small">Starting the next round also reveals round {r.id}'s scores, but without the drumroll.</p>
        )}
        <p className="muted small">
          {roundsDone} round(s) completed · {admin.players.length} players ({pub!.onlineCount} online) ·{' '}
          {admin.tables.length} tables · {unseated.length} online players not at a table · {admin.resultCount} hand results
        </p>
      </section>

      <SettingsForm settings={admin.settings} run={run} />

      <section className="panel">
        <h3>Tables ({admin.tables.length})</h3>
        {admin.tables.length === 0 ? <p className="muted">No tables.</p> : (
          <table className="admin-table">
            <thead><tr><th>Code</th><th>Leader</th><th>Players</th><th>Status</th><th>Hands</th><th /></tr></thead>
            <tbody>
              {admin.tables.map((t) => (
                <tr key={t.id}>
                  <td><b>{t.code}</b>{t.isChampions && ' ⭐'}</td><td>{t.leaderName}</td><td>{t.seats}</td>
                  <td>{t.closing ? 'finishing' : t.status}</td><td>{t.handNo}</td>
                  <td><button className="link" onClick={() => confirm(`Close table ${t.code}? The current hand is discarded.`) && run('admin:removeTable', t.id)}>close</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="panel">
        <h3>Players ({admin.players.length})</h3>
        <table className="admin-table">
          <thead><tr><th /><th>Name</th><th>House</th><th>Table</th><th /></tr></thead>
          <tbody>
            {admin.players.map((p) => (
              <tr key={p.id}>
                <td><span className={'dot ' + (p.connected ? 'on' : 'off')} /></td>
                <td>{p.name}</td><td>{p.dept}</td><td>{p.tableCode ?? <span className="muted">-</span>}</td>
                <td className="row">
                  <button className="link" onClick={() => {
                    const name = prompt('New name', p.name);
                    if (name) run('admin:renamePlayer', p.id, name);
                  }}>rename</button>
                  <button className="link danger-text" onClick={() => confirm(`Remove ${p.name} and their scores?`) && run('admin:removePlayer', p.id)}>remove</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="panel danger-zone">
        <h3>Danger zone</h3>
        <p className="muted">Clears all players, tables, rounds and scores. Settings and houses are kept. Use this after a test run.</p>
        <button className="danger" onClick={() => prompt('Type RESET to clear everything') === 'RESET' && run('admin:reset')}>Reset event</button>
        <p className="muted">Puts every setting, including the house list, back to the built-in defaults. Players and scores are kept.</p>
        <button className="danger" onClick={() => confirm('Reset all settings (and houses) to the defaults?') && run('admin:resetSettings')}>Reset settings to defaults</button>
      </section>
    </div>
  );
}

function SettingsForm({ settings, run }: { settings: Settings; run: (e: string, ...a: unknown[]) => void }) {
  const [f, setF] = useState(() => toForm(settings));
  const sig = JSON.stringify(settings);
  useEffect(() => setF(toForm(settings)), [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  const upd = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  function save() {
    run('admin:settings', {
      eventTitle: f.eventTitle,
      departments: f.departments.split('\n'),
      roundMinutes: Number(f.roundMinutes),
      turnSeconds: Number(f.turnSeconds),
      finalTableSize: Number(f.finalTableSize),
      minHandsForAverage: Number(f.minHandsForAverage),
      scoringMode: f.scoringMode as ScoringMode,
      buzzer: f.buzzer as BuzzerMode,
      placementPoints: f.placementPoints.split(',').map((x) => Number(x.trim())),
      hybridBonus: f.hybridBonus.split(',').map((x) => x.trim()).filter(Boolean).map(Number),
      cardColors: f.cardColors as CardColors,
    } satisfies Partial<Settings>);
  }

  return (
    <section className="panel">
      <h3>Settings</h3>
      <div className="settings-grid">
        <label className="span2">Event title<input maxLength={40} value={f.eventTitle} onChange={upd('eventTitle')} /></label>
        <label>Round length (minutes)<input type="number" value={f.roundMinutes} onChange={upd('roundMinutes')} /></label>
        <label>Turn timeout (seconds)<input type="number" value={f.turnSeconds} onChange={upd('turnSeconds')} /></label>
        <label>Champions Table size<input type="number" min={2} max={8} value={f.finalTableSize} onChange={upd('finalTableSize')} /></label>
        <label>Scoring mode
          <select value={f.scoringMode} onChange={upd('scoringMode')}>
            {Object.entries(SCORING_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        {(f.scoringMode === 'average' || f.scoringMode === 'hybrid') && (
          <label>Minimum hands (for the average)<input type="number" value={f.minHandsForAverage} onChange={upd('minHandsForAverage')} /></label>
        )}
        {f.scoringMode === 'hybrid' && (
          <label>Placement bonus (1st, 2nd, …)<input value={f.hybridBonus} onChange={upd('hybridBonus')} /></label>
        )}
        {f.scoringMode === 'placement' && (
          <label>Placement points (1st, 2nd, …)<input value={f.placementPoints} onChange={upd('placementPoints')} /></label>
        )}
        <label>When time runs out
          <select value={f.buzzer} onChange={upd('buzzer')}>
            <option value="finish">Finish the hand in progress</option>
            <option value="discard">Stop immediately (discard unfinished hands)</option>
          </select>
        </label>
        <label>Number card colors
          <select value={f.cardColors} onChange={upd('cardColors')}>
            <option value="mixed">Mixed (odd red, even green)</option>
            <option value="green">All green</option>
            <option value="red">All red</option>
          </select>
        </label>
        <label className="span2">Houses (one per line)
          <textarea rows={6} value={f.departments} onChange={upd('departments')} />
        </label>
      </div>
      <button className="primary" onClick={save}>Save settings</button>
      <p className="muted small">Changing the scoring mode recalculates every round's scores right away.</p>
    </section>
  );
}

function toForm(s: Settings) {
  return {
    eventTitle: s.eventTitle,
    departments: s.departments.join('\n'),
    roundMinutes: String(s.roundMinutes),
    turnSeconds: String(s.turnSeconds),
    finalTableSize: String(s.finalTableSize),
    minHandsForAverage: String(s.minHandsForAverage),
    scoringMode: s.scoringMode as string,
    buzzer: s.buzzer as string,
    placementPoints: s.placementPoints.join(', '),
    hybridBonus: s.hybridBonus.join(', '),
    cardColors: s.cardColors as string,
  };
}
