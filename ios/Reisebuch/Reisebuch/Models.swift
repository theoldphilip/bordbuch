//
//  Models.swift
//  Reisebuch
//
//  Antworten des Servers, gespiegelt aus web/src/types.ts (Vertrag: docs/API.md).
//  Feldnamen bleiben camelCase wie auf dem Server. Aufzählungen (kind, type, level …) sind
//  bewusst Strings: Kommt ein neuer Wert dazu, darf die App nicht beim Dekodieren scheitern.
//  Neue oder unbekannte Felder werden ignoriert, alles nicht Zwingende ist optional.
//  Gehört zu App und ReisebuchShare (darum nonisolated).
//

import Foundation

// MARK: - Anmeldung

nonisolated struct User: Codable, Equatable {
    let id: String
    let username: String
    let displayName: String
    let isAdmin: Bool?
}

nonisolated struct LoginResponse: Codable {
    let user: User
    let token: String
}

nonisolated struct ServerVersion: Codable {
    let version: String?
    let builtAt: String?
    let schema: Int?
}

nonisolated struct APIErrorBody: Codable {
    let error: String?
}

// MARK: - Reisen

nonisolated struct TripSummary: Codable, Identifiable, Equatable {
    let id: String
    let title: String
    let kind: String?
    let startDate: String?
    let endDate: String?
    let effectiveStartDate: String?
    let effectiveEndDate: String?
    let role: String?
    let ships: [String]?
    let memberCount: Int?
    let updatedAt: String?
    /// Für den angemeldeten Benutzer archiviert (seit Server 0.18.0); fehlt bei älterem Server = nicht archiviert.
    var archived: Bool? = nil
    var archivedAt: String? = nil
}

// MARK: - Reise im Detail (GET /trips/:id)

/// Kreuzfahrt mit Schiffsdaten, Preis und Tagen (aus `TripDetail.cruises`).
nonisolated struct CruiseSummary: Codable, Hashable, Identifiable {
    let id: String
    let shipName: String?
    let cruiseLine: String?
    let cabin: String?
    let bookingRef: String?
    var notes: String? = nil
    var cost: Double? = nil
    var currency: String? = nil
    var paymentStatus: String? = nil
    var paidAmount: Double? = nil
    var dueDate: String? = nil
    var infos: [Info]? = nil
    var days: [CruiseDay]? = nil
}

/// Stammdaten der Reise (aus `TripDetail.trip`).
nonisolated struct TripInfo: Codable, Hashable {
    let id: String
    let title: String
    let kind: String?
    let startDate: String?
    let endDate: String?
    let notes: String?
}

/// Ausschnitt aus `TripDetail`; weitere Felder werden ignoriert.
nonisolated struct TripDetail: Codable {
    var trip: TripInfo? = nil
    let role: String?
    let cruises: [CruiseSummary]?
    var attachments: [Attachment]? = nil
    var members: [Member]? = nil
    /// Für mich archiviert (seit Server 0.18.0).
    var archived: Bool? = nil
}

/// Mitglied einer Reise (owner, editor, viewer).
nonisolated struct Member: Codable, Hashable, Identifiable {
    let userId: String
    let username: String?
    let displayName: String
    let role: String
    var id: String { userId }
}

// MARK: - Zusatzinfos

nonisolated struct Info: Codable, Hashable {
    let label: String
    let value: String
    /// phone, emergency, email, link, text
    let kind: String
    /// user, document, ai, web (ai und web: bitte prüfen)
    let source: String?
}

// MARK: - Kreuzfahrt-Tag

nonisolated struct CruiseDay: Codable, Identifiable, Hashable {
    let id: String
    let cruiseId: String?
    let date: String
    /// embarkation, port, sea, disembarkation
    let kind: String
    let portName: String?
    let country: String?
    let timezone: String?
    let arrival: String?
    let departure: String?
    let allAboard: String?
    let tender: Bool?
    let notes: String?
    let infos: [Info]?
    /// Bordzeit minus Ortszeit in Minuten (seit Server 0.19.0); nil = gleich.
    var shipOffset: Int? = nil
}

// MARK: - Eintrag

nonisolated struct Item: Codable, Identifiable, Hashable {
    let id: String
    let tripId: String?
    let type: String
    let title: String
    let startLocal: String
    let startTz: String?
    let endLocal: String?
    let endTz: String?
    let location: String?
    let confirmation: String?
    let provider: String?
    let notes: String?
    let cruiseDayId: String?
    let cost: Double?
    let currency: String?
    let paymentStatus: String?
    let paidAmount: Double?
    let dueDate: String?
    let details: StringMap?
    let infos: [Info]?

    var detailMap: [String: String] { details?.values ?? [:] }
}

