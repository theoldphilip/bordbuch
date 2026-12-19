//
//  EntryCheck.swift
//  Reisebuch
//
//  1.6.0 (Server 1.6.0): Einreise-Checkliste je Staatsangehörigkeit (GET/POST /trips/:id/entry), wie EntryDialog in TripExtras.tsx.
//  Die KI sucht auf offiziellen Seiten; jeder Punkt hat seine Quelle und ist „bitte prüfen“. Reine Logik in EntryLogic.
//

import SwiftUI

nonisolated struct EntrySource: Codable, Hashable {
    let title: String?
    let url: String
}

nonisolated struct EntryPoint: Codable, Hashable {
    let country: String
    let topic: String
    let title: String
    let text: String
    let source: EntrySource
}

nonisolated struct EntryCheckData: Codable, Hashable {
    let status: String
    let nationality: String
    var startedAt: String? = nil
    var finishedAt: String? = nil
    var error: String? = nil
    var summary: String? = nil
    var points: [EntryPoint] = []
    var model: String? = nil
}

nonisolated struct EntryResponse: Codable, Hashable {
    let nationality: String?
    let check: EntryCheckData?
    let stale: Bool?
    let available: Bool?
}

enum EntryLogic {
    static func topic(_ t: String) -> String {
        switch t {
        case "passport": return "Ausweis"
        case "visa": return "Visum / Genehmigung"
        case "health": return "Gesundheit"
        case "customs": return "Zoll"
        case "transit": return "Transit"
        default: return "Sonstiges"
        }
    }

    /// Länder in der Reihenfolge des Servers, je Land die Punkte.
    static func byCountry(_ points: [EntryPoint]) -> [(country: String, points: [EntryPoint])] {
        var order: [String] = []
        var map: [String: [EntryPoint]] = [:]
        for p in points {
            if map[p.country] == nil { order.append(p.country) }
            map[p.country, default: []].append(p)
        }
        return order.map { ($0, map[$0]!) }
    }

    static func buttonTitle(_ check: EntryCheckData?) -> String {
        check?.status == "done" || check?.status == "failed" ? "Neu prüfen" : "Einreise prüfen"
    }

    static func canStart(nationality: String, response: EntryResponse?) -> Bool {
        nationality.trimmingCharacters(in: .whitespaces).count >= 2 && (response?.available ?? false) && response?.check?.status != "pending"
    }

    static let pendingText = "Die KI sucht auf offiziellen Seiten (Außenministerium, Botschaften). Das dauert ein bis zwei Minuten …"
    static let staleText = "Die Orte der Reise haben sich geändert. Bitte neu prüfen."
    static let unavailableText = "Dafür braucht es eine KI mit Websuche (Claude, ChatGPT oder Gemini, Einstellungen → KI und Dokumente)."
    static let privacy = "An die KI gehen nur Staatsangehörigkeit, Orte und Daten der Reise, keine Namen und Buchungsnummern."
    static let hint = "Einreiseregeln ändern sich: Vor der Reise auf der verlinkten Seite nachsehen."
}

extension APIClient {
    func entryCheck(tripId: String) async throws -> EntryResponse {
        try await send("GET", "/api/trips/\(Self.pathID(tripId))/entry")
    }

    func startEntryCheck(tripId: String) async throws -> EntryResponse {
        try await send("POST", "/api/trips/\(Self.pathID(tripId))/entry", body: [String: JSONValue]())
    }
}

struct EntryCheckView: View {
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    let tripId: String

    @State private var response: EntryResponse?
    @State private var nationality = ""
    /// Pass gültig bis (1.7.0); nil = nicht eingetragen. `passportKnown`: Server kennt das Feld.
    @State private var passport: String?
    @State private var passportKnown = false
    @State private var busy = false
    @State private var errorText: String?

