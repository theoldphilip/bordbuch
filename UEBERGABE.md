# UEBERGABE.md: Umzug von Reisebuch zu Claude Code auf dem neuen Mac mini

Stand: 17.12.2026, abends. Geschrieben von der bisherigen Architekten-Sitzung (Claude Code im HolyClaude-Docker-Container auf Philips
Server, Arbeitsordner `/workspace/bordbuch`). Server/Web **1.4.0** (Commit `80bf219`), Datenbank-Stand **18**, **259** Server-Tests grün.
iOS-App **1.4.0 (Build 21)** geliefert (`4329b72`, IPA `2543857`). Letzter Commit vor dieser Datei: `90ddbd9` (iOS-Auftrag 1.4.1).

**Lesereihenfolge für den neuen Agenten:** diese Datei → `CLAUDE.md` (Server/Web, ausführlich, gilt weiter) → `ios/CLAUDE.md` (iOS-Regeln)
→ `ios/STAND.md` → offener Auftrag `ios/AUFTRAG-1.4.1.md` → `docs/API.md` (Vertrag) → `README.md`. Code gewinnt gegen jede Beschreibung.

---

## 1. Projekt-Anweisungen (wörtlich bzw. Fundort)

Diese Sitzung hatte keine eigenen Anweisungen in einem „Claude-Projekt“. Sie arbeitete mit drei Quellen:

1. **`CLAUDE.md` im Hauptverzeichnis des Repos** – das ist die eigentliche, wörtliche Projekt-Anweisung (Abschnitte 1–10: Zusammenarbeit,
   Aufbau, Konzepte, Stand je Version, offene Punkte, Prüfen, Konfiguration, nicht Geprüftes, erste Schritte). Sie liegt im Klon; hier
   nicht ein zweites Mal abgeschrieben, damit es keine zwei Fassungen gibt. **Sie gilt unverändert weiter**, mit Ausnahme der
   SSH-Angaben (siehe Abschnitt 6, der Schlüssel liegt nicht im Repo).
2. **`ios/CLAUDE.md`** – Briefing für den iOS-Bauer (Trennung vom Gym-Projekt, Regeln 1–10, Bauen, „Neu in …“ je Version). Gilt weiter.
3. **Persönliche Notizen (Memory) dieser Sitzung**, wörtlich:

   > **ios-ipa-installation** (Stand 28.11.2026): Philip lässt die signierte Ad-hoc-IPA vom Mac ins Repo pushen
   > (`ios/Installation/<Version>-b<Build>/` mit SHA256.txt) und installiert sie selbst von seinem Linux-Mint-Rechner mit
   > `ideviceinstaller -i <ipa>` (libimobiledevice). Der Mac installiert nie selbst aufs Gerät. Erste Installation 0.1.0 (Build 1) am
   > 27.11.2026 problemlos, App lädt echte Daten über VPN. Seit 28.11.2026 gibt es dafür das Tool `scripts/mint/reisebuch-ipa.sh`
   > (zenity-Fenster, neueste IPA laden, SHA-256 prüfen, Knopf „Installieren“, Startmenü-Eintrag per `--einrichten`); von Philip am
   > 28.11.2026 auf dem echten iPhone bestätigt.
   > **Why:** Philip will die Installation selbst in der Hand behalten; der Mac erreicht den Reisebuch-Server ohnehin nicht.
   > **How to apply:** In iOS-Aufträgen, die eine neue Version liefern, eine IPA-Freigabe nur auf Philips Wunsch einplanen und nie eine
   > Installation durch den Mac verlangen.

   > **ios-keine-simulatortests** (28.11.2026): Philip hat am 28.11.2026 entschieden: In den Aufträgen an den Mac (Reisebuch iOS) keine
   > Prüfung im Simulator (keine Klick-Tests, kein Beispielserver, keine UI-Tests). Build grün und Unit-Tests mit Gegenprobe bleiben Pflicht.
   > **Why:** Simulator-Tests kosteten viel Zeit; Philip prüft ohnehin jede Version auf dem echten iPhone.
   > **How to apply:** Teil „Prüfen“ in neuen Aufträgen nur mit Build, Unit-Tests, IPA und einer genauen Liste „Was Philip testen soll“.

   Der Abschnitt „Your Preferences“ der globalen Container-Anweisung ist leer (nur Beispiel). Die übrigen globalen Anweisungen beschreiben
   nur die Docker-Umgebung (HolyClaude) und sind für den Mac nicht relevant.

