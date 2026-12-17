# STAND (iOS), 17.12.2026

Auftrag: `ios/AUFTRAG-1.3.1.md` (1.3.1, Build 20, Posteingang wird nie geladen), erledigt und nach `ios/Auftraege/` verschoben. Rückgabe zu 1.3.0
steht in der Git-Historie dieser Datei (Commit `cdef345`).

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
- Version 1.3.1 / Build 20 in allen 10 Vorkommen je Schlüssel.
- **Teil A:** Befund bestätigt: `MailInboxSection` lud in `.task(id:)` an einer `Group`, die bei leerem Posteingang nichts enthält; in der `List`
  wird sie dann nicht aufgebaut, `.task` lief nie. Jetzt lädt `TripListView` den Posteingang selbst (`@State inbox`, `loadInbox()`): beim ersten
  Erscheinen, beim Herunterziehen und ⌘R, bei der Mitteilung mit `url` "/", beim Wechsel in den Vordergrund (`scenePhase == .active`), beim
  Zurückkehren aus einer Reise und nach Zuordnen/Neue Reise/Löschen. Die Entscheidung steht als reine Funktion `InboxReload.reloads` in `Mail.swift`.
  `MailInboxSection` bekommt die Mails und einen Rückruf und zeigt nur an. Offline/Fehler: leer, kein Text. Die linke Spalte auf dem iPad nutzt
  dieselben `listRows`.
- **Gleiches Muster an weiteren Stellen gesucht** (alle `.task`/`.onAppear` im App- und Erweiterungs-Code durchgesehen):
  - `ReadinessSection` („Bereit für die Reise?“, `TripExtrasViews.swift`): `.task` an einer anfangs leeren `Group` im Ablauf. **Lud nie, behoben:**
    `TripTimelineView` lädt `readiness` (vor Beginn, nicht im Archiv, neu bei geänderter Reise), der Abschnitt zeigt nur an.
  - `MailAddressesSection` („Buchungsmails weiterleiten“ unter Konto, `Mail.swift`): `.task` an einer anfangs leeren `Group` in der `Form`. **Lud nie,
    behoben:** `AccountSettingsView` lädt über `MailAddressesSection.load`.
  - `AIUsageSection` (`AISettingsView.swift`): hatte schon eine leere Trägerzeile (`Color.clear … .task`), lädt; unverändert.
  - Alle übrigen Stellen hängen an `List`/`Form`/`NavigationStack` selbst oder an Ansichten, die von Anfang an etwas zeigen (meist `ProgressView`): unkritisch.
- **Teil B:** `DeviceInfo.deviceName(isPad:)` und daraus die drei Texte „Losgehen (auf diesem iPad)“, „Am Ort (auf diesem iPad)“, „Alle
  Offline-Dokumente auf diesem iPad löschen? …“; auf dem iPhone wie bisher.
- **Teil C:** „Über Reisebuch“ zeigt App 1.3.1 (Build 20) und Server-Version (aus der Bundle-Version, keine Änderung nötig).

## Build-Ergebnis
- Grün für alle Targets (sauberer Build und Archiv), keine Warnungen; nur die bekannte Meldung `appintentsmetadataprocessor`.
- Unit-Tests **130/130** grün (2 neue in `ReisebuchTests/InboxReloadTests.swift`). Gegenprobe: „Reise geöffnet“ lädt doch neu, Gerätename immer
  iPhone → beide Tests rot, danach zurück und grün.

## IPA
- `ios/Installation/1.3.1-b20/Reisebuch-1.3.1-b20.ipa`, 2 179 154 Bytes, App, Widget und Erweiterung je 1.3.1 (20), `UIDeviceFamily` 1, 2.
- SHA256: `bbfd6085e9abb8e8c5b41b3dddc079760e0451a52366d51fa2ba30481c261625`
- Profile: alle drei mit **4 Geräten**, **gültig bis 01.11.2027**. App mit `aps-environment` = `production`, App Group nur
  `group.de.theoldphilip.Reisebuch`. `project.pbxproj` nach Archiv und Export nur mit der Version geändert.
- Im Ordner 1.2.0-b18, 1.3.0-b19, 1.3.1-b20; 1.1.0-b17 entfernt.

## Geänderte Dateien
- Neu: `ReisebuchTests/InboxReloadTests.swift`
- Geändert: `Mail.swift`, `TripListView.swift`, `TripExtrasViews.swift`, `TripTimelineView.swift`, `SettingsView.swift`, `iPad.swift`,
  `project.pbxproj`, `ios/Installation/`, `ios/STAND.md`, `ios/CLAUDE.md`

## Commits (Hashes)
- folgende: iOS 1.3.1 (20): Posteingang lädt; IPA

## Offene Fragen an den Architekten
- Keine.

## Was Philip testen soll
Auf dem iPhone:
1. App öffnen: oben „📥 Posteingang (1)“ mit der Testmail „Buchungsbestätigung Hotel Seeblick“.
2. „+ Neue Reise“ an der Mail → Reise öffnet sich mit dem Prüfdialog; der Posteingang ist danach leer und verschwindet.
3. Mitteilung „📥 Buchungsmail im Posteingang“ antippen → Liste mit Posteingang.
4. Neu: Bei einer kommenden Reise steht oben im Ablauf „Bereit für die Reise?“ (vorher nie sichtbar).
5. Neu: Einstellungen → Konto zeigt „Buchungsmails weiterleiten“ mit der Weiterleitungsadresse und den eigenen Adressen (vorher nie sichtbar).

Auf dem iPad: Posteingang links über den Reisen ebenso. Einstellungen → Erinnerungen: „Losgehen (auf diesem iPad)“, „Am Ort (auf diesem iPad)“;
Dieses Gerät → Offline-Dokumente löschen fragt „… auf diesem iPad …“. Einstellungen → „Über Reisebuch“: App 1.3.1 (Build 20).
