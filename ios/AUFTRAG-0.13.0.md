# AUFTRAG-0.13.0.md: Offline-Dokumente, Bordzeit, Bereit-Check, Kosten-Interview, Suche, Vorlage, Rückblick, Statistik, Wallet, Notfall (iOS-Auftrag 13)

Version **0.13.0, Build 14** (Regel 2: App, Widget, Teilen-Erweiterung gleich, 10 Vorkommen je Schlüssel). Erst beginnen, wenn **0.12.0 gepusht**
ist; dann ohne Rückfrage weiter. Server **0.19.0** (Architekt) bringt die Schnittstellen: `<repo>/docs/API.md` Abschnitte „Kreuzfahrten“
(`shipOffset`), „Rund um die Reise“ (readiness, costs/interview, search, copy, stats, emergency, report), Wallet-Hinweis. Vorbild Web:
`<repo>/web/src/components/TripExtras.tsx` (ReadinessPanel, CostInterview, CopyTripDialog, EmergencyDialog, openReport),
`web/src/components/Overview.tsx` (TripSearch, TripStats), `web/src/components/CruiseForms.tsx` (Feld „Bordzeit“), `web/src/pages/Trip.tsx`
(`shipClock`, Leiste `trip-actions`), `web/src/pages/settings/Notifications.tsx` (Schalter „Bereit für die Reise?“).

**Keine Prüfung im Simulator** (Philips Entscheidung): nur Build und Unit-Tests. Keine neue Capability (Wallet braucht keine für
`PKAddPassesViewController`).

## Teil A: Dokumente offline (wichtigster Teil)
- Für laufende und kommende, **nicht archivierte** Reisen lädt die App alle Dokumente (`GET /attachments/:id`) in Application Support
  (`docs/<attachment-id>`, mit Dateiname und Größe in einer kleinen Liste `docs.json`). Beim Vorladen (wie 0.2.0) und in der
  Hintergrundaktualisierung, nur über WLAN oder wenn der Nutzer es erlaubt (Einstellung „Dokumente auch über Mobilfunk laden“, Standard aus).
  Geänderte Dokumente (anderes `size` oder neue ID) neu laden, gelöschte entfernen. Archivieren und Abmelden löschen sie.
- In „Dokumente“: Zeichen „offline verfügbar“ bzw. „wird geladen“; Öffnen (Quick Look) nimmt die lokale Datei, auch ohne Netz.
- **Einstellungen → Dieses Gerät:** Speicherbedarf der Offline-Dokumente, Knopf „Jetzt alle laden“, „Offline-Dokumente löschen“.
- Satz: „Vor der Abreise einmal mit WLAN öffnen: dann sind alle Unterlagen auch auf See ohne Internet da.“ Der Bereit-Check (Teil C) zeigt
  zusätzlich lokal den Punkt „Dokumente noch nicht offline“, solange nicht alle geladen sind.

## Teil B: Bordzeit
- Formular Reisetag (0.6.0): Feld „Bordzeit“ wie Web (wie Ortszeit / ±30 min … ±3 h) → `shipOffset` in Minuten.
- Hafentag im Ablauf und im Detail: „Bordzeit 18:30 = Alle an Bord 17:30 Ortszeit“ (hervorgehoben). Der Server-Hinweis `ship_time` erscheint
  wie andere Hinweise.
- **Zurück zum Schiff** (0.11.0) und Erinnerungen am Ort: Texte nennen bei gesetztem `shipOffset` beide Zeiten; die Rechnung bleibt in Ortszeit.

## Teil C: Bereit für die Reise?
- Über dem Ablauf einer Reise, die noch nicht begonnen hat, ein aufklappbarer Kasten wie `ReadinessPanel` aus `GET /trips/:id/readiness`, mit dem
  lokalen Punkt aus Teil A. Antippen eines Punkts springt laut `target` (Reiter, Kosten-Interview, Reise prüfen, Dokumente, Packliste, Kreuzfahrt).
- Mitteilung mit `tag` `ready:<id>` öffnet die Reise (bestehender Weg). Einstellungen → Erinnerungen: Schalter „Bereit für die Reise?“
  (`notifications.readiness`).

