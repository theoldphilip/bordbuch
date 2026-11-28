//
//  ShipPackingTests.swift
//  ReisebuchTests
//
//  Auftrag 0.11.0: Zurück zum Schiff (Rechnung, Auswahl), Wetterzeile, Packliste (Gruppen, Filter, Warteschlange), KI-Verbrauch,
//  Einstellungen aus einer Mitteilung öffnen.
//

import Foundation
import Testing
@testable import Reisebuch

@MainActor
struct ShipPackingTests {

    private func utc(_ text: String) -> Date {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: text)!
    }

    // jetzt 14:00 UTC
    private var now: Date { utc("2027-05-09T14:00:00Z") }
    private var aa: Date { utc("2027-05-09T17:30:00Z") }

    // MARK: Zurück zum Schiff

    @Test func shipCalculation() {
        // 17:30 − 30 min Puffer − 35 min Fahrt = 16:25; Mitteilung 15 min vorher
        #expect(SchiffRechnung.rechne(allAboard: aa, puffer: 30, tender: false, fahrzeit: 35 * 60, pace: nil, lead: 15, distanz: 10_000, now: now)
                == .planen(losgehen: utc("2027-05-09T16:25:00Z"), mitteilung: utc("2027-05-09T16:10:00Z")))
        // Tender +30 min
        #expect(SchiffRechnung.rechne(allAboard: aa, puffer: 30, tender: true, fahrzeit: 35 * 60, pace: nil, lead: 15, distanz: 10_000, now: now)
                == .planen(losgehen: utc("2027-05-09T15:55:00Z"), mitteilung: utc("2027-05-09T15:40:00Z")))
        // Zeitbedarf × 1,5 auf 30 min = 45 min
        let pace = UserPace(enabled: true, factor: 1.5, extraMinutes: 0)
        #expect(SchiffRechnung.rechne(allAboard: aa, puffer: 30, tender: false, fahrzeit: 35 * 60, pace: pace, lead: 15, distanz: 10_000, now: now)
                == .planen(losgehen: utc("2027-05-09T16:10:00Z"), mitteilung: utc("2027-05-09T15:55:00Z")))
        // näher als 500 m
        #expect(SchiffRechnung.rechne(allAboard: aa, puffer: 30, tender: false, fahrzeit: 60, pace: nil, lead: 15, distanz: 400, now: now) == .zuNah)
        // Losgehen schon vorbei → sofort
        let late = utc("2027-05-09T16:40:00Z")
        #expect(SchiffRechnung.rechne(allAboard: aa, puffer: 30, tender: false, fahrzeit: 35 * 60, pace: nil, lead: 15, distanz: 10_000, now: late)
                == .sofort(losgehen: utc("2027-05-09T16:25:00Z")))
        // Alle an Bord vorbei
        #expect(SchiffRechnung.rechne(allAboard: aa, puffer: 30, tender: false, fahrzeit: 60, pace: nil, lead: 15, distanz: 10_000,
                                      now: utc("2027-05-09T17:31:00Z")) == .vorbei)
        // Mitteilungszeit vorbei, Losgehen noch nicht: sofort planen (in 5 s)
        let between = utc("2027-05-09T16:15:00Z")
        #expect(SchiffRechnung.rechne(allAboard: aa, puffer: 30, tender: false, fahrzeit: 35 * 60, pace: nil, lead: 15, distanz: 10_000, now: between)
                == .planen(losgehen: utc("2027-05-09T16:25:00Z"), mitteilung: between.addingTimeInterval(5)))
        // Sofort-Warnung höchstens alle 20 min
        #expect(SchiffRechnung.darfSofort(zuletzt: nil, now: late))
        #expect(!SchiffRechnung.darfSofort(zuletzt: late.addingTimeInterval(-19 * 60), now: late))
        #expect(SchiffRechnung.darfSofort(zuletzt: late.addingTimeInterval(-20 * 60), now: late))
    }

    private func trip() throws -> TripSummary {
        try JSONDecoder().decode(TripSummary.self, from: Data(#"{"id": "t1", "title": "R"}"#.utf8))
    }

    private func timeline(_ days: [(String, String)]) throws -> Timeline {
        let list = days.map { #"{"date": "\#($0.0)", "cruiseDay": \#($0.1), "entries": []}"# }.joined(separator: ",")
        return try JSONDecoder().decode(Timeline.self, from: Data("""
        {"tripId": "t1", "defaultTimezone": "Europe/Zurich", "warnings": [], "phases": [{"kind": "cruise", "title": "K", "days": [\(list)]}]}
        """.utf8))
    }

    @Test func shipSelection() throws {
        let today = #"{"id": "d1", "date": "2027-05-09", "kind": "port", "portName": "Neapel", "country": "Italien", "timezone": "Europe/Rome", "arrival": "08:00", "allAboard": "19:30", "tender": true}"#
        let tomorrow = #"{"id": "d2", "date": "2027-05-10", "kind": "port", "portName": "Rom", "timezone": "Europe/Rome", "allAboard": "18:00"}"#
        let sea = #"{"id": "d3", "date": "2027-05-09", "kind": "sea", "timezone": "Europe/Rome"}"#
        let t = try timeline([("2027-05-09", today), ("2027-05-10", tomorrow), ("2027-05-09", sea)])
        let z = SchiffAuswahl.ziele([(trip: try trip(), timeline: t, detail: nil)], now: now)
        #expect(z.map(\.id) == ["schiff-d1"])
        #expect(z[0].allAboard == utc("2027-05-09T17:30:00Z") && z[0].tender)          // 19:30 Rom (MESZ)
        #expect(z[0].suche.first == OrtSuchtext(art: .ort, text: "Cruise Terminal Neapel, Italien"))
        #expect(SchiffAuswahl.aktiv(z, now: now))
        #expect(!SchiffAuswahl.aktiv(z, now: utc("2027-05-09T05:00:00Z")))              // vor Ankunft 08:00
        // nach Alle an Bord nichts mehr
        #expect(SchiffAuswahl.ziele([(trip: try trip(), timeline: t, detail: nil)], now: utc("2027-05-09T17:31:00Z")).isEmpty)
        // ohne Alle an Bord: Abfahrt minus 30 min
        let dep = #"{"id": "d4", "date": "2027-05-09", "kind": "port", "portName": "Neapel", "timezone": "Europe/Rome", "departure": "20:00"}"#
        let z2 = SchiffAuswahl.ziele([(trip: try trip(), timeline: try timeline([("2027-05-09", dep)]), detail: nil)], now: now)
        #expect(z2.first?.allAboard == utc("2027-05-09T17:30:00Z"))
        let texte = SchiffRechnung.texte(ziel: z[0], fahrzeit: 35 * 60, mode: "auto", fallback: false, lead: 15, sofort: false)
        #expect(texte.title == "⚓ Zurück zum Schiff: in 15 min los.")
        #expect(texte.body.hasPrefix("35 min Fahrt (Auto), Alle an Bord 19:30.") && texte.body.contains("Tender"))
        #expect(SchiffRechnung.texte(ziel: z[0], fahrzeit: 35 * 60, mode: "auto", fallback: false, lead: 15, sofort: true).title == "⚠️ Jetzt los zum Schiff")
    }

    // MARK: Wetter

    @Test func weatherLine() {
        let w = DayWeather(date: "2027-05-09", place: "Neapel", icon: "🌦️", text: "Schauer", tMax: 23.6, tMin: 15.2, rain: 80, wind: 31)
        #expect(WeatherLogic.label(w) == "🌦️ 24°/15° · ☔ 80 % · Neapel")
        #expect(WeatherLogic.detail(w) == "Schauer, Wind bis 31 km/h")
        let dry = DayWeather(date: "2027-05-09", place: "Rom", icon: "☀️", text: nil, tMax: 25, tMin: nil, rain: 29, wind: nil)
        #expect(WeatherLogic.label(dry) == "☀️ 25°/?° · Rom")
    }

    // MARK: Packliste

    private func item(_ id: String, _ cat: String, assignee: String? = nil, checked: Bool = false) -> PackingItem {
        PackingItem(id: id, text: "T-\(id)", category: cat, assignee: assignee, checked: checked, checkedBy: nil, checkedAt: nil)
    }

    @Test func packingGroupsAndFilter() {
        let items = [item("a", "Kleidung"), item("b", "Dokumente", checked: true), item("c", "Kleidung", assignee: "u1"),
                     item("d", "Exotisch"), item("e", "Technik", assignee: "u2")]
        let groups = PackingLogic.groups(items, categories: ["Dokumente", "Kleidung", "Hygiene", "Technik", "Sonstiges"])
        #expect(groups.map(\.category) == ["Dokumente", "Kleidung", "Technik", "Exotisch"])
        #expect(PackingLogic.filter(items, "open").map(\.id) == ["a", "c", "d", "e"])
        #expect(PackingLogic.filter(items, "u1").map(\.id) == ["a", "b", "c", "d"])
        #expect(PackingLogic.progress(items) == "1 von 5 gepackt")
        #expect(PackingLogic.progress([]) == "noch leer")
    }

    @Test func packingQueue() async {
        var q: [PackingChange] = []
        q = PackingLogic.enqueue(q, PackingChange(tripId: "t1", itemId: "a", checked: true))
        q = PackingLogic.enqueue(q, PackingChange(tripId: "t1", itemId: "b", checked: true))
        q = PackingLogic.enqueue(q, PackingChange(tripId: "t1", itemId: "a", checked: false))   // letzter Stand gewinnt
        #expect(q.map(\.itemId) == ["b", "a"] && q.last?.checked == false)
        let shown = PackingLogic.overlay([item("a", "X", checked: true), item("b", "X"), item("c", "X")], queue: q, tripId: "t1")
        #expect(shown.map(\.checked) == [false, true, false])
        #expect(PackingLogic.overlay([item("a", "X", checked: true)], queue: q, tripId: "anders").first?.checked == true)
        // Reihenfolge, 404 verwerfen, offline anhalten
        var sent: [String] = []
        let rest = await PackingLogic.flush(q + [PackingChange(tripId: "t1", itemId: "c", checked: true)]) { change in
            sent.append(change.itemId)
            switch change.itemId {
            case "b": return .gone
            case "a": return .sent
            default: return .offline
            }
        }
        #expect(sent == ["b", "a", "c"])
        #expect(rest.map(\.itemId) == ["c"])
    }

    // MARK: KI-Verbrauch und Einstellungen

    @Test func usageTexts() {
        let r = UsageRow(provider: "openai", label: "ChatGPT", model: "gpt-x", calls: 12, input: 1_234_567, output: 45_600, searches: 0, cost: nil)
        #expect(UsageLogic.row(r) == "ChatGPT (gpt-x): 12 Anfragen, 1,23 Mio. Tokens rein, 46 Tsd. raus · Preis fehlt")
        let c = UsageRow(provider: "anthropic", label: "Claude", model: "opus", calls: 3, input: 800, output: 200, searches: 2, cost: 1.5)
        #expect(UsageLogic.row(c).hasSuffix(", 2 Websuchen · 1,50 $"))
        #expect(UsageLogic.head(UsageMonth(month: "2027-05", rows: [r], total: 3.4, complete: false)) == "Mai 2027: ca. 3,40 $ (ohne Anbieter ohne Preis)")
        #expect(UsageLogic.head(UsageMonth(month: "2027-04", rows: [], total: 0, complete: true)) == "April 2027: keine Nutzung")
        let body = UsageLogic.settingsBody(prices: ["openai": ("2,5", "10"), "gemini": ("", "")], budget: "")
        #expect(body == ["prices": .object(["openai": .object(["input": .number(2.5), "output": .number(10)]), "gemini": .null]),
                         "monthlyBudget": .null])
    }

    @Test func settingsLink() {
        #expect(SettingsLink.parse("/settings/ki").open && SettingsLink.parse("/settings/ki").section == .ai)
        #expect(SettingsLink.parse("/settings").open && SettingsLink.parse("/settings").section == nil)
        #expect(!SettingsLink.parse("/trips/t1").open)
        #expect(!SettingsLink.parse(nil).open)
        #expect(!SettingsLink.parse("/settingsx").open)
    }
}

// ENDE ShipPackingTests.swift
