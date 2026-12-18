# STAND (iOS), 18.12.2026

1.4.2 (Build 23), kein Auftragsdokument. Philips Wünsche vom 18.12.2026: Reiter je Reise in der Fußzeile, doppelter Hotel-Hinweis.
Rückgabe zu 1.4.1 steht in der Git-Historie dieser Datei (Commit `bccb236`).

Arbeitsweise: Claude Code auf dem Linux-Mint-Rechner (Architekt und iOS-Bauer in einem), gebaut wird auf dem Mac mini (Xcode 27.3) über
`tools/mac sync|run|get`. Der Mac hat kein `.git`; Git nur vom Mint.

## Trennungsprüfung (gekürzt, auf dem Mint)
```
git rev-parse --show-toplevel  -> /home/ki/bordbuch
git remote get-url origin      -> https://github.com/theoldphilip/bordbuch.git
git ls-files | grep -ci gym    -> 0
Bundle-IDs im pbxproj          -> nur de.theoldphilip.Reisebuch(…), kein GymNative
```
Ergebnis: bestanden.

## Was ich getan habe
- Version 1.4.2 / Build 23 in allen 10 Vorkommen je Schlüssel.
- **Reiter in der Fußzeile:** Die Leiste (Ablauf, Kreuzfahrt, Kosten, Packliste, Teilen …) sitzt jetzt mit `safeAreaInset(edge: .bottom)`
  unten. Oben war sie unter iOS 26 nicht zu sehen, die Kosten waren dadurch nicht erreichbar.
- **Hotel-Hinweis nur einmal:** Ein Hinweis ohne Rolle erscheint nur noch beim Beginn eines Eintrags (wie `warningsFor` in `Trip.tsx`), nicht
  zusätzlich beim Check-out. Reine Funktion `WarningPlacement.shows` in `SettingsLogic.swift`.
- **IPA ohne Handarbeit am Mac:** neues Skript `ios/scripts/ipa.sh`. Archiv unsigniert, Teile ad hoc mit ihren Entitlements-Dateien signiert,
  Export über Xcode mit dem App-Store-Connect-API-Schlüssel (Team-Schlüssel, Admin). Xcode signiert dabei mit dem von Apple verwalteten
  Apple-Distribution-Zertifikat; der gesperrte Schlüsselbund über SSH spielt keine Rolle mehr. Schlüssel und IDs liegen nur in `<repo>/.signing/`
  (auf dem Mint, nicht in Git, per `tools/mac sync` auf dem Mac). Das Skript prüft Versionen, App Group, `aps-environment` = `production`,
  Profile, Signatur und schreibt die IPA mit `SHA256.txt` nach `ios/Installation/`. Projekt, Signing und Capabilities unverändert.

## Build-Ergebnis
- Debug-Build und Unit-Tests grün: **137/137** (neu: `SettingsLogicTests.warningPlacement`).
- Gegenprobe: alte Regel (`role == nil || role == entry.role`) → `warningPlacement` rot, danach zurück und grün.
- Release-Archiv ohne Warnungen außer `appintentsmetadataprocessor`.

## IPA
- `ios/Installation/1.4.2-b23/Reisebuch-1.4.2-b23.ipa`, 2 149 042 Bytes, App, Widget und Erweiterung je 1.4.2 (23).
- SHA256: `8f1dabaa3c003f243b952f4fdb402922c0c4cca09403a134dd322e752842c3e8` (auf Mac und Mint gleich).
- Signiert mit Apple Distribution, Profile alle drei mit **4 Geräten**, **gültig bis 01.11.2027**. App mit `aps-environment` = `production`,
  App Group nur `group.de.theoldphilip.Reisebuch`.
- Im Ordner 1.4.0-b21, 1.4.1-b22, 1.4.2-b23; 1.3.1-b20 entfernt.

## Geänderte Dateien
- `Reisebuch/TripTimelineView.swift`, `Reisebuch/SettingsLogic.swift`, `ReisebuchTests/SettingsLogicTests.swift`,
  `Reisebuch.xcodeproj/project.pbxproj`, `ios/scripts/ipa.sh` (neu), `ios/Installation/README.md`, `ios/STAND.md`, `ios/CLAUDE.md`

## Commits (Hashes)
- `281975e` iOS 1.4.2 (23): Reiter in der Fußzeile, Hotel-Hinweis nicht mehr beim Check-out; folgende: IPA und Skript

## Offene Fragen
- Keine.

## Was Philip testen soll (nach Installation der IPA)
1. Eine Reise öffnen: Reiter unten (Ablauf, Kosten, …), Wechsel funktioniert, nichts wird von der Leiste verdeckt (ganz nach unten scrollen).
2. Reiter „Kosten“ der Lissabon-Testreise: hat Ollama die Preise gelesen (Flüge 486 EUR, Hotel 712 EUR, Anzahlung 240 EUR, fällig 13.04.2027)?
3. Hotel-Hinweis („Check-in erst ab …“) steht nur noch beim Check-in, nicht mehr beim Check-out.
4. „Über Reisebuch“: App 1.4.2 (Build 23).
