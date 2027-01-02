# Spec: Playlists als Songquelle, verschiedene Jahre in der Timeline

_Stand: 2027-01-02_

## Ziel
Der Host fügt in der Lobby Playlist-Links ein, und das Spiel zieht seine Songs daraus. In der Timeline kommen möglichst lauter verschiedene Jahre vor, damit das Einordnen Sinn ergibt.

## Nicht-Ziele
- Datenbank, Nutzerkonten, geräteübergreifend gespeicherte Playlists (später)
- Apple Music, YouTube, private Playlists
- Mischen von Playlists mit Spotify-Verläufen
- Änderungen an «Wessen Song?» (dort zählen die Verläufe)

## Entscheidungen
- Quellen: Spotify und Deezer (Deezer ist die Absicherung, falls Spotify die Seite ändert)
  - Spotify: `https://open.spotify.com/embed/playlist/<id>`, JSON in `__NEXT_DATA__` unter `props.pageProps.state.data.entity` (`name`, `coverArt`, `trackList[]` mit `uri`, `title`, `subtitle` = Interpreten). Inoffiziell, höchstens 100 Songs, keine Jahre.
  - Deezer: `https://api.deezer.com/playlist/<id>` (`title`, `picture_medium`, `nb_tracks`, `tracks.data`), ohne verlässliche Jahre
- Neue Kategorie «Playlists» als Kachel, bis zu 5 Playlists, jede als Karte mit Bild, Name, Songzahl und Entfernen-Knopf (klar, woher die Songs kommen)
- Alle Playlists kommen gleich oft dran; doppelte Songs zählen einmal; der Wiederholungsschutz (ADR 008) gilt weiter
- Mitspieler sehen die Karten, aber keine Songliste (Spoiler)
- Jahre: nur im Modus `timeline`, für alle Kategorien. Jedes Jahr höchstens einmal pro Spiel (alle Runden, alle Spieler), solange der Vorrat reicht; danach möglichst gleichmässig wiederholen statt mit fremden Klassikern auffüllen
- Fehlende Jahre werden beim Ziehen nachgeschlagen (`resolveCardYear`). Ist das Jahr schon vorgekommen, geht die Karte mit dem gefundenen Jahr zurück ins Deck und die nächste wird probiert, mit begrenzter Zahl Versuche (Ziehen muss schnell bleiben)
- Zuletzt benutzte Playlists merkt sich der Browser des Hosts, Hinzufügen per Klick (deckt den Alltag ohne Datenbank ab)
- Hinweis «wenig verschiedene Jahre» in der Lobby, sofern die Jahre schon bekannt sind

## Abnahmekriterien
- [ ] Zuerst: Ein deployter Worker liest eine Spotify-Playlist (Name, Bild, Songs). Blockiert Spotify, stoppen und Gian fragen, bevor weitergebaut wird
- [ ] Host fügt einen Spotify- und einen Deezer-Link ein: beide Karten mit Bild, Name und Songzahl erscheinen beim Host und bei Mitspielern; Entfernen wirkt bei beiden
- [ ] Spotify-Links mit `?si=…` und `/intl-de/` funktionieren
- [ ] Ungültiger Link, private/nicht gefundene Playlist, doppelte und 6. Playlist: je eine verständliche deutsche Meldung, die Lobby bleibt bedienbar
- [ ] Hinzufügen/Entfernen ohne gültiges Host-Token wird abgewiesen
- [ ] Unter 10 Songs insgesamt ist die Kategorie nicht startbar, mit Begründung
- [ ] Test: Playlists mit 20 und 100 Songs ergeben gleich viele Karten im Deck (±1), solange die kleinere reicht
- [ ] Test: Timeline mit genug verschiedenen Jahren im Vorrat (Jahre bekannt) zieht kein Jahr doppelt
- [ ] Test: Vorrat mit nur 3 Jahren läuft ohne Abbruch durch, die Jahre kommen gleichmässig (±1) vor
- [ ] Test: Karten ohne Jahr: ein doppeltes Jahr wird zurückgelegt; nach der Höchstzahl Versuche wird trotzdem eine Karte gespielt, keine geht verloren
- [ ] Andere Modi ziehen wie bisher
- [ ] Nach neuem Laden bietet der Browser des Hosts zuletzt benutzte Playlists an, ein Klick fügt sie hinzu
- [ ] Tests und Build von Frontend und Worker grün; Darstellung am Handy geprüft
- [ ] Neue ADR in `docs/DECISIONS.md`

## Annahmen und offene Punkte
- Mindestens 10 Songs wie `MIN_CATEGORY_POOL`. Sind alle Songs der Playlists verbraucht, füllen wie bisher Klassiker auf, damit das Spiel nicht abbricht
- Host-Prüfung wie bei `/lobbies/:code/kick`
- Playlist-Songs liegen serverseitig bei der Lobby; die öffentliche Lobby-Antwort enthält nur Karten-Daten
- Nur IDs aus geprüften Links verwenden, nie eine eingegebene URL direkt abrufen
- Risiko: Spotify blockiert Cloudflare oder ändert die Einbett-Seite
- Risiko: In seltenen Fällen kommt ein Jahr trotz Vorrat doppelt (begrenzte Versuche, Jahr erst beim Ziehen bekannt)
- Betroffen vor allem: `workers/src/services/deck-service.ts`, `category-service.ts`, `workers/src/durable-objects/match-room.ts` (Ziehen), `workers/src/routes/api.ts`, `src/screens/LobbyScreen.tsx`
