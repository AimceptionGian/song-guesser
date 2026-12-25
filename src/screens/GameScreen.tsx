import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import Timeline from '../components/Timeline';
import type { PlacedCardInfo } from '../components/Timeline';
import AudioPlayer from '../components/AudioPlayer';
import ReplayPlayer from '../components/ReplayPlayer';
import Scoreboard from '../components/Scoreboard';
import { BuzzerRound, SnippetRound, ListenerRound, SharedRevealDetails, ownSharedPoints } from '../components/SharedRounds';
import { MIN_YEAR, MAX_YEAR } from '../constants';
import { api, getLobbySession, clearLobbySession } from '../services/api-client';
import { sfx, isSfxMuted, setSfxMuted } from '../services/sfx';
import type { Song, Player, LiveInput, PlaybackState, RoundReveal, MatchSettings, BuzzerState, SnippetState, ListenerState, VoteState } from '../types';

/** Wie lange die Track-Nummer stehen bleibt, bevor der Vorhang aufgeht. */
const INTRO_HOLD_MS = 1100;
/** Dauer des Ausblendens (muss zur CSS-Transition von .track-intro passen). */
const INTRO_FADE_MS = 350;
/** Notbremse: So lange darf der Ladevorhang höchstens die Bedienung blockieren. */
const INTRO_LOADING_TIMEOUT_MS = 15000;

/**
 * 'loading'  — Karte wird geholt, nur der abdunkelnde Vorhang steht
 * 'reveal'   — Karte ist da, die Track-Nummer fliegt einmalig ein
 * 'leaving'  — Vorhang blendet aus
 */
type IntroStage = 'loading' | 'reveal' | 'leaving';

/** Phases in which a song is on the table (one per game mode). */
const CARD_PHASES = new Set(['guessing', 'buzzer', 'snippet', 'listener']);
/** Everyone races in these phases — poll faster so a buzz shows up quickly. */
const FAST_POLL_PHASES = new Set(['buzzer', 'snippet', 'listener']);
const POLL_MS = 1500;
const FAST_POLL_MS = 600;

/** Recoverable draw failures: the phase stays 'drawing', the player can just retry. */
const DRAW_ERRORS: Record<string, string> = {
  PREVIEW_UNAVAILABLE: 'Der Musikdienst ist gerade überlastet — zieh einfach nochmal.',
  NO_PLAYABLE_CARD: 'Für die nächsten Songs gab es keine Hörprobe — zieh einfach nochmal.',
};

/** Backend players carry {card}; the frontend expects {song}. */
function convertPlayers(state: any): Player[] {
  return ((state?.players ?? []) as any[]).map((p: any) => ({
    ...p,
    placedCards: (p.placedCards || []).map((pc: any) => ({
      placedYear: pc.placedYear,
      isCorrect: pc.isCorrect,
      song: pc.song || pc.card || null,
    })),
  })) as Player[];
}

