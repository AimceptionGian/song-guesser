# Status

_Stand: 2026-12-30 02:35_

Kurz: Server live per API geprüft; als Nächstes am Handy testen

## Ziel
Mobile-Feedback (ADR 007), Wiederholungsschutz und Gleichstand (ADR 008), Zeitraum für „Eure Top-Songs“ (ADR 009), Punktekorrektur (ADR 010) live abnehmen.

## Entschieden
- Details in `docs/DECISIONS.md` (ADR 002–010)
- Keine Gewichtung nach Hördauer bei „Eure Top-Songs“ (Gian: nicht gewünscht)

## Stand
- Live per API geprüft (2026-12-30, Wegwerf-Lobbys „QA-…“): Punkte ±, auch im Finale; Nicht-Host abgewiesen; Verlassen am/nicht am Zug; Host entfernt Spieler am Zug; keine Wiederholung über 3 Spiele (18 Songs, Timeline ohne Verlauf)
- Live bestätigt: Mehrere Spotify-Apps, Song-Liste im Snippet-Modus auf dem Handy
- Ungeprüft: Knöpfe −/+ – als Host 🛠 im Spiel und „Punkte korrigieren“ im Finale; zweites Gerät zeigt den neuen Stand
- Ungeprüft: ✕ (Verlassen) und 🛠 → ✕ (Entfernen) in der Oberfläche; entferntes Gerät zeigt „Der Host hat dich aus dem Spiel entfernt“
- Ungeprüft: Erkennung beim Spielen – nur Nachname (z. B. „Jackson“) zählt nicht
- Ungeprüft: Gleichstand – Finale zeigt „Gleichstand“, beide Namen, beide Platz 01
- Ungeprüft: Zeitraum – alle laden ihren Export neu hoch, „Eure Top-Songs“, Host stellt ein Jahr ein; nur Songs aus dem Jahr
- Ungeprüft: Reload/Zurück in Lobby und Spiel → man bleibt drin
- Ungeprüft: iOS – Eingabefeld antippen zoomt nicht
- Ungeprüft: PWA – installieren (Safari/Chrome), Vollbild mit Icon, Spotify-Login aus der App
- Ungeprüft (älter): „Nochmal spielen“ mit 2 Geräten, Upload live (Jahre), „Alle kennen ihn“, Fairness, „Wessen Song?“, `ReplayPlayer`

## Nächster Schritt
1. Gian testet die offenen Punkte am Handy auf https://song-guesser-cl2.pages.dev (vorher hart neu laden); gemeldete Funde beheben

Empfohlenes Modell: sonnet (Fehlerbehebung nach bestehendem Muster)

## Ideen von Gian (2026-12-19, noch nicht umsetzen)
- Rangliste über mehrere Spiele, evtl. Nutzerkonten, im bestehenden Cloudflare-Speicher. Kein Homeserver: Gian will keine Router-Ports öffnen. Offen: wie Spieler wiedererkannt werden (IDs sind pro Lobby neu)

## Offene Nebenbefunde (nicht umgesetzt)
- `/games/:code/guess` mit fehlenden Feldern gibt 500 statt 400 (die App selbst sendet korrekt)
- Upload ersetzt einen Spotify-Sync statt ihn zu ergänzen
- Einstellungen, Start und Verlassen prüfen keine Tokens (nur Kick und Punktekorrektur); Match-Befehle generell nicht authentifiziert
- `/games/:code/state` gibt bei fehlendem Match 200 mit `{error}` statt 404
- Beitreten geht auch während eines laufenden Matches
- Last.fm-Benutzername als Verlaufsquelle ohne Nutzergrenze (vorgeschlagen)

## Achtung
- Dateien sind meist CRLF. Regex mit `\b` nicht über Bash-Heredoc/sed patchen, lieber Edit-Tool
- Persönliche Exportdaten nie committen; `.claude/settings.local.json` und `.claude/launch.json` nicht committen
- Spotify-Secrets (inkl. `SPOTIFY_CLIENT_IDS`) kommen per `wrangler secret put`, nicht aus CI
- Icons neu erzeugen: `public/logo.svg` ändern, dann `npx pwa-assets-generator`
- In Remote-Sessions kein Browser: Playwright-Download verschwindet nach jedem Befehl, nicht erneut versuchen
