import { useEffect } from 'react';
import { DeptBoard, PlayerBoard, RoundBanner, SCORING_LABEL, SoundControl, StandingsNote, StatBoards } from '../components';
import { CHAMPIONS_MULTIPLIER } from '../../../server/leaderboard';
import { useStore } from '../store';
import { RevealCountdown } from '../reveal';

/** Big-screen leaderboard for the host to share in the main Teams meeting. */
export default function Display() {
  const { pub } = useStore();
  const title = pub?.settings.eventTitle;
  useEffect(() => {
    if (title) document.title = title;
  }, [title]);
  if (!pub) return <div className="center muted">Connecting…</div>;
  return (
    <div className="display">
      <SoundControl className="corner" />
      <h1 className="display-title">🎁 {pub.settings.eventTitle}</h1>
      <RoundBanner pub={pub} big />
      <StandingsNote pub={pub} big />
      <div className="boards">
        <PlayerBoard pub={pub} limit={15} />
        <DeptBoard pub={pub} />
      </div>
      <StatBoards pub={pub} />
      <p className="muted center-text">
        {SCORING_LABEL[pub.settings.scoringMode]} · {pub.playerCount} players · {pub.tableCount} tables live
        {pub.round && !pub.round.final && ` · ⭐ = Champions Table (top ${pub.settings.finalTableSize}, ${CHAMPIONS_MULTIPLIER}× points)`}
        {pub.round?.final && pub.championIds.length > 0 && ` · ⭐ = Champions Table (${CHAMPIONS_MULTIPLIER}× points)`}
      </p>
      <RevealCountdown pub={pub} big />
    </div>
  );
}
