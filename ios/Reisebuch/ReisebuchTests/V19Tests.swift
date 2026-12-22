//
//  V19Tests.swift
//  ReisebuchTests
//
//  1.9.0: Live-Puffer, nächster Zug, Entschädigung, Zugänge (Server 1.11.0).
//

import Foundation
import Testing
@testable import Reisebuch

@MainActor
struct V19Tests {

    @Test func bufferLine() {
        let b = LiveBuffer(name: "LH 1846", label: "Abflug", arrRevised: "2027-05-08T17:00", arrDelay: 80, estimated: false, target: "2027-05-08T18:30",
                           minutes: 90, level: "tight", needMinutes: 180, needNormalMinutes: 120)
        #expect(LiveBufferLogic.line(b) == "⚠️ Puffer bis Abflug LH 1846 (18:30): 1 h 30 min (nötig 2 h normal, 3 h persönlich) · Ankunft 17:00 (+80)")
        #expect(LiveBufferLogic.isAlert(b))
        let ok = LiveBuffer(name: "Aurora", label: "Alle an Bord", arrDelay: 0, estimated: true, target: "2027-05-08T16:00", minutes: 300,
                            level: "ok", needMinutes: 120, needNormalMinutes: 120)
        #expect(LiveBufferLogic.line(ok) == "Puffer bis Alle an Bord Aurora (16:00): 5 h (nötig 2 h), geschätzt")
    }

    @Test func nextTrains() {
        let missed = TrainTransfer(station: "Bochum Hbf", arrRevised: "2027-03-10T16:31", arrDelay: 14, depRevised: "2027-03-10T16:24", plannedMinutes: 7,
                                   minutes: -7, level: "missed", needMinutes: 5, needNormalMinutes: 5,
                                   alternatives: [NextTrain(train: "ICE 517", time: "2027-03-10T17:02", platform: "6"), NextTrain(train: "ICE 519", time: "2027-03-10T18:02")])
        #expect(TrainLiveLogic.transferLine(missed).hasSuffix("nötig 5 min). Nächster: ICE 517 um 17:02, Gl. 6; danach ICE 519 um 18:02"))
        let cancelled = TrainTransfer(station: "Bochum Hbf", level: "ok", nextCancelled: true)
        #expect(TrainLiveLogic.transferLine(cancelled) == "⚠️ Umstieg Bochum Hbf: Anschlusszug fällt aus")
        #expect(TrainLiveLogic.isTransferAlert(cancelled))
    }

    @Test func claimsAreOptional() throws {
        let old = #"{"currencies":[],"withoutCurrency":[],"missingPrice":[],"due":[],"entries":[]}"#
        #expect(try JSONDecoder().decode(TripCosts.self, from: Data(old.utf8)).claims == nil)
        let new = #"{"currencies":[],"withoutCurrency":[],"missingPrice":[],"due":[],"entries":[],"claims":[{"itemId":"a","status":"open","date":"2027-05-08","title":"x","name":"ICE 1013","kind":"train","reason":"late","delayMinutes":70,"percent":25,"text":"Text.","deadline":"2027-08-08"}]}"#
        let c = try #require(try JSONDecoder().decode(TripCosts.self, from: Data(new.utf8)).claims?.first)
        #expect(c.name == "ICE 1013")
        #expect(ClaimLogic.detail(c).hasPrefix("Text. Spätestens bis "))
    }

    @Test func access() throws {
        let json = #"[{"id":"ab","deviceName":null,"createdAt":"2026-12-20T10:00:00Z","lastUsedAt":"2026-12-21T10:00:00Z","current":true}]"#
        let s = try JSONDecoder().decode([SignIn].self, from: Data(json.utf8))
        #expect(AccessLogic.title(s[0]) == "Ohne Namen · dieses Gerät")
        #expect(!AccessLogic.validName("  ") && AccessLogic.validName("Claude"))
        #expect(!SettingsSection.access.adminOnly)
    }
}

// ENDE V19Tests.swift
