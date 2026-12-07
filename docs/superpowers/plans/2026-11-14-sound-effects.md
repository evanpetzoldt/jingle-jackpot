# Sound Effects Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Short, synthesized sound effects for game moments, quiet for other players' events, with an always-visible mute/volume control.

**Architecture:** One client module `client/src/sounds.ts` owns settings (persisted in localStorage), a lazily created `AudioContext`, and one synth function per sound. Pure helpers (event→sound mapping, gain math, settings parsing) are exported and unit-tested in Node; anything touching `AudioContext`/`window` is created lazily so the module imports cleanly in vitest. Pages trigger sounds from the hooks that already exist: `TableFx` (hand events, timed with the animation queue), `Table` (your turn, timer), `RevealCountdown` (drumroll).

**Tech Stack:** React 18, TypeScript, Vite, vitest (node env), Web Audio API. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-14-sound-effects-design.md`

## Global Constraints

- No audio files, no new npm dependencies, no server changes.
- Defaults: player pages on, volume 0.5; `/display` off, volume 0.5, stored under its own key.
- Others' events play at 0.4× your volume; no turn ding / timer ticks for others.
- Every sound ≤ ~1.2 s except the drumroll (spans the 3 s countdown).
- Sounds still play when `prefers-reduced-motion` disables animations.
- Every `localStorage` access in try/catch (pattern: `client/src/store.ts:7-15`).
- Lobby copy, exactly: `🎧 Headphones recommended.`

## Review Focus

1. **Reconnect / first render** — events already present when `TableFx` first mounts must not play (same rule as animations: `seen.current` is null on first run).
2. **Reduced motion** — `TableFx` currently `return`s early when `reducedMotion()`; sounds must be scheduled before/independent of that return.
3. **Burst of events** (snowball → 3 flips → bust in one update) — sounds must follow the fx queue spacing, not all fire at once; with reduced motion, space them 250 ms apart.
4. **Muted or volume 0** — `play()` must not create an `AudioContext` at all.
5. **Blocked storage** (private window) — settings fall back to defaults and the toggle still works for the session.

---

### Task 1: `sounds.ts` core — settings, mapping, gain, synth voices

**Files:**
- Create: `client/src/sounds.ts`
- Test: `tests/sounds.test.ts`

**Interfaces:**
- Produces:
  - `type SoundName = 'flip' | 'bust' | 'saved' | 'splat' | 'freeze' | 'full' | 'bank' | 'turn' | 'tick' | 'shuffle' | 'drumroll'`
  - `interface SoundSettings { enabled: boolean; volume: number }` (volume 0..1)
  - `soundForEvent(e: HandEvent): SoundName | null` — `add|thrown|snowball|frostbite|discarded`→`flip`, `bust`→`bust`, `saved`→`saved`, `throw`→`splat`, `frozen`→`freeze`, `full`→`full`, `bank`→`bank`, `shuffle`→`shuffle`.
  - `gainFor(s: SoundSettings, mine: boolean): number` — `0` if disabled; else `volume * (mine ? 1 : 0.4)`.
  - `parseSettings(raw: string | null, scope: 'player' | 'display'): SoundSettings` — invalid/missing → scope default; clamps volume to 0..1.
  - `setSoundScope(scope: 'player' | 'display'): void` — switches storage key (`jj_sound` / `jj_sound_display`) and reloads.
  - `getSoundSettings(): SoundSettings`, `setSoundSettings(patch: Partial<SoundSettings>): void`, `useSoundSettings(): SoundSettings` (React hook via `useSyncExternalStore`).
  - `play(name: SoundName, opts?: { mine?: boolean; delayMs?: number }): void` — `mine` defaults to `true`.
  - `unlockAudio(): void` — resumes the context; installed once as a `pointerdown`/`keydown` listener on first `play`/settings change.

- [ ] **Step 1: Write failing tests** in `tests/sounds.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { gainFor, parseSettings, soundForEvent } from '../client/src/sounds';

