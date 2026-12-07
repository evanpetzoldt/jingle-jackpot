// Types shared by server and client.

export type CardKind = 'number' | 'gift' | 'eggnog' | 'mistletoe' | 'snowball' | 'frostbite';

/** Cards that make the flipper pick a target before play continues. */
export type TargetCardKind = 'snowball' | 'frostbite';

export interface PendingTarget {
  /** Who flipped the card and must pick a target. */
  playerId: string;
  card: TargetCardKind;
}

/** A snowball in flight: the target flips its cards one at a time. */
export interface SnowballThrow {
  targetId: string;
  byId: string;
  /** Cards the target still has to flip. */
  left: number;
  auto?: boolean;
}

/** The opening deal: one card to each player still in the hand, in seat order. */
export interface Dealing {
  /** Index into players of who gets the next card. */
  next: number;
  /** Players still to be dealt to (including ones skipped because they're out). */
  left: number;
}

export interface Card {
  id: number;
  kind: CardKind;
  /** Face value for number cards, bonus points for gift cards, 0 otherwise. */
  value: number;
}

export type HandPlayerStatus = 'active' | 'banked' | 'busted' | 'full' | 'frozen';

export interface HandPlayer {
  id: string;
  cards: Card[];
  status: HandPlayerStatus;
  /** The duplicate card that caused a bust. */
  bustCard?: Card;
}

export type HandEventKind =
  | 'add' // card added to a player's hand
  | 'bust' // duplicate number, player busted
  | 'saved' // duplicate number, mistletoe saved the player
  | 'full' // fully loaded (7 different numbers): bonus, hand ends
  | 'snowball' // player flipped a snowball and must throw it
  | 'throw' // snowball thrown at a player (their flips follow as 'thrown' events)
  | 'thrown' // snowball thrown at a player: they flip a card
  | 'frostbite' // player flipped a frostbite and must pick who to freeze
  | 'frozen' // player was frozen: their cards are locked in for the hand
  | 'discarded' // card had no effect (extra mistletoe/eggnog)
  | 'bank' // player banked
  | 'shuffle'; // deck ran out: the discard pile was shuffled into a new deck (just before this player's flip)

export interface HandEvent {
  playerId: string;
  kind: HandEventKind;
  card?: Card;
  /** For 'thrown' and 'frozen': who played the card on them. */
  byId?: string;
  auto?: boolean;
  /** The card was dealt in the opening deal rather than flipped by the player. */
  dealt?: boolean;
  /** Increases by 1 per event in a hand, so clients can tell which events are new. */
  seq?: number;
}

export interface HandState {
  deck: Card[];
  discard: Card[];
  players: HandPlayer[];
  /** Index into players of whose turn it is. */
  turn: number;
  /** Set when someone flipped a snowball or frostbite and must pick a target. */
  pending: PendingTarget | null;
  /** Set while a thrown snowball's cards are being flipped. */
  throwing?: SnowballThrow | null;
  /** Throws interrupted by a snowball flipped during them, innermost last; each resumes in turn. */
  throwStack?: SnowballThrow[] | null;
  /** Set while the opening deal is in progress; nobody can flip or bank until it's done. */
  dealing?: Dealing | null;
  ended: boolean;
  events: HandEvent[];
  /** Events pushed so far this hand (events is trimmed, this is not). */
  eventSeq?: number;
}

export type ScoringMode = 'hybrid' | 'total' | 'average' | 'placement';
export type BuzzerMode = 'finish' | 'discard';
/** Number card colors: mixed = odd red / even green. */
export type CardColors = 'mixed' | 'green' | 'red';

export interface Settings {
  eventTitle: string;
  departments: string[];
  roundMinutes: number;
  scoringMode: ScoringMode;
  finalTableSize: number;
  turnSeconds: number;
  buzzer: BuzzerMode;
  /** Average and hybrid modes: points are divided by max(handsPlayed, this). */
  minHandsForAverage: number;
  /** Placement mode: points for 1st, 2nd, ... at a table. */
  placementPoints: number[];
  /** Hybrid mode: bonus on top of the average for 1st, 2nd, ... at a table. */
  hybridBonus: number[];
  cardColors: CardColors;
}

export type RoundStatus = 'active' | 'paused' | 'ending' | 'ended';

export interface Round {
  id: number;
  final: boolean;
  status: RoundStatus;
  startedAt: number;
  endsAt: number;
  /** Set while paused. */
  remainingMs?: number;
  /**
   * Whether this round's scores count on the public leaderboards yet. They stay hidden until
   * the host reveals them. Missing on rounds saved before this existed, which count as revealed.
   */
  revealed?: boolean;
  /** When the host pressed reveal: the scores go public at this time, after a drumroll countdown. */
  revealAt?: number;
}

