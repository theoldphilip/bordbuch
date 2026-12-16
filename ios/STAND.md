# STAND (iOS), 16.12.2026

Auftrag: `ios/AUFTRAG-0.12.0.md` (0.12.0, Build 13), erledigt und nach `ios/Auftraege/` verschoben. Braucht Server 0.18.0.
Rückgabe zu 0.11.1 steht in der Git-Historie dieser Datei.

## Trennungsprüfung (Ausgabe der Befehle, gekürzt)
```
git rev-parse --show-toplevel  -> /Users/philippleissner/Projekte/bordbuch
git remote get-url origin      -> https://github.com/theoldphilip/bordbuch.git
pwd                            -> /Users/philippleissner/Projekte/bordbuch/ios
ls <repo>                      -> server/ web/ docs/ ios/ …
git ls-files | grep -ci gym    -> 0
```
Ergebnis: bestanden. `git config user.email` → `noreply@anthropic.com`.

## Was ich getan habe
- Version 0.12.0 / Build 13 in allen 10 Vorkommen je Schlüssel.
- `Archive.swift` (neu): `TripArchive` (rein): Einteilung der Liste laufend/kommend, vergangen, Archiv; „seit über 30 Tagen vorbei“
  (`monthAgo`, wie Trips.tsx); Auswahl `isActive`/`activeIds` = laufend oder kommend und nicht archiviert; Body für `POST /trips/archive`;
  Menüpunkt nur bei vergangenen oder archivierten Reisen. API `PUT`/`DELETE /trips/:id/archive`, `POST /trips/archive`.
  `AppSession.archive` löscht beim Archivieren alle Dateien der Reise (`ResponseCache.removeTrip`) und lädt die Liste neu.
- `Models.swift`: `archived`, `archivedAt` an `TripSummary`, `archived` an `TripDetail` (fehlt = nicht archiviert).
- Reiseliste: Hinweis „n Reisen sind seit über einem Monat vorbei“ mit „Ins Archiv“, Wischen „Archivieren“ bei vergangenen Reisen,
  eingeklappter Bereich „Archiv (n)“ mit Satz wie Web, je Reise „Zurückholen“ per Wischen oder langem Drücken.
- Reise: Menü „…“ jetzt für alle Rollen, sobald es etwas enthält; „Archivieren“ bzw. „Aus dem Archiv“ bei vergangenen oder archivierten
  Reisen. Bearbeiten-Punkte wie bisher nur für Bearbeiter ohne Ansichtsmodus. Lokaler Start auf dem Sperrbildschirm für archivierte Reisen
  ausgeblendet.
- Offline und Hintergrund: Vorladen, Widget, Erinnerungen am Ort, Losgeh und Zurück zum Schiff nehmen nur noch laufende/kommende,
  nicht archivierte Reisen (`cachedActiveTrips`, `refreshWidget`, `prefetchTimelines`). Dateien archivierter Reisen werden nicht
  gespeichert (`keepsOffline`, auch Kosten und Packliste) und beim Laden der Liste weggeräumt. Eine archivierte Reise öffnet normal online.

## Build-Ergebnis
- Grün für alle Targets, keine Warnungen (auch im Archiv-Log; nur die bekannte Meldung `appintentsmetadataprocessor`).
- Unit-Tests **83/83** grün (neu `ArchiveTests.swift`, 7 Tests). Gegenprobe: Archiv-Filter aus `isActive` entfernt und Grenze auf
  „≤ 30 Tage“ gesetzt → 3 Fehler in 2 Tests, danach zurück und grün.

## IPA
- `ios/Installation/0.12.0-b13/Reisebuch-0.12.0-b13.ipa`, 1 692 513 Bytes, App, Widget und Erweiterung je 0.12.0 (13).
- SHA256: `e396bced0c78bac698640c21dd2aa976583efd2bc70d3010d9f7c20fd4199343`
- Profile unverändert wie 0.11.1: alle drei mit 3 Geräten, gültig bis 01.11.2027; App mit `aps-environment` = `production`, App Group nur
  `group.de.theoldphilip.Reisebuch`. `project.pbxproj` nach Archiv und Export bis auf die Version unverändert.
- Im Ordner 0.11.0-b11, 0.11.1-b12, 0.12.0-b13; 0.10.0-b10 entfernt.

## Geänderte Dateien
- neu: `Reisebuch/Archive.swift`, `ReisebuchTests/ArchiveTests.swift`
- `Models.swift`, `AppSession.swift`, `ResponseCache.swift`, `TripListView.swift`, `TripTimelineView.swift`, `Packing.swift`, `TripTabs.swift`,
  `project.pbxproj` (Version), `ios/Installation/`, `ios/STAND.md`, `ios/CLAUDE.md`

## Commits (Hashes)
- folgende: iOS 0.12.0 (13): Reisen archivieren; IPA

## Offene Fragen an den Architekten
- Keine.

## Was Philip auf dem iPhone testen soll
1. Reiseliste: Ist eine Reise seit über einem Monat vorbei, steht unter „Vergangen“ „… seit über einem Monat vorbei“ mit „Ins Archiv“.
   Antippen: Die Reisen wandern in den eingeklappten Bereich „Archiv (n)“ ganz unten.
2. Eine vergangene Reise nach links wischen → „Archivieren“. Oder Reise öffnen → „…“ → „Archivieren“.
3. „Archiv“ aufklappen, Reise nach links wischen (oder lange drücken) → „Zurückholen“: Sie steht wieder unter „Vergangen“.
   Archivierte Reise öffnen: lädt normal (online), im Menü „…“ steht „Aus dem Archiv“.
4. Auf dem zweiten iPhone (anderes Konto, gleiche Reise): Die Reise ist dort weiter normal sichtbar.
