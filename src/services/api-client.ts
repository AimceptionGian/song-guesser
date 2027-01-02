// ─── Frontend API Client ───
// In dev mode, calls are proxied to the Cloudflare Worker via Vite.
// In production, calls go directly to the Worker URL.
// Override via VITE_API_BASE env var for local dev.

import type { GameMode } from '../types';

const API_BASE = import.meta.env.VITE_API_BASE || '/api';

interface FetchOptions {
  method?: string;
  body?: unknown;
  params?: Record<string, string>;
}

async function apiFetch<T>(path: string, opts: FetchOptions = {}): Promise<T> {
  let url = `${API_BASE}${path}`;

  if (opts.params) {
    const qs = new URLSearchParams(opts.params).toString();
    url += `?${qs}`;
  }

  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    // `code` lets callers react to a specific failure (e.g. SPOTIFY_NOT_REGISTERED)
    throw Object.assign(new Error(err.error || `API error: ${res.status}`), { code: err.code as string | undefined });
  }

  return res.json();
}

// ─── Types mirroring backend DTOs ───

export type { GameMode };

export interface CreateLobbyRequest {
  hostName: string;
  hostAvatar: string;
  settings?: Partial<{
    maxPlayers: number;
    totalRounds: number;
    maxPoints: number;
    timelineOnlyScoring: boolean;
    yearRange: { min: number; max: number };
    gameMode: GameMode;
    guessMode: 'type' | 'speak';
    answerTimeSec: number;
  }>;
}

export interface CreateLobbyResponse {
  lobbyId: string;
  code: string;
  token: string;
  hostId: string;
}

export interface JoinLobbyRequest {
  playerName: string;
  playerAvatar: string;
}

export interface JoinLobbyResponse {
  playerId: string;
  token: string;
}

export interface CategoryAvailability {
  eligible: boolean;
  totalSongs: number;
  reason?: string;
  /** Different release years in the pool; only set when all are known. */
  distinctYears?: number;
}

/** A playlist in the lobby; the songs themselves stay on the server. */
export interface PlaylistSummary {
  source: 'spotify' | 'deezer';
  id: string;
  name: string;
  image: string | null;
  songCount: number;
}

// Playlists this browser used as host, newest first, to add again with a tap
const PLAYLISTS_KEY = 'sg-playlists';
const MAX_RECENT_PLAYLISTS = 8;

export type RecentPlaylist = Pick<PlaylistSummary, 'source' | 'id' | 'name'>;

export function getRecentPlaylists(): RecentPlaylist[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(PLAYLISTS_KEY) ?? '[]');
    return Array.isArray(stored) ? (stored as RecentPlaylist[]) : [];
  } catch {
    return [];
  }
}

export function rememberPlaylists(playlists: RecentPlaylist[]): void {
  if (playlists.length === 0) return;
  const used = playlists.map(({ source, id, name }) => ({ source, id, name }));
  const older = getRecentPlaylists().filter((p) => !used.some((u) => u.source === p.source && u.id === p.id));
  try {
    localStorage.setItem(PLAYLISTS_KEY, JSON.stringify([...used, ...older].slice(0, MAX_RECENT_PLAYLISTS)));
  } catch { /* storage unavailable */ }
}

export function playlistUrl({ source, id }: Pick<PlaylistSummary, 'source' | 'id'>): string {
  return source === 'spotify'
    ? `https://open.spotify.com/playlist/${id}`
    : `https://www.deezer.com/playlist/${id}`;
}

/** Mirrors the backend's HistoryTrack shape (cached client-side). */
export interface HistoryTrackDto {
  id: string;
  title: string;
  artist: string;
  album?: string;
  playedAt: string;
  source: string;
  year?: number;
  isTop?: boolean;
  /** How much the player listens to the song (top ranks + recent plays + liked). */
  weight?: number;
  /** Uploaded exports only: periods the song is a top song of ("recent", "all", "2023"). */
  periods?: string[];
}

export interface TrackSuggestion {
  id: string;
  artist: string;
  title: string;
  cover: string | null;
}

// ─── Lobby session persistence (survives OAuth redirects and reloads) ───

const SESSION_KEY = 'sg-lobby-session';

export interface LobbySession {
  code: string;
  playerId: string;
  isHost: boolean;
  /** Session token from create/join; the host needs it to kick players. */
  token?: string;
}

export function saveLobbySession(session: LobbySession): void {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch { /* storage unavailable */ }
}

export function getLobbySession(): LobbySession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as LobbySession) : null;
  } catch {
    return null;
  }
}

