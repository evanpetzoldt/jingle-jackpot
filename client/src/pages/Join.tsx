import { useState, type FormEvent } from 'react';
import type { PublicState } from '../../../shared/types';
import { HowToPlay, useError } from '../components';
import { call, setToken } from '../store';

export default function Join({ pub }: { pub: PublicState }) {
  const [name, setName] = useState('');
  const [dept, setDept] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr, clearErr] = useError();

  async function submit(e: FormEvent) {
    e.preventDefault();
    clearErr();
    setBusy(true);
    try {
      const { token } = await call<{ id: string; token: string }>('join', name, dept);
      setToken(token);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="join">
      <div className="logo">
        <span className="logo-icon">🎁</span>
        <h1>{pub.settings.eventTitle}</h1>
        <p className="tagline">A push your luck game. Load your sleigh carefully and don't bust!</p>
      </div>
      <form className="panel" onSubmit={submit}>
        <label>
          Your name
          <input autoFocus maxLength={24} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Jamie R." />
        </label>
        <label>
          House
          <select value={dept} onChange={(e) => setDept(e.target.value)}>
            <option value="" disabled>Choose your house…</option>
            {pub.settings.departments.map((d) => <option key={d}>{d}</option>)}
          </select>
        </label>
        {err && <div className="error">{err}</div>}
        <button className="primary" disabled={busy || !name.trim() || !dept}>Join the party</button>
      </form>
      <p className="center-text"><a className="howto-watch" href="/how-to-play" target="_blank" rel="noopener">▶ New here? Watch a sample hand</a></p>
      <HowToPlay settings={pub.settings} />
    </div>
  );
}
