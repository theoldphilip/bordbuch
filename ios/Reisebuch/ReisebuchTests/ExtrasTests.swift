//
//  ExtrasTests.swift
//  ReisebuchTests
//
//  Auftrag 0.13.0: Offline-Dokumente, Bordzeit, Sprungziele des Bereit-Checks, Kosten-Interview, Suche offline, Kopie-Body,
//  pkpass-Erkennung, Notfall-Cache.
//

import Foundation
import Testing
@testable import Reisebuch

@MainActor
struct ExtrasTests {

    private let today = "2027-06-15"

    private func trip(_ id: String, _ start: String, _ end: String, archived: Bool? = nil) -> TripSummary {
        TripSummary(id: id, title: "Reise \(id)", kind: "cruise", startDate: start, endDate: end, effectiveStartDate: start,
                    effectiveEndDate: end, role: "owner", ships: nil, memberCount: 1, updatedAt: nil, archived: archived)
    }

    private func doc(_ id: String, size: Int?, itemId: String? = nil, name: String = "Bordkarte.pdf", mime: String? = "application/pdf") -> Reisebuch.Attachment {
        Reisebuch.Attachment(id: id, tripId: nil, itemId: itemId, filename: name, mime: mime, size: size, createdAt: "2027-05-01T10:00:00Z",
                   analysisStatus: nil, analysisError: nil)
    }

    private func detail(_ docs: [Reisebuch.Attachment]) -> TripDetail {
        TripDetail(role: "owner", cruises: [], attachments: docs)
    }

    // MARK: Offline-Dokumente

    @Test func offlineDocsSelection() {
        let trips = [trip("kommend", "2027-07-01", "2027-07-10"), trip("vorbei", "2027-05-01", "2027-05-10"),
                     trip("archiv", "2027-08-01", "2027-08-05", archived: true)]
        let details = ["kommend": detail([doc("a", size: 10)]), "vorbei": detail([doc("b", size: 10)]),
                       "archiv": detail([doc("c", size: 10)])]
        let w = OfflineDocsLogic.wanted(trips: trips, details: details, today: today)
        #expect(w.map(\.attachment.id) == ["a"])
        #expect(w.first?.tripId == "kommend")
    }

    @Test func offlineDocsPlan() {
        let wanted = [(tripId: "t", attachment: doc("a", size: 10)), (tripId: "t", attachment: doc("b", size: 20)),
                      (tripId: "t", attachment: doc("n", size: 5))]
        let have = [OfflineDoc(id: "a", tripId: "t", filename: "x", size: 10, mime: nil),
                    OfflineDoc(id: "b", tripId: "t", filename: "x", size: 19, mime: nil),       // andere Größe → neu
                    OfflineDoc(id: "weg", tripId: "t", filename: "x", size: 1, mime: nil)]      // gelöscht → entfernen
        let p = OfflineDocsLogic.plan(wanted: wanted, have: have)
        #expect(p.load.map(\.attachment.id) == ["b", "n"])
        #expect(p.remove == ["weg"])
        #expect(OfflineDocsLogic.isOffline(doc("a", size: 10), have: have))
        #expect(!OfflineDocsLogic.isOffline(doc("b", size: 20), have: have))
        #expect(OfflineDocsLogic.missing([doc("a", size: 10), doc("b", size: 20), doc("n", size: 5)], have: have) == 2)
    }

    @Test func offlineDocStoreRemoves() throws {
        let t1 = "test-\(UUID().uuidString)", t2 = "test-\(UUID().uuidString)"
        let d1 = OfflineDoc(id: "\(t1)-a", tripId: t1, filename: "a.pdf", size: 3, mime: nil)
        let d2 = OfflineDoc(id: "\(t2)-b", tripId: t2, filename: "b.pdf", size: 3, mime: nil)
        try OfflineDocStore.store(Data("abc".utf8), for: d1)
        try OfflineDocStore.store(Data("abc".utf8), for: d2)
        #expect(OfflineDocStore.localURL(d1.id) != nil)
        OfflineDocStore.removeTrip(t1)                      // Archivieren
        #expect(OfflineDocStore.localURL(d1.id) == nil)
        #expect(!FileManager.default.fileExists(atPath: OfflineDocStore.fileURL(d1.id).path))
        #expect(OfflineDocStore.localURL(d2.id) != nil)
        OfflineDocStore.remove([d2.id])
        #expect(OfflineDocStore.localURL(d2.id) == nil)
    }

