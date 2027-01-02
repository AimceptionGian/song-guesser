# Status

_Stand: 2027-01-02 01:52_

Kurz: Playlists und gemischte Jahre geplant; als Nächstes umsetzen

## Ziel
Playlists per Link als Songquelle in der Lobby und möglichst verschiedene Jahre in der Timeline, nach `SPEC.md`.

## Entschieden
- Neues Feature: `SPEC.md` (von Gian bestätigt); Bisheriges: `docs/DECISIONS.md` (ADR 002–010)
- Keine Gewichtung nach Hördauer bei „Eure Top-Songs“ (Gian: nicht gewünscht)

## Stand
- Erledigt: Spec geschrieben, noch kein Code. Alles Frühere ist live getestet (2026-12-30)
- Geprüft vom PC aus: Spotify-Einbett-Seite und Deezer-API liefern Name, Bild und Songs ohne Login
- Ungeprüft: Spotify-Abruf vom Cloudflare-Worker aus – kleinen Abruf deployen und mit Playlist `37i9dQZF1DX4UtSsGT1Sbe` aufrufen

## Nächster Schritt
1. `SPEC.md` umsetzen, zuerst den Spotify-Abruf vom deployten Worker testen (Deploy: `.github/workflows/deploy.yml`). Blockiert Spotify: stoppen und Gian fragen

Empfohlenes Modell: sonnet (Umsetzung nach Spec)

## Ideen von Gian (noch nicht umsetzen)
- Playlists dauerhaft speichern, zusammen mit der Datenbank (2027-01-02)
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
