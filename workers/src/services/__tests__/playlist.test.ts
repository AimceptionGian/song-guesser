import { describe, it, expect, vi, afterEach } from 'vitest';
import api from '../../routes/api';
import { LobbyRegistry } from '../../durable-objects/lobby-registry';
import { createLobby, setPlayerToken } from '../lobby-service';
import { parsePlaylistLink } from '../playlist-service';
import { buildDeck, pickByYear } from '../deck-service';
import { getCategoryAvailability } from '../category-service';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(protected ctx: any, protected env: any) {}
  },
}));

afterEach(() => { vi.unstubAllGlobals(); });

/** Env with a real LobbyRegistry on in-memory storage. */
function makeEnv() {
  const store = new Map<string, unknown>();
  const storage = {
    get: async (k: string) => store.get(k),
    put: async (k: string, v: unknown) => { store.set(k, v); },
    delete: async (k: string) => store.delete(k),
    list: async ({ prefix }: { prefix: string }) => new Map([...store].filter(([k]) => k.startsWith(prefix))),
  };
  const registry = new LobbyRegistry({ storage } as any, {} as any);
  return {
    LOBBY_REGISTRY: {
      idFromName: () => 'global',
      get: () => ({ fetch: (url: string, init: RequestInit) => registry.fetch(new Request(url, init)) }),
    },
  } as any;
}

const SPOTIFY_ID = '37i9dQZF1DX4UtSsGT1Sbe';

function spotifyPage(name: string, count: number, prefix = name) {
  const trackList = Array.from({ length: count }, (_, i) => ({
    uri: `spotify:track:${prefix}${i}`, title: `${prefix} Song ${i}`, subtitle: `${prefix} Band ${i},\u00a0Other`,
  }));
  const data = { props: { pageProps: { state: { data: { entity: { name, coverArt: { sources: [{ url: 'https://img' }] }, trackList } } } } } };
  return new Response(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`);
}

const deezerList = (count: number) => Response.json({
  title: 'Deezer Mix',
  picture_medium: 'https://img',
  tracks: { data: Array.from({ length: count }, (_, i) => ({ id: i + 1, title: `D ${i}`, artist: { name: `DA ${i}` } })) },
});

async function setup() {
  const env = makeEnv();
  const lobby = await createLobby('host', 'Host', 'x');
  await setPlayerToken(lobby.id, 'host', 'secret');
  const post = async (path: string, body: object) => {
    const res = await api.request(`/lobbies/${lobby.code}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }, env);
    return { status: res.status, body: (await res.json()) as any };
  };
  const add = (url: string) => post('/playlists', { hostId: 'host', token: 'secret', url });
  const view = async () => (await api.request(`/lobbies/${lobby.code}`, {}, env)).json() as Promise<any>;
  return { env, lobby, post, add, view };
}

describe('playlist links', () => {
  it('accepts share links with ?si= and /intl-de/', () => {
    for (const url of [
      `https://open.spotify.com/playlist/${SPOTIFY_ID}?si=abc123`,
      `https://open.spotify.com/intl-de/playlist/${SPOTIFY_ID}`,
      `spotify:playlist:${SPOTIFY_ID}`,
    ]) expect(parsePlaylistLink(url)).toEqual({ source: 'spotify', id: SPOTIFY_ID });
    expect(parsePlaylistLink('https://www.deezer.com/de/playlist/908622995')).toEqual({ source: 'deezer', id: '908622995' });
  });

  it('rejects everything else', () => {
    for (const url of [
      '', 'hallo', `https://evil.example/?u=open.spotify.com/playlist/${SPOTIFY_ID}`,
      `https://open.spotify.com/track/${SPOTIFY_ID}`, 'https://deezer.com/album/1',
    ]) expect(parsePlaylistLink(url)).toBeNull();
  });
});

