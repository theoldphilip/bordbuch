# STAND (iOS), 17.12.2026

Auftrag: `ios/AUFTRAG-1.3.0.md` (1.3.0, Build 19, eigene iPad-Version), erledigt und nach `ios/Auftraege/` verschoben. Rückgabe zu 1.2.0
steht in der Git-Historie dieser Datei (Commit `1d807cf`).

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
- Version 1.3.0 / Build 19 in allen 10 Vorkommen je Schlüssel.
- **Teil A:** `TARGETED_DEVICE_FAMILY = "1,2"` in allen 10 Vorkommen (App, Widget, Teilen-Erweiterung; die Tests-Targets gleich mit, damit alle gleich
  sind). iPad-Ausrichtungen standen schon auf allen vier, `UIRequiresFullScreen` gibt es nicht (Multitasking erlaubt). iPhone unverändert. App-Symbol
  ist schon eine universelle Einzelgröße. Signing, Team, Capabilities, Entitlements unverändert.
- **Teil B:** Neue Datei `iPad.swift` mit reiner Logik (`LayoutLogic`, `CallLogic`, `DropTarget`, `DeviceInfo`) und Bausteinen.
  - Reiseliste bei `.regular` als `NavigationSplitView`: links Liste mit Posteingang, Suche, Archiv; rechts der Ablauf mit Reitern, ohne Auswahl
    „Reise links wählen“. Beim Start Vorwahl laufend, sonst nächste kommende Reise (archivierte nicht). Bei `.compact` genau wie bisher.
  - Einstellungen bei `.regular` zweispaltig (Bereiche links, Seite rechts, „Konto“ vorgewählt); das Blatt dafür in Seitengröße (`.page`).
  - Eintragsdetail bei `.regular` als Formblatt mit „Fertig“; Bearbeiten, Prüfdialog, Kosten-Interview, Notfall, Reise prüfen, Formulare mit
    `.presentationSizing(.form)`.
  - Lesbare Breite: Inhalte der Reiter und Einstellungsseiten höchstens 700 pt, mittig (`contentMargins`, nur bei `.regular`).
- **Teil C:** Kürzel über `.commands` (Menüleiste und ⌘-Übersicht): ⌘N Neue Reise, ⌘, Einstellungen, ⌘F Suchen, ⌘R Neu laden, ⌘1 … ⌘5 Reiter
  der geöffneten Reise. Kontextmenüs: Reise (Öffnen, Archivieren bei vergangenen; im Archiv Öffnen, Zurückholen), Eintrag (Bearbeiten, Löschen mit
  Rückfrage; nur mit Bearbeiten-Recht, nicht im Ansichtsmodus). Drag & Drop: PDFs/Bilder auf die Liste = `POST /mail/inbox?background=1`, auf eine
  geöffnete Reise = Upload in diese Reise; höchstens 10 Dateien, Meldung als kurzer Hinweis, HEIC wird JPEG.
- **Teil D:** Telefonnummern über `PhoneLink`: mit Telefon Anruf, sonst Nummer kopieren mit „… kopiert“ (dafür `tel` in
  `LSApplicationQueriesSchemes` der Info.plist, sonst meldet `canOpenURL` immer nein). Sperrbildschirm: auf dem iPad Schalter und Knopf nur bei
  erlaubten Live-Aktivitäten; Push-to-start-Token wird generell nur bei erlaubten Live-Aktivitäten gemeldet. Ortserinnerungen unverändert, auf dem
  iPad mit dem Satz „Auf dem iPad ohne Mobilfunk ungenauer.“ in den drei Fußtexten. Widget auf dem iPad zusätzlich groß mit bis zu 6 Terminen
  (jeder öffnet seine Reise). Push-Gerätename „iPad-App“ bzw. „iPhone-App“. Teilen-Erweiterung auf dem iPad als Formblatt (540 × 620).
- **Teil E:** „Über Reisebuch“ zeigt App 1.3.0 (Build 19) und Server-Version (schon vorhanden).

