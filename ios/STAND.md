# STAND (iOS), 18.12.2026

1.4.3 (Build 24), kein Auftragsdokument. Philips Wünsche vom 18.12.2026: Reiter je Reise in der Fußzeile, doppelter Hotel-Hinweis (1.4.2);
Fußleiste mit Symbolen, Dokumente und Teilen ins Menü „…“ (1.4.3).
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
- Version 1.4.3 / Build 24 in allen 10 Vorkommen je Schlüssel.
- **1.4.3 Fußleiste mit Symbolen:** unten nur noch Ablauf, Kreuzfahrt (nur bei Kreuzfahrt), Kosten, Packliste, je Symbol mit Text, gleich breit wie
  eine iOS-Tab-Leiste. Dokumente (mit Anzahl und 📥) und Teilen stehen oben im Menü „…“ ganz oben. `TripTab.systemImage`, `inBar`, `bar`, `menu`
  in `SettingsLogic.swift`. Tastenkürzel auf dem iPad zählen weiter alle Reiter.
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
- Debug-Build und Unit-Tests grün: **138/138** (neu: `SettingsLogicTests.warningPlacement` in 1.4.2, `tabsBarAndMenu` in 1.4.3).
- Gegenprobe 1.4.3: `inBar` fest `true` → `tabsBarAndMenu` rot (3 Fehler), danach zurück und grün.
- Gegenprobe: alte Regel (`role == nil || role == entry.role`) → `warningPlacement` rot, danach zurück und grün.
- Release-Archiv ohne Warnungen außer `appintentsmetadataprocessor`.

## IPA
- `ios/Installation/1.4.3-b24/Reisebuch-1.4.3-b24.ipa`, 2 150 681 Bytes, App, Widget und Erweiterung je 1.4.3 (24), gebaut mit `ios/scripts/ipa.sh`.
- SHA256: `6e4c39eca686a4bb433140b0a549841e13c1e9a9b4fa651fd876c992a194151f` (auf Mac und Mint gleich).
- Signiert mit Apple Distribution, Profile alle drei mit **4 Geräten**, **gültig bis 01.11.2027**. App mit `aps-environment` = `production`,
  App Group nur `group.de.theoldphilip.Reisebuch`.
- Im Ordner 1.4.1-b22, 1.4.2-b23, 1.4.3-b24; 1.4.0-b21 entfernt.

## Geänderte Dateien
- `Reisebuch/TripTimelineView.swift`, `Reisebuch/SettingsLogic.swift`, `ReisebuchTests/SettingsLogicTests.swift`,
  `Reisebuch.xcodeproj/project.pbxproj`, `ios/scripts/ipa.sh` (neu), `ios/Installation/README.md`, `ios/STAND.md`, `ios/CLAUDE.md`

## Commits (Hashes)
- `281975e` iOS 1.4.2 (23): Reiter in der Fußzeile, Hotel-Hinweis nicht mehr beim Check-out
- `b496c3c` iOS 1.4.2 (23): IPA ohne Handarbeit am Mac
- folgende: iOS 1.4.3 (24) Fußleiste mit Symbolen und IPA

## Offene Fragen
- Keine.

## Was Philip testen soll (nach Installation der IPA)
1. Eine Reise öffnen: unten Leiste mit Symbolen (Ablauf, Kreuzfahrt nur bei Kreuzfahrt, Kosten, Packliste), nichts wird verdeckt (ganz nach unten
   scrollen). Oben „…“: Dokumente und Teilen ganz oben, öffnen den jeweiligen Bereich.
2. Reiter „Kosten“ der Lissabon-Testreise: hat Ollama die Preise gelesen (Flüge 486 EUR, Hotel 712 EUR, Anzahlung 240 EUR, fällig 13.04.2027)?
3. Hotel-Hinweis („Check-in erst ab …“) steht nur noch beim Check-in, nicht mehr beim Check-out.
4. „Über Reisebuch“: App 1.4.3 (Build 24).
