# STAND (iOS), 16.12.2026

Auftrag: `ios/AUFTRAG-1.1.0.md` (1.1.0, Build 17), erledigt und nach `ios/Auftraege/` verschoben. Rückgabe zu 1.0.0 steht in der
Git-Historie dieser Datei (Commit `e44fa4a`).

## Trennungsprüfung (Ausgabe der Befehle, gekürzt)
```
git rev-parse --show-toplevel  -> /Users/philippleissner/Projekte/bordbuch
git remote get-url origin      -> https://github.com/theoldphilip/bordbuch.git
pwd                            -> /Users/philippleissner/Projekte/bordbuch/ios
git ls-files | grep -ci gym    -> 0
```
Ergebnis: bestanden. `git config user.email` → `noreply@anthropic.com`.

## Was ich getan habe
- Version 1.1.0 / Build 17 in allen 10 Vorkommen je Schlüssel. Neue Datei `Mail.swift` (Modelle, `MailLogic` rein, Aufrufe, Ansichten).
- **Teil A, Posteingang** (`MailInboxSection` oben in der Reiseliste): nur sichtbar, wenn `GET /mail/inbox` etwas liefert; Satz wie Web, je Mail
  Betreff, Empfangszeit, Text je `status` („Nicht gelesen: …“ rot, bei „pending“ keine Knöpfe), „passt zu n Reisen“, Dateinamen. Reiseauswahl:
  Kandidaten zuerst, dann eigene Reisen mit Rolle owner/editor, nicht archiviert; vorgewählt der erste Kandidat. „Zuordnen“
  (`POST /mail/inbox/:id/assign`), „+ Neue Reise „…““ (`POST …/new-trip {}`), „Löschen“ mit Rückfrage. Danach Liste neu laden, Reise öffnen und bei
  „analyzed“ den Prüfdialog des Dokuments (über `pendingDocumentId`, gleicher Weg wie die Mitteilung). Neu geladen beim Start, beim Herunterziehen,
  bei der Rückkehr zur Liste und nach jeder Aktion. Offline/Fehler: Bereich ausgeblendet, kein Zwischenspeicher.
- Mitteilung mit `url` `/` (`PushLogic.opensList`): zurück zur Reiseliste (Einstellungen zu), Posteingang neu laden. „📧 Buchungsmail gelesen“ nutzt
  den vorhandenen Weg (`/trips/<id>` + `documentId`).
- **Teil B, eigene Adressen** (`MailAddressesSection` unter Konto, vor dem Export): nur bei `GET /mail/info` `enabled: true`. Satz wie Web,
  Weiterleitungsadresse (antippen = kopieren), Liste aus `GET /me/settings` → `mailAddresses`, hinzufügen (höchstens 5, ohne Doppelte), nach links
  wischen zum Entfernen, „Adressen speichern“ → `PATCH /me/settings` nur mit `mailAddresses`. Fehler 400/409 zeigen den Servertext.
- **Teil C, Postfach** (`MailSettingsView`, nur Admin, „📧 Postfach für Buchungen“ nach „KI und Dokumente“): Erklärsatz, Zustand mit letztem Abruf
  und Ergebnis, `lastError` rot, Formular (Port 993, Verschlüsselt, Passwort leer = bisheriges), „Prüfen und speichern“ (`PUT /mail/config`),
  „Jetzt abrufen“, „Entfernen“ mit Rückfrage (Body `null`). Bei `fromEnv` kein Formular, nur „Jetzt abrufen“. Das Passwort liegt nur im
  Formularzustand und geht nur im `PUT` an den Server. Link `/settings/mail` öffnet den Bereich.
- Systemstatus: Zeile „Postfach für Buchungen“ unter Dienste aus `mail` (optional; ältere Server ohne Zeile), rot bei `lastError`.
- **Teil D:** „Über Reisebuch“ zeigt App 1.1.0 (Build 17) und Server-Version (schon vorhanden).

## Build-Ergebnis
- Grün für alle Targets, keine Warnungen (auch im Archiv-Log; nur die bekannte Meldung `appintentsmetadataprocessor`).
- Unit-Tests **114/114** grün (7 neue in `ReisebuchTests/MailTests.swift`). Gegenprobe: Reiseauswahl mit Betrachtern und Kandidaten hinten, leeres
  Passwort mitgesendet, `/` öffnet die Liste nicht → 3 Tests rot, danach zurück und grün.

## IPA
- `ios/Installation/1.1.0-b17/Reisebuch-1.1.0-b17.ipa`, 2 025 171 Bytes, App, Widget und Erweiterung je 1.1.0 (17).
- SHA256: `b64cffa27cff609b501017bd57e1b56553ef54c284fb482bbe8dae0d2ebcea03`
- Profile unverändert: alle drei mit 3 Geräten, **gültig bis 01.11.2027**. App mit `aps-environment` = `production`, App Group nur
  `group.de.theoldphilip.Reisebuch`. `project.pbxproj` nach Archiv und Export bis auf die Version unverändert.
- Im Ordner 0.13.1-b15, 1.0.0-b16, 1.1.0-b17; 0.13.0-b14 entfernt.

## Geänderte Dateien
- Neu: `Mail.swift`, `ReisebuchTests/MailTests.swift`
- Geändert: `TripListView.swift`, `SettingsView.swift`, `SettingsLogic.swift` (Bereich `mail`, `UserSettings.mailAddresses`), `AILogic.swift`
  (`SettingsLink`), `Push.swift`, `AppSession.swift` (`openListRequest`), `Operations.swift` (Systemstatus `mail`), `project.pbxproj` (Version),
  `ios/Installation/`, `ios/STAND.md`, `ios/CLAUDE.md`

## Commits (Hashes)
- folgende: iOS 1.1.0 (17): Buchungsmails; IPA

## Offene Fragen an den Architekten
- Keine.

## Was Philip auf dem iPhone testen soll
1. Einstellungen → Konto: Abschnitt „Buchungsmails weiterleiten“ zeigt die Postfach-Adresse (antippen kopiert sie). Eigene Adresse hinzufügen,
   „Adressen speichern“ → „Gespeichert.“. Eine Adresse, die schon bei einem anderen Konto steht, zeigt die Meldung des Servers.
2. Eine Buchungsmail von dieser Adresse an das Postfach weiterleiten. Passt sie eindeutig zu einer Reise: Mitteilung „📧 Buchungsmail gelesen“ →
   Antippen öffnet die Reise mit dem Prüfdialog.
3. Passt sie nicht eindeutig: Mitteilung „📥 Buchungsmail im Posteingang“ → Antippen zeigt die Reiseliste mit „📥 Posteingang (1)“. Reise wählen →
   „Zuordnen“: Reise öffnet sich mit dem Prüfdialog. Mit einer zweiten Mail „+ Neue Reise …“ ausprobieren, mit einer dritten „Löschen“.
4. Als Admin: Einstellungen → „📧 Postfach für Buchungen“: Zustand und letzter Abruf; „Jetzt abrufen“; Formular speichern (falsches Passwort zeigt die
   Meldung des Servers). Systemstatus zeigt die Zeile „Postfach für Buchungen“.
5. Einstellungen → „Über Reisebuch“: App 1.1.0 (Build 17).
