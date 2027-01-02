import { useState, useEffect, useRef, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { sfx } from '../services/sfx';
import {
  api,
  saveLobbySession,
  getLobbySession,
  clearLobbySession,
  saveHistoryCache,
  clearHistoryCache,
  getHistoryCache,
  getHistoryCacheVersion,
  getHistoryCacheSource,
  getLobbyPrefs,
  saveLobbyPrefs,
} from '../services/api-client';
import type { CategoryInfo, CategoryAvailability, LobbyPrefs, GameMode, PlaylistSummary } from '../services/api-client';
import PlaylistPicker from '../components/PlaylistPicker';
import {
  beginSpotifyAuth,
  exchangeCodeForToken,
  getPendingAuth,
  clearPendingAuth,
  clientIdsFromConfig,
  nextClientId,
  getPreferredClientId,
  setPreferredClientId,
  HISTORY_VERSION,
} from '../services/spotify-auth';
import { readSpotifyExport } from '../services/spotify-export';

/** Period of "Eure Top-Songs": "recent", "all" or a year */
function periodLabel(id: string): string {
  if (id === 'recent') return 'Letzte 12 Monate';
  return id === 'all' ? 'Alles' : id;
}

type LobbyPhase = 'form' | 'lobby';
type HistoryStatus = 'idle' | 'syncing' | 'done' | 'error';

const DEFAULT_CATEGORY = 'random_hits';

// Akzentfarbe pro Kategorie-Kachel — gibt jeder Kachel ihren eigenen Charakter
const CATEGORY_ACCENTS = ['var(--lime)', 'var(--pink)', 'var(--cyan)', 'var(--orange)'];

const GAME_MODE_INFO: Array<{ mode: GameMode; emoji: string; label: string; short: string; rules: string; accent: string }> = [
  {
    mode: 'timeline',
    emoji: '📅',
    label: 'Timeline',
    short: 'Zug um Zug, mit Jahr',
    rules: 'Wer am Zug ist, rät Interpret, Titel und Jahr und legt den Song in seine Timeline. Bis zu 4 Punkte pro Karte.',
    accent: 'var(--lime)',
  },
  {
    mode: 'buzzer',
    emoji: '🔔',
    label: 'Buzzer',
    short: 'Wer zuerst buzzert',
    rules: 'Alle hören mit. Wer zuerst buzzert, nennt Interpret UND Titel — nur beides zusammen gibt 1 Punkt. Daneben? Dann dürfen die anderen buzzern.',
    accent: 'var(--pink)',
  },
  {
    mode: 'snippet',
    emoji: '⏱️',
    label: 'Snippet',
    short: '0,1 s bis 15 s',
    rules: 'Alle raten gleichzeitig, erst nach 0,1 s, dann 0,5 · 2 · 8 · 15 s. Interpret und Titel zählen einzeln: je kürzer der Ausschnitt beim Treffer, desto mehr Punkte, je 5 · 4 · 3 · 2 · 1.',
    accent: 'var(--cyan)',
  },
  {
    mode: 'listener',
    emoji: '🕵️',
    label: 'Wessen Song?',
    short: 'Wer hört ihn am meisten',
    rules: 'Ein Song aus euren Spotify-Verläufen läuft. Alle tippen, wer aus der Lobby ihn am meisten hört (oder als Einziger). Richtig getippt: 1 Punkt. Die Kategorie spielt hier keine Rolle; mindestens zwei müssen Spotify verbunden haben.',
    accent: 'var(--orange)',
  },
];

export default function LobbyScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const [gameCode, setGameCode] = useState('');
  const [playerName, setPlayerName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'create' | 'join'>('create');
  const [phase, setPhase] = useState<LobbyPhase>('form');

  // Lobby state (after creation or join)
  const [lobbyCode, setLobbyCode] = useState('');
  const [lobbyToken, setLobbyToken] = useState('');
  const [playerId, setPlayerId] = useState('');
  const [isHost, setIsHost] = useState(false);
  const [hostId, setHostId] = useState('');
  // Lobby the cached history was last imported into (one auto-import per lobby)
  const historyImportedRef = useRef<string | null>(null);
  const [lobbyPlayers, setLobbyPlayers] = useState<Array<{ id: string; name: string; avatar: string }>>([]);

  // Kleiner Pop-Sound, wenn jemand Neues die Lobby betritt
  const prevPlayerCountRef = useRef(0);
  useEffect(() => {
    if (lobbyPlayers.length > prevPlayerCountRef.current && prevPlayerCountRef.current > 0) {
      sfx.join();
    }
    prevPlayerCountRef.current = lobbyPlayers.length;
  }, [lobbyPlayers.length]);
  const [lobbySettings, setLobbySettings] = useState<{
    totalRounds: number;
    maxPoints: number;
    yearRange: { min: number; max: number };
    gameMode: GameMode;
    guessMode: 'type' | 'speak';
    answerTimeSec: number;
  } | null>(null);
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Categories + Spotify history state
  const [categories, setCategories] = useState<CategoryInfo[]>([]);
  const [spotifyClientIds, setSpotifyClientIds] = useState<string[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>(DEFAULT_CATEGORY);
  const [categoryAvailability, setCategoryAvailability] = useState<Record<string, CategoryAvailability>>({});
  const [modeAvailability, setModeAvailability] = useState<Partial<Record<GameMode, CategoryAvailability>>>({});
  // Periods for "Eure Top-Songs"; empty unless everyone uploaded an export
  const [topPeriods, setTopPeriods] = useState<string[]>([]);
  const [topPeriod, setTopPeriod] = useState('recent');
  const [playersWithHistory, setPlayersWithHistory] = useState<string[]>([]);
  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([]);
  // The running poll, so a change can show without waiting for the next tick
  const syncLobbyRef = useRef<() => Promise<void>>(async () => {});
  const [historyStatus, setHistoryStatus] = useState<HistoryStatus>('idle');
  // The auto-imported cache predates the richer history sync
  const [historyOutdated, setHistoryOutdated] = useState(false);
  // Result line of the last data-export upload ("1000 Songs aus …")
  const [uploadInfo, setUploadInfo] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  // Cleanup polling on unmount
  useEffect(() => {
    return () => {
      if (pollingRef.current) clearInterval(pollingRef.current);
    };
  }, []);

  // Back to the start form, e.g. after being kicked
  const resetToForm = useCallback(() => {
    if (pollingRef.current) clearInterval(pollingRef.current);
    clearLobbySession();
    historyImportedRef.current = null;
    setHistoryStatus('idle');
    setUploadInfo(null);
    setPhase('form');
    setLobbyCode('');
    setLobbyPlayers([]);
  }, []);

  // Poll lobby players + category state
  const startPolling = useCallback((code: string, selfId: string) => {
    if (pollingRef.current) clearInterval(pollingRef.current);
    const syncLobby = async () => {
      try {
        const lobby = await api.getLobby(code);
        if (!lobby.players.some((p) => p.id === selfId)) {
          resetToForm();
          setError('Der Host hat dich aus der Lobby entfernt.');
          return;
        }
        // The host role moves on when the host leaves
        setIsHost(lobby.hostId === selfId);
        setHostId(lobby.hostId);
        setLobbyPlayers(lobby.players);
        setLobbySettings({
          totalRounds: lobby.settings.totalRounds,
          maxPoints: lobby.settings.maxPoints,
          yearRange: lobby.settings.yearRange,
          guessMode: lobby.settings.guessMode ?? 'type',
          answerTimeSec: lobby.settings.answerTimeSec ?? 0,
          gameMode: lobby.settings.gameMode ?? 'timeline',
        });
        setSelectedCategory(lobby.category ?? DEFAULT_CATEGORY);
        setCategoryAvailability(lobby.categoryAvailability ?? {});
        setModeAvailability(lobby.modeAvailability ?? {});
        setTopPeriods(lobby.topPeriods ?? []);
        setTopPeriod(lobby.topPeriod ?? 'recent');
        setPlayersWithHistory(lobby.playersWithHistory ?? []);
        // Same list, same array: the picker only reacts to real changes
        const next = lobby.playlists ?? [];
        setPlaylists((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        // If host started the game, auto-navigate
        if (lobby.state === 'starting' || lobby.state === 'in_game') {
          if (pollingRef.current) clearInterval(pollingRef.current);
          navigate(`/game/${code}`);
        }
      } catch {
        // Lobby might be gone
      }
    };
    // Sofort einmal laden — sonst sind die Regler in den ersten 2 Sekunden
    // stumm (lobbySettings ist bis zum ersten Poll-Tick null).
    syncLobbyRef.current = syncLobby;
    void syncLobby();
    pollingRef.current = setInterval(syncLobby, 2000);
  }, [navigate, resetToForm]);

  // Load category definitions + Spotify client ID once we're in a lobby
  useEffect(() => {
    if (phase !== 'lobby') return;
    api.getCategories(true).then((r) => setCategories(r.categories)).catch(() => {});
    api.getConfig().then((r) => setSpotifyClientIds(clientIdsFromConfig(r))).catch(() => {});
  }, [phase]);

  // Persist the lobby session (survives reloads and the OAuth redirect)
  useEffect(() => {
    if (phase === 'lobby' && lobbyCode && playerId) {
      saveLobbySession({ code: lobbyCode, playerId, isHost, token: lobbyToken });
    }
  }, [phase, lobbyCode, playerId, isHost, lobbyToken]);

  // Back into the saved lobby: after "Nochmal spielen", a reload, the back
  // button or reopening the app. Only when the lobby still exists and still
  // has us — otherwise the stale session is dropped and the form shows.
  useEffect(() => {
    const notice = (location.state as { notice?: string } | null)?.notice;
    if (notice) setError(notice);
    const params = new URLSearchParams(window.location.search);
    if (params.has('code') || params.has('error')) return; // OAuth callback wins
    const session = getLobbySession();
    if (!session) return;
    // An invite link to another lobby wins over the old session
    const joinCode = params.get('join');
    if (joinCode && joinCode.toUpperCase() !== session.code) return;
    let cancelled = false;
    api.getLobby(session.code)
      .then(async (lobby) => {
        // The lobby still reads "in game" after a finished match; reopen is
        // a no-op server-side unless that match is really over, so a running
        // match is never interrupted — the poll below then joins it.
        if (lobby.state !== 'waiting') await api.reopenLobby(session.code).catch(() => {});
        if (cancelled) return;
        if (!lobby.players.some((p) => p.id === session.playerId)) {
          clearLobbySession();
          return;
        }
        setLobbyCode(session.code);
        setPlayerId(session.playerId);
        setIsHost(lobby.hostId === session.playerId);
        setLobbyToken(session.token ?? '');
        setPhase('lobby');
        // A running match is joined right away by the poll
        startPolling(session.code, session.playerId);
      })
      .catch(() => {
        // Lobby gone (404) — a network hiccup keeps the session for next time
        if (!cancelled && navigator.onLine) clearLobbySession();
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-import a cached Spotify history into this lobby: once connected,
  // players shouldn't have to redo the OAuth dance for every new lobby.
  useEffect(() => {
    if (phase !== 'lobby' || !lobbyCode || !playerId) return;
    if (historyStatus !== 'idle') return;
    if (playersWithHistory.includes(playerId)) return;
    if (historyImportedRef.current === lobbyCode) return;

    const cached = getHistoryCache();
    if (!cached) return;

    historyImportedRef.current = lobbyCode;
    setHistoryStatus('syncing');
    api.importCachedHistory({ playerId, lobbyCode, tracks: cached })
      .then(() => {
        setHistoryStatus('done');
        // An uploaded export is richer than any sync, never "outdated"
        setHistoryOutdated(getHistoryCacheSource() === 'spotify' && getHistoryCacheVersion() < HISTORY_VERSION);
        setPlayersWithHistory((prev) => [...new Set([...prev, playerId])]);
      })
      .catch(() => setHistoryStatus('idle'));
  }, [phase, lobbyCode, playerId, historyStatus, playersWithHistory]);

  // ?join=CODE deep link: preselect join mode with the code filled in
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const joinCode = params.get('join');
    if (joinCode && /^[A-Z0-9]{4,5}$/i.test(joinCode)) {
      setMode('join');
      setGameCode(joinCode.toUpperCase());
      window.history.replaceState({}, '', window.location.pathname);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─── Spotify OAuth callback: restore the lobby session and sync history ───
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const authCode = params.get('code');
    const authError = params.get('error');
    if (!authCode && !authError) return;

    const pending = getPendingAuth();
    // Strip the OAuth params from the URL either way
    window.history.replaceState({}, '', window.location.pathname);
    if (!pending) return;

    // Restore the lobby session we had before the redirect
    setLobbyCode(pending.lobbyCode);
    setPlayerId(pending.playerId);
    setIsHost(pending.isHost);
    setLobbyToken(pending.token);
    setPhase('lobby');
    startPolling(pending.lobbyCode, pending.playerId);

    if (authError || !authCode) {
      clearPendingAuth();
      setHistoryStatus('error');
      setError('Spotify-Verbindung abgebrochen.');
      return;
    }

    (async () => {
      setHistoryStatus('syncing');
      // Set when we redirect to the next Spotify app: its pending state must
      // survive, so the `finally` below must not clear it.
      let retrying = false;
      try {
        const ids = clientIdsFromConfig(await api.getConfig());
        const clientId = pending.clientId ?? ids[0];
        if (!clientId) throw new Error('Spotify ist nicht konfiguriert');
        const accessToken = await exchangeCodeForToken(clientId, authCode);
        if (!accessToken) throw new Error('Token-Austausch fehlgeschlagen');
        let result;
        try {
          result = await api.syncSpotifyHistory({
            playerId: pending.playerId,
            accessToken,
            lobbyCode: pending.lobbyCode,
          });
        } catch (err) {
          if ((err as { code?: string }).code !== 'SPOTIFY_NOT_REGISTERED') throw err;
          // Not on this app's allowlist: try the next one
          const tried = [...(pending.triedClientIds ?? []), clientId];
          if (getPreferredClientId() === clientId) setPreferredClientId(null);
          const next = nextClientId(ids, tried, getPreferredClientId());
          if (!next) {
            throw new Error('Dein Spotify-Konto ist für dieses Spiel nicht freigeschaltet. Frag den Host oder lade deinen Spotify-Datenexport hoch.');
          }
          retrying = true;
          await beginSpotifyAuth(next, { ...pending, triedClientIds: tried });
          return;
        }
        setPreferredClientId(clientId);
        // Cache locally so future lobbies can import without re-auth
        if (result.trackList?.length) saveHistoryCache(result.trackList, HISTORY_VERSION, 'spotify');
        setHistoryStatus('done');
        setHistoryOutdated(false);
        setPlayersWithHistory((prev) => [...new Set([...prev, pending.playerId])]);
        console.log(`[Spotify] ${result.tracks} Songs synchronisiert`);
      } catch (err) {
        setHistoryStatus('error');
        setError(err instanceof Error ? err.message : 'Spotify-Sync fehlgeschlagen');
      } finally {
        if (!retrying) clearPendingAuth();
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleConnectSpotify = useCallback(async () => {
    const clientId = nextClientId(spotifyClientIds, [], getPreferredClientId());
    if (!clientId) {
      setError('Spotify ist nicht konfiguriert (SPOTIFY_CLIENT_ID fehlt im Backend).');
      return;
    }
    await beginSpotifyAuth(clientId, {
      lobbyCode,
      playerId,
      isHost,
      token: lobbyToken,
    });
  }, [spotifyClientIds, lobbyCode, playerId, isHost, lobbyToken]);

  /**
   * The player uploads their Spotify data export. It is evaluated here in
   * the browser; only the most played songs go to the lobby, and they are
   * cached like a sync so the next lobby imports them automatically.
   */
  const handleUploadExport = useCallback(async (files: File[]) => {
    if (files.length === 0 || !lobbyCode || !playerId) return;
    setUploading(true);
    setError(null);
    try {
      const summary = await readSpotifyExport(files);
      await api.importCachedHistory({ playerId, lobbyCode, tracks: summary.tracks });
      saveHistoryCache(summary.tracks, HISTORY_VERSION, 'upload');
      historyImportedRef.current = lobbyCode;
      setHistoryStatus('done');
      setHistoryOutdated(false);
      setPlayersWithHistory((prev) => [...new Set([...prev, playerId])]);
      setUploadInfo(
        `✓ ${summary.tracks.length} Songs aus ${summary.plays.toLocaleString('de-CH')} Wiedergaben übernommen`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Spotify-Daten konnten nicht gelesen werden.');
    } finally {
      setUploading(false);
      if (uploadInputRef.current) uploadInputRef.current.value = '';
    }
  }, [lobbyCode, playerId]);

  /** Take the own history (sync or upload) out of the lobby and this browser. */
  const handleRemoveHistory = useCallback(async () => {
    if (!window.confirm('Deinen Hörverlauf aus dem Spiel und aus diesem Browser entfernen?')) return;
    setError(null);
    try {
      await api.removeHistory({ playerId, lobbyCode });
      // Only now: if the request failed, nothing has been removed
      clearHistoryCache();
      setHistoryStatus('idle');
      setHistoryOutdated(false);
      setUploadInfo(null);
      setPlayersWithHistory((prev) => prev.filter((id) => id !== playerId));
    } catch {
      setError('Hörverlauf konnte nicht entfernt werden.');
    }
  }, [playerId, lobbyCode]);

  const handleKick = useCallback(async (target: { id: string; name: string }) => {
    if (!isHost) return;
    if (!window.confirm(`${target.name} aus der Lobby entfernen?`)) return;
    setError(null);
    try {
      await api.kickPlayer(lobbyCode, { hostId: playerId, token: lobbyToken, playerId: target.id });
      setLobbyPlayers((prev) => prev.filter((p) => p.id !== target.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Spieler konnte nicht entfernt werden.');
    }
  }, [isHost, lobbyCode, playerId, lobbyToken]);

  const handleSelectCategory = useCallback(async (name: string) => {
    if (!isHost) return;
    setSelectedCategory(name); // optimistic
    try {
      await api.setCategory(lobbyCode, name);
    } catch {
      setError('Kategorie konnte nicht gesetzt werden.');
    }
  }, [isHost, lobbyCode]);

  // For "join" mode: poll lobby info when code is entered
  const [lobbyInfo, setLobbyInfo] = useState<{
    totalRounds: number;
    maxPoints: number;
    yearRange: number;
    playerCount: number;
  } | null>(null);

  useEffect(() => {
    if (mode !== 'join' || gameCode.length < 4 || phase !== 'form') return;
    const timer = setTimeout(async () => {
      try {
        const lobby = await api.getLobby(gameCode.toUpperCase());
        setLobbyInfo({
          totalRounds: lobby.settings.totalRounds,
          maxPoints: lobby.settings.maxPoints,
          yearRange: lobby.settings.yearRange.max - lobby.settings.yearRange.min,
          playerCount: lobby.players.length,
        });
        setError(null);
      } catch {
        setLobbyInfo(null);
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [mode, gameCode, phase]);

  const handleCreateGame = async () => {
    setLoading(true);
    setError(null);
    try {
      // Last-used settings from this browser pre-fill the new lobby
      const prefs = getLobbyPrefs();
      const result = await api.createLobby({
        hostName: playerName || 'Host',
        hostAvatar: '🎵',
        settings: {
          maxPlayers: 4,
          totalRounds: prefs.totalRounds,
          maxPoints: 4,
          timelineOnlyScoring: false,
          yearRange: { min: 1960, max: 2024 },
          guessMode: prefs.guessMode,
          answerTimeSec: prefs.answerTimeSec,
          gameMode: prefs.gameMode,
        },
      });
      setLobbyCode(result.code);
      setLobbyToken(result.token);
      setPlayerId(result.hostId);
      setIsHost(true);
      setPhase('lobby');
      startPolling(result.code, result.hostId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backend nicht erreichbar. Starte mit `npm run dev` im workers/ Ordner.');
    } finally {
      setLoading(false);
    }
  };

  const handleJoinGame = async () => {
    if (!gameCode.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const result = await api.joinLobby(gameCode.toUpperCase(), {
        playerName: playerName || 'Player',
        playerAvatar: '🎤',
      });
      setLobbyCode(gameCode.toUpperCase());
      setLobbyToken(result.token);
      setPlayerId(result.playerId);
      setIsHost(false);
      setPhase('lobby');
      startPolling(gameCode.toUpperCase(), result.playerId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Game nicht gefunden');
    } finally {
      setLoading(false);
    }
  };

  const handleStartGame = async () => {
    setLoading(true);
    setError(null);
    try {
      // Start game on backend
      await api.startGame(lobbyCode);
      // Navigate to game screen — GameScreen will call startMatch + drawCard
      navigate(`/game/${lobbyCode}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Spiel konnte nicht gestartet werden.');
    } finally {
      setLoading(false);
    }
  };

  const handleLeaveLobby = () => {
    if (playerId && lobbyCode) {
      api.leaveLobby(lobbyCode, playerId).catch(() => {});
    }
    resetToForm();
  };

  const inviteLink = `${window.location.origin}/?join=${lobbyCode}`;
  const [linkCopied, setLinkCopied] = useState(false);

  const handleShareLink = async () => {
    try {
      if (navigator.share) {
        await navigator.share({
          title: 'Beat Timeline',
          text: `Spiel mit bei Beat Timeline! Game-Code: ${lobbyCode}`,
          url: inviteLink,
        });
        return;
      }
    } catch {
      // user cancelled the share sheet — fall through to clipboard
    }
    try {
      await navigator.clipboard.writeText(inviteLink);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    } catch {
      setError('Link konnte nicht kopiert werden.');
    }
  };

  /**
   * Host changes a rule: optimistic UI, push to the lobby, and remember it
   * in this browser so the next created lobby starts with the same rules.
   */
  const handleChangeSetting = async (patch: Partial<LobbyPrefs>) => {
    if (!isHost || !lobbySettings) return;
    const next = { ...lobbySettings, ...patch };
    setLobbySettings(next); // optimistic
    const prefs: LobbyPrefs = {
      totalRounds: next.totalRounds,
      gameMode: next.gameMode,
      guessMode: next.guessMode,
      answerTimeSec: next.answerTimeSec,
    };
    saveLobbyPrefs(prefs);
    try {
      await api.updateSettings(lobbyCode, prefs);
    } catch {
      setError('Einstellung konnte nicht gespeichert werden.');
    }
  };

  /** Not remembered for the next lobby: that one starts with the last 12 months again. */
  const handleChangeTopPeriod = async (period: string) => {
    if (!isHost || period === topPeriod) return;
    const previous = topPeriod;
    setTopPeriod(period); // optimistic
    try {
      await api.updateSettings(lobbyCode, { topPeriod: period });
    } catch {
      setTopPeriod(previous);
      setError('Zeitraum konnte nicht gespeichert werden.');
    }
  };

  const handleChangeRounds = (delta: number) => {
    if (!lobbySettings) return;
    const next = Math.max(3, Math.min(10, lobbySettings.totalRounds + delta));
    if (next !== lobbySettings.totalRounds) handleChangeSetting({ totalRounds: next });
  };

  const displayInfo = mode === 'join' && lobbyInfo && phase === 'form'
    ? lobbyInfo
    : lobbySettings
      ? {
          totalRounds: lobbySettings.totalRounds,
          maxPoints: lobbySettings.maxPoints,
          yearRange: lobbySettings.yearRange.max - lobbySettings.yearRange.min,
          playerCount: lobbyPlayers.length,
        }
      : { totalRounds: 5, maxPoints: 4, yearRange: 64, playerCount: 0 };

  const isTimeline = (lobbySettings?.gameMode ?? 'timeline') === 'timeline';

  const usesPlaylists = selectedCategory === 'playlists' && lobbySettings?.gameMode !== 'listener';
  const tooFewSongs = usesPlaylists && categoryAvailability.playlists?.eligible === false;
  const distinctYears = categoryAvailability[selectedCategory]?.distinctYears;
  const fewYears = isTimeline && distinctYears !== undefined
    && distinctYears < (lobbySettings?.totalRounds ?? 5) * lobbyPlayers.length;

  // ─── Lobby Waiting Room ───
  // Mobil: eine gestapelte Flex-Spalte (unverändert). Ab Desktop-Breite
  // wird daraus ein zweispaltiges Dashboard — die .lobby-cols/.lobby-col-
  // Wrapper sind mobil per display:contents unsichtbar (siehe global.css),
  // sodass sich am Mobile-Layout nichts ändert.
  if (phase === 'lobby') {
    return (
      <div className="lobby-page">
        <Ticker text={`GAME ${lobbyCode} · WARTERAUM · CREW SAMMELN ·`} />

        <div className="lobby-room">

        {/* Kopf */}
        <div className="fade-up lobby-head" style={{ textAlign: 'center', marginTop: 6 }}>
          <h1 className="heading-xl" style={{ position: 'relative', display: 'inline-block' }}>
            <span className="outline-text">Warte</span>
            <span style={{ color: 'var(--lime)' }}>raum</span>
            <span
              className="sticker pink tilt-r"
              style={{ position: 'absolute', top: -12, right: -28 }}
            >
              {lobbyPlayers.length === 1 ? '1 Spieler' : `${lobbyPlayers.length} Spieler`}
            </span>
          </h1>
          <p className="serif-note" style={{ color: 'var(--muted)', fontSize: '1.05rem', marginTop: 6 }}>
            gleich geht's los …
          </p>
        </div>

        <div className="lobby-cols">
        <div className="lobby-col lobby-col-left">

        {/* Game-Code-Ticket */}
        <div className="pop-in panel lobby-section lobby-code" style={{
          textAlign: 'center',
          padding: '22px 30px',
          overflow: 'hidden',
        }}>
          <div
            aria-hidden
            style={{
              position: 'absolute', inset: 0, pointerEvents: 'none', opacity: 0.5,
              background: 'radial-gradient(ellipse 90% 70% at 50% -20%, rgba(214,245,69,0.12), transparent)',
            }}
          />
          <div className="mono-label" style={{ marginBottom: 12 }}>Game-Code</div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
            {lobbyCode.split('').map((ch, i) => (
              <span
                key={i}
                className="display pop-in"
                style={{
                  width: 'clamp(44px, 13vw, 58px)',
                  height: 'clamp(56px, 16vw, 72px)',
                  display: 'grid',
                  placeItems: 'center',
                  fontSize: 'clamp(1.6rem, 7vw, 2.3rem)',
                  borderRadius: 12,
                  background: 'rgba(244,241,255,0.05)',
                  border: '1px solid var(--line-strong)',
                  color: i % 2 === 0 ? 'var(--lime)' : 'var(--pink)',
                  animationDelay: `${i * 0.07}s`,
                }}
              >
                {ch}
              </span>
            ))}
          </div>
          <div style={{ color: 'var(--dim)', fontSize: '0.78rem', marginTop: 12 }}>
            Teile diesen Code mit deiner Crew
          </div>
          <button onClick={handleShareLink} className="btn-ghost" style={{ margin: '12px auto 0', fontSize: '0.8rem', padding: '9px 16px' }}>
            {linkCopied ? '✓ Link kopiert!' : '🔗 Einladungslink teilen'}
          </button>
        </div>

        {/* Line-up (Spieler) */}
        <section className="fade-up lobby-section lobby-lineup" style={{ animationDelay: '0.1s' }}>
          <SectionHeading index="01" title="Line-up" />
          <div className="panel" style={{ padding: '12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
            {lobbyPlayers.length === 0 ? (
              <div style={{ color: 'var(--muted)', fontSize: '0.9rem', textAlign: 'center', padding: '10px 0' }}>
                <span className="eq paused" style={{ marginRight: 8, verticalAlign: 'middle' }}>
                  <span /><span /><span /><span />
                </span>
                Warte auf Spieler…
              </div>
            ) : (
              lobbyPlayers.map((p) => {
                const isSelf = p.id === playerId;
                const hasHistory = playersWithHistory.includes(p.id) || (isSelf && historyStatus === 'done');
                return (
                  <div key={p.id} style={{
                    display: 'flex', alignItems: 'center', gap: 10,
                    padding: '9px 12px', borderRadius: 12,
                    background: isSelf ? 'rgba(214,245,69,0.06)' : 'transparent',
                    border: isSelf ? '1px solid rgba(214,245,69,0.2)' : '1px solid transparent',
                  }}>
                    <span style={{
                      width: 34, height: 34, borderRadius: '50%', flexShrink: 0,
                      display: 'grid', placeItems: 'center', fontSize: 17,
                      background: 'rgba(139,92,246,0.18)', border: '1px solid var(--line)',
                    }}>{p.avatar}</span>
                    <span style={{ color: 'var(--ink)', fontWeight: 600, fontSize: '0.92rem' }}>{p.name}</span>
                    {isSelf && <span className="sticker" style={{ fontSize: '0.52rem', padding: '3px 7px' }}>Du</span>}
                    {p.id === hostId && <span title="Host" style={{ fontSize: '0.8rem' }}>👑</span>}
                    <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
                      {hasHistory ? (
                        <>
                          <span title="Spotify verbunden" style={{
                            fontFamily: 'var(--font-mono)', fontSize: '0.66rem', fontWeight: 600,
                            padding: '3px 9px', borderRadius: 999,
                            background: 'rgba(30,215,96,0.14)', color: 'var(--green)',
                            border: '1px solid rgba(30,215,96,0.3)',
                          }}>✓ SPOTIFY</span>
                          {/* Eigene History neu laden — z.B. um nach einem Update
                              mehr Songs (gelikte Songs, alle Zeiträume) zu holen */}
                          {isSelf && historyStatus !== 'syncing' && (
                            <button
                              onClick={handleConnectSpotify}
                              title={historyOutdated
                                ? 'Spotify neu verbinden — lädt deutlich mehr Songs (wichtig für „Alle kennen ihn")'
                                : 'Spotify-History neu laden'}
                              style={{
                                fontFamily: 'var(--font-mono)', fontSize: '0.62rem', fontWeight: 600,
                                padding: '3px 8px', borderRadius: 999, cursor: 'pointer',
                                border: historyOutdated ? 'none' : '1px solid var(--line-strong)',
                                background: historyOutdated ? 'var(--gold)' : 'transparent',
                                color: historyOutdated ? '#0b0a12' : 'var(--muted)',
                              }}
                            >
                              {historyOutdated ? '↻ MEHR SONGS' : '↻'}
                            </button>
                          )}
                          {isSelf && historyStatus !== 'syncing' && !uploading && (
                            <button
                              onClick={handleRemoveHistory}
                              title="Meinen Hörverlauf entfernen"
                              aria-label="Meinen Hörverlauf entfernen"
                              style={{
                                fontSize: '0.68rem', padding: '3px 8px', borderRadius: 999, cursor: 'pointer',
                                border: '1px solid var(--line-strong)', background: 'transparent',
                                color: 'var(--muted)',
                              }}
                            >🗑</button>
                          )}
                        </>
                      ) : isSelf ? (
                        <button
                          onClick={handleConnectSpotify}
                          disabled={historyStatus === 'syncing'}
                          style={{
                            fontFamily: 'var(--font-mono)', fontSize: '0.68rem', fontWeight: 600,
                            padding: '5px 11px', borderRadius: 999,
                            border: 'none', cursor: historyStatus === 'syncing' ? 'default' : 'pointer',
                            background: 'var(--green)', color: '#04160a',
                            opacity: historyStatus === 'syncing' ? 0.6 : 1,
                            transition: 'transform 0.12s',
                          }}
                        >
                          {historyStatus === 'syncing' ? '⏳ SYNC…' : '♫ SPOTIFY VERBINDEN'}
                        </button>
                      ) : (
                        <span title="Noch nicht verbunden" style={{ fontSize: '0.7rem', color: 'var(--dim)' }}>–</span>
                      )}
                      {isHost && !isSelf && (
                        <button
                          onClick={() => handleKick(p)}
                          title={`${p.name} aus der Lobby entfernen`}
                          aria-label={`${p.name} entfernen`}
                          style={{
                            width: 26, height: 26, borderRadius: '50%', flexShrink: 0,
                            display: 'grid', placeItems: 'center', cursor: 'pointer',
                            border: '1px solid var(--line-strong)', background: 'transparent',
                            color: 'var(--muted)', fontSize: '0.8rem', lineHeight: 1,
                          }}
                        >✕</button>
                      )}
                    </span>
                  </div>
                );
              })
            )}
          </div>

          {/* Ganzer Hörverlauf: Spotify-Datenexport hochladen */}
          <div className="panel-inset" style={{ marginTop: 8, padding: '10px 12px', fontSize: '0.74rem', lineHeight: 1.5, color: 'var(--muted)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <span>📦 <strong style={{ color: 'var(--ink)' }}>Ganzer Hörverlauf</strong> statt nur Spotify-Tops</span>
              <button
                onClick={() => uploadInputRef.current?.click()}
                disabled={uploading}
                style={{
                  fontFamily: 'var(--font-mono)', fontSize: '0.66rem', fontWeight: 600,
                  padding: '5px 11px', borderRadius: 999, cursor: uploading ? 'default' : 'pointer',
                  border: '1px solid rgba(30,215,96,0.5)', background: 'rgba(30,215,96,0.1)',
                  color: 'var(--green)', opacity: uploading ? 0.6 : 1,
                }}
              >
                {uploading ? '⏳ WIRD GELESEN…' : '⇪ SPOTIFY-DATEN HOCHLADEN'}
              </button>
              <input
                ref={uploadInputRef}
                type="file"
                accept=".zip,.json,application/zip,application/json"
                multiple
                hidden
                onChange={(e) => handleUploadExport(Array.from(e.target.files ?? []))}
              />
            </div>
            {uploadInfo ? (
              <div style={{ color: 'var(--green)', marginTop: 6 }}>{uploadInfo}</div>
            ) : (
              <div style={{ color: 'var(--dim)', marginTop: 6 }}>
                In Spotify unter Konto → Datenschutz den „erweiterten Streamingverlauf“ anfordern, dann die ZIP
                (oder die Dateien „Streaming_History_Audio_…json“) hier wählen. Ausgewertet wird im Browser;
                in die Lobby kommen nur höchstens 1000 deiner meistgehörten Songs.
              </div>
            )}
          </div>
        </section>
        </div>

        <div className="lobby-col lobby-col-right">

        {/* Spielmodus */}
        <section className="fade-up lobby-section lobby-mode" style={{ animationDelay: '0.12s' }}>
          <SectionHeading index="02" title={isHost ? 'Spielmodus wählen' : 'Spielmodus'} />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
            {GAME_MODE_INFO.map((m) => {
              const selected = (lobbySettings?.gameMode ?? 'timeline') === m.mode;
              return (
                <button
                  key={m.mode}
                  onClick={() => isHost && !selected && handleChangeSetting({ gameMode: m.mode })}
                  disabled={!isHost}
                  aria-pressed={selected}
                  style={{
                    textAlign: 'left', padding: '12px 10px 10px', borderRadius: 14, minWidth: 0,
                    border: selected ? `2px solid ${m.accent}` : '1px solid var(--line)',
                    background: selected
                      ? `linear-gradient(160deg, color-mix(in srgb, ${m.accent} 12%, var(--bg-2)), var(--bg-2))`
                      : 'var(--bg-2)',
                    cursor: isHost && !selected ? 'pointer' : 'default',
                    transition: 'border-color 0.15s, background 0.15s',
                  }}
                >
                  <div style={{ fontSize: 22, marginBottom: 4 }}>{m.emoji}</div>
                  <div
                    className="display"
                    style={{ color: selected ? m.accent : 'var(--ink)', fontSize: '0.74rem', letterSpacing: '0.02em' }}
                  >
                    {m.label}
                  </div>
                  <div style={{ color: 'var(--muted)', fontSize: '0.64rem', marginTop: 3, lineHeight: 1.4 }}>
                    {m.short}
                  </div>
                </button>
              );
            })}
          </div>
          <div className="panel-inset" style={{ marginTop: 8, padding: '9px 12px', color: 'var(--muted)', fontSize: '0.74rem', lineHeight: 1.5 }}>
            {GAME_MODE_INFO.find((m) => m.mode === (lobbySettings?.gameMode ?? 'timeline'))?.rules}
            {(() => {
              const avail = modeAvailability[lobbySettings?.gameMode ?? 'timeline'];
              return avail && !avail.eligible && avail.reason
                ? <div style={{ color: 'var(--orange)', marginTop: 6 }}>⚠ {avail.reason}</div>
                : null;
            })()}
          </div>
        </section>

        {/* Kategorie */}
        <section className="fade-up lobby-section lobby-category" style={{ animationDelay: '0.14s' }}>
          <SectionHeading index="03" title={isHost ? 'Kategorie wählen' : 'Kategorie'} />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            {categories.map((cat, idx) => {
              const avail = categoryAvailability[cat.name];
              const eligible = avail?.eligible ?? !cat.requiresHistory;
              const selected = selectedCategory === cat.name;
              // Playlists are picked first and filled afterwards
              const clickable = isHost && (eligible || cat.name === 'playlists');
              const accent = CATEGORY_ACCENTS[idx % CATEGORY_ACCENTS.length];
              return (
                <button
                  key={cat.name}
                  onClick={() => clickable && handleSelectCategory(cat.name)}
                  disabled={!clickable}
                  title={!eligible ? avail?.reason : cat.description}
                  style={{
                    position: 'relative',
                    textAlign: 'left', padding: '14px 12px 12px', borderRadius: 16,
                    border: selected ? `2px solid ${accent}` : '1px solid var(--line)',
                    background: selected
                      ? `linear-gradient(160deg, color-mix(in srgb, ${accent} 12%, var(--bg-2)), var(--bg-2))`
                      : 'var(--bg-2)',
                    cursor: clickable ? 'pointer' : 'default',
                    opacity: eligible ? 1 : 0.42,
                    transform: selected ? 'rotate(-0.6deg) scale(1.02)' : 'none',
                    transition: 'border-color 0.15s, background 0.15s, transform 0.2s',
                  }}
                >
                  {selected && (
                    <span
                      className="sticker"
                      style={{
                        position: 'absolute', top: -9, right: -6,
                        fontSize: '0.5rem', padding: '3px 7px',
                        background: accent, color: '#0b0a12',
                      }}
                    >
                      ✓ Gewählt
                    </span>
                  )}
                  <div style={{ fontSize: 24, marginBottom: 6 }}>{cat.emoji}</div>
                  <div
                    className="display"
                    style={{ color: selected ? accent : 'var(--ink)', fontSize: '0.78rem', letterSpacing: '0.02em' }}
                  >
                    {cat.label}
                  </div>
                  <div style={{ color: 'var(--muted)', fontSize: '0.68rem', marginTop: 4, lineHeight: 1.45 }}>
                    {cat.description}
                  </div>
                  {!eligible && avail?.reason && (
                    <div style={{ color: 'var(--gold)', fontSize: '0.64rem', marginTop: 5 }}>
                      ⚠ {avail.reason}
                    </div>
                  )}
                  {eligible && avail && avail.totalSongs > 0 && (
                    <div style={{
                      fontFamily: 'var(--font-mono)', color: 'var(--green)',
                      fontSize: '0.62rem', marginTop: 5,
                    }}>
                      {avail.totalSongs} Songs verfügbar
                    </div>
                  )}
                </button>
              );
            })}
          </div>
          {usesPlaylists && (
            <PlaylistPicker
              code={lobbyCode}
              hostId={playerId}
              token={lobbyToken}
              isHost={isHost}
              playlists={playlists}
              onChanged={() => syncLobbyRef.current()}
            />
          )}
          {fewYears && lobbySettings?.gameMode !== 'listener' && (
            <div style={{ color: 'var(--gold)', fontSize: '0.72rem', marginTop: 8 }}>
              ⚠ Wenig verschiedene Jahre: nur {distinctYears} im Vorrat, einige werden sich wiederholen.
            </div>
          )}
          {selectedCategory === 'well_known' && lobbySettings?.gameMode !== 'listener' && (
            <div className="panel-inset" style={{ marginTop: 10, padding: '10px 12px', fontSize: '0.74rem', lineHeight: 1.5, color: 'var(--muted)' }}>
              {isHost && topPeriods.length > 0 ? (
                <>
                  <div>Top-Songs aus</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                    {topPeriods.map((p) => (
                      <button
                        key={p}
                        className={`chip${p === topPeriod ? ' active' : ''}`}
                        aria-pressed={p === topPeriod}
                        onClick={() => handleChangeTopPeriod(p)}
                      >
                        {periodLabel(p)}
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <div>
                  Top-Songs aus: <strong style={{ color: 'var(--ink)' }}>
                    {topPeriods.length > 0 ? periodLabel(topPeriod) : 'letzter Zeit'}
                  </strong>
                </div>
              )}
              {topPeriods.length === 0 && (
                <div style={{ color: 'var(--dim)', marginTop: 4 }}>
                  Ein bestimmtes Jahr geht nur, wenn alle ihre Spotify-Daten hochgeladen haben.
                  Ältere Uploads bitte einmal neu hochladen.
                </div>
              )}
            </div>
          )}
          {!isHost && (
            <div style={{ color: 'var(--dim)', fontSize: '0.7rem', marginTop: 6, textAlign: 'center' }}>
              Der Host wählt die Kategorie
            </div>
          )}
        </section>

        {/* Regeln */}
        <section className="fade-up lobby-section lobby-rules" style={{ animationDelay: '0.18s' }}>
          <SectionHeading index="04" title={isHost ? 'Regeln' : 'Regeln (nur Host)'} />
          <div className="lobby-rules-grid" style={{ display: 'grid', gap: 10 }}>

            {/* Karten pro Spieler */}
            <div style={settingRowStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 20 }}>🃏</span>
                <div>
                  <div style={{ color: 'var(--muted)', fontSize: '0.85rem', fontWeight: 500 }}>
                    {isTimeline ? 'Karten pro Spieler' : 'Songs pro Spieler'}
                  </div>
                  {!isTimeline && lobbyPlayers.length > 1 && (
                    <div style={{ color: 'var(--dim)', fontSize: '0.68rem', marginTop: 2 }}>
                      Reihum wird gezogen · {displayInfo.totalRounds * lobbyPlayers.length} Songs gesamt
                    </div>
                  )}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                {isHost && (
                  <button
                    onClick={() => handleChangeRounds(-1)}
                    disabled={(lobbySettings?.totalRounds ?? 5) <= 3}
                    style={stepperButtonStyle((lobbySettings?.totalRounds ?? 5) <= 3)}
                  >−</button>
                )}
                <span className="display" style={{
                  fontSize: '1.4rem', color: 'var(--lime)',
                  minWidth: 32, textAlign: 'center', lineHeight: 1,
                  fontVariantNumeric: 'tabular-nums',
                }}>
                  {displayInfo.totalRounds}
                </span>
                {isHost && (
                  <button
                    onClick={() => handleChangeRounds(1)}
                    disabled={(lobbySettings?.totalRounds ?? 5) >= 10}
                    style={stepperButtonStyle((lobbySettings?.totalRounds ?? 5) >= 10)}
                  >+</button>
                )}
              </div>
            </div>

            {/* Rate-Modus und Antwortzeit gibt es nur in der Timeline — Buzzer
                und Snippet haben ihre eigenen, festen Zeitfenster */}
            {isTimeline && (<>
            {/* Rate-Modus: tippen vs. ansagen */}
            <div style={settingRowStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 20 }}>{(lobbySettings?.guessMode ?? 'type') === 'speak' ? '🗣️' : '⌨️'}</span>
                <div>
                  <div style={{ color: 'var(--muted)', fontSize: '0.85rem', fontWeight: 500 }}>Rate-Modus</div>
                  <div style={{ color: 'var(--dim)', fontSize: '0.68rem', marginTop: 2 }}>
                    {(lobbySettings?.guessMode ?? 'type') === 'speak'
                      ? 'Laut ansagen — Mitspieler bewerten'
                      : 'Eintippen — automatische Wertung'}
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  className={`chip${(lobbySettings?.guessMode ?? 'type') === 'type' ? ' active' : ''}`}
                  disabled={!isHost}
                  onClick={() => handleChangeSetting({ guessMode: 'type' })}
                >⌨ Tippen</button>
                <button
                  className={`chip${(lobbySettings?.guessMode ?? 'type') === 'speak' ? ' active' : ''}`}
                  disabled={!isHost}
                  onClick={() => handleChangeSetting({ guessMode: 'speak' })}
                >🗣 Ansagen</button>
              </div>
            </div>

            {/* Antwortzeit */}
            <div style={settingRowStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 20 }}>⏱️</span>
                <div>
                  <div style={{ color: 'var(--muted)', fontSize: '0.85rem', fontWeight: 500 }}>Antwortzeit</div>
                  <div style={{ color: 'var(--dim)', fontSize: '0.68rem', marginTop: 2 }}>
                    {(lobbySettings?.answerTimeSec ?? 0) === 0 ? 'Kein Zeitlimit' : 'Pro Zug, ab Karte ziehen'}
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                {[0, 30, 45, 60, 90].map((secs) => (
                  <button
                    key={secs}
                    className={`chip${(lobbySettings?.answerTimeSec ?? 0) === secs ? ' active' : ''}`}
                    disabled={!isHost}
                    onClick={() => handleChangeSetting({ answerTimeSec: secs })}
                  >{secs === 0 ? 'Aus' : `${secs}s`}</button>
                ))}
              </div>
            </div>

            </>)}
          </div>
        </section>
        </div>
        </div>

        {/* Aktionen */}
        <div className="fade-up lobby-section lobby-actions" style={{ animationDelay: '0.25s' }}>
          {isHost ? (
            <>
              <button onClick={handleStartGame} disabled={loading || tooFewSongs} className="btn-primary">
                {loading ? (<><span className="spinner" /> Wird gestartet…</>) : '▶ Spiel starten'}
              </button>
              {tooFewSongs && (
                <div style={{ color: 'var(--gold)', fontSize: '0.76rem', marginTop: 8, textAlign: 'center' }}>
                  ⚠ {categoryAvailability.playlists?.reason}
                </div>
              )}
              <button
                onClick={handleLeaveLobby}
                className="btn-ghost danger"
                style={{ width: '100%', marginTop: 10 }}
              >
                Lobby verlassen
              </button>
            </>
          ) : (
            <p style={{
              color: 'var(--muted)', fontSize: '0.9rem', textAlign: 'center',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10,
            }}>
              <span className="eq"><span /><span /><span /><span /></span>
              Warte darauf, dass der Host das Spiel startet…
            </p>
          )}
        </div>

        {error && <div className="error-banner lobby-section lobby-error">{error}</div>}
        </div>
      </div>
    );
  }

  // ─── Create / Join Form ───
  return (
    <div style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      minHeight: '100vh', padding: '0 16px 48px', gap: 24,
      position: 'relative', zIndex: 1,
    }}>
      <Ticker text="BEAT TIMELINE · RATE DEN SONG · PLATZIERE DAS JAHR · HÖR GENAU HIN ·" />

      {/* ─── Hero ─── */}
      <div className="fade-up" style={{ textAlign: 'center', marginTop: 'clamp(18px, 6vh, 56px)', position: 'relative' }}>
        <h1 className="heading-giant" style={{ position: 'relative', display: 'inline-block' }}>
          <span className="outline-text" style={{ display: 'block' }}>Beat</span>
          <span style={{ display: 'block', color: 'var(--lime)', textShadow: '5px 5px 0 rgba(255,79,163,0.55)' }}>
            Time
          </span>
          <span style={{ display: 'block', color: 'var(--pink)', textShadow: '5px 5px 0 rgba(214,245,69,0.35)' }}>
            line
          </span>
          {/* Vinyl im Layout verankert */}
          <span
            aria-hidden
            className="vinyl spinning"
            style={{
              position: 'absolute',
              width: 'clamp(64px, 18vw, 104px)',
              height: 'clamp(64px, 18vw, 104px)',
              right: 'clamp(-40px, -8vw, -56px)',
              top: '30%',
              zIndex: -1,
              opacity: 0.9,
            }}
          >
            <span style={{ width: '26%', height: '26%', borderRadius: '50%', background: 'var(--pink)', zIndex: 1 }} />
          </span>
          <span
            className="sticker gold"
            style={{ position: 'absolute', top: -14, left: -18, fontSize: '0.58rem' }}
          >
            Multiplayer
          </span>
        </h1>
        <p className="serif-note" style={{ color: 'var(--muted)', fontSize: 'clamp(1.05rem, 3.5vw, 1.3rem)', maxWidth: 340, margin: '14px auto 0', lineHeight: 1.5 }}>
          Karte ziehen, Song erkennen,<br />das Jahr auf die Timeline setzen.
        </p>
      </div>

      {/* ─── Modus-Umschalter ─── */}
      <div className="fade-up" style={{ display: 'flex', gap: 22, animationDelay: '0.2s' }}>
        <ModeTab active={mode === 'create'} onClick={() => { setMode('create'); setError(null); }}>
          Neues Spiel
        </ModeTab>
        <ModeTab active={mode === 'join'} onClick={() => { setMode('join'); setError(null); }}>
          Beitreten
        </ModeTab>
      </div>

      {/* ─── Formular ─── */}
      <div className="fade-up panel" style={{
        display: 'flex', flexDirection: 'column', gap: 12,
        padding: '24px 18px',
        width: '100%', maxWidth: 400, animationDelay: '0.28s',
      }}>
        <label className="mono-label" htmlFor="player-name">Dein Name</label>
        <input
          id="player-name"
          className="text-input"
          type="text"
          placeholder="Dein Name (optional)"
          value={playerName}
          onChange={(e) => setPlayerName(e.target.value)}
        />
        {mode === 'join' && (
          <>
            <label className="mono-label" htmlFor="game-code" style={{ marginTop: 4 }}>Game-Code</label>
            <input
              id="game-code"
              className="text-input code"
              type="text"
              placeholder="ABCD"
              value={gameCode}
              onChange={(e) => setGameCode(e.target.value.toUpperCase())}
              maxLength={4}
            />
            {lobbyInfo && (
              <div className="panel-inset pop-in" style={{
                display: 'flex', justifyContent: 'center', gap: 16, padding: '9px 12px',
                fontFamily: 'var(--font-mono)', fontSize: '0.72rem', color: 'var(--muted)',
              }}>
                <span>👥 {lobbyInfo.playerCount} in der Lobby</span>
                <span>🃏 {lobbyInfo.totalRounds} Karten</span>
              </div>
            )}
          </>
        )}
        <button
          onClick={mode === 'create' ? handleCreateGame : handleJoinGame}
          disabled={loading}
          className={`btn-primary${mode === 'join' ? ' pink' : ''}`}
          style={{ marginTop: 6 }}
        >
          {loading ? (<><span className="spinner" /> Wird geladen…</>) : mode === 'create' ? '✦ Game erstellen' : '→ Game beitreten'}
        </button>
        {error && <div className="error-banner">{error}</div>}
      </div>

      {/* Feature-Zeile */}
      <div className="fade-up" style={{
        display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '8px 22px',
        animationDelay: '0.36s', maxWidth: 420,
      }}>
        {['♫ Spotify-History', '🃏 Timeline-Duell', '🔔 Buzzer-Duell'].map((f) => (
          <span key={f} style={{
            fontFamily: 'var(--font-mono)', fontSize: '0.7rem', color: 'var(--dim)',
            textTransform: 'uppercase', letterSpacing: '0.1em',
          }}>{f}</span>
        ))}
      </div>
    </div>
  );
}

// ─── Helpers ───

/** Laufender Ticker am oberen Rand */
function Ticker({ text }: { text: string }) {
  const chunk = ` ${text} `;
  return (
    <div className="marquee" style={{ width: '100%', padding: '12px 0', borderBottom: '1px solid var(--line)' }}>
      <div className="marquee-inner">
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i}>{i % 2 === 0 ? chunk : <em>{chunk}</em>}</span>
        ))}
      </div>
    </div>
  );
}

/** Editorial-Abschnittskopf: "01 — Line-up" */
function SectionHeading({ index, title }: { index: string; title: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 10 }}>
      <span className="display" style={{ fontSize: '0.85rem', color: 'var(--pink)' }}>{index}</span>
      <span className="display" style={{ fontSize: '0.85rem', letterSpacing: '0.05em' }}>{title}</span>
      <span style={{ flex: 1, height: 1, background: 'var(--line)', alignSelf: 'center' }} />
    </div>
  );
}

function ModeTab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className="display"
      style={{
        padding: '8px 2px',
        border: 'none',
        borderBottom: active ? '3px solid var(--lime)' : '3px solid transparent',
        background: 'transparent',
        cursor: 'pointer',
        color: active ? 'var(--ink)' : 'var(--dim)',
        fontSize: '1.05rem',
        letterSpacing: '0.03em',
        transition: 'color 0.2s, border-color 0.2s',
      }}
    >
      {children}
    </button>
  );
}

const settingRowStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
  padding: '13px 14px', borderRadius: 14,
  background: 'var(--bg-2)', border: '1px solid var(--line)',
};

const stepperButtonStyle = (disabled: boolean): React.CSSProperties => ({
  width: 32, height: 32, borderRadius: 10,
  border: disabled ? '1px solid var(--line)' : '1px solid var(--line-strong)',
  background: disabled ? 'transparent' : 'rgba(214,245,69,0.1)',
  color: disabled ? 'var(--dim)' : 'var(--lime)',
  fontSize: '1.1rem', fontWeight: 700, cursor: disabled ? 'default' : 'pointer',
  display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1,
});
