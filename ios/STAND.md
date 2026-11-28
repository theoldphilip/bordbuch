# STAND (iOS), 28.11.2026

Auftrag: `ios/AUFTRAG-0.11.0.md` (0.11.0, Build 11), erledigt und nach `ios/Auftraege/` verschoben. Rückgabe zu 0.10.0 steht in der
Git-Historie dieser Datei.

## Trennungsprüfung (Ausgabe der Befehle, gekürzt)
```
git rev-parse --show-toplevel  -> /Users/philippleissner/Projekte/bordbuch
git remote get-url origin      -> https://github.com/theoldphilip/bordbuch.git
pwd                            -> /Users/philippleissner/Projekte/bordbuch/ios
ls <repo>                      -> CLAUDE.md docker-compose.yml Dockerfile docs ios package.json README.md scripts server VERSION web
git ls-files | grep -ci gym    -> 0
```
Ergebnis: bestanden. `git config user.email` → `noreply@anthropic.com`. Keine neue Capability, Entitlements unverändert.

## Teil 0
`Info.plist` der App: `NSLocationAlwaysAndWhenInUseUsageDescription` mit dem Text aus dem Auftrag. Background Modes unverändert (nur fetch).

## Was ich getan habe
- **Teil A, Zurück zum Schiff** (`ShipReminders.swift`): `SchiffAuswahl` (rein): Kreuzfahrt-Tage `port` und `embarkation` von heute (Datum in
  der Zone des Hafens), mit „Alle an Bord“ (sonst Abfahrt minus 30 min), nur bis „Alle an Bord“; Ziel „Cruise Terminal <Hafen>, <Land>“, sonst
  „Hafen …“. `SchiffRechnung` (rein): Losgehen = Alle an Bord − (Puffer + Tender 30 min) mit persönlichem Zeitbedarf − Fahrzeit; Mitteilung =
  Losgehen − Vorlauf der Losgeh-Einstellung (liegt sie schon zurück, in 5 s); näher als 500 m: nichts; Losgehen vorbei, Alle an Bord nicht:
  sofort „⚠️ Jetzt los zum Schiff“ (höchstens alle 20 min); Alle an Bord vorbei: nichts. Fahrzeit `MKDirections` mit dem Verkehrsmittel der
  Losgeh-Einstellung (ÖV ohne Ergebnis → Auto, im Text). Text „⚓ Zurück zum Schiff: in 15 min los.“ / „35 min Fahrt (Auto), Alle an Bord 17:30.“
  (+ Tender-Hinweis). Kennungen `schiff-<tag-id>` (Sofort-Warnung `schiff-<tag-id>-jetzt`).
  - Gerechnet wird beim Start, im Vordergrund, nach jedem Laden und in der Hintergrund-Aktualisierung (letzter bekannter Standort). Mit Standort
    „Immer“ und nur zwischen Ankunft und Alle an Bord zusätzlich `startMonitoringSignificantLocationChanges`: jeder Ortswechsel rechnet neu;
    danach beendet. Der Controller entsteht beim Start der App, damit iOS ihn nach einem Ortswechsel im Hintergrund wecken kann.
  - Einstellungen → Erinnerungen (unter „Losgehen“, nur wenn die Losgeh-Erinnerung an ist): Schalter „Zurück zum Schiff“ (Standard an), Puffer
    15/30/45/60 min, Knopf „Auch bei geschlossener App (Standort „Immer“)“ bzw. Haken, wenn erlaubt; Zeilen der heutigen Rechnung; Satz „Ohne
    „Immer“ rechnet die App nur, wenn sie offen war oder im Hintergrund aktualisiert wurde.“
  - Ablauf: beim heutigen Hafentag orange „Zurück zum Schiff: los um 16:40 (35 min Fahrt)“, wenn berechnet.
  - Abmelden/Ausschalten entfernt `schiff-*` und beendet den Ortsdienst.
- **Teil B, Wetter** (`Weather.swift`): `GET /trips/:id/weather` beim Laden der Reise (Cache `weather-<id>.json`, offline lesbar). Unter dem
  Tageskopf „🌦️ 24°/15° · ☔ 80 % · Neapel“ (Regen erst ab 30 %), bei Tagen ohne Kreuzfahrt-Tag darunter klein Text und Wind „(Open-Meteo)“;
  im Detail eines Kreuzfahrt-Tags Abschnitt „Wetter“ mit Text, Wind und „Quelle: Open-Meteo“.
