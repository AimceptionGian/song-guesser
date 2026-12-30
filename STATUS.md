# Status

_Stand: 2026-12-30 02:35_

Kurz: Alles live getestet und in Ordnung; nächstes Feature offen

## Ziel
Mobile-Feedback (ADR 007), Wiederholungsschutz und Gleichstand (ADR 008), Zeitraum für „Eure Top-Songs“ (ADR 009), Punktekorrektur (ADR 010) live abnehmen.

## Entschieden
- Details in `docs/DECISIONS.md` (ADR 002–010)
- Keine Gewichtung nach Hördauer bei „Eure Top-Songs“ (Gian: nicht gewünscht)

## Stand
- Von Gian am Handy getestet (2026-12-30): alle bisher offenen Punkte in Ordnung
- Live per API geprüft (2026-12-30, Wegwerf-Lobbys „QA-…“): Punkte ±, auch im Finale; Nicht-Host abgewiesen; Verlassen am/nicht am Zug; Host entfernt Spieler am Zug; keine Wiederholung über 3 Spiele (18 Songs, Timeline ohne Verlauf)
- Live bestätigt: Mehrere Spotify-Apps, Song-Liste im Snippet-Modus auf dem Handy

## Nächster Schritt
1. Nichts offen: Gian fragen, was als Nächstes kommt (Vorschlag: Rangliste aus „Ideen“, vorher `grill`)

Empfohlenes Modell: opus (Planung eines neuen Features)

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
