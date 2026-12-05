export interface Song {
  id: string;
  title: string;
  artist: string;
  year: number;
  /** No release year found (uploaded Spotify data); `year` is a placeholder. Never in the timeline. */
  yearUnknown?: boolean;
  genre: string;
  emoji: string;
  previewUrl?: string;
  coverUrl?: string;
  gradient: string;
}

export interface Player {
  id: string;
  name: string;
  score: number;
  avatar: string;
  hand: Song[];
  placedCards: PlacedCard[];
}

export interface PlacedCard {
  song: Song;
  placedYear: number;
  isCorrect: boolean;
}

export interface GameState {
  gameCode: string;
  players: Player[];
  currentPlayerIndex: number;
  currentCard: Song | null;
  currentRound: number;
  totalRounds: number;
  phase: GamePhase;
  timelineRange: { min: number; max: number };
  /** What the active player is currently typing (spectator view). */
  liveInput?: LiveInput | null;
  /** Audio playback state controlled by the active player. */
  playback?: PlaybackState | null;
  /** Set while phase is 'round_result': the reveal everyone should see. */
  lastResult?: RoundReveal | null;
  /** Match rules chosen in the lobby. */
  settings?: MatchSettings;
  /** Epoch ms (server clock) when the active player's answer time ends. */
  turnDeadline?: number | null;
  /** Set while phase is 'buzzer' (buzzer mode). */
  buzzer?: BuzzerState | null;
  /** Set while phase is 'snippet' (snippet mode). */
  snippet?: SnippetState | null;
  /** Set while phase is 'listener' (listener mode). */
  listener?: ListenerState | null;
  /** Set while phase is 'reveal_vote' (speak mode). */
  voting?: VoteState | null;
  /** Server clock at response time — for drift-free countdowns. */
  serverNow?: number;
}

export type GuessMode = 'type' | 'speak';

/** timeline: Zug um Zug mit Jahr · buzzer: alle hören, wer zuerst buzzert · snippet: immer längere Ausschnitte · listener: wer hört den Song am meisten */
export type GameMode = 'timeline' | 'buzzer' | 'snippet' | 'listener';

export interface MatchSettings {
  gameMode?: GameMode;
  guessMode: GuessMode;
  answerTimeSec: number;
}

export interface BuzzAttempt {
  playerId: string;
  playerName: string;
  artist: string;
  title: string;
  artistCorrect: boolean;
  titleCorrect: boolean;
}

export interface BuzzerState {
  /** null while someone is answering (the clock is frozen). */
  openUntil: number | null;
  remainingMs: number;
  winnerId: string | null;
  winnerName: string | null;
  answerDeadline: number | null;
  lockedOut: string[];
  attempts: BuzzAttempt[];
}

export interface SnippetState {
  stage: number;
  /** Snippet length per stage, in seconds. */
  stages: number[];
  deadline: number;
  guessed: string[];
  solved: Record<string, { stage: number; points: number }>;
  feedback: Record<string, SnippetFeedback>;
}

/** A player's progress on the current snippet song; artist and title score separately. */
export interface SnippetFeedback {
  artist: string;
  title: string;
  artistCorrect: boolean;
  titleCorrect: boolean;
  artistStage: number | null;
  titleStage: number | null;
  points: number;
}

export interface SnippetPlayerResult {
  playerId: string;
  playerName: string;
  solvedAtSec: number | null;
  artistAtSec: number | null;
  titleAtSec: number | null;
  points: number;
  lastArtist: string;
  lastTitle: string;
}

export interface ListenerState {
  deadline: number;
  /** voter id → the player they voted for */
  votes: Record<string, string>;
}

export interface ListenerReveal {
  /** The top listener(s): a vote for any of them scores. */
  answerIds: string[];
  /** Everyone in the lobby with the song in their history, most-listened first. */
  listeners: Array<{ playerId: string; playerName: string; weight: number }>;
  votes: Array<{ playerId: string; playerName: string; targetId: string; correct: boolean }>;
}

export interface VoteState {
  deadline: number;
  voterIds: string[];
  votes: Record<string, { artistOk: boolean; titleOk: boolean }>;
}

export interface LiveInput {
  playerId: string;
  artist: string;
  title: string;
  year: number;
}

export interface PlaybackState {
  playing: boolean;
  positionSec: number;
  updatedAt: number;
}

export interface RoundReveal {
  playerId: string;
  playerName: string;
  card: Song;
  guessedArtist: string;
  guessedTitle: string;
  guessedYear: number;
  artistCorrect: boolean;
  titleCorrect: boolean;
  yearExact: boolean;
  timelineCorrect: boolean;
  yearDiff: number;
  points: number;
  timedOut?: boolean;
  /** Absent = timeline. */
  mode?: GameMode;
  buzz?: { winnerId: string | null; winnerName: string | null; attempts: BuzzAttempt[] } | null;
  snippetResults?: SnippetPlayerResult[] | null;
  listener?: ListenerReveal | null;
}

export interface RoundResult {
  song: Song;
  guessedArtist: string;
  guessedTitle: string;
  guessedYear: number;
  artistCorrect: boolean;
  titleCorrect: boolean;
  yearDiff: number;
  yearExact: boolean;
  timelineCorrect: boolean;
  points: number;
}

export type GamePhase =
  | 'lobby'
  | 'playing'
  | 'guessing'
  | 'submitting'
  | 'result'
  | 'final';

export interface LobbySettings {
  maxPlayers: number;
  totalRounds: number;
  maxPoints: number;
  yearRange: number;
}