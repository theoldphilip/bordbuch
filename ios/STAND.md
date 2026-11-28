# STAND (iOS), 28.11.2026

Auftrag: `ios/AUFTRAG-0.10.0.md` (0.10.0, Build 10), erledigt und nach `ios/Auftraege/` verschoben. Rückgabe zu 0.9.0 steht in der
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

## Was ich getan habe
- **Teil A, Live-Flugstatus** (`FlightLive.swift`): Beim Öffnen einer Reise mit Flügen `GET /trips/:id/flight-status` (erst aus dem Cache
  `cache/flight-status-<id>.json`, dann alle 2 min neu, solange die Reise offen ist); auch beim Vorladen und in der Hintergrund-
  Aktualisierung. Im Ablauf bei nicht vergangenen Flügen mit `checkedAt` die Zeile wie `liveLine` („Live: +45 min, Abflug 10:25 · Stand
  07:42“, planmäßig, annulliert, umgeleitet, gestartet, gelandet 11:20), rot bei Annullierung oder ab 15 min. Im Detail des Flugs Abschnitt
  „Live-Flugstatus“ (Status, Abflug/Ankunft geplant und neu, Terminal, Schalter, Gate, Kofferband, Ankunftsterminal, Stand; nur `error` →
  Text grau). **Widget:** Der Widget-Stand bekommt ein optionales Feld `live` (älterer Stand bleibt lesbar); der nächste Termin zeigt bei einem
  Flug „+45 min“ bzw. „annulliert“ rot (klein/mittel) bzw. „· +45 min“ (Sperrbildschirm rechteckig), aus dem Cache. Mitteilungen `live:`/`info:`
  öffnen wie bisher über `url`.
- **Teil B, Einstellungen:** Erinnerungen → „Online-Check-in ist offen“ (`checkin`), „Live-Flugstatus: Verspätung, Annullierung“
  (`flightStatus`), „Sperrbildschirm am Reisetag“ (`lockScreen`) mit den Sätzen der Web-App; sind Live-Aktivitäten in iOS aus, Hinweis mit „In
  iOS-Einstellungen öffnen“. Neuer Bereich **„Live-Flugstatus“** (nur Admin, wie `FlightStatus.tsx`): Stand (eingerichtet, endet auf …, Abfragen
  diesen Monat von höchstens …), `SecureField` RapidAPI-Schlüssel, „Prüfen und speichern“ (400 → Grund), „Schlüssel entfernen“ (nur Quelle
  `settings`, Bestätigung), Monatsgrenze. Schlüssel wird nie gespeichert. Flug-Formular: Feld **„Online-Check-in ab (Stunden vor Abflug)“** →
  `details.checkinHours` (leer entfernt den Schlüssel).
- **Teil C, Losgeh-Erinnerung** (`LosgehReminders.swift`): Erinnerungen → „Losgehen (auf diesem iPhone)“: Schalter (Standard aus, fragt
  Mitteilungen und Standort „Beim Verwenden“), Auto/ÖV/zu Fuß, Mitteilung 5/10/15/20 min vor dem Losgehen, „Am Flughafen sein“ 1/1,5/2/3 h.
  `LosgehAuswahl` (rein): Ziele der nächsten 12 h – Flug (Abflughafen wie 0.5.0, Abflug minus Einstellung), Zug (Bahnhof, minus 10 min),
  Einschiffung (Hafen; Ankunft des Tages, sonst „Alle an Bord“ minus 60 min), Ausflug/Aktivität (`meetingPoint`, sonst `location`, minus 15 min),
  Mietwagen (`location`, Beginn). Persönlicher Zeitbedarf auf die Vorläufe (wie `personalLead`). Fahrzeit `MKDirections.calculateETA` vom
  Standort (Vordergrund: frisch bestimmt, höchstens 10 s; Hintergrund: letzter bekannter), bei ÖV ohne Ergebnis Auto mit Hinweis im Text.
  Näher als 1 km oder Mitteilungszeit vorbei: keine Mitteilung. Mitteilung zur Uhrzeit, Kennung `los-<id>`/`los-day-<id>`, Text z. B.
  „🚶 In 10 min los: Flughafen Zürich, 32 min mit dem Auto.“ / „LX 1726 um 09:40, am Flughafen sein bis 07:40.“, `url` öffnet die Reise. Neu
  berechnet beim Start, beim Wechsel in den Vordergrund, nach jedem Laden und in der Hintergrund-Aktualisierung. Liste „Geplant“ mit Ziel, Ort,
  Fahrzeit, „los um …“, „Mitteilung um …“ bzw. Hinweis („Standort unbekannt“, „Ort nicht gefunden“, „näher als 1 km“, „schon vorbei“).
  Abmelden und Ausschalten entfernen alle `los-*`.
