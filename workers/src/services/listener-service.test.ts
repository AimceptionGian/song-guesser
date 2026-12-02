import { describe, it, expect } from 'vitest';
import type { HistoryTrack } from '../adapters/history-provider';
import { mergeHistoryTracks } from '../adapters/spotify-history-provider';
import {
  buildListenerPool, getListenerAvailability, balanceByTopListener, listenWeight, MIN_LISTENER_POOL,
} from './listener-service';

const track = (artist: string, title: string, extra: Partial<HistoryTrack> = {}): HistoryTrack => ({
  id: `${artist}-${title}`, artist, title, playedAt: '', source: 'spotify', ...extra,
});

describe('listener weights', () => {
  it('merging a sync adds up the weights of every source', () => {
    const merged = mergeHistoryTracks(
      [track('Queen', 'Bohemian Rhapsody', { isTop: true, weight: 99 }), track('Queen', 'Bohemian Rhapsody', { isTop: true, weight: 80 })],
      [track('Queen', 'Bohemian Rhapsody - Remastered 2011', { weight: 10 })],
      [track('Queen', 'Bohemian Rhapsody', { weight: 15 })],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ isTop: true, weight: 99 + 80 + 10 + 15 });
  });

  it('histories synced before weights existed fall back to isTop', () => {
    expect(listenWeight(track('a', 'b', { isTop: true }))).toBeGreaterThan(listenWeight(track('a', 'b')));
    expect(listenWeight(track('a', 'b', { weight: 7 }))).toBe(7);
  });
});

describe('buildListenerPool', () => {
  it('collects every listener of a song, most-listened first', () => {
    const pool = buildListenerPool({
      p1: [track('Queen', 'Bohemian Rhapsody', { weight: 20 }), track('ABBA', 'SOS', { weight: 5 })],
      p2: [track('Queen', 'Bohemian Rhapsody', { weight: 150 })],
      outsider: [track('Queen', 'Bohemian Rhapsody', { weight: 999 })],
    }, ['p1', 'p2']);

    const queen = pool.find((s) => s.track.artist === 'Queen')!;
    expect(queen.listeners).toEqual([{ playerId: 'p2', weight: 150 }, { playerId: 'p1', weight: 20 }]);
    expect(pool.find((s) => s.track.artist === 'ABBA')!.listeners).toEqual([{ playerId: 'p1', weight: 5 }]);
  });
});

describe('getListenerAvailability', () => {
  const songs = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => track(prefix, `Song ${i}`));

  it('needs at least two players with a history', () => {
    const result = getListenerAvailability({ p1: songs(30, 'a') }, ['p1', 'p2']);
    expect(result.eligible).toBe(false);
    expect(result.reason).toMatch(/Spotify/);
  });

  it('needs enough songs', () => {
    expect(getListenerAvailability({ p1: songs(3, 'a'), p2: songs(3, 'b') }, ['p1', 'p2']).eligible).toBe(false);
    expect(getListenerAvailability({ p1: songs(MIN_LISTENER_POOL, 'a'), p2: songs(1, 'b') }, ['p1', 'p2']).eligible).toBe(true);
  });
});

describe('balanceByTopListener', () => {
  it('a big history does not make one player the answer every round', () => {
    const pool = buildListenerPool({
      p1: Array.from({ length: 40 }, (_, i) => track('a', `Song ${i}`)),
      p2: Array.from({ length: 4 }, (_, i) => track('b', `Song ${i}`)),
    }, ['p1', 'p2']);
    const order = balanceByTopListener(pool, (s) => s);
    const firstEight = order.slice(0, 8).map((s) => s.listeners[0].playerId);
    expect(firstEight.filter((id) => id === 'p2')).toHaveLength(4);
    expect(order).toHaveLength(44);
  });
});
