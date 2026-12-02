# Status

_Stand: 2026-12-03_

## Ziel
Neue Spielmechaniken testen (Snippet-Teilpunkte, „Wessen Song?“) und Fairness der Verlaufs-Kategorien.

## Entschieden
- Details in `docs/DECISIONS.md` ADR 002 (Snippet/Listener) und ADR 003 (gleicher Anteil pro Spieler)
- Verlaufs-Kategorien teilen reihum pro Spieler aus (`pickBalancedByPlayer` in `workers/src/services/deck-service.ts`), weil die grössere History sonst das Deck dominierte
- Apple Music Login zurückgestellt (braucht Apple Developer Account + MusicKit-Key)

## Stand
- Erledigt: 00655ab Fairness-Fix, Tests 304 grün, tsc sauber; Deploy automatisch per GitHub Actions bei Push auf main
- Ungeprüft: Fairness live – zu zweit „Einer kennt ihn“ oder „Eure Top-Songs“ spielen, Anteil der Songs pro Spieler zählen
- Ungeprüft: Listener-Modus mit 2 Geräten – beide verbinden Spotify, „↻ MEHR SONGS“, „Wessen Song?“ wählen, Runde spielen
- Ungeprüft: `ReplayPlayer` (Song läuft nach Auflösung in Snippet/Buzzer nochmal und stoppt beim nächsten)
- Ungeprüft: Song-Suchfeld im Snippet-Modus (Liste über der Rangliste, Auswahl gibt Teilpunkte)

## Nächster Schritt
1. Live-Tests oben auf https://song-guesser-cl2.pages.dev (vorher hart neu laden)

Empfohlenes Modell: sonnet (Test und kleine Korrekturen nach bestehendem Muster)

## Offene Nebenbefunde (nicht umgesetzt)
- Deck-Reihenfolge bleibt zufällig: Serien von Songs eines Spielers sind möglich (bei Bedarf abwechselnd ordnen)
- `snippet.feedback` aller Spieler (inkl. getipptem Text) ist für alle im State-Poll sichtbar
- Das Song-Suchfeld könnte auch im Buzzer-Modus helfen

## Achtung
- Dateien sind CRLF; grosse Python-Heredocs in Git Bash scheitern („unexpected EOF“), stattdessen Patch-Dateien schreiben
- `.claude/settings.local.json` nie committen
