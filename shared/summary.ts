// Timing for the between-hands scoreboard. Shared so the server's auto-deal delay
// matches the client's animation.

/** How long a thrown snowball / frostbite shard is in the air. */
export const FLIGHT_MS = 850;
/** Time a thrown snowball or frostbite takes on screen before the next card can start flying. */
export const FLIGHT_STEP_MS = FLIGHT_MS + 250;

/** "Fully loaded!" celebration shown before the scoreboard when a hand ends that way. */
export const FULLY_LOADED_CELEBRATION_MS = 3500;
/** Pause before the scoreboard when the hand ends on a bust or freeze, so its animation can finish. */
export const FINAL_FX_MS = 2000;
/** Pause before the first "+#" appears. */
export const SUMMARY_INTRO_MS = 1200;
/** Gap between each player's "+#" reveal. */
export const SUMMARY_STEP_MS = 900;
/** Hold after the last reveal before the countdown starts. */
export const SUMMARY_OUTRO_MS = 800;
/** Countdown shown before the next hand is dealt. */
export const SUMMARY_COUNTDOWN_MS = 5000;

/** Time from hand end until every player's points have been revealed. */
export function summaryRevealMs(players: number): number {
  return SUMMARY_INTRO_MS + Math.max(0, players - 1) * SUMMARY_STEP_MS + SUMMARY_OUTRO_MS;
}

/** Total time from hand end until the next hand is dealt. */
export function summaryTotalMs(players: number): number {
  return summaryRevealMs(players) + SUMMARY_COUNTDOWN_MS;
}
