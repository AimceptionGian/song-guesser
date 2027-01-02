import { catalogService } from './catalog-service';
import { enrichTrackYears } from './spotify-year-service';
import { buildCategoryPool, buildSharedPools, getCategoryDefinition, minPoolFor, DEFAULT_CATEGORY, MIN_CATEGORY_POOL } from './category-service';
import { songKey } from './song-key';
import { buildListenerPool, balanceByTopListener, MIN_LISTENER_POOL } from './listener-service';
import type { ListenerSong } from './listener-service';
import type { HistoryTrack } from '../adapters/history-provider';
import { playlistLists, playlistPool } from './playlist-service';
import { DurableObjectHistoryStore, DurableObjectPlaylistStore, DurableObjectRecentPickStore } from '../db/repositories/durable-object-repository';
import { DECADE_HITS, DECADES } from '../db/decade-hits';
import type { DecadeHit } from '../db/decade-hits';
import type { CatalogTrack } from '../adapters/catalog-provider';
import type { Card, Lobby } from '../types';
import type { Env } from '../env';

// A deck must outlast the whole match: one card per player per round. Cards
// whose preview can't be resolved at draw time are skipped, so the deck
// carries spares on top of the exact requirement.
const DECK_HEADROOM = 8;
const MIN_DECK_SIZE = 20;

// Fallback when the deck is built without a known player count / round count.
const DEFAULT_DECK_SIZE = 30;

// "Random Hits" blend: a handful of current chart tracks (freshness) plus
// curated decade classics (variety) — see buildRandomHitsDeck. Chart tracks
// are the only part that costs subrequests (chart fetch + one Spotify year
// lookup each), so their share stays small and fixed; curated cards are free.
const RECENT_CHART_COUNT = 6;

const CARD_GRADIENT = 'linear-gradient(135deg, #1e1c2e, #13121f)';

export function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Identity of a song across sources: the same track reached via the chart,
 * the curated list or a player's Spotify history must collapse to one key,
 * otherwise neither the dedupe nor the repeat protection catches it.
 */
export function trackKey(artist: string, title: string): string {
  return `${artist}|${title}`.toLowerCase().replace(/[^a-z0-9|]+/g, '');
}

/**
 * Recently played songs, oldest first, as a rank lookup.
 * Songs absent from the list rank ahead of every remembered one.
 */
export type Recency = ReadonlyMap<string, number>;

const NO_RECENCY: Recency = new Map();

function toRecency(keys: string[]): Recency {
  return new Map(keys.map((key, i) => [key, i]));
}

/**
 * Shuffle, then float the songs the group hasn't heard recently to the
 * front; remembered ones follow least-recently-played first. This is a
 * ranking, never a filter — a saturated memory degrades to "rotate through
 * the oldest ones again" instead of starving the deck.
 */