## 2. Rolle, Grenzen, Vorlieben, Absprachen

**Bisherige Rollenteilung (seit 27.11.2026):**
- **Architekt** (diese Sitzung): Server und Web-App bauen, testen, committen, auf Wunsch auf der Synology einspielen; iOS-Aufträge
  `ios/AUFTRAG-<Version>.md` schreiben, `ios/STAND.md` lesen und Lieferungen prüfen (Code durchsehen, SHA-256 der IPA nachrechnen).
- **iOS-Bauer** (Claude Code auf dem bisherigen Mac mini, Klon unter dem Benutzerordner in `Projekte/bordbuch`): baut nur unter `ios/`,
  Build + Unit-Tests, IPA signieren, `STAND.md`, pusht.
- **Philip**: entscheidet, testet auf iPhone/iPad, installiert IPAs selbst, registriert Geräte bei Apple, legt Targets/Signing in Xcode an.
- Mit dem Umzug kann der neue Agent beide Rollen übernehmen. Wenn er beides macht: Die Trennungsregeln aus `ios/CLAUDE.md` (nie das
  Gym-Projekt `gym-native`/`GymNative` anfassen, Bundle-IDs prüfen) gelten trotzdem. Mit Philip klären, ob es bei getrennten Aufträgen bleibt.

**Grenzen (verbindlich, aus `CLAUDE.md` Abschnitt 2 und Chat):**
- Deutsch, kurz und sachlich, keine Marketing-Sprache, keine Ausrufezeichen. Philip formuliert Aufträge oft als Frage.
- Version bei **jeder** Änderung hochzählen (`VERSION`, `npm version X.Y.Z --no-git-tag-version` in `server/` und `web/`; Patch = Fehler,
  Minor = Funktion; iOS zählt unabhängig im `project.pbxproj`).
- Tests mit **Gegenprobe** vor jedem Commit (Logik absichtlich ausbauen → Test rot → zurück).
- Direkt auf `main`, `git pull --rebase origin main` vor dem Push, **kein Force-Push, keine Historie umschreiben**, kein PR ohne Auftrag.
  Commit-Identität neutral: `git -c user.name=Claude -c user.email=noreply@anthropic.com commit …`, Zeile
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Ein alter Commit `1491eb4` enthält eine private Adresse, Philip will die Historie
  **nicht** umschreiben lassen.
- **Keine privaten Daten** in Repo, Commits, Logs, externen Anfragen: keine E-Mail-Adressen (auch nicht die des Mail-Postfachs), keine UDIDs,
  keine Personennamen der Familie, keine Schlüssel/Tokens.
- **Update auf der Synology nur auf Philips ausdrücklichen Wunsch**, nie automatisch nach einem Commit.
- **Keine Simulator-Tests** in iOS-Aufträgen (28.11.2026), nur Build + Unit-Tests + „Was Philip testen soll“.
- **PDF-Dokumentation** (`docs/Reisebuch-Bedienung-und-Betrieb.pdf`, Generator `docs/tools/make_doc.py`): nur „Bedienung und Betrieb“,
  **kein Geschäftsführungsteil und nicht danach fragen**; gleiches Layout, Inhaltsverzeichnis auf einer Seite (Seite 2), keine Emojis.
  Bisher bei jeder Version eine Zeile in der Tabelle „Seit der ersten Fassung neu“ ergänzt.
