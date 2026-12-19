import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { ExportAggregator, readSpotifyExport, MAX_WEIGHT, MIN_PLAY_MS, TOP_TRACKS, MAX_UPLOAD_TRACKS } from '../spotify-export';

const play = (title: string, artist: string, ms = 200_000, ts = '2024-01-01T10:00:00Z', id = title) => ({
  ts,
  ms_played: ms,
  master_metadata_track_name: title,
  master_metadata_album_artist_name: artist,
  spotify_track_uri: `spotify:track:${id}`,
});

describe('ExportAggregator', () => {
  it('ranks songs by plays of 30 s or more and scales the weight to the most played song', () => {
    const agg = new ExportAggregator();
    agg.addFile([
      play('A', 'X'), play('A', 'X'), play('A', 'X'), play('A', 'X'),
      play('B', 'Y'), play('B', 'Y'),
      play('C', 'Z', MIN_PLAY_MS - 1), // a skip doesn't count
    ]);
    const { tracks, plays, songs } = agg.summary();
    expect(tracks.map((t) => t.title)).toEqual(['A', 'B']);
    expect(tracks[0]).toMatchObject({ id: 'spotify-A', artist: 'X', source: 'upload', isTop: true, weight: MAX_WEIGHT });
    expect(tracks[1].weight).toBe(MAX_WEIGHT / 2);
    expect(plays).toBe(6);
    expect(songs).toBe(2);
  });

  it('merges a song across files and keeps the last play time', () => {
    const agg = new ExportAggregator();
    agg.addFile([play('A', 'X', 200_000, '2020-05-01T00:00:00Z', 'id1')]);
    agg.addFile([play('a', 'x', 200_000, '2023-05-01T00:00:00Z', 'id2')]);
    const { tracks } = agg.summary();
    expect(tracks).toHaveLength(1);
    expect(tracks[0].playedAt).toBe('2023-05-01T00:00:00Z');
  });

  it('skips podcasts and reads the shorter account-data format', () => {
    const agg = new ExportAggregator();
    agg.addFile([
      { ts: '2024-01-01T00:00:00Z', ms_played: 900_000, master_metadata_track_name: null, episode_name: 'Talk' },
      { endTime: '2024-01-31 18:04', artistName: 'Röyksopp', trackName: 'Eple', msPlayed: 180_000 },
    ]);
    const { tracks } = agg.summary();
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({ title: 'Eple', artist: 'Röyksopp', playedAt: '2024-01-31T18:04:00Z' });
    expect(tracks[0].id).toMatch(/^upload-/);
  });

  it('leaves out audiobook chapters', () => {
    const agg = new ExportAggregator();
    agg.addFile([play('Mein Buch, Kapitel 12', 'Autor'), play('Chapter 3: The End', 'Author'), play('Song', 'Band')]);
    expect(agg.summary().tracks.map((t) => t.title)).toEqual(['Song']);
  });

  it('flags only the most played songs as top tracks', () => {
    const agg = new ExportAggregator();
    agg.addFile(Array.from({ length: TOP_TRACKS + 5 }, (_, i) => play(`S${i}`, 'X')));
    const { tracks } = agg.summary();
    expect(tracks.filter((t) => t.isTop)).toHaveLength(TOP_TRACKS);
  });
});

describe('top-song periods', () => {
  /** `n` songs, each played `times` times in the given month. */
  const songs = (prefix: string, n: number, month: string, times = 1) =>
    Array.from({ length: n * times }, (_, i) => play(`${prefix}${i % n}`, 'X', 200_000, `${month}-15T10:00:00Z`));
  const summarize = (...plays: ReturnType<typeof songs>[]) => {
    const agg = new ExportAggregator();
    agg.addFile(plays.flat());
    return agg.summary().tracks;
  };

  it('tags songs with their periods; isTop means the last 12 months, not all time', () => {
    const tracks = summarize(songs('Alt', 20, '2021-05', 3), songs('Neu', 20, '2024-03'), songs('Selten', 2, '2019-01'));
    const of = (title: string) => tracks.find((t) => t.title === title)!;
    expect(of('Alt0').periods).toEqual(['all', '2021']);
    expect(of('Alt0').isTop).toBeUndefined();
    expect(of('Neu0').periods).toEqual(['recent', 'all', '2024']);
    expect(of('Neu0').isTop).toBe(true);
    // Two songs are too few to offer 2019
    expect(of('Selten0').periods).toEqual(['all']);
  });

  it('counts the 12 months back from the last play, across the turn of the year', () => {
    const tracks = summarize(songs('Davor', 20, '2023-03', 5), songs('Erster', 20, '2023-04'), songs('Letzter', 20, '2024-03'));
    const recent = tracks.filter((t) => t.isTop).map((t) => t.title);
    expect(recent).toHaveLength(40);
    expect(recent.some((t) => t.startsWith('Davor'))).toBe(false);
  });

  it('keeps period songs that are not among the most played overall, within the limit', () => {
    const tracks = summarize(songs('Alt', MAX_UPLOAD_TRACKS, '2020-01', 2), songs('Neu', 20, '2024-03'));
    expect(tracks).toHaveLength(MAX_UPLOAD_TRACKS);
    expect(tracks.filter((t) => t.title.startsWith('Neu') && t.isTop)).toHaveLength(20);
    expect(new Set(tracks.map((t) => t.id)).size).toBe(MAX_UPLOAD_TRACKS);
  });
});

describe('readSpotifyExport', () => {
  it('reads the streaming history out of the export ZIP and ignores other files', async () => {
    const zip = zipSync({
      'Spotify Extended Streaming History/Streaming_History_Audio_2024.json': strToU8(JSON.stringify([play('A', 'X')])),
      'Spotify Extended Streaming History/ReadMeFirst.pdf': strToU8('%PDF'),
      'Spotify Account Data/Playlist1.json': strToU8(JSON.stringify([play('P', 'Q')])),
    });
    const file = new File([zip], 'my_spotify_data.zip');
    const { tracks, files } = await readSpotifyExport([file]);
    expect(tracks.map((t) => t.title)).toEqual(['A']);
    expect(files).toBe(1);
  });

  it('fails with a hint when nothing looks like a streaming history', async () => {
    const file = new File(['{"not": "a history"}'], 'Userdata.json');
    await expect(readSpotifyExport([file])).rejects.toThrow(/Keine Wiedergaben/);
  });
});
