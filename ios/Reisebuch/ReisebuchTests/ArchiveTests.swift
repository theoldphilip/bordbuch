//
//  ArchiveTests.swift
//  ReisebuchTests
//
//  Auftrag 0.12.0: Reisen archivieren (Einteilung der Liste, „seit über 30 Tagen“, Auswahl fürs Vorladen/Widget/Orte,
//  Cache-Löschung, Bodies).
//

import Foundation
import Testing
@testable import Reisebuch

@MainActor
struct ArchiveTests {

    private func trip(_ id: String, _ start: String?, _ end: String?, archived: Bool? = nil) -> TripSummary {
        TripSummary(id: id, title: id, kind: "city", startDate: start, endDate: end, effectiveStartDate: start, effectiveEndDate: end,
                    role: "viewer", ships: nil, memberCount: 1, updatedAt: nil, archived: archived)
    }

    private let today = "2027-06-15"

    private var trips: [TripSummary] {
        [trip("kommend", "2027-07-01", "2027-07-10"),
         trip("laufend", "2027-06-10", "2027-06-20"),
         trip("kurz-vorbei", "2027-06-01", "2027-06-05"),
         trip("lange-vorbei", "2027-03-01", "2027-03-10"),
         trip("archiv-alt", "2026-05-01", "2026-05-10", archived: true),
         trip("archiv-kommend", "2027-08-01", "2027-08-05", archived: true),
         trip("ohne-daten", nil, nil)]
    }

    @Test func listSections() {
        let s = TripArchive.sections(trips, today: today)
        #expect(s.upcoming.map(\.id) == ["laufend", "kommend", "ohne-daten"])
        #expect(s.past.map(\.id) == ["kurz-vorbei", "lange-vorbei"])
        #expect(s.archived.map(\.id) == ["archiv-kommend", "archiv-alt"])
        #expect(s.old.map(\.id) == ["lange-vorbei"])
    }

    @Test func overAMonth() {
        #expect(TripArchive.monthAgo("2027-06-15") == "2027-05-16")
        #expect(TripArchive.monthAgo("2027-03-01") == "2027-01-30")
        // genau 30 Tage vorbei: noch nicht, 31 Tage: ja
        let s = TripArchive.sections([trip("a", "2027-05-10", "2027-05-16"), trip("b", "2027-05-10", "2027-05-15")], today: today)
        #expect(s.old.map(\.id) == ["b"])
        #expect(TripArchive.oldHint(1) == "1 Reise ist seit über einem Monat vorbei.")
        #expect(TripArchive.oldHint(2) == "2 Reisen sind seit über einem Monat vorbei.")
    }

    @Test func activeSelectionSkipsArchived() {
        // Vorladen, Widget, Orte, Losgeh, Schiff nehmen dieselbe Auswahl.
        #expect(TripArchive.activeIds(trips, today: today) == ["kommend", "laufend", "ohne-daten"])
        #expect(!TripArchive.isActive(trip("x", "2027-08-01", "2027-08-05", archived: true), today: today))
        #expect(TripArchive.isActive(trip("x", "2027-08-01", "2027-08-05", archived: false), today: today))
    }

    @Test func unknownArchivedIsNotArchived() throws {
        let json = #"[{"id":"t1","title":"Alt","effectiveEndDate":"2027-07-01"},{"id":"t2","title":"Neu","archived":true,"archivedAt":"2027-06-01T10:00:00Z"}]"#
        let list = try APIClient.decode([TripSummary].self, from: Data(json.utf8))
        #expect(list[0].archived == nil && !TripArchive.isArchived(list[0]))
        #expect(TripArchive.isArchived(list[1]))
        let detail = try APIClient.decode(TripDetail.self, from: Data(#"{"role":"owner","cruises":[],"archived":true}"#.utf8))
        #expect(detail.archived == true)
    }

    @Test func bodies() {
        #expect(TripArchive.body(ids: ["a", "b"], archived: true)
                == ["tripIds": .array([.string("a"), .string("b")]), "archived": .bool(true)])
        #expect(TripArchive.body(ids: ["a"], archived: false)["archived"] == .bool(false))
    }

    @Test func menuOnlyForPastOrArchived() {
        #expect(TripArchive.showsMenu(archived: false, lastDate: "2027-06-14", today: today))
        #expect(!TripArchive.showsMenu(archived: false, lastDate: "2027-06-15", today: today))
        #expect(!TripArchive.showsMenu(archived: false, lastDate: nil, today: today))
        #expect(TripArchive.showsMenu(archived: true, lastDate: "2027-09-01", today: today))
    }

    @Test func archivingRemovesTripFiles() {
        let id = "archivtest-\(UUID().uuidString)"
        let other = "archivtest-\(UUID().uuidString)"
        for p in ResponseCache.perTripPrefixes {
            ResponseCache.save(Data("{}".utf8), as: ResponseCache.file(p, id))
            ResponseCache.save(Data("{}".utf8), as: ResponseCache.file(p, other))
        }
        ResponseCache.removeTrip(id)
        let names = ResponseCache.fileNames()
        #expect(!names.contains { $0.contains(id) })
        #expect(names.filter { $0.contains(other) }.count == ResponseCache.perTripPrefixes.count)
        ResponseCache.removeTrip(other)
        #expect(!ResponseCache.fileNames().contains { $0.contains(other) })
    }
}

// ENDE ArchiveTests.swift
