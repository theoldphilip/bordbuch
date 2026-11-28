# AUFTRAG-0.11.0.md: Zurück zum Schiff, Wetter, Packliste, KI-Verbrauch (iOS-Auftrag 11)

Version **0.11.0, Build 11** (Regel 2: App, Widget, Teilen-Erweiterung gleich, 10 Vorkommen je Schlüssel). Philip hat 0.10.0 installiert und
bestellt: „Zurück zum Schiff“, Wetter, Packliste, KI-Kosten. Server **0.17.0** (Architekt) bringt Packliste, Wetter und KI-Verbrauch
(`<repo>/docs/API.md` Abschnitte „Packliste“, „Wetter“, „KI-Verbrauch“). Vorbild Web: `<repo>/web/src/components/PackingTab.tsx`,
`web/src/pages/Trip.tsx` (`DayWeatherLabel`), `web/src/pages/settings/Ai.tsx` (`AiUsage`).

**Keine Prüfung im Simulator** (Philips Entscheidung): nur Build und Unit-Tests, Philip prüft auf dem iPhone.

## Teil 0: Vorher
Trennungsprüfung, `git pull --rebase origin main`, `git config user.email` = noreply.
**Eine neue Erlaubnis** (keine Capability): `Info.plist` der App `NSLocationAlwaysAndWhenInUseUsageDescription` = „Damit Reisebuch dich am
Hafentag auch bei geschlossener App rechtzeitig zum Schiff zurückruft. Dein Standort verlässt das iPhone nicht.“ Background Modes bleiben wie
sie sind (nur Background fetch); der Dienst für wesentliche Ortswechsel braucht keinen weiteren Modus.

## Teil A: Zurück zum Schiff (nur App, Standort bleibt auf dem iPhone)
Ziel: An Hafentagen rechtzeitig warnen, wenn Entfernung und Fahrzeit zum Schiff knapp werden.
„⚓ Zurück zum Schiff: in 15 min los. 35 min Fahrt (Auto), Alle an Bord 17:30.“
- Gilt für Kreuzfahrt-Tage `port` (und `embarkation`, falls man vorher in der Stadt ist) mit `allAboard` (sonst `departure` minus 30 min, wie
  der Server). Ziel ist der Hafen (Ortssuche wie 0.5.0, bevorzugt „Cruise Terminal <portName>“), Tender-Tage (`tender: true`): zusätzlich
  30 min Vorlauf, im Text „Tender“.
- **Rechnung** (reine Funktion `SchiffRechnung`, testbar, wie `LosgehRechnung` aus 0.10.0): Losgehen = Alle an Bord − Puffer (Standard 30 min,
  Einstellung 15/30/45/60) − Tender-Zuschlag − Fahrzeit (`MKDirections`, Verkehrsmittel aus der Losgeh-Einstellung, bei ÖV ohne Ergebnis Auto)
  − persönlicher Zeitbedarf (wie bei den Losgeh-Zielen). Mitteilung = Losgehen − Vorlauf (Losgeh-Einstellung). Näher als 500 m am Hafen: nichts.
- **Wann rechnen:** wie Losgeh (Start, Vordergrund, nach Laden, Hintergrundaktualisierung) **und zusätzlich**, nur an Hafentagen zwischen Ankunft
  und Alle an Bord: Dienst für **wesentliche Ortswechsel** (`startMonitoringSignificantLocationChanges`), wenn Philip „Immer“ erlaubt hat. Er weckt
  die App bei Ortswechseln (ca. 500 m), dann neu rechnen und die Mitteilung neu planen. Nach Alle an Bord bzw. am Ende des Tages beenden.
- **Zweite Mitteilung**, wenn es eng wird: Ist beim Neuberechnen das Losgehen schon vorbei und Alle an Bord noch nicht, sofort: „⚠️ Jetzt los zum
  Schiff: 35 min Fahrt, Alle an Bord 17:30.“ (höchstens einmal je 20 min).
- **Einstellungen → Erinnerungen:** Schalter „Zurück zum Schiff“ (Standard an, sobald „Losgeh-Erinnerung“ an ist), Puffer, und ein Knopf
  „Auch bei geschlossener App (Standort „Immer“)“, der die Erlaubnis „Immer“ anfragt; ohne sie gilt nur die Rechnung beim Öffnen und im Hintergrund.
  Satz: „Ohne „Immer“ rechnet die App nur, wenn sie offen war oder im Hintergrund aktualisiert wurde.“
