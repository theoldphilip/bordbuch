# AUFTRAG-1.4.0.md: Vergangene Reisen automatisch archivieren (iOS-Auftrag 19)

Version **1.4.0, Build 21** (Regel 2: App, Widget, Teilen-Erweiterung gleich, 10 Vorkommen je Schlüssel). Server **1.3.0** (Architekt):
`<repo>/docs/API.md`, Absatz „Archiv“ mit **„Automatisch (seit 1.3.0)“**. Vorbild Web: `<repo>/web/src/pages/settings/Profile.tsx` (`AutoArchive`).

**Keine Prüfung im Simulator** (Philips Entscheidung): nur Build und Unit-Tests.

Philip will vergangene Reisen nicht mehr in der Liste sehen. Der Server archiviert sie jetzt am Tag nach dem letzten Reisetag selbst (je Person,
Einstellung `autoArchive`, Standard an). Die App muss dafür kaum etwas tun.

## Teil A: Einstellung
- Einstellungen → Konto: Abschnitt **„Vergangene Reisen“** mit Schalter „Automatisch ins Archiv, am Tag nach dem letzten Reisetag“ und dem Satz aus
  dem Web. Wert aus `GET /me/settings` → `autoArchive` (fehlt = an). Umschalten: `PATCH /me/settings {autoArchive: true|false}`, nur dieses Feld
  senden; bei Fehler zurückstellen und Servertext zeigen. Der Abschnitt muss auch dann laden, wenn er anfangs leer ist (Lehre aus 1.3.1).

## Teil B: Liste
- Nach dem Herunterziehen bzw. beim Öffnen ist eine automatisch archivierte Reise im Bereich „Archiv“. Offline-Dateien archivierter Reisen
  löscht die App wie beim Archivieren von Hand (`ResponseCache.removeTrip`), wenn sie beim Laden der Liste merkt, dass eine Reise neu
  `archived: true` ist. Widget und Erinnerungen folgen schon `TripArchive.isActive`.
- „Zurückholen“ bleibt wie bisher (`DELETE /trips/:id/archive`); der Server archiviert sie dann nicht erneut.

## Teil C: Über Reisebuch
- „Über Reisebuch“ zeigt **App 1.4.0 (Build 21)** und Server-Version.

## Teil D: Prüfen
- Build grün für alle Targets, keine Warnungen (auch Archiv-Log).
- Unit-Tests: Dekodieren von `autoArchive` (fehlt = true), PATCH-Body nur mit `autoArchive`, Erkennen „neu archiviert“ beim Vergleich alter und
  neuer Liste (löscht Offline-Dateien nur für diese Reisen). Gegenprobe.
- **IPA ist freigegeben** nach `ios/Installation/1.4.0-b21/`, letzte drei behalten, Profile wie bisher (4 Geräte).
- `STAND.md` mit „Was Philip testen soll“ (Konto: Schalter sichtbar und an; am Tag nach einer Reise steht sie im Archiv; Zurückholen bleibt),
  „Neu in 1.4.0“ in `ios/CLAUDE.md`, Auftrag nach `ios/Auftraege/`, committen, pull, push.
