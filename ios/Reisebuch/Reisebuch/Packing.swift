//
//  Packing.swift
//  Reisebuch
//
//  Packliste (Auftrag 0.11.0, Server 0.17.0, wie PackingTab.tsx): gemeinsam je Reise; abhaken dürfen alle (auch Betrachter und im
//  Ansichtsmodus), Anlegen/Löschen/Vorlagen/KI nur Bearbeiter und nur online. Haken offline: Warteschlange (`queue-packing.json` im
//  Zwischenspeicher), beim nächsten Online-Laden der Reihe nach gesendet, letzter Stand je Eintrag gewinnt, 404 = gelöscht, verwerfen.
//  Logik getestet in ShipPackingTests.
//

import Foundation
import SwiftUI

nonisolated struct PackingItem: Codable, Identifiable, Equatable {
    let id: String
    let text: String
    let category: String
    /// userId oder nil = für alle
    let assignee: String?
    var checked: Bool
    let checkedBy: String?
    let checkedAt: String?
}

nonisolated struct PackingTemplate: Codable, Identifiable, Equatable {
    let id: String
    let label: String
    let count: Int
}

nonisolated struct PackingList: Codable {
    var items: [PackingItem]
    var categories: [String]
    var templates: [PackingTemplate]?
    var suggest: Bool?
}

nonisolated struct PackingSuggestion: Codable, Equatable {
    let text: String
    let category: String
}

nonisolated struct PackingSuggestions: Codable {
    let suggestions: [PackingSuggestion]
}

/// Ein offline gesetzter Haken.
nonisolated struct PackingChange: Codable, Equatable {
    let tripId: String
    let itemId: String
    let checked: Bool
}

enum PackingLogic {
    /// „12 von 30 gepackt“ bzw. „noch leer“.
    static func progress(_ items: [PackingItem]) -> String {
        items.isEmpty ? "noch leer" : "\(items.filter(\.checked).count) von \(items.count) gepackt"
    }

    /// Filter: "all", "open" oder eine userId (dann seine und die für alle).
    static func filter(_ items: [PackingItem], _ f: String) -> [PackingItem] {
        switch f {
        case "all": return items
        case "open": return items.filter { !$0.checked }
        default: return items.filter { $0.assignee == f || $0.assignee == nil }
        }
    }

    /// Gruppen in der Reihenfolge der Kategorien, leere weggelassen; unbekannte Kategorien hinten.
    static func groups(_ items: [PackingItem], categories: [String]) -> [(category: String, items: [PackingItem])] {
        let known = categories.map { c in (category: c, items: items.filter { $0.category == c }) }
        let others = Array(Set(items.map(\.category)).subtracting(categories)).sorted()
            .map { c in (category: c, items: items.filter { $0.category == c }) }
        return (known + others).filter { !$0.items.isEmpty }
    }

    // MARK: Warteschlange

    /// Neuer Haken: ein älterer für denselben Eintrag fällt weg, der neue kommt ans Ende.
    static func enqueue(_ queue: [PackingChange], _ change: PackingChange) -> [PackingChange] {
        queue.filter { $0.itemId != change.itemId } + [change]
    }

    /// Haken aus der Warteschlange über die geladene Liste legen.
    static func overlay(_ items: [PackingItem], queue: [PackingChange], tripId: String) -> [PackingItem] {
        let mine = Dictionary(queue.filter { $0.tripId == tripId }.map { ($0.itemId, $0.checked) }, uniquingKeysWith: { _, b in b })
        return items.map { i in
            var c = i
            if let v = mine[i.id] { c.checked = v }
            return c
        }
    }

    enum SendResult { case sent, gone, offline, failed }

    /// Der Reihe nach senden; offline aufhören (Rest bleibt), gesendet oder gelöscht (404) fällt weg, andere Fehler ebenfalls.
    static func flush(_ queue: [PackingChange], send: (PackingChange) async -> SendResult) async -> [PackingChange] {
        var rest = queue
        while let first = rest.first {
            if await send(first) == .offline { break }
            rest.removeFirst()
        }
        return rest
    }

