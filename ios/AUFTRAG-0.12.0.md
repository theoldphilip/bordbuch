# AUFTRAG-0.12.0.md: Reisen archivieren (iOS-Auftrag 12)

Version **0.12.0, Build 13** (Regel 2: App, Widget, Teilen-Erweiterung gleich, 10 Vorkommen je Schlüssel). Server **0.18.0** (Architekt) bringt das
Archiv: `<repo>/docs/API.md` Abschnitt „Reisen“ (`archived`, `PUT/DELETE /trips/:id/archive`, `POST /trips/archive`). Vorbild Web:
`<repo>/web/src/pages/Trips.tsx` (Hinweis „seit über einem Monat vorbei“, Bereich „Archiv“), `web/src/pages/Trip.tsx` (Knopf „Archivieren“).

**Keine Prüfung im Simulator** (Philips Entscheidung): nur Build und Unit-Tests. Keine neue Capability.

## Teil A: Archiv
- **Je Person:** Archivieren blendet die Reise nur für den angemeldeten Benutzer aus; Mitreisende sehen sie weiter. Alle Rollen dürfen das.
- **Reiseliste:** archivierte Reisen (`archived: true`) nicht unter laufend/kommend/vergangen, sondern unten im eingeklappten Bereich
  **„Archiv (n)“** mit Satz wie Web und je Reise „Zurückholen“ (`DELETE /trips/:id/archive`, auch per Wischen).
- **Hinweis:** Sind vergangene Reisen seit über 30 Tagen vorbei und nicht archiviert: Zeile „2 Reisen sind seit über einem Monat vorbei“ mit
  „Ins Archiv“ (`POST /trips/archive {tripIds}`).
- **In der Reise:** bei vergangenen oder archivierten Reisen im Menü „…“ „Archivieren“ bzw. „Aus dem Archiv“ (`PUT`/`DELETE /trips/:id/archive`).
  Wischen in der Liste „Archivieren“ für vergangene Reisen.
- **Offline und Hintergrund:** Archivierte Reisen nicht vorladen; ihren Cache (alle Dateien je Reise, `ResponseCache.perTripPrefixes`) beim
  Archivieren löschen, beim Öffnen aus dem Archiv normal online laden. Nicht ins Widget, keine Erinnerungen am Ort, keine Losgeh-/Schiff-
  Mitteilungen, kein lokaler Sperrbildschirm-Start für archivierte Reisen. (Der Server schickt für sie keine Erinnerungen und startet keinen
  Sperrbildschirm.)
- Unbekanntes `archived` (älterer Server) = nicht archiviert.

## Teil B: Prüfen
- Build grün für alle Targets, keine Warnungen (auch Archiv-Log).
- Unit-Tests: Einteilung der Liste (laufend/kommend/vergangen/Archiv), „seit über 30 Tagen“, Auswahl fürs Vorladen/Widget/Orte ohne archivierte,
  Cache-Löschung beim Archivieren, Bodies. Gegenprobe.
- **IPA ist freigegeben** nach `ios/Installation/0.12.0-b13/`, letzte drei behalten, Profile wie 0.11.1 (3 Geräte).
- `STAND.md` mit „Was Philip testen soll“ (alte Reise archivieren, Liste, Zurückholen, auf dem zweiten iPhone ist sie weiter sichtbar),
  „Neu in 0.12.0“ in `ios/CLAUDE.md`, Auftrag nach `ios/Auftraege/`, committen, pull, push.
