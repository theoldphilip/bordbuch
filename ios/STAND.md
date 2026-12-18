# STAND (iOS), 18.12.2026

Auftrag: `ios/AUFTRAG-1.4.1.md` (1.4.1, Build 22, Ollama in den KI-Einstellungen). Code fertig, **IPA fehlt noch** (Signieren auf dem neuen
Mac nicht möglich, siehe unten). Auftrag bleibt darum unter `ios/`. Rückgabe zu 1.4.0 steht in der Git-Historie dieser Datei (Commit `4329b72`).

Seit 17.12.2026 neue Arbeitsweise: Claude Code auf dem Linux-Mint-Rechner (Architekt und iOS-Bauer in einem), gebaut wird auf dem neuen Mac mini
(Xcode 27.3) über `tools/mac sync|run|get`. Der Mac hat kein `.git`; Git nur vom Mint.

## Trennungsprüfung (Ausgabe der Befehle, gekürzt, auf dem Mint)
```
git rev-parse --show-toplevel  -> /home/ki/bordbuch
git remote get-url origin      -> https://github.com/theoldphilip/bordbuch.git
pwd                            -> /home/ki/bordbuch/ios
ls <repo>                      -> CLAUDE.md docker-compose.yml Dockerfile docs ios package.json README.md scripts server VERSION web (+ lokale Notizdateien)
git ls-files | grep -ci gym    -> 0
Bundle-IDs im pbxproj          -> nur de.theoldphilip.Reisebuch(…), kein GymNative
```
Ergebnis: bestanden. Auf dem Mac liegt der Spiegel unter `~/Projekte/bordbuch`.

## Probebau vor dem Auftrag
Stand 1.4.0 (21) unverändert gebaut: Build grün, Unit-Tests 133/133, keine Warnungen außer `appintentsmetadataprocessor`.

## Was ich getan habe
- Version 1.4.1 / Build 22 in allen 10 Vorkommen je Schlüssel.
- **Teil A:** `AIConfigBody` (in `AILogic.swift`) um reine Funktionen ergänzt: `isLocal` (nur `ollama`), `what` („Adresse“/„Schlüssel“),
  `notConfiguredSuffix` („ (keine Adresse)“/„ (kein Schlüssel)“), `configuredText` (Ollama: „Eingerichtet: <volle Adresse>“ + „ (aus der .env auf
  dem Server)“; sonst wie bisher „Schlüssel eingerichtet (endet auf abcd …)“). `AISettingsView`: Abschnitt Ollama mit Stand, Erklärung und
  Einrichtung auf dem Mac wie `Ai.tsx` (`ollama pull <defaultModel>`, „Expose Ollama to the network“, feste IP); Eingabe als `TextField` mit
  URL-Tastatur, Titel „Adresse“/„Neue Adresse“, Platzhalter `http://192.168.1.20:11434`; Knopf „Adresse entfernen“, Rückfrage und Meldungen mit
  „Adresse“. Hauptanbieter-Auswahl „(keine Adresse)“. Fußnote zu den Schlüsseln und KI-Verbrauch unverändert.
- **Teil B:** „Über Reisebuch“ liest die Bundle-Version, zeigt also 1.4.1 (Build 22) ohne Codeänderung.

## Build-Ergebnis
- Debug-Build und Unit-Tests grün: **136/136** (3 neue in `AILogicTests.swift`: `ollamaIsLocalOnly`, `configuredTexts`, `ollamaAddressBodies`).
- Gegenprobe: `isLocal` fest auf `false` → `ollamaIsLocalOnly` und `configuredTexts` rot, danach zurück und grün. (`ollamaAddressBodies` prüft,
  dass die Adresse genau wie ein Schlüssel gesendet wird; das hängt bewusst nicht an `isLocal`.)
- Release-Build (`generic/platform=iOS`, ohne Signatur) grün, keine Warnungen außer `appintentsmetadataprocessor`.

## IPA: noch nicht erstellt
Archiv mit Signatur schlägt fehl, wörtlich: `error: No Accounts: Add a new account in Accounts settings.` und
`No profiles for 'de.theoldphilip.Reisebuch' were found`. Auf dem neuen Mac ist in Xcode noch kein Apple-Account angemeldet. Philip muss sich in
Xcode → Settings → Accounts mit seinem Apple-Developer-Account anmelden; danach Archiv und Export neu (`-allowProvisioningUpdates`). Signing,
Profile und Projekt habe ich nicht angefasst.

## Geänderte Dateien
- `Reisebuch/AILogic.swift`, `Reisebuch/AISettingsView.swift`, `ReisebuchTests/AILogicTests.swift`, `Reisebuch.xcodeproj/project.pbxproj`,
  `ios/STAND.md`, `ios/CLAUDE.md`

## Commits (Hashes)
- folgende: iOS 1.4.1 (22): Ollama in den KI-Einstellungen

## Offene Fragen
- Keine zum Code. Wartet auf Philips Xcode-Anmeldung für die IPA.

## Was Philip testen soll (nach Installation der IPA)
1. Einstellungen → „KI und Dokumente“ (als Admin): Abschnitt „Ollama“ mit Erklärung und Einrichtungstext, Feld „Adresse“ als normales Textfeld
   (Eingabe sichtbar, URL-Tastatur), Platzhalter `http://192.168.1.20:11434`.
2. Hauptanbieter-Auswahl: Ollama ohne Adresse zeigt „(keine Adresse)“, die anderen ohne Schlüssel „(kein Schlüssel)“.
3. Nach dem Einrichten von Ollama auf dem Mac: Adresse eintragen, „Prüfen und speichern“ → „Ollama: Adresse geprüft und gespeichert.“, danach
   „Eingerichtet: http://…:11434.“ mit der vollen Adresse. Hauptanbieter „Ollama“, „Verbindung testen“.
4. „Adresse entfernen“: Rückfrage „Adresse von Ollama aus den Einstellungen entfernen?“.
5. Claude/ChatGPT zeigen weiter „Schlüssel eingerichtet (endet auf …)“ und verdeckte Felder.
6. „Über Reisebuch“: App 1.4.1 (Build 22).
