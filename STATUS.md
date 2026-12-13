# Status

_Stand: 2026-12-13 20:45_

## Ziel
Mobile-Feedback von Gian umsetzen (Verlassen/Entfernen im Spiel, Session nach Reload, iOS-Zoom, PWA); danach Song-Auswahl bei „Eure Top-Songs“ verbessern.

## Entschieden
- Details in `docs/DECISIONS.md`: ADR 002–006, neu ADR 007 (remove_player im Match, Host-Werkzeuge 🛠, Session-Wiederherstellung, PWA)
- Mehrere Spotify-Apps (ADR 006) laufen live, von Gian bestätigt

## Stand
- Erledigt: 34046cb deployt (CI, Deploy Frontend, Deploy Worker grün); Worker-Tests 336, Frontend 14, tsc sauber, `npm run build` erzeugt sw.js + Manifest
- Live bestätigt: Mehrere Spotify-Apps, Song-Liste im Snippet-Modus auf dem Handy
- Ungeprüft: Verlassen im Spiel – Spieler B tippt ✕ während A am Zug ist / während B am Zug ist; Spiel läuft weiter ohne B
- Ungeprüft: Host-Werkzeuge – Host tippt 🛠 im HUD, ✕ bei einem Spieler; dessen Gerät zeigt „Der Host hat dich aus dem Spiel entfernt“
- Ungeprüft: Reload/Zurück in Lobby und im Spiel → man bleibt in derselben Lobby bzw. im Spiel
- Ungeprüft: iOS – Eingabefeld antippen zoomt nicht mehr
- Ungeprüft: PWA – Safari „Zum Home-Bildschirm“ / Chrome „App installieren“, Start im Vollbild mit Icon; Spotify-Login aus der installierten App (iOS öffnet evtl. Safari)
- Ungeprüft (älter): „Nochmal spielen“ mit 2 Geräten, Upload live (Jahre), „Alle kennen ihn“, Fairness, „Wessen Song?“, `ReplayPlayer`

## Nächster Schritt
1. Gians Entscheid zur Top-Songs-Auswahl abwarten (Vorschlag im Chat 2026-12-13): in `workers/src/services/deck-service.ts` `buildHistoryDeck` nach `weight` gewichtet ziehen statt zufällig; Wiederholungsschutz (`lobby-registry.ts` recent-picks, global 150/12 h, ganzes Deck) pro Spielergruppe und nur gezogene Karten zählen
2. Danach Live-Tests oben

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