- „Persönlicher Zeitbedarf“: Philips Name und der Grund nie in Oberfläche, DB, Doku, Commits oder KI-Anfragen.
- Nicht ungefragt: Installation auf Geräten, Signing/Zertifikate/Profile, Veröffentlichen, Daten löschen.
- „ende für heute“ = nichts Neues beginnen, sauber abschließen.

## 3. Geltende Entscheidungen (Datum, Wortlaut soweit bekannt)

Ältere Entscheidungen (Reisearten, Währung, Kosten, Live-Flugstatus mit 400 API-Einheiten/Monat, kein Kalender-Abo, keine Watch, Bundle-ID,
App unter `ios/`, Backups nur über Git …) stehen in `CLAUDE.md` Abschnitte 4–6. Aus den letzten Tagen:

| Datum | Entscheidung | Wortlaut / Antwort Philips |
|---|---|---|
| 16.12.2026 | Ab 1.0.0 Versionen 1.x | (siehe `CLAUDE.md` Abschnitt 5) |
| 17.12.2026 | Buchungsmails: Zuordnung | „KI wählt, sonst Posteingang (Empfohlen)“ |
| 17.12.2026 | Buchungsmails: Absender | „Nur hinterlegte Adressen (Empfohlen)“ |
| 17.12.2026 | Mail-Anbieter | mailbox.org (Adresse liegt nur in den App-Einstellungen, nicht im Repo) |
| 17.12.2026 | Normaler Mail-Weg | „in 99 % der Fälle … an meine private Adresse … eine Bestätigung … welche dann weitergeleitet werden soll an die App“ → 1.2.1 liest auch als Anhang (.eml) weitergeleitete Mails |
| 17.12.2026 | Teilen „Automatisch zuordnen“ und eigene iPad-Version | „ja und die eigene ipad version also dein schritt 3“; iPad zuerst registriert („die UUID ist bei apple registriert“) |
| 17.12.2026 | Vergangene Reisen | „kann ich vergangene reisen ganz ausblenden? das nervt so etwas“ → gewählt „Automatisch nach Reiseende (Empfohlen)“ (1.3.0, je Person abschaltbar) |
| 17.12.2026 | Ollama | Mac mini mit **24 GB**; „Hauptanbieter claude nur was olama nicht hin bekommt“ und klargestellt „hauptanbieter olama, den rest claude“ → Ollama Hauptanbieter, Ausweich an, Claude-Schlüssel bleibt |
| 17.12.2026 | Deploys 1.1.0, 1.2.0, 1.2.1, 1.3.0, 1.4.0 | jeweils „ja“ / „ja einspielen“ |

## 4. Laufende Arbeit und offene Punkte

**Wartet auf den iOS-Bauer:**
- `ios/AUFTRAG-1.4.1.md` (Build 22): Ollama in den KI-Einstellungen der App (Adressfeld statt `SecureField`, Texte „Adresse“, volle Adresse
  statt „…abcd“). Die App dekodiert `ollama` schon, zeigt aber Schlüssel-Texte. Danach IPA (freigegeben im Auftrag), Prüfung wie üblich.

**Wartet auf Philip:**
- Mac mini mit Ollama einrichten: Ollama installieren, `ollama pull qwen3:14b`, in den Ollama-Einstellungen „Expose Ollama to the network“
  (ältere Versionen `launchctl setenv OLLAMA_HOST 0.0.0.0` + Neustart), feste IP im Router; dann Web → Einstellungen → KI und Dokumente →
  Ollama: `http://<IP>:11434`, „Prüfen und speichern“, Hauptanbieter „Ollama“, Ausweich an lassen. Erwartete Kette danach im Log:
  `KI aktiv: Ollama (qwen3:14b) → Claude (claude-opus-5-5) → ChatGPT (gpt-5)` (heute: Claude → ChatGPT).
