import {
  getAvailableCategories,
  validateCategoryEligibility,
  getCategoryDescription,
  buildCategoryPool,
  getCategoryAvailability,
  getTopPeriods,
  resolveTopPeriod,
  MIN_CATEGORY_POOL,
  MIN_SHARED_POOL,
} from '../category-service';
import type { HistoryTrack } from '../../adapters/history-provider';

function makeTrack(id: string, overrides: Partial<HistoryTrack> = {}): HistoryTrack {
  return {
    id,
    title: `Song ${id}`,
    artist: `Artist ${id}`,
    playedAt: new Date().toISOString(),
    source: 'spotify',
    year: 2000,
    ...overrides,
  };
}

/** n distinct tracks with ids prefix-0 … prefix-(n-1) */
function makeTracks(n: number, prefix = 't', overrides: Partial<HistoryTrack> = {}): HistoryTrack[] {
  return Array.from({ length: n }, (_, i) => makeTrack(`${prefix}-${i}`, overrides));
}

describe('category-service', () => {
  describe('top-song periods', () => {
    const recent = (prefix: string) => makeTracks(10, `${prefix}r`, { isTop: true, periods: ['recent', 'all'] });
    const year = (prefix: string, y: string) => makeTracks(12, `${prefix}${y}`, { periods: [y] });
    const exportA = [...recent('a'), ...year('a', '2022'), ...year('a', '2023')];
    const exportB = [...recent('b'), ...year('b', '2023')];
    const synced = makeTracks(10, 's', { isTop: true });

    it('offers only years every player has, newest first', () => {
      expect(getTopPeriods({ a: exportA }, ['a'])).toEqual(['recent', '2023', '2022', 'all']);
      expect(getTopPeriods({ a: exportA, b: exportB }, ['a', 'b'])).toEqual(['recent', '2023', 'all']);
    });

    it('offers nothing unless every player uploaded an export', () => {
      expect(getTopPeriods({ a: exportA, b: synced }, ['a', 'b'])).toEqual([]);
      expect(getTopPeriods({ a: exportA }, ['a', 'b'])).toEqual([]);
      expect(getTopPeriods({}, [])).toEqual([]);
    });

    it('well_known draws from the chosen year', () => {
      const pool = buildCategoryPool('well_known', { a: exportA, b: exportB }, ['a', 'b'], '2023');
      expect(pool).toHaveLength(24);
      expect(pool.every((t) => t.periods?.includes('2023'))).toBe(true);
      const avail = getCategoryAvailability({ a: exportA, b: exportB }, ['a', 'b'], '2023');
      expect(avail.well_known.totalSongs).toBe(24);
    });

    it('falls back to the current top songs once a player without export is in', () => {
      expect(resolveTopPeriod({ a: exportA, b: synced }, ['a', 'b'], '2023')).toBe('recent');
      const pool = buildCategoryPool('well_known', { a: exportA, b: synced }, ['a', 'b'], '2023');
      expect(pool).toHaveLength(20);
      expect(pool.every((t) => t.isTop)).toBe(true);
    });
  });

  describe('getAvailableCategories', () => {
    it('should return all categories when history access is available', () => {
      const categories = getAvailableCategories(true);
      expect(categories).toHaveLength(5);
      expect(categories.map((c) => c.name)).toEqual([
        'random_hits',
        'heard_by_any',
        'well_known',
        'heard_by_all',
        'playlists',
      ]);
    });

    it('should filter out history-dependent categories when no history access', () => {
      const categories = getAvailableCategories(false);
      expect(categories).toHaveLength(1);
      expect(categories[0].name).toBe('random_hits');
    });
  });

  describe('buildCategoryPool', () => {
    it('heard_by_any: union of all players, deduped', () => {
      const shared = makeTrack('shared');
      const pool = buildCategoryPool('heard_by_any', {
        p1: [shared, makeTrack('a')],
        p2: [shared, makeTrack('b')],
      }, ['p1', 'p2']);

      expect(pool.map((t) => t.id).sort()).toEqual(['a', 'b', 'shared']);
    });

    it('well_known: only top tracks', () => {
      const pool = buildCategoryPool('well_known', {
        p1: [makeTrack('top1', { isTop: true }), makeTrack('recent1')],
        p2: [makeTrack('top2', { isTop: true })],
      }, ['p1', 'p2']);

      expect(pool.map((t) => t.id).sort()).toEqual(['top1', 'top2']);
    });

    it('heard_by_all: only tracks present in every player history', () => {
      const pool = buildCategoryPool('heard_by_all', {
        p1: [makeTrack('both'), makeTrack('only1')],
        p2: [makeTrack('both'), makeTrack('only2')],
      }, ['p1', 'p2']);

      expect(pool.map((t) => t.id)).toEqual(['both']);
    });

    it('heard_by_all: matches the same song across different Spotify releases', () => {
      // Album cut vs. remastered single: different ids, decorated title
      const pool = buildCategoryPool('heard_by_all', {
        p1: [makeTrack('spotify-album', { artist: 'Queen', title: "Don't Stop Me Now" })],
        p2: [makeTrack('spotify-remaster', { artist: 'Queen', title: "Don't Stop Me Now - Remastered 2011" })],
        p3: [makeTrack('spotify-live', { artist: 'Queen, David Bowie', title: "Don't Stop Me Now (Live)" })],
      }, ['p1', 'p2', 'p3']);

      expect(pool).toHaveLength(1);
    });

    it('heard_by_any: one entry per song even with several releases', () => {
      const pool = buildCategoryPool('heard_by_any', {
        p1: [makeTrack('a1', { artist: 'a-ha', title: 'Take On Me' })],
        p2: [makeTrack('a2', { artist: 'a-ha', title: 'Take On Me - 2015 Remaster' })],
      }, ['p1', 'p2']);

      expect(pool).toHaveLength(1);
    });

    it('heard_by_all: unlocks with a few shared songs', () => {
      const shared = makeTracks(MIN_SHARED_POOL, 'shared');
      const avail = getCategoryAvailability({
        p1: [...shared, ...makeTracks(20, 'p1only')],
        p2: [...shared, ...makeTracks(20, 'p2only')],
      }, ['p1', 'p2']);

      expect(avail.heard_by_all.eligible).toBe(true);
      expect(avail.heard_by_all.totalSongs).toBe(MIN_SHARED_POOL);
    });

    it('heard_by_all: adds songs by artists every player listens to, after the shared songs', () => {
      const pool = buildCategoryPool('heard_by_all', {
        p1: [makeTrack('both'), makeTrack('q1', { artist: 'Queen', title: 'Bohemian Rhapsody' }), makeTrack('only1')],
        p2: [makeTrack('both'), makeTrack('q2', { artist: 'Queen, David Bowie', title: 'Under Pressure' }), makeTrack('only2')],
      }, ['p1', 'p2']);

      expect(pool.map((t) => t.id)).toEqual(['both', 'q1', 'q2']);
    });

    it('heard_by_all: unlocks through shared artists without any shared song', () => {
      const avail = getCategoryAvailability({
        p1: makeTracks(MIN_SHARED_POOL, 'p1', { artist: 'Daft Punk' }),
        p2: makeTracks(3, 'p2', { artist: 'Daft Punk' }),
      }, ['p1', 'p2']);

      expect(avail.heard_by_all.eligible).toBe(true);
      expect(avail.heard_by_all.totalSongs).toBe(MIN_SHARED_POOL + 3);
    });

    it('heard_by_all: empty when any lobby player has no history', () => {
      const pool = buildCategoryPool('heard_by_all', {
        p1: [makeTrack('a')],
      }, ['p1', 'p2']);

      expect(pool).toEqual([]);
    });

    it('returns empty for non-history categories and empty histories', () => {
      expect(buildCategoryPool('random_hits', { p1: [makeTrack('a')] }, ['p1'])).toEqual([]);
      expect(buildCategoryPool('heard_by_any', {}, ['p1'])).toEqual([]);
    });
  });

  describe('getCategoryAvailability', () => {
    it('random_hits is always eligible', () => {
      const avail = getCategoryAvailability({}, ['p1', 'p2']);
      expect(avail.random_hits.eligible).toBe(true);
    });

    it('history categories are ineligible without any synced player', () => {
      const avail = getCategoryAvailability({}, ['p1', 'p2']);
      expect(avail.heard_by_any.eligible).toBe(false);
      expect(avail.well_known.eligible).toBe(false);
      expect(avail.heard_by_all.eligible).toBe(false);
    });

    it('heard_by_any becomes eligible with a large enough pool', () => {
      const avail = getCategoryAvailability({
        p1: makeTracks(MIN_CATEGORY_POOL),
      }, ['p1', 'p2']);

      expect(avail.heard_by_any.eligible).toBe(true);
      expect(avail.heard_by_any.totalSongs).toBe(MIN_CATEGORY_POOL);
    });

    it('heard_by_any stays ineligible below the minimum pool', () => {
      const avail = getCategoryAvailability({
        p1: makeTracks(MIN_CATEGORY_POOL - 1),
      }, ['p1']);

      expect(avail.heard_by_any.eligible).toBe(false);
      expect(avail.heard_by_any.reason).toContain('Zu wenige Songs');
    });

    it('heard_by_all requires every lobby player to have synced', () => {
      const avail = getCategoryAvailability({
        p1: makeTracks(MIN_CATEGORY_POOL),
      }, ['p1', 'p2']);

      expect(avail.heard_by_all.eligible).toBe(false);
      expect(avail.heard_by_all.reason).toContain('Alle Spieler');
    });

    it('well_known counts only top tracks', () => {
      const avail = getCategoryAvailability({
        p1: [...makeTracks(MIN_CATEGORY_POOL, 'top', { isTop: true }), ...makeTracks(5, 'recent')],
      }, ['p1']);

      expect(avail.well_known.eligible).toBe(true);
      expect(avail.well_known.totalSongs).toBe(MIN_CATEGORY_POOL);
    });
  });

  describe('validateCategoryEligibility', () => {
    it('should return eligible for valid category', async () => {
      const result = await validateCategoryEligibility('random_hits', ['p1', 'p2'], false);
      expect(result.eligible).toBe(true);
      expect(result.category).toBe('random_hits');
      expect(result.totalSongs).toBeGreaterThan(0);
    });

    it('should return not eligible for unknown category', async () => {
      const result = await validateCategoryEligibility('nonexistent', ['p1'], true);
      expect(result.eligible).toBe(false);
      expect(result.totalSongs).toBe(0);
    });
  });

  describe('getCategoryDescription', () => {
    it('should return description for known category', () => {
      const desc = getCategoryDescription('random_hits');
      expect(desc).toContain('Jahrzehnten');
    });

    it('should return fallback for unknown category', () => {
      const desc = getCategoryDescription('unknown');
      expect(desc).toBe('Unknown category');
    });
  });
});
