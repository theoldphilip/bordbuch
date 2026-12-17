# AUFTRAG-1.2.0.md: Teilen „Automatisch zuordnen“ (iOS-Auftrag 16)

Version **1.2.0, Build 18** (Regel 2: App, Widget, Teilen-Erweiterung gleich, 10 Vorkommen je Schlüssel). Erst nach `AUFTRAG-1.1.0.md`
(Posteingang) bearbeiten, er baut darauf auf. Server **1.2.0** (Architekt): `<repo>/docs/API.md` Abschnitt „Buchungsmails (seit 1.1.0)“, neuer
Aufruf `POST /mail/inbox` und Feld `source` im Posteingang.

**Keine Prüfung im Simulator** (Philips Entscheidung): nur Build und Unit-Tests. Keine neue Capability.

## Teil A: Teilen-Erweiterung
- Ganz oben in der Liste, vor „Neue Reise …“: **„✨ Automatisch zuordnen“** mit Untertitel „Die KI wählt die passende Reise, sonst Posteingang“.
  Nur sichtbar, wenn `GET /ai/status` `enabled: true` liefert; ohne KI wie bisher.
- Gewählt: alle geteilten Dateien und den geteilten Text in **einem** Aufruf `POST /mail/inbox?background=1` (multipart, Teile `file`, höchstens 10,
  je höchstens 25 MB; geteilter Text bzw. Link als Feld `text`, nicht als Datei). Mehrteil-Body wie bisher als Datei aufbauen, nichts doppelt im
  Speicher. Antwort 202 `{id, status: "pending"}` → Text „Wird gelesen, du bekommst eine Mitteilung.“, dann schließen. Fehler 400/413 mit
  Servertext. Kein Schalter „zusammen auswerten“ (der Server liest immer alles zusammen, wie eine Buchungsmail).
- Mehr als 10 Dateien: vorher ablehnen mit „Höchstens 10 Dateien auf einmal.“
- Die zuletzt gewählte Art merken (App Group, Schlüssel `share_last_choice`: `auto` oder Reise-ID) und beim nächsten Teilen vorwählen.

## Teil B: Mitteilungen und Posteingang
- „📄 Dokument gelesen: <Reise>“ kommt mit `documentId` und `url` `/trips/<id>` (vorhandener Weg: Reise öffnen, Prüfdialog).
- „📥 Dokument im Posteingang“ hat `url` `/`: Reiseliste mit Posteingang öffnen.
- Posteingang (aus Auftrag 1.1.0): vor dem Betreff 📎 bei `source: "share"`, 📧 bei `"mail"` oder fehlend. Satz oben wie Web: „Weitergeleitete
  Buchungsmails und vom iPhone geteilte Dokumente, die keiner Reise eindeutig zugeordnet werden konnten.“
- Ein Eintrag mit `status: "pending"` zeigt „Wird gerade gelesen…“ ohne Knöpfe (Server antwortet sonst 409).

## Teil C: Über Reisebuch
- „Über Reisebuch“ zeigt **App 1.2.0 (Build 18)** und Server-Version.

## Teil D: Prüfen
- Build grün für alle Targets, keine Warnungen (auch Archiv-Log).
- Unit-Tests: Mehrteil-Body mit mehreren `file`-Teilen und Feld `text` (Reihenfolge, Dateinamen, MIME-Typen), Ablehnen ab 11 Dateien, Sichtbarkeit
  von „Automatisch zuordnen“ nach `/ai/status`, Merken der letzten Wahl, Dekodieren von `source` (fehlend = mail). Gegenprobe.
- **IPA ist freigegeben** nach `ios/Installation/1.2.0-b18/`, letzte drei behalten, Profile wie bisher; im `STAND.md` das Ablaufdatum der Profile nennen.
- `STAND.md` mit „Was Philip testen soll“ (PDF aus Mail teilen → „Automatisch zuordnen“ → Mitteilung → Prüfdialog; zwei Screenshots einer
  Buchung zusammen teilen; etwas ohne passende Reise teilen → Posteingang), „Neu in 1.2.0“ in `ios/CLAUDE.md`, Auftrag nach `ios/Auftraege/`,
  committen, pull, push.