## Teil D: Kosten-Interview
- In der Reise (Bearbeiter) „💶 Kosten-Interview“, auch aus dem Bereit-Check und im Reiter Kosten: Fragen aus `GET /trips/:id/costs/interview`
  **einzeln**, wie `CostInterview` im Web: „Was hat das gekostet?“, Währung als Knöpfe (zuletzt benutzte, EUR, CHF, USD, andere), „Schon bezahlt?“
  (offen/angezahlt/bezahlt), bei angezahlt „Bereits gezahlt“, bei offen/angezahlt „Fällig am“. Knöpfe „Überspringen“, „In anderem Preis enthalten“
  (nur Einträge: `details` komplett mit `costIncluded: true`) und „Speichern und weiter“ (`PATCH /items/:id` bzw. `/cruises/:id`). Am Ende Zusammenfassung.
- Nur online (wie Bearbeiten).

## Teil E: Suche, Vorlage, Rückblick, Statistik
- **Suche** oben in der Reiseliste (`.searchable`), ab 2 Zeichen `GET /search?q=` (verzögert), Treffer mit Art, Reise, Datum, Ausschnitt; Antippen
  öffnet die Reise (bei `item` den Eintrag, bei `document` die Datei). Offline: Suche nur in den gespeicherten Reisen (lokal, gleiche Felder).
- **Als Vorlage** im Menü „…“ der Reise: Name, erster Tag, „Packliste übernehmen“ → `POST /trips/:id/copy`, danach die neue Reise öffnen. Satz, was
  nicht übernommen wird (wie Web).
- **Rückblick** im Menü „…“: `GET /trips/:id/report` (HTML) in `WKWebView` laden, daraus PDF erzeugen (`createPDF`) und das iOS-Teilen-Menü zeigen
  (Sichern in Dateien, Drucken, Senden). Dateiname `Reisebuch-<Titel>.pdf`.
- **Statistik** in der Reiseliste unten (eingeklappt) wie `TripStats`: Kacheln, Länder, häufigste Häfen, je Jahr Reisen, Nächte, Kosten je Währung.

## Teil F: Wallet und Notfall
- **Wallet:** Dokument mit Endung `.pkpass` oder MIME `application/vnd.apple.pkpass`: in „Dokumente“ und im Detail des zugehörigen Eintrags Knopf
  „Zu Wallet hinzufügen“ (`PKPass(data:)`, `PKAddPassesViewController`); aus der Offline-Kopie, wenn vorhanden. Teilen-Erweiterung und „+“ nehmen
  `.pkpass` an (Aktivierungsregel ergänzen).
- **Notfall:** In der Reise „🆘 Notfall“ (Leiste oder Menü) mit `GET /trips/:id/emergency` wie `EmergencyDialog`: Schiff, Kabine, Buchung, je
  Abschnitt Nummern mit Anrufen-Knopf (`tel:`), „KI-Wissen, bitte prüfen“, Buchungsnummern, Kartensperre 116 116. **Offline:** Antwort cachen
  (`emergency-<id>.json`) und beim Vorladen aktualisieren. Optional als Kurzbefehl/Quick Action „Notfall“ der laufenden Reise auf dem App-Symbol
  (`UIApplicationShortcutItem`), wenn es ohne neue Capability geht.

## Teil G: Prüfen
- Build grün für alle Targets, keine Warnungen (auch Archiv-Log).
- Unit-Tests: Offline-Dokumente (Auswahl nur laufend/kommend/nicht archiviert, neu laden bei anderer Größe, löschen), `shipClock`, Sprungziele des
  Bereit-Checks, Interview (Pflichtfelder je `missing`, Body für Eintrag/Kreuzfahrt, „enthalten“ behält übrige `details`), Suche offline (Felder),
  Kopie-Body, pkpass-Erkennung (Endung/MIME), Notfall-Cache. Gegenprobe.
- **IPA ist freigegeben** nach `ios/Installation/0.13.0-b14/`, letzte drei behalten, Profile wie 0.11.1 (3 Geräte).
- `STAND.md` mit „Was Philip testen soll“ (Flugmodus: Dokument öffnen, Notfall-Seite; Bordzeit an einem Hafentag; Bereit-Kasten; Interview bis zum
  Ende; Suche nach Buchungsnummer; Vorlage; Rückblick als PDF teilen; Statistik; Bordkarte in Wallet), „Neu in 0.13.0“ in `ios/CLAUDE.md`, Auftrag
  nach `ios/Auftraege/`, committen, pull, push.
