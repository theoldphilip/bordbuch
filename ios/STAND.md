# STAND (iOS), 16.12.2026

Aufträge: `ios/AUFTRAG-0.12.0.md` (0.12.0, Build 13) und `ios/AUFTRAG-0.13.0.md` (0.13.0, Build 14), beide erledigt und nach
`ios/Auftraege/` verschoben. 0.13.0 braucht Server 0.19.0. Rückgabe zu 0.12.0 im Einzelnen steht in der Git-Historie dieser Datei
(Commit `47ed8e4`).

## Trennungsprüfung (Ausgabe der Befehle, gekürzt)
```
git rev-parse --show-toplevel  -> /Users/philippleissner/Projekte/bordbuch
git remote get-url origin      -> https://github.com/theoldphilip/bordbuch.git
pwd                            -> /Users/philippleissner/Projekte/bordbuch/ios
ls <repo>                      -> server/ web/ docs/ ios/ …
git ls-files | grep -ci gym    -> 0
```
Ergebnis: bestanden. `git config user.email` → `noreply@anthropic.com`.

## Was ich getan habe

### 0.12.0 Reisen archivieren (kurz)
`Archive.swift` (`TripArchive`), Liste mit Bereich „Archiv (n)“ und Hinweis „seit über einem Monat vorbei“, Wischen „Archivieren“/„Zurückholen“,
Menü „…“ der Reise. Offline, Widget und Erinnerungen nur für laufende/kommende, nicht archivierte Reisen; Dateien archivierter Reisen werden
nicht gespeichert und beim Archivieren gelöscht. IPA 0.12.0-b13 liegt im Ordner.

### 0.13.0
- Version 0.13.0 / Build 14 in allen 10 Vorkommen je Schlüssel.
- **A Dokumente offline** (`OfflineDocs.swift`): Dokumente laufender und kommender, nicht archivierter Reisen nach Application Support/`docs/<id>`,
  Liste `docs.json` (ID, Reise, Dateiname, Größe, MIME). Abgleich nach jedem Vorladen (`prefetchTimelines`, also auch in der
  Hintergrundaktualisierung): neue oder in der Größe geänderte laden, nicht mehr gebrauchte löschen. Geladen wird nur, wenn die Verbindung nicht
  teuer ist (`NWPath.isExpensive` = Mobilfunk oder Hotspot), außer „Dokumente auch über Mobilfunk laden“ ist an (Standard aus). Archivieren und
  Abmelden löschen sie. In „Dokumente“ je Datei „offline verfügbar“ bzw. „wird geladen“; Öffnen nimmt die lokale Kopie. Einstellungen → Dieses
  Gerät → „Offline-Dokumente“: Speicherbedarf, Mobilfunk-Schalter, „Jetzt alle laden“ (lädt auch über Mobilfunk), „Offline-Dokumente löschen“.
- **B Bordzeit** (`ShipClock` in `TripExtras.swift`): Feld „Bordzeit“ im Formular Reisetag (wie Ortszeit, ±30 min … ±3 h) → `shipOffset`. Ablauf und
  Detail des Hafentags: „Bordzeit 18:30 = Alle an Bord 17:30 Ortszeit“. Zurück zum Schiff und Erinnerung am Ort (Einschiffung) nennen beide Zeiten,
  gerechnet wird weiter in Ortszeit. Der Hinweis `ship_time` kommt wie alle Hinweise vom Server.
- **C Bereit für die Reise?** (`ReadinessSection`): aufklappbarer Kasten über dem Ablauf, solange die Reise nicht begonnen hat und nicht archiviert
  ist, mit dem lokalen Punkt „Dokumente noch nicht offline (n)“. Antippen springt laut `target` (Reiter, Interview, Reise prüfen). Mitteilung
  `ready:<id>` hat `url` `/trips/<id>` und öffnet die Reise auf dem bestehenden Weg. Schalter „Bereit für die Reise?“ unter Erinnerungen.
- **D Kosten-Interview** (`CostInterviewView`): Fragen einzeln wie Web, Währungs-Knöpfe, Status, Anzahlung, Fälligkeit, „Überspringen“, „In anderem
  Preis enthalten“ (alle bisherigen `details` plus `costIncluded: true`), „Speichern und weiter“, Zusammenfassung. Aus dem Menü „…“ (Bearbeiter),
  dem Bereit-Check und dem Reiter Kosten.
- **E Suche** in der Reiseliste (`.searchable`, ab 2 Zeichen, 300 ms verzögert, `GET /search`); Treffer öffnet die Reise, bei Eintrag das Detail,
  bei Dokument den Reiter Dokumente mit der Datei. Ohne Netz Suche in den gespeicherten Reisen mit denselben Feldern wie der Server.
  **Als Vorlage** (Name, erster Tag, Packliste) → `POST /trips/:id/copy`, danach öffnet sich die neue Reise. **Rückblick**: HTML vom Server in
  einer unsichtbaren `WKWebView`, `createPDF`, Teilen-Menü, Datei `Reisebuch-<Titel>.pdf`. **Statistik** eingeklappt unten in der Liste.
- **F Wallet**: `.pkpass` (Endung oder MIME) in „Dokumente“ und im Detail des zugehörigen Eintrags „Zu Wallet hinzufügen“
  (`PKAddPassesViewController`, aus der Offline-Kopie, wenn vorhanden). „+“ nahm schon jede Datei an. Teilen-Erweiterung: eigener Zweig für
  `com.apple.pkpass` (Endung `.pkpass` sicher), Aktivierungsregel jetzt als Prädikat (Dateien, Bilder, Text, ausdrücklich `com.apple.pkpass`,
  höchstens 10). **Notfall** (`EmergencyView`): Schiff, Kabine, Buchung, Nummern je Abschnitt mit Anrufen-Knopf, „KI-Wissen, bitte prüfen“,
  Buchungsnummern, Kartensperre 116 116. Antwort wird beim Vorladen gespeichert (`emergency-<id>.json`) und offline gezeigt.
  **Kurzbefehl „Notfall“** auf dem App-Symbol für die laufende Reise (`QuickActions.swift`, dynamischer `UIApplicationShortcutItem`, eigener
  Szenen-Delegate nur für den Kurzbefehl, keine Capability).
