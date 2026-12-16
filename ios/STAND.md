# STAND (iOS), 16.12.2026

Auftrag: `ios/AUFTRAG-0.13.1.md` (0.13.1, Build 15), erledigt und nach `ios/Auftraege/` verschoben. Rückgabe zu 0.12.0 und 0.13.0 steht in
der Git-Historie dieser Datei (Commit `6dcba26`).

## Trennungsprüfung (Ausgabe der Befehle, gekürzt)
```
git rev-parse --show-toplevel  -> /Users/philippleissner/Projekte/bordbuch
git remote get-url origin      -> https://github.com/theoldphilip/bordbuch.git
pwd                            -> /Users/philippleissner/Projekte/bordbuch/ios
git ls-files | grep -ci gym    -> 0
```
Ergebnis: bestanden. `git config user.email` → `noreply@anthropic.com`.

## Was ich getan habe
- Version 0.13.1 / Build 15 in allen 10 Vorkommen je Schlüssel.
- `EditLogic.swift` (`ViewMode`): `showsInterview(role:)` = owner oder editor, unabhängig vom Ansichtsmodus; `finished(lastDate:today:)` =
  letzter Tag vor heute (wie `finished` in Trip.tsx); Texte `bandText`, `unlockMessage` wie Web.
- `TripTimelineView.swift`: „💶 Kosten-Interview“ im Menü „…“ und im Reiter Kosten für alle Bearbeiter, auch gesperrt, nach der Reise und im
  Archiv (der Sprung aus dem Bereit-Check war schon nicht an `canEdit` gebunden). Band des Ansichtsmodus bei abgeschlossener Reise
  „🏁 Reise abgeschlossen: Änderungen sind gesperrt.“, Rückfrage beim Entsperren mit dem Satz zum Kosten-Interview. Letzter Tag = spätester Tag
  des Ablaufs, sonst Ende laut Liste.
- `TripListView.swift`: vergangene Reisen (auch im Archiv) mit der Marke „abgeschlossen“ neben dem Titel. Eine Marke „unterwegs“ hatte die
  iPhone-Liste bisher nicht; die habe ich nicht neu eingeführt (Auftrag: sonst nichts ändern).

## Build-Ergebnis
- Grün für alle Targets, keine Warnungen (auch im Archiv-Log; nur die bekannte Meldung `appintentsmetadataprocessor`).
- Unit-Tests **98/98** grün (2 neue in `ExtrasTests.swift`). Gegenprobe: Interview nur für owner, „abgeschlossen“ schon am letzten Tag →
  2 Tests rot, danach zurück und grün.

## IPA
- `ios/Installation/0.13.1-b15/Reisebuch-0.13.1-b15.ipa`, 1 887 422 Bytes, App, Widget und Erweiterung je 0.13.1 (15).
- SHA256: `166c433a8311b946e5b8ad280f7e2ef79c18aae5d988e67471e5854d0fe735f3`
- Profile unverändert: alle drei mit 3 Geräten, gültig bis 01.11.2027; App mit `aps-environment` = `production`, App Group nur
  `group.de.theoldphilip.Reisebuch`. `project.pbxproj` nach Archiv und Export bis auf die Version unverändert.
- Im Ordner 0.12.0-b13, 0.13.0-b14, 0.13.1-b15; 0.11.1-b12 entfernt.

## Geänderte Dateien
- `EditLogic.swift`, `TripTimelineView.swift`, `TripListView.swift`, `ReisebuchTests/ExtrasTests.swift`, `project.pbxproj` (Version),
  `ios/Installation/`, `ios/STAND.md`, `ios/CLAUDE.md`

## Commits (Hashes)
- folgende: iOS 0.13.1 (15): Kosten-Interview nach der Reise, „Reise abgeschlossen“; IPA

## Offene Fragen an den Architekten
- Keine.

## Was Philip auf dem iPhone testen soll
1. Vergangene Reise öffnen (als Bearbeiter): oben das Band „🏁 Reise abgeschlossen: Änderungen sind gesperrt.“
2. „Bearbeiten entsperren“ antippen: Rückfrage nennt „Die Reise ist abgeschlossen …“ und den Satz zum Kosten-Interview.
3. Ohne zu entsperren: Menü „…“ → „💶 Kosten-Interview“ ist da und speichert; im Reiter Kosten steht der Knopf ebenfalls.
4. Reiseliste: vergangene Reisen tragen die Marke „abgeschlossen“.
5. Mit einem Betrachter-Konto: kein Kosten-Interview.
