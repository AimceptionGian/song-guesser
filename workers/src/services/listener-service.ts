import type { HistoryTrack } from '../adapters/history-provider';
import type { SongListener } from '../types';
import type { CategoryAvailability } from './category-service';
import { songKey } from './song-key';

// "Wessen Song?" needs someone to guess between, and enough songs that the
// match doesn't end after a few rounds (its deck is never topped up with
// curated songs, which have no listeners).
export const MIN_LISTENER_PLAYERS = 2;
export const MIN_LISTENER_POOL = 10;

// Weight for tracks synced before HistoryTrack.weight existed: a top track
// counts like a mid-ranked one in a single time range, anything else like a
// liked song.
const LEGACY_TOP_WEIGHT = 60;
const LEGACY_WEIGHT = 10;

/** How much a player listens to a history track (see HistoryTrack.weight). */
export function listenWeight(t: HistoryTrack): number {
  if (typeof t.weight === 'number' && t.weight > 0) return t.weight;
  return t.isTop ? LEGACY_TOP_WEIGHT : LEGACY_WEIGHT;
}

export interface ListenerSong {
  track: HistoryTrack;
  /** Everyone in the lobby who has the song in their history, most-listened first. */
  listeners: SongListener[];
}

/**
 * Every song in at least one lobby player's history, with who listens to it
 * and how much. Songs are matched by songKey, so the same recording from
 * different releases counts as one song.
 */
export function buildListenerPool(
  histories: Record<string, HistoryTrack[]>,
  playerIds: string[]
): ListenerSong[] {
  const byKey = new Map<string, ListenerSong>();
  for (const playerId of playerIds) {
    const best = new Map<string, number>();
    for (const t of histories[playerId] ?? []) {
      const key = songKey(t.artist, t.title);
      const weight = listenWeight(t);
      if ((best.get(key) ?? 0) >= weight) continue;
      best.set(key, weight);
      if (!byKey.has(key)) byKey.set(key, { track: t, listeners: [] });
    }
    for (const [key, weight] of best) {
      byKey.get(key)!.listeners.push({ playerId, weight });
    }
  }
  const songs = Array.from(byKey.values());
  for (const s of songs) s.listeners.sort((a, b) => b.weight - a.weight);
  return songs;
}

/** Whether the lobby can play "Wessen Song?" right now, and why not. */
export function getListenerAvailability(
  histories: Record<string, HistoryTrack[]>,
  playerIds: string[]
): CategoryAvailability {
  const synced = playerIds.filter((pid) => histories[pid]?.length);
  const totalSongs = buildListenerPool(histories, playerIds).length;
  if (synced.length < MIN_LISTENER_PLAYERS) {
    return {
      eligible: false,
      totalSongs,
      reason: `Mindestens ${MIN_LISTENER_PLAYERS} Spieler müssen Spotify verbinden (${synced.length}/${MIN_LISTENER_PLAYERS})`,
    };
  }
  if (totalSongs < MIN_LISTENER_POOL) {
    return { eligible: false, totalSongs, reason: `Zu wenige Songs in euren Histories (${totalSongs}/${MIN_LISTENER_POOL})` };
  }
  return { eligible: true, totalSongs };
}

/**
 * Order the pool so the answer varies: songs are dealt round-robin by top
 * listener, otherwise the player with the biggest history would be the
 * answer nearly every round. `order` ranks each listener's songs (fresh
 * first); the result is in play order, first song first.
 */
export function balanceByTopListener(songs: ListenerSong[], order: (s: ListenerSong[]) => ListenerSong[]): ListenerSong[] {
  const byTop = new Map<string, ListenerSong[]>();
  for (const s of songs) {
    const top = s.listeners[0]?.playerId;
    if (!top) continue;
    byTop.set(top, [...(byTop.get(top) ?? []), s]);
  }
  const queues = Array.from(byTop.values()).map(order);
  const out: ListenerSong[] = [];
  for (let i = 0; queues.some((q) => i < q.length); i++) {
    // Each pass is shuffled, so the answer can't be predicted from the
    // previous rounds' order.
    out.push(...shuffled(queues.map((q) => q[i]).filter((s): s is ListenerSong => !!s)));
  }
  return out;
}

function shuffled<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
