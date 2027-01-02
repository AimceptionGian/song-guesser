import { Hono } from 'hono';
import { cors } from 'hono/cors';
import {
  createLobby,
  getLobbyByCode,
  getLobby,
  addPlayerToLobby,
  removePlayerFromLobby,
  setPlayerToken,
  kickPlayer,
  isHost,
  publicLobby,
  setLobbyState,
  setLobbyCategory,
  updateLobbySettings,
  deleteLobby,
} from '../services/lobby-service';
import {
  getAvailableCategories,
  validateCategoryEligibility,
  getCategoryDefinition,
  getCategoryAvailability,
  getTopPeriods,
  resolveTopPeriod,
  DEFAULT_TOP_PERIOD,
} from '../services/category-service';
import { DurableObjectHistoryStore, DurableObjectPlaylistStore } from '../db/repositories/durable-object-repository';
import { SpotifyHistoryProvider, MAX_IMPORTED_TRACKS } from '../adapters/spotify-history-provider';
import { catalogService } from '../services/catalog-service';
import { createSession, extractTokenFromRequest, validateSession } from '../services/auth-service';
import { historyService } from '../services/history-service';
import { spotifyClientIds, isSpotifyUserRegistered } from '../services/spotify-apps';
import { buildDeck, recentGroupKey } from '../services/deck-service';
import { getListenerAvailability } from '../services/listener-service';
import type { HistoryTrack } from '../adapters/history-provider';
import type { CreateLobbyRequest, JoinLobbyRequest, LobbySettings, GameMode } from '../types';
import type { Env } from '../env';
import {
  parsePlaylistLink,
  fetchPlaylist,
  summarizePlaylists,
  playlistPool,
  MAX_PLAYLISTS,
} from '../services/playlist-service';
import type { StoredPlaylist, FetchedPlaylist } from '../services/playlist-service';

const GAME_MODES: GameMode[] = ['timeline', 'buzzer', 'snippet', 'listener'];

const api = new Hono<{ Bindings: Env }>();

api.use('*', cors());

// ─── Health ───

api.get('/health', (c) => c.json({ status: 'ok', timestamp: Date.now() }));

// Public config for the frontend. The Spotify client ID is not a secret
// (it's visible in every OAuth redirect URL anyway) — only the client
// secret must stay server-side.
api.get('/config', (c) => {
  const ids = spotifyClientIds(c.env);
  return c.json({ spotifyClientId: ids[0] ?? null, spotifyClientIds: ids });
});

// ─── Lobby ───

api.post('/lobbies', async (c) => {
  const body = await c.req.json<CreateLobbyRequest>();
  const hostId = crypto.randomUUID();

  const lobby = await createLobby(hostId, body.hostName, body.hostAvatar, body.settings);
  const token = await createSession(hostId, lobby.id, body.hostName);
  await setPlayerToken(lobby.id, hostId, token);

  return c.json({
    lobbyId: lobby.id,
    code: lobby.code,
    token,
    hostId,
  }, 201);
});

api.get('/lobbies/:code', async (c) => {
  const code = c.req.param('code');
  const lobby = await getLobbyByCode(code);

  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  // Enrich with per-player history status + category availability so the
  // lobby UI can render the category grid and Spotify-connect states.
  const playerIds = lobby.players.map((p) => p.id);
  let playersWithHistory: string[] = [];
  let categoryAvailability: ReturnType<typeof getCategoryAvailability> = {};
  let topPeriods: string[] = [];
  let topPeriod = DEFAULT_TOP_PERIOD;
  let modeAvailability: Partial<Record<GameMode, ReturnType<typeof getListenerAvailability>>> = {};
  let playlists: StoredPlaylist[] = [];
  try {
    playlists = await new DurableObjectPlaylistStore(c.env).getPlaylists(lobby.id);
  } catch (err) {
    console.warn('[lobbies] playlist lookup failed:', err);
  }
  const playlistSongs = playlistPool(playlists).length;
  try {
    const histories = await new DurableObjectHistoryStore(c.env).getHistories(lobby.id);
    playersWithHistory = playerIds.filter((pid) => histories[pid]?.length);
    categoryAvailability = getCategoryAvailability(histories, playerIds, lobby.settings.topPeriod, playlistSongs);
    topPeriods = getTopPeriods(histories, playerIds);
    topPeriod = resolveTopPeriod(histories, playerIds, lobby.settings.topPeriod);
    modeAvailability = { listener: getListenerAvailability(histories, playerIds) };
  } catch (err) {
    console.warn('[lobbies] history enrichment failed:', err);
    categoryAvailability = getCategoryAvailability({}, playerIds, undefined, playlistSongs);
    modeAvailability = { listener: getListenerAvailability({}, playerIds) };
  }

  return c.json({ ...publicLobby(lobby), playersWithHistory, categoryAvailability, modeAvailability, topPeriods, topPeriod, playlists: summarizePlaylists(playlists) });
});