    // MARK: Bordzeit

    @Test func shipClock() {
        #expect(ShipClock.clock("17:30", offset: 60) == "18:30")
        #expect(ShipClock.clock("23:30", offset: 60) == "00:30")
        #expect(ShipClock.clock("00:15", offset: -30) == "23:45")
        #expect(ShipClock.line(allAboard: "17:30", offset: 60) == "Bordzeit 18:30 = Alle an Bord 17:30 Ortszeit")
        #expect(ShipClock.line(allAboard: "17:30", offset: nil) == nil)
        #expect(ShipClock.line(allAboard: "17:30", offset: 0) == nil)
        #expect(ShipClock.line(allAboard: nil, offset: 60) == nil)
        #expect(ShipClock.both("17:30", offset: 60) == "17:30 Ortszeit (Bordzeit 18:30)")
        #expect(ShipClock.both("17:30", offset: nil) == "17:30")
        #expect(ShipClock.label(0) == "wie Ortszeit")
        #expect(ShipClock.label(60) == "+1 h gegenüber Ortszeit")
        #expect(ShipClock.label(-30) == "−0,5 h gegenüber Ortszeit")
        #expect(ShipClock.label(90) == "+1,5 h gegenüber Ortszeit")
    }

    @Test func shipReminderNamesBothTimes() throws {
        let day = #"{"date": "2027-05-09", "cruiseDay": {"id": "d1", "date": "2027-05-09", "kind": "port", "portName": "Neapel", "timezone": "Europe/Rome", "arrival": "08:00", "allAboard": "19:30", "shipOffset": 60}, "entries": []}"#
        let t = try JSONDecoder().decode(Timeline.self, from: Data("""
        {"tripId": "t1", "defaultTimezone": "Europe/Zurich", "warnings": [], "phases": [{"kind": "cruise", "title": "K", "days": [\(day)]}]}
        """.utf8))
        let cd = try #require(t.phases[0].days[0].cruiseDay)
        #expect(cd.shipOffset == 60)
        let z = try #require(SchiffAuswahl.ziel(cd, trip: trip("t1", "2027-05-01", "2027-05-20"), defaultTz: "Europe/Zurich"))
        let texte = SchiffRechnung.texte(ziel: z, fahrzeit: 35 * 60, mode: "auto", fallback: false, lead: 15, sofort: false)
        #expect(texte.body.contains("Alle an Bord 19:30 Ortszeit (Bordzeit 20:30)"))
    }

    // MARK: Bereit-Check

    @Test func readinessJumps() {
        let all = TripTab.allCases
        #expect(ReadinessLogic.jump("interview", tabs: all) == .interview)
        #expect(ReadinessLogic.jump("review", tabs: all) == .review)
        #expect(ReadinessLogic.jump("costs", tabs: all) == .tab(.costs))
        #expect(ReadinessLogic.jump("docs", tabs: all) == .tab(.docs))
        #expect(ReadinessLogic.jump("packing", tabs: all) == .tab(.packing))
        #expect(ReadinessLogic.jump("cruise", tabs: all) == .tab(.cruise))
        #expect(ReadinessLogic.jump("cruise", tabs: [.timeline, .costs]) == .tab(.timeline))
        #expect(ReadinessLogic.jump("timeline", tabs: all) == .tab(.timeline))
        #expect(ReadinessLogic.jump(nil, tabs: all) == .tab(.timeline))
    }

