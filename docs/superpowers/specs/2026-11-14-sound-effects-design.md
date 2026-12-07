# Sound effects — design (short)

**Intent:** Add short sound effects for key game moments so the table feels lively, without disrupting the live Teams call (players often have open mics and computer speakers). Music is a later, separate change.

**Goals**
- Sounds for: card flip (soft tick), bust (thud), mistletoe save (sparkle), snowball hit (splat), frozen (icy crackle), Fully loaded! (fanfare), bank (coin), your turn (gentle ding), turn timer ≤5s (ticks), reshuffle (riffle), reveal drumroll.
- Your own events at full volume; other players' events at ~40%, and no turn ding for others.
- Sound timed with the animations (follows the TableFx queue), not with server arrival.

**Non-goals:** music; audio files/assets; server changes.

**Anti-goals:** anything loud or long enough to leak noticeably into Teams; sound that can't be quickly muted.

**Constraints**
- Browser autoplay: audio only after a user gesture (joining already provides one); resume the AudioContext on first interaction.
- Must still play when prefers-reduced-motion disables animations.

**Approaches considered**
1. *Synthesized with Web Audio API* (chosen): no files, no licensing, tiny bundle, easy to tune volume.
2. CC0 audio clips: richer sound but asset sourcing/licensing and download weight. Kept as a per-sound fallback if a synth sound is cheesy.
3. Audio library (Howler etc.): unnecessary dependency for one-shot sounds.

**Decided**
- 🔊/🔇 toggle + volume slider, always visible on table and lobby pages, persisted in localStorage; default on at ~50%.
- Lobby line: "🎧 Headphones recommended."
- `/display` has its own toggle, default off, so the host chooses whether to share the drumroll into the main room.

**Left to the builder:** exact synth voicings, control placement/styling, module structure.
