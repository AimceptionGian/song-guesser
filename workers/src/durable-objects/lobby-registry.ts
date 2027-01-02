import { DurableObject } from 'cloudflare:workers';
import type { Lobby } from '../types';
import type { HistoryTrack } from '../adapters/history-provider';
import type { StoredPlaylist } from '../services/playlist-service';
import { MAX_PLAYLISTS } from '../services/playlist-service';
import type { Env } from '../env';

// ─── Recently played songs (cross-match repeat protection) ───
// One list per group of players (see recentGroupKey), ordered oldest →
// newest, so the deck builder can rank candidates least-recently-played-
// first. Lives here rather than in a MatchRoom because it has to outlive a
// single match and lobby: the same group meets again in new lobbies, and
// that is exactly when players noticed the same songs coming back. Only
// songs actually drawn are recorded (by the MatchRoom), not whole decks.
const RECENT_PICKS_PREFIX = 'recent-picks:';
// Many evenings' worth of drawn songs. Deliberately smaller than the
// curated pool so there is always something genuinely fresh to draw.
const RECENT_PICKS_MAX = 300;
const RECENT_PICKS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface RecentPick {
  key: string;
  at: number;
}

/**
 * LobbyRegistry — single global Durable Object instance holding every lobby.
 *
 * Lobbies previously lived in a per-isolate in-memory Map, but Cloudflare
 * routes different requests to different isolates (different colos, or a
 * fresh isolate after eviction). Two players joining from different devices
 * — the normal multiplayer case — could easily hit different isolates, so
 * "create lobby" and "join lobby" saw different, empty Maps and the join
 * failed with "Lobby not found". A Durable Object is addressed by a stable
 * name and Cloudflare guarantees a single active instance for that name
 * worldwide, so every request lands on the same storage.
 */
