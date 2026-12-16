# AUFTRAG-1.0.0.md: Version 1.0 (iOS-Auftrag 14)

Version **1.0.0, Build 16** (Regel 2: App, Widget, Teilen-Erweiterung gleich, 10 Vorkommen je Schlüssel). Philip hat entschieden: Dieser Build ist
**1.0**. Server **1.0.0** (Architekt) bringt Systemstatus, Ablauf-Erinnerungen, Backup-Prüfung und Export: `<repo>/docs/API.md` Abschnitt
„Betrieb und Export“ und im Abschnitt „Rund um die Reise“ `details.costNone`. Vorbild Web: `<repo>/web/src/pages/settings/Status.tsx`,
`web/src/pages/settings/Profile.tsx` (Export), `web/src/components/TripExtras.tsx` (`CostInterview`, Knopf „Keine Kosten / nicht stattgefunden“).

**Keine Prüfung im Simulator** (Philips Entscheidung): nur Build und Unit-Tests. Keine neue Capability.

## Teil A: Kosten-Interview
- Neuer Knopf **„Keine Kosten / nicht stattgefunden“**, wenn der Preis fehlt: bei Einträgen `PATCH /items/:id` mit allen bisherigen `details` und
  `costNone: true`; bei der Kreuzfahrt `PATCH /cruises/:id {cost: 0, currency: <bisherige oder zuletzt benutzte>, paymentStatus: "paid", paidAmount: null, dueDate: null}`.
  Danach nächste Frage. „In anderem Preis enthalten“ bleibt wie bisher.
- Im Detail eines Eintrags mit `costNone` bzw. `costIncluded` beim Preis „keine Kosten“ bzw. „in anderem Preis enthalten“ anzeigen.

## Teil B: Systemstatus (nur Admin)
- Neuer Bereich **„Systemstatus“** in den Einstellungen (nach „Live-Flugstatus“) wie `Status.tsx`, aus `GET /admin/status`: Server (Version, Build-Zeit,
  Datenbank-Stand, läuft seit, Zahlen), **Ablaufdaten** (rot ab 60 Tagen mit Hinweis was zu tun ist; Datum der App-Signatur änderbar →
  `PUT /admin/expiries {appProfile}`), Daten und Backup (Größen, freier Speicher, letztes Backup und Prüfung, Knopf „Backup jetzt prüfen“ →
  `POST /admin/backup/check`), Dienste (KI, Flugstatus, Push), letzte Warnungen und Fehler.
- Mitteilungen mit `url` `/settings/status` (Ablauf, Backup fehlerhaft) öffnen diesen Bereich (gleicher Weg wie `/settings/ki`).

## Teil C: Export
- Einstellungen → Konto: **„Meine Reisen exportieren“** mit Satz wie Web. `GET /export` als Datei herunterladen (`URLSession.download`, Fortschritt,
  Zeitlimit großzügig) und das iOS-Teilen-Menü zeigen (Sichern in Dateien, AirDrop …). Dateiname `Reisebuch-Export-<Datum>.zip`. Danach die
  temporäre Datei löschen. Nur online.

## Teil D: Über Reisebuch
- „Über Reisebuch“ zeigt **App 1.0.0 (Build 16)** und Server-Version; keine weiteren Änderungen.

## Teil E: Prüfen
- Build grün für alle Targets, keine Warnungen (auch Archiv-Log).
- Unit-Tests: Interview-Bodies für „keine Kosten“ (Eintrag behält übrige `details`, Kreuzfahrt mit 0/paid), Anzeige `costNone`/`costIncluded`,
  Dekodieren von `/admin/status` (auch mit fehlenden Feldern, `diskFree: null`, leeren `problems`), Ablauf-Hervorhebung (≤ 60 Tage), `url`
  `/settings/status`, Dateiname des Exports. Gegenprobe.
- **IPA ist freigegeben** nach `ios/Installation/1.0.0-b16/`, letzte drei behalten, Profile wie bisher (3 Geräte); im `STAND.md` das Ablaufdatum der
  Profile nennen.
- `STAND.md` mit „Was Philip testen soll“ (Interview: „Keine Kosten“ bei Eintrag und Kreuzfahrt; Systemstatus; Export in Dateien sichern und öffnen),
  „Neu in 1.0.0“ in `ios/CLAUDE.md`, Auftrag nach `ios/Auftraege/`, committen, pull, push.