## Build-Ergebnis
- Grün für alle Targets, keine Warnungen (auch im Archiv-Log; nur die bekannte Meldung `appintentsmetadataprocessor`). Das Archiv für
  `generic/platform=iOS` übersetzt mit `--target-device iphone --target-device ipad`; im IPA steht `UIDeviceFamily` 1, 2 bei App, Widget, Erweiterung.
- Unit-Tests **128/128** grün (8 neue in `ReisebuchTests/iPadTests.swift`). Gegenprobe: Vorwahl ohne laufende Reise, Reiter-Kürzel verschoben,
  immer anrufen, Sperrbildschirm auf dem iPad ohne Erlaubnis, großes Widget mit 7, Gerätename immer iPhone → 5 Tests rot, danach zurück und grün.
- Unterwegs: „unable to type-check“ beim langen `body` der Reiseliste, behoben durch Aufteilen in drei Funktionen.

## IPA
- `ios/Installation/1.3.0-b19/Reisebuch-1.3.0-b19.ipa`, 2 176 981 Bytes, App, Widget und Erweiterung je 1.3.0 (19).
- SHA256: `4e3e8840651d3ff0e6dfc73495b1eed6775781ee24f130de3eed4bed09e71530`
- Profile: alle drei mit **4 Geräten** (iPad enthalten), **gültig bis 01.11.2027**. App mit `aps-environment` = `production`, App Group nur
  `group.de.theoldphilip.Reisebuch`. `project.pbxproj` nach Archiv und Export nur mit Version und Gerätefamilie geändert.
- Im Ordner 1.1.0-b17, 1.2.0-b18, 1.3.0-b19; 1.0.0-b16 entfernt.

## Geänderte Dateien
- Neu: `iPad.swift`, `ReisebuchTests/iPadTests.swift`
- Geändert: `TripListView.swift`, `TripTimelineView.swift`, `SettingsView.swift`, `DetailViews.swift`, `TripExtrasViews.swift` (Telefon),
  `ReisebuchApp.swift` (Kürzel), `AppSession.swift` (Zähler), `Push.swift`, `APIClient.swift` (`registerAPNs` mit Gerätename), `LiveActivities.swift`,
  `WidgetStand.swift`, `ReisebuchWidget/ReisebuchWidget.swift`, `ReisebuchShare/ShareViewController.swift`, `Info.plist`, `project.pbxproj`,
  `ios/Installation/`, `ios/STAND.md`, `ios/CLAUDE.md`

## Commits (Hashes)
- folgende: iOS 1.3.0 (19): iPad-Version; IPA

## Offene Fragen an den Architekten
- Keine. Hinweis: Kopfzeilen „Losgehen (auf diesem iPhone)“ und „Am Ort (auf diesem iPhone)“ sagen auch auf dem iPad „iPhone“; nicht beauftragt,
  daher nicht geändert.

## Was Philip testen soll
Auf dem iPad:
1. Hoch und quer: links die Reisen, rechts der Ablauf; beim Start ist die laufende bzw. nächste Reise gewählt. Im Hochformat blendet sich die Liste
   über den Ablauf ein.
2. Split View neben Mail: schmal sieht es aus wie auf dem iPhone, breit zweispaltig.
3. Eintrag antippen: Formblatt mit „Fertig“. Lange drücken auf Eintrag (Bearbeiten, Löschen) und auf Reise (Öffnen, Archivieren).
4. Einstellungen: zweispaltig.
5. Mit Tastatur: ⌘ halten zeigt die Kürzel; ⌘N, ⌘F, ⌘R, ⌘, und ⌘1 … ⌘5 ausprobieren.
6. PDF aus Mail auf die Reiseliste ziehen → „Wird gelesen …“ → Mitteilung. PDF auf eine geöffnete Reise ziehen → landet in deren Dokumenten.
7. Telefonnummer in einem Eintrag oder im Notfall antippen: „… kopiert“ statt Anruf.
8. Widget groß auf den Home-Bildschirm: bis zu 6 Termine.
9. Einstellungen → Erinnerungen: Mitteilungen einschalten; unter Geräte erscheint „iPad-App“.

Auf dem iPhone: alles wie vorher (Liste, Ablauf, Einstellungen, Anrufen, Widget ohne „groß“). Einstellungen → „Über Reisebuch“: App 1.3.0 (Build 19).