/** Host adds a public Spotify or Deezer playlist as song source. */
api.post('/lobbies/:code/playlists', async (c) => {
  const { hostId, token, url } = await c.req.json<{ hostId?: string; token?: string; url?: string }>()
    .catch(() => ({} as Record<string, undefined>));
  const lobby = await getLobbyByCode(c.req.param('code'));
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);
  if (!hostId || !isHost(lobby, hostId, token ?? '')) {
    return c.json({ error: 'Nur der Host kann Playlists ändern.' }, 403);
  }
  const ref = typeof url === 'string' ? parsePlaylistLink(url) : null;
  if (!ref) {
    return c.json({ error: 'Das ist kein Playlist-Link. Erwartet: open.spotify.com/playlist/… oder deezer.com/playlist/…' }, 400);
  }

  const store = new DurableObjectPlaylistStore(c.env);
  const duplicate = 'Diese Playlist ist schon dabei.';
  const full = `Mehr als ${MAX_PLAYLISTS} Playlists gehen nicht.`;
  const current = await store.getPlaylists(lobby.id);
  if (current.some((p) => p.source === ref.source && p.id === ref.id)) return c.json({ error: duplicate }, 409);
  if (current.length >= MAX_PLAYLISTS) return c.json({ error: full }, 409);

  const source = ref.source === 'spotify' ? 'Spotify' : 'Deezer';
  let playlist: FetchedPlaylist | null;
  try {
    playlist = await fetchPlaylist(ref);
  } catch (err) {
    console.warn(`[playlists] reading ${ref.source} ${ref.id} failed:`, err);
    return c.json({ error: `${source} lässt sich gerade nicht lesen. Versuch es später nochmal.` }, 502);
  }
  if (!playlist || playlist.tracks.length === 0) {
    return c.json({ error: 'Playlist nicht gefunden, privat oder leer.' }, 404);
  }

  const result = await store.addPlaylist(lobby.id, { ...ref, ...playlist });
  if (result !== 'ok') return c.json({ error: result === 'duplicate' ? duplicate : full }, 409);
  return c.json({ success: true });
});

api.post('/lobbies/:code/playlists/remove', async (c) => {
  const { hostId, token, source, id } = await c.req
    .json<{ hostId?: string; token?: string; source?: string; id?: string }>()
    .catch(() => ({} as Record<string, undefined>));
  const lobby = await getLobbyByCode(c.req.param('code'));
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);
  if (!hostId || !isHost(lobby, hostId, token ?? '')) {
    return c.json({ error: 'Nur der Host kann Playlists ändern.' }, 403);
  }
  if ((source !== 'spotify' && source !== 'deezer') || !id) {
    return c.json({ error: 'source and id are required' }, 400);
  }
  await new DurableObjectPlaylistStore(c.env).removePlaylist(lobby.id, { source, id });
  return c.json({ success: true });
});

/**
 * Host updates lobby settings before the match starts.
 * Adjustable: totalRounds, gameMode, guessMode, answerTimeSec, topPeriod.
 */
