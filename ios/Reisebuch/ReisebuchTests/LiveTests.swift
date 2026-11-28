//
//  LiveTests.swift
//  ReisebuchTests
//
//  Auftrag 0.10.0: Live-Flugstatus (Zeile, Lesen), Losgeh-Erinnerung (Auswahl, Rechnung), Sperrbildschirm (LockState, Tokens),
//  Online-Check-in im Flug-Formular, Bodies für /flight-status/config.
//

import Foundation
import Testing
@testable import Reisebuch

@MainActor
struct LiveTests {

    private let utc = TimeZone(identifier: "UTC")!

    private func utcDate(_ text: String) -> Date {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: text)!
    }

    // MARK: Live-Flugstatus

    @Test func liveLineStates() {
        let at = "2027-05-08T05:42:00.000Z"
        #expect(FlightLiveLogic.line(FlightLive(status: "Expected", delayMinutes: 0, checkedAt: at), tz: utc) == "Live: planmäßig · Stand 05:42 (AeroDataBox)")
        let late = FlightLive(status: "Delayed", depRevised: "2027-05-08T10:25", delayMinutes: 45, checkedAt: at)
        #expect(FlightLiveLogic.line(late, tz: utc) == "Live: +45 min, Abflug 10:25 · Stand 05:42 (AeroDataBox)")
        #expect(FlightLiveLogic.isAlert(late))
        #expect(!FlightLiveLogic.isAlert(FlightLive(delayMinutes: 14)))
        #expect(FlightLiveLogic.isAlert(FlightLive(delayMinutes: 15)))
        #expect(FlightLiveLogic.state(FlightLive(cancelled: true, delayMinutes: 30)) == "annulliert")
        #expect(FlightLiveLogic.isAlert(FlightLive(cancelled: true)))
        #expect(FlightLiveLogic.state(FlightLive(diverted: true)) == "umgeleitet")
        #expect(FlightLiveLogic.state(FlightLive(status: "Departed")) == "gestartet")
        #expect(FlightLiveLogic.state(FlightLive(status: "EnRoute")) == "gestartet")
        #expect(FlightLiveLogic.state(FlightLive(status: "Landed", arrRevised: "2027-05-08T11:20")) == "gelandet 11:20")
        #expect(FlightLiveLogic.state(FlightLive(status: "Arrived")) == "gelandet")
        #expect(FlightLiveLogic.state(FlightLive(status: "Delayed", delayMinutes: 4)) == "planmäßig")
        #expect(FlightLiveLogic.widgetText(late) == "+45 min")
        #expect(FlightLiveLogic.widgetText(FlightLive(delayMinutes: 2)) == nil)
        #expect(!FlightLiveLogic.shows(FlightLive(error: "x"), past: false))
        #expect(!FlightLiveLogic.shows(late, past: true))
        #expect(FlightLiveLogic.shows(late, past: false))
    }

    @Test func readFlightStatus() throws {
        let json = """
        {"enabled": true, "flights": {
          "i1": {"status": "Delayed", "cancelled": false, "diverted": false, "depScheduled": "2027-05-08T09:40", "depRevised": "2027-05-08T10:25",
                 "delayMinutes": 45, "gate": "B12", "checkedAt": "2027-05-08T05:42:00.000Z", "error": null},
          "i2": {"error": "Flug nicht gefunden"}}}
        """
        let r = try JSONDecoder().decode(FlightStatusResponse.self, from: Data(json.utf8))
        #expect(r.enabled == true)
        #expect(r.flights?["i1"]?.gate == "B12" && r.flights?["i1"]?.terminal == nil)
        let onlyError = try #require(r.flights?["i2"])
        #expect(onlyError.error == "Flug nicht gefunden" && onlyError.checkedAt == nil && onlyError.status == nil)
        #expect(try JSONDecoder().decode(FlightStatusResponse.self, from: Data(#"{"enabled": false, "flights": {}}"#.utf8)).flights?.isEmpty == true)
    }

    // MARK: Losgeh-Erinnerung

    private func trip() throws -> TripSummary {
        try JSONDecoder().decode(TripSummary.self, from: Data(#"{"id": "t1", "title": "R"}"#.utf8))
    }

    private func item(_ id: String, _ type: String, start: String, location: String? = nil, details: String = "{}") -> String {
        let loc = location.map { "\"\($0)\"" } ?? "null"
        return """
        {"itemId": "\(id)", "role": "start", "time": null, "timezone": "Europe/Zurich", "item": {"id": "\(id)", "type": "\(type)",
         "title": "T-\(id)", "startLocal": "\(start)", "startTz": "Europe/Zurich", "location": \(loc), "details": \(details)}}
        """
    }

    private func timeline(_ entries: [String], cruiseDay: String = "null") throws -> Timeline {
        try JSONDecoder().decode(Timeline.self, from: Data("""
        {"tripId": "t1", "defaultTimezone": "Europe/Zurich", "warnings": [], "phases": [{"kind": "trip", "title": "R", "days": [
          {"date": "2027-05-08", "cruiseDay": \(cruiseDay), "entries": [\(entries.joined(separator: ","))]}]}]}
        """.utf8))
    }

    // jetzt: 08.05.2027 06:00 Zürich (04:00 UTC)
    private var now: Date { utcDate("2027-05-08T04:00:00Z") }

    private func ziele(_ entries: [String], cruiseDay: String = "null", pace: UserPace? = nil,
                       e: LosgehEinstellung = LosgehEinstellung()) throws -> [LosgehZiel] {
        LosgehAuswahl.ziele([(trip: try trip(), timeline: try timeline(entries, cruiseDay: cruiseDay), detail: nil)], now: now, pace: pace, einstellung: e)
    }

    @Test func losgehTargetsPerKind() throws {
        let flight = item("f1", "flight", start: "2027-05-08T09:40", details: #"{"from": "ZRH", "flightNumber": "LX 1726"}"#)
        let train = item("z1", "train", start: "2027-05-08T08:00", details: #"{"from": "Bern"}"#)
        let tour = item("a1", "excursion", start: "2027-05-08T14:00", location: "Altstadt", details: #"{"meetingPoint": "Theater, Deck 5"}"#)
        let car = item("c1", "car_rental", start: "2027-05-08T12:00", location: "Via Roma 1")
        let note = item("n1", "note", start: "2027-05-08T10:00", location: "X")
        let all = try ziele([flight, train, tour, car, note])
        let byId = Dictionary(uniqueKeysWithValues: all.map { ($0.id, $0) })
        #expect(Set(byId.keys) == ["los-f1", "los-z1", "los-a1", "los-c1"])
        let f = try #require(byId["los-f1"])
        #expect(f.titel == "LX 1726" && f.dortLabel == "am Flughafen sein")
        #expect(f.suche.first == OrtSuchtext(art: .flughafen, text: "ZRH Airport"))
        #expect(f.dortSein == utcDate("2027-05-08T05:40:00Z"))          // 09:40 Zürich minus 2 h
        #expect(byId["los-z1"]?.dortSein == utcDate("2027-05-08T05:50:00Z"))  // 08:00 minus 10 min
        #expect(byId["los-a1"]?.suche.first == OrtSuchtext(art: .ort, text: "Theater, Deck 5"))
        #expect(byId["los-a1"]?.dortSein == utcDate("2027-05-08T11:45:00Z"))  // 14:00 minus 15 min
        #expect(byId["los-c1"]?.dortSein == utcDate("2027-05-08T10:00:00Z"))  // Abholung = Beginn
        #expect(all.map(\.dortSein) == all.map(\.dortSein).sorted())
    }

    @Test func losgehPaceAndAirportSetting() throws {
        let flight = item("f1", "flight", start: "2027-05-08T09:40", location: "Flughafen")
        var e = LosgehEinstellung()
        e.airportHours = 3
        #expect(try ziele([flight], e: e).first?.dortSein == utcDate("2027-05-08T04:40:00Z"))
        // Zeitbedarf × 1,5 auf 2 h = 180 min
        let pace = UserPace(enabled: true, factor: 1.5, extraMinutes: 0)
        #expect(try ziele([flight], pace: pace).first?.dortSein == utcDate("2027-05-08T04:40:00Z"))
        // Zug: 10 min × 1,25 + 5 = 17,5 → 20 min
        let train = item("z1", "train", start: "2027-05-08T08:00", location: "Bahnhof")
        #expect(try ziele([train], pace: UserPace(enabled: true, factor: 1.25, extraMinutes: 5)).first?.dortSein
                == utcDate("2027-05-08T05:40:00Z"))
    }

    @Test func losgehWindowAndEmbarkation() throws {
        // 11 h voraus dabei, 13 h nicht, vorbei nicht, ohne Uhrzeit nicht
        let in11 = item("a", "activity", start: "2027-05-08T17:00", location: "X")
        let in13 = item("b", "activity", start: "2027-05-08T19:00", location: "X")
        let past = item("c", "activity", start: "2027-05-08T05:00", location: "X")
        let dateOnly = item("d", "activity", start: "2027-05-08", location: "X")
        #expect(try ziele([in11, in13, past, dateOnly]).map(\.id) == ["los-a"])
        // Einschiffung: Ankunft (Check-in ab) in der Zone des Hafens
        let cd = """
        {"id": "d1", "date": "2027-05-08", "kind": "embarkation", "portName": "Lissabon", "timezone": "Europe/Lisbon",
         "arrival": "12:00", "allAboard": "17:00"}
        """
        let z = try #require(try ziele([], cruiseDay: cd).first)
        #expect(z.id == "los-day-d1" && z.dortSein == utcDate("2027-05-08T11:00:00Z"))  // 12:00 Lissabon (WEST)
        let ohneAnkunft = cd.replacingOccurrences(of: "\"arrival\": \"12:00\", ", with: "")
        #expect(try ziele([], cruiseDay: ohneAnkunft).first?.dortSein == utcDate("2027-05-08T15:00:00Z")) // 17:00 − 60 min
    }

    @Test func losgehCalculation() throws {
        let dort = utcDate("2027-05-08T05:40:00Z")
        #expect(LosgehRechnung.rechne(dortSein: dort, fahrzeit: 32 * 60, lead: 10, distanz: 15_000, now: now)
                == .planen(losgehen: utcDate("2027-05-08T05:08:00Z"), mitteilung: utcDate("2027-05-08T04:58:00Z")))
        #expect(LosgehRechnung.rechne(dortSein: dort, fahrzeit: 32 * 60, lead: 10, distanz: 800, now: now) == .zuNah)
        #expect(LosgehRechnung.rechne(dortSein: dort, fahrzeit: 100 * 60, lead: 10, distanz: 15_000, now: now) == .vorbei)
        let flight = item("f1", "flight", start: "2027-05-08T09:40", details: #"{"from": "ZRH", "flightNumber": "LX 1726"}"#)
        let z = try #require(try ziele([flight]).first)
        let t = LosgehRechnung.texte(ziel: z, ortName: "Flughafen Zürich", fahrzeit: 31.2 * 60, mode: "auto", fallbackAuto: false, lead: 10)
        #expect(t.title == "🚶 In 10 min los: Flughafen Zürich, 32 min mit dem Auto.")
        #expect(t.body == "LX 1726 um 09:40, am Flughafen sein bis 07:40.")
        #expect(LosgehRechnung.texte(ziel: z, ortName: "X", fahrzeit: 60, mode: "transit", fallbackAuto: true, lead: 5).title
                .contains("mit dem Auto (ÖV ohne Ergebnis)"))
        // Kennungen stabil
        #expect(try ziele([flight]).map(\.id) == ["los-f1"])
    }

    // MARK: Sperrbildschirm

    @Test func lockStateDecoding() throws {
        let push = """
        {"aps": {"event": "update", "timestamp": 1810000000, "content-state":
          {"icon": "✈️", "title": "Zürich → Rom", "time": "09:40", "targetLabel": "Abflug", "target": 1810020000,
           "place": "Terminal 2 · Gate B12", "live": "+45 min, neu 10:25", "alert": true, "next": "🏨 Hotel Artemide · 14:00"}}}
        """
        let obj = try JSONSerialization.jsonObject(with: Data(push.utf8)) as! [String: Any]
        let aps = obj["aps"] as! [String: Any]
        let stateData = try JSONSerialization.data(withJSONObject: aps["content-state"]!)
        let s = try JSONDecoder().decode(ReisebuchActivityAttributes.ContentState.self, from: stateData)
        #expect(s.title == "Zürich → Rom" && s.target == 1810020000 && s.alert && s.place == "Terminal 2 · Gate B12")
        #expect(s.targetDate == Date(timeIntervalSince1970: 1810020000))
        let get = """
        {"state": {"icon": "🏨", "title": "Hotel", "time": "14:00", "targetLabel": "Check-in", "target": 1810030000,
                   "place": null, "live": null, "alert": false, "next": null}}
        """
        let r = try JSONDecoder().decode(LiveActivityStateResponse.self, from: Data(get.utf8))
        #expect(r.state?.place == nil && r.state?.live == nil && r.state?.next == nil && r.state?.alert == false)
        #expect(try JSONDecoder().decode(LiveActivityStateResponse.self, from: Data(#"{"state": null}"#.utf8)).state == nil)
    }

    @Test func liveTokenBodies() {
        let hex = PushLogic.hexToken(Data([0xAB, 0x01, 0xff]))
        #expect(hex == "ab01ff")
        #expect(LiveTokenBody.make(token: hex, kind: "start", replaces: "alt")
                == ["token": .string("ab01ff"), "kind": .string("start"), "replaces": .string("alt")])
        #expect(LiveTokenBody.make(token: hex, kind: "update", tripId: "t1")
                == ["token": .string("ab01ff"), "kind": .string("update"), "tripId": .string("t1")])
        #expect(LiveTokenBody.make(token: hex, kind: "start", replaces: hex)["replaces"] == nil)
    }

    // MARK: Formular und Einstellungen

    @Test func checkinHoursInFlightForm() {
        #expect(ItemKinds.formKeys("flight").contains("checkinHours"))
        let original: [String: JSONValue] = ["checkinHours": .number(30), "gate": .string("B12"), "pnr": .string("XYZ")]
        let cleared = EditMerge.details(original: original, form: ["checkinHours": "", "gate": "B12"], knownKeys: ItemKinds.formKeys("flight"))
        #expect(cleared["checkinHours"] == nil && cleared["gate"] == .string("B12") && cleared["pnr"] == .string("XYZ"))
        let set = EditMerge.details(original: [:], form: ["checkinHours": "48"], knownKeys: ItemKinds.formKeys("flight"))
        #expect(set["checkinHours"] == .string("48"))
        let same = EditMerge.details(original: original, form: ["checkinHours": "30", "gate": "B12"], knownKeys: ItemKinds.formKeys("flight"))
        #expect(same["checkinHours"] == .number(30))
    }

    @Test func flightConfigBodies() {
        #expect(FlightConfigBody.key(" abc ") == ["key": .string("abc")])
        #expect(FlightConfigBody.key(nil) == ["key": .null])
        #expect(FlightConfigBody.limit("800") == ["monthlyLimit": .number(800)])
        #expect(FlightConfigBody.limit("") == nil && FlightConfigBody.limit("0") == nil)
        #expect(SettingsSection.visible(isAdmin: false).contains(.flightStatus) == false)
        #expect(SettingsSection.visible(isAdmin: true).contains(.flightStatus))
    }
}

// ENDE LiveTests.swift