export function clearLobbySession(): void {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch { /* storage unavailable */ }
}

// ─── Spotify history cache (so players stay "connected" across lobbies) ───

const HISTORY_CACHE_KEY = 'sg-spotify-history';
const HISTORY_VERSION_KEY = 'sg-spotify-history-version';
const HISTORY_SOURCE_KEY = 'sg-spotify-history-source';

/** Where the cached history came from: a Spotify sync or an uploaded data export. */
export type HistorySource = 'spotify' | 'upload';

export function saveHistoryCache(tracks: HistoryTrackDto[], version: number, source: HistorySource = 'spotify'): void {
  try {
    localStorage.setItem(HISTORY_CACHE_KEY, JSON.stringify(tracks));
    localStorage.setItem(HISTORY_VERSION_KEY, String(version));
    localStorage.setItem(HISTORY_SOURCE_KEY, source);
  } catch { /* storage unavailable or quota exceeded */ }
}

/** Forget the cached history, so the next lobby doesn't import it again. */
export function clearHistoryCache(): void {
  try {
    localStorage.removeItem(HISTORY_CACHE_KEY);
    localStorage.removeItem(HISTORY_VERSION_KEY);
    localStorage.removeItem(HISTORY_SOURCE_KEY);
  } catch { /* storage unavailable */ }
}

export function getHistoryCacheSource(): HistorySource {
  try {
    return localStorage.getItem(HISTORY_SOURCE_KEY) === 'upload' ? 'upload' : 'spotify';
  } catch {
    return 'spotify';
  }
}

/** Version of the cached history (see HISTORY_VERSION); 1 for caches from before versioning. */
export function getHistoryCacheVersion(): number {
  try {
    return Number(localStorage.getItem(HISTORY_VERSION_KEY)) || 1;
  } catch {
    return 1;
  }
}

export function getHistoryCache(): HistoryTrackDto[] | null {
  try {
    const raw = localStorage.getItem(HISTORY_CACHE_KEY);
    const parsed = raw ? (JSON.parse(raw) as HistoryTrackDto[]) : null;
    return parsed?.length ? parsed : null;
  } catch {
    return null;
  }
}

export interface LobbyData {
  playlists?: PlaylistSummary[];
  id: string;
  code: string;
  hostId: string;
  players: Array<{ id: string; name: string; avatar: string; joinedAt: number }>;
  state: string;
  category: string | null;
  settings: {
    maxPlayers: number;
    totalRounds: number;
    maxPoints: number;
    timelineOnlyScoring: boolean;
    yearRange: { min: number; max: number };
    gameMode?: GameMode;
    guessMode?: 'type' | 'speak';
    answerTimeSec?: number;
  };
  createdAt: number;
  playersWithHistory?: string[];
  categoryAvailability?: Record<string, CategoryAvailability>;
  /** Game modes that need something from the lobby (listener: synced histories). */
  modeAvailability?: Partial<Record<GameMode, CategoryAvailability>>;
  /** Periods "Eure Top-Songs" can draw from; empty unless everyone uploaded an export. */
  topPeriods?: string[];
  /** The period in effect ("recent" = last 12 months). */
  topPeriod?: string;
}

// ─── Lobby preferences (persisted per browser, pre-fill the next lobby) ───

const PREFS_KEY = 'sg-lobby-prefs';

export interface LobbyPrefs {
  totalRounds: number;
  gameMode: GameMode;
  guessMode: 'type' | 'speak';
  answerTimeSec: number;
}

export const DEFAULT_LOBBY_PREFS: LobbyPrefs = {
  totalRounds: 5,
  gameMode: 'timeline',
  guessMode: 'type',
  answerTimeSec: 0,
};

const GAME_MODES: GameMode[] = ['timeline', 'buzzer', 'snippet', 'listener'];

export function saveLobbyPrefs(prefs: LobbyPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch { /* storage unavailable */ }
}

export function getLobbyPrefs(): LobbyPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_LOBBY_PREFS;
    const stored = JSON.parse(raw) as Partial<LobbyPrefs>;
    return {
      totalRounds: stored.totalRounds ?? DEFAULT_LOBBY_PREFS.totalRounds,
      // Prefs saved before game modes existed still carry the old buzzer flag
      gameMode: GAME_MODES.includes(stored.gameMode as GameMode) ? stored.gameMode! : DEFAULT_LOBBY_PREFS.gameMode,
      guessMode: stored.guessMode === 'speak' ? 'speak' : 'type',
      answerTimeSec: stored.answerTimeSec ?? DEFAULT_LOBBY_PREFS.answerTimeSec,
    };
  } catch {
    return DEFAULT_LOBBY_PREFS;
  }
}

