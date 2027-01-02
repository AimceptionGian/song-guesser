import type { HistoryTrack } from '../adapters/history-provider';
import { songKey } from './song-key';

export type PlaylistSource = 'spotify' | 'deezer';

export interface PlaylistRef {
  source: PlaylistSource;
  id: string;
}

/** A playlist as kept with the lobby. */
export interface StoredPlaylist extends PlaylistRef {
  name: string;
  image: string | null;
  tracks: PlaylistTrack[];
}

/** What clients see: never the songs themselves (spoilers). */
export interface PlaylistSummary extends PlaylistRef {
  name: string;
  image: string | null;
  songCount: number;
}

export const MAX_PLAYLISTS = 5;
// Deezer playlists can be huge; Spotify's embed page stops at 100 anyway
const MAX_PLAYLIST_TRACKS = 500;

/**
 * Accept only links to a public Spotify or Deezer playlist. Only the id taken
 * from here is ever used in a request, never the entered URL.
 */
export function parsePlaylistLink(input: string): PlaylistRef | null {
  const text = input.trim();
  const spotify = text.match(
    /^(?:spotify:playlist:|(?:https?:\/\/)?open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?playlist\/)([A-Za-z0-9]{22})(?:[/?#]\S*)?$/i
  );
  if (spotify) return { source: 'spotify', id: spotify[1] };
  const deezer = text.match(
    /^(?:https?:\/\/)?(?:www\.)?deezer\.com\/(?:[a-z]{2}\/)?playlist\/(\d{1,15})(?:[/?#]\S*)?$/i
  );
  if (deezer) return { source: 'deezer', id: deezer[1] };
  return null;
}

export function fetchPlaylist(ref: PlaylistRef): Promise<FetchedPlaylist | null> {
  return ref.source === 'spotify' ? fetchSpotifyPlaylist(ref.id) : fetchDeezerPlaylist(ref.id);
}

interface DeezerPlaylist {
  error?: { code?: number };
  title?: string;
  picture_medium?: string;
  tracks?: { data?: Array<{ id?: number; title?: string; title_short?: string; artist?: { name?: string } }> };
}

/** Same contract as fetchSpotifyPlaylist, via Deezer's public API. */
export async function fetchDeezerPlaylist(id: string): Promise<FetchedPlaylist | null> {
  const res = await fetch(`https://api.deezer.com/playlist/${id}`);
  if (!res.ok) throw new Error(`Deezer answered ${res.status}`);
  const body = (await res.json()) as DeezerPlaylist;
  // Errors come with status 200: 800 = no such data, 200 = not permitted
  if (body.error) {
    if (body.error.code === 800 || body.error.code === 200) return null;
    throw new Error(`Deezer error ${body.error.code}`);
  }
  return {
    name: body.title ?? 'Playlist',
    image: body.picture_medium ?? null,
    tracks: (body.tracks?.data ?? []).flatMap((t) => {
      const title = t.title_short || t.title;
      if (!t.id || !title || !t.artist?.name) return [];
      return [{ id: `deezer-${t.id}`, title, artist: t.artist.name }];
    }).slice(0, MAX_PLAYLIST_TRACKS),
  };
}

export function summarizePlaylists(playlists: StoredPlaylist[]): PlaylistSummary[] {
  return playlists.map(({ tracks, ...rest }) => ({ ...rest, songCount: tracks.length }));
}

/** The playlists in the shape the deck builder deals from, one list per playlist. */
export function playlistLists(playlists: StoredPlaylist[]): Record<string, HistoryTrack[]> {
  return Object.fromEntries(playlists.map((p) => [
    `${p.source}:${p.id}`,
    p.tracks.map((t): HistoryTrack => ({ ...t, playedAt: '', source: 'upload' })),
  ]));
}

/** All songs of all playlists, each only once. */
export function playlistPool(playlists: StoredPlaylist[]): HistoryTrack[] {
  const byKey = new Map<string, HistoryTrack>();
  for (const t of Object.values(playlistLists(playlists)).flat()) {
    const key = songKey(t.artist, t.title);
    if (!byKey.has(key)) byKey.set(key, t);
  }
  return Array.from(byKey.values());
}

/** A song as read from a public playlist. Playlists carry no release years. */
export interface PlaylistTrack {
  id: string;
  title: string;
  artist: string;
}

export interface FetchedPlaylist {
  name: string;
  image: string | null;
  tracks: PlaylistTrack[];
}

interface SpotifyEmbedEntity {
  name?: string;
  coverArt?: { sources?: Array<{ url?: string }> };
  trackList?: Array<{ uri?: string; title?: string; subtitle?: string }>;
}

const USER_AGENT = 'Mozilla/5.0 (compatible; SongGuesser/1.0)';

/**
 * Read a public Spotify playlist from its embed page. Unofficial: no login,
 * at most 100 songs. Returns null when the playlist doesn't exist or is
 * private, and throws when Spotify itself can't be read (blocked, page
 * layout changed). `id` must come from a validated link.
 */
export async function fetchSpotifyPlaylist(id: string): Promise<FetchedPlaylist | null> {
  const res = await fetch(`https://open.spotify.com/embed/playlist/${id}`, {
    headers: { 'User-Agent': USER_AGENT },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Spotify answered ${res.status}`);

  const json = (await res.text()).match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!json) throw new Error('Spotify page without data');
  const entity = (
    JSON.parse(json) as { props?: { pageProps?: { state?: { data?: { entity?: SpotifyEmbedEntity } } } } }
  ).props?.pageProps?.state?.data?.entity;
  if (!entity?.trackList) return null;

  return {
    name: entity.name ?? 'Playlist',
    image: entity.coverArt?.sources?.[0]?.url ?? null,
    tracks: entity.trackList.flatMap((t) => {
      const trackId = t.uri?.startsWith('spotify:track:') ? t.uri.slice('spotify:track:'.length) : null;
      if (!trackId || !t.title || !t.subtitle) return [];
      // Several artists are separated by a comma and a non-breaking space
      return [{ id: trackId, title: t.title, artist: t.subtitle.replace(/\u00a0/g, ' ') }];
    }),
  };
}