- **Teil E, Sperrbildschirm** (`ReisebuchActivityAttributes.swift` in App und Widget, `ReisebuchWidget/ReisebuchLiveActivity.swift`,
  `LiveActivities.swift`): `Info.plist` `NSSupportsLiveActivities` und `…FrequentUpdates` = YES. Typ `ReisebuchActivityAttributes` mit `tripId`,
  `tripTitle`, `ContentState` = `LockState` (Felder unverändert). Anzeige: Reisename klein, Symbol und Titel groß, `place` fett, rechts
  `targetLabel time` und Countdown (`Text(timerInterval:)`), `live` (rot bei `alert`), „Danach: next“; veraltet: grau und „Stand unklar“.
  Dynamic Island: kompakt Symbol + Countdown, minimal Symbol, erweitert kurz. Antippen → `reisebuch://trip/<tripId>`.
  Push-to-start: beim Start (angemeldet, Push an) und beim Einschalten von Push `pushToStartTokenUpdates` → `POST /live-activity/tokens`
  (`kind: start`, `replaces`); für jede Aktivität (auch vom Server gestartete) `pushTokenUpdates` → `kind: update, tripId`. In der Reise oben ein
  Knopf (Schloss-Symbol) mit „Auf den Sperrbildschirm“, wenn `GET /trips/:id/live-activity` einen `state` liefert (startet mit `pushType: .token`,
  beendet vorher jede andere Reisebuch-Aktivität), bzw. „Vom Sperrbildschirm nehmen“ (beendet, `DELETE` des Tokens). Abmelden: alle gemerkten
  Tokens `DELETE`, laufende Aktivitäten beenden.
- **Tests** (`ReisebuchTests/LiveTests.swift`, neu, 10): alle Zustände der Live-Zeile und „rot ab 15 min“, Widget-Kurztext, Lesen von
  `/flight-status` mit fehlenden Feldern und nur `error`; Losgeh-Ziele je Art, „Am Flughafen sein“, Zeitbedarf (inkl. Aufrunden), 12-h-Fenster,
  Einschiffung mit Ankunft und ohne (Zeitzone Lissabon), Rechnung (planen, näher als 1 km, vorbei), Texte, Kennungen; `LockState` aus einem
  Push-Beispiel und aus `GET …/live-activity` mit `null`-Feldern; Token als Hex und Token-Bodies; `checkinHours` (leer entfernt, andere
  `details` bleiben, Zahl bleibt Zahl); Bodies für `/flight-status/config`. **69/69 grün.** Gegenprobe: „näher als 1 km“ entfernt und rot erst
  über 15 min → 2 Tests rot, danach zurückgestellt.

## Entscheidungen / Abweichungen
- „Dort sein“-Text je Art: „am Flughafen sein“, „am Bahnhof sein“, „am Hafen sein“, „am Treffpunkt sein“, „bei der Abholung sein“. Bei Flug/Zug
  steht in der Mitteilung die Flug-/Zugnummer, sonst der Titel.
- Einschiffung mit `arrival`: „dort sein“ = Ankunft ohne Zeitbedarf (feste Uhrzeit, kein Vorlauf); ohne `arrival` „Alle an Bord“ minus 60 min mit
  Zeitbedarf. Mietwagen: Vorlauf 0 min, mit Zeitbedarf nur die Zusatzminuten (wie `personalLead(0)` der Web-App).
- Losgeh-Ziele nur für Einträge mit Uhrzeit (nur Datum → kein Ziel).
- Zeitbedarf für die Hintergrund-Aktualisierung: der zuletzt geladene Wert aus `/me/settings` (in `UserDefaults`).
- Widget zeigt auch „annulliert“ (nicht nur Verspätung).
- Der Sperrbildschirm-Knopf ist ein Schloss-Symbol in der Leiste (Menü mit „Auf den Sperrbildschirm“/„Vom Sperrbildschirm nehmen“), sichtbar nur,
  wenn der Server einen Inhalt liefert oder eine Aktivität läuft. Auch für Betrachter (es ist das eigene iPhone).

## Build-Ergebnis
Grün für App, Widget, Erweiterung und Tests (Debug Simulator, Release-Archiv), keine Compiler-Warnungen, auch nicht im Archiv-Log.
Verbleibend nur `appintentsmetadataprocessor … No AppIntents.framework dependency found` (Build-Werkzeug).
**Keine Prüfung im Simulator** (Philips Entscheidung), nur Build und Unit-Tests. Nicht geprüft sind damit u. a.: Darstellung der
Live-Aktivität und Dynamic Island, Push-to-start und Updates über APNs, echte Fahrzeiten und Standort, die neuen Einstellungen.

