// Sound effects, synthesized with the Web Audio API (no audio files).
// Everything that touches window/AudioContext is created lazily, so this module imports cleanly in Node tests.
import { useSyncExternalStore } from 'react';
import type { HandEvent } from '../../shared/types';

export type SoundName =
  | 'flip' | 'bust' | 'saved' | 'splat' | 'freeze' | 'full' | 'bank' | 'turn' | 'tick' | 'shuffle' | 'drumroll';

export interface SoundSettings { enabled: boolean; volume: number }
export type SoundScope = 'player' | 'display';

/** Other players' sounds play at this fraction of your volume. */
const OTHERS_FACTOR = 0.4;
/** Overall headroom so a full-volume chord doesn't clip. */
const MASTER = 0.6;
const KEYS: Record<SoundScope, string> = { player: 'jj_sound', display: 'jj_sound_display' };
const DEFAULTS: Record<SoundScope, SoundSettings> = {
  player: { enabled: false, volume: 0.5 },
  display: { enabled: false, volume: 0.5 },
};

export function soundForEvent(e: HandEvent): SoundName | null {
  switch (e.kind) {
    // 'full' (the 7th card) just ticks here; the tada plays when the Fully Loaded screen appears
    // (and when a round's scores are revealed).
    case 'add': case 'thrown': case 'snowball': case 'frostbite': case 'discarded': case 'full': return 'flip';
    case 'bust': return 'bust';
    case 'saved': return 'saved';
    case 'throw': return 'splat';
    case 'frozen': return 'freeze';
    case 'bank': return 'bank';
    case 'shuffle': return 'shuffle';
    default: return null;
  }
}

export function gainFor(s: SoundSettings, mine: boolean): number {
  if (!s.enabled) return 0;
  return s.volume * (mine ? 1 : OTHERS_FACTOR);
}

export function parseSettings(raw: string | null, scope: SoundScope): SoundSettings {
  const d = DEFAULTS[scope];
  if (!raw) return { ...d };
  try {
    const v = JSON.parse(raw);
    const volume = typeof v?.volume === 'number' && Number.isFinite(v.volume) ? Math.min(1, Math.max(0, v.volume)) : d.volume;
    const enabled = typeof v?.enabled === 'boolean' ? v.enabled : d.enabled;
    return { enabled, volume };
  } catch {
    return { ...d };
  }
}

// ---- settings store ----

let scope: SoundScope = 'player';
let settings: SoundSettings | null = null;
const listeners = new Set<() => void>();

function load(): SoundSettings {
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEYS[scope]); } catch { /* storage unavailable: use defaults */ }
  return parseSettings(raw, scope);
}

export function getSoundSettings(): SoundSettings {
  return settings ??= load();
}

export function setSoundSettings(patch: Partial<SoundSettings>) {
  settings = parseSettings(JSON.stringify({ ...getSoundSettings(), ...patch }), scope);
  try { localStorage.setItem(KEYS[scope], JSON.stringify(settings)); } catch { /* keep for this session only */ }
  listeners.forEach((l) => l());
  if (settings.enabled) unlockAudio();
}

/** Switch which saved settings apply (the /display screen keeps its own, muted by default). */
export function setSoundScope(next: SoundScope) {
  if (next === scope && settings) return;
  scope = next;
  settings = load();
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}
export function useSoundSettings(): SoundSettings {
  return useSyncExternalStore(subscribe, getSoundSettings);
}

// ---- audio ----

let ctx: AudioContext | null = null;
let noiseBuf: AudioBuffer | null = null;

/**
 * Recorded sounds (in client/public/sounds) that replace a synthesized voice once loaded. Until then,
 * or if a file fails to load, the synthesized voice plays instead. `gain` evens out the files'
 * loudness; `offset` skips silence at the start; `maxDur` cuts a long tail (with a short fade).
 */