- Im Ablauf beim Hafentag (heute) eine Zeile „Zurück zum Schiff: los um 16:40 (35 min Fahrt)“, wenn bekannt.
- Kennungen `schiff-<tag-id>`; Abmelden/Ausschalten entfernt sie und beendet den Ortsdienst.

## Teil B: Wetter
- Beim Laden einer Reise `GET /trips/:id/weather` (Cache `weather-<id>.json`, offline lesbar). Im Ablauf neben dem Tageskopf: Symbol, Höchst-/
  Tiefsttemperatur, ab 30 % Regen „☔ 80 %“, Ort (wie `DayWeatherLabel`). Detail eines Tags: Text, Wind. Quelle „Open-Meteo“ klein im Detail.

## Teil C: Packliste
- Neuer Reiter **„Packliste“** (nach „Kosten“) wie `PackingTab.tsx`: Fortschritt „12 von 30 gepackt“, Filter Alle / Noch offen / je Person,
  Gruppen nach Kategorie, Haken, bei Bearbeitern Löschen (wischen) und Hinzufügen (Text, Kategorie, für wen), „Vorlage hinzufügen“, „✨ Vorschläge
  der KI“ (Auswahl, „Angehakte hinzufügen“ über `/bulk`), „Haken zurücksetzen“.
- **Abhaken dürfen alle** (auch Betrachter, auch im Ansichtsmodus). Haken sofort zeigen, dann `PATCH /packing/:id {checked}`.
- **Offline:** Haken offline setzen erlaubt. In einer Warteschlange (Application Support, `packing-queue.json`) merken und beim nächsten Online-Laden
  der Reihe nach senden (letzter Stand je Eintrag gewinnt; 404 = Eintrag gelöscht, verwerfen). Band „Offline · noch nicht gesendet: 3“. Anlegen,
  Ändern und Löschen nur online (wie Bearbeiten in 0.6.0).
- Liste im Cache (`packing-<id>.json`) wie die übrigen Reisedaten.

## Teil D: KI-Verbrauch (Admin) und Kleinigkeiten
- Unter **Einstellungen → KI und Dokumente** ein Bereich „Verbrauch und Kosten“ wie `AiUsage` in `Ai.tsx`: dieser und letzter Monat, je
  Anbieter/Modell Anfragen, Tokens, Websuchen, geschätzte Kosten; Hinweis bei fehlenden Preisen; Felder für ChatGPT- und Gemini-Preise ($ je Mio.
  Tokens rein/raus), Monatsbudget → `PUT /ai/usage/settings`. Mitteilung „💸 KI-Budget …“ öffnet diesen Bereich (`url` `/settings/ki`: eine
  `url`, die mit `/settings` beginnt, öffnet die Einstellungen).
- **Live-Flugstatus** (aus 0.10.0): im Admin-Bereich „API-Einheiten“ statt „Abfragen“ (Server zählt seit 0.16.1 Einheiten, 2 je Abfrage, Standard
  380); an der Live-Zeile und im Detail die Quelle „(AeroDataBox)“ (Bedingung des Anbieters). Texte wie Web `FlightStatus.tsx` und `liveLine`.

## Teil E: Prüfen
- Build grün für alle Targets, keine Warnungen (auch Archiv-Log).
- Unit-Tests: `SchiffRechnung` (Puffer, Tender, Zeitbedarf, „näher als 500 m“, „schon vorbei“ → sofort-Mitteilung, Abstand 20 min), Auswahl der
  Hafentage (nur heute, nur bis Alle an Bord), Wetterzeile (Regen erst ab 30 %), Packliste: Gruppierung, Filter, Warteschlange (letzter Stand gewinnt,
  404 verwerfen, Reihenfolge), Kosten-Anzeige (Preis fehlt), URL `/settings/ki`. Gegenprobe.
- **IPA ist freigegeben** nach `ios/Installation/0.11.0-b11/`, letzte drei behalten, Profile wie bisher.
- `STAND.md` mit „Was Philip testen soll“ (Packliste mit zwei Personen, offline abhaken und später senden, Wetter bei einer Reise in den nächsten
  16 Tagen, Zurück zum Schiff mit einem Test-Hafentag heute: Hafen 10 km entfernt, Alle an Bord in 2 h; „Immer“ erlauben und App schließen),
  „Neu in 0.11.0“ in `ios/CLAUDE.md`, Auftrag nach `ios/Auftraege/`, committen, pull, push.
