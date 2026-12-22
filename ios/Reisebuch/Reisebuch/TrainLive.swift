//
//  TrainLive.swift
//  Reisebuch
//
//  Neu in 1.7.0 (Server 1.7.0): Live-Zugstatus (GET /trips/:id/train-status, Zeile wie `trainLine` in Trip.tsx), Zugang zur
//  Deutschen Bahn (Admin, wie TrainStatus.tsx), Home Assistant (Admin, wie HomeAssistant.tsx), Fristen und Pass (Logik für
//  Formular und Einreise). Getestet in V17Tests.
//

import Foundation

nonisolated struct TrainLive: Codable, Equatable {
    var provider: String? = nil
    var station: String? = nil
    var depScheduled: String? = nil
    var depRevised: String? = nil
    var delayMinutes: Int? = nil
    var cancelled: Bool? = nil
    var platform: String? = nil
    var platformPlanned: String? = nil
    var messages: [String]? = nil
    var checkedAt: String? = nil
    var error: String? = nil
}

/// Umstieg von diesem Zug in den nächsten (1.8.0, Server 1.9.0): `connections` in GET /trips/:id/train-status.
nonisolated struct TrainTransfer: Codable, Equatable {
    var nextItemId: String? = nil
    var station: String? = nil
    var arrRevised: String? = nil
    var arrDelay: Int? = nil
    var estimated: Bool? = nil
    var depRevised: String? = nil
    var plannedMinutes: Int? = nil
    var minutes: Int? = nil
    var checkedAt: String? = nil
    /// ok, tight, missed (mit dem persönlichen Zeitbedarf des Abfragenden)
    var level: String? = nil
    var needMinutes: Int? = nil
    var needNormalMinutes: Int? = nil
    var nextCancelled: Bool? = nil
    /// Nächste direkte Züge bei verpasstem Anschluss oder Ausfall (1.9.0, Server 1.11.0).
    var alternatives: [NextTrain]? = nil
}

nonisolated struct NextTrain: Codable, Equatable {
    var train: String
    var time: String
    var platform: String? = nil
}

nonisolated struct TrainStatusResponse: Codable {
    let enabled: Bool?
    let db: Bool?
    let trains: [String: TrainLive]?
    var connections: [String: TrainTransfer]? = nil
}

enum TrainLiveLogic {
    /// „Live: +12 min, Abfahrt 14:44, Gleis 9 (statt 7), Reparatur am Zug · Stand 14:20 (Deutsche Bahn)“
    static func line(_ l: TrainLive, tz: TimeZone = .current) -> String {
        let state: String
        if l.cancelled == true {
            state = "fällt aus"
        } else if let d = l.delayMinutes, d >= 3 {
            state = "+\(d) min, Abfahrt \(FlightLiveLogic.clock(l.depRevised) ?? "?")"
        } else {
            state = "pünktlich"
        }
        var platform = ""
        if l.cancelled != true, let p = l.platform, !p.isEmpty {
            platform = ", Gleis \(p)"
            if let planned = l.platformPlanned, !planned.isEmpty, planned != p { platform += " (statt \(planned))" }
        }
        let reason = l.messages?.first.map { ", \($0)" } ?? ""
        let source = l.provider == "db" ? "Deutsche Bahn" : "SBB"
        return "Live: \(state)\(platform)\(reason) · Stand \(FlightLiveLogic.checkedClock(l.checkedAt, tz: tz)) (\(source))"
    }

    /// Rot: Ausfall oder ab 5 min Verspätung.
    static func isAlert(_ l: TrainLive) -> Bool {
        l.cancelled == true || (l.delayMinutes ?? 0) >= 5
    }

    static func shows(_ l: TrainLive?, past: Bool) -> Bool {
        !past && l?.checkedAt != nil
    }

    /// „Umstieg Bochum Hbf: noch 1 min (geplant 7 min, nötig 5 min normal, 10 min persönlich) · Ankunft 16:23 (+6)“ wie `transferLine` in Trip.tsx.
    static func transferLine(_ t: TrainTransfer) -> String {
        let station = t.station ?? "?"
        let next = nextText(t.alternatives)
        if t.nextCancelled == true { return "⚠️ Umstieg \(station): Anschlusszug fällt aus\(next)" }
        let missed = t.level == "missed"
        let state = missed
            ? "nicht erreichbar (Ankunft \(FlightLiveLogic.clock(t.arrRevised) ?? "?"), Abfahrt \(FlightLiveLogic.clock(t.depRevised) ?? "?"))"
            : "noch \(t.minutes ?? 0) min"
        let need = t.needMinutes ?? 5
        let normal = t.needNormalMinutes ?? need
        let needText = need != normal ? "\(normal) min normal, \(need) min persönlich" : "\(need) min"
        let arr = !missed && (t.arrDelay ?? 0) != 0 ? " · Ankunft \(FlightLiveLogic.clock(t.arrRevised) ?? "?") (+\(t.arrDelay ?? 0))" : ""
        let warn = isTransferAlert(t) ? "⚠️ " : ""
        return "\(warn)Umstieg \(station): \(state) (geplant \(t.plannedMinutes ?? 0) min, nötig \(needText))\(arr)\(t.estimated == true ? ", geschätzt" : "")\(next)"
    }

