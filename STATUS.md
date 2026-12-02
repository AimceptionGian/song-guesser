# Status

_Stand: 2026-12-02 21:45_

## Ziel
Neue Spielmechaniken: Snippet mit Teilpunkten und Interpreten-Dropdown, Modus „Wessen Song?“ (wer aus der Lobby hört den Song am meisten).

## Entschieden
- Details und Formeln in `docs/DECISIONS.md` ADR 002
- Snippet: Interpret und Titel zählen einzeln (je 5/4/3/2/1), die Karte gibt es nur für beides
- Listener-Modus: nur Songs aus den Spotify-Verläufen der Lobby, 1 Punkt pro richtigem Tipp, ein Gleichstand an der Spitze zählt für alle, das Deck wird nicht aufgefüllt
- Apple Music Login zurückgestellt (braucht Apple Developer Account + MusicKit-Key)

## Stand
- Erledigt: Commit 8ccf3e8 (Backend, Frontend, Tests 301 grün, beide tsc sauber, Build ok)
- Ungeprüft: Listener-Modus live mit 2 Geräten – beide verbinden Spotify, klicken „↻ MEHR SONGS“ (neu synchronisieren für die Gewichte), wählen „Wessen Song?“ und spielen eine Runde
- Ungeprüft: Song-Suchfeld im Snippet-Modus live (Liste über der Rangliste, Auswahl gibt Teilpunkte)

## Nächster Schritt
1. Worker deployen und den Live-Test oben machen

Empfohlenes Modell: sonnet (Test und kleine Korrekturen nach bestehendem Muster)

## Offene Nebenbefunde (nicht umgesetzt)
- `snippet.feedback` aller Spieler (inkl. getipptem Text) ist für alle im State-Poll sichtbar
- Das Song-Suchfeld könnte auch im Buzzer-Modus helfen

## Achtung
- Dateien sind CRLF; grosse Python-Heredocs in Git Bash scheitern („unexpected EOF“), stattdessen Patch-Dateien schreiben
- `.claude/settings.local.json` nie committen
