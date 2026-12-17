# AUFTRAG-1.3.0.md: Eigene iPad-Version (iOS-Auftrag 17)

Version **1.3.0, Build 19** (Regel 2: App, Widget, Teilen-Erweiterung gleich, 10 Vorkommen je Schlüssel). Erst nach `AUFTRAG-1.2.0.md`
bearbeiten. Kein neuer Server nötig. Philip hat entschieden: Reisebuch bekommt eine **eigene iPad-Version** (eine App für iPhone und iPad, kein
zweites Projekt, keine Mac-Version).

**Keine Prüfung im Simulator** (Philips Entscheidung): nur Build und Unit-Tests. Philip prüft auf dem iPad.

## Voraussetzung (Philip, vor der IPA)
- Philip registriert das iPad im Developer-Portal (Devices → +, Plattform iOS). Ohne diesen Schritt läuft die IPA auf dem iPad nicht.
- **Vor dem Archivieren** im Terminal bei Philip nachfragen, ob das iPad eingetragen ist. Danach erzeugt `-allowProvisioningUpdates` die
  Ad-hoc-Profile mit 4 Geräten neu. Du registrierst selbst keine Geräte. Im `STAND.md` Geräteanzahl und Ablaufdatum der Profile nennen.

## Teil A: Ziel iPhone und iPad
- `TARGETED_DEVICE_FAMILY = "1,2"` für **App, Widget und Teilen-Erweiterung** (alle 10 Vorkommen; Philip hat dieser Änderung der Build-Einstellung
  zugestimmt, Signing, Team, Capabilities und Entitlements bleiben unverändert). Tests-Targets dürfen bleiben.
- iPad: alle vier Ausrichtungen (`UISupportedInterfaceOrientations~ipad`), Multitasking (Split View, Slide Over, Stage Manager) erlaubt, also
  **kein** `UIRequiresFullScreen`. iPhone unverändert (Hochformat wie bisher).
- App-Symbol: dasselbe `AppIcon-1024.png` (Einzelgröße reicht).

## Teil B: Aufbau bei großer Breite
- Bei `horizontalSizeClass == .regular`: `NavigationSplitView`. Links die Reiseliste (mit Posteingang, Suche, Archiv), rechts der Ablauf der
  gewählten Reise mit ihren Reitern. Ohne Auswahl rechts ein leerer Zustand „Reise links wählen“. Beim Start die laufende, sonst die nächste
  Reise vorwählen.
- Einstellungen bei großer Breite ebenfalls zweispaltig (Liste links, Bereich rechts), wie die Web-App auf breitem Bildschirm.
- Detail eines Eintrags, Bearbeiten, Prüfdialog, Teilen: als Sheet (`.presentationSizing(.form)` bzw. Formblatt), nicht bildschirmfüllend.
- Bei `.compact` (iPhone, schmales Split-View-Fenster auf dem iPad) genau wie bisher. Die Entscheidung als reine Funktion (`LayoutLogic`), damit sie
  testbar ist.
- Lesbare Breite: Ablauf und Formulare höchstens etwa 700 pt breit, zentriert, wenn die rechte Spalte breiter ist.

## Teil C: Tastatur und Zeiger
- Tastaturkürzel (`.keyboardShortcut`, sichtbar beim Halten von ⌘): ⌘N Neue Reise, ⌘F Suche, ⌘R Neu laden, ⌘, Einstellungen, ⌘1 … ⌘5 Reiter der
  gewählten Reise. Escape schließt Sheets (Standard).
- Kontextmenüs (`.contextMenu`) an Reise in der Liste (Öffnen, Archivieren) und an Eintrag (Bearbeiten, Löschen), nur mit passender Rolle.
- Drag & Drop: PDFs/Bilder aus Dateien oder Mail auf die Reiseliste ziehen = wie „Automatisch zuordnen“ (`POST /mail/inbox?background=1`), auf eine
  geöffnete Reise ziehen = Upload in diese Reise mit `?background=1`. Höchstens 10 Dateien, Meldung wie in der Teilen-Erweiterung.

## Teil D: Was auf dem iPad anders ist
- **Anrufen:** iPads ohne Telefon können `tel:` nicht öffnen. Mit `UIApplication.shared.canOpenURL` prüfen; geht es nicht, statt „Anrufen“ die
  Nummer **kopieren** (mit kurzer Bestätigung).
- **Sperrbildschirm (Live-Aktivität):** nur anbieten, wenn `ActivityAuthorizationInfo().areActivitiesEnabled` gilt; sonst den Schalter in den
  Einstellungen ausblenden und kein Push-to-start-Token melden. Nichts erzwingen.
- **Erinnerungen am Ort, Losgehen, Zurück zum Schiff:** unverändert lassen (iPads ohne GPS orten ungenauer; das ist so in Ordnung). Im Text der
  Einstellungen auf dem iPad den Satz „Auf dem iPad ohne Mobilfunk ungenauer.“ ergänzen.
- **Widgets:** auf dem iPad zusätzlich die große Größe (`.systemLarge`) mit den nächsten Terminen (bis zu 6). Sperrbildschirm-Widgets wie iPhone.
- **Push:** das iPad meldet sein eigenes Gerät an, Name „iPad-App“ statt „iPhone-App“ (`deviceName` nach `UIDevice.current.userInterfaceIdiom`).
- Teilen-Erweiterung auf dem iPad als Formblatt, Inhalt wie iPhone.

## Teil E: Über Reisebuch
- „Über Reisebuch“ zeigt **App 1.3.0 (Build 19)** und Server-Version.

## Teil F: Prüfen
- Build grün für alle Targets, keine Warnungen (auch Archiv-Log). Zusätzlich ein Build für ein generisches iPad-Ziel
  (`-destination 'generic/platform=iOS'` deckt beides ab; im Log prüfen, dass `TARGETED_DEVICE_FAMILY` 1,2 ist).
- Unit-Tests: `LayoutLogic` (compact/regular, Vorwahl der Reise: laufend vor kommend vor keiner), Anrufen/Kopieren-Entscheidung, `deviceName` nach
  Gerätetyp, Auswahl der Termine für `.systemLarge` (höchstens 6), Drag-&-Drop-Ziel (Liste = Posteingang, Reise = Upload), Ablehnen ab 11 Dateien.
  Gegenprobe.
- **IPA ist freigegeben** nach Philips Bestätigung „iPad registriert“ (siehe oben) nach `ios/Installation/1.3.0-b19/`, letzte drei behalten.
- `STAND.md` mit „Was Philip testen soll“ (auf dem iPad: hoch und quer, Split View neben Mail, Liste/Ablauf zweispaltig, Einstellungen, Kürzel mit
  Tastatur falls vorhanden, PDF aus Mail auf die Liste ziehen, Nummer kopieren statt anrufen, Widget groß; auf dem iPhone: alles wie vorher),
  „Neu in 1.3.0“ in `ios/CLAUDE.md` (Hinweis iPad ergänzen, „Nur iPhone“ im Abschnitt „Worum es geht“ anpassen), Auftrag nach `ios/Auftraege/`,
  committen, pull, push.

## Nachtrag 17.12.2026 (Architekt)
Philip hat das iPad im Developer-Portal registriert. Die Rückfrage vor dem Archivieren entfällt: Profile mit `-allowProvisioningUpdates` neu
erzeugen lassen, im `STAND.md` Geräteanzahl (erwartet 4) und Ablaufdatum der Profile nennen. Steht das iPad nicht im Profil, nicht exportieren,
sondern melden.
