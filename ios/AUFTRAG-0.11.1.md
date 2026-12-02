# AUFTRAG-0.11.1.md: Neu signieren für ein weiteres iPhone (iOS-Auftrag 11.1)

Version **0.11.1, Build 12** (Regel 2: App, Widget, Teilen-Erweiterung gleich, 10 Vorkommen je Schlüssel). **Kein Code ändert sich.**

Philip hat im Apple-Developer-Account ein weiteres iPhone registriert (Familienmitglied). Die Ad-hoc-Profile von App, Widget und
Teilen-Erweiterung enthalten bisher 2 Geräte; eine IPA mit den alten Profilen lässt sich auf dem neuen iPhone nicht installieren
(„ApplicationVerificationFailed“). Ziel: neue IPA, deren drei Profile **alle registrierten Geräte** enthalten.

**Keine Prüfung im Simulator.** Keine UDID, kein Gerätename, kein Personenname in Repo, `STAND.md` oder Commit (Regel 4): nur die **Zahl** der Geräte.

## Schritte
1. Trennungsprüfung, `git pull --rebase origin main`, `git config user.email` = noreply.
2. Version 0.11.1 / Build 12 setzen (alle Vorkommen), sonst nichts im Projekt ändern.
3. Build und Unit-Tests wie immer (grün, keine Warnungen).
4. Archivieren und exportieren wie gewohnt mit `-allowProvisioningUpdates`. Xcode erzeugt die Ad-hoc-Profile dabei neu.
5. **Prüfen** (in `STAND.md`): je Profil (App, Widget, Teilen-Erweiterung) Name, UUID (gekürzt), **Zahl der Geräte** (erwartet: 3),
   Ablaufdatum; App weiterhin `aps-environment` = `production`, App Group nur `group.de.theoldphilip.Reisebuch`. `project.pbxproj` nach dem Export
   bis auf die Version unverändert.
   - Enthält ein Profil weiterhin nur 2 Geräte: **nicht** ausliefern, sondern melden und Philip bitten, im Developer-Portal unter *Profiles* die drei
     „iOS Team Ad Hoc Provisioning Profile …“ von Reisebuch zu löschen (Xcode legt sie dann beim nächsten Export neu an), danach Schritt 4 wiederholen.
     Nichts im Gym-Projekt und keine anderen Profile anfassen.
6. **IPA ist freigegeben** nach `ios/Installation/0.11.1-b12/` mit `SHA256.txt`, letzte drei behalten.
7. `STAND.md` („Was Philip testen soll“: Installation mit Reisebuch-IPA auf dem neuen iPhone und Update auf dem eigenen; App startet, Push-Schalter),
   „Neu in 0.11.1“ in `ios/CLAUDE.md` (eine Zeile: neu signiert, 3 Geräte), Auftrag nach `ios/Auftraege/`, committen, pull, push.
