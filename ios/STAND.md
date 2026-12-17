# STAND (iOS), 17.12.2026

Auftrag: `ios/AUFTRAG-1.2.0.md` (1.2.0, Build 18), erledigt und nach `ios/Auftraege/` verschoben. `ios/AUFTRAG-1.3.0.md` (iPad) liegt bereit,
noch nicht begonnen. Rückgabe zu 1.1.0 steht in der Git-Historie dieser Datei (Commit `ae2864f`).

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
- Version 1.2.0 / Build 18 in allen 10 Vorkommen je Schlüssel.
- **Teil A, Teilen-Erweiterung** (`ReisebuchShare/ShareView.swift`): ganz oben „✨ Automatisch zuordnen“ mit Untertitel „Die KI wählt die passende
  Reise, sonst Posteingang“, nur bei `GET /ai/status` → `enabled: true` (Fehler beim Abruf = ausgeblendet). Gewählt: alle Dateien in **einem**
  `POST /mail/inbox?background=1` (Teile `file`), geteilter Text und Links als Feld `text` (mehrere Texte mit Leerzeile verbunden). Body als
  temporäre Datei, Dateien in Stücken kopiert (`InboxUpload.writeBody` in `DocumentLogic.swift`, gemeinsam mit der App). 202 → „Wird gelesen, du
  bekommst eine Mitteilung.“, dann schließen. 400/413 zeigen den Servertext, die Erweiterung bleibt offen. Mehr als 10 Dateien: „Höchstens 10
  Dateien auf einmal.“, „Hochladen“ gesperrt. Bei „Automatisch zuordnen“ kein Schalter „zusammen auswerten“.
- Letzte Wahl in der App Group unter `share_last_choice` (`auto` oder Reise-ID, `ShareChoice`), gespeichert beim Hochladen. Vorwahl: gemerkte
  Wahl, wenn noch möglich (KI an bzw. Reise noch vorhanden und bearbeitbar), sonst die erste kommende Reise wie bisher.
- Nebenbei nötig für „Link als Feld `text`“: geteilte Links (z. B. aus Safari) werden jetzt als Text gelesen. Bei Wahl einer Reise gehen sie wie
  geteilter Text als `Text.txt` hoch (vorher wurden Links nicht erkannt).
- **Teil B:** Posteingang zeigt vor dem Betreff 📎 bei `source: "share"`, sonst 📧 (auch ohne Feld). Neuer Satz wie Web. „pending“ ohne Knöpfe
  war schon so. Mitteilungen „📄 Dokument gelesen“ (`/trips/<id>` + `documentId`) und „📥 Dokument im Posteingang“ (`/`) nutzen die vorhandenen Wege.
- **Teil C:** „Über Reisebuch“ zeigt App 1.2.0 (Build 18) und Server-Version (schon vorhanden).

## Build-Ergebnis
- Grün für alle Targets, keine Warnungen (auch im Archiv-Log; nur die bekannte Meldung `appintentsmetadataprocessor`).
- Unit-Tests **120/120** grün (6 neue in `ReisebuchTests/ShareInboxTests.swift`). Gegenprobe: Grenze erst ab 12 Dateien, `auto` auch ohne KI
  vorgewählt, Trennzeile vor dem Feld `text` fehlt, fehlende `source` als 📎 → 4 Tests rot, danach zurück und grün.

## IPA
- `ios/Installation/1.2.0-b18/Reisebuch-1.2.0-b18.ipa`, 2 041 915 Bytes, App, Widget und Erweiterung je 1.2.0 (18).
- SHA256: `187ce0452f88d41b5bd2663bd3d997dee63e6ff69ed1fad49ef93fe52f687d18`
- Profile von `-allowProvisioningUpdates` am 17.12.2026 neu erzeugt: alle drei mit **4 Geräten** (das iPad ist schon eingetragen),
  **gültig bis 01.11.2027**. App mit `aps-environment` = `production`, App Group nur `group.de.theoldphilip.Reisebuch`. `project.pbxproj` nach
  Archiv und Export bis auf die Version unverändert. Die App ist noch reine iPhone-App (iPad erst mit 1.3.0).
- Im Ordner 1.0.0-b16, 1.1.0-b17, 1.2.0-b18; 0.13.1-b15 entfernt.

## Geänderte Dateien
- Neu: `ReisebuchTests/ShareInboxTests.swift`
- Geändert: `ReisebuchShare/ShareView.swift`, `DocumentLogic.swift` (`InboxUpload`, `ShareChoice`), `APIClient.swift` (`uploadInbox`), `Mail.swift`
  (`source`, Zeichen, Satz), `project.pbxproj` (Version), `ios/Installation/`, `ios/STAND.md`, `ios/CLAUDE.md`

## Commits (Hashes)
- folgende: iOS 1.2.0 (18): Teilen „Automatisch zuordnen“; IPA

## Offene Fragen an den Architekten
- Keine.

## Was Philip auf dem iPhone testen soll
1. In Mail eine PDF-Buchung teilen → Reisebuch → „✨ Automatisch zuordnen“ ist oben und (beim ersten Mal) nicht vorgewählt; antippen, „Hochladen“ →
   „Wird gelesen, du bekommst eine Mitteilung.“ → Mitteilung „📄 Dokument gelesen: <Reise>“ → Antippen öffnet die Reise mit dem Prüfdialog.
2. Beim nächsten Teilen ist „Automatisch zuordnen“ vorgewählt.
3. Zwei Screenshots einer Buchung zusammen teilen → „Automatisch zuordnen“ (kein Schalter „zusammen auswerten“) → eine Mitteilung, ein Prüfdialog
   mit den Angaben aus beiden Bildern.
4. Etwas ohne passende Reise teilen → Mitteilung „📥 Dokument im Posteingang“ → Antippen zeigt die Reiseliste, im Posteingang steht der Eintrag
   mit 📎. Zuordnen oder neue Reise wie bei Buchungsmails.
5. Optional: einen Link aus Safari teilen → „Automatisch zuordnen“.
6. Einstellungen → „Über Reisebuch“: App 1.2.0 (Build 18).
