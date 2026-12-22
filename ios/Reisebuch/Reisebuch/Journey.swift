//
//  Journey.swift
//  Reisebuch
//
//  Neu in 1.9.0 (Server 1.11.0): Live-Puffer bis Flug, Zug, Fähre oder Schiff (GET /trips/:id/live-buffers, Zeile wie `bufferLine` in
//  Trip.tsx) und Entschädigung im Reiter Kosten (`claims` in GET /trips/:id/costs, wie `Claims` in CostsTab.tsx).
//

import SwiftUI

nonisolated struct LiveBuffer: Codable, Equatable {
    var name: String? = nil
    /// Abflug, Abfahrt, Alle an Bord
    var label: String? = nil
    var arrRevised: String? = nil
    var arrDelay: Int? = nil
    var estimated: Bool? = nil
    /// Aktuelle Ortszeit des Ziels
    var target: String? = nil
    var minutes: Int? = nil
    /// ok, tight, missed (mit dem persönlichen Zeitbedarf des Abfragenden)
    var level: String? = nil
    var needMinutes: Int? = nil
    var needNormalMinutes: Int? = nil
}

nonisolated struct LiveBuffersResponse: Codable {
    let buffers: [String: LiveBuffer]?
}

enum LiveBufferLogic {
    /// „1 h 30 min“
    static func span(_ minutes: Int) -> String {
        let h = abs(minutes) / 60, m = abs(minutes) % 60
        return h == 0 ? "\(m) min" : (m == 0 ? "\(h) h" : "\(h) h \(m) min")
    }

    /// „⚠️ Puffer bis Abflug LX 1726 (16:00): 1 h 30 min (nötig 2 h) · Ankunft 14:30 (+80)“
    static func line(_ b: LiveBuffer) -> String {
        let state = b.level == "missed" ? "nicht erreichbar" : span(b.minutes ?? 0)
        let need = b.needMinutes ?? 0
        let normal = b.needNormalMinutes ?? need
        let needText = need != normal ? "\(span(normal)) normal, \(span(need)) persönlich" : span(need)
        let delay = b.arrDelay ?? 0
        let arr = delay != 0 ? " · Ankunft \(FlightLiveLogic.clock(b.arrRevised) ?? "?") (\(delay > 0 ? "+" : "")\(delay))" : ""
        let goal = [b.label, b.name].compactMap { $0 }.joined(separator: " ")
        return "\(isAlert(b) ? "⚠️ " : "")Puffer bis \(goal) (\(FlightLiveLogic.clock(b.target) ?? "?")): \(state) (nötig \(needText))\(arr)\(b.estimated == true ? ", geschätzt" : "")"
    }

    static func isAlert(_ b: LiveBuffer) -> Bool { b.level == "tight" || b.level == "missed" }

    /// Enthält der Ablauf einen Zug oder Flug?
    nonisolated static func has(_ t: Timeline) -> Bool {
        t.phases.contains { $0.days.contains { $0.entries.contains { ["train", "flight"].contains($0.item.type) } } }
    }
}

// MARK: - Entschädigung

nonisolated struct Claim: Codable, Equatable, Identifiable {
    var itemId: String
    /// open, done
    var status: String
    var date: String
    var name: String
    var text: String
    var deadline: String? = nil
    var id: String { itemId }
}

enum ClaimLogic {
    static func detail(_ c: Claim) -> String {
        c.text + (c.deadline.map { " Spätestens bis \(Fmt.local($0))." } ?? "")
    }
}

struct ClaimsSection: View {
    @Environment(AppSession.self) private var session
    let tripId: String
    let claims: [Claim]
    let canEdit: Bool
    let onChanged: () async -> Void

    @State private var toDismiss: Claim?
    @State private var errorText: String?

    var body: some View {
        Section("Entschädigung") {
            ForEach(claims) { c in
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("\(c.name) · \(Fmt.local(c.date))").font(.headline)
                        Spacer()
                        Text(c.status == "done" ? "erledigt" : "offen").font(.caption)
                            .foregroundStyle(c.status == "done" ? Color.green : Color.orange)
                    }
                    if c.status != "done" { Text(ClaimLogic.detail(c)).font(.footnote).foregroundStyle(.secondary) }
                    if canEdit {
                        HStack {
                            if c.status == "done" {
                                Button("Wieder öffnen") { Task { await set(c, "open") } }
                            } else {
                                Button("Erledigt") { Task { await set(c, "done") } }
                                Spacer()
                                Button("Kein Anspruch", role: .destructive) { toDismiss = c }
                            }
                        }
                        .buttonStyle(.borderless)
                    }
                }
            }
            if let errorText { Text(errorText).font(.footnote).foregroundStyle(.red) }
        }
        .confirmationDialog("Entschädigung nicht mehr anzeigen?", isPresented: Binding(get: { toDismiss != nil }, set: { if !$0 { toDismiss = nil } }),
                            titleVisibility: .visible, presenting: toDismiss) { c in
            Button("Nicht mehr anzeigen", role: .destructive) { Task { await set(c, "dismissed") } }
        }
    }

    private func set(_ c: Claim, _ status: String) async {
        errorText = nil
        do {
            try await session.call { try await $0.setClaim(tripId: tripId, itemId: c.itemId, status: status) }
            await onChanged()
        } catch {
            errorText = SaveError.text(error)
        }
    }
}

extension APIClient {
    func liveBuffers(tripId: String) async throws -> LiveBuffersResponse {
        try await send("GET", "/api/trips/\(Self.pathID(tripId))/live-buffers")
    }

    func setClaim(tripId: String, itemId: String, status: String) async throws {
        let body: JSONBody = ["status": .string(status)]
        let _: EmptyResponse = try await send("PUT", "/api/trips/\(Self.pathID(tripId))/claims/\(Self.pathID(itemId))", body: body)
    }
}

// ENDE Journey.swift
