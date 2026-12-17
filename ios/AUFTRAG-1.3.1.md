# AUFTRAG-1.3.1.md: Posteingang wird nie geladen (iOS-Auftrag 18, Fehlerbehebung)

Version **1.3.1, Build 20** (Regel 2: App, Widget, Teilen-Erweiterung gleich, 10 Vorkommen je Schlüssel). Kein neuer Server nötig (Server 1.2.x).

**Keine Prüfung im Simulator** (Philips Entscheidung): nur Build und Unit-Tests. Philip prüft auf iPhone und iPad.

## Befund (Architekt, aus dem Server-Protokoll, 17.12.2026)
Philip hat 1.3.0 installiert, eine Testmail liegt im Posteingang (Mitteilung „📥 Buchungsmail im Posteingang“ kam an). Die App zeigt keinen
Posteingang. Im Protokoll fragt die App beim Öffnen und beim Antippen der Mitteilung nur `GET /api/trips` ab, **nie `GET /api/mail/inbox`**.
Ursache nach dem Code: `MailInboxSection` (`Mail.swift`) lädt in `.task(id: reload)` an einer `Group`, deren Inhalt leer ist, solange `mails` leer
ist. In einer `List` wird ein leerer Abschnitt nicht aufgebaut, also läuft `.task` nie, und `mails` bleibt leer.

## Teil A: Laden aus der Liste heraus
- Den Posteingang in `TripListView` laden (eigener `@State var inbox: [InboxMail]`), **nicht** an einer Ansicht, die leer sein kann:
  beim ersten Erscheinen der Liste (gemeinsam mit dem Laden der Reisen), bei `inboxReload` (Herunterziehen, `openListRequest` aus der Mitteilung
  mit `url` "/", nach Zuordnen/Neue Reise/Löschen), und wenn die App wieder in den Vordergrund kommt (`scenePhase == .active`).
- `MailInboxSection` bekommt die Mails als Parameter (und einen Rückruf zum Neuladen) und zeigt nur an. Leer: nichts anzeigen wie bisher.
- Offline oder Fehler beim Laden: Posteingang ausblenden, kein Fehlertext (wie bisher).
- Gleiches gilt für die linke Spalte auf dem iPad (dieselbe `listRows`).
- Suche nach weiteren Stellen mit demselben Muster (`.task`/`.onAppear` an einer `Group` oder einem `if`, das anfangs nichts zeigt, innerhalb von
  `List`/`Form`) und nenne sie im `STAND.md`; beheben nur, wenn dadurch etwas nie geladen wird.

## Teil B: Texte auf dem iPad
- In den Einstellungen heißen zwei Überschriften „Losgehen (auf diesem iPhone)“ und „Am Ort (auf diesem iPhone)“ sowie der Dialog „Alle
  Offline-Dokumente auf diesem iPhone löschen?“. Auf dem iPad „iPad“ statt „iPhone“ (über `DeviceInfo`, reine Funktion für den Gerätenamen).

## Teil C: Über Reisebuch
- „Über Reisebuch“ zeigt **App 1.3.1 (Build 20)** und Server-Version.

## Teil D: Prüfen
- Build grün für alle Targets, keine Warnungen (auch Archiv-Log).
- Unit-Tests: die Entscheidung, wann der Posteingang neu geladen wird, als reine Funktion (erstes Erscheinen, Herunterziehen, Mitteilung "/",
  Vordergrund, nach Aktion: ja; Reise geöffnet ohne Aktion: nein), Gerätename in den drei Texten (iPhone/iPad). Gegenprobe.
- **IPA ist freigegeben** nach `ios/Installation/1.3.1-b20/`, letzte drei behalten, Profile wie bisher (4 Geräte).
- `STAND.md` mit „Was Philip testen soll“ (App öffnen: oben „📥 Posteingang (1)“ mit der Testmail „Buchungsbestätigung Hotel Seeblick“;
  „+ Neue Reise“ → Reise mit Prüfdialog; Mitteilung antippen öffnet die Liste mit Posteingang; auf dem iPad links ebenso), „Neu in 1.3.1“ in
  `ios/CLAUDE.md` (mit dem Hinweis auf das Muster leerer Abschnitte in `List`), Auftrag nach `ios/Auftraege/`, committen, pull, push.