api.post('/lobbies/:code/settings', async (c) => {
  const code = c.req.param('code');
  const body = await c.req.json<{
    totalRounds?: number;
    gameMode?: string;
    guessMode?: string;
    answerTimeSec?: number;
    topPeriod?: string;
  }>();
  const lobby = await getLobbyByCode(code);

  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  const patch: Partial<LobbySettings> = {};

  if (body.totalRounds !== undefined) {
    const rounds = Number(body.totalRounds);
    if (!Number.isInteger(rounds) || rounds < 3 || rounds > 10) {
      return c.json({ error: 'totalRounds must be an integer between 3 and 10' }, 400);
    }
    patch.totalRounds = rounds;
  }

  if (body.guessMode !== undefined) {
    if (body.guessMode !== 'type' && body.guessMode !== 'speak') {
      return c.json({ error: 'guessMode must be "type" or "speak"' }, 400);
    }
    patch.guessMode = body.guessMode;
  }

  if (body.answerTimeSec !== undefined) {
    const secs = Number(body.answerTimeSec);
    if (!Number.isInteger(secs) || secs < 0 || secs > 180) {
      return c.json({ error: 'answerTimeSec must be an integer between 0 and 180' }, 400);
    }
    patch.answerTimeSec = secs;
  }

  if (body.gameMode !== undefined) {
    if (!GAME_MODES.includes(body.gameMode as GameMode)) {
      return c.json({ error: `gameMode must be one of ${GAME_MODES.join(', ')}` }, 400);
    }
    patch.gameMode = body.gameMode as GameMode;
  }

  if (body.topPeriod !== undefined) {
    if (typeof body.topPeriod !== 'string' || !/^(recent|all|\d{4})$/.test(body.topPeriod)) {
      return c.json({ error: 'topPeriod must be "recent", "all" or a year' }, 400);
    }
    patch.topPeriod = body.topPeriod;
  }

  if (Object.keys(patch).length === 0) {
    return c.json({ error: 'No settings provided' }, 400);
  }

  const updated = await updateLobbySettings(lobby.id, patch);
  return c.json({ success: true, settings: updated?.settings });
});

/**
 * Host selects the game category for the lobby.
 */
api.post('/lobbies/:code/category', async (c) => {
  const code = c.req.param('code');
  const { category } = await c.req.json<{ category: string }>();
  const lobby = await getLobbyByCode(code);

  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);
  if (!getCategoryDefinition(category)) {
    return c.json({ error: `Unknown category: ${category}` }, 400);
  }

  await setLobbyCategory(lobby.id, category);
  return c.json({ success: true, category });
});

api.post('/lobbies/:code/join', async (c) => {
  const code = c.req.param('code');
  const body = await c.req.json<JoinLobbyRequest>();
  const lobby = await getLobbyByCode(code);

  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  const playerId = crypto.randomUUID();
  const updated = await addPlayerToLobby(lobby.id, playerId, body.playerName, body.playerAvatar);

  if (!updated) return c.json({ error: 'Lobby is full or not found' }, 400);

  const token = await createSession(playerId, lobby.id, body.playerName);
  await setPlayerToken(lobby.id, playerId, token);

  return c.json({ playerId, token }, 201);
});

api.post('/lobbies/:code/leave', async (c) => {
  const { playerId } = await c.req.json<{ playerId: string }>();
  const code = c.req.param('code');
  const lobby = await getLobbyByCode(code);

  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  await removePlayerFromLobby(lobby.id, playerId);
  await forgetHistory(c.env, lobby.id, playerId);
  await dropFromMatch(c.env, lobby.id, playerId);

  return c.json({ success: true });
});

/**
 * A running match keeps its own player list: without this, a player who
 * left would keep getting turns and the match would wait for them forever.
 * Best effort — without a match the room simply rejects it.
 */
async function dropFromMatch(env: Env, lobbyId: string, playerId: string): Promise<void> {
  try {
    await sendToDO(env, lobbyId, 'command', { type: 'remove_player', payload: { playerId } });
  } catch (err) {
    console.warn('[lobbies] could not drop removed player from the match:', err);
  }
}

/** Drop a removed player's history so their songs leave the lobby's decks. Best effort. */
async function forgetHistory(env: Env, lobbyId: string, playerId: string): Promise<void> {
  try {
    await new DurableObjectHistoryStore(env).deleteHistory(lobbyId, playerId);
  } catch (err) {
    console.warn('[lobbies] could not delete history of removed player:', err);
  }
}