    /// „. Nächster: ICE 517 um 17:02, Gl. 6; danach ICE 519 um 18:02“ oder leer.
    static func nextText(_ list: [NextTrain]?) -> String {
        guard let list, !list.isEmpty else { return "" }
        let parts = list.map { n in
            "\(n.train) um \(FlightLiveLogic.clock(n.time) ?? "?")" + ((n.platform ?? "").isEmpty ? "" : ", Gl. \(n.platform ?? "")")
        }
        return ". Nächster: " + parts.joined(separator: "; danach ")
    }

    static func isTransferAlert(_ t: TrainTransfer) -> Bool {
        t.level == "tight" || t.level == "missed" || t.nextCancelled == true
    }

    /// Enthält der Ablauf einen Zug?
    nonisolated static func has(_ t: Timeline) -> Bool {
        t.phases.contains { $0.days.contains { $0.entries.contains { $0.item.type == "train" } } }
    }
}

// MARK: - Fristen und Pass

nonisolated enum DeadlineLogic {
    /// Datum aus „YYYY-MM-DD“ oder „YYYY-MM-DDTHH:MM“; sonst nil.
    static func date(_ v: String?) -> String? {
        guard let v, v.count >= 10 else { return nil }
        let d = String(v.prefix(10))
        return d.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil ? d : nil
    }

    /// Fristen gibt es bei allen Einträgen mit Preis, nicht bei Notiz und Ausgabe (wie ItemForm.tsx).
    static func offered(type: String) -> Bool {
        type != "note" && type != "expense"
    }

    /// Body für PATCH /me/settings: leer = löschen.
    static func passportBody(_ date: String?) -> [String: JSONValue] {
        ["passportExpiry": date.flatMap(Self.date).map { .string($0) } ?? .null]
    }
}

// MARK: - Einstellungen (Admin)

nonisolated struct TrainStatusConfig: Decodable {
    let dbConfigured: Bool
    let dbClientHint: String?
    let sbb: Bool?
}

nonisolated struct HaConfig: Decodable {
    let configured: Bool
    let webhookHint: String?
    let lastAt: String?
    let lastOk: Bool?
    let lastError: String?
}

nonisolated struct HaTestResult: Decodable {
    nonisolated struct Sent: Decodable {
        nonisolated struct Trip: Decodable {
            let title: String
            let departureAt: String
            let returnAt: String
            let byCar: Bool?
        }
        let away: Bool?
        let trip: Trip?
        let ollama: String?
    }
    let ok: Bool
    let error: String?
    let sent: Sent?
    let config: HaConfig?
}

enum HaLogic {
    /// Adresse wie http(s)://…/api/webhook/<id> mit id ab 8 Zeichen (wie der Server prüft).
    static func valid(_ url: String) -> Bool {
        url.trimmingCharacters(in: .whitespaces).range(of: #"^https?://[^\s/]+/api/webhook/[A-Za-z0-9_-]{8,}$"#, options: .regularExpression) != nil
    }

    static func statusText(_ c: HaConfig) -> String {
        guard c.configured else { return "Nicht eingerichtet." }
        var t = "Eingerichtet: \(c.webhookHint ?? "…")."
        if c.lastOk == false { t += " Fehler: \(c.lastError ?? "?")" } else if c.lastAt != nil { t += " Letzte Meldung angenommen." }
        return t
    }
}

// MARK: - Aufrufe (nur App)

extension APIClient {
    func trainStatus(tripId: String) async throws -> TrainStatusResponse {
        try await send("GET", "/api/trips/\(Self.pathID(tripId))/train-status")
    }

    func trainStatusConfig() async throws -> TrainStatusConfig {
        try await send("GET", "/api/train-status/config")
    }

    func putTrainStatusConfig(clientId: String?, apiKey: String?) async throws -> TrainStatusConfig {
        let body: JSONBody = ["dbClientId": clientId.map { .string($0) } ?? .null, "dbApiKey": apiKey.map { .string($0) } ?? .null]
        let data = try await perform("PUT", "/api/train-status/config", body: try JSONEncoder().encode(body), long: true)
        return try Self.decode(TrainStatusConfig.self, from: data)
    }

    func haConfig() async throws -> HaConfig {
        try await send("GET", "/api/ha/config")
    }

    func putHaConfig(url: String?) async throws -> HaConfig {
        let body: JSONBody = ["webhookUrl": url.map { .string($0) } ?? .null]
        let data = try await perform("PUT", "/api/ha/config", body: try JSONEncoder().encode(body), long: true)
        return try Self.decode(HaConfig.self, from: data)
    }

    func haTest() async throws -> HaTestResult {
        let data = try await perform("POST", "/api/ha/test", body: try JSONEncoder().encode(JSONBody()), long: true)
        return try Self.decode(HaTestResult.self, from: data)
    }
}

// ENDE TrainLive.swift
