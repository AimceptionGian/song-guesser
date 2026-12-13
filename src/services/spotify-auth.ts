// ─── Spotify OAuth (Authorization Code + PKCE) ───
// Runs entirely in the browser: PKCE needs no client secret, only the
// public client ID (served by the backend via /api/config). After the
// redirect back, the lobby session is restored from localStorage.

const VERIFIER_KEY = 'sg-spotify-verifier';
const PENDING_KEY = 'sg-spotify-pending';

// user-library-read (liked songs) is by far the largest history source and
// what makes the "Alle kennen ihn" intersection big enough to play.
export const SPOTIFY_SCOPES = 'user-read-recently-played user-top-read user-library-read';

/**
 * Bumped whenever the synced history gets richer (new scope or source).
 * A cached history from an older version is still imported, but the lobby
 * offers a re-sync so the player picks up the bigger history.
 */
export const HISTORY_VERSION = 3; // 3: listening weight per track ("Wessen Song?")

/** Lobby session info persisted across the OAuth redirect. */
export interface PendingSpotifyAuth {
  lobbyCode: string;
  playerId: string;
  isHost: boolean;
  token: string;
  /** Spotify app this login runs against (the code only works with it). */
  clientId?: string;
  /** Apps already tried that don't have this user on their allowlist. */
  triedClientIds?: string[];
}

// ─── Several Spotify apps ───
// A dev-mode app admits only 5 allowlisted users, so the backend may offer
// several. Nobody knows up front which one a player is on: Spotify lets
// anyone log in and only refuses the API calls afterwards. So the apps are
// tried in turn, and the one that worked is remembered for next time.

const PREFERRED_CLIENT_KEY = 'sg-spotify-client';

export function clientIdsFromConfig(cfg: { spotifyClientId: string | null; spotifyClientIds?: string[] }): string[] {
  if (cfg.spotifyClientIds?.length) return cfg.spotifyClientIds;
  return cfg.spotifyClientId ? [cfg.spotifyClientId] : [];
}

/**
 * The app to log in with next: the remembered one first, then the rest in
 * the configured order, skipping those already tried. Null when none is left.
 */
export function nextClientId(ids: string[], tried: string[] = [], preferred: string | null = null): string | null {
  const order = preferred && ids.includes(preferred) ? [preferred, ...ids.filter((id) => id !== preferred)] : ids;
  return order.find((id) => !tried.includes(id)) ?? null;
}

export function getPreferredClientId(): string | null {
  return localStorage.getItem(PREFERRED_CLIENT_KEY);
}

export function setPreferredClientId(clientId: string | null): void {
  if (clientId) localStorage.setItem(PREFERRED_CLIENT_KEY, clientId);
  else localStorage.removeItem(PREFERRED_CLIENT_KEY);
}

function base64UrlEncode(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Kick off the Spotify authorization flow. Persists the PKCE verifier and
 * the lobby session, then navigates away to accounts.spotify.com.
 */
export async function beginSpotifyAuth(clientId: string, pending: PendingSpotifyAuth): Promise<void> {
  const verifier = base64UrlEncode(crypto.getRandomValues(new Uint8Array(48)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = base64UrlEncode(new Uint8Array(digest));

  localStorage.setItem(VERIFIER_KEY, verifier);
  localStorage.setItem(PENDING_KEY, JSON.stringify({ ...pending, clientId }));

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: window.location.origin,
    scope: SPOTIFY_SCOPES,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  });
  window.location.href = `https://accounts.spotify.com/authorize?${params.toString()}`;
}

export function getPendingAuth(): PendingSpotifyAuth | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    return raw ? (JSON.parse(raw) as PendingSpotifyAuth) : null;
  } catch {
    return null;
  }
}

export function clearPendingAuth(): void {
  localStorage.removeItem(PENDING_KEY);
  localStorage.removeItem(VERIFIER_KEY);
}

/**
 * Exchange the authorization code for a user access token (PKCE).
 * Returns null when the exchange fails or no verifier is stored.
 */
export async function exchangeCodeForToken(clientId: string, code: string): Promise<string | null> {
  const verifier = localStorage.getItem(VERIFIER_KEY);
  if (!verifier) return null;

  try {
    const res = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        grant_type: 'authorization_code',
        code,
        redirect_uri: window.location.origin,
        code_verifier: verifier,
      }),
    });
    if (!res.ok) {
      console.warn('[SpotifyAuth] token exchange failed:', res.status, await res.text().catch(() => ''));
      return null;
    }
    const body = (await res.json()) as { access_token?: string };
    return body.access_token ?? null;
  } catch (err) {
    console.warn('[SpotifyAuth] token exchange error:', err);
    return null;
  }
}
