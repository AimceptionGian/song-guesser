// ─── Spotify data export → listening history ───
// Players can upload the data export Spotify sends on request (privacy
// settings → "Extended streaming history", or the shorter "Account data").
// It holds every play, often 100+ MB of JSON, so it is evaluated here in the
// browser and only the player's most played songs are sent to the backend,
// in the same shape a Spotify sync produces (HistoryTrackDto).

import { unzip } from 'fflate';
import type { HistoryTrackDto } from './api-client';

/**
 * How many songs are kept, most played first. The backend caps imports at
 * the same number (MAX_IMPORTED_TRACKS in spotify-history-provider.ts).
 */
export const MAX_UPLOAD_TRACKS = 1000;

/** The most played songs count as top tracks (category "Eure Top-Songs"). */
export const TOP_TRACKS = 200;

/** Top songs per single year; fewer, so many years still fit the upload. */
export const YEAR_TOP_TRACKS = 100;

/** Periods with fewer songs than this are not offered. */
export const MIN_PERIOD_SONGS = 20;

/** Spotify itself counts a stream from 30 seconds on; skips don't count. */
export const MIN_PLAY_MS = 30_000;

/**
 * Listening weight of the most played song. A Spotify sync gives a song that
 * is #1 in all three top-track ranges ~300 (see spotify-history-provider), so
 * uploaded and synced players compare roughly fairly in "Wessen Song?".
 */
export const MAX_WEIGHT = 300;

/**
 * Audiobooks and radio plays are listed as ordinary tracks ("…, Kapitel 34"),
 * one per chapter — a long book would otherwise fill the top of the list.
 */
const CHAPTER_TITLE = /\b(kapitel|chapter|chapitre|cap[ií]tulo|capitolo|teil|folge)\s*\d+/i;

/** One play in the extended streaming history (Streaming_History_Audio_*.json). */
interface ExtendedEntry {
  ts?: string;
  ms_played?: number;
  master_metadata_track_name?: string | null;
  master_metadata_album_artist_name?: string | null;
  spotify_track_uri?: string | null;
}

/** One play in the account-data export (StreamingHistory_music_*.json). */
interface BasicEntry {
  endTime?: string;
  artistName?: string;
  trackName?: string;
  msPlayed?: number;
}

interface SongStats {
  title: string;
  artist: string;
  trackId?: string;
  plays: number;
  msPlayed: number;
  lastPlayed: string;
  /** Plays per month ("2024-01"), for the top songs of a period. */
  months: Map<string, PlayCount>;
}

interface PlayCount {
  plays: number;
  msPlayed: number;
}

export interface ExportSummary {
  tracks: HistoryTrackDto[];
  /** Plays of 30 s or more across all files. */
  plays: number;
  /** Different songs with at least one such play. */
  songs: number;
  /** Files that contained plays. */
  files: number;
}

/** Collects plays file by file, so the raw export never has to sit in memory at once. */
export class ExportAggregator {
  private songs = new Map<string, SongStats>();
  private plays = 0;
  private files = 0;

  /** Add one parsed export file. Returns how many plays it contributed. */
  addFile(data: unknown): number {
    if (!Array.isArray(data)) return 0;
    let added = 0;
    for (const raw of data) {
      const play = toPlay(raw);
      if (!play || play.ms < MIN_PLAY_MS || CHAPTER_TITLE.test(play.title)) continue;
      const key = `${play.artist.toLowerCase()}|${play.title.toLowerCase()}`;
      let song = this.songs.get(key);
      if (!song) {
        song = {
          title: play.title,
          artist: play.artist,
          trackId: play.trackId,
          plays: 0,
          msPlayed: 0,
          lastPlayed: play.at,
          months: new Map(),
        };
        this.songs.set(key, song);
      }
      song.plays++;
      song.msPlayed += play.ms;
      if (play.at > song.lastPlayed) song.lastPlayed = play.at;
      song.trackId ??= play.trackId;
      const month = /^\d{4}-\d{2}/.exec(play.at)?.[0];
      if (month) {
        const count = song.months.get(month) ?? { plays: 0, msPlayed: 0 };
        count.plays++;
        count.msPlayed += play.ms;
        song.months.set(month, count);
      }
      added++;
    }
    this.plays += added;
    if (added > 0) this.files++;
    return added;
  }

  /**
   * The songs to upload: the top songs of every period, each tagged with the
   * periods it belongs to, filled up with the most played songs overall.
   */
  summary(): ExportSummary {
    const ranked = Array.from(this.songs.values()).sort(byPlays);
    const periods = topSongsByPeriod(ranked);
    const periodsOf = new Map<SongStats, string[]>();
    for (const [period, songs] of periods) {
      for (const song of songs) periodsOf.set(song, [...(periodsOf.get(song) ?? []), period]);
    }
    // Too little from the last 12 months: the all-time favourites stand in
    const topPeriod = periods.has('recent') ? 'recent' : 'all';
    const upload = Array.from(new Set([...periodsOf.keys(), ...ranked])).slice(0, MAX_UPLOAD_TRACKS);
    const maxPlays = ranked[0]?.plays ?? 1;
    const tracks: HistoryTrackDto[] = upload.map((s, i) => ({
      id: s.trackId ? `spotify-${s.trackId}` : `upload-${i}`,
      title: s.title,
      artist: s.artist,
      playedAt: s.lastPlayed,
      source: 'upload',
      ...(periodsOf.get(s)?.includes(topPeriod) ? { isTop: true } : {}),
      ...(periodsOf.has(s) ? { periods: periodsOf.get(s) } : {}),
      weight: Math.max(1, Math.round((MAX_WEIGHT * s.plays) / maxPlays)),
    }));
    return { tracks, plays: this.plays, songs: this.songs.size, files: this.files };
  }
}