export interface HandResult {
  roundId: number;
  tableId: string;
  handNo: number;
  playerId: string;
  points: number;
  busted: boolean;
  /** Ended the hand fully loaded. Optional so results saved before this was tracked still load. */
  fullyLoaded?: boolean;
  /** Played at the Champions Table (worth 3× leaderboard points). Optional for older saves. */
  isChampions?: boolean;
}

// ---- Views sent to clients ----

export interface PlayerRow {
  id: string;
  name: string;
  dept: string;
  /** Score per round id. */
  rounds: Record<number, number>;
  total: number;
  hands: number;
  /** Hands busted, across all rounds. */
  busts: number;
  /** Hands ended fully loaded, across all rounds. */
  fullyLoaded: number;
  rank: number;
}

export interface DeptRow {
  dept: string;
  avg: number;
  players: number;
  rank: number;
}

export interface PublicState {
  serverNow: number;
  round: Round | null;
  roundsPlayed: number;
  settings: Pick<
    Settings,
    | 'eventTitle' | 'departments' | 'scoringMode' | 'finalTableSize' | 'roundMinutes' | 'turnSeconds' | 'cardColors'
    | 'minHandsForAverage' | 'placementPoints' | 'hybridBonus'
  >;
  leaderboard: PlayerRow[];
  departments: DeptRow[];
  playerCount: number;
  onlineCount: number;
  tableCount: number;
  championIds: string[];
}

/** One table a player sat at during a round, for the placement and hybrid breakdowns. */
export interface RoundTablePlace {
  /** Finishing place (1 = first). Ties share the better place. */
  place: number;
  /** Players who scored at that table this round. */
  of: number;
  rawPoints: number;
  points: number;
}

/** How one player's round went and how it turned into leaderboard points. */
export interface RoundSummary {
  roundId: number;
  final: boolean;
  mode: ScoringMode;
  hands: number;
  /** Sum of the player's hand scores this round. */
  rawPoints: number;
  busts: number;
  fullyLoaded: number;
  bestHand: number;
  /** Leaderboard points earned this round (after any Champions Table multiplier). */
  points: number;
  /** Set (> 1) when the player played at the Champions Table and their round score is multiplied. */
  multiplier?: number;
  /** Average and hybrid modes: rawPoints is divided by max(hands, minHands). */
  minHands?: number;
  /** Average and hybrid modes: average per hand, before placement bonuses or multipliers. */
  average?: number;
  /** Placement and hybrid modes: one entry per table played at this round (points = pre-multiplier placement points or bonus). */
  tables?: RoundTablePlace[];
  /** Tables are still finishing their last hands, so the numbers may change. */
  provisional: boolean;
}

export interface Me {
  id: string;
  name: string;
  dept: string;
  tableId: string | null;
  /** Set once the latest round is over (or ending) if this player scored in it. */
  roundSummary: RoundSummary | null;
}

export interface SeatView {
  id: string;
  name: string;
  dept: string;
  connected: boolean;
  roundPoints: number;
}

export interface HandView {
  players: HandPlayer[];
  turn: number;
  pending: PendingTarget | null;
  throwing: SnowballThrow | null;
  dealing: Dealing | null;
  ended: boolean;
  events: HandEvent[];
  deckCount: number;
}

export interface TableView {
  serverNow: number;
  id: string;
  code: string;
  leaderId: string;
  isChampions: boolean;
  status: 'waiting' | 'playing';
  closing: boolean;
  handNo: number;
  seats: SeatView[];
  hand: HandView | null;
  turnDeadline: number | null;
  /** When the next hand starts, or when the table closes after the final hand summary if `closing` is true. */
  nextHandAt: number | null;
  /** When the between-hands scoreboard starts (later than the hand end if someone was fully loaded). */
  handEndedAt: number | null;
}

export interface AdminPlayer {
  id: string;
  name: string;
  dept: string;
  connected: boolean;
  tableCode: string | null;
}

export interface AdminTable {
  id: string;
  code: string;
  leaderName: string;
  seats: number;
  status: 'waiting' | 'playing';
  handNo: number;
  isChampions: boolean;
  closing: boolean;
}

export interface AdminState {
  settings: Settings;
  players: AdminPlayer[];
  tables: AdminTable[];
  rounds: Round[];
  resultCount: number;
}

export type Ack<T = unknown> = (res: { ok: true; data?: T } | { ok: false; error: string }) => void;
