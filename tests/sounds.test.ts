import { describe, expect, it } from 'vitest';
import { gainFor, parseSettings, play, soundForEvent } from '../client/src/sounds';

describe('sounds', () => {
  it('maps hand events to sounds', () => {
    expect(soundForEvent({ playerId: 'a', kind: 'bust' })).toBe('bust');
    expect(soundForEvent({ playerId: 'a', kind: 'add' })).toBe('flip');
    expect(soundForEvent({ playerId: 'a', kind: 'thrown' })).toBe('flip');
    expect(soundForEvent({ playerId: 'a', kind: 'throw' })).toBe('splat');
    expect(soundForEvent({ playerId: 'a', kind: 'frozen' })).toBe('freeze');
    // The 7th card just ticks; the tada plays when the Fully Loaded screen appears (see below).
    expect(soundForEvent({ playerId: 'a', kind: 'full' })).toBe('flip');
    expect(soundForEvent({ playerId: 'a', kind: 'bank' })).toBe('bank');
    expect(soundForEvent({ playerId: 'a', kind: 'shuffle' })).toBe('shuffle');
    expect(soundForEvent({ playerId: 'a', kind: 'saved' })).toBe('saved');
  });

  it('plays others quieter and nothing when muted', () => {
    expect(gainFor({ enabled: true, volume: 0.5 }, true)).toBe(0.5);
    expect(gainFor({ enabled: true, volume: 0.5 }, false)).toBeCloseTo(0.2);
    expect(gainFor({ enabled: false, volume: 0.5 }, true)).toBe(0);
  });

  it('parses stored settings with per-scope defaults', () => {
    expect(parseSettings(null, 'player')).toEqual({ enabled: false, volume: 0.5 });
    expect(parseSettings(null, 'display')).toEqual({ enabled: false, volume: 0.5 });
    expect(parseSettings('garbage', 'player')).toEqual({ enabled: false, volume: 0.5 });
    expect(parseSettings('{"enabled":false,"volume":3}', 'player')).toEqual({ enabled: false, volume: 1 });
    expect(parseSettings('{"enabled":true,"volume":-1}', 'display')).toEqual({ enabled: true, volume: 0 });
  });

  it('is a silent no-op where there is no Web Audio (node)', () => {
    expect(() => play('bust')).not.toThrow();
    expect(() => play('drumroll', { mine: false, delayMs: 100 })).not.toThrow();
  });
});

describe('table sound timing', () => {
  it('plays outcome sounds when the card or projectile lands', async () => {
    const { soundCue, DEAL_MS, FLIGHT_MS } = await import('../client/src/pages/TableFx');
    expect(soundCue({ playerId: 'a', kind: 'add' })).toEqual({ name: 'flip', offsetMs: 0 });
    expect(soundCue({ playerId: 'a', kind: 'bust' })).toEqual({ name: 'bust', offsetMs: DEAL_MS });
    expect(soundCue({ playerId: 'a', kind: 'full' })).toEqual({ name: 'flip', offsetMs: 0 });
    expect(soundCue({ playerId: 'a', kind: 'saved' })).toEqual({ name: 'saved', offsetMs: DEAL_MS });
    expect(soundCue({ playerId: 'a', kind: 'throw' })).toEqual({ name: 'splat', offsetMs: FLIGHT_MS });
    expect(soundCue({ playerId: 'a', kind: 'frozen' })).toEqual({ name: 'freeze', offsetMs: FLIGHT_MS });
    expect(soundCue({ playerId: 'a', kind: 'bank' })).toEqual({ name: 'bank', offsetMs: 0 });
  });
});

describe('locked audio', () => {
  it('drops sounds while the browser keeps audio suspended (no pile-up on first click)', async () => {
    let gains = 0;
    let resumes = 0;
    class FakeCtx {
      state = 'suspended';
      currentTime = 0;
      destination = {};
      resume() { resumes++; return Promise.resolve(); }
      createGain() { gains++; return { gain: { value: 0 }, connect() {} }; }
    }
    (globalThis as any).window = { AudioContext: FakeCtx, addEventListener() {} };
    try {
      const { play, setSoundSettings } = await import('../client/src/sounds');
      setSoundSettings({ enabled: true });
      play('bust');
      play('flip', { mine: false });
      expect(gains).toBe(0);
      expect(resumes).toBeGreaterThan(0);
    } finally {
      delete (globalThis as any).window;
    }
  });
});

describe('recorded sounds', () => {
  // A stand-in for any Web Audio node or param: every property and call returns another stand-in.
  const anyNode = (): any => new Proxy(function () {}, {
    get: (_t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => 0 : anyNode()), apply: () => anyNode(), set: () => true,
  });
  const decoded = { duration: 2.75 };
  function fakeAudio(fetchImpl: () => Promise<unknown>) {
    const starts: unknown[][] = [];
    let oscillators = 0;
    class FakeCtx {
      state = 'running';
      currentTime = 0;
      sampleRate = 44100;
      destination = anyNode();
      resume() { return Promise.resolve(); }
      createGain() { return anyNode(); }
      createOscillator() { oscillators++; return anyNode(); }
      createBiquadFilter() { return anyNode(); }
      createBuffer() { return anyNode(); }
      createBufferSource() {
        const s: any = { buffer: null, connect: (n: unknown) => n, stop() {}, start: (...a: unknown[]) => starts.push([s.buffer, ...a]) };
        return s;
      }
      decodeAudioData() { return Promise.resolve(decoded); }
    }
    (globalThis as any).window = { AudioContext: FakeCtx, addEventListener() {} };
    (globalThis as any).fetch = fetchImpl;
    return { starts, oscillators: () => oscillators };
  }
  const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
  const cleanup = () => { delete (globalThis as any).window; delete (globalThis as any).fetch; };

  it('plays the bust, bank and fully-loaded recordings once loaded (bank skips its silent lead-in)', async () => {
    const { vi } = await import('vitest');
    vi.resetModules();
    const fx = fakeAudio(() => Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) }));
    try {
      const m = await import('../client/src/sounds');
      m.setSoundSettings({ enabled: true });
      m.play('flip'); // creates the context, which starts loading the recordings
      await flush();
      fx.starts.length = 0;
      m.play('bust');
      m.play('bank');
      m.play('full');
      const used = fx.starts.filter(([buf]) => buf === decoded);
      expect(used).toHaveLength(3);
      expect(used[0][2]).toBe(0);
      expect(used[1][2]).toBeCloseTo(0.08);
    } finally { cleanup(); }
  });

  it('falls back to the synthesized sound when a recording fails to load', async () => {
    const { vi } = await import('vitest');
    vi.resetModules();
    const fx = fakeAudio(() => Promise.reject(new Error('offline')));
    try {
      const m = await import('../client/src/sounds');
      m.setSoundSettings({ enabled: true });
      m.play('flip');
      await flush();
      m.play('bust');
      expect(fx.starts.filter(([buf]) => buf === decoded)).toHaveLength(0);
      expect(fx.oscillators()).toBeGreaterThan(0);
    } finally { cleanup(); }
  });
});

describe('fully loaded celebration sound', () => {
  it('plays the tada only when the celebration has just started, not on a reload partway through', async () => {
    const { celebrationJustStarted } = await import('../client/src/pages/FullyLoaded');
    const { FULLY_LOADED_CELEBRATION_MS: ms } = await import('../shared/summary');
    expect(celebrationJustStarted(ms)).toBe(true);
    expect(celebrationJustStarted(ms - 300)).toBe(true);
    expect(celebrationJustStarted(ms - 1500)).toBe(false);
    expect(celebrationJustStarted(0)).toBe(false);
  });
});
