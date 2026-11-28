//
//  FlightLive.swift
//  Reisebuch
//
//  Live-Flugstatus (Auftrag 0.10.0, Server 0.15.0): Modelle von GET /trips/:id/flight-status, die Zeile im Ablauf wie `liveLine` in
//  Trip.tsx, Kurztext fürs Widget, Einstellungen des Admins (FlightStatus.tsx). Getestet in LiveTests.
//

import Foundation

nonisolated struct FlightLive: Codable, Equatable {
    var status: String? = nil
    var cancelled: Bool? = nil
    var diverted: Bool? = nil
    var depScheduled: String? = nil
    var depRevised: String? = nil
    var arrScheduled: String? = nil
    var arrRevised: String? = nil
    var delayMinutes: Int? = nil
    var terminal: String? = nil
    var checkinDesk: String? = nil
    var gate: String? = nil
    var baggageBelt: String? = nil
    var arrTerminal: String? = nil
    var arrGate: String? = nil
    var depAirport: String? = nil
    var arrAirport: String? = nil
    var checkedAt: String? = nil
    var error: String? = nil
}

nonisolated struct FlightStatusResponse: Codable {
    let enabled: Bool?
    let flights: [String: FlightLive]?
}

enum FlightLiveLogic {
    /// Uhrzeit aus „YYYY-MM-DDTHH:MM“.
    static func clock(_ local: String?) -> String? {
        guard let l = local, l.count >= 16 else { return nil }
        return String(l.dropFirst(11).prefix(5))
    }

    /// Zeitpunkt der Abfrage (ISO, UTC) als Uhrzeit des Geräts, wie toLocaleTimeString der Web-App.
    static func checkedClock(_ iso: String?, tz: TimeZone = .current) -> String {
        guard let iso else { return "?" }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let d = f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso) else { return "?" }
        let out = DateFormatter()
        out.locale = Locale(identifier: "de_DE")
        out.timeZone = tz
        out.dateFormat = "HH:mm"
        return out.string(from: d)
    }

    /// Zustand ohne „Live:“ und Stand, wie liveLine.
    static func state(_ l: FlightLive) -> String {
        if l.cancelled == true { return "annulliert" }
        if l.diverted == true { return "umgeleitet" }
        if let d = l.delayMinutes, d >= 5 { return "+\(d) min, Abflug \(clock(l.depRevised) ?? "?")" }
        let s = (l.status ?? "").lowercased()
        if s.contains("landed") || s.contains("arrived") { return "gelandet" + (clock(l.arrRevised).map { " \($0)" } ?? "") }
        if s.contains("departed") || s.contains("enroute") { return "gestartet" }
        return "planmäßig"
    }

    /// „Live: +45 min, Abflug 10:25 · Stand 07:42“
    static func line(_ l: FlightLive, tz: TimeZone = .current) -> String {
        "Live: \(state(l)) · Stand \(checkedClock(l.checkedAt, tz: tz)) (AeroDataBox)"
    }

    /// Rot: Annullierung oder ab 15 min Verspätung.
    static func isAlert(_ l: FlightLive) -> Bool {
        l.cancelled == true || (l.delayMinutes ?? 0) >= 15
    }

    /// Angezeigt wird nur, was schon abgefragt ist (checkedAt) und nicht vorbei.
    static func shows(_ l: FlightLive?, past: Bool) -> Bool {
        !past && l?.checkedAt != nil
    }

    /// Kurztext fürs Widget: nur bei Verspätung oder Annullierung.
    static func widgetText(_ l: FlightLive?) -> String? {
        guard let l else { return nil }
        if l.cancelled == true { return "annulliert" }
        if let d = l.delayMinutes, d >= 5 { return "+\(d) min" }
        return nil
    }
}

// MARK: - Einstellungen (Admin)

nonisolated struct FlightStatusConfig: Decodable {
    let configurable: Bool?
    let configured: Bool
    let source: String?
    let keyHint: String?
    let monthlyLimit: Int?
    let usedThisMonth: Int?
}

enum FlightConfigBody {
    static func key(_ key: String?) -> [String: JSONValue] {
        ["key": key.map { .string($0.trimmingCharacters(in: .whitespacesAndNewlines)) } ?? .null]
    }

    /// Nur Ziffern; leer oder 0 = nichts senden.
    static func limit(_ text: String) -> [String: JSONValue]? {
        guard let n = Int(text.filter(\.isNumber)), n > 0 else { return nil }
        return ["monthlyLimit": .number(Double(n))]
    }
}

// MARK: - Aufrufe (nur App)

extension APIClient {
    func flightStatusRaw(tripId: String) async throws -> (data: Data, status: FlightStatusResponse) {
        let data = try await perform("GET", "/api/trips/\(Self.pathID(tripId))/flight-status", body: nil)
        return (data, try Self.decode(FlightStatusResponse.self, from: data))
    }

    func flightStatusConfig() async throws -> FlightStatusConfig {
        try await send("GET", "/api/flight-status/config")
    }

    func putFlightStatusConfig(_ body: JSONBody) async throws -> FlightStatusConfig {
        let data = try await perform("PUT", "/api/flight-status/config", body: try JSONEncoder().encode(body), long: true)
        return try Self.decode(FlightStatusConfig.self, from: data)
    }
}

// ENDE FlightLive.swift