- Test von iOS 1.4.0 auf iPhone/iPad (Schalter „Vergangene Reisen“ unter Konto, Archiv, Zurückholen, „Über“ zeigt 1.4.0 (21)). Rückmeldung steht aus.
- Server 1.3.0 hat beim ersten Lauf alle vergangenen Reisen archiviert; Rückmeldung, ob die Liste so passt, steht aus.

**Was ich als Nächstes tun würde:**
1. Wenn Ollama läuft: im Server-Log und unter KI-Verbrauch beobachten, wie oft Claude einspringt und wie lange Ollama braucht. Erste echte
   Buchungsmail mit Ollama gegenlesen lassen. Bei schlechter Qualität: Modell wechseln (z. B. `gemma3:12b`, kann auch Bilder) oder Ollama nur
   für Mails.
2. Lieferung iOS 1.4.1 prüfen (Diff, Tests, SHA-256), `CLAUDE.md`/`ios/CLAUDE.md` nachziehen.
3. Offene Wünsche aus `CLAUDE.md` Abschnitt 6 (Kosten pro Person, Notizen-Seite nur als Vorschlag) und `docs/IDEEN.md` – nur auf Auftrag.
4. Optional angeboten, nicht bestellt: Buchungsmails auch nach ursprünglichem Empfänger annehmen (für automatische Weiterleitungsregeln, die den
   Absender erhalten und deshalb heute ignoriert werden).

**Halb fertig:** nichts. Alles Gebaute ist committet, gepusht und (Server) auf der Synology eingespielt: 1.4.0, `builtAt` 2026-12-17T20:10:55Z, Schema 18, healthy.

## 5. Bauen und Testen

**Server/Web (Monorepo):**
- Node ≥ 22.18 (Server führt TypeScript direkt aus). `npm run install:all` im Stamm.
- Server: `cd server && npm test` (node:test, ~260 Tests, ohne Netz; unter Last bis 20 min), `npx tsc --noEmit`.
- Web: `cd web && npx tsc --noEmit && npm run build`.
- Browser-Prüfung: Playwright/Chromium. Testserver `scripts/dev/fake-server.ts` (Port 8091, Fake-KI, nicht konfigurierbar) oder eigener
  temporärer Server mit `aiFactory`/`mailFactory` (siehe Tests); Beispiel `scripts/dev/browser-check.cjs`. Für frische Konten
  `localStorage['bordbuch.setupSeen']='1'` setzen, sonst verdeckt das Einrichtungsfenster die Seite. Breite 390 prüfen.
- PDF: `python3 docs/tools/make_doc.py` (reportlab, DejaVu).
- Docker: `Dockerfile` (Node 24 Alpine, Web bauen → Server-Abhängigkeiten → schlankes Image), `docker-compose.yml`.

**iOS (`ios/Reisebuch/Reisebuch.xcodeproj`):**
- Scheme `Reisebuch`; Targets: `Reisebuch` (App, iPhone **und iPad**, `TARGETED_DEVICE_FAMILY = "1,2"`), `ReisebuchWidgetExtension`,
  `ReisebuchShare` (Teilen-Erweiterung), `ReisebuchTests`, `ReisebuchUITests`. **Keine Watch, kein Mac.** iOS-Mindestversion 26.2.
- Bundle-IDs: `de.theoldphilip.Reisebuch`, `de.theoldphilip.Reisebuch.ReisebuchWidget`, `de.theoldphilip.Reisebuch.ReisebuchShare`,
  `de.theoldphilip.ReisebuchTests`, `de.theoldphilip.ReisebuchUITests`. App Group `group.de.theoldphilip.Reisebuch` (Widget-Daten unter
  `widget_stand`, Teilen-Wahl `share_last_choice`, Token in der Schlüsselbund-Gruppe). URL-Schema `reisebuch://`.