export default function GameScreen() {
  const { gameCode } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [players, setPlayers] = useState<Player[]>([]);
  const [currentPlayerIndex, setCurrentPlayerIndex] = useState(0);
  const [currentCard, setCurrentCard] = useState<Song | null>(null);
  const [placedYears, setPlacedYears] = useState<PlacedCardInfo[]>([]);
  const [timelineYear, setTimelineYear] = useState(1992);
  const [artistInput, setArtistInput] = useState('');
  const [titleInput, setTitleInput] = useState('');
  const [round, setRound] = useState(1);
  const [selectedCard, setSelectedCard] = useState<Song | null>(null);
  const [gameStarted, setGameStarted] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [totalRounds, setTotalRounds] = useState(5);
  const [error, setError] = useState<string | null>(null);
  const [liveInput, setLiveInput] = useState<LiveInput | null>(null);
  const [playback, setPlayback] = useState<PlaybackState | null>(null);
  const [phase, setPhase] = useState<string>('drawing');
  const [roundResult, setRoundResult] = useState<RoundReveal | null>(null);
  const [settings, setSettings] = useState<MatchSettings | null>(null);
  const [turnDeadline, setTurnDeadline] = useState<number | null>(null);
  const [buzzer, setBuzzer] = useState<BuzzerState | null>(null);
  const [snippet, setSnippet] = useState<SnippetState | null>(null);
  const [listener, setListener] = useState<ListenerState | null>(null);
  const [voting, setVoting] = useState<VoteState | null>(null);
  // Server-clock offset (serverNow - clientNow) so countdowns don't drift
  const clockOffsetRef = useRef(0);
  const [nowTick, setNowTick] = useState(Date.now());
  const [myVote, setMyVote] = useState<{ artistOk: boolean; titleOk: boolean } | null>(null);
  const [voteSent, setVoteSent] = useState(false);
  const [sfxMuted, setSfxMutedState] = useState(isSfxMuted);
  // Track-Intro-Overlay. Es dient zugleich als Ladeschirm: Ab dem Klick auf
  // „Karte ziehen" liegt es über der Seite und blockiert alle Eingaben, bis
  // der Server die Karte samt frischer Preview-URL geliefert hat.
  const [intro, setIntro] = useState<{ round: number; stage: IntroStage } | null>(null);

  const currentPlayer = players[currentPlayerIndex] || players[0];
  const speakMode = settings?.guessMode === 'speak';
  const gameMode = settings?.gameMode ?? 'timeline';
  // Buzzer and snippet: everyone guesses every song, no personal timeline
  const sharedMode = gameMode !== 'timeline';

  // Own identity from the lobby session; only valid for this game's code.
  // Without a session (direct URL / solo flow) everything stays enabled.
  const session = useMemo(() => getLobbySession(), []);
  const selfId = session && session.code === gameCode ? session.playerId : null;
  const isMyTurn = !selfId || players.length === 0 || players[currentPlayerIndex]?.id === selfId;
  const activePlayerName = players[currentPlayerIndex]?.name ?? '…';
  // Who this device acts as in the shared modes (solo / direct URL: player 1)
  const actorId = selfId ?? players[0]?.id ?? null;

  // Host tools: the host may remove players mid-match, behind a toggle so
  // the controls stay out of the way when nobody needs them. The host role
  // can move on (the host left), so it is re-read whenever the players change.
  const [hostId, setHostId] = useState<string | null>(null);
  const [adminMode, setAdminMode] = useState(false);
  const isHostHere = !!selfId && hostId === selfId;
  useEffect(() => {
    if (!gameCode || !selfId) return;
    api.getLobby(gameCode).then((l) => setHostId(l.hostId)).catch(() => {});
  }, [gameCode, selfId, players.length]);

  // Seen in the match once, gone now → the host removed us
  const wasInMatchRef = useRef(false);
  useEffect(() => {
    if (!selfId || players.length === 0) return;
    if (players.some((p) => p.id === selfId)) {
      wasInMatchRef.current = true;
    } else if (wasInMatchRef.current) {
      clearLobbySession();
      navigate('/', { replace: true, state: { notice: 'Der Host hat dich aus dem Spiel entfernt.' } });
    }
  }, [players, selfId, navigate]);

  // ─── Sync placedYears from current player's placedCards ───
  useEffect(() => {
    const p = players[currentPlayerIndex];
    if (p?.placedCards?.length) {
      setPlacedYears(p.placedCards.map((pc) => ({
        year: (pc as any).song?.year ?? (pc as any).card?.year ?? pc.placedYear,
        isCorrect: pc.isCorrect,
        emoji: (pc as any).song?.emoji ?? (pc as any).card?.emoji ?? '🎵',
        title: (pc as any).song?.title ?? (pc as any).card?.title ?? '',
        coverUrl: (pc as any).song?.coverUrl ?? (pc as any).card?.coverUrl ?? undefined,
      })));
    } else {
      setPlacedYears([]);
    }
  }, [players, currentPlayerIndex]);

  // ─── Restore or initialise match state ───
  useEffect(() => {
    if (!gameCode) { navigate('/', { replace: true }); return; }

    const incoming = location.state as Record<string, unknown> | null;

    // If we're coming back from ResultScreen, restore the state
    if (incoming?.players) {
      const restoredPlayers = incoming.players as Player[];
      setPlayers(restoredPlayers);
      if (typeof incoming.currentPlayerIndex === 'number') setCurrentPlayerIndex(incoming.currentPlayerIndex);
      if (typeof incoming.round === 'number') setRound(incoming.round as number);
      setGameStarted(true);
      return;
    }

    // First load — fetch lobby info
    let cancelled = false;

    async function loadLobby() {
      if (!gameCode) return;
      try {
        const lobby = await api.getLobby(gameCode);
        if (cancelled) return;
        if (lobby.players?.length) {
          setPlayers(lobby.players.map((p) => ({
            id: p.id, name: p.name, score: 0, avatar: p.avatar,
            hand: [], placedCards: [],
          })));
        }
        if (lobby.settings?.totalRounds) setTotalRounds(lobby.settings.totalRounds);
        // The match state carries the rules once the first card is drawn;
        // until then the lobby's say which game this is (e.g. no timeline
        // before the first song of a buzzer match).
        if (lobby.settings) {
          setSettings((cur) => cur ?? {
            gameMode: lobby.settings.gameMode ?? 'timeline',
            guessMode: lobby.settings.guessMode ?? 'type',
            answerTimeSec: lobby.settings.answerTimeSec ?? 0,
          });
        }
      } catch {
        if (!cancelled) setError('Backend nicht erreichbar. Starte das Backend mit `npx wrangler dev` im workers/ Ordner.');
      }
    }
    loadLobby();
    return () => { cancelled = true; };
  }, [gameCode, navigate, location.state]);

  // ─── Sync state from backend after each command ───
  const syncedVersionRef = useRef(0);
  const syncState = useCallback((state: any | null | undefined) => {
    if (!state) return;
    // A poll response can arrive after a newer command response — never
    // let an older state overwrite a newer one (e.g. clear a drawn card).
    if (typeof state.version === 'number') {
      if (state.version < syncedVersionRef.current) return;
      syncedVersionRef.current = state.version;
    }
    if (state.players) {
      setPlayers(convertPlayers(state));
    }
    if (typeof state.currentPlayerIndex === 'number') setCurrentPlayerIndex(state.currentPlayerIndex);
    if (typeof state.currentRound === 'number') setRound(state.currentRound);
    if (typeof state.totalRounds === 'number') setTotalRounds(state.totalRounds);
    if (typeof state.phase === 'string') setPhase(state.phase);
    setRoundResult((state.lastResult as RoundReveal | undefined) ?? null);
    if (state.settings) setSettings(state.settings as MatchSettings);
    setTurnDeadline((state.turnDeadline as number | undefined) ?? null);
    setBuzzer((state.buzzer as BuzzerState | undefined) ?? null);
    setSnippet((state.snippet as SnippetState | undefined) ?? null);
    setListener((state.listener as ListenerState | undefined) ?? null);
    setVoting((state.voting as VoteState | undefined) ?? null);
    if (typeof state.serverNow === 'number') {
      clockOffsetRef.current = state.serverNow - Date.now();
    }
    if (CARD_PHASES.has(state.phase) && state.currentCard) {
      setCurrentCard(state.currentCard as Song);
      setSelectedCard(state.currentCard as Song);
    }
    if (state.phase === 'drawing') {
      setCurrentCard(null);
      setSelectedCard(null);
    }
    if (state.phase === 'finished') {
      setCurrentCard(null);
      setSelectedCard(null);
    }
  }, []);

  const handleKickInGame = useCallback(async (target: Player) => {
    if (!gameCode || !selfId || !session?.token) return;
    if (!window.confirm(`${target.name} aus dem Spiel entfernen?`)) return;
    try {
      await api.kickPlayer(gameCode, { hostId: selfId, token: session.token, playerId: target.id });
      const state = await api.getGameState(gameCode).catch(() => null);
      if (state) syncState(state);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Spieler konnte nicht entfernt werden.');
    }
  }, [gameCode, selfId, session, syncState]);

  const handleAdjustScore = useCallback(async (target: Player, delta: number) => {
    if (!gameCode || !selfId || !session?.token) return;
    try {
      const { state } = await api.adjustScore(gameCode, { hostId: selfId, token: session.token, playerId: target.id, delta });
      syncState(state);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Punkte konnten nicht geändert werden.');
    }
  }, [gameCode, selfId, session, syncState]);

  // ─── Poll game state so spectators follow the active player live ───
  // Faster while everyone races (buzzer/snippet): a buzz must show up on the
  // other phones before they buzz into an answer that's already taken.
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  useEffect(() => {
    if (!gameCode) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const state = await api.getGameState(gameCode);
        const stateAny = state as any;
        if (!stopped && stateAny.players) {
          syncState(state);
          setGameStarted(true);
          setLiveInput(stateAny.liveInput ?? null);
          setPlayback(stateAny.playback ?? null);
        }
      } catch {
        // Match not started yet — keep waiting
      }
      if (!stopped) timer = setTimeout(tick, FAST_POLL_PHASES.has(phaseRef.current) ? FAST_POLL_MS : POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => { stopped = true; clearTimeout(timer); };
  }, [gameCode, syncState]);

  // ─── Game over: everyone moves to the final screen immediately ───
  // Watching the synced phase covers both paths — the resolver's own
  // command response and the spectators' poll — so nobody sits on a dead
  // "Karte ziehen" button after the last reveal.
  const finishedNavRef = useRef(false);
  useEffect(() => {
    if (phase !== 'finished' || finishedNavRef.current || players.length === 0) return;
    finishedNavRef.current = true;
    navigate('/final', {
      state: { players, round, totalRounds, gameCode },
    });
  }, [phase, players, round, totalRounds, gameCode, navigate]);

  // ─── Broadcast own inputs while it's our turn (debounced) ───
  useEffect(() => {
    if (!selfId || !isMyTurn || !currentCard || !gameCode) return;
    const t = setTimeout(() => {
      api.sendLiveInput(gameCode, {
        playerId: selfId,
        artist: artistInput,
        title: titleInput,
        year: timelineYear,
      }).catch(() => {});
    }, 400);
    return () => clearTimeout(t);
  }, [artistInput, titleInput, timelineYear, selfId, isMyTurn, currentCard, gameCode]);

  // ─── Countdown tick + deadline poke ───
  // The server enforces deadlines lazily (each request applies expired
  // timers), so when a countdown hits zero we poke /state once to make the
  // transition happen right away instead of on the next 1.5s poll.
  const activeDeadline =
    phase === 'guessing' ? turnDeadline
    : phase === 'buzzer' ? (buzzer?.winnerId ? buzzer?.answerDeadline : buzzer?.openUntil) ?? null
    : phase === 'snippet' ? snippet?.deadline ?? null
    : phase === 'listener' ? listener?.deadline ?? null
    : phase === 'reveal_vote' ? voting?.deadline ?? null
    : null;

  const pokedDeadlineRef = useRef<number | null>(null);
  useEffect(() => {
    if (!activeDeadline) return;
    const id = setInterval(() => {
      setNowTick(Date.now());
      const serverNow = Date.now() + clockOffsetRef.current;
      if (serverNow > activeDeadline + 1200 && pokedDeadlineRef.current !== activeDeadline && gameCode) {
        pokedDeadlineRef.current = activeDeadline;
        api.getGameState(gameCode).then(syncState).catch(() => {});
      }
    }, 250);
    return () => clearInterval(id);
  }, [activeDeadline, gameCode, syncState]);

  /** Points shown big on the reveal: the guesser's, or in shared modes your own. */
  const revealPoints = roundResult
    ? (sharedMode ? ownSharedPoints(roundResult, actorId) : roundResult.points)
    : 0;

  /** Seconds left on the active deadline (server clock), or null. */
  const secondsLeft = activeDeadline
    ? Math.max(0, Math.ceil((activeDeadline - (nowTick + clockOffsetRef.current)) / 1000))
    : null;

  // Reset per-turn transients whenever a new card/turn begins
  useEffect(() => {
    if (phase === 'drawing' || phase === 'guessing') {
      setMyVote(null);
      setVoteSent(false);
    }
  }, [phase, currentPlayerIndex, round]);

  // ─── Sound + Track-Intro bei Phasenwechseln ───
  const prevPhaseRef = useRef<string>('drawing');
  // Ausblend-Timer als Refs: Sie dürfen NICHT im Effect-Cleanup gecancelt
  // werden, sonst bleibt das Overlay hängen, wenn die Phase noch während des
  // Intros wechselt (z.B. bei sehr schneller Antwort).
  const introTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const clearIntroTimers = useCallback(() => {
    introTimersRef.current.forEach(clearTimeout);
    introTimersRef.current = [];
  }, []);

  useEffect(() => {
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = phase;
    if (prev === phase) return;

    // Entering a card phase from anywhere else (a spectator's poll may skip
    // 'drawing' entirely when the next card is drawn between two polls)
    if (CARD_PHASES.has(phase) && !CARD_PHASES.has(prev)) {
      // Karte ist da: Der Vorhang steht bereits, jetzt fliegt die Track-Nummer
      // ein — einmalig, weil nur sie neu dazukommt und der Vorhang bleibt.
      sfx.draw();
      setIntro({ round, stage: 'reveal' });
      clearIntroTimers();
      introTimersRef.current = [
        setTimeout(() => setIntro((cur) => (cur ? { ...cur, stage: 'leaving' } : null)), INTRO_HOLD_MS),
        setTimeout(() => setIntro(null), INTRO_HOLD_MS + INTRO_FADE_MS),
      ];
    } else {
      // Jede andere Phase (z.B. vorzeitiges Spielende) beendet einen noch
      // laufenden Ladevorgang — sonst bliebe die Seite blockiert.
      setIntro((cur) => (cur?.stage === 'loading' ? null : cur));
    }
    if (phase === 'round_result' && roundResult) sfx.reveal(revealPoints);
    if (phase === 'reveal_vote') sfx.click();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // Intro-Timer nur beim Unmount aufräumen
  useEffect(() => clearIntroTimers, [clearIntroTimers]);

  // Notbremse für den Ladevorhang: Bleibt die Antwort aus (Netzwerk weg), darf
  // das Overlay die Seite nicht für immer blockieren.
  useEffect(() => {
    if (intro?.stage !== 'loading') return;
    const id = setTimeout(() => setIntro(null), INTRO_LOADING_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [intro?.stage]);

  // Jemand hat den Buzzer gewonnen
  const prevBuzzWinnerRef = useRef<string | null>(null);
  useEffect(() => {
    const winner = buzzer?.winnerId ?? null;
    if (winner && winner !== prevBuzzWinnerRef.current) sfx.buzz();
    prevBuzzWinnerRef.current = winner;
  }, [buzzer?.winnerId]);

  // Countdown-Ticks in den letzten 5 Sekunden
  const lastTickRef = useRef<number | null>(null);
  useEffect(() => {
    if (secondsLeft === null || secondsLeft > 5 || secondsLeft <= 0) {
      lastTickRef.current = null;
      return;
    }
    if (lastTickRef.current !== secondsLeft) {
      lastTickRef.current = secondsLeft;
      sfx.tick(secondsLeft);
    }
  }, [secondsLeft]);

  const handleToggleSfx = useCallback(() => {
    const next = !isSfxMuted();
    setSfxMuted(next);
    setSfxMutedState(next);
    if (!next) sfx.click(); // hörbares Feedback beim Einschalten
  }, []);

  // ─── Leave game ───
  const handleLeaveGame = useCallback(() => {
    const ok = window.confirm(
      'Spiel wirklich verlassen? Du kannst diesem Spiel danach nicht wieder beitreten.'
    );
    if (!ok) return;
    // The lobby outlives the match now, so leave it too — otherwise the
    // next "nochmal spielen" would still deal this player turns.
    const session = getLobbySession();
    if (session && session.code === gameCode) api.leaveLobby(session.code, session.playerId).catch(() => {});
    clearLobbySession();
    navigate('/');
  }, [navigate, gameCode]);

  // ─── Draw card ───
  const handleDrawCard = useCallback(async () => {
    if (round > totalRounds || isLoading || !gameCode) return;
    sfx.click();
    setIsLoading(true);
    setError(null);
    // Vorhang sofort hochziehen: Der Server holt jetzt eine frische
    // Preview-URL und überspringt dabei ggf. nicht abspielbare Karten.
    clearIntroTimers();
    setIntro({ round, stage: 'loading' });

    try {
      if (!gameStarted) {
        // Game was started via lobby — DO is already initialized with deck
        // Just start the match via startMatch API, then draw
        const startRes = await api.startMatch(gameCode);
        if (startRes.state) syncState(startRes.state);
        setGameStarted(true);
      }

      const drawRes = await api.drawCard(gameCode, selfId ?? undefined);
      if (drawRes.state) syncState(drawRes.state);
      setIsLoading(false);
      if (!drawRes.accepted && (drawRes.state as any)?.phase !== 'finished') {
        // Nothing was drawn and the phase didn't move — lift the curtain,
        // say why, and leave the draw button ready for another try.
        setIntro(null);
        setError(DRAW_ERRORS[drawRes.errorCode ?? ''] ?? 'Karte ziehen fehlgeschlagen. Versuche es erneut.');
      }
    } catch (err) {
      console.error('Draw failed:', err);
      setIsLoading(false);
      setIntro(null);
      setError('Karte ziehen fehlgeschlagen. Versuche es erneut.');
    }
  }, [round, totalRounds, isLoading, gameCode, gameStarted, syncState, selfId]);

  // ─── Submit guess ───
  const handleSubmit = useCallback(async () => {
    if (!currentCard || !gameCode) return;
    sfx.click();
    setIsLoading(true);
    setError(null);

    // New 4×1 scoring
    const artistCorrect = artistInput.trim().toLowerCase() === currentCard.artist.toLowerCase();
    const titleCorrect = titleInput.trim().toLowerCase() === currentCard.title.toLowerCase();
    const yearExact = timelineYear === currentCard.year;
    const yearDiff = Math.abs(timelineYear - currentCard.year);

    // Timeline bucket check relative to ALL already placed cards (they all stay
    // visible on the timeline). An empty timeline is always correct.
    const myPlayer = players[currentPlayerIndex];
    const existingYears = myPlayer
      ? myPlayer.placedCards
          .map((pc) => (pc as any).song?.year ?? (pc as any).card?.year)
          .filter((y): y is number => typeof y === 'number')
      : [];

    let timelineCorrect = true;
    if (existingYears.length > 0) {
      const sortedExisting = [...existingYears].sort((a, b) => a - b);
      const correctBucket = getBucket(currentCard.year, sortedExisting);
      const guessedBucket = getBucket(timelineYear, sortedExisting);
      timelineCorrect = correctBucket === guessedBucket;
    }

    const points = (artistCorrect ? 1 : 0) + (titleCorrect ? 1 : 0) + (yearExact ? 1 : 0) + (timelineCorrect ? 1 : 0);

    // Optimistic local update
    const updatedPlayers = [...players];
    updatedPlayers[currentPlayerIndex] = {
      ...updatedPlayers[currentPlayerIndex],
      score: updatedPlayers[currentPlayerIndex].score + points,
      placedCards: [
        ...updatedPlayers[currentPlayerIndex].placedCards,
        { song: currentCard, placedYear: timelineYear, isCorrect: timelineCorrect },
      ],
    };
    // Local computation is only the offline fallback — the server result is
    // authoritative (it also applies fuzzy matching for typos).
    let resultPayload = {
      song: currentCard,
      guessedArtist: artistInput,
      guessedTitle: titleInput,
      guessedYear: timelineYear,
      artistCorrect,
      titleCorrect,
      yearExact,
      timelineCorrect,
      yearDiff,
      points,
      players: updatedPlayers,
    };
    try {
      const res = await api.submitGuess(gameCode, {
        playerId: selfId ?? currentPlayer?.id ?? 'local-player',
        cardId: currentCard.id,
        // Speak mode: the answer was said aloud — nothing typed to grade
        guessedArtist: speakMode ? '' : artistInput,
        guessedTitle: speakMode ? '' : titleInput,
        guessedYear: timelineYear,
      });

      // Multiplayer: stay here — the shared reveal (and in speak mode the
      // vote) is rendered phase-based for everyone, including the guesser.
      if (selfId) {
        if (res.state) syncState(res.state);
        setArtistInput('');
        setTitleInput('');
        setIsLoading(false);
        return;
      }

      const reveal = (res.state as any)?.lastResult as RoundReveal | undefined;
      if (reveal) {
        resultPayload = {
          song: reveal.card,
          guessedArtist: reveal.guessedArtist,
          guessedTitle: reveal.guessedTitle,
          guessedYear: reveal.guessedYear,
          artistCorrect: reveal.artistCorrect,
          titleCorrect: reveal.titleCorrect,
          yearExact: reveal.yearExact,
          timelineCorrect: reveal.timelineCorrect,
          yearDiff: reveal.yearDiff,
          points: reveal.points,
          players: convertPlayers(res.state),
        };
      }
    } catch {
      // Offline — keep the locally computed result
    }

    // Solo flow keeps the dedicated result screen
    navigate('/result', {
      state: {
        ...resultPayload,
        round,
        totalRounds,
        currentPlayerIndex,
        gameCode,
      },
    });
  }, [currentCard, artistInput, titleInput, timelineYear, players, currentPlayerIndex, round, totalRounds, gameCode, currentPlayer, navigate, selfId, speakMode, syncState]);

  // ─── Buzzer actions ───
  const handleBuzz = useCallback(async () => {
    if (!gameCode || !actorId) return;
    try {
      const res = await api.buzz(gameCode, actorId);
      if (res.state) syncState(res.state);
    } catch { /* poll will catch up */ }
  }, [gameCode, actorId, syncState]);

  const handleBuzzerAnswer = useCallback(async (answer: { artist: string; title: string }) => {
    if (!gameCode || !actorId) return;
    try {
      const res = await api.buzzerAnswer(gameCode, actorId, answer);
      if (res.state) syncState(res.state);
    } catch { /* poll will catch up */ }
  }, [gameCode, actorId, syncState]);

  // ─── Snippet guess ───
  const handleSnippetGuess = useCallback(async (guess: { artist: string; title: string; pass?: boolean }) => {
    if (!gameCode || !actorId) return;
    sfx.click();
    try {
      const res = await api.snippetGuess(gameCode, { playerId: actorId, ...guess });
      if (res.state) syncState(res.state);
    } catch { /* poll will catch up */ }
  }, [gameCode, actorId, syncState]);

  // ─── Listener vote ───
  const handleListenerVote = useCallback(async (targetId: string) => {
    if (!gameCode || !actorId) return;
    sfx.click();
    try {
      const res = await api.listenerVote(gameCode, { playerId: actorId, targetId });
      if (res.state) syncState(res.state);
    } catch { /* poll will catch up */ }
  }, [gameCode, actorId, syncState]);

  // ─── Speak mode vote ───
  const handleSendVote = useCallback(async () => {
    if (!gameCode || !selfId || !myVote) return;
    setVoteSent(true);
    try {
      const res = await api.voteReveal(gameCode, { playerId: selfId, ...myVote });
      if (res.state) syncState(res.state);
    } catch {
      setVoteSent(false);
    }
  }, [gameCode, selfId, myVote, syncState]);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        minHeight: '100vh',
        padding: '20px 16px 44px',
        gap: 0,
        position: 'relative',
        zIndex: 1,
      }}
    >
      {/* ─── Track-Intro: Vollbild-Moment beim Kartenziehen. Derselbe Vorhang
           deckt das Laden ab und schluckt dabei alle Klicks; die Track-Nummer
           kommt erst dazu, wenn die Karte da ist — und damit genau einmal. ─── */}
      {intro && (
        <div
          className={`track-intro${intro.stage === 'leaving' ? ' is-leaving' : ''}`}
          role={intro.stage === 'loading' ? 'status' : undefined}
          aria-live={intro.stage === 'loading' ? 'polite' : undefined}
          aria-hidden={intro.stage === 'loading' ? undefined : true}
        >
          {intro.stage === 'loading' ? (
            <span className="track-intro-hint">wird aufgelegt …</span>
          ) : (
            <div style={{ textAlign: 'center' }}>
              <div className="track-intro-title">
                Track {String(Math.min(intro.round, totalRounds)).padStart(2, '0')}
              </div>
              <div className="track-intro-sub">
                {isMyTurn ? 'gut zuhören …' : `${activePlayerName} ist dran …`}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ─── Game HUD: Fortschritt, Zug, Timer, Verlassen ─── */}
      <div className="game-hud" style={{ width: '100%', maxWidth: 720, marginBottom: 14 }}>
        <div
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            gap: 8, marginBottom: 10, flexWrap: 'wrap',
          }}
        >
          <span className="display" style={{ fontSize: '0.9rem', letterSpacing: '0.04em' }}>
            Track <span style={{ color: 'var(--lime)' }}>{String(Math.min(round, totalRounds)).padStart(2, '0')}</span>
            <span style={{ color: 'var(--dim)' }}>/{String(totalRounds).padStart(2, '0')}</span>
          </span>
          <span
            className="sticker"
            style={{
              transform: 'rotate(-1deg)',
              background: isMyTurn ? 'var(--lime)' : 'var(--gold)',
            }}
          >
            {sharedMode && CARD_PHASES.has(phase)
              ? '🎧 Alle raten mit!'
              : isMyTurn ? '▶ Du bist am Zug!' : `👀 ${currentPlayer?.avatar ?? ''} ${activePlayerName} ist am Zug`}
          </span>
          <span style={{ display: 'flex', gap: 6 }}>
            <button
              onClick={handleToggleSfx}
              title={sfxMuted ? 'Sound an' : 'Sound aus'}
              aria-label={sfxMuted ? 'Sound einschalten' : 'Sound ausschalten'}
              className="icon-btn"
            >
              {sfxMuted ? '🔇' : '🔔'}
            </button>
            {isHostHere && (
              <button
                onClick={() => setAdminMode((on) => !on)}
                title={adminMode ? 'Host-Werkzeuge ausblenden' : 'Host-Werkzeuge: Punkte korrigieren, Spieler entfernen'}
                aria-label="Host-Werkzeuge"
                aria-pressed={adminMode}
                className="icon-btn"
                style={adminMode ? { borderColor: 'var(--pink)', color: 'var(--pink)' } : undefined}
              >
                🛠
              </button>
            )}
            <button
              onClick={handleLeaveGame}
              title="Spiel verlassen"
              className="btn-ghost danger"
              style={{ padding: '6px 12px', fontSize: '0.8rem' }}
            >
              ✕
            </button>
          </span>
        </div>

        {/* Runden-Fortschritt als Segmente */}
        <div className="round-segments" aria-label={`Karte ${round} von ${totalRounds}`}>
          {Array.from({ length: totalRounds }, (_, i) => (
            <i key={i} className={i < round - 1 ? 'done' : i === round - 1 ? 'current' : ''} />
          ))}
        </div>

        {/* Spieler-Chips — alle auf einen Blick, aktiver Spieler hervorgehoben */}
        {(players.length > 1 || adminMode) && (
          <div style={{
            display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap',
          }}>
            {players.map((p, i) => {
              const isActive = i === currentPlayerIndex;
              const best = Math.max(...players.map((x) => x.score));
              const leads = p.score > 0 && p.score === best;
              return (
                <div key={p.id} style={{
                  display: 'flex', alignItems: 'center', gap: 6,
                  padding: '5px 11px', borderRadius: 999,
                  background: isActive ? 'rgba(214,245,69,0.1)' : 'rgba(244,241,255,0.04)',
                  border: isActive ? '1px solid rgba(214,245,69,0.5)' : '1px solid var(--line)',
                  boxShadow: isActive ? '0 0 14px rgba(214,245,69,0.2)' : 'none',
                  transition: 'all 0.3s',
                }}>
                  <span style={{ fontSize: 14 }}>{p.avatar}</span>
                  <span style={{
                    color: isActive ? 'var(--lime)' : 'var(--muted)', fontSize: '0.75rem', fontWeight: 600,
                    maxWidth: 90, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}>
                    {p.name}{p.id === selfId ? ' (du)' : ''}
                  </span>
                  <span className="display" style={{
                    fontSize: '0.85rem',
                    color: leads ? 'var(--gold)' : 'var(--ink)',
                  }}>
                    {leads && '👑'}{p.score}
                  </span>
                  {adminMode && isHostHere && [-1, 1].map((delta) => (
                    <button
                      key={delta}
                      onClick={() => handleAdjustScore(p, delta)}
                      aria-label={`${p.name}: ein Punkt ${delta > 0 ? 'mehr' : 'weniger'}`}
                      className="btn-ghost"
                      style={{ width: 'auto', padding: '1px 8px', fontSize: '0.8rem' }}
                    >
                      {delta > 0 ? '+' : '−'}
                    </button>
                  ))}
                  {adminMode && isHostHere && p.id !== selfId && (
                    <button
                      onClick={() => handleKickInGame(p)}
                      title={`${p.name} aus dem Spiel entfernen`}
                      aria-label={`${p.name} entfernen`}
                      className="btn-ghost danger"
                      style={{ padding: '1px 7px', fontSize: '0.7rem', marginLeft: 2 }}
                    >
                      ✕
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Antwort-Timer */}
        {phase === 'guessing' && turnDeadline && secondsLeft !== null && settings && (
          <TimerBar
            secondsLeft={secondsLeft}
            totalSec={settings.answerTimeSec}
            label={isMyTurn ? 'Deine Antwortzeit' : `Antwortzeit von ${activePlayerName}`}
          />
        )}
      </div>

      {/* minmax(0,1fr): Grid-Kinder dürfen unter ihre Min-Content-Breite
          schrumpfen — sonst drückt der Audio-Player die Spalte auf Mobile
          breiter als den Viewport. */}
      <div style={{ width: '100%', maxWidth: 720, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 14 }}>
        {/* ─── Buzzer-Modus: alle hören, wer zuerst buzzert, rät ─── */}
        {phase === 'buzzer' && buzzer && currentCard && (
          <BuzzerRound
            card={currentCard}
            buzzer={buzzer}
            players={players}
            selfId={actorId}
            isController={isMyTurn}
            playback={playback}
            onTransport={
              isMyTurn && selfId && gameCode
                ? (playing, positionSec) =>
                    api.sendPlayback(gameCode, { playerId: selfId, playing, positionSec }).catch(() => {})
                : undefined
            }
            secondsLeft={secondsLeft}
            onBuzz={handleBuzz}
            onAnswer={handleBuzzerAnswer}
          />
        )}

        {/* ─── Snippet-Modus: immer längere Ausschnitte, alle raten ─── */}
        {phase === 'snippet' && snippet && currentCard && (
          <SnippetRound
            key={currentCard.id}
            card={currentCard}
            snippet={snippet}
            players={players}
            selfId={actorId}
            secondsLeft={secondsLeft}
            onGuess={handleSnippetGuess}
          />
        )}

        {/* ─── Wessen Song?: alle tippen, wer den Song am meisten hört ─── */}
        {phase === 'listener' && listener && currentCard && (
          <ListenerRound
            card={currentCard}
            listener={listener}
            players={players}
            selfId={actorId}
            songCard={<SongRevealCard song={currentCard} />}
            isController={isMyTurn}
            playback={playback}
            onTransport={
              isMyTurn && selfId && gameCode
                ? (playing, positionSec) =>
                    api.sendPlayback(gameCode, { playerId: selfId, playing, positionSec }).catch(() => {})
                : undefined
            }
            secondsLeft={secondsLeft}
            onVote={handleListenerVote}
          />
        )}

        {/* ─── Speak-Mode: die anderen bewerten die Ansage ─── */}
        {phase === 'reveal_vote' && roundResult && (
          <div
            className="slam-in panel"
            style={{
              padding: 22,
              border: '1px solid rgba(255,214,10,0.35)',
              display: 'grid', gap: 12,
            }}
          >
            <div className="display" style={{ textAlign: 'center', color: 'var(--gold)', fontSize: '0.9rem' }}>
              🗣️ {roundResult.playerName} hat angesagt — das war der Song:
            </div>

            <SongRevealCard song={roundResult.card} />

            {selfId && voting?.voterIds.includes(selfId) && !voteSent && !voting.votes[selfId] ? (
              <>
                <div style={{ textAlign: 'center', color: 'var(--muted)', fontSize: '0.85rem' }}>
                  Hat {roundResult.playerName} es richtig angesagt?
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <VoteToggle
                    label="🎤 Interpret"
                    value={myVote?.artistOk ?? null}
                    onChange={(ok) => setMyVote((v) => ({ artistOk: ok, titleOk: v?.titleOk ?? false }))}
                  />
                  <VoteToggle
                    label="🎶 Titel"
                    value={myVote?.titleOk ?? null}
                    onChange={(ok) => setMyVote((v) => ({ artistOk: v?.artistOk ?? false, titleOk: ok }))}
                  />
                </div>
                <button
                  onClick={handleSendVote}
                  disabled={!myVote}
                  className="btn-primary"
                >
                  Bewertung abschicken ✓
                </button>
              </>
            ) : (
              <div style={{ textAlign: 'center', color: 'var(--muted)', fontSize: '0.85rem' }}>
                {selfId === roundResult.playerId
                  ? '⏳ Die anderen bewerten deine Ansage…'
                  : '✓ Bewertung abgegeben — warte auf die anderen…'}
                {voting && (
                  <div style={{ marginTop: 6, fontFamily: 'var(--font-mono)', fontSize: '0.75rem' }}>
                    {Object.keys(voting.votes).length}/{voting.voterIds.length} Stimmen
                    {secondsLeft !== null && ` · ${secondsLeft}s`}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Runden-Auflösung — für alle sichtbar, bis der Ratende weiterklickt */}
        {phase === 'round_result' && roundResult && (
          <div
            className="slam-in panel"
            style={{
              padding: 22,
              display: 'grid',
              gap: 14,
            }}
          >
            <div style={{ textAlign: 'center' }}>
              <div className="mono-label">
                {sharedMode
                  ? 'Deine Punkte für diesen Song'
                  : roundResult.timedOut ? `⏰ Zeit abgelaufen — ${roundResult.playerName}` : `${roundResult.playerName} hat geraten`}
              </div>
              <div
                className="display"
                style={{
                  fontSize: 'clamp(2.4rem, 9vw, 3.4rem)',
                  lineHeight: 1.05,
                  color: revealPoints > 0 ? 'var(--lime)' : 'var(--red)',
                  textShadow: revealPoints > 0
                    ? '4px 4px 0 rgba(255,79,163,0.4)'
                    : '4px 4px 0 rgba(139,92,246,0.35)',
                }}
              >
                {revealPoints > 0 ? `+${revealPoints}` : '0'}
                <span style={{ fontSize: '0.4em', marginLeft: 8, letterSpacing: '0.06em' }}>{revealPoints === 1 ? 'Punkt' : 'Punkte'}</span>
              </div>
            </div>

            <SongRevealCard song={roundResult.card} />

            {/* Snippet und Buzzer: Punkte sind verteilt, der Song läuft nochmal */}
            {(gameMode === 'snippet' || gameMode === 'buzzer') && (
              <ReplayPlayer key={roundResult.card.id} previewUrl={roundResult.card.previewUrl} />
            )}

            {sharedMode ? (
              <SharedRevealDetails result={roundResult} selfId={actorId} />
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <RevealCheck label="🎤 Interpret" ok={roundResult.artistCorrect} />
                <RevealCheck label="🎶 Titel" ok={roundResult.titleCorrect} />
                <RevealCheck label="📅 Jahr" ok={roundResult.yearExact} />
                <RevealCheck label="📊 Timeline" ok={roundResult.timelineCorrect} />
              </div>
            )}

            {roundResult.playerId === selfId || !selfId ? (
              <button
                onClick={async () => {
                  sfx.click();
                  try {
                    const res = await api.resolveTurn(gameCode!, selfId ?? undefined);
                    if (res.state) syncState(res.state);
                  } catch { /* poll will catch up */ }
                }}
                className="btn-primary"
              >
                Weiter →
              </button>
            ) : (
              <div style={{ textAlign: 'center', color: 'var(--muted)', fontSize: '0.85rem' }}>
                ⏳ Warte, bis {roundResult.playerName} weiterklickt…
              </div>
            )}
          </div>
        )}

        {/* Timeline — Zuschauer sehen die Live-Position des aktiven Spielers.
            Die geteilten Modi kennen kein Jahr, also auch keine Timeline. */}
        {!sharedMode && (
          <div style={isMyTurn ? undefined : { pointerEvents: 'none', opacity: 0.85 }}>
            <Timeline
              minYear={MIN_YEAR}
              maxYear={MAX_YEAR}
              value={isMyTurn ? timelineYear : (liveInput?.year || timelineYear)}
              onChange={setTimelineYear}
              placedCards={placedYears}
              currentDotYear={selectedCard ? (isMyTurn ? timelineYear : (liveInput?.year || timelineYear)) : undefined}
            />
          </div>
        )}

        {/* Eingaben + Audio */}
        <div className="fade-up" style={{ animationDelay: '0.14s', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 10 }}>
          {currentCard && phase === 'guessing' && (
          <div className="fade-up" style={{ animationDelay: '0.14s', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 10 }}>
            {speakMode ? (
              <div style={{
                padding: '13px 16px', borderRadius: 14, textAlign: 'center',
                background: 'rgba(255,214,10,0.06)', border: '1px dashed rgba(255,214,10,0.35)',
                color: 'var(--gold)', fontSize: '0.85rem', fontWeight: 600,
              }}>
                {isMyTurn
                  ? '🗣️ Sag Interpret & Titel laut an — die anderen bewerten danach!'
                  : `👂 ${activePlayerName} sagt die Antwort laut an — gleich bewertest du sie!`}
              </div>
            ) : (
            <div
              className="grid-2"
            >
              <InputGroup label="Interpret / Band">
                <input
                  className="text-input"
                  type="text"
                  placeholder={isMyTurn ? 'z.B. Queen, Beyoncé…' : `${activePlayerName} tippt…`}
                  value={isMyTurn ? artistInput : (liveInput?.artist ?? '')}
                  onChange={(e) => setArtistInput(e.target.value)}
                  readOnly={!isMyTurn}
                  style={isMyTurn ? undefined : { opacity: 0.7, cursor: 'default' }}
                />
              </InputGroup>
              <InputGroup label="Songtitel">
                <input
                  className="text-input"
                  type="text"
                  placeholder={isMyTurn ? 'z.B. Bohemian Rhapsody…' : `${activePlayerName} tippt…`}
                  value={isMyTurn ? titleInput : (liveInput?.title ?? '')}
                  onChange={(e) => setTitleInput(e.target.value)}
                  readOnly={!isMyTurn}
                  style={isMyTurn ? undefined : { opacity: 0.7, cursor: 'default' }}
                />
              </InputGroup>
            </div>
            )}

            <AudioPlayer
              previewUrl={currentCard.previewUrl}
              songTitle={undefined}
              artistName={undefined}
              isController={isMyTurn}
              remotePlayback={isMyTurn ? null : playback}
              onTransport={
                isMyTurn && selfId && gameCode
                  ? (playing, positionSec) =>
                      api.sendPlayback(gameCode, { playerId: selfId, playing, positionSec }).catch(() => {})
                  : undefined
              }
            />

            {isMyTurn ? (
              <button
                onClick={handleSubmit}
                disabled={isLoading}
                className="btn-primary"
              >
                {isLoading ? (
                  <>
                    <span className="spinner" />
                    Wird geladen…
                  </>
                ) : speakMode ? (
                  'Auflösen — die anderen bewerten 🗣️'
                ) : (
                  'Antwort bestätigen ✓'
                )}
              </button>
            ) : (
              <div style={{
                textAlign: 'center', padding: '14px', borderRadius: 14,
                background: 'rgba(244,241,255,0.03)', border: '1px solid var(--line)',
                color: 'var(--muted)', fontSize: '0.85rem',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10,
              }}>
                <span className="eq"><span /><span /><span /><span /></span>
                {activePlayerName} rät gerade…
              </div>
            )}
          </div>
        )}

        {/* Karte-ziehen-Button (nur wenn keine Karte aktiv ist und das Spiel läuft) */}
        {!currentCard && phase !== 'round_result' && phase !== 'buzzer' && phase !== 'snippet' && phase !== 'listener' && phase !== 'reveal_vote' && phase !== 'finished' && round <= totalRounds && (isMyTurn ? (
          <button
            onClick={handleDrawCard}
            disabled={isLoading}
            className="btn-primary pink"
            style={{ padding: '20px 24px' }}
          >
            {isLoading ? (
              <>
                <span className="spinner on-dark" />
                Wird geladen…
              </>
            ) : (
              '🃏 Karte ziehen'
            )}
          </button>
        ) : (
          <div style={{
            textAlign: 'center', padding: '16px', borderRadius: 16,
            background: 'rgba(244,241,255,0.03)', border: '1px solid var(--line)',
            color: 'var(--muted)', fontSize: '0.9rem',
          }}>
            🃏 Warte darauf, dass {activePlayerName} eine Karte zieht…
          </div>
        ))}
        </div>

        {/* Error banner */}
        {error && (
          <div className="error-banner">
            ⚠️ {error}
          </div>
        )}

        {/* Scoreboard */}
        <Scoreboard players={players} currentRound={round} totalRounds={totalRounds} />
      </div>
    </div>
  );
}

/** Song-Auflösung als "Album-Karte": Cover (falls vorhanden) + grosse Typo. */
function SongRevealCard({ song }: { song: Song }) {
  return (
    <div
      className="panel-inset"
      style={{
        padding: 14,
        textAlign: 'center',
        display: 'grid',
        gap: 6,
        justifyItems: 'center',
      }}
    >
      {song.coverUrl ? (
        <img
          src={song.coverUrl}
          alt=""
          style={{
            width: 84, height: 84, borderRadius: 12, objectFit: 'cover',
            border: '1px solid var(--line-strong)',
            boxShadow: '0 10px 26px rgba(0,0,0,0.5)',
            transform: 'rotate(-2deg)',
          }}
        />
      ) : (
        <div style={{ fontSize: 34 }}>{song.emoji}</div>
      )}
      <div
        className="display"
        style={{ fontSize: 'clamp(1.05rem, 4vw, 1.35rem)', lineHeight: 1.15 }}
      >
        <span style={{ color: 'var(--lime)' }}>{song.artist}</span>
        <span className="serif-note" style={{ color: 'var(--dim)', textTransform: 'none', margin: '0 6px' }}>—</span>
        <span style={{ color: 'var(--pink)' }}>{song.title}</span>
      </div>
      <div style={{ fontFamily: 'var(--font-mono)', color: 'var(--muted)', fontSize: '0.78rem' }}>
        {song.yearUnknown ? 'Jahr unbekannt' : song.year}
      </div>
    </div>
  );
}

function TimerBar({ secondsLeft, totalSec, label }: { secondsLeft: number; totalSec: number; label: string }) {
  const fraction = totalSec > 0 ? Math.max(0, Math.min(1, secondsLeft / totalSec)) : 0;
  const urgent = secondsLeft <= 10;
  const color = urgent ? 'var(--red)' : secondsLeft <= totalSec / 2 ? 'var(--gold)' : 'var(--lime)';
  return (
    <div style={{ marginTop: 10 }} className={urgent ? 'timer-urgent' : undefined}>
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4,
      }}>
        <span className="mono-label">⏱ {label}</span>
        <span className="display" style={{
          fontSize: '1.3rem', lineHeight: 1, color, fontVariantNumeric: 'tabular-nums',
        }}>
          {secondsLeft}s
        </span>
      </div>
      <div style={{ height: 6, borderRadius: 3, background: 'rgba(244,241,255,0.08)', overflow: 'hidden' }}>
        <div style={{
          height: '100%', borderRadius: 3,
          width: `${fraction * 100}%`,
          background: color,
          boxShadow: `0 0 10px ${color}`,
          transition: 'width 0.25s linear, background 0.3s',
        }} />
      </div>
    </div>
  );
}

function VoteToggle({ label, value, onChange }: {
  label: string; value: boolean | null; onChange: (ok: boolean) => void;
}) {
  return (
    <div className="panel-inset" style={{ display: 'grid', gap: 6, padding: '10px 12px' }}>
      <span className="mono-label" style={{ textAlign: 'center' }}>{label}</span>
      <div style={{ display: 'flex', gap: 6, justifyContent: 'center' }}>
        <button
          onClick={() => onChange(true)}
          style={{
            flex: 1, padding: '9px 0', borderRadius: 10, cursor: 'pointer',
            border: value === true ? '2px solid var(--green)' : '1px solid var(--line-strong)',
            background: value === true ? 'rgba(30,215,96,0.15)' : 'transparent',
            color: value === true ? 'var(--green)' : 'var(--muted)', fontWeight: 700, fontSize: '0.85rem',
            transition: 'all 0.15s',
          }}
        >
          ✓ Richtig
        </button>
        <button
          onClick={() => onChange(false)}
          style={{
            flex: 1, padding: '9px 0', borderRadius: 10, cursor: 'pointer',
            border: value === false ? '2px solid var(--red)' : '1px solid var(--line-strong)',
            background: value === false ? 'rgba(255,84,112,0.12)' : 'transparent',
            color: value === false ? 'var(--red)' : 'var(--muted)', fontWeight: 700, fontSize: '0.85rem',
            transition: 'all 0.15s',
          }}
        >
          ✗ Falsch
        </button>
      </div>
    </div>
  );
}

function RevealCheck({ label, ok }: { label: string; ok: boolean }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 6,
        padding: '8px 12px',
        borderRadius: 10,
        background: ok ? 'rgba(30,215,96,0.08)' : 'rgba(255,84,112,0.06)',
        border: ok ? '1px solid rgba(30,215,96,0.25)' : '1px solid rgba(255,84,112,0.18)',
      }}
    >
      <span style={{ color: 'var(--muted)', fontSize: '0.78rem', fontWeight: 500 }}>{label}</span>
      <span style={{ fontSize: '0.95rem' }}>{ok ? '✅' : '❌'}</span>
    </div>
  );
}

function InputGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
      <label className="mono-label">{label}</label>
      {children}
    </div>
  );
}

/**
 * Determine which "bucket" a year falls into relative to sorted existing years.
 * Returns the insertion index: 0 if before first, 1 between first and second, etc.
 */
function getBucket(year: number, sortedYears: number[]): number {
  for (let i = 0; i < sortedYears.length; i++) {
    if (year < sortedYears[i]) return i;
  }
  return sortedYears.length;
}