    static let queueFile = "queue-packing.json"

    static func loadQueue() -> [PackingChange] {
        guard let entry = ResponseCache.load(queueFile) else { return [] }
        return (try? JSONDecoder().decode([PackingChange].self, from: entry.data)) ?? []
    }

    static func saveQueue(_ q: [PackingChange]) {
        if let data = try? JSONEncoder().encode(q) { ResponseCache.save(data, as: queueFile) }
    }
}

extension APIClient {
    func packingRaw(tripId: String) async throws -> (data: Data, list: PackingList) {
        let data = try await perform("GET", "/api/trips/\(Self.pathID(tripId))/packing", body: nil)
        return (data, try Self.decode(PackingList.self, from: data))
    }

    func setPacked(itemId: String, checked: Bool) async throws {
        struct Body: Encodable { let checked: Bool }
        let _: EmptyResponse = try await send("PATCH", "/api/packing/\(Self.pathID(itemId))", body: Body(checked: checked))
    }

    func addPacking(tripId: String, text: String, category: String, assignee: String?) async throws {
        struct Body: Encodable { let text: String; let category: String; let assignee: String? }
        let _: EmptyResponse = try await send("POST", "/api/trips/\(Self.pathID(tripId))/packing",
                                              body: Body(text: text, category: category, assignee: assignee))
    }

    func addPackingBulk(tripId: String, items: [PackingSuggestion]) async throws {
        struct Body: Encodable { let items: [PackingSuggestion] }
        let _: EmptyResponse = try await send("POST", "/api/trips/\(Self.pathID(tripId))/packing/bulk", body: Body(items: items))
    }

    func addPackingTemplate(tripId: String, template: String) async throws {
        struct Body: Encodable { let template: String }
        let _: EmptyResponse = try await send("POST", "/api/trips/\(Self.pathID(tripId))/packing/template", body: Body(template: template))
    }

    func suggestPacking(tripId: String) async throws -> PackingSuggestions {
        let data = try await perform("POST", "/api/trips/\(Self.pathID(tripId))/packing/suggest", body: Data("{}".utf8), long: true)
        return try Self.decode(PackingSuggestions.self, from: data)
    }

    func resetPacking(tripId: String) async throws {
        let _: EmptyResponse = try await send("POST", "/api/trips/\(Self.pathID(tripId))/packing/reset", body: EmptyBody())
    }

    func deletePacking(itemId: String) async throws {
        let _: EmptyResponse = try await send("DELETE", "/api/packing/\(Self.pathID(itemId))")
    }
}

// MARK: - Reiter

struct PackingTabView: View {
    @Environment(AppSession.self) private var session
    let tripId: String
    let members: [Member]
    /// Bearbeiter und nicht im Ansichtsmodus.
    let canEdit: Bool

    @State private var list: PackingList?
    @State private var filter = "all"
    @State private var queued = 0
    @State private var offlineSince: Date?
    @State private var errorText: String?
    @State private var text = ""
    @State private var category = "Sonstiges"
    @State private var assignee = ""
    @State private var busy: String?
    @State private var suggestions: [(s: PackingSuggestion, pick: Bool)]?
    @State private var confirmReset = false

    private func name(_ id: String?) -> String? { members.first { $0.userId == id }?.displayName }

    var body: some View {
        List {
            if let offlineSince {
                Section {
                    Label("Offline · Stand \(Fmt.stamp(offlineSince))\(queued > 0 ? " · noch nicht gesendet: \(queued)" : "")",
                          systemImage: "icloud.slash").foregroundStyle(.orange)
                }
            } else if queued > 0 {
                Section { Label("Noch nicht gesendet: \(queued)", systemImage: "arrow.triangle.2.circlepath").foregroundStyle(.orange) }
            }
            if let errorText { Section { Text(errorText).foregroundStyle(.red) } }
            if let list { content(list) } else if errorText == nil { Section { ProgressView() } }
        }
        .refreshable { await load() }
        .task { await load() }
        .confirmationDialog("Alle Haken entfernen (z. B. für die Rückreise)?", isPresented: $confirmReset, titleVisibility: .visible) {
            Button("Haken zurücksetzen", role: .destructive) { Task { await run("reset") { try await session.call { try await $0.resetPacking(tripId: tripId) } } } }
        }
    }

