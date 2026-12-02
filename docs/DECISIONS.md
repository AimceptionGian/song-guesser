# Decisions

## ADR 001
- Context: TBD
- Options: TBD
- Decision: TBD
- Consequences: TBD

## ADR 002 – Snippet-Teilpunkte und Modus „Wessen Song?" (2026-12-02)
- Context: Snippet gab nur Punkte für Interpret UND Titel zusammen; gewünscht war ein Modus, in dem man tippt, wer aus der Lobby einen Song am meisten hört.
- Decision:
  - Snippet: Interpret und Titel zählen einzeln, je 5/4/3/2/1 Punkte nach der Stufe, in der sie gefunden wurden. Die Karte kommt nur bei beidem in die Hand. Ein einziges Song-Suchfeld mit Deezer-Vorschlägen (`GET /api/search/tracks`, `title_short`); ein gewählter Song wird in Interpret und Titel aufgeteilt, Freitext ohne Auswahl wird gegen beides geprüft.
  - Neuer gameMode `listener` (Phase `listener`, 45 s Abstimmung, 1 Punkt pro richtigem Tipp, Gleichstand an der Spitze = alle richtig). Deck nur aus Spotify-Verläufen der Lobby, ausbalanciert nach Top-Hörer; kein Auffüllen, Spiel endet bei leerem Deck. Start braucht ≥2 Spieler mit Verlauf und ≥10 Songs.
  - Hörgewicht pro Song: (100 − Rang) je Top-Zeitraum + 10 pro kürzlichem Play + 15 wenn geliked; `HISTORY_VERSION = 3`, alte Verläufe fallen auf isTop → 60 sonst 10 zurück.
- Consequences: Spieler müssen neu synchronisieren, damit Gewichte genau sind. Apple Music Login zurückgestellt (braucht Apple Developer Account + MusicKit-Key).

## ADR 003 – Verlaufs-Kategorien: gleicher Anteil pro Spieler (2026-12-03)
- Context: „Einer kennt ihn“ und „Eure Top-Songs“ zogen gleichmässig aus der Vereinigung aller Verläufe. Wer mehr Songs hat (bis 500, v. a. Liked Songs), bekam entsprechend mehr Karten (Test: 20 vs. 200 Songs ergab 0–4 von 20 Karten).
- Decision: `pickBalancedByPlayer` (deck-service) teilt reihum aus dem Pool-Anteil jedes Spielers aus; ist ein Anteil aufgebraucht, füllen die anderen auf. Gilt auch für das Auffüllen von „Alle kennen ihn“; dessen Schnittmenge selbst braucht keinen Ausgleich.
- Consequences: Ein Song, den mehrere kennen, zählt für den, dem er zuerst zugeteilt wird. Die Reihenfolge im Deck bleibt zufällig, Serien von Songs eines Spielers sind also weiterhin möglich.
