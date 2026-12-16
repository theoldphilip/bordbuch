//
//  MailTests.swift
//  ReisebuchTests
//
//  Auftrag 1.1.0: Posteingang (Dekodieren, Texte, Reiseauswahl, Bodies), eigene Adressen (PATCH nur mailAddresses), Postfach-Einstellungen,
//  Systemstatus mit und ohne `mail`, Mitteilung mit `url` "/".
//

import Foundation
import Testing
@testable import Reisebuch

@MainActor
struct MailTests {

    private func trip(_ id: String, role: String, archived: Bool? = nil) -> TripSummary {
        TripSummary(id: id, title: "Reise \(id)", kind: "cruise", startDate: "2027-07-01", endDate: "2027-07-10", effectiveStartDate: "2027-07-01",
                    effectiveEndDate: "2027-07-10", role: role, ships: nil, memberCount: 1, updatedAt: nil, archived: archived)
    }

    private let inboxJSON = """
    [{"id":"m1","subject":"Ihre Buchung","receivedAt":"2026-12-16T09:05:00.000Z","status":"analyzed","error":null,
      "files":["Ihre Buchung.txt","Bestaetigung.pdf"],"summary":"Flug ZRH–HAM","proposals":2,"suggestedTripTitle":"Hamburg",
      "cruise":false,"candidates":[{"id":"t2","title":"Reise t2"},{"id":"t3","title":"Reise t3"}]},
     {"id":"m2","subject":"Hotel","receivedAt":"2026-12-16T09:06:00.000Z","status":"stored","error":null,"files":["Hotel.txt"],
      "summary":null,"proposals":0,"suggestedTripTitle":null,"cruise":false,"candidates":[]},
     {"id":"m3","subject":"Kaputt","receivedAt":"2026-12-16T09:07:00.000Z","status":"failed","error":"KI nicht erreichbar","files":[],
      "summary":null,"proposals":0,"suggestedTripTitle":null,"cruise":false,"candidates":[]},
     {"id":"m4","subject":"Neu","receivedAt":"2026-12-16T09:08:00.000Z","status":"pending","error":null,"files":["Neu.txt"],
      "summary":null,"proposals":0,"suggestedTripTitle":null,"cruise":true,"candidates":[{"id":"t1","title":"Reise t1"}],"neu":1}]
    """

    // MARK: Posteingang

    @Test func decodeInboxAllStatuses() throws {
        let mails = try APIClient.decode([InboxMail].self, from: Data(inboxJSON.utf8))
        #expect(mails.map(\.status) == ["analyzed", "stored", "failed", "pending"])
        #expect(MailLogic.statusText(mails[0]) == "Flug ZRH–HAM · 2 Vorschläge")
        #expect(MailLogic.detailLine(mails[0]) == "passt zu 2 Reisen · Ihre Buchung.txt, Bestaetigung.pdf")
        #expect(MailLogic.newTripLabel(mails[0]) == "+ Neue Reise „Hamburg“")
        #expect(MailLogic.statusText(mails[1]) == "Nicht von der KI gelesen (KI aus).")
        #expect(mails[1].candidates == [])
        #expect(mails[1].suggestedTripTitle == nil)
        #expect(MailLogic.newTripLabel(mails[1]) == "+ Neue Reise")
        #expect(MailLogic.preselected(mails[1]) == "")
        #expect(MailLogic.statusText(mails[2]) == "Nicht gelesen: KI nicht erreichbar")
        #expect(MailLogic.isError(mails[2]))
        #expect(MailLogic.detailLine(mails[2]) == "")
        #expect(MailLogic.statusText(mails[3]) == "Wird gerade gelesen…")
        #expect(!MailLogic.hasActions(mails[3]))
        #expect(MailLogic.hasActions(mails[0]))
        #expect(MailLogic.detailLine(mails[3]) == "Neu.txt")
        let one = InboxMail(id: "x", status: "analyzed", summary: "Hotel", proposals: 1)
        #expect(MailLogic.statusText(one) == "Hotel · 1 Vorschlag")
    }

    @Test func tripChoiceOrder() throws {
        let mails = try APIClient.decode([InboxMail].self, from: Data(inboxJSON.utf8))
        let trips = [trip("t1", role: "owner"), trip("t2", role: "editor"), trip("t3", role: "owner"), trip("t4", role: "viewer"),
                     trip("t5", role: "owner", archived: true), trip("t6", role: "editor")]
        #expect(MailLogic.options(mails[0], trips: trips).map(\.id) == ["t2", "t3", "t1", "t6"])
        #expect(MailLogic.preselected(mails[0]) == "t2")
        #expect(MailLogic.options(mails[1], trips: trips).map(\.id) == ["t1", "t2", "t3", "t6"])
    }

