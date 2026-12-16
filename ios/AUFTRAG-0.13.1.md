# AUFTRAG-0.13.1.md: Kosten-Interview auch nach der Reise (iOS-Auftrag 13.1)

Version **0.13.1, Build 15** (Regel 2: App, Widget, Teilen-Erweiterung gleich, 10 Vorkommen je Schlüssel). Kleine Änderung.

Philip will Kosten oft erst **nach** der Reise nachtragen. Bei vergangenen Reisen greift aber der Ansichtsmodus (`ViewMode`), und der Knopf
„💶 Kosten-Interview“ sowie der Sprung aus dem Bereit-Check sind an `canEdit` gebunden (`TripTimelineView.swift` Zeilen um 139 und 350).
Die Web-App zeigt den Knopf seit Server/Web 0.19.1 für alle Bearbeiter, auch im Ansichtsmodus (wie Quittieren).

**Keine Prüfung im Simulator.**

## Änderung
- „💶 Kosten-Interview“ (Leiste/Menü der Reise, Reiter Kosten, Bereit-Check) anzeigen, wenn die **Rolle** owner oder editor ist, unabhängig vom
  Ansichtsmodus und auch bei vergangenen und archivierten Reisen. Das Interview selbst speichert wie bisher (`PATCH`), nur online.
- Sonst nichts ändern.

## Prüfen
- Build grün, keine Warnungen; Unit-Test für die Sichtbarkeit (Bearbeiter im Ansichtsmodus: ja; Betrachter: nein). Gegenprobe.
- **IPA ist freigegeben** nach `ios/Installation/0.13.1-b15/`, letzte drei behalten, Profile wie bisher (3 Geräte).
- `STAND.md` („Was Philip testen soll“: vergangene Reise öffnen → Kosten-Interview erscheint), „Neu in 0.13.1“ in `ios/CLAUDE.md`, Auftrag nach
  `ios/Auftraege/`, committen, pull, push.
