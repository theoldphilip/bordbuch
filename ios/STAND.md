# STAND (iOS), 03.12.2026

Auftrag: `ios/AUFTRAG-0.11.1.md` (0.11.1, Build 12), erledigt und nach `ios/Auftraege/` verschoben. Rückgabe zu 0.11.0 steht in der
Git-Historie dieser Datei.

## Trennungsprüfung (Ausgabe der Befehle, gekürzt)
```
git rev-parse --show-toplevel  -> /Users/philippleissner/Projekte/bordbuch
git remote get-url origin      -> https://github.com/theoldphilip/bordbuch.git
pwd                            -> /Users/philippleissner/Projekte/bordbuch/ios
git ls-files | grep -ci gym    -> 0
```
Ergebnis: bestanden. `git config user.email` → `noreply@anthropic.com`.

## Was ich getan habe
- Version 0.11.1 / Build 12 in allen 10 Vorkommen je Schlüssel. **Kein Code geändert.**
- Build und Unit-Tests: grün, **76/76**, keine Warnungen (auch nicht im Archiv-Log; nur die bekannte Meldung `appintentsmetadataprocessor`).
- Archiv und Export mit `-allowProvisioningUpdates`.
  - Erster Versuch scheiterte: Xcode konnte sich nicht mehr beim Apple-Konto anmelden („Unable to log in with account …“, „No signing
    certificate iOS Distribution found“). Philip hat sich in Xcode → Settings → Accounts neu angemeldet. Zweiter Versuch: grün.
- Xcode hat dabei alle drei Ad-hoc-Profile neu erzeugt:

| Profil | UUID (gekürzt) | Geräte | gültig bis | Berechtigungen |
|---|---|---|---|---|
| iOS Team Ad Hoc Provisioning Profile: de.theoldphilip.Reisebuch | 91026701… (ersetzt 22d2bb98…) | **3** | 01.11.2027 | `aps-environment` = `production`, App Group nur `group.de.theoldphilip.Reisebuch` |
| iOS Team Ad Hoc Provisioning Profile: de.theoldphilip.Reisebuch.ReisebuchWidget | af184ee0… (ersetzt a8497ea0…) | **3** | 01.11.2027 | App Group nur `group.de.theoldphilip.Reisebuch` |
| iOS Team Ad Hoc Provisioning Profile: de.theoldphilip.Reisebuch.ReisebuchShare | f5c4902e… (ersetzt c018dd7d…) | **3** | 01.11.2027 | App Group nur `group.de.theoldphilip.Reisebuch` |

  Auch die signierte App hat `aps-environment` = `production`. Kein anderes Profil wurde angefasst.
- `project.pbxproj` nach Archiv und Export bis auf die Version unverändert.

## IPA
- `ios/Installation/0.11.1-b12/Reisebuch-0.11.1-b12.ipa`, 1 672 035 Bytes, App, Widget und Erweiterung je 0.11.1 (12).
- SHA256: `feb2a55abf28af806fb264c683cf3895bff86674f712287c1c0fe99ff60a0e32`
- Im Ordner 0.10.0-b10, 0.11.0-b11, 0.11.1-b12; 0.9.0-b9 entfernt.
- Hinweis: Die IPAs 0.10.0 und 0.11.0 im Ordner enthalten noch die alten Profile mit 2 Geräten und lassen sich auf dem neuen iPhone nicht
  installieren; für das neue iPhone nur 0.11.1 verwenden.

## Geänderte Dateien
- `ios/Reisebuch/Reisebuch.xcodeproj/project.pbxproj` (nur Version)
- `ios/Installation/`, `ios/STAND.md`, `ios/CLAUDE.md`, Auftrag verschoben

## Commits (Hashes)
- folgende: iOS 0.11.1 (12): Version, STAND; IPA

## Offene Fragen an den Architekten
- Keine.

## Was Philip auf dem iPhone testen soll
1. **Neues iPhone:** IPA 0.11.1-b12 installieren (Finder oder Apple Configurator). Die Installation darf nicht mit „ApplicationVerificationFailed“
   scheitern. App startet, Anmeldung mit dem Konto des Familienmitglieds.
2. **Eigenes iPhone:** dieselbe IPA als Update installieren. App startet ohne neue Anmeldung, Daten sind da.
3. Auf beiden: Einstellungen → Erinnerungen → „Auf diesem iPhone“ einschalten → „Testnachricht senden“ → Mitteilung kommt an.
