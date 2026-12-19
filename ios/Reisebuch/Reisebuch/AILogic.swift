//
//  AILogic.swift
//  Reisebuch
//
//  KI-Funktionen wie in der Web-App (Auftrag 0.8.0), ohne Oberfläche: Modelle für „Reise prüfen“ (TripReviewDialog.tsx), Recherche im
//  Internet (ResearchPanel.tsx) und KI-Einstellungen (settings/Ai.tsx), Sichtbarkeit der Knöpfe nach /ai/status und Rolle, Bodies der
//  Aufrufe, Übernahme des vorgeschlagenen Reisenamens. Getestet in AILogicTests.
//

import Foundation

// MARK: - Reise prüfen

nonisolated struct ReviewFinding: Decodable, Hashable {
    /// error, warning, hint
    let severity: String
    let title: String
    let text: String?
    let itemIds: [String]?
    let dayIds: [String]?
    let suggestion: String?
}

nonisolated struct TripReview: Decodable {
    /// pending, done, failed
    let status: String
    let summary: String?
    let findings: [ReviewFinding]?
    let error: String?
    let finishedAt: String?
    let model: String?
    /// Vom Server selbst gestartet, 7 oder 1 Tag vor der Reise (Server 1.6.0).
    var auto: Bool? = nil
}

nonisolated struct TripReviewState: Decodable {
    let review: TripReview?
    let stale: Bool?
}

enum ReviewLogic {
    static func rank(_ severity: String) -> Int {
        switch severity {
        case "error": return 0
        case "warning": return 1
        default: return 2
        }
    }

    /// Fehler zuerst, dann Warnungen, dann Hinweise; innerhalb gleicher Schwere wie geliefert.
    static func sorted(_ findings: [ReviewFinding]) -> [ReviewFinding] {
        findings.enumerated().sorted { a, b in
            rank(a.element.severity) != rank(b.element.severity) ? rank(a.element.severity) < rank(b.element.severity) : a.offset < b.offset
        }.map(\.element)
    }

    /// Symbol und Bezeichnung wie die Web-App.
    static func label(_ severity: String) -> (icon: String, label: String) {
        switch severity {
        case "error": return ("⛔", "Fehler")
        case "warning": return ("⚠️", "Warnung")
        default: return ("💡", "Hinweis")
        }
    }

    /// Farbe: Fehler rot, Warnung orange, Hinweis neutral (Web: check-error, check-warning, ohne Klasse).
    static func colorName(_ severity: String) -> String {
        switch severity {
        case "error": return "red"
        case "warning": return "orange"
        default: return "secondary"
        }
    }

    /// „1 Fehler · 2 Warnungen · 0 Hinweise“ bzw. „Keine Auffälligkeiten.“
    static func countText(_ findings: [ReviewFinding]) -> String {
        if findings.isEmpty { return "Keine Auffälligkeiten." }
        let e = findings.filter { $0.severity == "error" }.count
        let w = findings.filter { $0.severity == "warning" }.count
        let h = findings.filter { $0.severity != "error" && $0.severity != "warning" }.count
        return "\(e) Fehler · \(w) \(w == 1 ? "Warnung" : "Warnungen") · \(h) \(h == 1 ? "Hinweis" : "Hinweise")"
    }
}

/// Abfragen, solange etwas läuft; bei done/failed (oder ohne Ergebnis) aufhören.
enum Polling {
    static func shouldContinue(_ status: String?) -> Bool { status == "pending" }
}

// MARK: - Recherche

nonisolated struct ResearchSuggestion: Decodable, Identifiable {
    struct Target: Decodable { let kind: String; let index: Int }
    struct Field: Decodable { let field: String; let value: String }
    struct Detail: Decodable { let key: String; let value: String }
    struct Source: Decodable { let title: String?; let url: String }
    struct RouteDay: Decodable {
        let date: String
        let kind: String
        let portName: String?
        let country: String?
        let arrival: String?
        let departure: String?
    }
    struct Route: Decodable { let shipName: String?; let days: [RouteDay] }

    let id: String
    let target: Target?
    let title: String
    let fields: [Field]?
    let details: [Detail]?
    let infos: [Info]?
    let note: String?
    let sources: [Source]?
    let route: Route?
    let accepted: Bool?
}

nonisolated struct ResearchDiagnostics: Decodable {
    let queries: [String]?
    let fetched: [String]?
    let sourcesFound: Int?
    let droppedNoSource: Int?
    let droppedInvalid: Int?
    let notes: String?
}

