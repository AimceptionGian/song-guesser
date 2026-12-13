// ─── Environment bindings ───

export interface Env {
  MATCH_ROOM: DurableObjectNamespace;
  LOBBY_REGISTRY: DurableObjectNamespace;
  JAMENDO_CLIENT_ID?: string;
  // Spotify integration (optional – for history sync only)
  SPOTIFY_CLIENT_ID?: string;
  SPOTIFY_CLIENT_SECRET?: string;
  // Further Spotify apps for the player login, comma separated. A dev-mode
  // app admits only 5 allowlisted users, so several apps add up. The
  // secret above (year lookups) stays tied to SPOTIFY_CLIENT_ID.
  SPOTIFY_CLIENT_IDS?: string;
  // MongoDB Atlas Data API (optional – for persistent storage)
  MONGODB_API_URL?: string;
  MONGODB_API_KEY?: string;
  MONGODB_DATABASE?: string;
  MONGODB_LOBBY_COLLECTION?: string;
  MONGODB_SESSION_COLLECTION?: string;
  MONGODB_MATCH_COLLECTION?: string;
}