    @Test func readinessPoints() throws {
        let r = try JSONDecoder().decode(Readiness.self, from: Data(#"{"start": "2027-07-01", "daysLeft": 3, "points": [{"code": "tip", "level": "info", "title": "Tipp", "text": "", "count": 1, "target": "packing"}]}"#.utf8))
        #expect(ReadinessLogic.shows(r))
        #expect(ReadinessLogic.icon(r.points) == "💡")
        let p = ReadinessLogic.points(r, docsMissing: 2)
        #expect(p.count == 2 && p[1].code == ReadinessLogic.localDocsCode && p[1].target == "docs" && p[1].level == "warning")
        #expect(ReadinessLogic.icon(p) == "🧳")
        #expect(ReadinessLogic.title(p[1]) == "Dokumente noch nicht offline (2)")
        #expect(ReadinessLogic.points(r, docsMissing: 0).count == 1)
        #expect(ReadinessLogic.when(0) == "heute" && ReadinessLogic.when(1) == "morgen" && ReadinessLogic.when(7) == "in 7 Tagen")
        #expect(!ReadinessLogic.shows(Readiness(start: nil, daysLeft: -1, points: [])))
        #expect(!ReadinessLogic.shows(Readiness(start: nil, daysLeft: nil, points: [])))
    }

    // MARK: Kosten-Interview

    private func question(_ target: String, missing: [String]) -> CostQuestion {
        CostQuestion(target: target, id: "x", type: target == "cruise" ? "cruise" : "flight", title: "LX 1234", date: "2027-07-01",
                     missing: missing, current: CostCurrent(cost: nil, currency: "CHF", paymentStatus: nil, paidAmount: nil, dueDate: nil),
                     provider: "Swiss", confirmation: "ABC123")
    }

    @Test func interviewFields() {
        let full = InterviewLogic.fields(question("item", missing: ["cost", "currency", "paymentStatus"]), status: "")
        #expect(full == .init(cost: true, currency: true, status: true, paid: false, due: false, included: true))
        let onlyStatus = InterviewLogic.fields(question("item", missing: ["paymentStatus"]), status: "deposit")
        #expect(onlyStatus == .init(cost: false, currency: false, status: true, paid: true, due: true, included: false))
        let due = InterviewLogic.fields(question("cruise", missing: ["dueDate"]), status: "open")
        #expect(due == .init(cost: false, currency: false, status: true, paid: false, due: true, included: false))
        #expect(!InterviewLogic.fields(question("cruise", missing: ["cost"]), status: "").included)
        #expect(InterviewLogic.fields(question("item", missing: ["currency"]), status: "paid").currency)
        #expect(InterviewLogic.currencies([question("item", missing: [])]) == ["CHF", "EUR", "USD"])
        #expect(InterviewLogic.currencies([]) == ["EUR", "CHF", "USD"])
    }

    @Test func interviewBodies() {
        let b = InterviewLogic.body(cost: "189,50", currency: "eur", status: "deposit", paid: "50", due: "2027-06-30")
        #expect(b.body == ["cost": .number(189.5), "currency": .string("EUR"), "paymentStatus": .string("deposit"),
                           "paidAmount": .number(50), "dueDate": .string("2027-06-30")])
        let paid = InterviewLogic.body(cost: "100", currency: "CHF", status: "paid", paid: "99", due: "2027-06-30")
        #expect(paid.body?["paidAmount"] == .null && paid.body?["dueDate"] == .null)
        let empty = InterviewLogic.body(cost: "", currency: "", status: "", paid: "", due: nil)
        #expect(empty.body == ["cost": .null, "currency": .null, "paymentStatus": .null, "paidAmount": .null, "dueDate": .null])
        #expect(InterviewLogic.body(cost: "abc", currency: "", status: "", paid: "", due: nil).body == nil)
        #expect(InterviewLogic.body(cost: "-5", currency: "", status: "", paid: "", due: nil).body == nil)
        // „In anderem Preis enthalten“ behält alle bisherigen details
        let inc = InterviewLogic.includedBody(details: ["gate": .string("A12"), "checkinHours": .number(24)])
        #expect(inc == ["details": .object(["gate": .string("A12"), "checkinHours": .number(24), "costIncluded": .bool(true)])])
        #expect(InterviewLogic.subtitle(question("item", missing: [])) == "01.07.2027 · Swiss · Buchung ABC123")
    }