/** Host removes a player from the lobby, and from the running match if there is one. */
api.post('/lobbies/:code/kick', async (c) => {
  const { hostId, token, playerId } = await c.req.json<{ hostId?: string; token?: string; playerId?: string }>()
    .catch(() => ({} as Record<string, undefined>));
  const lobby = await getLobbyByCode(c.req.param('code'));
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);
  if (!hostId || !playerId) return c.json({ error: 'hostId and playerId are required' }, 400);

  const result = await kickPlayer(lobby.id, hostId, token ?? '', playerId);
  switch (result) {
    case 'ok':
      await forgetHistory(c.env, lobby.id, playerId);
      await dropFromMatch(c.env, lobby.id, playerId);
      return c.json({ success: true });
    case 'not_host':
      return c.json({ error: 'Nur der Host kann Spieler entfernen.' }, 403);
    case 'self':
      return c.json({ error: 'Der Host kann sich nicht selbst entfernen.' }, 400);
    case 'not_in_lobby':
      return c.json({ error: 'Spieler ist nicht in der Lobby.' }, 404);
    default:
      return c.json({ error: 'Lobby not found' }, 404);
  }
});

/** Host corrects a player's score in the running or just finished match. */
api.post('/games/:code/score', async (c) => {
  const { hostId, token, playerId, delta } = await c.req
    .json<{ hostId?: string; token?: string; playerId?: string; delta?: number }>()
    .catch(() => ({} as Record<string, undefined>));
  const lobby = await getLobbyByCode(c.req.param('code'));
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);
  if (!hostId || !playerId || !delta || !Number.isInteger(delta) || Math.abs(delta) > 20) {
    return c.json({ error: 'hostId, playerId and delta are required' }, 400);
  }
  if (!isHost(lobby, hostId, token ?? '')) {
    return c.json({ error: 'Nur der Host kann Punkte korrigieren.' }, 403);
  }
  const res = await sendToDO(c.env, lobby.id, 'adjust-score', { playerId, delta });
  if (!res.ok) return c.json({ error: 'Spieler ist nicht im Spiel.' }, 404);
  return c.json(await res.json());
});

/**
 * "Nochmal spielen": back to the same lobby once the match is over. Only
 * flips the lobby back to waiting when the last match really finished —
 * a slow player clicking it while the host already started the next match
 * must not pull everyone out of it.
 */
api.post('/lobbies/:code/reopen', async (c) => {
  const lobby = await getLobbyByCode(c.req.param('code'));
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);
  if (lobby.state === 'waiting') return c.json({ success: true, state: 'waiting' });

  const info = await sendToDO(c.env, lobby.id, 'deck-info', undefined, 'GET')
    .then((res) => res.json() as Promise<{ finished?: boolean }>)
    .catch(() => ({ finished: false }));
  if (!info.finished) return c.json({ success: true, state: lobby.state });

  await setLobbyState(lobby.id, 'waiting');
  return c.json({ success: true, state: 'waiting' });
});

api.post('/lobbies/:code/start', async (c) => {
  const code = c.req.param('code');
  const lobby = await getLobbyByCode(code);

  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  // "Wessen Song?" is played from the players' histories only; without
  // enough of them there is nothing to guess.
  if (lobby.settings.gameMode === 'listener') {
    const histories = await new DurableObjectHistoryStore(c.env).getHistories(lobby.id);
    const availability = getListenerAvailability(histories, lobby.players.map((p) => p.id));
    if (!availability.eligible) return c.json({ error: availability.reason }, 400);
  }

  if (lobby.settings.gameMode !== 'listener' && lobby.category === 'playlists') {
    const playlists = await new DurableObjectPlaylistStore(c.env).getPlaylists(lobby.id);
    const availability = getCategoryAvailability({}, [], undefined, playlistPool(playlists).length).playlists;
    if (!availability.eligible) return c.json({ error: availability.reason }, 400);
  }

  // The lobby may have played before ("nochmal spielen"): clear the old
  // match first, or players polling the game would see its final result.
  await sendToDO(c.env, lobby.id, 'reset', {});

  await setLobbyState(lobby.id, 'starting');

  // Never let a deck-build hiccup block the start: without a seeded deck the
  // game start below builds one again.
  const deck = await buildDeck(c.env, lobby).catch((err) => {
    console.error('[lobbies/start] deck build failed:', err);
    return undefined;
  });

  // Pre-seed the Durable Object with the deck
  const doId = c.env.MATCH_ROOM.idFromName(lobby.id);
  const stub = c.env.MATCH_ROOM.get(doId);

  await stub.fetch('http://dummy/init-deck', {
    method: 'POST',
    body: JSON.stringify({ deck }),
  });

  return c.json({
    success: true,
    redirectTo: `/game/${code}`,
    playerCount: lobby.players.length,
    trackCount: deck?.length ?? 0,
  });
});