## IPA
- `ios/Installation/0.10.0-b10/Reisebuch-0.10.0-b10.ipa`, 1 536 938 Bytes, App, Widget und Erweiterung je 0.10.0 (10);
  `NSSupportsLiveActivities` = true in der App geprüft.
- SHA256: `06e2c4c79de5981fd560a3cb0c7c56db00f8b751fe3ce7c8325a35f923bffcc6`
- Profile unverändert: App 22d2bb98… (`aps-environment` = `production`), Widget a8497ea0…, Erweiterung c018dd7d…, alle 2 Geräte, gültig
  bis 01.11.2027, App Group nur `group.de.theoldphilip.Reisebuch`. `project.pbxproj` nach Archiv und Export unverändert.
- Im Ordner 0.8.0-b8, 0.9.0-b9, 0.10.0-b10; 0.7.0-b7 entfernt.

## Geänderte Dateien
- `ios/Reisebuch/Reisebuch.xcodeproj/project.pbxproj` (Version 0.10.0 / 10, 10 Vorkommen je Schlüssel; `ReisebuchActivityAttributes.swift`
  zusätzlich im Widget-Target, wie `WidgetStand.swift`)
- `ios/Reisebuch/Reisebuch/`: neu `FlightLive.swift`, `LosgehReminders.swift`, `LiveActivities.swift`, `ReisebuchActivityAttributes.swift`;
  geändert `Info.plist`, `AppSession.swift`, `ResponseCache.swift`, `WidgetFeed.swift`, `WidgetStand.swift`, `TripTimelineView.swift`,
  `DetailViews.swift`, `SettingsView.swift`, `SettingsLogic.swift`, `EditLogic.swift`, `Push.swift`, `ReisebuchApp.swift`
- `ios/Reisebuch/ReisebuchWidget/`: neu `ReisebuchLiveActivity.swift`; geändert `ReisebuchWidget.swift`, `ReisebuchWidgetBundle.swift`
- `ios/Reisebuch/ReisebuchTests/LiveTests.swift` (neu)
- `ios/Installation/`, `ios/STAND.md`, `ios/CLAUDE.md`, Auftrag verschoben

## Commits (Hashes)
- b64a47d iOS 0.10.0: Live-Flugstatus, Check-in, Losgeh-Erinnerung, Sperrbildschirm
- folgende: STAND 0.10.0, IPA 0.10.0

## Offene Fragen an den Architekten
- Keine zwingenden. Zur Kenntnis: die Entscheidungen oben, besonders Einschiffung ohne Zeitbedarf auf die Ankunft.

## Was Philip auf dem iPhone testen soll
Vorher: IPA 0.10.0-b10 installieren, Server 0.16.0.
1. **Live-Flugstatus:** Als Admin Einstellungen → „Live-Flugstatus“ → RapidAPI-Schlüssel → „Prüfen und speichern“ (Feld danach leer, Stand
   „endet auf …“). Bei einem Flug in den nächsten 24 h erscheint im Ablauf „Live: … · Stand …“, im Detail der Abschnitt „Live-Flugstatus“. Bei
   Verspätung ab 15 min ist die Zeile rot, das Widget zeigt „+… min“.
2. **Check-in:** Einstellungen → Erinnerungen → „Online-Check-in ist offen“ an. Im Flug-Formular „Online-Check-in ab“ z. B. 30 eintragen.
3. **Losgeh-Erinnerung:** Testeintrag „Aktivität“ heute in 2 h an einem Ort etwa 10 km entfernt (Ort eintragen). Einstellungen → Erinnerungen →
   „Losgeh-Erinnerung“ an (Standort erlauben), „Auto“, 10 min. Unter „Geplant“: Ziel, Fahrzeit, „los um …“, „Mitteilung um …“. Zur Mitteilungszeit
   kommt „🚶 In 10 min los: …“; Antippen öffnet die Reise. Am Ziel selbst (näher als 1 km) steht „näher als 1 km“.
4. **Sperrbildschirm:** Testeintrag „Flug“ heute in 2 h mit Gate. In der Reise oben das Schloss-Symbol → „Auf den Sperrbildschirm“ → iPhone
   sperren: Titel, Gate fett, Countdown bis Abflug, Dynamic Island mit Symbol und Countdown. Gate im Eintrag ändern → die Anzeige folgt innerhalb von
   etwa 1 min. Antippen öffnet die Reise. „Vom Sperrbildschirm nehmen“ beendet sie.
5. **Ohne Knopf:** Bei einem Termin in etwa 3 h startet der Server die Anzeige von selbst (Push an, „Sperrbildschirm am Reisetag“ an).
6. Abmelden → Sperrbildschirm-Anzeige verschwindet, keine Losgeh-Mitteilungen mehr.