export class LobbyRegistry extends DurableObject {
  private storage: DurableObjectState['storage'];

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.storage = ctx.storage;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    switch (url.pathname) {
      case '/findById': {
        const { id } = (await request.json()) as { id: string };
        const lobby = (await this.storage.get<Lobby>(`lobby:${id}`)) ?? null;
        return Response.json({ lobby });
      }
      case '/findByCode': {
        const { code } = (await request.json()) as { code: string };
        const id = await this.storage.get<string>(`code:${code}`);
        const lobby = id ? ((await this.storage.get<Lobby>(`lobby:${id}`)) ?? null) : null;
        return Response.json({ lobby });
      }
      case '/findAll': {
        const entries = await this.storage.list<Lobby>({ prefix: 'lobby:' });
        return Response.json({ lobbies: Array.from(entries.values()) });
      }
      case '/save': {
        const { lobby } = (await request.json()) as { lobby: Lobby };
        // Codes are immutable once a lobby exists in this app, but guard
        // against a stale code index anyway if that ever changes.
        const existing = await this.storage.get<Lobby>(`lobby:${lobby.id}`);
        if (existing && existing.code !== lobby.code) {
          await this.storage.delete(`code:${existing.code}`);
        }
        await this.storage.put(`lobby:${lobby.id}`, lobby);
        await this.storage.put(`code:${lobby.code}`, lobby.id);
        return Response.json({ ok: true });
      }
      case '/deleteById': {
        const { id } = (await request.json()) as { id: string };
        const lobby = await this.storage.get<Lobby>(`lobby:${id}`);
        await this.storage.delete(`lobby:${id}`);
        if (lobby) await this.storage.delete(`code:${lobby.code}`);
        // Cascade: drop all player histories synced for this lobby
        const histories = await this.storage.list({ prefix: `history:${id}:` });
        for (const key of histories.keys()) {
          await this.storage.delete(key);
        }
        await this.storage.delete(`playlists:${id}`);
        return Response.json({ ok: true });
      }
      // Player listening histories, stored per lobby so the history-based
      // game categories see the same data regardless of which isolate
      // handled the sync request.
      case '/saveHistory': {
        const { lobbyId, playerId, tracks } = (await request.json()) as {
          lobbyId: string; playerId: string; tracks: HistoryTrack[];
        };
        await this.storage.put(`history:${lobbyId}:${playerId}`, tracks);
        return Response.json({ ok: true });
      }
      // A player left or was kicked: their songs must not end up in the
      // lobby's decks any more.
      case '/deleteHistory': {
        const { lobbyId, playerId } = (await request.json()) as { lobbyId: string; playerId: string };
        await this.storage.delete(`history:${lobbyId}:${playerId}`);
        return Response.json({ ok: true });
      }
      case '/getHistories': {
        const { lobbyId } = (await request.json()) as { lobbyId: string };
        const prefix = `history:${lobbyId}:`;
        const entries = await this.storage.list<HistoryTrack[]>({ prefix });
        const histories: Record<string, HistoryTrack[]> = {};
        for (const [key, tracks] of entries) {
          histories[key.slice(prefix.length)] = tracks;
        }
        return Response.json({ histories });
      }
      // The lobby's playlists (song source of the "Playlists" category).
      // Changed here, in one request, so two quick adds can't lose one.
      case '/getPlaylists': {
        const { lobbyId } = (await request.json()) as { lobbyId: string };
        const playlists = (await this.storage.get<StoredPlaylist[]>(`playlists:${lobbyId}`)) ?? [];
        return Response.json({ playlists });
      }
      case '/addPlaylist': {
        const { lobbyId, playlist } = (await request.json()) as { lobbyId: string; playlist: StoredPlaylist };
        const playlists = (await this.storage.get<StoredPlaylist[]>(`playlists:${lobbyId}`)) ?? [];
        if (playlists.some((p) => p.source === playlist.source && p.id === playlist.id)) {
          return Response.json({ result: 'duplicate' });
        }
        if (playlists.length >= MAX_PLAYLISTS) return Response.json({ result: 'full' });
        await this.storage.put(`playlists:${lobbyId}`, [...playlists, playlist]);
        return Response.json({ result: 'ok' });
      }
      case '/removePlaylist': {
        const { lobbyId, source, id } = (await request.json()) as { lobbyId: string; source: string; id: string };
        const playlists = (await this.storage.get<StoredPlaylist[]>(`playlists:${lobbyId}`)) ?? [];
        await this.storage.put(`playlists:${lobbyId}`, playlists.filter((p) => p.source !== source || p.id !== id));
        return Response.json({ ok: true });
      }
      // Songs recently handed out in a deck, so the next deck can prefer
      // ones the group hasn't heard yet. Keys are normalised artist|title
      // (see deck-service), not provider ids, so the same song coming from
      // the chart and from the curated list counts as one.
      case '/getRecentPicks': {
        const { group } = (await request.json()) as { group?: string };
        const picks = await this.loadRecentPicks(group ?? '');
        return Response.json({ keys: picks.map((p) => p.key) });
      }
      case '/rememberPicks': {
        const { group, keys } = (await request.json()) as { group?: string; keys: string[] };
        if (keys?.length) {
          const now = Date.now();
          const fresh = new Set(keys);
          // Re-picking a song moves it to the newest end rather than
          // keeping its old position, so the ranking stays a true LRU.
          const kept = (await this.loadRecentPicks(group ?? '')).filter((p) => !fresh.has(p.key));
          const merged = [...kept, ...keys.map((key) => ({ key, at: now }))];
          await this.storage.put(RECENT_PICKS_PREFIX + (group ?? ''), merged.slice(-RECENT_PICKS_MAX));
        }
        return Response.json({ ok: true });
      }
      default:
        return new Response('Not found', { status: 404 });
    }
  }

  /** Stored picks, oldest first, with expired entries dropped. */
  private async loadRecentPicks(group: string): Promise<RecentPick[]> {
    const stored = (await this.storage.get<RecentPick[]>(RECENT_PICKS_PREFIX + group)) ?? [];
    const cutoff = Date.now() - RECENT_PICKS_TTL_MS;
    return stored.filter((p) => p.at > cutoff);
  }
}