// ─── Categories ───

api.get('/categories', async (c) => {
  const hasHistory = c.req.query('history') === 'true';
  const categories = getAvailableCategories(hasHistory);
  return c.json({ categories });
});

api.post('/categories/validate', async (c) => {
  const { category, playerIds } = await c.req.json<{ category: string; playerIds: string[] }>();
  const result = await validateCategoryEligibility(category, playerIds, false);
  return c.json(result);
});

// ─── Catalog ───

api.get('/catalog/search', async (c) => {
  const query = c.req.query('q');
  const limit = parseInt(c.req.query('limit') || '10', 10);

  if (!query || query.trim().length === 0) {
    return c.json({ error: 'Query parameter "q" is required' }, 400);
  }

  const tracks = await catalogService.searchTracks(query, limit);
  return c.json({ tracks, provider: catalogService.getPrimaryProvider().name });
});

api.get('/catalog/track/:id', async (c) => {
  const id = c.req.param('id');
  const track = await catalogService.getTrack(id);

  if (!track) return c.json({ error: 'Track not found' }, 404);

  return c.json(track);
});

/**
 * Artist suggestions for the guess inputs. Proxied because Deezer sends no
 * CORS headers; iTunes is not used since it rate-limits Worker IPs. Answers
 * are cached at the edge, and any failure is just "no suggestions".
 */
// Song suggestions for the snippet guess field (Deezer has no CORS, so the
// worker proxies). Typing an artist lists their songs; title_short drops
// version suffixes like "(Remastered 2011)" so a pick matches the card title.
api.get('/search/tracks', async (c) => {
  const q = (c.req.query('q') ?? '').trim();
  if (q.length < 2) return c.json({ tracks: [] });
  try {
    const res = await fetch(
      `https://api.deezer.com/search?q=${encodeURIComponent(q.slice(0, 80))}&limit=8`,
      { cf: { cacheTtl: 86_400, cacheEverything: true } }
    );
    if (!res.ok) return c.json({ tracks: [] });
    const data = await res.json() as {
      data?: Array<{ id: number; title: string; title_short?: string; artist?: { name?: string }; album?: { cover_small?: string } }>;
    };
    const tracks = (data.data ?? [])
      .filter((t) => t.artist?.name)
      .map((t) => ({
        id: String(t.id),
        artist: t.artist!.name!,
        title: t.title_short || t.title,
        cover: t.album?.cover_small ?? null,
      }));
    return c.json({ tracks });
  } catch (err) {
    console.warn('[search/tracks] lookup failed:', err);
    return c.json({ tracks: [] });
  }
});

api.get('/catalog/providers', async (c) => {
  return c.json({ providers: catalogService.getAvailableProviders() });
});

// ─── Game commands (HTTP REST — reliable single-player path) ───

async function sendToDO(env: Env, lobbyId: string, path: string, body: unknown, method = 'POST'): Promise<Response> {
  const doId = env.MATCH_ROOM.idFromName(lobbyId);
  const stub = env.MATCH_ROOM.get(doId);
  const url = `http://do/${path}`;
  return stub.fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
}