    @Test func actionBodiesAndReview() {
        #expect(MailLogic.assignBody(tripId: "t2") == ["tripId": .string("t2")])
        #expect(MailLogic.newTripBody.isEmpty)
        let r = MailAssignResult(tripId: "t2", documentId: "d1")
        #expect(MailLogic.reviewDocument(InboxMail(id: "a", status: "analyzed"), r) == "d1")
        #expect(MailLogic.reviewDocument(InboxMail(id: "b", status: "stored"), r) == nil)
    }

    // MARK: Eigene Adressen

    @Test func addressesBodyOnlyMailAddresses() throws {
        let body = MailLogic.addressesBody(["a@example.com", "b@example.com"])
        #expect(body.keys.sorted() == ["mailAddresses"])
        #expect(body["mailAddresses"] == .array([.string("a@example.com"), .string("b@example.com")]))
        #expect(MailLogic.addressesBody([]) == ["mailAddresses": .array([])])
        var list = MailLogic.add(" a@example.com, B@example.com ; a@example.com", to: [])
        #expect(list == ["a@example.com", "B@example.com"])
        list = MailLogic.add("b@example.com c@x.de d@x.de e@x.de f@x.de", to: list)
        #expect(list == ["a@example.com", "B@example.com", "c@x.de", "d@x.de", "e@x.de"])
        let s = try APIClient.decode(UserSettings.self, from: Data("""
        {"pace":{"enabled":false,"factor":1.5,"extraMinutes":0},"notifications":{"enabled":true,"boarding":true,"boardingLead":60,"excursion":true,"excursionLead":30,"transport":true,"transportLead":60,"flightLead":120,"infoChange":true},"mailAddresses":["a@example.com"]}
        """.utf8))
        #expect(s.mailAddresses == ["a@example.com"])
    }

    // MARK: Postfach

    @Test func decodeMailConfig() throws {
        let env = try APIClient.decode(MailConfig.self, from: Data("""
        {"enabled":true,"fromEnv":true,"address":"reisen@example.org","host":"imap.example.org","port":993,"secure":true,"user":"reisen",
         "folder":"INBOX","hasPassword":true,"status":{"lastPoll":null,"lastError":null,"lastResult":null}}
        """.utf8))
        #expect(env.fromEnv == true)
        #expect(env.status?.lastResult == nil)
        #expect(MailLogic.stateLine(env) == "Eingerichtet (aus der .env): reisen@example.org.")
        let off = try APIClient.decode(MailConfig.self, from: Data("""
        {"enabled":false,"fromEnv":false,"address":null,"host":"","port":993,"secure":true,"user":"","folder":"INBOX","hasPassword":false,
         "status":{"lastPoll":null,"lastError":"Login failed","lastResult":null}}
        """.utf8))
        #expect(MailLogic.stateLine(off) == "Nicht eingerichtet.")
        #expect(off.status?.lastError == "Login failed")
        var f = MailLogic.Form(off)
        #expect(!MailLogic.canSave(f, hasPassword: false))
        f.host = " imap.example.org "
        f.user = "reisen"
        #expect(!MailLogic.canSave(f, hasPassword: false))
        #expect(MailLogic.canSave(f, hasPassword: true))
        var body = MailLogic.configBody(f)
        #expect(body["password"] == nil)
        #expect(body["host"] == .string("imap.example.org"))
        #expect(body["port"] == .number(993))
        #expect(body["address"] == .null)
        f.password = "geheim"
        f.port = "143"
        f.folder = ""
        body = MailLogic.configBody(f)
        #expect(body["password"] == .string("geheim"))
        #expect(body["port"] == .number(143))
        #expect(body["folder"] == .string("INBOX"))
    }

    @Test func statusWithAndWithoutMail() throws {
        let without = try APIClient.decode(AdminStatus.self, from: Data(#"{"version":"1.0.0"}"#.utf8))
        #expect(without.mail == nil)
        #expect(StatusLogic.mailLine(without.mail) == nil)
        let with = try APIClient.decode(AdminStatus.self, from: Data("""
        {"version":"1.1.0","mail":{"configured":true,"lastPoll":null,"lastError":"Login failed"}}
        """.utf8))
        #expect(StatusLogic.mailLine(with.mail) == "Postfach für Buchungen: an ⚠️ Login failed")
        #expect(StatusLogic.mailLine(AdminStatus.MailState(configured: false)) == "Postfach für Buchungen: aus")
    }

    // MARK: Mitteilung

    @Test func rootURLOpensList() {
        #expect(PushLogic.opensList("/"))
        #expect(!PushLogic.opensList("/trips/abc"))
        #expect(!PushLogic.opensList(nil))
        #expect(!SettingsLink.parse("/").open)
        #expect(PushLogic.tripId(fromPath: "/") == nil)
        #expect(SettingsLink.parse("/settings/mail").section == .mail)
        #expect(SettingsSection.mail.adminOnly)
        let order = SettingsSection.visible(isAdmin: true)
        #expect(order.firstIndex(of: .mail) == order.firstIndex(of: .ai)! + 1)
    }
}

// ENDE MailTests.swift
