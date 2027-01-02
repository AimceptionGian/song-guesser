import { useEffect, useState } from 'react';
import { api, getRecentPlaylists, rememberPlaylists, playlistUrl } from '../services/api-client';
import type { PlaylistSummary } from '../services/api-client';

const MAX_PLAYLISTS = 5;

interface Props {
  code: string;
  hostId: string;
  token: string;
  isHost: boolean;
  playlists: PlaylistSummary[];
  /** Reload the lobby after a change. */
  onChanged: () => Promise<void> | void;
}

const keyOf = (p: { source: string; id: string }) => `${p.source}:${p.id}`;
const sourceLabel = (source: string) => (source === 'spotify' ? 'Spotify' : 'Deezer');

/** Song source of the "Playlists" category: cards for everyone, editing for the host. */
export default function PlaylistPicker({ code, hostId, token, isHost, playlists, onChanged }: Props) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isHost) rememberPlaylists(playlists);
  }, [isHost, playlists]);

  const change = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await onChanged();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Das hat nicht geklappt.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = (link: string) => change(() => api.addPlaylist(code, { hostId, token, url: link }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (url.trim() && await add(url.trim())) setUrl('');
  };

  const current = new Set(playlists.map(keyOf));
  const full = playlists.length >= MAX_PLAYLISTS;
  const recent = isHost && !full ? getRecentPlaylists().filter((p) => !current.has(keyOf(p))) : [];

  return (
    <div className="panel-inset" style={{ marginTop: 10, padding: '10px 12px', fontSize: '0.74rem', lineHeight: 1.5, color: 'var(--muted)' }}>
      {playlists.length === 0 && (
        <div>{isHost ? 'Noch keine Playlist. Füg einen Link ein:' : 'Der Host hat noch keine Playlist hinzugefügt.'}</div>
      )}

      {playlists.map((p) => (
        <div key={keyOf(p)} style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
          <Cover image={p.image} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ color: 'var(--ink)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {p.name}
            </div>
            <div style={{ color: 'var(--dim)', fontSize: '0.66rem' }}>{sourceLabel(p.source)} · {p.songCount} Songs</div>
          </div>
          {isHost && (
            <button
              className="chip"
              disabled={busy}
              aria-label={`${p.name} entfernen`}
              onClick={() => change(() => api.removePlaylist(code, { hostId, token, source: p.source, id: p.id }))}
            >✕</button>
          )}
        </div>
      ))}

      {isHost && !full && (
        <form onSubmit={submit} style={{ display: 'flex', gap: 6, marginTop: 8 }}>
          <input
            className="text-input"
            style={{ flex: 1, minWidth: 0, fontSize: '0.8rem' }}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="Spotify- oder Deezer-Link"
            aria-label="Playlist-Link"
          />
          <button type="submit" className="chip" disabled={busy || !url.trim()}>
            {busy ? '⏳' : 'Hinzufügen'}
          </button>
        </form>
      )}

      {recent.length > 0 && (
        <>
          <div style={{ marginTop: 10, color: 'var(--dim)' }}>Zuletzt benutzt</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
            {recent.map((p) => (
              <button
                key={keyOf(p)}
                className="chip"
                disabled={busy}
                onClick={() => add(playlistUrl(p))}
                style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                + {p.name}
              </button>
            ))}
          </div>
        </>
      )}

      {error && <div className="error-banner" style={{ marginTop: 8 }}>{error}</div>}
    </div>
  );
}

function Cover({ image }: { image: string | null }) {
  const style = { width: 44, height: 44, borderRadius: 8, flexShrink: 0 };
  return image
    ? <img src={image} alt="" style={{ ...style, objectFit: 'cover' }} />
    : <span style={{ ...style, display: 'grid', placeItems: 'center', background: 'var(--bg-2)', fontSize: 20 }}>🎧</span>;
}
