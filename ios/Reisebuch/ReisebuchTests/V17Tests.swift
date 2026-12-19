//
//  V17Tests.swift
//  ReisebuchTests
//
//  1.7.0: Live-Zugstatus, Fristen, Pass, Home Assistant, Systemstatus.
//

import Foundation
import Testing
@testable import Reisebuch

@MainActor
struct V17Tests {

    private let utc = TimeZone(identifier: "UTC")!

    // MARK: Zugstatus

    @Test func trainLineDelayAndPlatform() {
        let l = TrainLive(provider: "db", depScheduled: "2027-05-08T14:32", depRevised: "2027-05-08T14:44", delayMinutes: 12,
                          cancelled: false, platform: "9", platformPlanned: "7", messages: ["Reparatur am Zug"],
                          checkedAt: "2027-05-08T14:20:00.000Z")
        #expect(TrainLiveLogic.line(l, tz: utc) == "Live: +12 min, Abfahrt 14:44, Gleis 9 (statt 7), Reparatur am Zug · Stand 14:20 (Deutsche Bahn)")
        #expect(TrainLiveLogic.isAlert(l))
    }

    @Test func trainLineOnTimeAndCancelled() {
        let ok = TrainLive(provider: "sbb", delayMinutes: 2, platform: "7", platformPlanned: "7", checkedAt: "2027-05-08T14:20:00Z")
        #expect(TrainLiveLogic.line(ok, tz: utc) == "Live: pünktlich, Gleis 7 · Stand 14:20 (SBB)")
        #expect(!TrainLiveLogic.isAlert(ok))
        let gone = TrainLive(provider: "db", delayMinutes: 0, cancelled: true, platform: "7", checkedAt: "2027-05-08T14:20:00Z")
        #expect(TrainLiveLogic.line(gone, tz: utc).hasPrefix("Live: fällt aus ·"))
        #expect(TrainLiveLogic.isAlert(gone))
        #expect(!TrainLiveLogic.isAlert(TrainLive(delayMinutes: 4)))
        #expect(TrainLiveLogic.isAlert(TrainLive(delayMinutes: 5)))
    }

    @Test func trainShows() {
        #expect(TrainLiveLogic.shows(TrainLive(checkedAt: "x"), past: false))
        #expect(!TrainLiveLogic.shows(TrainLive(checkedAt: "x"), past: true))
        #expect(!TrainLiveLogic.shows(TrainLive(), past: false))
        #expect(!TrainLiveLogic.shows(nil, past: false))
    }

    @Test func trainResponseDecodes() throws {
        let json = #"{"enabled":true,"db":false,"trains":{"i1":{"provider":"sbb","delayMinutes":7,"platform":"3","checkedAt":"2027-05-08T14:20:00Z","neu":1}}}"#
        let r = try APIClient.decode(TrainStatusResponse.self, from: Data(json.utf8))
        #expect(r.enabled == true)
        #expect(r.trains?["i1"]?.delayMinutes == 7)
    }

    // MARK: Fristen und Pass

    @Test func deadlineDate() {
        #expect(DeadlineLogic.date("2027-03-01") == "2027-03-01")
        #expect(DeadlineLogic.date("2027-03-01T18:00") == "2027-03-01")
        #expect(DeadlineLogic.date("bald") == nil)
        #expect(DeadlineLogic.date(nil) == nil)
        #expect(DeadlineLogic.offered(type: "hotel"))
        #expect(!DeadlineLogic.offered(type: "note"))
        #expect(!DeadlineLogic.offered(type: "expense"))
    }

    @Test func passportBody() {
        #expect(DeadlineLogic.passportBody("2030-01-31")["passportExpiry"] == .string("2030-01-31"))
        #expect(DeadlineLogic.passportBody(nil)["passportExpiry"] == .null)
        #expect(DeadlineLogic.passportBody("")["passportExpiry"] == .null)
    }

    // MARK: Home Assistant

    @Test func haValid() {
        #expect(HaLogic.valid("http://homeassistant.local:8123/api/webhook/reisebuch_abc123"))
        #expect(HaLogic.valid(" https://10.0.0.5:8123/api/webhook/ABCDEFGH "))
        #expect(!HaLogic.valid("http://ha:8123/api/webhook/kurz"))
        #expect(!HaLogic.valid("http://ha:8123/api/services/x"))
        #expect(!HaLogic.valid("ftp://ha/api/webhook/abcdefgh"))
    }

    @Test func haStatusText() {
        #expect(HaLogic.statusText(HaConfig(configured: false, webhookHint: nil, lastAt: nil, lastOk: nil, lastError: nil)) == "Nicht eingerichtet.")
        let ok = HaConfig(configured: true, webhookHint: "…/api/webhook/re…23", lastAt: "2026-12-19T10:00:00Z", lastOk: true, lastError: nil)
        #expect(HaLogic.statusText(ok) == "Eingerichtet: …/api/webhook/re…23. Letzte Meldung angenommen.")
        let bad = HaConfig(configured: true, webhookHint: "h", lastAt: "2026-12-19T10:00:00Z", lastOk: false, lastError: "HTTP 404")
        #expect(HaLogic.statusText(bad) == "Eingerichtet: h. Fehler: HTTP 404")
    }

    // MARK: Systemstatus und Einstellungen

    @Test func statusLines() {
        #expect(StatusLogic.trainLine(nil) == nil)
        #expect(StatusLogic.trainLine(AdminStatus.Train(db: true)) == "Live-Zugstatus: Schweiz an, Deutsche Bahn an")
        #expect(StatusLogic.trainLine(AdminStatus.Train(db: false)) == "Live-Zugstatus: Schweiz an, Deutsche Bahn aus (kein Zugang)")
        #expect(StatusLogic.haLine(nil, present: false) == nil)
        #expect(StatusLogic.haLine(nil, present: true)?.text == "Home Assistant: aus")
        let bad = StatusLogic.haLine(AdminStatus.HomeAssistant(lastAt: nil, ok: false, error: "Zeitüberschreitung"), present: true)
        #expect(bad?.warn == true)
        #expect(bad?.text.contains("Zeitüberschreitung") == true)
        #expect(StatusLogic.haLine(AdminStatus.HomeAssistant(ok: true), present: true)?.text == "Home Assistant: eingerichtet")
    }

    @Test func settingsSectionsAdminOnly() {
        #expect(SettingsSection.visible(isAdmin: true).contains(.trainStatus))
        #expect(SettingsSection.visible(isAdmin: true).contains(.homeAssistant))
        #expect(!SettingsSection.visible(isAdmin: false).contains(.trainStatus))
        #expect(!SettingsSection.visible(isAdmin: false).contains(.homeAssistant))
    }
}

// ENDE V17Tests.swift