describe('sounds', () => {
  it('maps hand events to sounds', () => {
    expect(soundForEvent({ playerId: 'a', kind: 'bust' })).toBe('bust');
    expect(soundForEvent({ playerId: 'a', kind: 'add' })).toBe('flip');
    expect(soundForEvent({ playerId: 'a', kind: 'throw' })).toBe('splat');
    expect(soundForEvent({ playerId: 'a', kind: 'frozen' })).toBe('freeze');
    expect(soundForEvent({ playerId: 'a', kind: 'full' })).toBe('full');
    expect(soundForEvent({ playerId: 'a', kind: 'bank' })).toBe('bank');
    expect(soundForEvent({ playerId: 'a', kind: 'shuffle' })).toBe('shuffle');
    expect(soundForEvent({ playerId: 'a', kind: 'saved' })).toBe('saved');
  });
  it('plays others quieter and muted at zero', () => {
    expect(gainFor({ enabled: true, volume: 0.5 }, true)).toBe(0.5);
    expect(gainFor({ enabled: true, volume: 0.5 }, false)).toBeCloseTo(0.2);
    expect(gainFor({ enabled: false, volume: 0.5 }, true)).toBe(0);
  });
  it('parses stored settings with per-scope defaults', () => {
    expect(parseSettings(null, 'player')).toEqual({ enabled: true, volume: 0.5 });
    expect(parseSettings(null, 'display')).toEqual({ enabled: false, volume: 0.5 });
    expect(parseSettings('garbage', 'player')).toEqual({ enabled: true, volume: 0.5 });
    expect(parseSettings('{"enabled":false,"volume":3}', 'player')).toEqual({ enabled: false, volume: 1 });
  });
  it('imports without touching AudioContext', async () => {
    const m = await import('../client/src/sounds');
    expect(() => m.play('bust')).not.toThrow(); // no window/AudioContext in node: silently no-op
  });
});
```

- [ ] **Step 2:** `npx vitest run tests/sounds.test.ts` → FAIL (module not found).

- [ ] **Step 3: Implement `client/src/sounds.ts`.** Context created on first audible `play` (guard `typeof window`/`AudioContext` missing → no-op; gain 0 → return before creating it). Route all voices through one master `GainNode` set to `gainFor(...)` per call. Voices (oscillator + envelope, plus a shared white-noise buffer for noisy ones); keep each short and soft-attacked:
  - `flip` ~60 ms filtered noise tick; `bust` low sine/triangle drop 180→60 Hz, 350 ms; `saved` 3–4 rising sine pings (C6–G6 arpeggio), 500 ms; `splat` band-passed noise burst 250 ms; `freeze` high detuned sines with tremolo 600 ms; `full` triangle arpeggio C5-E5-G5-C6 then held chord, ~1.1 s; `bank` two quick square pings (B5→E6), 250 ms; `turn` single soft sine ding ~880 Hz, 400 ms; `tick` 30 ms click; `shuffle` 6 noise ticks over 600 ms; `drumroll` rapid low-passed noise hits ramping in volume for `delayMs`-independent 2.8 s, ending in a noise "crash" + major chord.

- [ ] **Step 4:** `npx vitest run tests/sounds.test.ts` → PASS; `npm run typecheck` → no errors.

- [ ] **Step 5: Commit** `git add client/src/sounds.ts tests/sounds.test.ts && git commit -m "feat: synthesized sound effects module"`

### Task 2: Hand-event sounds in `TableFx`

**Files:** Modify `client/src/pages/TableFx.tsx` (the `useLayoutEffect` around lines 85–140).

**Interfaces:** Consumes `soundForEvent`, `play` from Task 1.

- [ ] **Step 1:** Restructure the start of the effect so `seen`/`since` are computed, then `if (!prev) return;` (no replay on first render), then sounds are scheduled, then the existing `if (reducedMotion()) return;` before animations.
- [ ] **Step 2:** For each new event: `name = soundForEvent(e)`; skip when null; `mine = e.playerId === meId`. Timing: with animations on, use the same `at` the event's fx is pushed at (for flip kinds, play `'flip'` at deal start and the `bust`/`full`/`saved` sound at `at + DEAL_MS` when the card lands — i.e. bust/full/saved replace the flip tick, landing-timed). With reduced motion, space sounds 250 ms apart from now. Call `play(name, { mine, delayMs })`.
- [ ] **Step 3:** `npm run typecheck && npm test` → pass.
- [ ] **Step 4: Manual check** (`npm run dev`, two browser windows at one table): flip, bust, bank, snowball, frostbite, mistletoe each audible, in sync with the animation; the other window's are noticeably quieter; refreshing mid-hand plays nothing for old events; the `/how-to-play` page plays sounds.
- [ ] **Step 5: Commit** `feat: play sounds for table events`

### Task 3: Turn ding, timer ticks, drumroll

**Files:** Modify `client/src/pages/Table.tsx` (near line 31 and `TurnTimer` ~line 203), `client/src/reveal.tsx` (`RevealCountdown` ~line 158).

- [ ] **Step 1:** In `Table`, `useEffect` on `myTurn`: when it changes false→true, `play('turn')`.
- [ ] **Step 2:** In `TurnTimer`, add prop `mine: boolean` (pass `true` where it renders for my turn); `useEffect` on `s`: when `mine && s >= 1 && s <= 5`, `play('tick')`.
- [ ] **Step 3:** In `RevealCountdown`, `useEffect` keyed on `left !== null` (and `pub.round?.id`): on becoming non-null with `left > 500`, `play('drumroll')`. Must not replay on re-render or play when a page loads after the drumroll finished.
- [ ] **Step 4:** `npm run typecheck && npm test` → pass. Manual: your turn dings once; last 5 seconds tick; admin "Reveal" plays the drumroll on lobby and `/display` (when display sound is on).
- [ ] **Step 5: Commit** `feat: turn, timer and reveal sounds`

### Task 4: Sound controls

**Files:** Modify `client/src/components.tsx` (add `SoundControl`), `client/src/pages/Lobby.tsx` (`Header` + headphones line), `client/src/pages/Display.tsx`, `client/src/pages/Tutorial.tsx`, `client/src/styles.css`, `README.md`.

**Interfaces:** Consumes `useSoundSettings`, `setSoundSettings`, `setSoundScope`, `play`.

- [ ] **Step 1:** `export function SoundControl(): JSX.Element` in `components.tsx`: a button showing 🔊/🔇 (`aria-label` "Mute sounds"/"Turn sounds on", `aria-pressed`) toggling `enabled`, and an `<input type="range" min=0 max=1 step=0.05>` bound to `volume` (`aria-label="Sound volume"`), hidden while muted. On slider release (`onPointerUp`/`onKeyUp`), `play('bank')` as a preview.
- [ ] **Step 2:** Render `<SoundControl />` in `Header` (`Lobby.tsx`, used by both Lobby and Table) beside `.who`, and on the Tutorial page. In `Display.tsx`, call `setSoundScope('display')` before first render (module-level in an effect is too late for the initial read; call it at the top of the component guarded by a ref, or in `App.tsx` before rendering `<Display />`) and render `<SoundControl />` in a corner.
- [ ] **Step 3:** In Lobby, under the table actions panel: `<p className="muted small center-text">🎧 Headphones recommended.</p>`.
- [ ] **Step 4:** CSS: compact, matches topbar (white on dark), works at phone width without wrapping the header awkwardly.
- [ ] **Step 5:** README: one line under Pages/Players noting sound effects, the toggle, and that `/display` sound is off by default (enable it and tick "Include sound" in Teams to share the drumroll).
- [ ] **Step 6:** `npm run typecheck && npm test && npm run build` → pass. Manual: toggle persists across reload; `/display` starts muted independently of the player setting; private window works.
- [ ] **Step 7: Commit** `feat: sound controls`