export interface CategoryInfo {
  name: string;
  label: string;
  description: string;
  emoji: string;
  requiresHistory: boolean;
}

// ─── API Methods ───

export const api = {
  /** Create a new lobby, returns the lobby code and token */
  createLobby(req: CreateLobbyRequest): Promise<CreateLobbyResponse> {
    return apiFetch<CreateLobbyResponse>('/lobbies', {
      method: 'POST',
      body: req,
    });
  },

  /** Get lobby info by code */
  getLobby(code: string): Promise<LobbyData> {
    return apiFetch<LobbyData>(`/lobbies/${code}`);
  },

  /** Join an existing lobby */
  joinLobby(code: string, req: JoinLobbyRequest): Promise<JoinLobbyResponse> {
    return apiFetch<JoinLobbyResponse>(`/lobbies/${code}/join`, {
      method: 'POST',
      body: req,
    });
  },

  /** Leave a lobby */
  leaveLobby(code: string, playerId: string): Promise<{ success: boolean }> {
    return apiFetch<{ success: boolean }>(`/lobbies/${code}/leave`, {
      method: 'POST',
      body: { playerId },
    });
  },

  /** Host adds a public Spotify or Deezer playlist */
  addPlaylist(code: string, req: { hostId: string; token: string; url: string }): Promise<{ success: boolean }> {
    return apiFetch(`/lobbies/${code}/playlists`, { method: 'POST', body: req });
  },

  removePlaylist(code: string, req: { hostId: string; token: string; source: string; id: string }): Promise<{ success: boolean }> {
    return apiFetch(`/lobbies/${code}/playlists/remove`, { method: 'POST', body: req });
  },

  /** Host removes a player from the lobby (between matches) */
  kickPlayer(code: string, req: { hostId: string; token: string; playerId: string }): Promise<{ success: boolean }> {
    return apiFetch(`/lobbies/${code}/kick`, { method: 'POST', body: req });
  },

  /** Host corrects a player's score */
  adjustScore(code: string, req: { hostId: string; token: string; playerId: string; delta: number }): Promise<{ accepted: boolean; state: import('../types').GameState }> {
    return apiFetch(`/games/${code}/score`, { method: 'POST', body: req });
  },

  /** Back to the same lobby after a match ("nochmal spielen") */
  reopenLobby(code: string): Promise<{ success: boolean; state: string }> {
    return apiFetch(`/lobbies/${code}/reopen`, { method: 'POST' });
  },

  /** Start the game (host only) */
  startGame(code: string): Promise<{ success: boolean; redirectTo: string }> {
    return apiFetch<{ success: boolean; redirectTo: string }>(`/lobbies/${code}/start`, {
      method: 'POST',
    });
  },

  /** Get available categories */
  getCategories(hasHistory?: boolean): Promise<{ categories: CategoryInfo[] }> {
    return apiFetch<{ categories: CategoryInfo[] }>('/categories', {
      params: hasHistory ? { history: 'true' } : undefined,
    });
  },

  /** Set the lobby's game category (host only) */
  setCategory(code: string, category: string): Promise<{ success: boolean; category: string }> {
    return apiFetch<{ success: boolean; category: string }>(`/lobbies/${code}/category`, {
      method: 'POST',
      body: { category },
    });
  },

  /** Public frontend config (Spotify client ID for the PKCE flow) */
  getConfig(): Promise<{ spotifyClientId: string | null; spotifyClientIds?: string[] }> {
    return apiFetch<{ spotifyClientId: string | null; spotifyClientIds?: string[] }>('/config');
  },

  /** Sync a player's Spotify listening history for the lobby */
  syncSpotifyHistory(req: { playerId: string; accessToken: string; lobbyCode: string }): Promise<{
    playerId: string; tracks: number; trackList: HistoryTrackDto[]; syncedAt: number; source: string;
  }> {
    return apiFetch(`/history/sync`, { method: 'POST', body: req });
  },

  /** Re-import a cached history into a (new) lobby without OAuth */
  importCachedHistory(req: { playerId: string; lobbyCode: string; tracks: HistoryTrackDto[] }): Promise<{
    success: boolean; tracks: number;
  }> {
    return apiFetch(`/history/import-cached`, { method: 'POST', body: req });
  },

  /** Take the player's history out of the lobby */
  removeHistory(req: { playerId: string; lobbyCode: string }): Promise<{ success: boolean }> {
    return apiFetch(`/history/remove`, { method: 'POST', body: req });
  },

  /** Update lobby settings (host only) */
  updateSettings(code: string, settings: Partial<LobbyPrefs> & { topPeriod?: string }): Promise<{ success: boolean; settings?: LobbyData['settings'] }> {
    return apiFetch(`/lobbies/${code}/settings`, { method: 'POST', body: settings });
  },

  /** Broadcast what the active player is typing */
  sendLiveInput(code: string, input: { playerId: string; artist: string; title: string; year: number }): Promise<{ accepted: boolean }> {
    return apiFetch(`/games/${code}/live-input`, { method: 'POST', body: input });
  },

  /** Guesser confirms the round reveal — the turn advances only now */
  resolveTurn(code: string, playerId?: string): Promise<{ accepted: boolean; state: import('../types').GameState | null }> {
    return apiFetch(`/games/${code}/resolve`, { method: 'POST', body: playerId ? { playerId } : {} });
  },

  /** Active player broadcasts play/pause/seek so spectators stay in sync */
  sendPlayback(code: string, state: { playerId: string; playing: boolean; positionSec: number }): Promise<{ accepted: boolean }> {
    return apiFetch(`/games/${code}/playback`, { method: 'POST', body: state });
  },

  /** Buzzer mode: buzz to answer the current song */
  buzz(code: string, playerId: string): Promise<{ accepted: boolean; errorCode?: string; state: import('../types').GameState | null }> {
    return apiFetch(`/games/${code}/buzz`, { method: 'POST', body: { playerId } });
  },

  /** Buzz winner answers — artist AND title must both be right */
  buzzerAnswer(code: string, playerId: string, answer: { artist: string; title: string }): Promise<{ accepted: boolean; state: import('../types').GameState | null }> {
    return apiFetch(`/games/${code}/buzzer-answer`, { method: 'POST', body: { playerId, ...answer } });
  },

  /** Snippet mode: guess for the current stage, or pass */
  snippetGuess(code: string, guess: { playerId: string; artist: string; title: string; pass?: boolean }): Promise<{ accepted: boolean; errorCode?: string; state: import('../types').GameState | null }> {
    return apiFetch(`/games/${code}/snippet-guess`, { method: 'POST', body: guess });
  },

  /** Listener mode: vote for who of the lobby listens to the song the most */
  listenerVote(code: string, vote: { playerId: string; targetId: string }): Promise<{ accepted: boolean; errorCode?: string; state: import('../types').GameState | null }> {
    return apiFetch(`/games/${code}/listener-vote`, { method: 'POST', body: vote });
  },

  /** Artist suggestions for the guess inputs (Deezer, via the worker) */
  searchTracks(q: string): Promise<{ tracks: TrackSuggestion[] }> {
    return apiFetch('/search/tracks', { params: { q } });
  },

  /** Speak mode: vote whether the guesser said artist/title correctly */
  voteReveal(code: string, vote: { playerId: string; artistOk: boolean; titleOk: boolean }): Promise<{ accepted: boolean; state: import('../types').GameState | null }> {
    return apiFetch(`/games/${code}/vote`, { method: 'POST', body: vote });
  },

  /** Health check */
  health(): Promise<{ status: string; timestamp: number }> {
    return apiFetch('/health');
  },

  // ─── Game Commands (HTTP REST) ───

  /** Start a match — initializes DO with deck and players */
  startMatch(code: string): Promise<{ accepted: boolean; newVersion: number; stateDelta: Record<string, unknown>; state: import('../types').GameState | null }> {
    return apiFetch(`/games/${code}/start`, { method: 'POST', body: {} });
  },

  /** Draw the next card (playerId enforces turn order server-side) */
  drawCard(code: string, playerId?: string): Promise<{ accepted: boolean; errorCode?: string; newVersion: number; stateDelta: Record<string, unknown>; state: import('../types').GameState | null }> {
    return apiFetch(`/games/${code}/draw`, { method: 'POST', body: playerId ? { playerId } : {} });
  },

  /** Submit a guess */
  submitGuess(code: string, guess: { playerId: string; cardId: string; guessedArtist: string; guessedTitle: string; guessedYear: number }): Promise<{ accepted: boolean; newVersion: number; stateDelta: Record<string, unknown>; state: import('../types').GameState | null }> {
    return apiFetch(`/games/${code}/guess`, { method: 'POST', body: guess });
  },

  /** Get current game state */
  getGameState(code: string): Promise<import('../types').GameState> {
    return apiFetch(`/games/${code}/state`);
  },
};

export default api;