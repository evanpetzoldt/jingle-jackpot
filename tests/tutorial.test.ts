import { describe, expect, it } from 'vitest';
import { scoreOf } from '../server/game/engine';
import { buildTutorial } from '../client/src/tutorialScript';

describe('how-to-play sample hand', () => {
  const { frames, beats } = buildTutorial();
  const last = frames.at(-1)!;
  const player = (id: string) => last.players.find((p) => p.id === id)!;

  it('has one frame per beat plus the empty table', () => {
    expect(frames).toHaveLength(beats.length + 1);
    expect(frames[0].players.every((p) => p.cards.length === 0)).toBe(true);
  });

  it('ends with Bob fully loaded, Alice banked on 28 and Carol busted', () => {
    expect(last.ended).toBe(true);
    expect(player('alice').status).toBe('banked');
    expect(scoreOf(player('alice'))).toBe(28);
    expect(player('carol').status).toBe('busted');
    expect(scoreOf(player('carol'))).toBe(0);
    expect(player('bob').status).toBe('full');
    expect(scoreOf(player('bob'))).toBe(57);
  });

  it('shows the snowball bust and the mistletoe save', () => {
    const kinds = frames.flatMap((f) => f.events.map((e) => `${e.seq}:${e.kind}:${e.playerId}`));
    const seen = new Set(kinds.map((k) => k.split(':').slice(1).join(':')));
    expect(seen).toContain('throw:carol');
    expect(seen).toContain('bust:carol');
    expect(seen).toContain('saved:bob');
    expect(seen).toContain('full:bob');
  });
});