nonisolated struct Research: Decodable {
    let status: String
    let summary: String?
    let error: String?
    let mode: String?
    let suggestions: [ResearchSuggestion]?
    let diagnostics: ResearchDiagnostics?
}

nonisolated struct ResearchState: Decodable {
    let research: Research?
}

nonisolated enum ResearchLogic {
    /// Link nur mit http(s); leer = kein Link; sonst Fehler.
    static func validURL(_ text: String) -> (url: String?, error: String?) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return (nil, nil) }
        let lower = t.lowercased()
        guard lower.hasPrefix("http://") || lower.hasPrefix("https://"), URL(string: t)?.host() != nil else {
            return (nil, "Der Link muss mit http:// oder https:// beginnen.")
        }
        return (t, nil)
    }

    static func startBody(mode: String, url: String?) -> [String: JSONValue] {
        ["mode": .string(mode), "url": url.map { .string($0) } ?? .null]
    }

    static func acceptBody(_ ids: [String]) -> [String: JSONValue] {
        ["ids": .array(ids.map { .string($0) })]
    }

    /// Noch nicht übernommene Funde.
    static func open(_ r: Research) -> [ResearchSuggestion] {
        (r.suggestions ?? []).filter { $0.accepted != true }
    }

    static let fieldLabels: [String: String] = [
        "location": "Ort / Adresse", "startTz": "Zeitzone Beginn", "endTz": "Zeitzone Ende", "endLocal": "Ende", "provider": "Anbieter",
        "country": "Land", "timezone": "Zeitzone", "arrival": "Ankunft", "departure": "Abfahrt", "allAboard": "Alle an Bord",
    ]
}

// MARK: - Sichtbarkeit

struct AIFeatures: Equatable {
    let status: AIStatus?
    let role: String?

    private var editor: Bool { role == "owner" || role == "editor" }

    /// „🔍 Prüfen“ sehen (Betrachter sehen das gespeicherte Ergebnis).
    var showReview: Bool { status?.review == true }
    var canStartReview: Bool { showReview && editor }
    /// „Im Internet ergänzen“ in den Vorschlägen.
    var showResearch: Bool { status?.research == true && editor }
    /// „Aus Dokumenten“ bei „Neue Reise“.
    var aiImport: Bool { status?.enabled == true }
    var placeLookup: Bool { status?.placeLookup == true && editor }
}

// MARK: - Vorschläge bearbeiten, Reisename

nonisolated enum ProposalEdit {
    /// Formularwerte über die Vorschlagsdaten legen: was das Formular nicht kennt, bleibt; details kommen schon zusammengeführt.
    static func replaceData(original: [String: JSONValue], payload: [String: JSONValue]) -> [String: JSONValue] {
        original.merging(payload) { _, new in new }
    }

    /// Item aus Vorschlagsdaten (für das Formular); fehlende Pflichtfelder leer.
    static func item(from data: [String: JSONValue]) -> Item? {
        var d = data
        d["id"] = .string("")
        if d["title"] == nil || d["title"] == .null { d["title"] = .string("") }
        if d["startLocal"] == nil || d["startLocal"] == .null { d["startLocal"] = .string("") }
        if d["type"] == nil || d["type"] == .null { d["type"] = .string("note") }
        guard let json = try? JSONEncoder().encode(d) else { return nil }
        return try? JSONDecoder().decode(Item.self, from: json)
    }
}

enum TripTitle {
    static let placeholder = "Neue Reise"

    /// Vorschlag der KI nur übernehmen, solange die Reise noch „Neue Reise“ heißt.
    static func adopt(current: String, suggestion: String?) -> String? {
        guard current == placeholder, let s = suggestion?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty,
              s != placeholder else { return nil }
        return s
    }
}

// MARK: - KI-Einstellungen

nonisolated struct AIProviderState: Decodable, Identifiable, Equatable {
    /// anthropic, openai, gemini, ollama
    let id: String
    let label: String
    let configured: Bool
    /// settings, env oder nil
    let source: String?
    let keyHint: String?
    let model: String?
    let defaultModel: String?
}

nonisolated struct AIConfig: Decodable {
    struct Active: Decodable { let id: String; let label: String; let model: String? }
    let configurable: Bool?
    let primary: String?
    let fallback: Bool?
    let providers: [AIProviderState]
    let active: [Active]?
}

