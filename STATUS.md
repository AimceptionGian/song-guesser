# Status

_Stand: 2026-12-13 21:30_

## Ziel
Mobile-Feedback umgesetzt (ADR 007), Wiederholungsschutz pro Gruppe und Gleichstand (ADR 008); jetzt live testen.

## Entschieden
- Details in `docs/DECISIONS.md`: ADR 002–007, neu ADR 008 (Wiederholungsschutz pro Spielergruppe nach Namen, nur gezogene Karten; Gleichstand = geteilter Sieg)
- Keine Gewichtung nach Hördauer bei „Eure Top-Songs“ (Gian: nicht gewünscht)
- Mehrere Spotify-Apps (ADR 006) laufen live, von Gian bestätigt

## Stand
- Erledigt: c441818 deployt (Worker-Tests 339); davor 34046cb (CI, Deploy Frontend, Deploy Worker grün); Worker-Tests 336, Frontend 14, tsc sauber, `npm run build` erzeugt sw.js + Manifest
- Live bestätigt: Mehrere Spotify-Apps, Song-Liste im Snippet-Modus auf dem Handy
- Ungeprüft: Gleichstand – zwei Spieler mit gleichen Punkten: Finale zeigt „Gleichstand“ und beide Namen, beide Platz 01
- Ungeprüft: Wiederholungsschutz – zwei Spiele hintereinander mit denselben Namen: keine Wiederholung gezogener Songs
- Ungeprüft: Verlassen im Spiel – Spieler B tippt ✕ während A am Zug ist / während B am Zug ist; Spiel läuft weiter ohne B
- Ungeprüft: Host-Werkzeuge – Host tippt 🛠 im HUD, ✕ bei einem Spieler; dessen Gerät zeigt „Der Host hat dich aus dem Spiel entfernt“
- Ungeprüft: Reload/Zurück in Lobby und im Spiel → man bleibt in derselben Lobby bzw. im Spiel
- Ungeprüft: iOS – Eingabefeld antippen zoomt nicht mehr
- Ungeprüft: PWA – Safari „Zum Home-Bildschirm“ / Chrome „App installieren“, Start im Vollbild mit Icon; Spotify-Login aus der installierten App (iOS öffnet evtl. Safari)
- Ungeprüft (älter): „Nochmal spielen“ mit 2 Geräten, Upload live (Jahre), „Alle kennen ihn“, Fairness, „Wessen Song?“, `ReplayPlayer`

## Nächster Schritt
1. Live-Tests oben auf https://song-guesser-cl2.pages.dev (vorher hart neu laden), Funde beheben

Empfohlenes Modell: sonnet (Umsetzung nach klarem Vorschlag und bestehendem Muster)

## Offene Nebenbefunde (nicht umgesetzt)
- Upload ersetzt einen Spotify-Sync statt ihn zu ergänzen
- Einstellungen, Start und Verlassen prüfen keine Tokens (nur Kick); Match-Befehle generell nicht authentifiziert
- `/games/:code/state` gibt bei fehlendem Match 200 mit `{error}` statt 404
- Beitreten geht auch während eines laufenden Matches
- Last.fm-Benutzername als Verlaufsquelle ohne Nutzergrenze (vorgeschlagen)

## Achtung
- Dateien sind meist CRLF. Regex mit `\b` nicht über Bash-Heredoc/sed patchen, lieber Edit-Tool
- Persönliche Exportdaten nie committen; `.claude/settings.local.json` und `.claude/launch.json` nicht committen
- Spotify-Secrets (inkl. `SPOTIFY_CLIENT_IDS`) kommen per `wrangler secret put`, nicht aus CI
- Icons neu erzeugen: `public/logo.svg` ändern, dann `npx pwa-assets-generator`