api.post('/games/:code/start', async (c) => {
  const code = c.req.param('code');
  const lobby = await getLobbyByCode(code);
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  // The lobby start already seeded a deck in the common flow. Rebuilding it
  // here would throw that deck away and re-run every provider lookup, so only
  // build when nothing is seeded (solo / direct-URL entry, or an evicted DO).
  const info = await sendToDO(c.env, lobby.id, 'deck-info', undefined, 'GET')
    .then((res) => res.json() as Promise<{ seeded: number; matchStarted: boolean }>)
    .catch(() => ({ seeded: 0, matchStarted: false }));

  if (!info.seeded && !info.matchStarted) {
    const deck = await buildDeck(c.env, lobby);
    // Without a deck the match would deal the mock songs, which nobody in
    // the lobby has listened to.
    if (!deck?.length && lobby.settings.gameMode === 'listener') {
      return c.json({ error: 'Zu wenige Songs in euren Spotify-Histories für „Wessen Song?“' }, 400);
    }
    await sendToDO(c.env, lobby.id, 'init-deck', { deck });
  }

  const res = await sendToDO(c.env, lobby.id, 'command', {
    type: 'start_match',
    payload: {
      players: lobby.players.map((p) => ({ id: p.id, name: p.name, avatar: p.avatar })),
      totalRounds: lobby.settings.totalRounds,
      recentGroup: recentGroupKey(lobby),
      settings: {
        // Lobbies created before game modes existed have no gameMode
        gameMode: lobby.settings.gameMode ?? 'timeline',
        guessMode: lobby.settings.guessMode ?? 'type',
        answerTimeSec: lobby.settings.answerTimeSec ?? 0,
      },
    },
  });
  const result = await res.json();
  return c.json(result);
});

api.post('/games/:code/draw', async (c) => {
  const code = c.req.param('code');
  const lobby = await getLobbyByCode(code);
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  const body = await c.req.json<{ playerId?: string }>().catch(() => ({} as { playerId?: string }));
  const res = await sendToDO(c.env, lobby.id, 'command', {
    type: 'draw_card',
    payload: { playerId: body.playerId || 'local-player', lobbyId: lobby.id },
  });
  const result = await res.json();
  return c.json(result);
});

/**
 * The guesser confirms the round reveal; the turn advances only now.
 */
api.post('/games/:code/resolve', async (c) => {
  const code = c.req.param('code');
  const lobby = await getLobbyByCode(code);
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  const body = await c.req.json<{ playerId?: string }>().catch(() => ({} as { playerId?: string }));
  const res = await sendToDO(c.env, lobby.id, 'command', {
    type: 'resolve_turn',
    payload: { playerId: body.playerId || 'local-player' },
  });
  const result = await res.json();
  return c.json(result);
});

/**
 * Active player controls audio playback; spectators follow via /state.
 */
api.post('/games/:code/playback', async (c) => {
  const code = c.req.param('code');
  const lobby = await getLobbyByCode(code);
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  const body = await c.req.json();
  const res = await sendToDO(c.env, lobby.id, 'playback', body);
  const result = await res.json();
  return c.json(result);
});

/**
 * Active player broadcasts what they're typing; spectators see it via /state.
 */
api.post('/games/:code/live-input', async (c) => {
  const code = c.req.param('code');
  const lobby = await getLobbyByCode(code);
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  const body = await c.req.json();
  const res = await sendToDO(c.env, lobby.id, 'live-input', body);
  const result = await res.json();
  return c.json(result);
});

api.post('/games/:code/guess', async (c) => {
  const code = c.req.param('code');
  const lobby = await getLobbyByCode(code);
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  const body = await c.req.json();
  const res = await sendToDO(c.env, lobby.id, 'command', {
    type: 'submit_guess',
    payload: body,
  });
  const result = await res.json();
  return c.json(result);
});

/**
 * Buzzer mode: a player buzzes to answer the current song. The first buzz
 * wins the answer window; players who already missed this song can't buzz.
 */
api.post('/games/:code/buzz', async (c) => {
  const code = c.req.param('code');
  const lobby = await getLobbyByCode(code);
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  const body = await c.req.json<{ playerId?: string }>().catch(() => ({} as { playerId?: string }));
  const res = await sendToDO(c.env, lobby.id, 'command', {
    type: 'buzz',
    payload: { playerId: body.playerId },
  });
  const result = await res.json();
  return c.json(result);
});