nonisolated struct AICheck: Decodable {
    struct Result: Decodable, Identifiable { let id: String; let label: String; let model: String?; let ok: Bool; let error: String? }
    let model: String?
    let results: [Result]?
}

enum AIConfigBody {
    static func primary(_ id: String) -> [String: JSONValue] { ["primary": .string(id)] }
    static func fallback(_ on: Bool) -> [String: JSONValue] { ["fallback": .bool(on)] }

    /// Neuer Schlüssel (getrimmt) bzw. nil = aus den Einstellungen entfernen.
    static func key(_ provider: String, _ key: String?) -> [String: JSONValue] {
        let k = key?.trimmingCharacters(in: .whitespacesAndNewlines)
        return ["providers": .object([provider: .object(["key": k.map { .string($0) } ?? .null])])]
    }

    /// Modell; leer = Standard (null).
    static func model(_ provider: String, _ model: String) -> [String: JSONValue] {
        let m = model.trimmingCharacters(in: .whitespacesAndNewlines)
        return ["providers": .object([provider: .object(["model": m.isEmpty ? .null : .string(m)])])]
    }

    /// Lokaler Anbieter im Heimnetz (Auftrag 1.4.1): statt Schlüssel eine Adresse, die kein Geheimnis ist (wie `local` in Ai.tsx).
    static func isLocal(_ id: String) -> Bool { id == "ollama" }

    /// „Adresse“ bzw. „Schlüssel“ für Knöpfe, Rückfragen und Meldungen.
    static func what(_ id: String) -> String { isLocal(id) ? "Adresse" : "Schlüssel" }

    /// Zusatz in der Hauptanbieter-Auswahl für nicht eingerichtete Anbieter.
    static func notConfiguredSuffix(_ id: String) -> String { isLocal(id) ? " (keine Adresse)" : " (kein Schlüssel)" }

    /// Text für den eingerichteten Zustand: bei Ollama die ganze Adresse, sonst die letzten Zeichen des Schlüssels.
    static func configuredText(_ p: AIProviderState) -> String {
        let env = p.source == "env"
        if isLocal(p.id) {
            return "Eingerichtet: \(p.keyHint ?? "")\(env ? " (aus der .env auf dem Server)" : "")."
        }
        return "Schlüssel eingerichtet (endet auf \(String((p.keyHint ?? "").drop { $0 == "…" }))\(env ? ", aus der .env auf dem Server" : ""))."
    }

    static let whereToGet: [String: (site: String, hint: String)] = [
        "anthropic": ("console.anthropic.com", "Settings → API Keys"),
        "openai": ("platform.openai.com", "API keys"),
        "gemini": ("aistudio.google.com", "Get API key"),
    ]
}

// MARK: - KI-Verbrauch (Admin)

nonisolated struct UsageRow: Decodable, Hashable {
    let provider: String
    let label: String
    let model: String
    let calls: Int
    let input: Int
    let output: Int
    let searches: Int?
    /// US-Dollar geschätzt, nil ohne Preis
    let cost: Double?
}

nonisolated struct UsageMonth: Decodable {
    let month: String
    let rows: [UsageRow]
    let total: Double
    let complete: Bool
}

nonisolated struct UsagePrice: Decodable { let input: Double; let output: Double; let search: Double? }

nonisolated struct UsageView: Decodable {
    let current: UsageMonth
    let previous: UsageMonth
    let prices: [String: UsagePrice?]?
    let monthlyBudget: Double?
    let missingPrices: [String]?
}

enum UsageLogic {
    /// Wie die Web-App: „1,23 $“
    static func usd(_ n: Double) -> String { String(format: "%.2f", n).replacingOccurrences(of: ".", with: ",") + " $" }

    /// „1,23 Mio.“, „45 Tsd.“, „812“
    static func tokens(_ n: Int) -> String {
        if n >= 1_000_000 { return String(format: "%.2f", Double(n) / 1e6).replacingOccurrences(of: ".", with: ",") + " Mio." }
        if n >= 1000 { return "\(Int((Double(n) / 1000).rounded())) Tsd." }
        return String(n)
    }

    /// „2027-05“ → „Mai 2027“
    static func monthName(_ m: String) -> String {
        guard let d = LocalTime.date(from: m + "-15") else { return m }
        let f = DateFormatter()
        f.locale = Locale(identifier: "de_DE")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "LLLL yyyy"
        return f.string(from: d)
    }

