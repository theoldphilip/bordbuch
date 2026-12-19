# STAND (iOS), 19.12.2026

1.6.0 (Build 26), kein Auftragsdokument. Philip: „mach alles“ zu den übrigen Ideen (Ausgaben per Foto, Umrechnung, Einreise-Checkliste,
automatische Reise-Prüfung, Suche im Inhalt, externe Sicherung, PDF-Doku, Einladungstext). Braucht **Server 1.6.0** (Commit `ac98bcc`,
noch nicht auf der Synology). Rückgabe zu 1.5.0 steht in der Git-Historie dieser Datei (Commit `84a10c8`).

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
- Version 1.6.0 / Build 26 in allen 10 Vorkommen je Schlüssel.
- **Ausgabe per Foto** (`CostsExtras.swift`): im Reiter Kosten „🧾 Ausgabe per Foto“ (Beleg scannen oder aus Fotos), nur Bearbeiter mit KI.
  Upload mit `?background=1&receipt=1`; die Mitteilung meldet den Vorschlag, geprüft wird unter Dokumente. Eintragsart „Ausgabe“ (🧾) im Formular.
- **Alles zusammen** (`CostsExtras.swift`): bei mehreren Währungen Auswahl der eigenen Währung (persönliche Einstellung `homeCurrency`), ungefähre
  Summe, bezahlt und offen mit EZB-Kurs und Datum; Währungen ohne Kurs werden genannt.
- **Einreise** (`EntryCheck.swift`): Menü „…“ → „🛂 Einreise“ und Sprung aus „Bereit für die Reise?“. Staatsangehörigkeit eingeben, Prüfung
  im Hintergrund (alle 4 s nachsehen), Punkte je Land mit Art, „bitte prüfen“ und Quelle. Die fertige Liste zählt im Bereit-Check nicht als offen.
- **Suche im Inhalt** (`DocSearch.swift`): Suchfeld in den Dokumenten (`.searchable`), Treffer mit Ausschnitt und Marke „ähnlicher Sinn“,
  Antippen öffnet das Dokument.
- **Automatische Prüfung:** Schalter „Reise automatisch prüfen“ unter Erinnerungen (nur bei Server 1.6.0); Prüfungsergebnis zeigt „automatisch“.
- **Systemstatus:** Zeilen „Zweite Sicherung …“ und „Suche im Inhalt …“.
- **Einladung:** Text nennt die iPhone-App (UDID schicken, Installationsdatei).

## Build-Ergebnis
- Debug-Build und Unit-Tests grün: **152/152** (neu `V16Tests.swift`, 8 Tests). Eine Concurrency-Warnung in `CostsExtras.swift` behoben, danach
  keine Warnungen außer `appintentsmetadataprocessor`.
- Gegenprobe: Filter „Einreise zählt nicht als offen“ entfernt und Länderreihenfolge sortiert → 2 Tests rot (5 Fehler), danach zurück und grün.
- Release-Archiv ohne Warnungen.

## IPA
- `ios/Installation/1.6.0-b26/Reisebuch-1.6.0-b26.ipa`, 2 274 288 Bytes, App, Widget und Erweiterung je 1.6.0 (26), gebaut mit `ios/scripts/ipa.sh`.
- SHA256: `6c8f40e1f475c2c319a73c461295831dc91f7fc7678060ec5b08247fc043a281` (auf Mac und Mint gleich).
- Profile mit 4 Geräten, gültig bis 01.11.2027.
- Im Ordner 1.4.3-b24, 1.5.0-b25, 1.6.0-b26; 1.4.2-b23 entfernt.

## Geänderte Dateien
- Neu: `Reisebuch/CostsExtras.swift`, `Reisebuch/EntryCheck.swift`, `Reisebuch/DocSearch.swift`, `ReisebuchTests/V16Tests.swift`
- Geändert: `AILogic.swift`, `APIClient.swift`, `DocumentsView.swift`, `EditLogic.swift`, `Format.swift`, `Models.swift`, `Operations.swift`,
  `SettingsLogic.swift`, `SettingsView.swift`, `TripExtras.swift`, `TripReviewView.swift`, `TripTabs.swift`, `TripTimelineView.swift`,
  `Reisebuch.xcodeproj/project.pbxproj`, `ios/STAND.md`, `ios/CLAUDE.md`

## Commits (Hashes)
- `ac98bcc` Server/Web 1.6.0
- folgende: iOS 1.6.0 (26) mit IPA

## Offene Fragen
- Keine.

## Was Philip testen soll (nach Server-Update auf 1.6.0 und Installation der IPA)
1. Reiter Kosten: „🧾 Ausgabe per Foto“ → Beleg scannen. Nach der Mitteilung unter Dokumente prüfen und übernehmen: Eintrag „Ausgabe“ mit Betrag.
2. Reise mit zwei Währungen, Reiter Kosten: Währung wählen → „Alles zusammen ca. …“ mit EZB-Datum.
3. Menü „…“ → „🛂 Einreise“: Staatsangehörigkeit eingeben, „Einreise prüfen“, nach ein bis zwei Minuten die Liste mit Quellen.
4. Dokumente: oben im Suchfeld z. B. „Frühstück“ oder eine Buchungsnummer eingeben (neue Dokumente sind nach wenigen Minuten durchsuchbar).
5. Einstellungen → Erinnerungen: „Reise automatisch prüfen“; Systemstatus: Zeilen „Zweite Sicherung“ und „Suche im Inhalt“.
6. „Über Reisebuch“: App 1.6.0 (Build 26).
