import type { CategoryEligibility } from '../types';
import type { HistoryTrack } from '../adapters/history-provider';
import { songKey } from './song-key';

export interface CategoryDefinition {
  name: string;
  label: string;
  description: string;
  emoji: string;
  requiresHistory: boolean;
  /** Songs come from the playlists the host added to the lobby. */
  requiresPlaylists?: boolean;
}

/** Minimum pool size for a history category to be playable. */
export const MIN_CATEGORY_POOL = 10;

/**
 * heard_by_all is an intersection and naturally much smaller than the other
 * pools, even with songs by shared artists counted in (see
 * buildSharedPools). Its deck is topped up from the songs at least one
 * player knows (see deck-service), so a handful is enough to play it.
 */
export const MIN_SHARED_POOL = 5;

export function minPoolFor(category: string): number {
  return category === 'heard_by_all' ? MIN_SHARED_POOL : MIN_CATEGORY_POOL;
}

export const DEFAULT_CATEGORY = 'random_hits';

const AVAILABLE_CATEGORIES: CategoryDefinition[] = [
  {
    name: 'random_hits',
    label: 'Random Hits',
    description: 'Charts + Klassiker aus allen Jahrzehnten — für alle spielbar',
    emoji: '🎲',
    requiresHistory: false,
  },
  {
    name: 'heard_by_any',
    label: 'Einer kennt ihn',
    description: 'Songs aus der Spotify-History von mindestens einem Spieler',
    emoji: '🙋',
    requiresHistory: true,
  },
  {
    name: 'well_known',
    label: 'Eure Top-Songs',
    description: 'Die Spotify-Top-Tracks der Spieler — Songs, die ihr oft hört',
    emoji: '❤️',
    requiresHistory: true,
  },
  {
    name: 'heard_by_all',
    label: 'Alle kennen ihn',
    description: 'Songs, die alle von euch hören – oder von Interpreten, die alle von euch hören',
    emoji: '👥',
    requiresHistory: true,
  },
  {
    name: 'playlists',
    label: 'Playlists',
    description: 'Songs aus Spotify- oder Deezer-Playlists, die der Host hinzufügt',
    emoji: '🎧',
    requiresHistory: false,
    requiresPlaylists: true,
  },
];

export function getAvailableCategories(hasHistoryAccess: boolean): CategoryDefinition[] {
  if (hasHistoryAccess) return AVAILABLE_CATEGORIES;
  // Without any song source of their own: neither histories nor playlists
  return AVAILABLE_CATEGORIES.filter((c) => !c.requiresHistory && !c.requiresPlaylists);
}

export function getCategoryDefinition(name: string): CategoryDefinition | undefined {
  return AVAILABLE_CATEGORIES.find((c) => c.name === name);
}

export function getCategoryDescription(name: string): string {
  return getCategoryDefinition(name)?.description ?? 'Unknown category';
}

/** Primary artist of a song, normalised the same way songKey does it. */
function artistKey(t: HistoryTrack): string {
  return songKey(t.artist, '').split('|')[0];
}

export interface SharedPools {
  /** Songs that are in every player's history. */
  songs: HistoryTrack[];
  /**
   * Further songs (from anyone's history) whose primary artist is in every
   * player's history. Exact song overlaps between two Spotify histories are
   * rare (often fewer than five); shared artists are far more common.
   */
  artistSongs: HistoryTrack[];
}

/**
 * The two tiers behind "Alle kennen ihn". Empty when a lobby player has no
 * history: "everyone knows it" can't be judged for them.
 */
export function buildSharedPools(
  histories: Record<string, HistoryTrack[]>,
  allPlayerIds: string[]
): SharedPools {
  const empty = { songs: [], artistSongs: [] };
  if (allPlayerIds.length === 0 || allPlayerIds.some((pid) => !histories[pid]?.length)) return empty;

  const lists = allPlayerIds.map((pid) => histories[pid]);
  const keyOf = (t: HistoryTrack) => songKey(t.artist, t.title);
  const songSets = lists.map((tracks) => new Set(tracks.map(keyOf)));
  const artistSets = lists.map((tracks) => new Set(tracks.map(artistKey)));

  const seen = new Set<string>();
  const songs: HistoryTrack[] = [];
  const artistSongs: HistoryTrack[] = [];
  for (const tracks of lists) {
    for (const t of tracks) {
      const key = keyOf(t);
      if (seen.has(key)) continue;
      seen.add(key);
      if (songSets.every((keys) => keys.has(key))) songs.push(t);
      else if (artistSets.every((artists) => artists.has(artistKey(t)))) artistSongs.push(t);
    }
  }
  return { songs, artistSongs };
}

/** Default period of "Eure Top-Songs": the last 12 months. */
export const DEFAULT_TOP_PERIOD = 'recent';

/**
 * Periods the host can pick for "Eure Top-Songs". Only an uploaded export
 * has them, so it's all or nothing: empty unless every player uploaded one,
 * and a year only counts when every player has top songs in it.
 */
export function getTopPeriods(histories: Record<string, HistoryTrack[]>, allPlayerIds: string[]): string[] {
  const perPlayer = allPlayerIds.map(
    (pid) => new Set((histories[pid] ?? []).flatMap((t) => t.periods ?? []))
  );
  if (perPlayer.length === 0 || perPlayer.some((p) => p.size === 0)) return [];
  const years = Array.from(perPlayer[0])
    .filter((p) => /^\d{4}$/.test(p) && perPlayer.every((periods) => periods.has(p)))
    .sort()
    .reverse();
  return [DEFAULT_TOP_PERIOD, ...years, 'all'];
}