interface Sample { url: string; gain: number; offset?: number; maxDur?: number }
const SAMPLES: Partial<Record<SoundName, Sample>> = {
  bust: { url: '/sounds/bust.wav', gain: 1.1 },
  bank: { url: '/sounds/bank.wav', gain: 0.55, offset: 0.08, maxDur: 1.5 },
  full: { url: '/sounds/tada.flac', gain: 1.3 },
};
const buffers: Partial<Record<SoundName, AudioBuffer>> = {};

function loadSamples(c: AudioContext) {
  for (const [name, s] of Object.entries(SAMPLES) as [SoundName, Sample][]) {
    fetch(s.url)
      .then((r) => { if (!r.ok) throw new Error(`${s.url}: ${r.status}`); return r.arrayBuffer(); })
      .then((b) => c.decodeAudioData(b))
      .then((buf) => { buffers[name] = buf; })
      .catch((e) => console.warn('Sound file not loaded; using the built-in sound instead.', e));
  }
}

function playSample(c: AudioContext, out: AudioNode, buf: AudioBuffer, s: Sample, t: number) {
  const src = c.createBufferSource();
  src.buffer = buf;
  const g = c.createGain();
  g.gain.value = s.gain;
  if (s.maxDur) {
    g.gain.setValueAtTime(s.gain, t + s.maxDur - 0.15);
    g.gain.linearRampToValueAtTime(0, t + s.maxDur);
  }
  src.connect(g).connect(out);
  src.start(t, s.offset ?? 0, s.maxDur);
}

function audioCtx(): AudioContext | null {
  if (ctx) return ctx;
  const AC = typeof window !== 'undefined'
    ? window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    : undefined;
  if (!AC) return null;
  try { ctx = new AC(); } catch { return null; }
  loadSamples(ctx);
  return ctx;
}

/** Browsers start audio suspended until a user gesture; call this from one. */
export function unlockAudio() {
  if (!getSoundSettings().enabled) return;
  const c = audioCtx();
  if (c && c.state === 'suspended') c.resume().catch(() => {});
}

if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', unlockAudio, { capture: true });
  window.addEventListener('keydown', unlockAudio, { capture: true });
}

export function play(name: SoundName, opts: { mine?: boolean; delayMs?: number; spanMs?: number } = {}) {
  const gain = gainFor(getSoundSettings(), opts.mine ?? true);
  if (gain <= 0) return;
  const c = audioCtx();
  if (!c) return;
  // Until a click or key press unlocks audio, drop sounds: queued ones would all burst out at once on unlock.
  if (c.state !== 'running') { c.resume().catch(() => {}); return; }
  const out = c.createGain();
  out.gain.value = gain * MASTER;
  out.connect(c.destination);
  const t = c.currentTime + Math.max(0, opts.delayMs ?? 0) / 1000;
  const sample = SAMPLES[name];
  const buf = buffers[name];
  if (sample && buf) playSample(c, out, buf, sample, t);
  else VOICES[name](c, out, t, (opts.spanMs ?? 2800) / 1000);
}

// ---- voices ----

interface ToneOpts { type?: OscillatorType; freq: number; to?: number; at: number; dur: number; gain: number; attack?: number }
function tone(c: AudioContext, out: AudioNode, o: ToneOpts) {
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = o.type ?? 'sine';
  osc.frequency.setValueAtTime(o.freq, o.at);
  if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, o.at + o.dur);
  const a = o.attack ?? 0.005;
  g.gain.setValueAtTime(0.0001, o.at);
  g.gain.exponentialRampToValueAtTime(o.gain, o.at + a);
  g.gain.exponentialRampToValueAtTime(0.0001, o.at + o.dur);
  osc.connect(g).connect(out);
  osc.start(o.at);
  osc.stop(o.at + o.dur + 0.02);
}

