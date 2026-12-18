//
//  DocumentLogic.swift
//  Reisebuch (App und ReisebuchShare)
//
//  Dokumente und KI-Vorschläge (Auftrag 0.7.0), ohne Oberfläche: Modelle von Anhang und Analyse (docs/API.md „Dokument-Analyse“),
//  Vorbelegung übernehmen/überspringen und Aufbau des apply-Bodys (wie DocReview.tsx), Status-Texte, Mehrteil-Body für das Hochladen
//  (als Datei gestreamt, damit die Teilen-Erweiterung nichts doppelt im Speicher hält). Getestet in DocumentTests.
//

import Foundation
import UniformTypeIdentifiers

// MARK: - Modelle

nonisolated struct Attachment: Codable, Hashable, Identifiable {
    let id: String
    let tripId: String?
    let itemId: String?
    let filename: String
    let mime: String?
    let size: Int?
    let createdAt: String?
    /// null, pending, grouped, done, failed, applied, dismissed
    let analysisStatus: String?
    let analysisError: String?
    /// Alle Einträge des Dokuments, Haupteintrag zuerst (Server 1.5.0); fehlt bei älteren Servern.
    var itemIds: [String]? = nil
    /// Automatisch übernommen und noch rückgängig zu machen (Server 1.5.0).
    var autoApplied: AutoApplied? = nil

    /// Einträge des Dokuments; ältere Server kennen nur `itemId`.
    var allItemIds: [String] { itemIds ?? itemId.map { [$0] } ?? [] }
}

nonisolated struct AutoApplied: Codable, Hashable {
    var at: String? = nil
    var itemCount: Int? = nil
}

nonisolated struct UploadResponse: Codable {
    let attachment: Attachment?
    let aiEnabled: Bool?
    let analyzable: Bool?
}

nonisolated struct ItemProposal: Decodable {
    struct Match: Decodable {
        let itemId: String
        let title: String?
        let reason: String?
        let changes: [String]?
    }
    let index: Int?
    /// Roh, damit `apply` die Daten unverändert zurückschickt.
    let data: [String: JSONValue]
    /// high, medium, low
    let confidence: String?
    let match: Match?
    let problems: [String]?
}

nonisolated struct CruiseProposal: Decodable {
    struct Match: Decodable {
        let cruiseId: String
        let shipName: String?
        let reason: String?
    }
    let data: [String: JSONValue]
    let match: Match?
    let newDays: Int?
    let updatedDays: Int?
    let problems: [String]?
}

nonisolated struct AnalysisView: Decodable {
    struct File: Decodable { let id: String; let filename: String }
    let status: String?
    let attachment: Attachment?
    let files: [File]?
    let documentKind: String?
    let summary: String?
    let warnings: [String]?
    let items: [ItemProposal]?
    let cruise: CruiseProposal?
    /// Vorschlag für den Reisenamen (übernommen, solange die Reise „Neue Reise“ heißt).
    var suggestedTripTitle: String? = nil
}

// MARK: - Vorschläge

nonisolated enum DocReviewLogic {
    /// Vorbelegung wie DocReview.tsx: übernehmen, außer bei Problemen (seit 0.8.0 auch bei unsicherer Erkennung).
    static func defaultApply(_ p: ItemProposal) -> Bool {
        (p.problems ?? []).isEmpty
    }

    static func defaultApply(_ c: CruiseProposal) -> Bool {
        (c.problems ?? []).isEmpty
    }

    /// Body für POST /attachments/:id/apply: create ohne match, update mit itemId aus match, skip; data unverändert.
    static func applyBody(items: [(proposal: ItemProposal, apply: Bool)],
                          cruise: (proposal: CruiseProposal, apply: Bool)?) -> [String: JSONValue] {
        let list: [JSONValue] = items.map { entry in
            var o: [String: JSONValue] = ["data": .object(entry.apply ? entry.proposal.data : [:])]
            if !entry.apply {
                o["action"] = .string("skip")
            } else if let m = entry.proposal.match {
                o["action"] = .string("update")
                o["itemId"] = .string(m.itemId)
            } else {
                o["action"] = .string("create")
            }
            return .object(o)
        }
        var body: [String: JSONValue] = ["items": .array(list)]
        if let cruise {
            var c: [String: JSONValue] = ["data": .object(cruise.proposal.data)]
            if !cruise.apply {
                c["action"] = .string("skip")
            } else if let m = cruise.proposal.match {
                c["action"] = .string("update")
                c["cruiseId"] = .string(m.cruiseId)
            } else {
                c["action"] = .string("create")
            }
            body["cruise"] = .object(c)
        } else {
            body["cruise"] = .null
        }
        return body
    }

    static func confidenceText(_ c: String?) -> String {
        switch c {
        case "high": return "sicher"
        case "low": return "unsicher"
        default: return "prüfen"
        }
    }

    /// Lesbarer Text eines Werts aus `data`.
    static func text(_ data: [String: JSONValue], _ key: String) -> String? {
        guard let t = data[key]?.text?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return nil }
        return t
    }
}