- Signing: automatisch (`CODE_SIGN_STYLE = Automatic`), Team aus Philips Apple-Developer-Account (in Xcode angemeldet, nicht im Repo
  dokumentiert). Entitlements: `Reisebuch/Reisebuch.entitlements` (`aps-environment`, App Group), `ReisebuchWidgetExtension.entitlements`.
  Auf dem neuen Mac muss Philip sich in Xcode mit seinem Apple-Account anmelden; Signing nie ohne Rückfrage ändern.
- Abhängigkeiten: **keine Swift-Packages**, nur Apple-Frameworks (SwiftUI, WidgetKit, ActivityKit, MapKit, UserNotifications, Quick Look …).
- Versionen: `MARKETING_VERSION` und `CURRENT_PROJECT_VERSION`, je 10 Vorkommen, alle gleich (App, Widget, Erweiterung). Nächste: 1.4.1 (22).
- Bauen (im Ordner `ios/Reisebuch`): `xcodebuild -project Reisebuch.xcodeproj -scheme Reisebuch -destination 'platform=iOS Simulator,name=<aus simctl list>' build`
  und `… test`. Simulator nur zum Bauen/Unit-Testen, keine Klick-Tests.
- **Kein TestFlight, kein App Store.** Verteilung als Ad-hoc-IPA (`ExportOptions.plist`: `method` `release-testing`, automatisch signiert):
  `xcodebuild … -configuration Release -destination 'generic/platform=iOS' -archivePath <tmp>/Reisebuch-<V>-b<B>.xcarchive -allowProvisioningUpdates archive`,
  dann `xcodebuild -exportArchive -archivePath … -exportOptionsPlist ExportOptions.plist -exportPath <tmp>/export -allowProvisioningUpdates`.
  Ablage `ios/Installation/<V>-b<B>/Reisebuch-<V>-b<B>.ipa` + `SHA256.txt`, letzte drei behalten (heute 1.3.0-b19, 1.3.1-b20, 1.4.0-b21).
- Profile: 3 Ad-hoc-Profile (App, Widget, Erweiterung) mit **4 registrierten Geräten** (iPhones der Familie und ein iPad; UDIDs
  nicht ins Repo), **gültig bis 01.11.2027** – vorher neu signieren. Neues Gerät: Philip liest die UDID mit `scripts/mint/reisebuch-ipa.sh --udid`
  und registriert sie im Developer-Portal; danach neu signieren.
- Installation: Philip auf Linux Mint mit `scripts/mint/reisebuch-ipa.sh` (lädt die neueste IPA über `gh`, prüft SHA-256, `ideviceinstaller`).

## 6. Externe Dienste und Zugänge (nur Namen und Ort, keine Geheimnisse)

| Dienst | Wofür | Wo liegt der Zugang |
|---|---|---|
| GitHub `theoldphilip/bordbuch` (privat) | Code, IPAs | Push-Zugang des jeweiligen Klons (gh/HTTPS); Philip nutzt `gh` auf Mint |
| Synology 172.16.10.1, `/volume1/docker/bordbuch` | Betrieb (Port 8080, HTTPS 8444 über DSM-Proxy, Zertifikat „Bordbuch“ bis 22.02.2029) | `.env` nur auf der Synology |
| SSH-Update-Zugang `rootadmin@172.16.10.1` | `update`/`status`/`logs` per Zwangsbefehl (`/volume1/docker/bordbuch-update.sh`, sudo-Regel `/etc/sudoers.d/bordbuch-update`) | Schlüssel nur im alten Container unter `~/.claude/ssh-bordbuch/` (nicht im Repo). **Für den neuen Mac braucht es einen neuen Schlüssel**, den Philip in `authorized_keys` mit `command=…,restrict` einträgt. Ohne ihn macht Philip das Update: `cd /volume1/docker/bordbuch && sudo git pull && sudo docker compose up -d --build` |
| WireGuard-VPN | Zugriff von unterwegs; Reisebuch ist nie aus dem Internet erreichbar | Philips Geräte |
| Anthropic API (Claude) | KI, Ausweich hinter Ollama | Einstellungen (DB-Tabelle `meta`, `ai_config`) bzw. `ANTHROPIC_API_KEY` in `.env` |
| OpenAI (ChatGPT) | KI-Ausweich (Schlüssel ist eingetragen) | wie oben, `OPENAI_API_KEY` |
| Google Gemini | optional, nicht eingerichtet | `GEMINI_API_KEY` |
| Ollama im Heimnetz (neu 1.4.0) | lokale KI, Hauptanbieter | Adresse in den Einstellungen oder `OLLAMA_URL`/`OLLAMA_MODEL` |
| Apple Developer Account / APNs | Signing, Ad-hoc-Profile, App-Push (`.p8`) | Xcode-Anmeldung; `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID` in `.env` der Synology |
| Web-Push (VAPID) | Push der Web-App | in der DB (`meta`) |
| AeroDataBox über RapidAPI | Live-Flugstatus (Basic-Plan, 400 Einheiten/Monat, Grenze 380) | Einstellungen (Admin) |
| Open-Meteo | Wetter | ohne Schlüssel |
| mailbox.org (IMAP) | Postfach für Buchungsmails | Einstellungen → Postfach (meta `mail_config`) oder `MAIL_IMAP_*` |

