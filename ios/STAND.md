# STAND (iOS), 19.12.2026

**Nachtrag 1.7.1 (Build 28):** nur Texte unter Einstellungen → Live-Zugstatus: „OpenBoards“ statt „Timetables“ (die DB nimmt für Timetables keine
Abos mehr an, Server 1.7.1 fragt OpenBoards). IPA `ios/Installation/1.7.1-b28/Reisebuch-1.7.1-b28.ipa`, 2 334 582 Bytes, SHA256
`90d05addffe78efe93cdbc6a06941e4bbdcab1f719f57f658071f312b5067b86` (auf dem Mint nachgerechnet). Im Ordner 1.6.0-b26, 1.7.0-b27, 1.7.1-b28;
1.5.0-b25 entfernt. Release-Build ohne Warnungen. Der Rest unten gilt für 1.7.0.

1.7.0 (Build 27), kein Auftragsdokument. Philip: „1 (DB wäre noch wichtiger) 2. ja 3 ja HA COOL“ (Live-Zugstatus mit Deutscher Bahn,
Fristen, Pass, Home Assistant). Braucht **Server 1.7.0** (Commit `a3b735e`, noch nicht auf der Synology). Rückgabe zu 1.6.0 steht in der
Git-Historie dieser Datei (Commit `7fd3e3d`).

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
- Version 1.7.0 / Build 27 in allen 10 Vorkommen je Schlüssel.
- **Live-Zugstatus** (`TrainLive.swift`): Zeile am Zug im Ablauf wie Web („Live: +12 min, Abfahrt 14:44, Gleis 9 (statt 7), Grund · Stand … (Deutsche
  Bahn)“), rot ab 5 min oder bei Ausfall. Laden aus `GET /trips/:id/train-status`, alle 2 min neu, nur wenn der Ablauf einen Zug hat.
- **Fristen:** im Eintragsformular Abschnitt „Fristen“ mit „Kostenlos stornierbar bis“ und „Buchen bis“ (`details.cancelUntil`/`bookBy`), nicht bei
  Notiz und Ausgabe.
- **Pass:** in „🛂 Einreise“ Feld „Mein Pass gültig bis“ (`PATCH /me/settings` `passportExpiry`, leer = löschen).
- **Einstellungen:** Schalter „Fristen und Pass“ unter Erinnerungen (nur bei Server 1.7.0), Live-Status-Schalter heißt jetzt „Verspätung,
  Annullierung, Zugausfall“. Neue Admin-Bereiche „🚆 Live-Zugstatus“ (Client-ID und API-Key der Deutschen Bahn) und „🏠 Home Assistant“
  (Webhook-Adresse, „Jetzt senden“ mit Anzeige des gesendeten Zustands), `TrainHaSettings.swift`.
- **Systemstatus:** Zeilen „Live-Zugstatus …“ und „Home Assistant …“ (Fehler rot).

## Build-Ergebnis
- Debug-Build und Unit-Tests grün: **162/162** (neu `V17Tests.swift`, 10 Tests; `EditLogicTests.availableKinds` erwartet jetzt die Fristen-Felder).
  Zwei Concurrency-Warnungen (`TrainLiveLogic.has`, `DeadlineLogic`) behoben, danach keine Warnungen außer `appintentsmetadataprocessor`.
- Gegenprobe: Rot-Schwelle auf 6 min gesetzt → `trainLineOnTimeAndCancelled` rot, danach zurück und grün.

## IPA
- `ios/Installation/1.7.0-b27/Reisebuch-1.7.0-b27.ipa`, 2 334 588 Bytes, gebaut mit `ios/scripts/ipa.sh`.
- SHA256: `3c9d420f05412c17861832bc3be1effd5e3d1b173a0289124fcae55773e72e44` (auf dem Mint nachgerechnet).
- Profile mit 4 Geräten, gültig bis 01.11.2027.
- Im Ordner 1.5.0-b25, 1.6.0-b26, 1.7.0-b27; 1.4.3-b24 entfernt.

## Geänderte Dateien
- Neu: `Reisebuch/TrainLive.swift`, `Reisebuch/TrainHaSettings.swift`, `ReisebuchTests/V17Tests.swift`
- Geändert: `EditForms.swift`, `EditLogic.swift`, `EntryCheck.swift`, `Operations.swift`, `SettingsLogic.swift`, `SettingsView.swift`,
  `TripTimelineView.swift`, `ReisebuchTests/EditLogicTests.swift`, `ReisebuchTests/OperationsTests.swift`, `Reisebuch.xcodeproj/project.pbxproj`,
  `ios/STAND.md`, `ios/CLAUDE.md`

## Commits (Hashes)
- `a3b735e` Server/Web 1.7.0
- folgende: iOS 1.7.0 (27) mit IPA

## Offene Fragen
- Keine.

## Was Philip testen soll (nach Server-Update auf 1.7.0 und Installation der IPA)
1. Einstellungen → „🚆 Live-Zugstatus“: Client-ID und API-Key der Deutschen Bahn eintragen, Ergebnis „Deutsche Bahn an“.
2. Reise mit Zug (Abfahrt in Deutschland oder der Schweiz, Bahnhof gewählt): ab etwa 3 h vor Abfahrt die Live-Zeile am Zug.
3. Eintrag bearbeiten (z. B. Hotel): Abschnitt „Fristen“ → „Kostenlos stornierbar bis“; 7 und 1 Tag vorher um 09:00 eine Mitteilung.
4. Menü „…“ → „🛂 Einreise“: „Mein Pass gültig bis“ eintragen; bei weniger als 6 Monaten nach Reiseende erscheint ein Hinweis.
5. Einstellungen → „🏠 Home Assistant“: Webhook-Adresse eintragen, „Jetzt senden“ zeigt den gesendeten Zustand.
6. „Über Reisebuch“: App 1.7.0 (Build 27).

## Nachtrag 19.12.2026: 1.7.2 (Build 29)
- Nur Text im Bereich „Live-Zugstatus“: Anleitung nennt „OpenBoards“ und „StaDa - Station Data“ (der Server sucht deutsche Bahnhöfe seit 1.7.2 über StaDa).
- Version 1.7.2 / 29 in allen 10 Vorkommen.

## Nachtrag 20.12.2026: 1.8.0 (Build 30)
- Umstieg in den nächsten Zug (Server 1.9.0): Zeile „Umstieg Bochum Hbf: noch 1 min (geplant 7 min, nötig 5 min …)“ unter dem ersten Zug, rot bei knapp oder verpasst.
- Neu `V18Tests.swift` (3 Tests). 165 Tests grün, keine Warnungen. Version 1.8.0 / 30 in allen 10 Vorkommen.

## Nachtrag 22.12.2026: 1.9.0 (Build 31)
- Zeile „Puffer bis Abflug …“ unter Zug und Flug, nächster Zug bei verpasstem Anschluss, Karte „Entschädigung“ unter Kosten, Einstellungen → „Angemeldet und Zugänge“ (Server 1.11.0).
- Neu `V19Tests.swift` (4 Tests). 169 Tests grün, keine Warnungen. Version 1.9.0 / 31 in allen 10 Vorkommen.
- IPA `ios/Installation/1.9.0-b31/`, SHA256 `1680170ebcb8b7c5199203d9358f565ac417d6c4843bb5a6555832f790caac6c`; 1.7.1-b28 entfernt.
