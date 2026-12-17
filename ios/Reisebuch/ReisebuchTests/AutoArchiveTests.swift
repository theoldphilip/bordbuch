//
//  AutoArchiveTests.swift
//  ReisebuchTests
//
//  Auftrag 1.4.0: Einstellung `autoArchive` (fehlt = an), PATCH nur mit `autoArchive`, „neu archiviert“ beim Vergleich der Listen.
//

import Foundation
import Testing
@testable import Reisebuch

struct AutoArchiveTests {

    private let base = #"{"pace":{"enabled":false,"factor":1.5,"extraMinutes":0},"notifications":{"enabled":true,"boarding":true,"boardingLead":60,"excursion":true,"excursionLead":30,"transport":true,"transportLead":60,"flightLead":120,"infoChange":true}"#

    private func trip(_ id: String, archived: Bool?) -> TripSummary {
        TripSummary(id: id, title: id, kind: "city", startDate: "2026-12-01", endDate: "2026-12-05", effectiveStartDate: "2026-12-01",
                    effectiveEndDate: "2026-12-05", role: "owner", ships: nil, memberCount: 1, updatedAt: nil, archived: archived)
    }

    @Test func decodeAutoArchive() throws {
        let missing = try APIClient.decode(UserSettings.self, from: Data((base + "}").utf8))
        #expect(missing.autoArchive == nil)
        #expect(AutoArchive.isOn(missing))
        let off = try APIClient.decode(UserSettings.self, from: Data((base + #","autoArchive":false}"#).utf8))
        #expect(!AutoArchive.isOn(off))
        let on = try APIClient.decode(UserSettings.self, from: Data((base + #","autoArchive":true}"#).utf8))
        #expect(AutoArchive.isOn(on))
    }

    @Test func patchBodyOnlyAutoArchive() {
        #expect(AutoArchive.body(false) == ["autoArchive": .bool(false)])
        #expect(AutoArchive.body(true) == ["autoArchive": .bool(true)])
    }

    @Test func newlyArchived() {
        let old = [trip("a", archived: false), trip("b", archived: nil), trip("c", archived: true), trip("d", archived: false)]
        let new = [trip("a", archived: true), trip("b", archived: true), trip("c", archived: true), trip("d", archived: false),
                   trip("e", archived: true)]
        // a und b neu archiviert; c war es schon, d nicht, e war vorher nicht da.
        #expect(AutoArchive.newlyArchived(old: old, new: new) == ["a", "b"])
        #expect(AutoArchive.newlyArchived(old: [], new: new).isEmpty)
        #expect(AutoArchive.newlyArchived(old: new, new: new).isEmpty)
    }
}

// ENDE AutoArchiveTests.swift
