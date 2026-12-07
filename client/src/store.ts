import { useEffect, useState, useSyncExternalStore } from 'react';
import { io } from 'socket.io-client';
import type { AdminState, Me, PublicState, TableView } from '../../shared/types';

const TOKEN_KEY = 'jj_playerToken';

export function getToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
export function setToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* storage unavailable: player just won't survive a refresh */ }
}

export interface ClientState {
  connected: boolean;
  /** Server clock minus local clock. */
  offset: number;
  pub: PublicState | null;
  /** undefined = not known yet, null = not joined. */
  me: Me | null | undefined;
  table: TableView | null;
  admin: AdminState | null;
}

let state: ClientState = { connected: false, offset: 0, pub: null, me: undefined, table: null, admin: null };
const listeners = new Set<() => void>();
function set(patch: Partial<ClientState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export const socket = io({ auth: (cb) => cb({ playerToken: getToken() }) });

socket.on('connect', () => set({ connected: true }));
socket.on('disconnect', (reason) => {
  set({ connected: false });
  if (reason === 'io server disconnect') setTimeout(() => socket.connect(), 300);
});
socket.on('public', (pub: PublicState) => {
  // Number-card color scheme is styled off this attribute (see .card.number in styles.css).
  document.documentElement.dataset.cardColors = pub.settings.cardColors ?? 'mixed';
  set({ pub, offset: pub.serverNow - Date.now() });
});
socket.on('me', (me: Me | null) => {
  if (!me && getToken()) setToken(null); // stale token from a previous event
  set({ me, ...(me?.tableId ? {} : { table: null }) });
});
socket.on('table', (table: TableView | null) => set({ table, ...(table ? { offset: table.serverNow - Date.now() } : {}) }));
socket.on('removed', () => {
  setToken(null);
  set({ me: null, table: null });
});
socket.on('admin', (admin: AdminState) => set({ admin }));

export function useStore(): ClientState {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l); },
    () => state,
  );
}

/** Emit an event and resolve with the ack data, or reject with the server's error message. */
export function call<T = unknown>(event: string, ...args: unknown[]): Promise<T> {
  return new Promise((resolve, reject) => {
    socket.timeout(8000).emit(event, ...args, (err: Error | null, res: { ok: boolean; data?: T; error?: string }) => {
      if (err) reject(new Error('The server did not respond. Check your connection.'));
      else if (!res.ok) reject(new Error(res.error));
      else resolve(res.data as T);
    });
  });
}

/** Current server time, re-rendering every `ms`. */
export function useServerNow(ms = 250): number {
  const { offset } = useStore();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now + offset;
}

export function fmtClock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
