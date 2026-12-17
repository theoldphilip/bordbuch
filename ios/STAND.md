# STAND (iOS), 17.12.2026

Auftrag: `ios/AUFTRAG-1.4.0.md` (1.4.0, Build 21, vergangene Reisen automatisch archivieren), erledigt und nach `ios/Auftraege/` verschoben.
Rückgabe zu 1.3.1 steht in der Git-Historie dieser Datei (Commit `3d890df`).

## Trennungsprüfung (Ausgabe der Befehle, gekürzt)
```
git rev-parse --show-toplevel  -> /Users/philippleissner/Projekte/bordbuch
git remote get-url origin      -> https://github.com/theoldphilip/bordbuch.git
pwd                            -> /Users/philippleissner/Projekte/bordbuch/ios
ls <repo>                      -> CLAUDE.md docker-compose.yml Dockerfile docs ios package.json README.md scripts server VERSION web
git ls-files | grep -ci gym    -> 0
```
Ergebnis: bestanden. `git config user.email` → `noreply@anthropic.com`.

## Was ich getan habe
- Version 1.4.0 / Build 21 in allen 10 Vorkommen je Schlüssel.
- **Teil A:** `UserSettings.autoArchive` (optional). `AutoArchive` in `Archive.swift` (rein): `isOn` (fehlt = an), `body` (PATCH nur mit
  `autoArchive`), Titel und Satz wie `Profile.tsx`. Einstellungen → Konto: Abschnitt „Vergangene Reisen“ mit Schalter und Satz. Geladen in
  `AccountSettingsView` selbst (nicht im Abschnitt, Lehre aus 1.3.1); offline/Fehler beim Laden: Abschnitt ausgeblendet. Umschalten sofort, bei
  Fehler zurück und Servertext.
- **Teil B:** `AppSession.fetchTrips` vergleicht die alte gespeicherte mit der neuen Liste (`AutoArchive.newlyArchived`) und löscht für neu
  archivierte Reisen die Offline-Dateien wie beim Archivieren von Hand (`ResponseCache.removeTrip`, `offlineDocs.removeTrip`). Liste, Widget und
  Erinnerungen folgen schon `archived`/`TripArchive.isActive`. Zurückholen unverändert (`DELETE /trips/:id/archive`).
- **Teil C:** „Über Reisebuch“ zeigt App 1.4.0 (Build 21) und Server-Version (aus der Bundle-Version).

## Build-Ergebnis
- Grün für alle Targets (sauberer Build und Archiv), keine Warnungen; nur die bekannte Meldung `appintentsmetadataprocessor`.
- Unit-Tests **133/133** grün (3 neue in `ReisebuchTests/AutoArchiveTests.swift`). Gegenprobe: fehlender Wert = aus, PATCH-Body mit zusätzlichem
  Feld, „neu archiviert“ ohne Vergleich mit der alten Liste → alle drei Tests rot, danach zurück und grün.

## IPA
- `ios/Installation/1.4.0-b21/Reisebuch-1.4.0-b21.ipa`, 2 181 856 Bytes, App, Widget und Erweiterung je 1.4.0 (21).
- SHA256: `150c89c032214383d0fae00300137411e8b5e05ab9ed6a2919db192e02c64ee3`
- Profile: alle drei mit **4 Geräten**, **gültig bis 01.11.2027**. App mit `aps-environment` = `production`, App Group nur
  `group.de.theoldphilip.Reisebuch`. `project.pbxproj` nach Archiv und Export nur mit der Version geändert.
- Im Ordner 1.3.0-b19, 1.3.1-b20, 1.4.0-b21; 1.2.0-b18 entfernt.

## Geänderte Dateien
- Neu: `ReisebuchTests/AutoArchiveTests.swift`
- Geändert: `Archive.swift`, `AppSession.swift`, `SettingsLogic.swift`, `SettingsView.swift`, `project.pbxproj`, `ios/Installation/`,
  `ios/STAND.md`, `ios/CLAUDE.md`

## Commits (Hashes)
- folgende: iOS 1.4.0 (21): automatisch archivieren; IPA

## Offene Fragen an den Architekten
- Keine.

## Was Philip testen soll
1. Einstellungen → Konto: Abschnitt „Vergangene Reisen“, Schalter sichtbar und an. Aus- und wieder einschalten, Konto verlassen und neu öffnen:
   der Wert bleibt.
2. Am Tag nach dem letzten Reisetag einer Reise: Liste herunterziehen bzw. App öffnen → die Reise steht im Bereich „Archiv“.
3. Im Archiv „Zurückholen“: die Reise steht wieder oben bzw. unter „Vergangen“ und wandert nicht erneut ins Archiv.
4. Einstellungen → „Über Reisebuch“: App 1.4.0 (Build 21).
Server 1.3.0 muss eingespielt sein (sonst fehlt `autoArchive`, der Schalter zeigt „an“, archiviert wird nichts).