- **Teil C, Packliste** (`Packing.swift`): neuer Reiter „Packliste“ nach „Kosten“. „12 von 30 gepackt“ mit Balken, Auswahl Alle / Noch offen / je
  Person (seine und die für alle), Gruppen nach Kategorie, Haken (mit Person und „✓ wer“). Abhaken dürfen alle, auch Betrachter und im
  Ansichtsmodus: Haken sofort, dann `PATCH /packing/:id {checked}`; offline in die Warteschlange (`cache/queue-packing.json`, letzter Stand je
  Eintrag gewinnt), beim nächsten Online-Laden der Reihe nach gesendet (404 → verworfen), Band „Offline · Stand … · noch nicht gesendet: 3“.
  Bearbeiter (nicht im Ansichtsmodus): löschen (wischen), hinzufügen (Text, Kategorie, für wen), „Vorlage hinzufügen …“, „✨ Vorschläge der KI“
  (Auswahl, „Angehakte hinzufügen“ über `/bulk`), „Haken zurücksetzen“ (Bestätigung). Liste im Cache `packing-<id>.json`.
- **Teil D:** Einstellungen → KI und Dokumente (Admin): Abschnitt „Verbrauch und Kosten“ wie `AiUsage` (dieser/letzter Monat, je Anbieter/Modell
  Anfragen, Tokens, Websuchen, Kosten bzw. „Preis fehlt“; Hinweis auf fehlende Preise; Preise ChatGPT/Gemini rein/raus; Monatsbudget →
  `PUT /ai/usage/settings`). Eine Mitteilung mit `url` `/settings…` öffnet die Einstellungen, `/settings/ki` direkt „KI und Dokumente“.
  Live-Flugstatus: Admin-Texte jetzt „API-Einheiten“ (Standard 380, Erklärung wie Web), Live-Zeile mit „(AeroDataBox)“, im Detail
  „Flugdaten: AeroDataBox“.
- **Tests** (`ReisebuchTests/ShipPackingTests.swift`, neu, 7; `LiveTests`/`SettingsLogicTests` angepasst): Schiff-Rechnung (Puffer, Tender,
  Zeitbedarf, 500 m, sofort, vorbei, Mitteilungszeit vorbei, 20-min-Abstand), Auswahl (nur heute, nur bis Alle an Bord, Abfahrt − 30 min,
  Ortsdienst-Fenster, Texte), Wetterzeile (Regen ab 30 %), Packliste (Gruppen, Filter, Fortschritt, Warteschlange: letzter Stand, Überlagerung,
  Reihenfolge, 404 verwerfen, offline anhalten), KI-Verbrauch („Preis fehlt“, Kopf, Body), URL `/settings/ki`. **76/76 grün.** Gegenprobe:
  Tender-Zuschlag weg und 404 hält die Warteschlange an → 2 Tests rot, danach zurückgestellt.

## Entscheidungen / Abweichungen
- „Zurück zum Schiff“ wirkt nur, wenn auch die Losgeh-Erinnerung an ist (sie liefert Verkehrsmittel, Vorlauf und die Erlaubnisse); der Schalter
  steht deshalb unter ihr.
- Der Zeitbedarf gilt für Puffer + Tender (nicht für die Fahrzeit), wie bei den Vorläufen der Losgeh-Ziele.
- Ist die normale Mitteilungszeit schon vorbei, das Losgehen aber nicht, kommt die normale Mitteilung sofort (statt gar keiner).
- Zugestellte Sofort-Warnungen bleiben stehen; geplante `schiff-*` werden bei jeder Rechnung ersetzt.
- Wetter-Detail bei normalen Tagen als kleine Zeile unter dem Tageskopf (es gibt dort keine eigene Tagesansicht).