function byPlays(a: PlayCount, b: PlayCount): number {
  return b.plays - a.plays || b.msPlayed - a.msPlayed;
}

/**
 * Top songs per period id: "recent" (last 12 months), "all", then the years,
 * newest first — that way the oldest years lose songs if the upload is full.
 */
function topSongsByPeriod(ranked: SongStats[]): Map<string, SongStats[]> {
  const topOf = (count: number, includes: (month: string) => boolean): SongStats[] => {
    const counted: Array<PlayCount & { song: SongStats }> = [];
    for (const song of ranked) {
      const sum = { song, plays: 0, msPlayed: 0 };
      for (const [month, c] of song.months) {
        if (!includes(month)) continue;
        sum.plays += c.plays;
        sum.msPlayed += c.msPlayed;
      }
      if (sum.plays > 0) counted.push(sum);
    }
    return counted.sort(byPlays).slice(0, count).map((c) => c.song);
  };

  const periods = new Map<string, SongStats[]>();
  const add = (id: string, songs: SongStats[]) => {
    if (songs.length >= MIN_PERIOD_SONGS) periods.set(id, songs);
  };

  const months = Array.from(new Set(ranked.flatMap((s) => Array.from(s.months.keys())))).sort();
  if (months.length > 0) {
    // Counted back from the last play, not from today: exports get old
    const first = monthsBefore(months[months.length - 1], 11);
    add('recent', topOf(TOP_TRACKS, (m) => m >= first));
  }
  periods.set('all', ranked.slice(0, TOP_TRACKS));
  const years = Array.from(new Set(months.map((m) => m.slice(0, 4)))).reverse();
  for (const year of years) add(year, topOf(YEAR_TOP_TRACKS, (m) => m.startsWith(year)));
  return periods;
}

/** "2024-03", 11 → "2023-04" */
function monthsBefore(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const total = y * 12 + (m - 1) - n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

function toPlay(raw: unknown): { title: string; artist: string; ms: number; at: string; trackId?: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as ExtendedEntry & BasicEntry;
  // Extended history: podcasts and audiobooks have no track name
  if (typeof e.master_metadata_track_name === 'string' && typeof e.master_metadata_album_artist_name === 'string') {
    const uri = e.spotify_track_uri ?? '';
    return {
      title: e.master_metadata_track_name.trim(),
      artist: e.master_metadata_album_artist_name.trim(),
      ms: Number(e.ms_played) || 0,
      at: e.ts ?? '',
      trackId: uri.startsWith('spotify:track:') ? uri.slice('spotify:track:'.length) : undefined,
    };
  }
  if (typeof e.trackName === 'string' && typeof e.artistName === 'string') {
    return {
      title: e.trackName.trim(),
      artist: e.artistName.trim(),
      ms: Number(e.msPlayed) || 0,
      // "2024-01-31 18:04" (UTC) → ISO
      at: e.endTime ? `${e.endTime.replace(' ', 'T')}:00Z` : '',
    };
  }
  return null;
}

/** Export files with plays in them; the rest of the export (playlists, account info, …) is skipped. */
function isHistoryFile(name: string): boolean {
  const base = name.split('/').pop() ?? name;
  return /^Streaming_?History.*\.json$/i.test(base);
}

function unzipHistoryFiles(bytes: Uint8Array): Promise<Record<string, Uint8Array>> {
  return new Promise((resolve, reject) => {
    unzip(bytes, { filter: (f) => isHistoryFile(f.name) }, (err, files) => (err ? reject(err) : resolve(files)));
  });
}

/**
 * Read the files a player picked: the export ZIP as Spotify sends it, or
 * the JSON files from it. Throws with a message for the player when nothing
 * in them looks like a streaming history.
 */
export async function readSpotifyExport(files: File[]): Promise<ExportSummary> {
  const agg = new ExportAggregator();
  const decoder = new TextDecoder();
  const addJson = (text: string) => {
    try {
      agg.addFile(JSON.parse(text));
    } catch {
      // not JSON, or not ours — skip the file
    }
  };

  for (const file of files) {
    if (/\.zip$/i.test(file.name)) {
      const entries = await unzipHistoryFiles(new Uint8Array(await file.arrayBuffer()));
      for (const bytes of Object.values(entries)) addJson(decoder.decode(bytes));
    } else if (/\.json$/i.test(file.name)) {
      addJson(await file.text());
    }
  }

  const summary = agg.summary();
  if (summary.tracks.length === 0) {
    throw new Error('Keine Wiedergaben gefunden. Wähle die ZIP von Spotify oder die Dateien „Streaming_History_Audio_…json“.');
  }
  return summary;
}
