# Status

_Stand: 2027-01-02 02:50_

Kurz: Prototyp Karte einsortieren fertig; als Nächstes Gians Urteil, dann Einbau

## Ziel
Design der App in Einzelteilen verbessern, kein Gesamtdesign übernehmen. Playlist-Feature (`SPEC.md`) ist live, der Handy-Test steht aus.

## Entschieden
- `SPEC.md` umgesetzt, Begründungen in `docs/DECISIONS.md` (ADR 011; Früheres ADR 002–010)
- Kurzlinks (`link.deezer.com`, `spotify.link`) werden abgewiesen: eingegebene URLs werden nie abgerufen
- Keine Gewichtung nach Hördauer bei „Eure Top-Songs“ (Gian: nicht gewünscht)
- Gians Urteil zu den Varianten (2027-01-02): **Sicher übernehmen** nur aus C das Ziehen der verdeckten Karte zwischen die liegenden Karten samt Animation und Jahreswahl (wie Hitster; erklärt die Timeline, die Testspieler nicht verstanden haben). Kartenlook, Jassteppich und Schiefertafel nicht übernehmen. An B gefällt die herausschauende Platte. A unpraktisch und nicht hübsch. C und D gut umgesetzt, aber ohne Bezug zu Musik
- Kritik für weitere Entwürfe: Thema muss Musik sein, nicht nur fürs Handy gestalten, Layouts müssen sich wirklich unterscheiden
- Fremde Design-Skills nur gelesen, nicht installiert

## Stand
- Erledigt: Feature gebaut, Spec-Review (3 Funde behoben), Worker 363 und Frontend 17 Tests grün, Build grün
- Live geprüft am Worker: Spotify- und Deezer-Link hinzufügen/entfernen, Fehlermeldungen, Host-Token, Start, erste Karte mit Preview
- Ungeprüft: Frontend am Handy – Lobby: Kachel „Playlists“, Links einfügen, Karten bei Host und Mitspieler, Entfernen, „Zuletzt benutzt“ nach Neuladen, Timeline spielen
- Designvarianten als klickbare Prototypen mit Beispieldaten: `docs/design-varianten/index.html` (A Bühne, B Plattenregal, C Jassabend, D Netzplan). Nichts davon ist in der App; ansehen mit `npm run dev`, dann `/docs/design-varianten/index.html`
- Prototyp «Karte einsortieren» im heutigen Stil: `docs/design-varianten/karte-einsortieren.html` (0/2/4/9 liegende Karten, Spieler- und Zuschauersicht, Auflösung mit Umdrehen als Vorschlag). Im Browser bei 390×844 und 1366×800 geprüft. Gian wollte ihn vor dem Einbau sehen
- Ungeprüft: Prototypen auf echtem Handy; Desktopbreite nur in einzelnen Bildschirmen angesehen (Handygrösse im Browser: Durchklicken, Ziehen, Pfeiltasten ok)

## Nächster Schritt
1. Nach Gians Ja: Karten-Einsortieren in `src/components/Timeline.tsx` einbauen, im heutigen Stil, auch für Zuschauer live. Vorlage `docs/design-varianten/karte-einsortieren.html` (`layout()`). Ursache der Verwirrung heute: keine eigene Karte sichtbar, die liegenden Karten sind zentriert und passen nicht zur Jahresskala darunter
   Weitere Vorschläge (noch nicht entschieden): Desktop-Layout zweispaltig (heute 720px, eine Spalte), Punkte nur einmal zeigen (heute Chips und Scoreboard), Karte bei der Auflösung umdrehen und an den richtigen Platz gleiten lassen, drehende Platte beim Abspielen, Emoji-Icons ersetzen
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
