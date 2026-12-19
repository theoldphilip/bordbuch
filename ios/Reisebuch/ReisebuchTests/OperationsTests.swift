//
//  OperationsTests.swift
//  ReisebuchTests
//
//  Auftrag 1.0.0: „Keine Kosten / nicht stattgefunden“ im Kosten-Interview, Anzeige costNone/costIncluded, Systemstatus
//  (Dekodieren, Ablauf-Hervorhebung, Link /settings/status) und Dateiname des Exports.
//

import Foundation
import Testing
@testable import Reisebuch

@MainActor
struct OperationsTests {

    private func question(_ target: String, currency: String? = nil) -> CostQuestion {
        CostQuestion(target: target, id: "x", type: target == "cruise" ? "cruise" : "flight", title: "LX 1234", date: "2027-07-01",
                     missing: ["cost", "currency", "paymentStatus"],
                     current: CostCurrent(cost: nil, currency: currency, paymentStatus: nil, paidAmount: nil, dueDate: nil),
                     provider: nil, confirmation: nil)
    }

    // MARK: Kosten-Interview

    @Test func noneBodyForItemKeepsDetails() {
        let details: [String: JSONValue] = ["gate": .string("B12"), "checkinHours": .number(24), "seat": .null]
        let body = InterviewLogic.noneBody(question("item"), details: details, lastCurrency: "CHF")
        #expect(body.keys.sorted() == ["details"])
        guard case let .object(d)? = body["details"] else { Issue.record("details fehlt"); return }
        #expect(d["costNone"] == .bool(true))
        #expect(d["gate"] == .string("B12"))
        #expect(d["checkinHours"] == .number(24))
        #expect(d["seat"] == .null)
        #expect(d.count == 4)
    }

    @Test func noneBodyForCruiseIsZeroAndPaid() {
        let body = InterviewLogic.noneBody(question("cruise"), details: [:], lastCurrency: "CHF")
        #expect(body["cost"] == .number(0))
        #expect(body["currency"] == .string("CHF"))
        #expect(body["paymentStatus"] == .string("paid"))
        #expect(body["paidAmount"] == .null)
        #expect(body["dueDate"] == .null)
        #expect(body["details"] == nil)
        let own = InterviewLogic.noneBody(question("cruise", currency: "USD"), details: [:], lastCurrency: "CHF")
        #expect(own["currency"] == .string("USD"))
    }

    @Test func noneButtonOnlyWithoutPrice() {
        #expect(InterviewLogic.showsNone(question("item")))
        #expect(InterviewLogic.showsNone(question("cruise")))
        let onlyDue = CostQuestion(target: "item", id: "y", type: "hotel", title: "Hotel", date: nil, missing: ["dueDate"],
                                   current: CostCurrent(cost: 100, currency: "EUR", paymentStatus: "open", paidAmount: nil, dueDate: nil),
                                   provider: nil, confirmation: nil)
        #expect(!InterviewLogic.showsNone(onlyDue))
        #expect(InterviewLogic.lastCurrency([question("item"), onlyDue]) == "EUR")
        #expect(InterviewLogic.lastCurrency([question("item")]) == "EUR")
        #expect(InterviewLogic.lastCurrency([question("item", currency: "CHF")]) == "CHF")
    }

    @Test func costMarkerText() {
        #expect(CostMarker.text(["costNone": .bool(true)]) == "keine Kosten")
        #expect(CostMarker.text(["costIncluded": .bool(true)]) == "in anderem Preis enthalten")
        #expect(CostMarker.text(["costNone": .bool(false)]) == nil)
        #expect(CostMarker.text([:]) == nil)
        #expect(CostMarker.text(nil) == nil)
    }

    // MARK: Systemstatus