/** Buzz winner answers — artist AND title must both be right for the point. */
api.post('/games/:code/buzzer-answer', async (c) => {
  const code = c.req.param('code');
  const lobby = await getLobbyByCode(code);
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  const body = await c.req.json<{ playerId?: string; artist?: string; title?: string }>()
    .catch(() => ({} as Record<string, never>));
  const res = await sendToDO(c.env, lobby.id, 'command', {
    type: 'buzzer_answer',
    payload: { playerId: body.playerId, artist: body.artist ?? '', title: body.title ?? '' },
  });
  const result = await res.json();
  return c.json(result);
});

/** Snippet mode: a player's guess for the current stage (or a pass). */
api.post('/games/:code/snippet-guess', async (c) => {
  const code = c.req.param('code');
  const lobby = await getLobbyByCode(code);
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  const body = await c.req.json<{ playerId?: string; artist?: string; title?: string; pass?: boolean }>()
    .catch(() => ({} as Record<string, never>));
  const res = await sendToDO(c.env, lobby.id, 'command', {
    type: 'snippet_guess',
    payload: { playerId: body.playerId, artist: body.artist ?? '', title: body.title ?? '', pass: !!body.pass },
  });
  const result = await res.json();
  return c.json(result);
});

/** Listener mode: a player votes for who of the lobby listens to the song the most. */
api.post('/games/:code/listener-vote', async (c) => {
  const code = c.req.param('code');
  const lobby = await getLobbyByCode(code);
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  const body = await c.req.json<{ playerId?: string; targetId?: string }>()
    .catch(() => ({} as Record<string, never>));
  const res = await sendToDO(c.env, lobby.id, 'command', {
    type: 'listener_vote',
    payload: { playerId: body.playerId, targetId: body.targetId },
  });
  const result = await res.json();
  return c.json(result);
});

/** Speak mode: a non-active player votes whether artist/title were said correctly. */
api.post('/games/:code/vote', async (c) => {
  const code = c.req.param('code');
  const lobby = await getLobbyByCode(code);
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  const body = await c.req.json<{ playerId?: string; artistOk?: boolean; titleOk?: boolean }>().catch(() => ({} as Record<string, never>));
  const res = await sendToDO(c.env, lobby.id, 'command', {
    type: 'vote_reveal',
    payload: { playerId: body.playerId, artistOk: !!body.artistOk, titleOk: !!body.titleOk },
  });
  const result = await res.json();
  return c.json(result);
});

api.get('/games/:code/state', async (c) => {
  const code = c.req.param('code');
  const lobby = await getLobbyByCode(code);
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  const res = await sendToDO(c.env, lobby.id, 'state', undefined, 'GET');
  const result = await res.json();
  return c.json(result);
});

// ─── WebSocket relay endpoint ───

api.get('/ws/:lobbyCode', async (c) => {
  const lobbyCode = c.req.param('lobbyCode');
  // Look up by CODE (not UUID) — the frontend sends the 4-letter code
  const lobby = await getLobbyByCode(lobbyCode);

  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  // Upgrade to WebSocket handled by Durable Object
  // Use the lobby UUID for the DO namespace (stable, unique)
  const doId = c.env.MATCH_ROOM.idFromName(lobby.id);
  const stub = c.env.MATCH_ROOM.get(doId);

  const upstream = new URL(c.req.url);
  upstream.pathname = `/ws/${lobby.id}`;

  const workerReq = new Request(upstream, {
    headers: Object.fromEntries(c.req.raw.headers),
  });

  return stub.fetch(workerReq);
});

// ─── Player History ───

/**
 * Sync a player's history from Spotify and persist it for the lobby.
 * Requires a valid Spotify user access token (obtained via PKCE in the
 * frontend). Persists to the LobbyRegistry DO so every isolate — and the
 * deck build at match start — sees it.
 */
