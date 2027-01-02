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
