# Status

_Stand: 2026-12-05 03:40_

## Ziel
Lobby über mehrere Spiele behalten, Host kann Spieler rauswerfen, Spotify-Datenexport als ganzer Hörverlauf; danach alles live testen.

## Entschieden
- Details in `docs/DECISIONS.md`: ADR 002–004 (Modi, Fairness, „Alle kennen ihn“), ADR 005 (Lobby bleibt, Kick, Export-Upload)
- Export wird im Browser ausgewertet (`src/services/spotify-export.ts`), nur die Top 1000 nach Plays gehen an den Server (Rohdaten ~120 MB)
- Fehlende Jahre aus dem Export werden beim Ziehen per Spotify-Suche nachgeschlagen (`resolveCardYear`); in der Timeline wird eine Karte ohne Jahr übersprungen
- Apple Music Login zurückgestellt (braucht Apple Developer Account)

## Stand
- Erledigt: c93e0ef, Worker-Tests 317 grün, Frontend-Tests 7 grün (erste Frontend-Tests), beide tsc sauber; lokaler API-Durchlauf (Kick, Upload-Import, 2 Matches in derselben Lobby) grün
- Ungeprüft: „Nochmal spielen“ live mit 2 Geräten – Match beenden, beide klicken, beide landen in derselben Lobby, Host startet erneut
- Ungeprüft: Kick live – Host klickt ✕, beim Gerät des entfernten Spielers kommt innert 2 s „Der Host hat dich aus der Lobby entfernt“
- Ungeprüft: Upload live – ZIP aus `C:\Users\Gian\Downloads\my_spotify_data` (oder die JSONs) über „⇪ SPOTIFY-DATEN HOCHLADEN“; danach Timeline mit „Eure Top-Songs“: Jahre müssen stimmen, nicht 2000
- Ungeprüft (älter): „Alle kennen ihn“ zu zweit, Fairness pro Spieler, „Wessen Song?“ mit 2 Geräten, `ReplayPlayer`, Song-Suchfeld im Snippet-Modus

## Nächster Schritt
1. Live-Tests oben auf https://song-guesser-cl2.pages.dev (vorher hart neu laden)

Empfohlenes Modell: sonnet (Tests und kleine Korrekturen nach bestehendem Muster)

## Offene Nebenbefunde (nicht umgesetzt)
- Upload ersetzt einen Spotify-Sync statt ihn zu ergänzen (Sync hätte Jahre und aktuelle Tops)
- Einstellungen, Start und Verlassen prüfen keine Tokens (nur Kick tut es)
- `/games/:code/state` gibt bei fehlendem Match 200 mit `{error}` statt 404
- Beitreten geht auch während eines laufenden Matches (Spieler ist dann erst im nächsten dabei)
- Interpreten-Stufe von „Alle kennen ihn“ evtl. auf Interpreten mit ≥2 Songs pro Spieler beschränken; Deck-Reihenfolge zufällig (Serien möglich); `snippet.feedback` für alle sichtbar

## Achtung
- Dateien sind meist CRLF. Patch-Skripte UTF-8 lesen und Zeilenende übernehmen; Regex mit `\b` nicht über Bash-Heredoc/sed patchen (wurde zu Backspace), lieber Edit-Tool
- Export enthält Hörbuch-Kapitel als Tracks → `CHAPTER_TITLE`-Filter; persönliche Exportdaten nie committen
- `.claude/settings.local.json` und `.claude/launch.json` nicht committen