    @ViewBuilder
    private func content(_ l: PackingList) -> some View {
        Section {
            Text(PackingLogic.progress(l.items)).font(.headline)
            if !l.items.isEmpty {
                ProgressView(value: Double(l.items.filter(\.checked).count), total: Double(l.items.count))
            }
            Picker("Zeigen", selection: $filter) {
                Text("Alle").tag("all")
                Text("Noch offen").tag("open")
                ForEach(members) { Text($0.displayName).tag($0.userId) }
            }
        }
        ForEach(PackingLogic.groups(PackingLogic.filter(l.items, filter), categories: l.categories), id: \.category) { g in
            Section(g.category) {
                ForEach(g.items) { i in
                    Button {
                        Task { await toggle(i) }
                    } label: {
                        HStack {
                            Image(systemName: i.checked ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(i.checked ? Color.green : Color.secondary)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(i.text).foregroundStyle(i.checked ? Color.secondary : Color.primary).strikethrough(i.checked)
                                let extra = [i.assignee.flatMap { name($0) }, i.checked ? i.checkedBy.flatMap { name($0) }.map { "✓ \($0)" } : nil]
                                    .compactMap { $0 }
                                if !extra.isEmpty { Text(extra.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary) }
                            }
                        }
                    }
                    .swipeActions {
                        if canEdit {
                            Button("Löschen", role: .destructive) {
                                Task { await run("d-\(i.id)") { try await session.call { try await $0.deletePacking(itemId: i.id) } } }
                            }
                        }
                    }
                }
            }
        }
        if canEdit { addSection(l) }
    }

    @ViewBuilder
    private func addSection(_ l: PackingList) -> some View {
        Section {
            TextField("z. B. Fernglas", text: $text)
            Picker("Kategorie", selection: $category) { ForEach(l.categories, id: \.self) { Text($0).tag($0) } }
            Picker("Für wen", selection: $assignee) {
                Text("für alle").tag("")
                ForEach(members) { Text($0.displayName).tag($0.userId) }
            }
            Button("Hinzufügen") {
                let t = text.trimmingCharacters(in: .whitespaces)
                Task {
                    await run("add") {
                        try await session.call { try await $0.addPacking(tripId: tripId, text: t, category: category, assignee: assignee.isEmpty ? nil : assignee) }
                        text = ""
                    }
                }
            }
            .disabled(text.trimmingCharacters(in: .whitespaces).isEmpty || busy != nil)
        } header: {
            Text("Hinzufügen")
        }
        Section {
            if let templates = l.templates, !templates.isEmpty {
                Menu("Vorlage hinzufügen …") {
                    ForEach(templates) { t in
                        Button("\(t.label) (\(t.count))") {
                            Task { await run("tpl") { try await session.call { try await $0.addPackingTemplate(tripId: tripId, template: t.id) } } }
                        }
                    }
                }
                .disabled(busy != nil)
            }
            if l.suggest == true {
                Button(busy == "ai" ? "KI denkt nach …" : "✨ Vorschläge der KI") { Task { await suggest() } }.disabled(busy != nil)
            }
            if l.items.contains(where: \.checked) {
                Button("Haken zurücksetzen") { confirmReset = true }.disabled(busy != nil)
            }
            if let suggestions {
                if suggestions.isEmpty {
                    Text("Die KI hat nichts Neues gefunden.").foregroundStyle(.secondary)
                } else {
                    Text("Vorschläge nach Reiseart, Orten, Dauer und Wetter. Nur die angehakten kommen auf die Liste.")
                        .font(.caption).foregroundStyle(.secondary)
                    ForEach(Array(suggestions.enumerated()), id: \.offset) { n, entry in
                        Toggle(isOn: Binding(get: { self.suggestions?[n].pick ?? false }, set: { self.suggestions?[n].pick = $0 })) {
                            Text("\(entry.s.text) \(Text("· \(entry.s.category)").foregroundStyle(.secondary))")
                        }
                    }
                    Button("Angehakte hinzufügen") {
                        let picked = suggestions.filter(\.pick).map(\.s)
                        Task {
                            await run("bulk") {
                                try await session.call { try await $0.addPackingBulk(tripId: tripId, items: picked) }
                                self.suggestions = nil
                            }
                        }
                    }
                    .disabled(busy != nil || !suggestions.contains(where: \.pick))
                    Button("Verwerfen") { self.suggestions = nil }
                }
            }
        }
    }

