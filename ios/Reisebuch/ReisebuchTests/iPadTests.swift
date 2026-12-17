//
//  iPadTests.swift
//  ReisebuchTests
//
//  Auftrag 1.3.0: LayoutLogic (zweispaltig, Vorwahl der Reise, lesbare Breite, Reiter per Kürzel), Anrufen/Kopieren, Gerätename,
//  großes Widget (höchstens 6), Ziel von Drag & Drop, Ablehnen ab 11 Dateien.
//

import Foundation
import SwiftUI
import Testing
@testable import Reisebuch

@MainActor
struct iPadTests {

    private func trip(_ id: String, _ start: String?, _ end: String?, archived: Bool? = nil) -> TripSummary {
        TripSummary(id: id, title: "Reise \(id)", kind: "city", startDate: start, endDate: end, effectiveStartDate: start,
                    effectiveEndDate: end, role: "owner", ships: nil, memberCount: 1, updatedAt: nil, archived: archived)
    }

    @Test func splitOnlyWhenRegular() {
        #expect(LayoutLogic.split(.regular))
        #expect(!LayoutLogic.split(.compact))
        #expect(!LayoutLogic.split(nil))
    }

    @Test func preselectRunningBeforeComing() {
        let past = trip("p", "2026-11-01", "2026-11-05")
        let running = trip("r", "2026-12-10", "2026-12-20")
        let soon = trip("s", "2027-01-05", "2027-01-10")
        let later = trip("l", "2027-03-01", "2027-03-10")
        let archivedRunning = trip("a", "2026-12-01", "2026-12-31", archived: true)
        #expect(LayoutLogic.preselect([past, later, soon, running, archivedRunning], today: "2026-12-17") == "r")
        #expect(LayoutLogic.preselect([past, later, soon], today: "2026-12-17") == "s")
        #expect(LayoutLogic.preselect([past, archivedRunning], today: "2026-12-17") == nil)
        #expect(LayoutLogic.preselect([], today: "2026-12-17") == nil)
        // Letzter Tag zählt noch als laufend, Zeitanteil wird ignoriert.
        #expect(LayoutLogic.preselect([trip("e", "2026-12-10T08:00", "2026-12-17T22:00"), soon], today: "2026-12-17") == "e")
    }

    @Test func readableMargin() {
        #expect(LayoutLogic.margin(width: 1100) == 200)
        #expect(LayoutLogic.margin(width: 700) == 20)
        #expect(LayoutLogic.margin(width: 400) == 20)
    }

    @Test func tabShortcuts() {
        let city = TripTab.visible(kind: "city", hasCruises: false)
        #expect(LayoutLogic.tab(shortcut: 1, tabs: city) == .timeline)
        #expect(LayoutLogic.tab(shortcut: 2, tabs: city) == .costs)
        #expect(LayoutLogic.tab(shortcut: 5, tabs: city) == .share)
        let cruise = TripTab.visible(kind: "cruise", hasCruises: true)
        #expect(LayoutLogic.tab(shortcut: 2, tabs: cruise) == .cruise)
        #expect(LayoutLogic.tab(shortcut: 0, tabs: city) == nil)
        #expect(LayoutLogic.tab(shortcut: 6, tabs: city) == nil)
    }

    @Test func callOrCopy() {
        #expect(CallLogic.mode(canOpen: true) == .call)
        #expect(CallLogic.mode(canOpen: false) == .copy)
        #expect(CallLogic.copiedText("+41 44 123") == "+41 44 123 kopiert")
    }

    @Test func deviceNameAndLiveActivity() {
        #expect(PushLogic.deviceName(isPad: true) == "iPad-App")
        #expect(PushLogic.deviceName(isPad: false) == "iPhone-App")
        #expect(DeviceInfo.offersLiveActivity(enabled: true, isPad: true))
        #expect(!DeviceInfo.offersLiveActivity(enabled: false, isPad: true))
        #expect(DeviceInfo.offersLiveActivity(enabled: false, isPad: false))
    }

    @Test func largeWidgetAtMostSix() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let ms = WidgetTermin.ms(now)
        let h: Int64 = 3_600_000
        let done = WidgetTermin(start: ms - 3 * h, ende: ms - h, tz: "Europe/Zurich", symbol: "✈️", titel: "vorbei", ort: nil,
                                reise: "R", reiseId: "r")
        let open = (1...8).map { i in
            WidgetTermin(start: ms + Int64(i) * h, ende: ms + Int64(i) * h, tz: "Europe/Zurich", symbol: "🏨", titel: "T\(i)", ort: nil,
                         reise: "R", reiseId: "r")
        }
        let shown = WidgetAuswahl.gross([done] + open, now: now)
        #expect(shown.count == 6)
        #expect(shown.map(\.titel) == ["T1", "T2", "T3", "T4", "T5", "T6"])
        #expect(WidgetAuswahl.gross([done], now: now).isEmpty)
    }

    @Test func dropTargetAndLimit() {
        #expect(DropTarget.of(openTripId: nil) == .inbox)
        #expect(DropTarget.of(openTripId: "t1") == .trip("t1"))
        #expect(InboxUpload.limitError(fileCount: 10) == nil)
        #expect(InboxUpload.limitError(fileCount: 11) == "Höchstens 10 Dateien auf einmal.")
    }
}

// ENDE iPadTests.swift