/// Beliebiger JSON-Wert. Wird für `details` gebraucht: Beim Übernehmen der Reisetag-Abfrage schickt die App alle
/// bisherigen Schlüssel unverändert zurück (der Server ersetzt `details` als Ganzes), auch Zahlen oder null.
nonisolated enum JSONValue: Codable, Hashable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case null
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let d = try? c.decode(Double.self) { self = .number(d) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case let .string(s): try c.encode(s)
        case let .number(d): try c.encode(d)
        case let .bool(b): try c.encode(b)
        case .null: try c.encodeNil()
        case let .array(a): try c.encode(a)
        case let .object(o): try c.encode(o)
        }
    }

    /// Lesbarer Text für die Anzeige; null, Listen und Objekte haben keinen.
    var text: String? {
        switch self {
        case let .string(s): return s
        case let .number(d): return d == d.rounded() && abs(d) < 1e15 ? String(Int64(d)) : String(d)
        case let .bool(b): return b ? "ja" : "nein"
        default: return nil
        }
    }
}

/// `details` eines Eintrags: die rohen Werte (zum Zurückschicken) und daraus die Texte (zur Anzeige).
/// Ein abweichender Wert macht die Antwort nicht unlesbar; ohne Text wird er nur nicht angezeigt.
nonisolated struct StringMap: Codable, Hashable {
    let raw: [String: JSONValue]
    var values: [String: String] { raw.compactMapValues(\.text) }

    init(raw: [String: JSONValue]) { self.raw = raw }

    init(from decoder: Decoder) throws {
        raw = (try? decoder.singleValueContainer().decode([String: JSONValue].self)) ?? [:]
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(raw)
    }
}

// MARK: - KI-Status und Reisetag-Abfrage

nonisolated struct AIStatus: Codable, Equatable {
    var enabled: Bool? = nil
    var placeLookup: Bool? = nil
    var research: Bool? = nil
    var review: Bool? = nil
    /// Einreise-Prüfung mit Websuche (Server 1.6.0).
    var entryCheck: Bool? = nil
    /// Anbieter in Reihenfolge, z. B. ["Claude", "ChatGPT"].
    var providers: [String]? = nil
    /// Anbieter und Modell, die zuletzt geantwortet haben.
    var model: String? = nil
}

nonisolated struct PlaceLookupSource: Codable, Hashable {
    let title: String?
    let url: String?
}

nonisolated struct PlaceLookupFinding: Codable, Hashable {
    let key: String
    let label: String
    let value: String
    /// Was bisher eingetragen ist, zum Vergleich.
    let current: String?
    let source: PlaceLookupSource?
    let note: String?
}

nonisolated struct PlaceLookup: Codable, Hashable {
    /// pending, done, failed
    let status: String
    let startedAt: String?
    let finishedAt: String?
    let error: String?
    let summary: String?
    let searches: Int?
    let queries: [String]?
    let findings: [PlaceLookupFinding]?
}

nonisolated struct PlaceLookupResponse: Codable {
    let lookup: PlaceLookup?
}

// MARK: - Timeline

nonisolated struct TimelineEntry: Codable, Hashable {
    let itemId: String
    /// start oder end (zweiter Auftritt eines mehrtägigen Eintrags)
    let role: String
    let time: String?
    let timezone: String?
    let item: Item
}

nonisolated struct TimelineDay: Codable, Hashable {
    let date: String
    let cruiseDay: CruiseDay?
    let entries: [TimelineEntry]
}

nonisolated struct TimelinePhase: Codable, Hashable {
    let kind: String
    let title: String
    let cruiseId: String?
    let startDate: String?
    let endDate: String?
    let days: [TimelineDay]
}

nonisolated struct WarningAck: Codable, Hashable {
    let by: String?
    let at: String?
}

nonisolated struct TimelineWarning: Codable, Hashable {
    /// error, warning, info
    let level: String
    let code: String?
    let message: String
    let itemId: String?
    let cruiseId: String?
    let cruiseDayId: String?
    let personal: Bool?
    let role: String?
    let key: String?
    let ack: WarningAck?
}

nonisolated struct Pace: Codable, Hashable {
    let enabled: Bool?
    let factor: Double?
    let extraMinutes: Int?
}

nonisolated struct Timeline: Codable {
    let tripId: String
    let updatedAt: String?
    let defaultTimezone: String?
    let pace: Pace?
    let phases: [TimelinePhase]
    let warnings: [TimelineWarning]
}

// MARK: - Benachrichtigungen (APNs)

nonisolated struct APNsStatus: Decodable {
    let enabled: Bool
}

nonisolated struct PushTestResponse: Decodable {
    struct Result: Decodable {
        let deviceName: String?
        let kind: String?
        let ok: Bool
        let error: String?
    }
    let results: [Result]
}

// ENDE Models.swift