- Menü „…“ der Reise jetzt für alle Rollen: Notfall, Kosten-Interview (Bearbeiter), Rückblick (PDF), Als Vorlage, dann Bearbeiten-Punkte,
  Archivieren, Löschen.

## Build-Ergebnis
- Grün für alle Targets, keine Warnungen (auch im Archiv-Log; nur die bekannte Meldung `appintentsmetadataprocessor`).
- Unit-Tests **96/96** grün (neu `ExtrasTests.swift`, 13 Tests). Gegenprobe: Größenvergleich, Mitternacht der Bordzeit, `details` bei „enthalten“,
  `details` in der Offline-Suche und Präfix `emergency-` ausgebaut → 6 Tests rot, danach zurück und grün.

## IPA
- `ios/Installation/0.13.0-b14/Reisebuch-0.13.0-b14.ipa`, 1 885 190 Bytes, App, Widget und Erweiterung je 0.13.0 (14).
- SHA256: `b190ed9bd47e4e616cda473cae03d648eac1cca6aa5c12ec968a7c9abd3ee085`
- Profile wie 0.11.1: alle drei mit 3 Geräten, gültig bis 01.11.2027; App mit `aps-environment` = `production`, App Group nur
  `group.de.theoldphilip.Reisebuch`. `project.pbxproj` nach Archiv und Export bis auf die Version unverändert.
- Im Ordner 0.11.1-b12, 0.12.0-b13, 0.13.0-b14; 0.11.0-b11 entfernt.

## Geänderte Dateien (0.13.0)
- neu: `Reisebuch/OfflineDocs.swift`, `TripExtras.swift`, `TripExtrasViews.swift`, `QuickActions.swift`, `ReisebuchTests/ExtrasTests.swift`
- `AppSession.swift`, `Archive.swift`, `ResponseCache.swift`, `Models.swift`, `EditForms.swift`, `TripTimelineView.swift`, `TripListView.swift`,
  `TripTabs.swift`, `DetailViews.swift`, `DocumentsView.swift`, `DocumentLogic.swift`, `SettingsView.swift`, `SettingsLogic.swift`,
  `ShipReminders.swift`, `PlaceReminders.swift`, `Push.swift`, `ReisebuchShare/ShareView.swift`, `ReisebuchShare/Info.plist`,
  `project.pbxproj` (Version), `ios/Installation/`, `ios/STAND.md`, `ios/CLAUDE.md`

## Commits (Hashes)
- 0.12.0: `47ed8e4` (Code, STAND), `12f7b7d` (IPA)
- 0.13.0: folgende: iOS 0.13.0 (14): …; IPA

## Offene Fragen an den Architekten
- Keine. Hinweis: Nicht auf echtem Gerät geprüft (keine Simulator-Prüfung laut Philip): Wallet-Dialog, PDF aus der `WKWebView`, Kurzbefehl auf dem
  App-Symbol und die neue Aktivierungsregel der Teilen-Erweiterung.

## Was Philip auf dem iPhone testen soll
1. **Archiv (0.12.0):** alte Reise archivieren (Hinweis „seit über einem Monat vorbei“ → „Ins Archiv“ oder Wischen), unten „Archiv (n)“,
   „Zurückholen“. Auf dem zweiten iPhone (anderes Konto) bleibt die Reise sichtbar.
2. **Offline-Dokumente:** mit WLAN eine kommende Reise öffnen, Reiter Dokumente: grünes Zeichen „offline verfügbar“. Einstellungen → Dieses Gerät →
   Offline-Dokumente zeigt den Speicherbedarf. Dann **Flugmodus**: Dokument öffnen (öffnet ohne Netz), Menü „…“ → „🆘 Notfall“ (zeigt den
   gespeicherten Stand mit „Offline“-Band).
3. **Bordzeit:** Reisetag bearbeiten, „Bordzeit“ z. B. „+1 h gegenüber Ortszeit“ → im Ablauf „Bordzeit 18:30 = Alle an Bord 17:30 Ortszeit“.
4. **Bereit-Kasten** über dem Ablauf einer kommenden Reise aufklappen, einen Punkt antippen (springt in Reiter/Interview).
5. **Kosten-Interview** (Menü „…“ oder Reiter Kosten) bis zum Ende durchgehen, einmal „In anderem Preis enthalten“.
6. **Suche** oben in der Reiseliste nach einer Buchungsnummer; Treffer antippen öffnet den Eintrag.
7. **Als Vorlage** (Menü „…“): neue Reise mit anderem Datum, öffnet sich danach.
8. **Rückblick (PDF)** (Menü „…“): Teilen-Menü erscheint, „In Dateien sichern“ oder Drucken.
9. **Statistik** unten in der Reiseliste aufklappen.
10. **Wallet:** Bordkarte (`.pkpass`) aus Mail über Teilen → Reisebuch hochladen, dann im Reiter Dokumente „Zu Wallet hinzufügen“.
11. **Kurzbefehl:** während einer laufenden Reise lange auf das App-Symbol drücken → „Notfall“. Dabei prüfen, dass Widget und Mitteilungen
    die Reise weiter öffnen (neuer Szenen-Delegate).
