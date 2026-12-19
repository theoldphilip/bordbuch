//
//  TripExtras.swift
//  Reisebuch
//
//  Auftrag 0.13.0 (Server 0.19.0, wie TripExtras.tsx/Overview.tsx): reine Logik und Modelle für Bordzeit, Bereit-Check, Kosten-Interview,
//  Suche (online und offline), Vorlage, Statistik, Notfall und Wallet. Ansichten in TripExtrasViews.swift. Getestet in ExtrasTests.
//

import Foundation

// MARK: - Bordzeit

nonisolated enum ShipClock {
    /// Auswahl im Formular wie CruiseForms.tsx (Minuten, Bordzeit minus Ortszeit).
    static let offsets = [-180, -120, -90, -60, -30, 0, 30, 60, 90, 120, 180]

    /// Ortszeit „HH:MM“ plus Abweichung in Minuten, über Mitternacht hinweg (wie shipClock in Trip.tsx).
    static func clock(_ hhmm: String, offset: Int) -> String? {
        let p = hhmm.split(separator: ":")
        guard p.count >= 2, let h = Int(p[0]), let m = Int(p[1]) else { return nil }
        let t = ((h * 60 + m + offset) % 1440 + 1440) % 1440
        return String(format: "%02d:%02d", t / 60, t % 60)
    }

    /// „Bordzeit 18:30 = Alle an Bord 17:30 Ortszeit“; ohne Abweichung nil.
    static func line(allAboard: String?, offset: Int?) -> String? {
        guard let offset, offset != 0, let aa = allAboard?.trimmingCharacters(in: .whitespaces), !aa.isEmpty,
              let ship = clock(aa, offset: offset) else { return nil }
        return "Bordzeit \(ship) = Alle an Bord \(aa) Ortszeit"
    }

    /// Für Mitteilungen: „17:30 Ortszeit (Bordzeit 18:30)“, ohne Abweichung nur „17:30“.
    static func both(_ hhmm: String, offset: Int?) -> String {
        guard let offset, offset != 0, let ship = clock(hhmm, offset: offset) else { return hhmm }
        return "\(hhmm) Ortszeit (Bordzeit \(ship))"
    }

    /// „wie Ortszeit“, „+1 h gegenüber Ortszeit“, „−0,5 h gegenüber Ortszeit“.
    static func label(_ m: Int) -> String {
        if m == 0 { return "wie Ortszeit" }
        let h = Double(abs(m)) / 60
        let n = abs(m) % 60 == 0 ? String(Int(h)) : String(h).replacingOccurrences(of: ".", with: ",")
        return "\(m > 0 ? "+" : "−")\(n) h gegenüber Ortszeit"
    }
}

// MARK: - Bereit für die Reise?

nonisolated struct ReadinessPoint: Codable, Hashable {
    let code: String
    /// error, warning, info
    let level: String
    let title: String
    let text: String?
    let count: Int?
    /// timeline, costs, interview, docs, packing, review, cruise
    let target: String?
}

nonisolated struct Readiness: Codable {
    let start: String?
    let daysLeft: Int?
    let points: [ReadinessPoint]
}

/// Wohin ein Punkt des Bereit-Checks springt.
enum ReadyJump: Equatable {
    case tab(TripTab)
    case interview
    case review
    /// Einreise-Checkliste (1.6.0)
    case entry
}

enum ReadinessLogic {
    static let localDocsCode = "docs_offline"

    /// Kasten nur vor Reisebeginn (wie ReadinessPanel).
    static func shows(_ r: Readiness?) -> Bool {
        guard let d = r?.daysLeft else { return false }
        return d >= 0
    }

    /// Punkte des Servers plus lokal „Dokumente noch nicht offline“.
    static func points(_ r: Readiness, docsMissing: Int) -> [ReadinessPoint] {
        var p = r.points
        if docsMissing > 0 {
            p.append(ReadinessPoint(code: localDocsCode, level: "warning", title: "Dokumente noch nicht offline",
                                    text: "Vor der Abreise einmal mit WLAN öffnen: dann sind alle Unterlagen auch auf See ohne Internet da.",
                                    count: docsMissing, target: "docs"))
        }
        return p
    }

    static func when(_ daysLeft: Int) -> String {
        daysLeft == 0 ? "heute" : daysLeft == 1 ? "morgen" : "in \(daysLeft) Tagen"
    }

    /// Die fertige Einreise-Checkliste ist eine Erinnerung, nichts Offenes (wie ReadinessPanel, 1.6.0).
    static func open(_ points: [ReadinessPoint]) -> [ReadinessPoint] { points.filter { $0.code != "entry" } }