/** The period in effect: the host's choice if the lobby can play it, else the default. */
export function resolveTopPeriod(
  histories: Record<string, HistoryTrack[]>,
  allPlayerIds: string[],
  wanted?: string
): string {
  return wanted && getTopPeriods(histories, allPlayerIds).includes(wanted) ? wanted : DEFAULT_TOP_PERIOD;
}

/**
 * Build the candidate song pool for a history-based category.
 * `histories` maps playerId → that player's synced tracks;
 * `allPlayerIds` is everyone in the lobby (relevant for heard_by_all).
 * `topPeriod` is the host's period for well_known.
 * Returns [] for unknown or non-history categories.
 */
export function buildCategoryPool(
  category: string,
  histories: Record<string, HistoryTrack[]>,
  allPlayerIds: string[],
  topPeriod?: string
): HistoryTrack[] {
  const playerLists = Object.values(histories);
  if (playerLists.length === 0) return [];

  // Songs are matched by songKey, not by Spotify id: the same recording has
  // a different id per release, so id matching double-counts songs in the
  // unions and — fatally for heard_by_all — misses most real overlaps.
  const keyOf = (t: HistoryTrack) => songKey(t.artist, t.title);
  const union = (lists: HistoryTrack[][], include: (t: HistoryTrack) => boolean) => {
    const byKey = new Map<string, HistoryTrack>();
    for (const tracks of lists) {
      for (const t of tracks) {
        const key = keyOf(t);
        if (include(t) && !byKey.has(key)) byKey.set(key, t);
      }
    }
    return Array.from(byKey.values());
  };

  switch (category) {
    case 'heard_by_any':
      return union(playerLists, () => true);
    case 'well_known': {
      // Union of top tracks only
      const period = resolveTopPeriod(histories, allPlayerIds, topPeriod);
      return union(playerLists, (t) =>
        period === DEFAULT_TOP_PERIOD ? !!t.isTop : !!t.periods?.includes(period));
    }
    case 'heard_by_all': {
      // Shared songs first, then songs by artists every player listens to
      const { songs, artistSongs } = buildSharedPools(histories, allPlayerIds);
      return [...songs, ...artistSongs];
    }
    default:
      return [];
  }
}

export interface CategoryAvailability {
  eligible: boolean;
  totalSongs: number;
  reason?: string;
  /** How many different release years the pool has; only set when all are known. */
  distinctYears?: number;
}

function distinctYears(pool: HistoryTrack[]): { distinctYears?: number } {
  if (pool.length === 0 || pool.some((t) => t.year === undefined)) return {};
  return { distinctYears: new Set(pool.map((t) => t.year)).size };
}

/**
 * Compute availability for every category given the lobby's current
 * players and synced histories. Drives the lobby UI's category grid.
 */
export function getCategoryAvailability(
  histories: Record<string, HistoryTrack[]>,
  allPlayerIds: string[],
  topPeriod?: string,
  /** Number of different songs in the lobby's playlists. */
  playlistSongs = 0
): Record<string, CategoryAvailability> {
  const result: Record<string, CategoryAvailability> = {};
  const syncedCount = allPlayerIds.filter((pid) => histories[pid]?.length).length;

  for (const def of AVAILABLE_CATEGORIES) {
    if (def.requiresPlaylists) {
      result[def.name] = playlistSongs >= MIN_CATEGORY_POOL
        ? { eligible: true, totalSongs: playlistSongs }
        : {
            eligible: false,
            totalSongs: playlistSongs,
            reason: `Zu wenige Songs: ${playlistSongs} von mind. ${MIN_CATEGORY_POOL}`,
          };
      continue;
    }
    if (!def.requiresHistory) {
      result[def.name] = { eligible: true, totalSongs: 0 };
      continue;
    }
    if (syncedCount === 0) {
      result[def.name] = { eligible: false, totalSongs: 0, reason: 'Kein Spieler hat Spotify verbunden' };
      continue;
    }
    if (def.name === 'heard_by_all' && syncedCount < allPlayerIds.length) {
      result[def.name] = { eligible: false, totalSongs: 0, reason: 'Alle Spieler müssen Spotify verbinden' };
      continue;
    }
    const pool = buildCategoryPool(def.name, histories, allPlayerIds, topPeriod);
    const min = minPoolFor(def.name);
    result[def.name] = pool.length >= min
      ? {
          eligible: true,
          totalSongs: pool.length,
          // "Alle kennen ihn" refills from everyone's songs, so their years count too
          ...distinctYears(def.name === 'heard_by_all'
            ? buildCategoryPool('heard_by_any', histories, allPlayerIds, topPeriod)
            : pool),
        }
      : {
          eligible: false,
          totalSongs: pool.length,
          reason: def.name === 'heard_by_all'
            ? `Zu wenig Gemeinsames: ${pool.length} von mind. ${min} Songs`
            : `Zu wenige Songs: ${pool.length} von mind. ${min}`,
        };
  }

  return result;
}

export async function validateCategoryEligibility(
  category: string,
  _playerIds: string[],
  _hasHistoryAccess: boolean
): Promise<CategoryEligibility> {
  const def = getCategoryDefinition(category);
  if (!def) {
    return { category, eligible: false, totalSongs: 0, minSongsPerPlayer: 0 };
  }

  return {
    category: def.name,
    eligible: true,
    totalSongs: 50,
    minSongsPerPlayer: 10,
  };
}
