//
//  DocSearch.swift
//  Reisebuch
//
//  1.6.0 (Server 1.6.0): Suche im Inhalt der Dokumente einer Reise (GET /trips/:id/doc-search?q=), wie DocSearch in Trip.tsx.
//  Nach Wörtern; mit Ollama im Heimnetz auch nach Sinn. Ergebnis öffnet das Dokument. Reine Logik in DocSearchLogic.
//

import SwiftUI

nonisolated struct DocHit: Codable, Hashable, Identifiable {
    let attachmentId: String
    let filename: String
    let snippet: String
    let score: Double?
    let how: String?
    var id: String { attachmentId }
}

nonisolated struct DocSearchResponse: Codable, Hashable {
    let documents: Int
    let indexed: Int
    let meaning: Bool
    let results: [DocHit]
}

enum DocSearchLogic {
    static let minLength = 2
    static let prompt = "Im Inhalt suchen, z. B. Frühstück"

    static func ready(_ q: String) -> Bool { q.trimmingCharacters(in: .whitespaces).count >= minLength }

    /// Marke neben dem Treffer; Treffer nach Wörtern brauchen keine.
    static func how(_ h: DocHit) -> String? {
        switch h.how {
        case "both": return "Wort und Sinn"
        case "meaning": return "ähnlicher Sinn"
        default: return nil
        }
    }

    static func footer(_ r: DocSearchResponse) -> String {
        var t = r.indexed < r.documents ? "\(r.indexed) von \(r.documents) Dokumenten durchsuchbar, der Rest folgt in wenigen Minuten. " : ""
        t += r.meaning ? "Suche nach Wörtern und Sinn (Ollama)." : "Suche nach Wörtern."
        return t
    }

    static func path(tripId: String, query: String) -> String {
        let q = query.trimmingCharacters(in: .whitespaces).addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        return "/api/trips/\(APIClient.pathID(tripId))/doc-search?q=\(q)"
    }
}

extension APIClient {
    func docSearch(tripId: String, query: String) async throws -> DocSearchResponse {
        try await send("GET", DocSearchLogic.path(tripId: tripId, query: query))
    }
}

/// Ergebnisliste oben in den Dokumenten, solange gesucht wird.
struct DocSearchResults: View {
    let result: DocSearchResponse?
    let searching: Bool
    let errorText: String?
    let onOpen: (String) -> Void

    var body: some View {
        Section {
            if searching {
                ProgressView()
            } else if let errorText {
                Text(errorText).foregroundStyle(.red)
            } else if let r = result {
                if r.results.isEmpty { Text("Nichts gefunden.").foregroundStyle(.secondary) }
                ForEach(r.results) { h in
                    Button { onOpen(h.attachmentId) } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack {
                                Text("📄 \(h.filename)").bold().lineLimit(1)
                                if let how = DocSearchLogic.how(h) {
                                    Text(how).font(.caption2).padding(.horizontal, 6).background(.quaternary, in: Capsule())
                                }
                            }
                            Text(h.snippet).font(.caption).foregroundStyle(.secondary).lineLimit(4)
                        }
                    }
                    .foregroundStyle(.primary)
                }
            }
        } header: {
            Text("Suche im Inhalt")
        } footer: {
            if let r = result, !searching { Text(DocSearchLogic.footer(r)) }
        }
    }
}

// ENDE DocSearch.swift