## 7. Bekannte Fehler und Stolpersteine

- **Nie echt geprüft:** Ollama (nur nachgebaute Antworten; Qualität/Dauer von `qwen3:14b` unbekannt), ChatGPT/Gemini-Format, Recherche mit
  echter Websuche, Live-Activity-Pushes, AeroDataBox – Liste in `CLAUDE.md` Abschnitt 9.
- **SwiftUI:** Ein Abschnitt in `List`/`Form`, der anfangs nichts zeigt, wird nicht aufgebaut; `.task` daran läuft nie (Ursache für den nie
  geladenen Posteingang, behoben in iOS 1.3.1). Laden in der umgebenden Ansicht.
- **SwiftUI-Compiler:** sehr lange `body`-Ketten → „unable to type-check“, in Funktionen aufteilen. Release-Build zeigt Concurrency-Warnungen,
  die Debug nicht zeigt (Archiv-Log ansehen). Gleiche Versionsnummer hält alte Widget-Erweiterung fest.
- **KI-Schema darf nicht wachsen** (`server/src/ai/schema.ts`): sonst „The compiled grammar is too large“ (0.10.0). Neue Angaben in `details`.
- **Mail:** Automatische Weiterleitungsregeln im privaten Postfach behalten den Original-Absender → werden ignoriert (nur hinterlegte Absender).
  Von Hand weiterleiten oder als Anhang (.eml) geht.
- **Tests unter Last:** Die Server-Suite braucht unter Last sehr lange; `describe`-Zeitlimits ggf. großzügig setzen (Mail-Test auf 120 s
  angehoben in 1.4.0). Ein mit `--test-name-pattern` gefilterter Lauf kann Tests rot zeigen, die auf frühere Tests derselben Gruppe bauen.
- **CSS:** einspaltige Raster brauchen `minmax(0, 1fr)`; Checkboxen explizit klein.
- **npm audit:** eine niedrige Warnung (minimatch über `@fastify/static`), vorbestehend, nicht behoben.
- **DSM-Update** kann die sudo-Regel für das Update-Skript entfernen → sudo fragt nach Passwort, Philip muss sie neu anlegen.
- **Ad-hoc-Profile laufen am 01.11.2027 ab**; App-Signatur-Erinnerung des Servers (60/14/1 Tage) steht auf diesem Datum.
- **IPA-Push** wurde früher von einer Sicherheitsprüfung auf dem Mac blockiert; dann pusht Philip selbst.
- Der Mac erreicht den Reisebuch-Server nicht (nur Heimnetz/VPN der Familie); Prüfung echter Daten macht Philip auf dem Gerät.
