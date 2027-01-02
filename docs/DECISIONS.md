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

## ADR 004 – „Alle kennen ihn“ zählt gemeinsame Interpreten mit (2026-12-03)
- Context: Exakt gleiche Songs in zwei Spotify-Verläufen sind selten (live: 4 statt der nötigen 5), der Modus liess sich nie starten.
- Decision: Der Pool hat zwei Stufen (`buildSharedPools` in category-service): Songs, die alle haben, dann Songs aus irgendeinem Verlauf, deren Hauptinterpret bei allen vorkommt. Das Deck zieht in dieser Reihenfolge und füllt danach wie bisher mit „Einer kennt ihn“-Songs auf.
- Consequences: Der Modus ist fast immer spielbar, „alle kennen ihn“ heisst aber oft nur „alle kennen den Interpreten“. Interpreten werden über den ersten Namen verglichen (wie `songKey`), Features zählen also nur für den Hauptinterpreten.

## ADR 005 – Lobby bleibt bestehen, Host kann rauswerfen, Spotify-Datenexport hochladen (2026-12-05)
- Context: „Nochmal spielen“ führte zurück zur Startseite, man musste eine neue Lobby eröffnen und alle neu einladen. Der Host konnte niemanden entfernen. Die Spotify-Web-API liefert keine Wiedergabezahlen, nur Top-Listen, Verlauf der letzten 50 Plays und Likes.
- Decision:
  - „Nochmal spielen“ ruft `POST /lobbies/:code/reopen` und kehrt mit der gespeicherten Session in dieselbe Lobby zurück. Reopen setzt die Lobby nur auf `waiting`, wenn das Match im MatchRoom wirklich `finished` ist (sonst würde ein Nachzügler das nächste Match abbrechen). `POST /lobbies/:code/start` leert den MatchRoom vorher (`/reset`), `start_match` ersetzt ein beendetes Match. Verlässt der Host die Lobby, wird der nächste Spieler Host.
  - `POST /lobbies/:code/kick` nur für den Host und nur zwischen Matches. Geprüft wird das Session-Token, das beim Erstellen/Beitreten pro Spieler in der Lobby gespeichert wird (`playerTokens`, nie an Clients ausgeliefert). Verlassen und Rauswurf löschen auch den Verlauf des Spielers in der Lobby.
  - Datenexport-Upload (ZIP oder JSON, erweiterter oder einfacher Verlauf) wird im Browser ausgewertet (`src/services/spotify-export.ts`, `fflate`): Plays ab 30 s, Hörbuch-Kapitel raus, die 1000 meistgehörten Songs (Top 200 = `isTop`, Gewicht 1–300 nach Plays) gehen über `/history/import-cached` in die Lobby und in den Browser-Cache. Der Export hat keine Erscheinungsjahre: Solche Karten tragen `yearUnknown` und das Jahr wird beim Ziehen per Spotify-Suche nachgeschlagen; findet sich keins, wird die Karte in der Timeline übersprungen, in den anderen Modi bleibt „Jahr unbekannt“.
- Consequences: Upload ersetzt einen Spotify-Sync (und umgekehrt), es wird nichts zusammengeführt. Timeline mit hochgeladenem Verlauf kostet pro Zug eine Spotify-Suche mehr. Andere Endpunkte (Einstellungen, Start, Verlassen) prüfen weiterhin keine Tokens.

## ADR 006 – Mehrere Spotify-Apps für den Spieler-Login (2026-12-13)
- Context: Seit Februar 2026 lässt eine Spotify-App im Development Mode nur 5 freigeschaltete Nutzer zu; Extended Quota (unbegrenzt) braucht eine Firma und 250k aktive Nutzer. Gian kann im Dashboard trotzdem mehrere Apps anlegen.
- Decision: Worker-Secret `SPOTIFY_CLIENT_IDS` (kommagetrennt, Reihenfolge = Versuchsreihenfolge; `SPOTIFY_CLIENT_ID` kommt vorne dazu, falls nicht gelistet). `/api/config` liefert `spotifyClientIds`. Spotify lässt jeden einloggen und lehnt erst die API-Aufrufe mit 403 ab, darum prüft `/history/sync` zuerst `/me` und antwortet bei 403 mit `code: SPOTIFY_NOT_REGISTERED`. Der Browser startet dann den Login mit der nächsten App (`triedClientIds` im Pending-State) und merkt sich die App, die geklappt hat (`sg-spotify-client`).
- Consequences: Pro zusätzlicher App ein Umweg über die Spotify-Zustimmung beim ersten Verbinden. Jahres-Nachschlagen läuft weiter nur über `SPOTIFY_CLIENT_ID` + Secret. Jede App braucht dieselbe Redirect-URI.

## ADR 007 – Verlassen/Entfernen mitten im Match, Session-Wiederherstellung, PWA (2026-12-13)
- Context: Wer ein laufendes Spiel verliess, flog nur aus der Lobby, nicht aus dem MatchRoom: Er bekam weiter Züge und blockierte das Spiel. Nach Neuladen/Zurück landete man auf dem Startformular statt in der Lobby. iOS zoomte in Eingabefelder unter 16px.
- Decision:
  - MatchRoom-Befehl `remove_player` (von `/leave` und `/kick` geschickt): Spieler raus aus `players` und `turnOrder`. War er am Zug (drawing/guessing/reveal_vote/round_result), kommt der nächste dran, eine gezogene Karte verfällt. In gemeinsamen Runden (Buzzer/Snippet/Listener) läuft die Runde ohne ihn weiter und schliesst, sobald alle Übrigen geantwortet haben; hatte er gezogen, gehört die Runde dem Spieler vor ihm (damit die Rundenzählung stimmt).
  - Kick auch während des Spiels; im Spiel hinter einem Host-Schalter (🛠) im HUD, damit die ✕ nur bei Bedarf erscheinen. Entfernte Spieler sehen „Der Host hat dich aus dem Spiel entfernt“.
  - Lobby-Session wird beim Laden von `/` immer wiederhergestellt, wenn die Lobby noch existiert und den Spieler enthält; nach einem beendeten Match wird dabei `reopen` aufgerufen (serverseitig nur wirksam, wenn das Match wirklich vorbei ist). Ein Einladungslink zu einer anderen Lobby hat Vorrang.
  - PWA mit `vite-plugin-pwa` (autoUpdate, nur App-Shell im Cache, `/api` nie), Icons aus `public/logo.svg` per `npx pwa-assets-generator`.