describe('playlist routes', () => {
  it('adds and removes playlists; the lobby shows cards but no songs', async () => {
    const { add, post, view } = await setup();
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.includes('spotify') ? spotifyPage('Hits', 12) : deezerList(8)));

    expect((await add(`https://open.spotify.com/playlist/${SPOTIFY_ID}`)).status).toBe(200);
    expect((await add('https://deezer.com/playlist/5')).status).toBe(200);
    let lobby = await view();
    expect(lobby.playlists.map((p: any) => [p.name, p.songCount, p.image])).toEqual([
      ['Hits', 12, 'https://img'], ['Deezer Mix', 8, 'https://img'],
    ]);
    expect(JSON.stringify(lobby)).not.toContain('Song 1');
    expect(lobby.categoryAvailability.playlists).toMatchObject({ eligible: true, totalSongs: 20 });

    await post('/playlists/remove', { hostId: 'host', token: 'secret', source: 'spotify', id: SPOTIFY_ID });
    lobby = await view();
    expect(lobby.playlists).toHaveLength(1);
    expect(lobby.categoryAvailability.playlists).toMatchObject({ eligible: false, reason: 'Zu wenige Songs: 8 von mind. 10' });
  });

  it('refuses bad links, missing playlists, duplicates and a sixth one', async () => {
    const { add } = await setup();
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.endsWith('/99') ? Response.json({ error: { code: 800 } }) : deezerList(3)));

    expect((await add('nope')).status).toBe(400);
    expect((await add('https://deezer.com/playlist/99')).body.error).toContain('nicht gefunden');
    for (const id of [1, 2, 3, 4, 5]) expect((await add(`https://deezer.com/playlist/${id}`)).status).toBe(200);
    expect((await add('https://deezer.com/playlist/1')).body.error).toContain('schon dabei');
    expect((await add('https://deezer.com/playlist/6')).body.error).toContain('Mehr als 5');
  });

  it('only lets the host change them', async () => {
    const { post } = await setup();
    const url = 'https://deezer.com/playlist/1';
    expect((await post('/playlists', { hostId: 'host', token: 'wrong', url })).status).toBe(403);
    expect((await post('/playlists', { url })).status).toBe(403);
    expect((await post('/playlists/remove', { hostId: 'host', source: 'deezer', id: '1' })).status).toBe(403);
  });

  it('does not start with too few songs', async () => {
    const { add, post } = await setup();
    vi.stubGlobal('fetch', vi.fn(async () => deezerList(3)));
    await add('https://deezer.com/playlist/1');
    await post('/category', { category: 'playlists' });
    const res = await post('/start', {});
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('3 von mind. 10');
  });
});

describe('playlist deck', () => {
  it('deals playlists of 20 and 100 songs the same share', async () => {
    const { env, lobby, add } = await setup();
    const big = 'B'.repeat(22);
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.includes(big) ? spotifyPage('big', 100) : spotifyPage('small', 20)));
    await add(`https://open.spotify.com/playlist/${SPOTIFY_ID}`);
    await add(`https://open.spotify.com/playlist/${big}`);

    const deck = (await buildDeck(env, { ...lobby, category: 'playlists' }))!;
    const small = deck.filter((c) => c.id.startsWith('small')).length;
    expect(deck).toHaveLength(20);
    expect(Math.abs(small - (deck.length - small))).toBeLessThanOrEqual(1);
    expect(deck.every((c) => c.yearUnknown)).toBe(true);
  });
});

describe('years in the deck', () => {
  it('takes new years before repeated ones', () => {
    const years = [1990, 1990, 1990, 1991, 1992];
    expect(pickByYear(years, (y) => y, 3, new Map())).toEqual([1990, 1991, 1992]);
    expect(pickByYear(years, (y) => y, 3)).toEqual([1990, 1990, 1990]);
  });

  it('reports the number of different years only when all are known', () => {
    const track = (i: number, year?: number) => ({ id: `${i}`, title: `T${i}`, artist: `A${i}`, playedAt: '', source: 'upload' as const, year });
    const known = Array.from({ length: 12 }, (_, i) => track(i, 2000 + (i % 3)));
    expect(getCategoryAvailability({ p: known }, ['p']).heard_by_any.distinctYears).toBe(3);
    expect(getCategoryAvailability({ p: [...known, track(99)] }, ['p']).heard_by_any.distinctYears).toBeUndefined();
  });
});