    var body: some View {
        NavigationStack {
            Form {
                if let errorText { Section { Text(errorText).foregroundStyle(.red) } }
                Section {
                    TextField("z. B. Schweiz", text: $nationality)
                        .textInputAutocapitalization(.words)
                } header: {
                    Text("Staatsangehörigkeit")
                }
                if passportKnown {
                    Section {
                        OptionalDateField(label: "Mein Pass gültig bis", date: Binding(get: { passport }, set: { v in
                            passport = v
                            Task { await savePassport(v) }
                        }))
                    } footer: {
                        Text("Nur das Ablaufdatum, keine Passnummer. Gilt der Pass keine 6 Monate über das Reiseende hinaus, warnt „Bereit für die Reise?“.")
                    }
                }
                if let c = response?.check {
                    checkSection(c)
                } else if response == nil && errorText == nil {
                    Section { ProgressView() }
                }
                if response?.available == false {
                    Section { Text(EntryLogic.unavailableText).font(.footnote).foregroundStyle(.secondary) }
                }
                Section {
                    Button(EntryLogic.buttonTitle(response?.check)) { Task { await start() } }
                        .disabled(busy || !EntryLogic.canStart(nationality: nationality, response: response))
                } footer: {
                    Text(EntryLogic.privacy)
                }
            }
            .navigationTitle("🛂 Einreise")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Fertig") { dismiss() } } }
            .task { await load() }
            .task(id: response?.check?.status) {
                // Während die Prüfung läuft: alle 4 s nachsehen.
                while response?.check?.status == "pending" && !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(4))
                    if Task.isCancelled { break }
                    await load()
                }
            }
        }
    }

    @ViewBuilder
    private func checkSection(_ c: EntryCheckData) -> some View {
        switch c.status {
        case "pending":
            Section { HStack { ProgressView(); Text(EntryLogic.pendingText).font(.footnote) } }
        case "failed":
            Section { Text(c.error ?? "Die Prüfung ist fehlgeschlagen.").foregroundStyle(.red) }
        default:
            if response?.stale == true {
                Section { Label(EntryLogic.staleText, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
            }
            if let s = c.summary, !s.isEmpty { Section { Text(s) } }
            ForEach(EntryLogic.byCountry(c.points), id: \.country) { group in
                Section(group.country) {
                    ForEach(group.points, id: \.self) { p in pointRow(p) }
                }
            }
            Section {
                Text(EntryLogic.hint).font(.footnote).foregroundStyle(.secondary)
            }
        }
    }

    private func pointRow(_ p: EntryPoint) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(p.title).bold()
            HStack(spacing: 6) {
                Text(EntryLogic.topic(p.topic)).font(.caption2).padding(.horizontal, 6).background(.quaternary, in: Capsule())
                Text("bitte prüfen").font(.caption2).padding(.horizontal, 6).background(Color.orange.opacity(0.2), in: Capsule())
            }
            Text(p.text).font(.footnote)
            if let url = URL(string: p.source.url) {
                Link("Quelle: \(p.source.title?.isEmpty == false ? p.source.title! : p.source.url)", destination: url).font(.caption)
            }
        }
        .padding(.vertical, 2)
    }

    private func load() async {
        do {
            let r = try await session.call { try await $0.entryCheck(tripId: tripId) }
            response = r
            if nationality.isEmpty, let n = r.nationality { nationality = n }
            if !passportKnown, let s = try? await session.call({ try await $0.settings() }) {
                // Älterer Server ohne das Feld (vor 1.7.0 fehlt auch notifications.deadlines): Abschnitt nicht zeigen.
                passportKnown = s.passportExpiry != nil || s.notifications.deadlines != nil
                passport = s.passportExpiry
            }
            errorText = nil
        } catch is CancellationError {
            return
        } catch {
            errorText = SaveError.text(error)
        }
    }

    private func savePassport(_ value: String?) async {
        do {
            _ = try await session.call { try await $0.patchSettings(DeadlineLogic.passportBody(value)) }
        } catch {
            errorText = SaveError.text(error)
        }
    }

    private func start() async {
        busy = true
        errorText = nil
        defer { busy = false }
        do {
            let n = nationality.trimmingCharacters(in: .whitespaces)
            if n != response?.nationality {
                _ = try await session.call { try await $0.patchSettings(["nationality": .string(n)]) }
            }
            response = try await session.call { try await $0.startEntryCheck(tripId: tripId) }
        } catch {
            errorText = SaveError.text(error)
        }
    }
}

// ENDE EntryCheck.swift
