import { useEffect, useRef, useState } from 'react';
import type { TableView } from '../../shared/types';
import { ConnectionDot } from './components';
import Admin from './pages/Admin';
import Display from './pages/Display';
import Join from './pages/Join';
import Lobby from './pages/Lobby';
import Table from './pages/Table';
import Tutorial from './pages/Tutorial';
import { useStore } from './store';
import { setSoundScope } from './sounds';

export default function App() {
  const path = window.location.pathname.replace(/\/+$/, '');
  if (path === '/admin') return <Admin />;
  // The big screen keeps its own sound setting, muted by default, so the host opts in to sharing sound.
  setSoundScope(path === '/display' ? 'display' : 'player');
  if (path === '/display') return <Display />;
  if (path === '/how-to-play') return <Tutorial />;
  return <PlayerApp />;
}

function PlayerApp() {
  const st = useStore();
  const inTable = !!(st.me?.tableId && st.table);
  const prevTable = useRef<TableView | null>(null);
  const lastMidHandExit = useRef<{ roundId: number | null; at: number } | null>(null);
  const [discardedRoundId, setDiscardedRoundId] = useState<number | null>(null);
  const eventTitle = st.pub?.settings.eventTitle;

  useEffect(() => {
    if (eventTitle) document.title = eventTitle;
  }, [eventTitle]);

  useEffect(() => {
    const prev = prevTable.current;
    prevTable.current = inTable ? st.table : null;
    if (prev && !inTable) {
      window.scrollTo(0, 0);
      if (prev.hand && !prev.hand.ended && !prev.closing) {
        const r = st.pub?.round;
        if (r && (r.status === 'ending' || r.status === 'ended')) {
          setDiscardedRoundId(r.id);
          lastMidHandExit.current = null;
        } else {
          lastMidHandExit.current = { roundId: r?.id ?? null, at: Date.now() };
        }
      }
    } else if (!prev && inTable) {
      window.scrollTo(0, 0);
      setDiscardedRoundId(null);
      lastMidHandExit.current = null;
    }
  }, [inTable, st.table, st.pub?.round]);

  useEffect(() => {
    const r = st.pub?.round;
    const exit = lastMidHandExit.current;
    if (!inTable && r && exit && (r.status === 'ending' || r.status === 'ended')) {
      if ((exit.roundId === null || exit.roundId === r.id) && Date.now() - exit.at <= 2000) {
        setDiscardedRoundId(r.id);
      }
      lastMidHandExit.current = null;
    }
  }, [inTable, st.pub?.round?.id, st.pub?.round?.status]);

  let page;
  if (!st.pub || st.me === undefined) page = <div className="center muted">Connecting…</div>;
  else if (st.me === null) page = <Join pub={st.pub} />;
  else if (st.me.tableId && st.table) page = <Table me={st.me} table={st.table} pub={st.pub} />;
  else {
    const discardedHand = !!st.pub.round && !st.pub.round.revealed && discardedRoundId === st.pub.round.id;
    page = <Lobby me={st.me} pub={st.pub} discardedHand={discardedHand} />;
  }
  return (
    <>
      <ConnectionDot connected={st.connected} />
      {page}
    </>
  );
}