## Build-Ergebnis
Grün für App, Widget, Erweiterung und Tests (Debug Simulator, Release-Archiv), keine Compiler-Warnungen, auch nicht im Archiv-Log.
Verbleibend nur `appintentsmetadataprocessor … No AppIntents.framework dependency found` (Build-Werkzeug).
**Keine Prüfung im Simulator** (Philips Entscheidung), nur Build und Unit-Tests. Nicht geprüft: Ortsdienst im Hintergrund, echte Fahrzeiten,
Darstellung von Packliste, Wetter und KI-Verbrauch.

## IPA
- `ios/Installation/0.11.0-b11/Reisebuch-0.11.0-b11.ipa`, 1 671 968 Bytes, App, Widget und Erweiterung je 0.11.0 (11).
- SHA256: `0fe12a64b0ddac82262338187c78146e9b4082c54cec7303747a4a57cb5d7bf8`
- Profile unverändert: App 22d2bb98… (`aps-environment` = `production`), Widget a8497ea0…, Erweiterung c018dd7d…, alle 2 Geräte, gültig
  bis 01.11.2027. `project.pbxproj` nach Archiv und Export unverändert.
- Im Ordner 0.9.0-b9, 0.10.0-b10, 0.11.0-b11; 0.8.0-b8 entfernt.

## Geänderte Dateien
- `ios/Reisebuch/Reisebuch.xcodeproj/project.pbxproj` (nur Version 0.11.0 / 11, 10 Vorkommen je Schlüssel)
- `ios/Reisebuch/Reisebuch/`: neu `ShipReminders.swift`, `Weather.swift`, `Packing.swift`; geändert `Info.plist`, `AppSession.swift`,
  `ResponseCache.swift`, `TripTimelineView.swift`, `DetailViews.swift`, `SettingsLogic.swift`, `SettingsView.swift`, `AILogic.swift`,
  `AISettingsView.swift`, `FlightLive.swift`, `Push.swift`, `ReisebuchApp.swift`, `TripListView.swift`
- `ios/Reisebuch/ReisebuchTests/ShipPackingTests.swift` (neu), `LiveTests.swift`, `SettingsLogicTests.swift`
- `ios/Installation/`, `ios/STAND.md`, `ios/CLAUDE.md`, Auftrag verschoben

## Commits (Hashes)
- 950e589 iOS 0.11.0: Zurück zum Schiff, Wetter, Packliste, KI-Verbrauch
- folgende: STAND 0.11.0, IPA 0.11.0

## Offene Fragen an den Architekten
- Keine zwingenden. Zur Kenntnis: die Entscheidungen oben.

## Was Philip auf dem iPhone testen soll
Vorher: IPA 0.11.0-b11 installieren, Server 0.17.0.
1. **Packliste mit zwei Personen:** Reiter „Packliste“ → „Vorlage hinzufügen …“ → z. B. Basis. Einen Eintrag „für“ eine Person anlegen. Filter
   auf diese Person: ihre und die für alle. Abhaken als Bearbeiter und als Betrachter (zweites Konto), „✓ Name“ erscheint.
2. **Offline abhaken:** VPN aus, drei Haken setzen → Band „noch nicht gesendet: 3“. VPN an, Liste nach unten ziehen → Band weg, Haken in der
   Web-App sichtbar.
3. **KI-Vorschläge:** „✨ Vorschläge der KI“ → einige abwählen → „Angehakte hinzufügen“.
4. **Wetter:** Reise in den nächsten 16 Tagen: unter den Tagesköpfen „☀️ 24°/15° · Ort“, Regen ab 30 %.
5. **Zurück zum Schiff:** Testreise mit Kreuzfahrt-Tag heute, Hafen etwa 10 km entfernt, „Alle an Bord“ in 2 h. Losgeh-Erinnerung an, „Zurück zum
   Schiff“ an, „Auch bei geschlossener App“ → „Immer erlauben“. Im Ablauf beim Hafentag „Zurück zum Schiff: los um …“. App schließen, später
   unterwegs: Mitteilung „⚓ Zurück zum Schiff: in … min los.“; ist es schon zu spät: „⚠️ Jetzt los zum Schiff“.
6. **KI-Verbrauch** (Admin): Einstellungen → KI und Dokumente → „Verbrauch und Kosten“; Budget eintragen, „Speichern“.
7. **Live-Flugstatus** (Admin): Texte „API-Einheiten“; Live-Zeile endet auf „(AeroDataBox)“.