// MARK: - Status der Dokumente

nonisolated enum DocumentStatus {
    /// Text zum Status; nil = nichts anzeigen.
    static func text(_ a: Attachment) -> String? {
        switch a.analysisStatus {
        case "pending": return "Wird gelesen …"
        case "done": return "Vorschläge prüfen"
        case "failed": return "Nicht gelesen" + (a.analysisError.map { ": \($0)" } ?? "")
        case "applied": return a.autoApplied != nil ? "Automatisch übernommen" : "Übernommen"
        default: return nil
        }
    }

    /// Sichtbare Dokumente, neueste oben; Teile einer gemeinsamen Auswertung („grouped“) ausgeblendet.
    static func visible(_ list: [Attachment]) -> [Attachment] {
        list.filter { $0.analysisStatus != "grouped" }.sorted { ($0.createdAt ?? "") > ($1.createdAt ?? "") }
    }

    static func anyPending(_ list: [Attachment]) -> Bool {
        list.contains { $0.analysisStatus == "pending" }
    }

    /// Kennung des Dokuments in einer Mitteilung („Dokument gelesen“).
    static func documentId(from userInfo: [AnyHashable: Any]) -> String? {
        guard let id = userInfo["documentId"] as? String, !id.isEmpty else { return nil }
        return id
    }
}

// MARK: - Hochladen

nonisolated enum Upload {
    /// Grenze des Servers (MAX_UPLOAD_MB, Standard 25).
    static let maxBytes = 25 * 1024 * 1024

    enum Outcome: Equatable {
        /// 202: wird im Hintergrund gelesen, Mitteilung folgt.
        case background
        /// 201: gespeichert (nicht lesbar oder KI aus).
        case saved
    }

    static func outcome(status: Int, response: UploadResponse?) -> Outcome {
        status == 202 ? .background : .saved
    }

    /// Body für POST /trips/:id/documents/group: erste ID führt.
    static func groupBody(_ ids: [String]) -> [String: JSONValue] {
        ["attachmentIds": .array(ids.map { .string($0) })]
    }

    /// Vorbelegung von „zusammen auswerten“: an bei mehreren Bildern, sonst aus.
    static func defaultGrouped(filenames: [String]) -> Bool {
        let images = filenames.filter { ["jpg", "jpeg", "png", "heic", "gif", "webp"].contains(($0 as NSString).pathExtension.lowercased()) }
        return filenames.count > 1 && images.count == filenames.count
    }

    static func message(_ o: Outcome) -> String {
        switch o {
        case .background: return "Wird gelesen. Du bekommst eine Mitteilung, wenn die Vorschläge bereit sind."
        case .saved: return "Gespeichert."
        }
    }

    /// MIME-Typ aus der Dateiendung.
    static func mime(for filename: String) -> String {
        let ext = (filename as NSString).pathExtension.lowercased()
        if ext == "eml" { return "message/rfc822" }  // iOS kennt die Endung nicht
        if ext == "pkpass" { return WalletPass.mime }
        return UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream"
    }

    /// Dateiname für den Kopf: Anführungszeichen und Zeilenumbrüche entfernt.
    static func safeFilename(_ name: String) -> String {
        let cleaned = name.replacingOccurrences(of: "\"", with: "'").replacingOccurrences(of: "\r", with: " ")
            .replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces)
        return cleaned.isEmpty ? "Dokument" : cleaned
    }

    static func header(boundary: String, filename: String, mime: String) -> Data {
        Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(safeFilename(filename))\"\r\nContent-Type: \(mime)\r\n\r\n".utf8)
    }

    static func footer(boundary: String) -> Data {
        Data("\r\n--\(boundary)--\r\n".utf8)
    }

    /// Schreibt den Mehrteil-Body in eine temporäre Datei; die Quelle wird in Stücken kopiert.
    static func writeBody(from source: URL, filename: String, mime: String, boundary: String) throws -> URL {
        let out = FileManager.default.temporaryDirectory.appendingPathComponent("upload-\(UUID().uuidString).bin")
        FileManager.default.createFile(atPath: out.path, contents: nil)
        let writer = try FileHandle(forWritingTo: out)
        defer { try? writer.close() }
        try writer.write(contentsOf: header(boundary: boundary, filename: filename, mime: mime))
        let reader = try FileHandle(forReadingFrom: source)
        defer { try? reader.close() }
        while let chunk = try reader.read(upToCount: 512 * 1024), !chunk.isEmpty {
            try writer.write(contentsOf: chunk)
        }
        try writer.write(contentsOf: footer(boundary: boundary))
        return out
    }

    static func fileSize(_ url: URL) -> Int {
        (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
    }
}

