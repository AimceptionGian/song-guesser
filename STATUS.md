# Status

_Stand: 2027-01-02 02:27_

Kurz: Vier Designvarianten zum Vergleich fertig; als Nächstes wählt Gian eine

## Ziel
Neues Design für die App finden: Gian vergleicht Prototypen, erst nach seiner Wahl wird umgebaut. Playlist-Feature (`SPEC.md`) ist live, der Handy-Test steht aus.

## Entschieden
- `SPEC.md` umgesetzt, Begründungen in `docs/DECISIONS.md` (ADR 011; Früheres ADR 002–010)
- Kurzlinks (`link.deezer.com`, `spotify.link`) werden abgewiesen: eingegebene URLs werden nie abgerufen
- Keine Gewichtung nach Hördauer bei „Eure Top-Songs“ (Gian: nicht gewünscht)
- Designvarianten: Prototypen getrennt von der App, fremde Design-Skills nur gelesen, nicht installiert. Empfehlung an Gian: B Plattenregal

## Stand
- Erledigt: Feature gebaut, Spec-Review (3 Funde behoben), Worker 363 und Frontend 17 Tests grün, Build grün
- Live geprüft am Worker: Spotify- und Deezer-Link hinzufügen/entfernen, Fehlermeldungen, Host-Token, Start, erste Karte mit Preview
- Ungeprüft: Frontend am Handy – Lobby: Kachel „Playlists“, Links einfügen, Karten bei Host und Mitspieler, Entfernen, „Zuletzt benutzt“ nach Neuladen, Timeline spielen
- Designvarianten als klickbare Prototypen mit Beispieldaten: `docs/design-varianten/index.html` (A Bühne, B Plattenregal, C Jassabend, D Netzplan). Nichts davon ist in der App; ansehen mit `npm run dev`, dann `/docs/design-varianten/index.html`
- Ungeprüft: Prototypen auf echtem Handy; Desktopbreite nur in einzelnen Bildschirmen angesehen (Handygrösse im Browser: Durchklicken, Ziehen, Pfeiltasten ok)

## Nächster Schritt
1. Gians Wahl abwarten: A, B, C, D, Mischung oder keine. Danach Umbau planen (Skill `grill`, neue Spec), Vorlage ist die gewählte Datei in `docs/design-varianten/`
2. Rückmeldung zum Handy-Test der Playlists erfragen und Gefundenes beheben

Empfohlenes Modell: opus (Design-Umbau planen)

## Ideen von Gian (noch nicht umsetzen)
- Playlists dauerhaft speichern, zusammen mit der Datenbank (2027-01-02)
- Rangliste über mehrere Spiele, evtl. Nutzerkonten, im bestehenden Cloudflare-Speicher. Kein Homeserver: Gian will keine Router-Ports öffnen. Offen: wie Spieler wiedererkannt werden (IDs sind pro Lobby neu)

## Offene Nebenbefunde (nicht umgesetzt)
- `/games/:code/guess` mit fehlenden Feldern gibt 500 statt 400 (die App selbst sendet korrekt)
- Upload ersetzt einen Spotify-Sync statt ihn zu ergänzen
- Einstellungen, Start und Verlassen prüfen keine Tokens (nur Kick, Punktekorrektur, Playlists); Match-Befehle generell nicht authentifiziert
- `/games/:code/state` gibt bei fehlendem Match 200 mit `{error}` statt 404
- Beitreten geht auch während eines laufenden Matches
- Last.fm-Benutzername als Verlaufsquelle ohne Nutzergrenze (vorgeschlagen)
- Ist die Preview-Suche für eine Karte nicht erreichbar, zieht der nächste Versuch wieder dieselbe

## Achtung
- Es gibt kein `npm run lint`; die CI prüft mit `npx tsc --noEmit` und Tests
- Dateien sind meist CRLF. Regex mit `\b` nicht über Bash-Heredoc/sed patchen, lieber Edit-Tool
- Persönliche Exportdaten nie committen; `.claude/settings.local.json` und `.claude/launch.json` nicht committen
- Spotify-Secrets (inkl. `SPOTIFY_CLIENT_IDS`) kommen per `wrangler secret put`, nicht aus CI
- Icons neu erzeugen: `public/logo.svg` ändern, dann `npx pwa-assets-generator`
- In Remote-Sessions kein Browser: Playwright-Download verschwindet nach jedem Befehl, nicht erneut versuchen