    /// Kopf je Monat: „Mai 2027: ca. 3,40 $ (ohne Anbieter ohne Preis)“ bzw. „keine Nutzung“.
    static func head(_ m: UsageMonth) -> String {
        "\(monthName(m.month)): " + (m.rows.isEmpty ? "keine Nutzung" : "ca. \(usd(m.total))\(m.complete ? "" : " (ohne Anbieter ohne Preis)")")
    }

    static func row(_ r: UsageRow) -> String {
        "\(r.label) (\(r.model)): \(r.calls) Anfragen, \(tokens(r.input)) Tokens rein, \(tokens(r.output)) raus"
            + ((r.searches ?? 0) > 0 ? ", \(r.searches!) Websuchen" : "") + " · " + (r.cost.map { usd($0) } ?? "Preis fehlt")
    }

    static func number(_ s: String) -> Double? {
        let t = s.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
        return t.isEmpty ? nil : Double(t)
    }

    /// PUT /ai/usage/settings: Preise je Anbieter (beide Felder nötig, sonst null), Budget (leer = null).
    static func settingsBody(prices: [String: (input: String, output: String)], budget: String) -> [String: JSONValue] {
        var p: [String: JSONValue] = [:]
        for (id, v) in prices {
            if let i = number(v.input), let o = number(v.output) {
                p[id] = .object(["input": .number(i), "output": .number(o)])
            } else {
                p[id] = .null
            }
        }
        return ["prices": .object(p), "monthlyBudget": number(budget).map { .number($0) } ?? .null]
    }
}

/// Einstellungen aus einer Mitteilung öffnen: `url` "/settings", "/settings/ki" bzw. "/settings/status".
enum SettingsLink {
    /// nil = keine Einstellungs-URL; sonst der Bereich (oder nil-Bereich = nur die Liste).
    static func parse(_ path: String?) -> (open: Bool, section: SettingsSection?) {
        guard let p = path, p == "/settings" || p.hasPrefix("/settings/") else { return (false, nil) }
        let rest = p.dropFirst("/settings".count).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let map: [String: SettingsSection] = ["konto": .account, "zeit": .pace, "erinnerungen": .reminders, "geraet": .device,
                                              "familie": .family, "ki": .ai, "mail": .mail, "flugstatus": .flightStatus, "status": .status, "ueber": .about]
        return (true, map[rest])
    }
}

// MARK: - Aufrufe (nur App)

extension APIClient {
    func aiUsage() async throws -> UsageView {
        try await send("GET", "/api/ai/usage")
    }

    func putAIUsageSettings(_ body: JSONBody) async throws -> UsageView {
        let data = try await perform("PUT", "/api/ai/usage/settings", body: try JSONEncoder().encode(body))
        return try Self.decode(UsageView.self, from: data)
    }

    func tripReview(tripId: String) async throws -> TripReviewState {
        try await send("GET", "/api/trips/\(Self.pathID(tripId))/review")
    }

    func startTripReview(tripId: String) async throws -> TripReviewState {
        try await send("POST", "/api/trips/\(Self.pathID(tripId))/review", body: EmptyBody())
    }

    func research(attachmentId: String) async throws -> ResearchState {
        try await send("GET", "/api/attachments/\(Self.pathID(attachmentId))/research")
    }

    func startResearch(attachmentId: String, mode: String, url: String?) async throws -> ResearchState {
        try await send("POST", "/api/attachments/\(Self.pathID(attachmentId))/research", body: ResearchLogic.startBody(mode: mode, url: url))
    }

    func acceptResearch(attachmentId: String, ids: [String]) async throws {
        _ = try await perform("POST", "/api/attachments/\(Self.pathID(attachmentId))/research/accept",
                              body: try JSONEncoder().encode(ResearchLogic.acceptBody(ids)), long: true)
    }

    func dismissResearch(attachmentId: String) async throws {
        let _: EmptyResponse = try await send("POST", "/api/attachments/\(Self.pathID(attachmentId))/research/dismiss", body: EmptyBody())
    }

    func aiConfig() async throws -> AIConfig {
        try await send("GET", "/api/ai/config")
    }

    func putAIConfig(_ body: JSONBody) async throws -> AIConfig {
        let data = try await perform("PUT", "/api/ai/config", body: try JSONEncoder().encode(body), long: true)
        return try Self.decode(AIConfig.self, from: data)
    }

    func aiCheck() async throws -> AICheck {
        let data = try await perform("POST", "/api/ai/check", body: Data("{}".utf8), long: true)
        return try Self.decode(AICheck.self, from: data)
    }
}

// ENDE AILogic.swift