- Consequences: `remove_player` ist wie alle Match-Befehle nicht authentifiziert (gleiches Niveau wie bisher). Wer zurück auf `/` geht, landet wieder in seiner Lobby; raus kommt man nur über „Verlassen“.

## ADR 008 – Wiederholungsschutz pro Spielergruppe, Gleichstand (2026-12-13)
- Context: Der Wiederholungsschutz war eine einzige globale Liste (150 Songs, 12 h) und merkte sich ganze Decks inkl. nie gezogener Reservekarten; so galten nach wenigen Spielen viele Top-Songs als „gehört“. Bei Punktegleichstand gewann, wer in der Lobby zuerst kam.
- Decision:
  - Liste pro Gruppe: Schlüssel = Spielernamen normalisiert und sortiert (`recentGroupKey`), weil Spieler-IDs pro Lobby neu sind. Andere Besetzung = eigene Liste.
  - Gemerkt wird nur, was gezogen wird: MatchRoom schreibt jede gezogene Karte (`rememberDrawn`), `buildDeck` liest nur noch. 300 Songs, 7 Tage pro Gruppe.
  - Keine Gewichtung nach Hördauer (Gian: nicht gewünscht), Auswahl innerhalb der Kategorie bleibt zufällig.
  - Gleichstand: gleiche Punkte = gleicher Platz (1, 1, 3); im Finale „Gleichstand“ mit allen Siegern.
- Consequences: Ein Namenswechsel startet eine neue Liste. Pro Zug ein Registry-Aufruf mehr (best effort). Die alte globale Liste (`recent-picks`) bleibt ungenutzt im Storage liegen.

## ADR 009 – Zeitraum für „Eure Top-Songs“ (2026-12-19)
- Context: Hochgeladene Exporte lieferten als Top-Songs die meistgehörten der ganzen History, nicht die aktuellen.
- Decision:
  - Der Host wählt den Zeitraum für alle (`settings.topPeriod`): letzte 12 Monate (Standard), ein Jahr oder alles. Einer für alle, damit niemand sich eine Zeit aussucht, in der nur er sich auskennt. Songs werden nicht angezeigt (Spoiler).
  - Alle oder keiner (Gian): Wählbar nur, wenn jeder Spieler einen Export hochgeladen hat, und nur Jahre, in denen alle Top-Songs haben (`getTopPeriods`). Sonst gelten die aktuellen Tops (`isTop`): bei Spotify-Sync wie bisher, bei einem Export die letzten 12 Monate.
  - Der Browser markiert Songs beim Auswerten mit `periods` (Top 200 für 12 Monate und alles, Top 100 pro Jahr, mind. 20 Songs). Die 12 Monate zählen ab der letzten Wiedergabe im Export.
- Consequences: `isTop` heisst bei Uploads neu „letzte 12 Monate“. Uploads von vorher haben keine `periods` und müssen neu hochgeladen werden. Die höchstens 1000 Songs enthalten jetzt zuerst die Top-Songs aller Zeiträume, danach die insgesamt meistgehörten. Die Wahl wird nicht für die nächste Lobby gemerkt.

## ADR 010 – Strengere Antworten, Punktekorrektur durch den Host (2026-12-25)
- Context: Jede Eingabe ab 4 Zeichen, die im Titel vorkam, zählte; ein Wort von vieren reichte.
- Decision:
  - Die Antwort muss den ganzen Namen treffen (rund 20 % Tippfehler). Toleriert: führender Artikel, Klammern, Versionszusätze („- Remastered 2011“), bei „X & The Y“ auch „X“. Nur der Nachname zählt nicht.
  - Der Host ändert Punkte in ±1-Schritten (`POST /games/:code/score`, Host-Token). Bewusst kein Spielkommando, weil diese über den WebSocket jedem offenstehen.
- Consequences: Grenzfälle richtet der Host. Die Aufschlüsselung der Runde bleibt unverändert, nur der Punktestand ändert sich.

## ADR 011 – Playlists als Songquelle, gemischte Jahre in der Timeline (2027-01-02)
- Context: Gewünschte Songs liessen sich nicht wählen; in der Timeline kamen oft Karten mit demselben Jahr.
- Decision (Details in `SPEC.md`):
  - Der Host fügt Spotify-/Deezer-Playlist-Links in die Lobby ein (höchstens 5). Gelesen wird ohne Login über die Spotify-Einbett-Seite (höchstens 100 Songs) und die Deezer-API (500 Tracks).
  - Der Worker baut die Abruf-Adresse selbst aus der ID, eine eingegebene URL wird nie abgerufen. Folge: Kurzlinks (`link.deezer.com`, `spotify.link`) werden abgewiesen.
  - Jahresvielfalt nur im Timeline-Modus: seltenstes Jahr zuerst, höchstens 3 Mal zurücklegen.
- Consequences: Ändert Spotify die Einbett-Seite, fällt Spotify als Quelle aus. Playlists verschwinden mit der Lobby, der Browser merkt sich nur die Links.