    // MARK: Suche offline

    @Test func offlineSearch() throws {
        let item = #"{"id": "i1", "type": "hotel", "title": "Hotel Bellevue", "startLocal": "2027-07-01T15:00", "location": "Genua", "confirmation": "HB-4711", "provider": "Booking", "notes": "Zimmer zum Meer", "details": {"room": "312"}, "infos": [{"label": "Rezeption", "value": "+39 010 123", "kind": "phone"}]}"#
        let t = try JSONDecoder().decode(Timeline.self, from: Data("""
        {"tripId": "t1", "warnings": [], "phases": [{"kind": "pre", "title": "Anreise", "days": [{"date": "2027-07-01", "entries": [{"itemId": "i1", "role": "start", "item": \(item)}, {"itemId": "i1", "role": "end", "item": \(item)}]}]}]}
        """.utf8))
        let d = try JSONDecoder().decode(TripDetail.self, from: Data("""
        {"role": "owner", "trip": {"id": "t1", "title": "Mittelmeer", "notes": "Geburtstag feiern"},
         "cruises": [{"id": "c1", "shipName": "MSC Aurora", "cabin": "12076", "bookingRef": "MSC-99", "days": [{"id": "d1", "date": "2027-07-03", "kind": "port", "portName": "Neapel", "country": "Italien"}]}],
         "attachments": [{"id": "a1", "filename": "Bordkarte-MSC.pkpass", "createdAt": "2027-06-01T10:00:00Z"}]}
        """.utf8))
        let packing = PackingList(items: [PackingItem(id: "p1", text: "Reisepass", category: "Dokumente", assignee: nil, checked: false, checkedBy: nil, checkedAt: nil)],
                                  categories: ["Dokumente"], templates: nil, suggest: nil)
        let data = [OfflineTripData(trip: trip("t1", "2027-07-01", "2027-07-10"), detail: d, timeline: t, packing: packing),
                    OfflineTripData(trip: trip("t2", "2026-01-01", "2026-01-05", archived: true), detail: nil, timeline: nil, packing: nil)]
        #expect(SearchLogic.offline("h", in: data).isEmpty)                                    // unter 2 Zeichen
        let booking = SearchLogic.offline("hb-47", in: data)
        #expect(booking.map(\.uid) == ["item-i1"])                                             // einmal, obwohl Start und Ende
        #expect(booking.first?.snippet?.contains("HB-4711") == true && booking.first?.date == "2027-07-01")
        #expect(SearchLogic.offline("312", in: data).map(\.kind) == ["item"])                  // details
        #expect(SearchLogic.offline("rezeption", in: data).map(\.kind) == ["item"])            // Zusatzinfos
        #expect(SearchLogic.offline("12076", in: data).map(\.kind) == ["cruise"])              // Kabine
        #expect(SearchLogic.offline("msc", in: data).map(\.kind).sorted() == ["cruise", "document"])
        #expect(SearchLogic.offline("neapel", in: data).map(\.uid) == ["day-d1"])
        #expect(SearchLogic.offline("reisepass", in: data).map(\.kind) == ["packing"])
        #expect(SearchLogic.offline("geburtstag", in: data).map(\.kind) == ["trip"])           // Notizen der Reise
        let archived = SearchLogic.offline("reise", in: data)
        #expect(archived.last?.tripId == "t2" && archived.last?.archived == true)              // Archiv zuletzt
        #expect(SearchLogic.line(archived.last!) == "🧭 Reise · Reise t2 (Archiv) · 01.01.2026")
        #expect(SearchLogic.snippet([String(repeating: "x", count: 40) + "Treffer" + String(repeating: "y", count: 60)], "treffer")
                == "…" + String(repeating: "x", count: 30) + "Treffer" + String(repeating: "y", count: 50) + "…")
    }

    // MARK: Vorlage, Wallet, Notfall

    @Test func copyBody() {
        #expect(CopyLogic.body(title: " Mittelmeer 2028 ", startDate: "2028-05-01", packing: true)
                == ["title": .string("Mittelmeer 2028"), "startDate": .string("2028-05-01"), "packing": .bool(true)])
        #expect(CopyLogic.defaultTitle("Mittelmeer") == "Mittelmeer (Kopie)")
    }

    @Test func pkpassDetection() {
        #expect(WalletPass.isPass(filename: "Bordkarte.PKPASS", mime: nil))
        #expect(WalletPass.isPass(filename: "pass", mime: "application/vnd.apple.pkpass"))
        #expect(!WalletPass.isPass(filename: "Bordkarte.pdf", mime: "application/pdf"))
        #expect(WalletPass.filename("Bordkarte") == "Bordkarte.pkpass")
        #expect(WalletPass.filename("a.pkpass") == "a.pkpass")
        #expect(Upload.mime(for: "a.pkpass") == "application/vnd.apple.pkpass")
    }

    @Test func emergencyCache() throws {
        let id = "test-\(UUID().uuidString)"
        let json = #"{"ships": [{"shipName": "MSC Aurora", "cabin": "12076", "bookingRef": "MSC-99"}], "sections": [{"title": "Italien", "infos": [{"label": "Notruf", "value": "112", "kind": "emergency", "source": "ai"}]}], "bookings": [{"title": "Hotel", "confirmation": "HB-4711"}]}"#
        #expect(ResponseCache.perTripPrefixes.contains("emergency-"))
        ResponseCache.save(Data(json.utf8), as: ResponseCache.emergencyFile(id))
        let e = try APIClient.decode(Emergency.self, from: try #require(ResponseCache.load(ResponseCache.emergencyFile(id))).data)
        #expect(EmergencyLogic.shipLine(e.ships[0]) == "MSC Aurora · Kabine 12076 · Buchung MSC-99")
        #expect(EmergencyLogic.tel("+39 010 / 123")?.absoluteString == "tel:+39010123")
        ResponseCache.removeTrip(id)                                                           // Archivieren löscht auch den Notfall
        #expect(ResponseCache.load(ResponseCache.emergencyFile(id)) == nil)
        let trips = [trip("kommend", "2027-07-01", "2027-07-10"), trip("laufend", "2027-06-10", "2027-06-20"),
                     trip("archiv", "2027-06-01", "2027-06-30", archived: true)]
        #expect(EmergencyLogic.quickActionTrip(trips, today: today)?.id == "laufend")
        #expect(EmergencyLogic.quickActionTrip([trips[0]], today: today) == nil)
    }

    // MARK: 0.13.1 Kosten-Interview nach der Reise, „abgeschlossen“

    @Test func interviewVisibleForEditorsEvenLocked() {
        // Bearbeiter im Ansichtsmodus (Reise begonnen, nicht entsperrt): Interview ja
        #expect(ViewMode.locked(isEditor: true, started: true, unlocked: false))
        #expect(ViewMode.showsInterview(role: "owner"))
        #expect(ViewMode.showsInterview(role: "editor"))
        #expect(!ViewMode.showsInterview(role: "viewer"))
        #expect(!ViewMode.showsInterview(role: nil))
    }

    @Test func finishedTrip() {
        #expect(ViewMode.finished(lastDate: "2027-06-14", today: today))                 // gestern
        #expect(!ViewMode.finished(lastDate: "2027-06-15", today: today))                // heute
        #expect(!ViewMode.finished(lastDate: "2027-06-15T10:00", today: today))
        #expect(!ViewMode.finished(lastDate: nil, today: today))
        #expect(ViewMode.bandText(finished: true) == "🏁 Reise abgeschlossen: Änderungen sind gesperrt.")
        #expect(ViewMode.bandText(finished: false).hasPrefix("Ansichtsmodus: Die Reise läuft"))
        #expect(ViewMode.unlockMessage(finished: true).contains("Kosten kannst du trotzdem jederzeit mit dem Kosten-Interview nachtragen."))
        #expect(!ViewMode.unlockMessage(finished: false).contains("Kosten-Interview"))
    }
}

// ENDE ExtrasTests.swift