    static func icon(_ points: [ReadinessPoint]) -> String {
        let o = open(points)
        return o.isEmpty ? "✅" : o.contains { $0.level != "info" } ? "🧳" : "💡"
    }

    static func summary(_ points: [ReadinessPoint]) -> String {
        let n = open(points).count
        return n == 0 ? "alles erledigt" : "\(n) offen"
    }

    static func title(_ p: ReadinessPoint) -> String {
        (p.count ?? 0) > 1 ? "\(p.title) (\(p.count!))" : p.title
    }

    /// Sprungziel wie onGo in Trip.tsx; Kreuzfahrt nur, wenn der Reiter da ist.
    static func jump(_ target: String?, tabs: [TripTab]) -> ReadyJump {
        switch target {
        case "interview": return .interview
        case "review": return .review
        case "entry": return .entry
        case "costs": return .tab(.costs)
        case "docs": return .tab(.docs)
        case "packing": return .tab(.packing)
        case "cruise": return tabs.contains(.cruise) ? .tab(.cruise) : .tab(.timeline)
        default: return .tab(.timeline)
        }
    }
}

// MARK: - Kosten-Interview

nonisolated struct CostCurrent: Codable, Hashable {
    let cost: Double?
    let currency: String?
    let paymentStatus: String?
    let paidAmount: Double?
    let dueDate: String?
}

nonisolated struct CostQuestion: Codable, Hashable, Identifiable {
    /// item oder cruise
    let target: String
    let id: String
    let type: String
    let title: String
    let date: String?
    /// cost, currency, paymentStatus, dueDate
    let missing: [String]
    let current: CostCurrent
    let provider: String?
    let confirmation: String?
}

nonisolated struct CostInterviewResponse: Codable {
    let questions: [CostQuestion]
}

enum InterviewLogic {
    static let statuses: [(id: String, label: String)] = [("open", "offen"), ("deposit", "angezahlt"), ("paid", "bezahlt")]

    static let kindLabels = ["cruise": "Kreuzfahrt", "flight": "Flug", "train": "Zug", "bus": "Bus", "ferry": "Fähre", "transfer": "Transfer",
                             "car_rental": "Mietwagen", "parking": "Parkplatz", "hotel": "Unterkunft", "excursion": "Landausflug"]

    struct Fields: Equatable {
        var cost: Bool
        var currency: Bool
        var status: Bool
        var paid: Bool
        var due: Bool
        var included: Bool
    }

    /// Welche Felder je Frage gezeigt werden (wie CostInterview); `paid`/`due` hängen vom gewählten Status ab.
    static func fields(_ q: CostQuestion, status: String) -> Fields {
        let m = Set(q.missing)
        return Fields(cost: m.contains("cost"),
                      currency: m.contains("currency") || m.contains("cost"),
                      status: m.contains("paymentStatus") || m.contains("cost") || m.contains("dueDate"),
                      paid: status == "deposit",
                      due: status == "open" || status == "deposit",
                      included: q.target == "item" && m.contains("cost"))
    }

    /// Währungs-Knöpfe: zuletzt benutzte, EUR, CHF, USD (ohne Doppelte).
    static func currencies(_ questions: [CostQuestion]) -> [String] {
        let last = questions.compactMap(\.current.currency).first ?? "EUR"
        var seen = Set<String>()
        return [last, "EUR", "CHF", "USD"].filter { seen.insert($0).inserted }
    }

    /// Body für PATCH /items/:id bzw. /cruises/:id; nil + Fehlertext bei falscher Zahl.
    static func body(cost: String, currency: String, status: String, paid: String, due: String?) -> (body: [String: JSONValue]?, error: String?) {
        guard case let .success(c)? = MoneyInput.number(cost), c.map({ $0 >= 0 }) ?? true else {
            return (nil, "Bitte einen Betrag eingeben, z. B. 189,50.")
        }
        var p: Double?
        if status == "deposit" {
            guard case let .success(v)? = MoneyInput.number(paid) else { return (nil, "Bereits gezahlt: bitte eine Zahl eingeben.") }
            p = v
        }
        let cur = currency.trimmingCharacters(in: .whitespaces).uppercased()
        let d = (due ?? "").isEmpty || !(status == "open" || status == "deposit") ? nil : due
        return (["cost": EditMerge.number(c), "currency": cur.isEmpty ? .null : .string(cur),
                 "paymentStatus": status.isEmpty ? .null : .string(status),
                 "paidAmount": status == "deposit" ? EditMerge.number(p) : .null,
                 "dueDate": d.map { .string($0) } ?? .null], nil)
    }

