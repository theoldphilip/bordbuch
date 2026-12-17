//
//  Archive.swift
//  Reisebuch
//
//  Reisen archivieren (Auftrag 0.12.0, Server 0.18.0, wie Trips.tsx/Trip.tsx): je Person, Mitreisende sehen die Reise weiter.
//  Archivierte Reisen stehen unten im Bereich „Archiv“, werden nicht vorgeladen, nicht offline gehalten, nicht ins Widget und
//  bekommen keine Erinnerungen auf dem Gerät. Reine Logik hier, getestet in ArchiveTests.
//

import Foundation

nonisolated enum TripArchive {
    /// Unbekanntes `archived` (älterer Server) = nicht archiviert.
    static func isArchived(_ t: TripSummary) -> Bool { t.archived == true }

    /// Laufend oder kommend und nicht archiviert: diese Reisen hält die App offline vor (Vorladen, Widget, Erinnerungen).
    static func isActive(_ t: TripSummary, today: String) -> Bool {
        !isArchived(t) && !TripDates.isPast(t, today: today)
    }

    static func activeIds(_ trips: [TripSummary], today: String) -> [String] {
        trips.filter { isActive($0, today: today) }.map(\.id)
    }

    struct Sections: Equatable {
        var upcoming: [TripSummary]
        var past: [TripSummary]
        var archived: [TripSummary]
        /// Vergangen, nicht archiviert und seit über 30 Tagen vorbei: für den Hinweis „Ins Archiv“.
        var old: [TripSummary]
    }

    /// Einteilung der Reiseliste wie Trips.tsx.
    static func sections(_ trips: [TripSummary], today: String) -> Sections {
        let active = trips.filter { !isArchived($0) }
        let upcoming = active.filter { !TripDates.isPast($0, today: today) }.sorted { a, b in
            switch (a.effectiveStartDate, b.effectiveStartDate) {
            case let (x?, y?): return x < y
            case (nil, _?): return false
            case (_?, nil): return true
            default: return a.title.localizedCompare(b.title) == .orderedAscending
            }
        }
        let past = active.filter { TripDates.isPast($0, today: today) }
            .sorted { ($0.effectiveEndDate ?? "") > ($1.effectiveEndDate ?? "") }
        let archived = trips.filter { isArchived($0) }.sorted { ($0.effectiveEndDate ?? "") > ($1.effectiveEndDate ?? "") }
        let limit = monthAgo(today)
        let old = past.filter { t in
            guard let end = t.effectiveEndDate ?? t.effectiveStartDate else { return false }
            return String(end.prefix(10)) < limit
        }
        return Sections(upcoming: upcoming, past: past, archived: archived, old: old)
    }

    /// Tag 30 Tage vor `today` (YYYY-MM-DD).
    static func monthAgo(_ today: String) -> String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd"
        guard let d = f.date(from: String(today.prefix(10))) else { return today }
        return f.string(from: d.addingTimeInterval(-30 * 86_400))
    }

    /// „2 Reisen sind seit über einem Monat vorbei.“
    static func oldHint(_ count: Int) -> String {
        (count == 1 ? "1 Reise ist" : "\(count) Reisen sind") + " seit über einem Monat vorbei."
    }

    static let archiveNote = "Nur für dich ausgeblendet; Mitreisende sehen die Reisen weiter. Keine Erinnerungen, nicht offline auf dem iPhone. Nichts ist gelöscht."

    /// Body für POST /trips/archive.
    static func body(ids: [String], archived: Bool) -> [String: JSONValue] {
        ["tripIds": .array(ids.map { .string($0) }), "archived": .bool(archived)]
    }

    /// Menüpunkt in der Reise: nur bei vergangenen oder archivierten Reisen.
    static func showsMenu(archived: Bool, lastDate: String?, today: String) -> Bool {
        archived || (lastDate.map { String($0.prefix(10)) < today } ?? false)
    }
}

private struct ArchiveResponse: Decodable {}

extension APIClient {
    func setArchived(tripId: String, _ archived: Bool) async throws {
        let _: ArchiveResponse = try await send(archived ? "PUT" : "DELETE", "/api/trips/\(Self.pathID(tripId))/archive")
    }

    func setArchived(tripIds: [String], _ archived: Bool) async throws {
        let _: ArchiveResponse = try await send("POST", "/api/trips/archive", body: TripArchive.body(ids: tripIds, archived: archived))
    }
}

/// Automatisch archivieren (Auftrag 1.4.0, Server 1.3.0, wie `AutoArchive` in Profile.tsx). Der Server archiviert selbst; die App zeigt
/// die Einstellung und räumt Offline-Dateien neu archivierter Reisen weg.
nonisolated enum AutoArchive {
    static let title = "Automatisch ins Archiv, am Tag nach dem letzten Reisetag"
    static let note = "Nur für dich; Mitreisende entscheiden selbst. Im Archiv bleibt alles erhalten (Kosten nachtragen, Rückblick). Holst du eine Reise zurück, bleibt sie draußen."

    /// Fehlt der Wert (älterer Server), gilt an.
    static func isOn(_ s: UserSettings) -> Bool { s.autoArchive ?? true }

    /// `PATCH /me/settings` nur mit `autoArchive`.
    static func body(_ on: Bool) -> [String: JSONValue] { ["autoArchive": .bool(on)] }

    /// Reisen, die in der alten Liste nicht archiviert waren und in der neuen archiviert sind (nur deren Dateien löschen).
    static func newlyArchived(old: [TripSummary], new: [TripSummary]) -> [String] {
        let wasActive = Set(old.filter { !TripArchive.isArchived($0) }.map(\.id))
        return new.filter { TripArchive.isArchived($0) && wasActive.contains($0.id) }.map(\.id)
    }
}

extension AppSession {
    /// Archivieren bzw. zurückholen; beim Archivieren alle Dateien dieser Reisen vom Gerät löschen. Danach Liste neu laden.
    func archive(_ tripIds: [String], _ archived: Bool) async throws {
        if tripIds.count == 1 {
            try await call { try await $0.setArchived(tripId: tripIds[0], archived) }
        } else {
            try await call { try await $0.setArchived(tripIds: tripIds, archived) }
        }
        if archived { for id in tripIds { ResponseCache.removeTrip(id); offlineDocs.removeTrip(id) } }
        _ = try? await fetchTrips()
    }
}

// ENDE Archive.swift