api.post('/history/sync', async (c) => {
  const { playerId, accessToken, lobbyCode } = await c.req.json<{
    playerId: string; accessToken: string; lobbyCode?: string;
  }>();

  if (!playerId || !accessToken) {
    return c.json({ error: 'playerId and accessToken are required' }, 400);
  }

  // Not on this app's allowlist: the client then tries the next app.
  const registered = await isSpotifyUserRegistered(accessToken).catch(() => true);
  if (!registered) {
    return c.json({
      error: 'Dein Spotify-Konto ist bei dieser App nicht freigeschaltet.',
      code: 'SPOTIFY_NOT_REGISTERED',
    }, 403);
  }

  const provider = new SpotifyHistoryProvider();
  const history = await provider.fetchHistory(playerId, accessToken);
  if (!history) {
    return c.json({ error: 'Spotify sync failed. No tracks found or invalid token.' }, 502);
  }

  if (lobbyCode) {
    const lobby = await getLobbyByCode(lobbyCode);
    if (!lobby) return c.json({ error: 'Lobby not found' }, 404);
    await new DurableObjectHistoryStore(c.env).saveHistory(lobby.id, playerId, history.tracks);
  }

  return c.json({
    playerId: history.playerId,
    tracks: history.tracks.length,
    // Full track list so the client can cache it and re-import it into
    // future lobbies without a fresh OAuth round trip.
    trackList: history.tracks,
    syncedAt: history.syncedAt,
    source: history.source,
  });
});

/**
 * Import a previously synced (client-cached) history into a lobby.
 * Lets players skip the OAuth round trip when they join a new lobby.
 */
api.post('/history/import-cached', async (c) => {
  const { playerId, lobbyCode, tracks } = await c.req.json<{
    playerId: string; lobbyCode: string; tracks: HistoryTrack[];
  }>();

  if (!playerId || !lobbyCode || !tracks?.length) {
    return c.json({ error: 'playerId, lobbyCode and tracks[] are required' }, 400);
  }

  const lobby = await getLobbyByCode(lobbyCode);
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  // Client-supplied, so bounded (one DO value, read on every lobby poll).
  // Uploaded Spotify data is ranked by play count and may be bigger than a
  // sync, which the Web API limits anyway.
  const capped = tracks.slice(0, MAX_IMPORTED_TRACKS);
  await new DurableObjectHistoryStore(c.env).saveHistory(lobby.id, playerId, capped);
  return c.json({ success: true, tracks: capped.length });
});

/** A player takes their history (sync or upload) back out of the lobby. */
api.post('/history/remove', async (c) => {
  const { playerId, lobbyCode } = await c.req.json<{ playerId: string; lobbyCode: string }>();
  if (!playerId || !lobbyCode) return c.json({ error: 'playerId and lobbyCode are required' }, 400);

  const lobby = await getLobbyByCode(lobbyCode);
  if (!lobby) return c.json({ error: 'Lobby not found' }, 404);

  await new DurableObjectHistoryStore(c.env).deleteHistory(lobby.id, playerId);
  return c.json({ success: true });
});

/**
 * Import manually uploaded tracks as player history.
 * Accepts an array of tracks with title, artist, album (optional), playedAt.
 */
api.post('/history/import', async (c) => {
  const { playerId, tracks } = await c.req.json<{
    playerId: string;
    tracks: Omit<HistoryTrack, 'source'>[];
  }>();

  if (!playerId || !tracks?.length) {
    return c.json({ error: 'playerId and tracks[] are required' }, 400);
  }

  const history = await historyService.importTracks(playerId, tracks);

  return c.json({
    playerId: history.playerId,
    tracks: history.tracks.length,
    syncedAt: history.syncedAt,
    source: history.source,
  });
});

/**
 * Get cached history summary for a player.
 */
api.get('/history/:playerId', (c) => {
  const playerId = c.req.param('playerId');
  const history = historyService.getHistory(playerId);

  if (!history) {
    return c.json({ error: 'No history found for this player. Sync or import first.' }, 404);
  }

  return c.json({
    playerId: history.playerId,
    tracks: history.tracks.length,
    syncedAt: history.syncedAt,
    source: history.source,
  });
});

/**
 * Get unique artists from multiple players' history.
 * Used by category-service to determine which tracks to select.
 */
api.post('/history/artists', async (c) => {
  const { playerIds } = await c.req.json<{ playerIds: string[] }>();

  if (!playerIds?.length) {
    return c.json({ error: 'playerIds[] is required' }, 400);
  }

  const artists = historyService.getUniqueArtists(playerIds);
  return c.json({ playerIds, artists: artists.length, names: artists });
});

export default api;