interface NoiseOpts { at: number; dur: number; gain: number; filter: BiquadFilterType; freq: number; q?: number }
function noise(c: AudioContext, out: AudioNode, o: NoiseOpts) {
  if (!noiseBuf) {
    noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const src = c.createBufferSource();
  src.buffer = noiseBuf;
  const f = c.createBiquadFilter();
  f.type = o.filter;
  f.frequency.value = o.freq;
  if (o.q) f.Q.value = o.q;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, o.at);
  g.gain.exponentialRampToValueAtTime(o.gain, o.at + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, o.at + o.dur);
  src.connect(f).connect(g).connect(out);
  src.start(o.at, Math.random() * 0.5);
  src.stop(o.at + o.dur + 0.02);
}

type Voice = (c: AudioContext, out: AudioNode, t: number, span: number) => void;
const C5 = 523.25, E5 = 659.25, G5 = 783.99, C6 = 1046.5, E6 = 1318.5, G6 = 1568;

const VOICES: Record<SoundName, Voice> = {
  flip: (c, o, t) => noise(c, o, { at: t, dur: 0.06, gain: 0.3, filter: 'highpass', freq: 2500 }),
  // Fallback for /sounds/bust.wav.
  bust: (c, o, t) => {
    tone(c, o, { type: 'triangle', freq: 220, to: 55, at: t, dur: 0.45, gain: 0.8 });
    noise(c, o, { at: t, dur: 0.15, gain: 0.35, filter: 'lowpass', freq: 400 });
  },
  saved: (c, o, t) => [C6, E6, G6, C6 * 2].forEach((f, i) =>
    tone(c, o, { freq: f, at: t + i * 0.08, dur: 0.35, gain: 0.22 })),
  splat: (c, o, t) => {
    noise(c, o, { at: t, dur: 0.25, gain: 0.7, filter: 'bandpass', freq: 900, q: 0.8 });
    tone(c, o, { freq: 160, to: 60, at: t, dur: 0.15, gain: 0.4 });
  },
  freeze: (c, o, t) => {
    [2637, 3136, 3520, 2960].forEach((f, i) => tone(c, o, { freq: f, at: t + i * 0.06, dur: 0.6, gain: 0.08 }));
    noise(c, o, { at: t, dur: 0.45, gain: 0.12, filter: 'highpass', freq: 6000 });
  },
  full: (c, o, t) => {
    [C5, E5, G5, C6].forEach((f, i) => tone(c, o, { type: 'triangle', freq: f, at: t + i * 0.09, dur: 0.25, gain: 0.3 }));
    [C5, E5, G5, C6].forEach((f) => tone(c, o, { type: 'triangle', freq: f, at: t + 0.4, dur: 0.75, gain: 0.14, attack: 0.02 }));
  },
  // Fallback for /sounds/bank.wav.
  bank: (c, o, t) => {
    tone(c, o, { type: 'square', freq: 988, at: t, dur: 0.08, gain: 0.1 });
    tone(c, o, { type: 'square', freq: E6, at: t + 0.08, dur: 0.22, gain: 0.1 });
  },
  turn: (c, o, t) => {
    tone(c, o, { freq: 880, at: t, dur: 0.45, gain: 0.35, attack: 0.01 });
    tone(c, o, { freq: 1760, at: t, dur: 0.3, gain: 0.06, attack: 0.01 });
  },
  tick: (c, o, t) => tone(c, o, { freq: 1200, at: t, dur: 0.04, gain: 0.2 }),
  shuffle: (c, o, t) => {
    for (let i = 0; i < 8; i++) noise(c, o, { at: t + i * 0.07, dur: 0.03, gain: 0.25, filter: 'bandpass', freq: 2500, q: 1 });
  },
  drumroll: (c, o, t, span) => {
    const step = 0.05;
    const n = Math.max(1, Math.floor(span / step));
    for (let i = 0; i < n; i++) {
      noise(c, o, { at: t + i * step, dur: 0.06, gain: 0.12 + 0.4 * (i / n), filter: 'lowpass', freq: 900 });
    }
    const end = t + n * step;
    // A cymbal crash to end on; the tada ('full') is played on top of it for the reveal.
    noise(c, o, { at: end, dur: 1.2, gain: 0.35, filter: 'highpass', freq: 5000 });
  },
};
