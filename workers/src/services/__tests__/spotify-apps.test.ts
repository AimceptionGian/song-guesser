import { spotifyClientIds, isSpotifyUserRegistered } from '../spotify-apps';

describe('spotifyClientIds', () => {
  it('is just SPOTIFY_CLIENT_ID without a list', () => {
    expect(spotifyClientIds({ SPOTIFY_CLIENT_ID: 'a' })).toEqual(['a']);
  });

  it('is empty without any id', () => {
    expect(spotifyClientIds({})).toEqual([]);
  });

  it('keeps the list order and trims blanks', () => {
    expect(spotifyClientIds({ SPOTIFY_CLIENT_IDS: ' b , c,,' })).toEqual(['b', 'c']);
  });

  it('puts SPOTIFY_CLIENT_ID first when the list lacks it', () => {
    expect(spotifyClientIds({ SPOTIFY_CLIENT_ID: 'a', SPOTIFY_CLIENT_IDS: 'b,c' })).toEqual(['a', 'b', 'c']);
  });

  it('respects the list position of SPOTIFY_CLIENT_ID and drops duplicates', () => {
    expect(spotifyClientIds({ SPOTIFY_CLIENT_ID: 'a', SPOTIFY_CLIENT_IDS: 'b,a,b' })).toEqual(['b', 'a']);
  });
});

describe('isSpotifyUserRegistered', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('is false when /me answers 403 (not on the allowlist)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 403 }));
    expect(await isSpotifyUserRegistered('t')).toBe(false);
  });

  it('is true when /me answers 200', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 200 }));
    expect(await isSpotifyUserRegistered('t')).toBe(true);
  });
});
