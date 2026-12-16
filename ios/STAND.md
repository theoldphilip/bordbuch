# STAND (iOS), 16.12.2026

Auftrag: `ios/AUFTRAG-1.0.0.md` (1.0.0, Build 16), erledigt und nach `ios/Auftraege/` verschoben. Rückgabe zu 0.13.1 steht in der
Git-Historie dieser Datei (Commit `07b90a8`).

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
- Version 1.0.0 / Build 16 in allen 10 Vorkommen je Schlüssel.
- **Teil A, Kosten-Interview** (`TripExtras.swift`, `TripExtrasViews.swift`): Knopf „Keine Kosten / nicht stattgefunden“, wenn der Preis fehlt
  (`InterviewLogic.showsNone`). Eintrag: `PATCH /items/:id` mit allen bisherigen `details` plus `costNone: true`. Kreuzfahrt:
  `PATCH /cruises/:id {cost: 0, currency, paymentStatus: "paid", paidAmount: null, dueDate: null}`, Währung = bisherige, sonst zuletzt benutzte
  (`InterviewLogic.lastCurrency`, wie `lastCurrency` im Web). Danach nächste Frage. „In anderem Preis enthalten“ unverändert.
  Detail eines Eintrags (`DetailViews.swift`): ohne Betrag steht beim Preis „keine Kosten“ bzw. „in anderem Preis enthalten“ (`CostMarker`); die
  beiden Schlüssel erscheinen nicht mehr als rohe Detailzeile.
- **Teil B, Systemstatus** (neue Datei `Operations.swift`, nur Admin): Bereich „🩺 Systemstatus“ nach „Live-Flugstatus“ wie `Status.tsx`:
  Server, Ablaufdaten (rot ab 60 Tagen mit Hinweis, Datum der App-Signatur änderbar → `PUT /admin/expiries`), Daten und Backup mit „Backup jetzt
  prüfen“ (`POST /admin/backup/check`, danach neu laden), Dienste, letzte Warnungen und Fehler. Zum Aktualisieren nach unten ziehen. Alle Felder
  von `/admin/status` sind optional dekodiert. Mitteilungen mit `url` `/settings/status` öffnen den Bereich (`SettingsLink`).
- **Teil C, Export** (`Operations.swift`, Einstellungen → Konto): „Meine Reisen exportieren“ mit dem Satz aus dem Web. `GET /export` per
  `URLSession.download` (Zeitlimit 5 min je Anfrage, 1 h gesamt), Fortschritt in Prozent bzw. geladener Menge, dann Teilen-Menü mit
  `Reisebuch-Export-<JJJJ-MM-TT>.zip`. Nach dem Schließen des Teilen-Menüs wird die temporäre Datei gelöscht. Ohne Netz kommt die übliche
  Meldung „nicht erreichbar“.
- **Teil D:** „Über Reisebuch“ zeigte schon „App 1.0.0 (Build 16)“ und die Server-Version; nichts geändert.
- Nebenbei nötig: `APIClient.mapErrors` ist generisch (auch für Downloads), `mapErrors`/`check` nicht mehr `private`.

## Build-Ergebnis
- Grün für alle Targets, keine Warnungen (auch im Archiv-Log; nur die bekannte Meldung `appintentsmetadataprocessor`).
- Unit-Tests **107/107** grün (9 neue in `ReisebuchTests/OperationsTests.swift`). Gegenprobe: `costNone` auf false, Kreuzfahrt „open“ statt
  „paid“, Hervorhebung erst unter 60 Tagen, Link `status` entfernt → 4 Tests rot, danach zurück und grün.

## IPA
- `ios/Installation/1.0.0-b16/Reisebuch-1.0.0-b16.ipa`, 1 947 338 Bytes, App, Widget und Erweiterung je 1.0.0 (16).
- SHA256: `324789ca55b54ab6c74f5f9bd2d0b2911b84d75cefe04287038eb229cbd9d9c3`
- Profile unverändert: alle drei mit 3 Geräten, **gültig bis 01.11.2027** (Ad-hoc-Profile laufen 2027-11-01T03:32:54Z ab). App mit
  `aps-environment` = `production`, App Group nur `group.de.theoldphilip.Reisebuch`. `project.pbxproj` nach Archiv und Export bis auf die Version
  unverändert.
- Im Ordner 0.13.0-b14, 0.13.1-b15, 1.0.0-b16; 0.12.0-b13 entfernt.

## Geänderte Dateien
- Neu: `Operations.swift`, `ReisebuchTests/OperationsTests.swift`
- Geändert: `TripExtras.swift`, `TripExtrasViews.swift`, `DetailViews.swift`, `SettingsLogic.swift`, `SettingsView.swift`, `AILogic.swift`
  (`SettingsLink`), `APIClient.swift`, `project.pbxproj` (Version), `ios/Installation/`, `ios/STAND.md`, `ios/CLAUDE.md`

## Commits (Hashes)
- folgende: iOS 1.0.0 (16): Keine Kosten, Systemstatus, Export; IPA

## Offene Fragen an den Architekten
- Keine.

## Was Philip auf dem iPhone testen soll
1. Kosten-Interview bei einem Eintrag ohne Preis: „Keine Kosten / nicht stattgefunden“ → nächste Frage; im Detail des Eintrags steht beim Preis
   „keine Kosten“. Beim nächsten Interview wird er nicht mehr gefragt.
2. Dasselbe bei einer Kreuzfahrt ohne Preis: danach im Reiter Kreuzfahrt bzw. Kosten 0, bezahlt, in der üblichen Währung.
3. „In anderem Preis enthalten“ bei einem Eintrag: Detail zeigt „in anderem Preis enthalten“.
4. Einstellungen → „🩺 Systemstatus“ (als Admin): alle Bereiche gefüllt; Datum der App-Signatur steht auf 01.11.2027, ändern und speichern
   klappt; „Backup jetzt prüfen“ zeigt danach Zeit und Ergebnis. Ein Konto ohne Admin sieht den Bereich nicht.
5. Einstellungen → Konto → „📦 Export herunterladen“: Fortschritt, dann Teilen-Menü → „In Dateien sichern“; die ZIP in der Dateien-App öffnen
   (Ordner je Reise mit `reise.json`, `rueckblick.html`, `dokumente/`).
6. Eine Mitteilung zum Ablauf oder Backup (falls eine kommt) öffnet direkt den Systemstatus.
7. Einstellungen → „Über Reisebuch“: App 1.0.0 (Build 16).
