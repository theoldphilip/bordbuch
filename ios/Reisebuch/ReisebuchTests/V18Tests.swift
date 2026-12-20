//
//  V18Tests.swift
//  ReisebuchTests
//
//  1.8.0: Umstieg in den nächsten Zug (Server 1.9.0).
//

import Foundation
import Testing
@testable import Reisebuch

@MainActor
struct V18Tests {

    @Test func transferTightWithPersonalNeed() {
        let t = TrainTransfer(nextItemId: "b", station: "Bochum Hbf", arrRevised: "2027-03-10T16:23", arrDelay: 6, estimated: false,
                              depRevised: "2027-03-10T16:24", plannedMinutes: 7, minutes: 1, checkedAt: "2027-03-10T14:58:00Z",
                              level: "tight", needMinutes: 10, needNormalMinutes: 5)
        #expect(TrainLiveLogic.transferLine(t) == "⚠️ Umstieg Bochum Hbf: noch 1 min (geplant 7 min, nötig 5 min normal, 10 min persönlich) · Ankunft 16:23 (+6)")
        #expect(TrainLiveLogic.isTransferAlert(t))
    }

    @Test func transferOkAndMissed() {
        let ok = TrainTransfer(station: "Bochum Hbf", arrRevised: "2027-03-10T16:17", arrDelay: 0, estimated: true, depRevised: "2027-03-10T16:24",
                               plannedMinutes: 7, minutes: 7, level: "ok", needMinutes: 5, needNormalMinutes: 5)
        #expect(TrainLiveLogic.transferLine(ok) == "Umstieg Bochum Hbf: noch 7 min (geplant 7 min, nötig 5 min), geschätzt")
        #expect(!TrainLiveLogic.isTransferAlert(ok))
        let missed = TrainTransfer(station: "Bochum Hbf", arrRevised: "2027-03-10T16:31", arrDelay: 14, depRevised: "2027-03-10T16:24",
                                   plannedMinutes: 7, minutes: -7, level: "missed", needMinutes: 5, needNormalMinutes: 5)
        #expect(TrainLiveLogic.transferLine(missed) == "⚠️ Umstieg Bochum Hbf: nicht erreichbar (Ankunft 16:31, Abfahrt 16:24) (geplant 7 min, nötig 5 min)")
    }

    @Test func responseWithoutConnectionsStillDecodes() throws {
        let old = try JSONDecoder().decode(TrainStatusResponse.self, from: Data(#"{"enabled":true,"db":true,"trains":{}}"#.utf8))
        #expect(old.connections == nil)
        let new = try JSONDecoder().decode(TrainStatusResponse.self, from: Data(#"{"trains":{},"connections":{"a":{"station":"Bochum Hbf","minutes":1,"level":"tight","extra":1}}}"#.utf8))
        #expect(new.connections?["a"]?.level == "tight")
    }
}

// ENDE V18Tests.swift