    private func load() async {
        var queue = PackingLogic.loadQueue()
        if list == nil, let entry = ResponseCache.load(ResponseCache.packingFile(tripId)),
           var cached = try? APIClient.decode(PackingList.self, from: entry.data) {
            cached.items = PackingLogic.overlay(cached.items, queue: queue, tripId: tripId)
            list = cached
            offlineSince = entry.savedAt
        }
        // Offline gesetzte Haken der Reihe nach senden.
        if !queue.isEmpty {
            queue = await PackingLogic.flush(queue) { change in
                do {
                    try await session.call { try await $0.setPacked(itemId: change.itemId, checked: change.checked) }
                    return .sent
                } catch APIError.unreachable {
                    return .offline
                } catch APIError.server(404, _) {
                    return .gone
                } catch {
                    return .failed
                }
            }
            PackingLogic.saveQueue(queue)
        }
        queued = queue.filter { $0.tripId == tripId }.count
        do {
            let result = try await session.call { try await $0.packingRaw(tripId: tripId) }
            if session.keepsOffline(tripId) { ResponseCache.save(result.data, as: ResponseCache.packingFile(tripId)) }
            var fresh = result.list
            fresh.items = PackingLogic.overlay(fresh.items, queue: queue, tripId: tripId)
            list = fresh
            if !fresh.categories.contains(category), let first = fresh.categories.last { category = first }
            offlineSince = nil
            errorText = nil
        } catch APIError.unreachable {
            if list == nil { errorText = APIError.unreachable.localizedDescription }
        } catch is CancellationError {
            return
        } catch {
            errorText = SaveError.text(error)
        }
    }

    /// Haken sofort zeigen, dann senden; offline in die Warteschlange.
    private func toggle(_ item: PackingItem) async {
        let checked = !item.checked
        if let n = list?.items.firstIndex(where: { $0.id == item.id }) { list?.items[n].checked = checked }
        do {
            try await session.call { try await $0.setPacked(itemId: item.id, checked: checked) }
        } catch APIError.unreachable {
            let q = PackingLogic.enqueue(PackingLogic.loadQueue(), PackingChange(tripId: tripId, itemId: item.id, checked: checked))
            PackingLogic.saveQueue(q)
            queued = q.filter { $0.tripId == tripId }.count
            if offlineSince == nil { offlineSince = Date() }
        } catch {
            errorText = SaveError.text(error)
            await load()
        }
    }

    private func suggest() async {
        busy = "ai"
        errorText = nil
        defer { busy = nil }
        do {
            suggestions = try await session.call { try await $0.suggestPacking(tripId: tripId) }.suggestions.map { (s: $0, pick: true) }
        } catch {
            errorText = SaveError.text(error)
        }
    }

    private func run(_ what: String, _ work: () async throws -> Void) async {
        busy = what
        errorText = nil
        defer { busy = nil }
        do {
            try await work()
            await load()
        } catch {
            errorText = SaveError.text(error)
        }
    }
}

// ENDE Packing.swift