    /// „In anderem Preis enthalten“: alle bisherigen `details` plus `costIncluded: true`.
    static func includedBody(details: [String: JSONValue]) -> [String: JSONValue] {
        var d = details
        d["costIncluded"] = .bool(true)
        return ["details": .object(d)]
    }

    /// Knopf „Keine Kosten / nicht stattgefunden“: nur wenn der Preis fehlt (Eintrag und Kreuzfahrt).
    static func showsNone(_ q: CostQuestion) -> Bool { q.missing.contains("cost") }

    /// Zuletzt benutzte Währung (wie `lastCurrency` in TripExtras.tsx).
    static func lastCurrency(_ questions: [CostQuestion]) -> String {
        questions.compactMap(\.current.currency).first { !$0.isEmpty } ?? "EUR"
    }

    /// „Keine Kosten / nicht stattgefunden“: Eintrag = alle bisherigen `details` plus `costNone: true`;
    /// Kreuzfahrt (hat keine Marker) = 0, bezahlt, in der bisherigen oder zuletzt benutzten Währung.
    static func noneBody(_ q: CostQuestion, details: [String: JSONValue], lastCurrency: String) -> [String: JSONValue] {
        if q.target == "cruise" {
            let cur = q.current.currency.flatMap { $0.isEmpty ? nil : $0 } ?? lastCurrency
            return ["cost": .number(0), "currency": .string(cur), "paymentStatus": .string("paid"), "paidAmount": .null, "dueDate": .null]
        }
        var d = details
        d["costNone"] = .bool(true)
        return ["details": .object(d)]
    }

    static func subtitle(_ q: CostQuestion) -> String {
        [q.date.map { SearchLogic.dotDate($0) }, q.provider, q.confirmation.map { "Buchung \($0)" }].compactMap { $0 }.joined(separator: " · ")
    }

    static func done(saved: Int, total: Int) -> String {
        total == 0 ? "Alle Kosten sind vollständig."
            : "Durch: \(saved) von \(total) beantwortet. Übersprungenes fragt das Interview beim nächsten Mal wieder."
    }
}

/// Anzeige beim Preis eines Eintrags ohne Betrag: `details.costNone` bzw. `details.costIncluded`.
nonisolated enum CostMarker {
    static let keys: Set<String> = ["costNone", "costIncluded"]

    static func text(_ details: [String: JSONValue]?) -> String? {
        guard let d = details else { return nil }
        if d["costNone"] == .bool(true) { return "keine Kosten" }
        if d["costIncluded"] == .bool(true) { return "in anderem Preis enthalten" }
        return nil
    }
}

// MARK: - Suche

nonisolated struct SearchHit: Codable, Hashable, Identifiable {
    let tripId: String
    let tripTitle: String
    let archived: Bool?
    /// trip, item, cruise, day, document, packing
    let kind: String
    let id: String
    let title: String
    let snippet: String?
    let date: String?
    var uid: String { "\(kind)-\(id)" }
}

nonisolated struct SearchResponse: Codable {
    let hits: [SearchHit]
}

/// Gespeicherte Daten einer Reise für die Suche ohne Netz.
struct OfflineTripData {
    let trip: TripSummary
    let detail: TripDetail?
    let timeline: Timeline?
    let packing: PackingList?
}

enum SearchLogic {
    static let kinds = ["trip": "🧭 Reise", "item": "📌 Eintrag", "cruise": "🚢 Kreuzfahrt", "day": "⚓ Hafentag", "document": "📎 Dokument",
                        "packing": "🧳 Packliste"]

    /// „2027-07-01“ → „01.07.2027“ (wie die Web-App).
    static func dotDate(_ iso: String) -> String {
        String(iso.prefix(10)).split(separator: "-").reversed().joined(separator: ".")
    }

    static func minLength(_ q: String) -> Bool { q.trimmingCharacters(in: .whitespaces).count >= 2 }

    /// „📌 Eintrag · Mittelmeer (Archiv) · 08.05.2027“
    static func line(_ h: SearchHit) -> String {
        "\(kinds[h.kind] ?? h.kind) · \(h.tripTitle)\(h.archived == true ? " (Archiv)" : "")\(h.date.map { " · \(dotDate($0))" } ?? "")"
    }

    /// Ausschnitt um den Treffer wie `snippet` in extras.ts.
    static func snippet(_ fields: [String?], _ q: String) -> String {
        for f in fields.compactMap({ $0 }) {
            guard let r = f.range(of: q, options: [.caseInsensitive, .diacriticInsensitive]) else { continue }
            let at = f.distance(from: f.startIndex, to: r.lowerBound)
            let len = f.distance(from: r.lowerBound, to: r.upperBound)
            let from = max(0, at - 30)
            let to = min(f.count, at + len + 50)
            let s = f.index(f.startIndex, offsetBy: from)
            let e = f.index(f.startIndex, offsetBy: to)
            return (at > 30 ? "…" : "") + String(f[s..<e]) + (to < f.count ? "…" : "")
        }
        return ""
    }

