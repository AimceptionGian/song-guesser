import type { Env } from '../env';

/**
 * All Spotify apps a player may log in with, in the order they are tried.
 * A dev-mode app admits only 5 allowlisted users, so several apps add up.
 *
 * SPOTIFY_CLIENT_IDS (comma separated) sets the order; SPOTIFY_CLIENT_ID is
 * put first when it isn't listed there. Without SPOTIFY_CLIENT_IDS the list
 * is just SPOTIFY_CLIENT_ID.
 */
export function spotifyClientIds(env: Pick<Env, 'SPOTIFY_CLIENT_ID' | 'SPOTIFY_CLIENT_IDS'>): string[] {
  const ids = (env.SPOTIFY_CLIENT_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const single = env.SPOTIFY_CLIENT_ID?.trim();
  if (single && !ids.includes(single)) ids.unshift(single);
  return [...new Set(ids)];
}

/**
 * Spotify answers 403 for every Web API call of a user who isn't on the
 * app's allowlist (dev mode) — login and token exchange still succeed.
 * Checked once up front with /me so the client can try the next app.
 */
export async function isSpotifyUserRegistered(accessToken: string): Promise<boolean> {
  const res = await fetch('https://api.spotify.com/v1/me', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return res.status !== 403;
}
