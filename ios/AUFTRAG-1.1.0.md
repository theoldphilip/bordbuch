# AUFTRAG-1.1.0.md: Buchungsmails (iOS-Auftrag 15)

Version **1.1.0, Build 17** (Regel 2: App, Widget, Teilen-Erweiterung gleich, 10 Vorkommen je Schlüssel). Server **1.1.0** (Architekt) liest
Buchungsmails aus einem eigenen Postfach: `<repo>/docs/API.md` Abschnitt „Buchungsmails (seit 1.1.0)“. Vorbild Web:
`<repo>/web/src/components/MailInbox.tsx` (Posteingang auf der Startseite), `web/src/pages/settings/Mail.tsx` (Admin),
`web/src/pages/settings/Profile.tsx` (`MailAddresses`), `web/src/pages/settings/Status.tsx` (Zeile „Postfach für Buchungen“).

**Keine Prüfung im Simulator** (Philips Entscheidung): nur Build und Unit-Tests. Keine neue Capability.

## Teil A: Posteingang (Reiseliste)
- Oben in der Reiseliste, nur wenn `GET /mail/inbox` etwas liefert: Bereich **„📥 Posteingang (n)“** mit Satz wie Web. Je Mail Betreff, Empfangszeit,
  je nach `status` Zusammenfassung und Zahl der Vorschläge („analyzed“), „Nicht von der KI gelesen (KI aus).“ („stored“), „Nicht gelesen: …“ rot
  („failed“), „Wird gerade gelesen…“ („pending“, ohne Knöpfe); bei mehr als einem `candidates` „passt zu n Reisen“; Dateinamen.
- Aktionen: **Reise wählen** (Auswahl: zuerst `candidates`, dann die übrigen eigenen Reisen mit Rolle owner/editor, nicht archiviert; vorgewählt der
  erste Kandidat) → `POST /mail/inbox/:id/assign {tripId}`; **„+ Neue Reise „<suggestedTripTitle>““** → `POST /mail/inbox/:id/new-trip {}`;
  **Löschen** mit Rückfrage → `DELETE /mail/inbox/:id`. Nach Zuordnen/Neue Reise die Reise öffnen und, wenn `status` „analyzed“ war, sofort den
  Prüfdialog für `documentId` (gleicher Weg wie nach dem Hochladen bzw. Mitteilung mit `documentId`).
- Neu laden beim Erscheinen der Liste, beim Herunterziehen und nach jeder Aktion. Offline: Bereich ausblenden (nicht zwischenspeichern).
- Mitteilungen: „📧 Buchungsmail gelesen: …“ kommt mit `documentId` und `url` `/trips/<id>` (vorhandener Weg). „📥 Buchungsmail im Posteingang“
  hat `url` `/`: Reiseliste öffnen.

## Teil B: Eigene Adressen (Einstellungen → Konto)
- Nur wenn `GET /mail/info` `enabled: true` liefert: Abschnitt **„Buchungsmails weiterleiten“** mit dem Satz aus dem Web und der Adresse `address`
  (antippen = kopieren). Liste der eigenen Adressen aus `GET /me/settings` → `mailAddresses` (höchstens 5), hinzufügen/entfernen, speichern mit
  `PATCH /me/settings {mailAddresses: [...]}`. Fehler 400 (ungültig) und 409 („… ist schon bei einem anderen Konto eingetragen.“) mit Servertext zeigen.
  Die Einstellungen-Struktur sonst nicht ändern (andere Felder nicht mitsenden).

## Teil C: Postfach (nur Admin)
- Neuer Bereich **„📧 Postfach für Buchungen“** in den Einstellungen nach „KI und Dokumente“, wie `Mail.tsx`: Erklärsatz, Zustand
  (`enabled`, `address`, letzter Abruf mit `lastResult`, `lastError` rot). Formular IMAP-Server, Port (Standard 993), Verschlüsselt (Schalter),
  Benutzername, Passwort (leer = bisheriges, wenn `hasPassword`), Ordner, Adresse zum Weiterleiten → `PUT /mail/config`; Knopf „Prüfen und speichern“
  zeigt die Fehlermeldung des Servers (er prüft die Verbindung). Bei `fromEnv` kein Formular. Knöpfe „Jetzt abrufen“ (`POST /mail/poll`) und
  „Entfernen“ (`PUT /mail/config` mit Body `null`, Rückfrage). Das Passwort nie speichern oder protokollieren.
- Systemstatus: neue Zeile „Postfach für Buchungen“ aus `mail: {configured, lastPoll, lastError}` (optional dekodieren, fehlt bei älteren Servern).

## Teil D: Über Reisebuch
- „Über Reisebuch“ zeigt **App 1.1.0 (Build 17)** und Server-Version.

## Teil E: Prüfen
- Build grün für alle Targets, keine Warnungen (auch Archiv-Log).
- Unit-Tests: Dekodieren von `/mail/inbox` (alle vier `status`, leere `candidates`, `suggestedTripTitle: null`), Reihenfolge der Reiseauswahl
  (Kandidaten zuerst, keine Betrachter-/Archiv-Reisen), Body für assign/new-trip, `PATCH /me/settings` sendet nur `mailAddresses`, Dekodieren von
  `/mail/config` (mit `fromEnv`, `lastResult: null`) und `/admin/status` mit und ohne `mail`, `url` `/` öffnet die Reiseliste. Gegenprobe.
- **IPA ist freigegeben** nach `ios/Installation/1.1.0-b17/`, letzte drei behalten, Profile wie bisher (3 Geräte); im `STAND.md` das Ablaufdatum der
  Profile nennen.
- `STAND.md` mit „Was Philip testen soll“ (eigene Adresse eintragen; Buchungsmail weiterleiten, Mitteilung, Prüfdialog; Mail im Posteingang
  zuordnen und als neue Reise; Postfach-Einstellungen als Admin), „Neu in 1.1.0“ in `ios/CLAUDE.md`, Auftrag nach `ios/Auftraege/`, committen,
  pull, push.