    private static func matches(_ fields: [String?], _ q: String) -> Bool {
        fields.contains { $0?.range(of: q, options: [.caseInsensitive, .diacriticInsensitive]) != nil }
    }

    private static func detailText(_ d: StringMap?) -> String? {
        guard let v = d?.values, !v.isEmpty else { return nil }
        return v.keys.sorted().compactMap { v[$0] }.joined(separator: " · ")
    }

    private static func infoText(_ i: [Info]?) -> String? {
        guard let i, !i.isEmpty else { return nil }
        return i.map { "\($0.label) \($0.value)" }.joined(separator: " · ")
    }

    /// Suche ohne Netz in den gespeicherten Reisen, dieselben Felder wie der Server.
    static func offline(_ query: String, in data: [OfflineTripData]) -> [SearchHit] {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard q.count >= 2 else { return [] }
        var hits: [SearchHit] = []
        for d in data {
            let t = d.trip
            func hit(_ kind: String, _ id: String, _ title: String, _ snip: String, _ date: String?) {
                hits.append(SearchHit(tripId: t.id, tripTitle: t.title, archived: t.archived, kind: kind, id: id, title: title,
                                      snippet: snip, date: date))
            }
            let tripFields = [t.title, d.detail?.trip?.notes]
            if matches(tripFields, q) { hit("trip", t.id, t.title, snippet(tripFields, q), t.startDate ?? t.effectiveStartDate) }
            var seen = Set<String>()
            for e in d.timeline?.phases.flatMap(\.days).flatMap(\.entries) ?? [] where seen.insert(e.itemId).inserted {
                let i = e.item
                let f = [i.title, i.location, i.provider, i.confirmation, i.notes, detailText(i.details), infoText(i.infos)]
                if matches(f, q) { hit("item", i.id, i.title, snippet(f, q), String(i.startLocal.prefix(10))) }
            }
            for c in d.detail?.cruises ?? [] {
                let f = [c.shipName, c.cruiseLine, c.cabin.map { "Kabine \($0)" }, c.bookingRef, c.notes]
                if matches(f, q) { hit("cruise", c.id, c.shipName ?? "Kreuzfahrt", snippet(f, q), nil) }
                for day in c.days ?? [] {
                    let f = [day.portName, day.country, day.notes]
                    if matches(f, q) { hit("day", day.id, day.portName ?? day.date, snippet(f, q), day.date) }
                }
            }
            for a in d.detail?.attachments ?? [] where matches([a.filename], q) {
                hit("document", a.id, a.filename, a.filename, a.createdAt.map { String($0.prefix(10)) })
            }
            for p in d.packing?.items ?? [] where matches([p.text], q) {
                hit("packing", p.id, p.text, p.text, nil)
            }
        }
        return Array(hits.sorted { a, b in
            let aa = a.archived == true, ba = b.archived == true
            if aa != ba { return !aa }
            return (a.date ?? "") > (b.date ?? "")
        }.prefix(60))
    }
}

// MARK: - Als Vorlage

nonisolated struct CopyResponse: Codable {
    let tripId: String
}

enum CopyLogic {
    static let note = "Alle Einträge, Route und Zusatzinfos werden auf das neue Datum verschoben. Preise, Zahlungen, Buchungsnummern, Gate, Sitzplätze, Kabine, Dokumente und Mitreisende werden nicht übernommen."

    static func defaultTitle(_ title: String) -> String { "\(title) (Kopie)" }

    static func body(title: String, startDate: String, packing: Bool) -> [String: JSONValue] {
        ["title": .string(title.trimmingCharacters(in: .whitespaces)), "startDate": .string(startDate), "packing": .bool(packing)]
    }
}

// MARK: - Statistik

nonisolated struct TopPort: Codable, Hashable {
    let name: String
    let visits: Int
}

nonisolated struct YearStats: Codable, Hashable {
    let year: String
    let trips: Int
    let nights: Int
    let costs: [String: Double]
}

nonisolated struct TripStats: Codable {
    let trips: Int
    let nights: Int
    let cruiseNights: Int
    let seaDays: Int
    let hotelNights: Int
    let flights: Int
    let trains: Int?
    let ports: Int
    let countries: [String]
    let topPorts: [TopPort]
    let byYear: [YearStats]
}

