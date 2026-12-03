# Status

_Stand: 2026-12-03 18:09_

## Ziel
Neue Spielmechaniken live testen („Alle kennen ihn“, Snippet-Teilpunkte, „Wessen Song?“) und Fairness der Verlaufs-Kategorien.

## Entschieden
- Details in `docs/DECISIONS.md`: ADR 002 (Snippet/Listener), ADR 003 (gleicher Anteil pro Spieler), ADR 004 („Alle kennen ihn“ zählt gemeinsame Interpreten)
- „Alle kennen ihn“ ist in Stufen aufgebaut (`buildSharedPools` in `workers/src/services/category-service.ts`): gemeinsame Songs, dann Songs von Interpreten, die alle hören, dann wie bisher Songs, die einer kennt. Grund: live waren nur 4 von mindestens 5 Songs gemeinsam
- Apple Music Login zurückgestellt (braucht Apple Developer Account und MusicKit-Key)

## Stand
- Erledigt: 166703c „Alle kennen ihn“ mit Interpreten-Stufe, Worker-Tests 307 grün, tsc sauber; Deploy läuft automatisch per GitHub Actions bei Push auf main
- Ungeprüft: „Alle kennen ihn“ live – zu zweit Spotify verbinden; die Kategorie muss jetzt freigeschaltet sein und die ersten Songs sollten von gemeinsamen Interpreten stammen
- Ungeprüft: Fairness live – „Einer kennt ihn“ oder „Eure Top-Songs“ zu zweit spielen und die Songs pro Spieler zählen
- Ungeprüft: Listener-Modus mit 2 Geräten – beide verbinden Spotify, „↻ MEHR SONGS“, „Wessen Song?“ wählen, eine Runde spielen
- Ungeprüft: `ReplayPlayer` (Song läuft nach der Auflösung in Snippet/Buzzer nochmal und stoppt beim nächsten)
- Ungeprüft: Song-Suchfeld im Snippet-Modus (Liste über der Rangliste, eine Auswahl gibt Teilpunkte)

## Nächster Schritt
1. Live-Tests oben auf https://song-guesser-cl2.pages.dev (vorher hart neu laden)

Empfohlenes Modell: sonnet (Test und kleine Korrekturen nach bestehendem Muster)

## Offene Nebenbefunde (nicht umgesetzt)
- Ist „Alle kennen ihn“ zu lasch (oft kennen alle nur den Interpreten), kann man die Interpreten-Stufe auf Interpreten beschränken, die jeder mindestens 2× in der History hat
- Die Deck-Reihenfolge bleibt zufällig, Serien von Songs eines Spielers sind also möglich
- `snippet.feedback` aller Spieler (inkl. getipptem Text) ist für alle im State-Poll sichtbar
- Das Song-Suchfeld könnte auch im Buzzer-Modus helfen
- Das Frontend hat keine Tests (`vitest run` im Root findet keine Dateien und endet mit Code 1)

## Achtung
- Dateien sind CRLF (`category-service.ts` war LF). Patch-Skripte müssen UTF-8 lesen (Windows-Python nimmt sonst cp1252) und das Zeilenende der jeweiligen Datei übernehmen
- `.claude/settings.local.json` nie committen