export function orderByFreshness<T>(items: T[], keyOf: (item: T) => string, recency: Recency): T[] {
  const shuffled = shuffle(items);
  if (recency.size === 0) return shuffled;
  return shuffled
    .map((item, i) => ({ item, rank: recency.get(keyOf(item)) ?? -1, i }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((entry) => entry.item);
}

/**
 * Reorder so the same artist never sits back-to-back: with a deep pool,
 * two Queen songs in consecutive turns read as "wieder dasselbe" even
 * though they're different tracks. Greedy single pass — an artist that
 * simply dominates the deck can still end up adjacent, which is fine.
 */
export function spreadArtists(cards: Card[]): Card[] {
  const out = [...cards];
  for (let i = 1; i < out.length; i++) {
    if (out[i].artist !== out[i - 1].artist) continue;
    const swap = out.findIndex(
      (c, j) => j > i && c.artist !== out[i - 1].artist && c.artist !== (out[i + 1]?.artist ?? null)
    );
    if (swap !== -1) [out[i], out[swap]] = [out[swap], out[i]];
  }
  return out;
}

function cardFromCatalogTrack(t: CatalogTrack): Card {
  return {
    id: t.id,
    title: t.title,
    artist: t.artist,
    year: t.year,
    genre: t.genre,
    emoji: '🎵',
    previewUrl: t.previewUrl ?? undefined,
    coverUrl: t.coverUrl ?? undefined,
    gradient: CARD_GRADIENT,
  };
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Recent chart tracks: from the catalog chain (itunes→deezer→mock), release
 * years corrected via Spotify. Fetches more chart entries than needed and
 * samples randomly so results vary between games. Sampling happens BEFORE
 * year enrichment — each enriched track costs a Spotify subrequest.
 *
 * The chart itself barely moves from day to day, so sampling alone would
 * still surface the same handful of songs every match; `recency` biases the
 * sample towards entries the group hasn't had yet.
 */
export async function fetchRecentChartCards(env: Env, count: number, recency: Recency = NO_RECENCY): Promise<Card[]> {
  let tracks: CatalogTrack[];
  try {
    tracks = await catalogService.getChartTracks(50);
  } catch {
    tracks = [];
  }
  if (tracks.length === 0) return [];

  tracks = orderByFreshness(tracks, (t) => trackKey(t.artist, t.title), recency).slice(0, count);

  try {
    tracks = await enrichTrackYears(tracks, env);
  } catch (err) {
    console.warn('[fetchRecentChartCards] year enrichment failed, keeping provider years:', err);
  }

  return tracks.map(cardFromCatalogTrack);
}

/**
 * Curated decade-spanning classics (1960s–2010s): the year is hardcoded
 * ground truth (see decade-hits.ts) rather than sourced from a provider,
 * since Deezer/iTunes often report compilation/remaster dates for older
 * songs.
 *
 * Costs no subrequests at all — preview and cover are resolved when the card
 * is drawn (see preview-service), which is also the only point where a fresh,
 * non-expired preview URL can be obtained.
 *
 * Cards are drawn round-robin across the decades so every decade is
 * represented even when the target count is small. Ranking by `recency`
 * happens per decade, so repeat protection never costs decade balance.
 */
export function buildCuratedDecadeCards(targetCount: number, recency: Recency = NO_RECENCY): Card[] {
  const perDecade = shuffle(DECADES).map((decade) =>
    orderByFreshness(DECADE_HITS[decade], (hit) => trackKey(hit.artist, hit.title), recency)
  );
  const cards: Card[] = [];

  for (let i = 0; cards.length < targetCount; i++) {
    const roundPicks = perDecade.map((hits) => hits[i]).filter((h): h is DecadeHit => !!h);
    if (roundPicks.length === 0) break; // every decade exhausted

    for (const hit of roundPicks) {
      if (cards.length >= targetCount) break;
      cards.push({
        id: `decade-${hit.year}-${slugify(hit.artist)}-${slugify(hit.title)}`,
        title: hit.title,
        artist: hit.artist,
        year: hit.year,
        genre: 'Pop',
        emoji: '🎵',
        gradient: CARD_GRADIENT,
      });
    }
  }

  return cards;
}

function dedupeKey(card: Card): string {
  return trackKey(card.artist, card.title);
}

/**
 * Merge two card lists, dropping duplicate title+artist pairs. `preferred`
 * wins on conflict — used to keep the curated (verified) year when a
 * classic also happens to be on the current chart (e.g. after a resurgence)
 * instead of whatever year the chart provider reports for it.
 */
export function mergeDeduped(preferred: Card[], other: Card[]): Card[] {
  const seen = new Set<string>();
  const merged: Card[] = [];
  for (const card of [...preferred, ...other]) {
    const key = dedupeKey(card);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(card);
  }
  return merged;
}

/**
 * "Random Hits" deck: a blend of current chart hits and curated classics
 * spanning every decade from the 1960s to the 2020s, so the category isn't
 * dominated by whatever happens to be on the charts right now.
 */
export async function buildRandomHitsDeck(
  env: Env,
  deckSize = DEFAULT_DECK_SIZE,
  recency: Recency = NO_RECENCY,
  years?: YearCounts
): Promise<Card[] | undefined> {
  const recent = await fetchRecentChartCards(env, Math.min(RECENT_CHART_COUNT, deckSize), recency);
  // Curated cards are free to build, so over-provision and let them fill
  // whatever the chart didn't deliver: a failing chart provider then costs
  // variety, never deck size.
  const curated = buildCuratedDecadeCards(deckSize, recency);
  const merged = mergeDeduped(curated, recent);

  // Chart cards go in first so trimming to deckSize can't drop the handful of
  // recent hits. Both halves already arrive freshest-first, so the trim drops
  // the songs the group heard most recently; the final shuffle spreads the
  // chart cards through the deck again.
  const isCurated = (c: Card) => c.id.startsWith('decade-');
  const ordered = [...merged.filter((c) => !isCurated(c)), ...merged.filter(isCurated)];

  const combined = spreadArtists(shuffle(pickByYear(ordered, cardYear, deckSize, years)));
  return combined.length > 0 ? combined : undefined;
}

/** How often each release year is already in the deck; undefined = years don't matter. */
export type YearCounts = Map<number, number>;

/**
 * Index of the first item whose year is used least. An unknown year counts
 * as new: it is only looked up when the card is drawn.
 */
function leastUsedYear<T>(items: T[], yearOf: (item: T) => number | undefined, years?: YearCounts): number {
  if (!years) return 0;
  let best = 0;
  let bestCount = Infinity;
  for (let i = 0; i < items.length && bestCount > 0; i++) {
    const year = yearOf(items[i]);
    const count = year === undefined ? 0 : years.get(year) ?? 0;
    if (count < bestCount) {
      best = i;
      bestCount = count;
    }
  }
  return best;
}

function countYear(year: number | undefined, years?: YearCounts): void {
  if (years && year !== undefined) years.set(year, (years.get(year) ?? 0) + 1);
}

/** Take `count` items in their order, but new release years before repeated ones. */
export function pickByYear<T>(
  items: T[],
  yearOf: (item: T) => number | undefined,
  count: number,
  years?: YearCounts
): T[] {
  if (!years) return items.slice(0, count);
  const rest = [...items];
  const picked: T[] = [];
  while (picked.length < count && rest.length > 0) {
    const [item] = rest.splice(leastUsedYear(rest, yearOf, years), 1);
    countYear(yearOf(item), years);
    picked.push(item);
  }
  return picked;
}

const cardYear = (c: Card) => (c.yearUnknown ? undefined : c.year);

/**
 * Pick `count` songs from a history pool with every player getting an equal
 * share: songs are dealt round-robin from each player's own part of the pool.
 * Drawing uniformly from the pool instead hands the deck to whoever has the
 * biggest history (e.g. 300 liked songs against 20). A player whose part runs
 * out simply drops out of the rotation. A song several players know counts
 * for whoever is dealt it first.
 */
export function pickBalancedByPlayer(
  pool: HistoryTrack[],
  histories: Record<string, HistoryTrack[]>,
  playerIds: string[],
  rank: (tracks: HistoryTrack[]) => HistoryTrack[],
  count: number,
  years?: YearCounts
): HistoryTrack[] {
  const byKey = new Map(pool.map((t) => [songKey(t.artist, t.title), t]));
  const queues = playerIds.map((pid) => {
    const own = new Map<string, HistoryTrack>();
    for (const t of histories[pid] ?? []) {
      const key = songKey(t.artist, t.title);
      const inPool = byKey.get(key);
      if (inPool && !own.has(key)) own.set(key, inPool);
    }
    return rank(Array.from(own.values()));
  });

  const taken = new Set<string>();
  const picked: HistoryTrack[] = [];
  while (picked.length < count) {
    let dealt = false;
    // Shuffled per pass, so no player is always the one cut off by `count`
    for (const q of shuffle(queues.map((_, i) => i))) {
      if (picked.length >= count) break;
      // Songs another queue already dealt are gone for this one too
      queues[q] = queues[q].filter((t) => !taken.has(songKey(t.artist, t.title)));
      if (queues[q].length === 0) continue;
      const [t] = queues[q].splice(leastUsedYear(queues[q], (x) => x.year, years), 1);
      taken.add(songKey(t.artist, t.title));
      countYear(t.year, years);
      picked.push(t);
      dealt = true;
    }
    if (!dealt) break; // every player's part is used up
  }
  return picked;
}

/**
 * History-based deck: pool from the players' synced Spotify histories
 * (release years come with the history data). Previews are resolved per card
 * at draw time, so building this deck costs no lookups — tracks Deezer can't
 * match are skipped when they come up. Returns undefined when the pool is too
 * small, so the caller can fall back to the random-hits deck.
 */
export async function buildHistoryDeck(
  env: Env,
  lobby: Lobby,
  category: string,
  deckSize = DEFAULT_DECK_SIZE,
  recency: Recency = NO_RECENCY,
  years?: YearCounts
): Promise<Card[] | undefined> {
  const histories = await new DurableObjectHistoryStore(env).getHistories(lobby.id);
  const playerIds = lobby.players.map((p) => p.id);
  const pool = buildCategoryPool(category, histories, playerIds, lobby.settings.topPeriod);
  const minPool = minPoolFor(category);

  if (pool.length < minPool) {
    console.warn(`[buildHistoryDeck] pool too small for "${category}" (${pool.length}/${minPool})`);
    return undefined;
  }

  // A player's top tracks are a short list by definition, so this pool
  // repeats even harder than the curated one without the recency ranking.
  const rank = (tracks: HistoryTrack[]) =>
    orderByFreshness(tracks, (t) => trackKey(t.artist, t.title), recency);
  if (category !== 'heard_by_all') {
    const picked = pickBalancedByPlayer(pool, histories, playerIds, rank, deckSize, years);
    return spreadArtists(shuffle(picked.map(cardFromHistoryTrack)));
  }

  // "Alle kennen ihn" in tiers: songs everyone has, then songs by artists
  // everyone listens to, then — the intersection is usually smaller than a
  // match needs — songs at least one player knows. The match draws from the
  // end of the array, so the most shared tier goes last and comes up first.
  // Every player knows a shared song, so that tier needs no balancing.
  const { songs, artistSongs } = buildSharedPools(histories, playerIds);
  const taken = new Set<string>();
  const tiers: HistoryTrack[][] = [];
  const take = (tracks: HistoryTrack[]) => {
    tracks.forEach((t) => taken.add(songKey(t.artist, t.title)));
    tiers.unshift(tracks);
  };
  const remaining = () => deckSize - taken.size;
  const untaken = (tracks: HistoryTrack[]) => tracks.filter((t) => !taken.has(songKey(t.artist, t.title)));

  take(pickByYear(rank(songs), (t) => t.year, deckSize, years));
  if (remaining() > 0) {
    take(pickBalancedByPlayer(untaken(artistSongs), histories, playerIds, rank, remaining(), years));
  }
  if (remaining() > 0) {
    const anyone = untaken(buildCategoryPool('heard_by_any', histories, playerIds));
    take(pickBalancedByPlayer(anyone, histories, playerIds, rank, remaining(), years));
  }
  return tiers.flatMap((tier) => spreadArtists(shuffle(tier.map(cardFromHistoryTrack))));
}

/**
 * Deck from the lobby's playlists, every playlist dealt the same share.
 * Returns undefined when they hold too few songs.
 */
export async function buildPlaylistDeck(
  env: Env,
  lobby: Lobby,
  deckSize = DEFAULT_DECK_SIZE,
  recency: Recency = NO_RECENCY,
  years?: YearCounts
): Promise<Card[] | undefined> {
  const playlists = await new DurableObjectPlaylistStore(env).getPlaylists(lobby.id);
  const pool = playlistPool(playlists);
  if (pool.length < MIN_CATEGORY_POOL) {
    console.warn(`[buildPlaylistDeck] pool too small (${pool.length}/${MIN_CATEGORY_POOL})`);
    return undefined;
  }
  const lists = playlistLists(playlists);
  const rank = (tracks: HistoryTrack[]) =>
    orderByFreshness(tracks, (t) => trackKey(t.artist, t.title), recency);
  const picked = pickBalancedByPlayer(pool, lists, Object.keys(lists), rank, deckSize, years);
  return spreadArtists(shuffle(picked.map(cardFromHistoryTrack)));
}

/**
 * "Wessen Song?" deck: songs from the players' histories, each carrying who
 * listens to it and how much. Dealt round-robin by top listener so the
 * answer varies, and twice the match's size: the deck is never topped up
 * with curated songs (they have no listeners), so songs without a preview
 * must not run it dry. Returns undefined when the pool is too small.
 */
export async function buildListenerDeck(
  env: Env,
  lobby: Lobby,
  deckSize = DEFAULT_DECK_SIZE,
  recency: Recency = NO_RECENCY
): Promise<Card[] | undefined> {
  const histories = await new DurableObjectHistoryStore(env).getHistories(lobby.id);
  const pool = buildListenerPool(histories, lobby.players.map((p) => p.id));
  if (pool.length < MIN_LISTENER_POOL) {
    console.warn(`[buildListenerDeck] pool too small (${pool.length}/${MIN_LISTENER_POOL})`);
    return undefined;
  }
  const fresh = (songs: ListenerSong[]) =>
    orderByFreshness(songs, (s) => trackKey(s.track.artist, s.track.title), recency);
  const inPlayOrder = balanceByTopListener(pool, fresh).slice(0, deckSize * 2);
  // The match draws from the end of the array
  return inPlayOrder
    .map((s) => ({ ...cardFromHistoryTrack(s.track), listeners: s.listeners }))
    .reverse();
}

function cardFromHistoryTrack(t: HistoryTrack): Card {
  return {
    id: t.id,
    title: t.title,
    artist: t.artist,
    year: t.year ?? 2000,
    // Uploaded Spotify data has no release years; looked up at draw time
    ...(t.year === undefined ? { yearUnknown: true } : {}),
    genre: 'Pop',
    emoji: '🎵',
    gradient: CARD_GRADIENT,
    // History artist strings can list several artists — search with the first
    previewQuery: `${t.artist.split(',')[0].trim()} ${t.title}`,
  };
}

/** Normalised song identity of a card, as used for dedupe and repeat protection. */
export function cardKey(card: Card): string {
  return dedupeKey(card);
}

/**
 * Spare cards for a match whose deck ran dry mid-game (a small history pool,
 * or a run of songs without a playable preview). Curated classics only:
 * they need no lookups, so the draw that triggers the refill stays fast.
 * `exclude` holds the cardKeys the match has already dealt.
 */
export function buildRefillCards(count: number, exclude: ReadonlySet<string>): Card[] {
  const fresh = buildCuratedDecadeCards(Number.MAX_SAFE_INTEGER)
    .filter((c) => !exclude.has(dedupeKey(c)));
  return spreadArtists(shuffle(fresh).slice(0, count));
}

/**
 * How many cards a match needs: one per player per round, plus spares for
 * cards whose preview can't be resolved when they're drawn.
 */
export function deckSizeFor(lobby: Lobby): number {
  const draws = Math.max(1, lobby.players.length) * Math.max(1, lobby.settings.totalRounds);
  return Math.max(MIN_DECK_SIZE, draws + DECK_HEADROOM);
}

/**
 * Build the match deck for the lobby's selected category.
 * History categories fall back to the random-hits deck when their pool is
 * too small, so a match can always start.
 *
 * This is also the single place where cross-match repeat protection is
 * applied: the songs of the previous decks are read in as a ranking, and the
 * deck that comes out is written back. Both sides are best-effort — a
 * registry hiccup must degrade to "same songs as before", never to a match
 * that won't start.
 */
export async function buildDeck(env: Env, lobby: Lobby): Promise<Card[] | undefined> {
  const category = lobby.category ?? DEFAULT_CATEGORY;
  const def = getCategoryDefinition(category);
  const size = deckSizeFor(lobby);
  const store = new DurableObjectRecentPickStore(env);

  let recency: Recency = NO_RECENCY;
  try {
    recency = toRecency(await store.getRecentKeys(recentGroupKey(lobby)));
  } catch (err) {
    console.warn('[buildDeck] recent-picks lookup failed, building without repeat protection:', err);
  }

  // The timeline needs different years to be worth sorting
  const years: YearCounts | undefined =
    (lobby.settings.gameMode ?? 'timeline') === 'timeline' ? new Map() : undefined;

  let deck: Card[] | undefined;
  if (lobby.settings.gameMode === 'listener') {
    // The mode is its own song source; the category doesn't apply. No
    // fallback either: a deck without listeners can't be played, so the
    // lobby refuses to start instead (see getListenerAvailability).
    try {
      deck = await buildListenerDeck(env, lobby, size, recency);
    } catch (err) {
      console.warn('[buildDeck] listener deck failed:', err);
    }
    return deck;
  }

  if (def?.requiresPlaylists) {
    try {
      deck = await buildPlaylistDeck(env, lobby, size, recency, years);
    } catch (err) {
      console.warn('[buildDeck] playlist deck failed:', err);
    }
    if (!deck) console.warn('[buildDeck] falling back to random-hits deck for playlists');
  } else if (def?.requiresHistory) {
    try {
      deck = await buildHistoryDeck(env, lobby, category, size, recency, years);
    } catch (err) {
      console.warn(`[buildDeck] history deck failed for "${category}":`, err);
    }
    if (!deck) console.warn(`[buildDeck] falling back to random-hits deck for category "${category}"`);
  }

  if (deck && deck.length < size) {
    // A history pool smaller than the match used to make the deck run dry
    // and end the match early. Top it up with curated classics, placed at
    // the front so they are only drawn once the category's songs are used.
    const have = new Set(deck.map(dedupeKey));
    const unused = buildCuratedDecadeCards(size, recency).filter((c) => !have.has(dedupeKey(c)));
    const filler = pickByYear(unused, cardYear, size - deck.length, years)
      .map((c) => ({ ...c, filler: true }));
    deck = [...spreadArtists(shuffle(filler)), ...deck];
  }

  deck ??= await buildRandomHitsDeck(env, size, recency, years);

  return deck;
}

/**
 * Who the repeat protection is kept for: the players' names, normalised and
 * sorted. Player ids are new in every lobby, names are what stays the same
 * when the same friends meet again. A different line-up is a different
 * group with its own memory. The MatchRoom records each drawn card under
 * this key (see MatchRoom.rememberDrawn).
 */
export function recentGroupKey(lobby: Pick<Lobby, 'players'>): string {
  return lobby.players
    .map((p) => p.name.trim().toLowerCase())
    .sort()
    .join('|');
}