enum StatsLogic {
    static func tiles(_ s: TripStats) -> [(value: Int, label: String)] {
        [(s.trips, "Reisen"), (s.nights, "Nächte unterwegs"), (s.cruiseNights, "Nächte an Bord"), (s.seaDays, "Seetage"),
         (s.ports, "Häfen"), (s.countries.count, "Länder"), (s.flights, "Flüge"), (s.hotelNights, "Hotelnächte")]
    }

    static func topPorts(_ s: TripStats) -> String? {
        s.topPorts.isEmpty ? nil : "Häufigste Häfen: " + s.topPorts.prefix(5).map { "\($0.name) (\($0.visits))" }.joined(separator: ", ")
    }

    /// „2027: 2 Reisen, 14 Nächte · 3'480 EUR, 900 CHF“
    static func year(_ y: YearStats) -> String {
        let costs = y.costs.sorted { $0.value > $1.value }.map { "\(amount($0.value)) \($0.key)" }.joined(separator: ", ")
        return "\(y.year): \(y.trips) \(y.trips == 1 ? "Reise" : "Reisen"), \(y.nights) Nächte" + (costs.isEmpty ? "" : " · \(costs)")
    }

    static func amount(_ v: Double) -> String {
        let f = NumberFormatter()
        f.locale = Locale(identifier: "de_CH")
        f.numberStyle = .decimal
        f.maximumFractionDigits = 0
        return f.string(from: NSNumber(value: v)) ?? String(Int(v))
    }
}

// MARK: - Notfall

nonisolated struct EmergencyShip: Codable, Hashable {
    let shipName: String
    let cruiseLine: String?
    let cabin: String?
    let bookingRef: String?
}

nonisolated struct EmergencySection: Codable, Hashable {
    let title: String
    let subtitle: String?
    let infos: [Info]
}

nonisolated struct EmergencyBooking: Codable, Hashable {
    let title: String
    let provider: String?
    let confirmation: String
}

nonisolated struct Emergency: Codable {
    let ships: [EmergencyShip]
    let sections: [EmergencySection]
    let bookings: [EmergencyBooking]
}

enum EmergencyLogic {
    static let cardBlock = "Kartensperre (Deutschland, Schweiz): 116 116"
    static let empty = "Keine Notruf- oder Telefonnummern an dieser Reise. Die KI ergänzt Notrufnummern des Landes beim Lesen von Buchungen; eigene trägst du als Zusatzinfo ein."

    static func tel(_ v: String) -> URL? {
        URL(string: "tel:" + v.filter { $0.isNumber || $0 == "+" })
    }

    static func shipLine(_ s: EmergencyShip) -> String {
        [s.shipName, s.cruiseLine, s.cabin.map { "Kabine \($0)" }, s.bookingRef.map { "Buchung \($0)" }].compactMap { $0 }.joined(separator: " · ")
    }

    /// Laufende Reise für die Kurzbefehl-Aktion „Notfall“ auf dem App-Symbol (erste laufende, sonst nächste kommende).
    static func quickActionTrip(_ trips: [TripSummary], today: String) -> TripSummary? {
        let active = trips.filter { TripArchive.isActive($0, today: today) }
        return active.first { ($0.effectiveStartDate ?? "9999").prefix(10) <= today }
    }
}

// MARK: - Server

extension APIClient {
    func readiness(tripId: String) async throws -> Readiness {
        try await send("GET", "/api/trips/\(Self.pathID(tripId))/readiness")
    }

    func costInterview(tripId: String) async throws -> CostInterviewResponse {
        try await send("GET", "/api/trips/\(Self.pathID(tripId))/costs/interview")
    }

    func search(_ q: String) async throws -> SearchResponse {
        let query = q.trimmingCharacters(in: .whitespaces).addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        return try await send("GET", "/api/search?q=\(query)")
    }

    func copyTrip(tripId: String, _ body: JSONBody) async throws -> CopyResponse {
        try await send("POST", "/api/trips/\(Self.pathID(tripId))/copy", body: body)
    }

    func stats() async throws -> TripStats {
        try await send("GET", "/api/stats")
    }

    func emergencyRaw(tripId: String) async throws -> (data: Data, emergency: Emergency) {
        let data = try await perform("GET", "/api/trips/\(Self.pathID(tripId))/emergency", body: nil)
        return (data, try Self.decode(Emergency.self, from: data))
    }

    func reportHTML(tripId: String) async throws -> Data {
        try await perform("GET", "/api/trips/\(Self.pathID(tripId))/report", body: nil, long: true)
    }
}

// ENDE TripExtras.swift
