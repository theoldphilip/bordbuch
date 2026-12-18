# STAND (iOS), 18.12.2026

1.5.0 (Build 25), kein Auftragsdokument. Philip hat aus den Vorschlägen „1 7 8 9“ gewählt: In Karten öffnen, Dokument an mehreren
Einträgen, automatisch übernehmen wenn sicher, Ollama nachschärfen. Braucht **Server 1.5.0** (Commit `4989f3b`, noch nicht auf der Synology).
Rückgabe zu 1.4.3 steht in der Git-Historie dieser Datei (Commit `42c862e`).

Arbeitsweise: Claude Code auf dem Linux-Mint-Rechner (Architekt und iOS-Bauer in einem), gebaut wird auf dem Mac mini (Xcode 27.3) über
`tools/mac sync|run|get`, IPA mit `ios/scripts/ipa.sh` ohne Handarbeit am Mac.

## Trennungsprüfung (gekürzt, auf dem Mint)
```
git rev-parse --show-toplevel  -> /home/ki/bordbuch
git remote get-url origin      -> https://github.com/theoldphilip/bordbuch.git
git ls-files | grep -ci gym    -> 0
Bundle-IDs im pbxproj          -> nur de.theoldphilip.Reisebuch(…), kein GymNative
```
Ergebnis: bestanden.

## Was ich getan habe
- Version 1.5.0 / Build 25 in allen 10 Vorkommen je Schlüssel.
- **In Karten öffnen:** neuer Abschnitt „Karten“ im Eintragsdetail und beim Hafentag. Je Ort ein Menü „Apple Karten“ / „Google Maps“ (nur Links,
  kein Standort, keine Berechtigung). Welche Orte: `MapLinks.places` (Ort bzw. Adresse, bei reinem Ortsnamen mit Titel; Hotel/Restaurant ohne Ort
  nach Titel; Von/Nach bei Zug, Bus, Fähre, Transfer; Abflughafen; Rückgabeort beim Mietwagen). Gleiche Regeln wie im Web.
- **Dokument an mehreren Einträgen:** `Attachment.itemIds`; die Liste zeigt alle Einträge, Wallet-Bordkarten erscheinen bei jedem zugehörigen
  Eintrag. Wischen oder Kontextmenü → „Zuordnen“: Haken je Eintrag (Reihenfolge wie im Ablauf), speichert per `PATCH` mit `itemIds`.
- **Automatisch übernehmen:** Schalter unter Konto → „Dokumente automatisch übernehmen“ (Standard aus, nur bei Server 1.5.0). Dokumente mit
  `autoApplied` zeigen „Automatisch übernommen“ und den Knopf „Rückgängig (neue Einträge wieder löschen)“.
- **Systemstatus:** Zeile „Ollama (…): erreichbar, Modell … installiert, geladen: …“ bzw. rot bei Problemen.

## Build-Ergebnis
- Debug-Build und Unit-Tests grün: **144/144** (neu `LinksMapsTests.swift`, 6 Tests). Keine Warnungen außer `appintentsmetadataprocessor`.
- Gegenprobe: Rückfall auf `itemId` entfernt und Ortsname-mit-Titel-Regel entfernt → 2 Tests rot (3 Fehler), danach zurück und grün.
- Release-Archiv ohne Warnungen.

## IPA
- `ios/Installation/1.5.0-b25/Reisebuch-1.5.0-b25.ipa`, 2 193 257 Bytes, App, Widget und Erweiterung je 1.5.0 (25), gebaut mit `ios/scripts/ipa.sh`.
- SHA256: `c6cbe984a9a15bf5b3b824a4e6787f4f9e70c738494f471c03943254f44d4731` (auf Mac und Mint gleich).
- Signiert mit Apple Distribution, Profile alle drei mit **4 Geräten**, **gültig bis 01.11.2027**. App mit `aps-environment` = `production`,
  App Group nur `group.de.theoldphilip.Reisebuch`.
- Im Ordner 1.4.2-b23, 1.4.3-b24, 1.5.0-b25; 1.4.1-b22 entfernt.

## Geänderte Dateien
- `Reisebuch/MapLinks.swift` (neu), `Reisebuch/DetailViews.swift`, `Reisebuch/DocumentLogic.swift`, `Reisebuch/DocumentsView.swift`,
  `Reisebuch/TripTimelineView.swift`, `Reisebuch/SettingsLogic.swift`, `Reisebuch/SettingsView.swift`, `Reisebuch/Operations.swift`,
  `ReisebuchTests/LinksMapsTests.swift` (neu), `Reisebuch.xcodeproj/project.pbxproj`, `ios/STAND.md`, `ios/CLAUDE.md`

## Commits (Hashes)
- `4989f3b` Server/Web 1.5.0
- folgende: iOS 1.5.0 (25) mit IPA

## Offene Fragen
- Keine.

## Was Philip testen soll (nach Server-Update auf 1.5.0 und Installation der IPA)
1. Hotel oder Flug öffnen: Abschnitt „Karten“, antippen → Apple Karten bzw. Google Maps öffnet den Ort.
2. Reiter Dokumente (Menü „…“): ein Dokument nach links wischen → „Zuordnen“, zwei Einträge anhaken, sichern. Das Dokument nennt beide Einträge.
3. Konto → „Dokumente automatisch übernehmen“ einschalten, dann eine einfache Buchung (z. B. nur ein Hotel) per Mail oder Teilen schicken:
   Mitteilung „✅ Automatisch übernommen“, Eintrag steht im Ablauf. Unter Dokumente „Rückgängig“ antippen: Eintrag weg, Vorschläge zum Prüfen da.
4. Einstellungen → Systemstatus (Admin): Zeile „Ollama“.
5. „Über Reisebuch“: App 1.5.0 (Build 25).
