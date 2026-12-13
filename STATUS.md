# Status

_Stand: 2026-12-13 16:10_

## Ziel
Mehr als 5 Spieler per Spotify-Login: mehrere Spotify-Apps (je 5 Nutzer im Dev Mode) mit automatischem Wechsel; danach alle offenen Live-Tests.

## Entschieden
- Details in `docs/DECISIONS.md`: ADR 002–005, neu ADR 006 (mehrere Spotify-Apps)
- Worker-Secret `SPOTIFY_CLIENT_IDS` (kommagetrennt, Reihenfolge = Versuchsreihenfolge); `/history/sync` prüft `/me`, bei 403 → `SPOTIFY_NOT_REGISTERED`, Browser versucht nächste App, merkt sich die erfolgreiche (`sg-spotify-client`)
- Jahres-Nachschlagen bleibt bei `SPOTIFY_CLIENT_ID` + Secret
- Apple Music Login zurückgestellt (braucht Apple Developer Account)

## Stand
- Erledigt: b5de010, Worker-Tests 324 grün, Frontend-Tests 14 grün, beide tsc sauber
- Gian hat eine 3. Spotify-App angelegt (Anlegen ging trotz „1 Client ID pro Entwickler“-Regel aus Feb. 2026)
- Offen bei Gian: in `workers` `npx wrangler secret put SPOTIFY_CLIENT_IDS` (alle IDs kommagetrennt); bei jeder App Redirect-URI `https://song-guesser-cl2.pages.dev` + Web API + bis 5 E-Mails
- Ungeprüft: Mehrere Apps live – Spieler, der nur bei App 2 eingetragen ist, klickt „Spotify verbinden“: nach erstem Login automatisch zweiter Login, dann Sync ok; beim nächsten Mal direkt App 2. Spieler auf keiner App: Meldung „nicht freigeschaltet … Datenexport hochladen“
- Ungeprüft (älter): „Nochmal spielen“ mit 2 Geräten; Kick live (Meldung innert 2 s); Upload live (ZIP aus `C:\Users\Gian\Downloads\my_spotify_data`, Jahre müssen stimmen); „Alle kennen ihn“ zu zweit, Fairness, „Wessen Song?“, `ReplayPlayer`, Song-Suchfeld im Snippet-Modus

## Nächster Schritt
1. Nachdem Gian das Secret gesetzt hat: Live-Tests oben auf https://song-guesser-cl2.pages.dev (vorher hart neu laden)

Empfohlenes Modell: sonnet (Tests und kleine Korrekturen nach bestehendem Muster)

## Offene Nebenbefunde (nicht umgesetzt)
- Upload ersetzt einen Spotify-Sync statt ihn zu ergänzen
- Einstellungen, Start und Verlassen prüfen keine Tokens (nur Kick tut es)
- `/games/:code/state` gibt bei fehlendem Match 200 mit `{error}` statt 404
- Beitreten geht auch während eines laufenden Matches
- Last.fm-Benutzername als Verlaufsquelle ohne Nutzergrenze (vorgeschlagen, nicht entschieden)

## Achtung
- Dateien sind meist CRLF. Regex mit `\b` nicht über Bash-Heredoc/sed patchen, lieber Edit-Tool
- Persönliche Exportdaten nie committen; `.claude/settings.local.json` und `.claude/launch.json` nicht committen
- Spotify-Secrets kommen nicht aus CI (deploy.yml), sondern einmalig per `wrangler secret put`