// MARK: - Automatisch zuordnen (1.2.0, POST /mail/inbox)

nonisolated enum InboxUpload {
    /// Grenze des Servers je Aufruf.
    static let maxFiles = 10
    static let tooManyText = "Höchstens 10 Dateien auf einmal."
    static let doneText = "Wird gelesen, du bekommst eine Mitteilung."

    /// Fehlertext, wenn zu viele Dateien geteilt wurden; nil = in Ordnung.
    static func limitError(fileCount: Int) -> String? {
        fileCount > maxFiles ? tooManyText : nil
    }

    /// „Automatisch zuordnen“ nur mit eingeschalteter KI.
    static func showsAuto(_ status: AIStatus?) -> Bool {
        status?.enabled == true
    }

    static func textHeader(boundary: String) -> Data {
        Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"text\"\r\n\r\n".utf8)
    }

    /// Mehrteil-Body mit allen Dateien (Teile `file`, Reihenfolge wie übergeben) und optional dem Feld `text`, als temporäre Datei.
    static func writeBody(files: [(url: URL, filename: String)], text: String?, boundary: String) throws -> URL {
        let out = FileManager.default.temporaryDirectory.appendingPathComponent("upload-\(UUID().uuidString).bin")
        FileManager.default.createFile(atPath: out.path, contents: nil)
        let writer = try FileHandle(forWritingTo: out)
        defer { try? writer.close() }
        var first = true
        func separator() throws {
            if !first { try writer.write(contentsOf: Data("\r\n".utf8)) }
            first = false
        }
        for f in files {
            try separator()
            try writer.write(contentsOf: Upload.header(boundary: boundary, filename: f.filename, mime: Upload.mime(for: f.filename)))
            let reader = try FileHandle(forReadingFrom: f.url)
            defer { try? reader.close() }
            while let chunk = try reader.read(upToCount: 512 * 1024), !chunk.isEmpty {
                try writer.write(contentsOf: chunk)
            }
        }
        if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            try separator()
            try writer.write(contentsOf: textHeader(boundary: boundary))
            try writer.write(contentsOf: Data(text.utf8))
        }
        try writer.write(contentsOf: Upload.footer(boundary: boundary))
        return out
    }
}

/// Zuletzt gewählte Art in der Teilen-Erweiterung (App Group, Schlüssel `share_last_choice`: `auto` oder Reise-ID).
nonisolated enum ShareChoice: Equatable {
    case auto
    case trip(String)

    static let key = "share_last_choice"

    var stored: String {
        switch self {
        case .auto: return "auto"
        case let .trip(id): return id
        }
    }

    init?(stored: String?) {
        guard let stored, !stored.isEmpty else { return nil }
        self = stored == "auto" ? .auto : .trip(stored)
    }

    /// Vorwahl: gemerkte Wahl, wenn noch möglich; sonst erste kommende Reise.
    static func preselect(stored: String?, autoAvailable: Bool, tripIds: [String], fallback: String?) -> ShareChoice? {
        switch ShareChoice(stored: stored) {
        case .auto? where autoAvailable: return .auto
        case let .trip(id)? where tripIds.contains(id): return .trip(id)
        default: return fallback.map { .trip($0) }
        }
    }

    static func load(_ defaults: UserDefaults? = UserDefaults(suiteName: Keychain.group)) -> String? {
        defaults?.string(forKey: key)
    }

    static func save(_ choice: ShareChoice, _ defaults: UserDefaults? = UserDefaults(suiteName: Keychain.group)) {
        defaults?.set(choice.stored, forKey: key)
    }
}

// MARK: - Wallet (0.13.0, auch in der Teilen-Erweiterung)

nonisolated enum WalletPass {
    static let mime = "application/vnd.apple.pkpass"
    static let uti = "com.apple.pkpass"

    /// Dateiname mit Endung .pkpass.
    static func filename(_ name: String) -> String {
        name.lowercased().hasSuffix(".pkpass") ? name : "\(name).pkpass"
    }

    static func isPass(filename: String, mime: String?) -> Bool {
        filename.lowercased().hasSuffix(".pkpass") || mime?.lowercased() == Self.mime
    }
}

// ENDE DocumentLogic.swift