    @Test func decodeFullStatus() throws {
        let json = """
        {"version":"1.0.0","builtAt":"2026-12-16T08:00:00.000Z","startedAt":"2026-12-16T08:01:00.000Z","schema":16,
         "counts":{"users":3,"trips":12,"documents":80},
         "backup":{"latest":"bordbuch-2026-12-16.db","check":{"at":"2026-12-16T03:00:00.000Z","file":"bordbuch-2026-12-16.db","ok":true,"message":"in Ordnung, 12 Reisen","trips":12,"size":5242880}},
         "storage":{"database":5242880,"uploads":{"files":80,"bytes":104857600},"backups":{"files":14,"bytes":73400320},"diskFree":2000000000000,"diskTotal":4000000000000},
         "expiries":[{"kind":"certificate","label":"Zertifikat","date":"2029-02-22","daysLeft":800,"action":"Neu erzeugen"},
                     {"kind":"appProfile","label":"Signatur der iPhone-App","date":"2027-11-01","daysLeft":320,"action":"Neu signieren lassen"}],
         "ai":{"active":["Claude","ChatGPT"],"costThisMonth":1.234,"costComplete":true},
         "flight":{"configured":true,"used":40,"limit":380},
         "push":{"apns":true,"webDevices":2,"appDevices":3},
         "problems":[{"at":"2026-12-16T09:00:00.000Z","level":"error","message":"Kaputt"}],
         "neuesFeld":1}
        """
        let s = try APIClient.decode(AdminStatus.self, from: Data(json.utf8))
        #expect(s.version == "1.0.0")
        #expect(s.counts?.trips == 12)
        #expect(s.backup?.check?.ok == true)
        #expect(s.storage?.uploads?.files == 80)
        #expect(s.expiries?.count == 2)
        #expect(StatusLogic.appProfile(s) == "2027-11-01")
        #expect(s.problems?.first?.level == "error")
        #expect(StatusLogic.storageLine(s.storage) == "Datenbank 5,2 MB, Dokumente 80 (104,9 MB), Backups 14 (73,4 MB)")
        #expect(StatusLogic.size(s.storage?.diskFree) == "2,0 TB")
        #expect(!StatusLogic.lowDisk(s.storage))
        #expect(StatusLogic.aiLine(s.ai) == "KI: Claude → ChatGPT · diesen Monat ca. 1,23 $")
        #expect(StatusLogic.flightLine(s.flight) == "Live-Flugstatus: an, 40 von 380 API-Einheiten")
        #expect(StatusLogic.pushLine(s.push) == "Push: Web 2 Geräte, iPhone-App 3 Geräte")
    }

    @Test func decodeSparseStatus() throws {
        let json = """
        {"version":"1.0.0","storage":{"database":1000000,"diskFree":null,"diskTotal":null},"backup":{"latest":null,"check":null},
         "expiries":[{"kind":"appProfile","label":"Signatur der iPhone-App","date":null,"daysLeft":null}],"problems":[]}
        """
        let s = try APIClient.decode(AdminStatus.self, from: Data(json.utf8))
        #expect(s.storage?.diskFree == nil)
        #expect(s.problems == [])
        #expect(s.backup?.latest == nil)
        #expect(s.counts == nil)
        #expect(StatusLogic.appProfile(s) == nil)
        #expect(StatusLogic.expiryText(s.expiries![0]) == "unbekannt")
        #expect(!StatusLogic.warns(s.expiries![0]))
        #expect(!StatusLogic.lowDisk(s.storage))
        #expect(StatusLogic.countsLine(s.counts) == "0 Konten, 0 Reisen, 0 Dokumente")
        #expect(StatusLogic.aiLine(nil) == "KI: aus · diesen Monat ca. 0,00 $")
        #expect(StatusLogic.pushLine(nil) == "Push: Web 0 Geräte, iPhone-App aus (kein APNs-Schlüssel)")
        let empty = try APIClient.decode(AdminStatus.self, from: Data("{}".utf8))
        #expect(empty == AdminStatus())
    }

    @Test func expiryWarnsWithin60Days() {
        let e60 = AdminStatus.Expiry(kind: "certificate", label: "Zertifikat", date: "2027-02-14", daysLeft: 60, action: "x")
        let e61 = AdminStatus.Expiry(kind: "certificate", label: "Zertifikat", date: "2027-02-15", daysLeft: 61, action: "x")
        let past = AdminStatus.Expiry(kind: "appProfile", label: "App", date: "2026-12-01", daysLeft: -15, action: "x")
        #expect(StatusLogic.warns(e60))
        #expect(!StatusLogic.warns(e61))
        #expect(StatusLogic.warns(past))
        #expect(StatusLogic.expiryText(e60) == "14.02.2027 (noch 60 Tage)")
        #expect(StatusLogic.lowDisk(AdminStatus.Storage(diskFree: 5, diskTotal: 100)))
        #expect(StatusLogic.expiriesBody("2027-11-01") == ["appProfile": .string("2027-11-01")])
        #expect(StatusLogic.expiriesBody(nil) == ["appProfile": .null])
    }

    @Test func statusLinkOpensSection() {
        let r = SettingsLink.parse("/settings/status")
        #expect(r.open)
        #expect(r.section == .status)
        #expect(SettingsSection.status.adminOnly)
        #expect(!SettingsSection.visible(isAdmin: false).contains(.status))
        let order = SettingsSection.visible(isAdmin: true)
        #expect(order.firstIndex(of: .status) == order.firstIndex(of: .homeAssistant)! + 1)
    }

    // MARK: Export

    @Test func exportFilename() {
        var c = DateComponents()
        c.year = 2026; c.month = 12; c.day = 16; c.hour = 23; c.minute = 30
        c.timeZone = TimeZone(identifier: "Europe/Zurich")
        let date = Calendar(identifier: .gregorian).date(from: c)!
        #expect(ExportLogic.filename(date, timeZone: TimeZone(identifier: "Europe/Zurich")!) == "Reisebuch-Export-2026-12-16.zip")
        #expect(ExportLogic.progressText(received: 50, expected: 100).hasPrefix("50 % von"))
        #expect(ExportLogic.progressText(received: 2_000_000, expected: -1).hasSuffix("geladen"))
    }
}

// ENDE OperationsTests.swift
