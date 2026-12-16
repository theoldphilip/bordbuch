//
//  OfflineDocs.swift
//  Reisebuch
//
//  Dokumente offline (Auftrag 0.13.0, Teil A): Für laufende und kommende, nicht archivierte Reisen lädt die App alle Dokumente
//  (GET /attachments/:id) nach Application Support/docs/<id>, mit Dateiname und Größe in docs.json. Beim Vorladen und in der
//  Hintergrundaktualisierung, nur über WLAN (nicht teure Verbindung) oder mit Einstellung „auch über Mobilfunk“. Geänderte Dokumente
//  (andere Größe) neu laden, nicht mehr gebrauchte löschen. Archivieren und Abmelden löschen sie. Getestet in ExtrasTests.
//

import Foundation
import Network
import Observation

nonisolated struct OfflineDoc: Codable, Equatable {
    let id: String
    let tripId: String
    let filename: String
    let size: Int?
    let mime: String?
}

nonisolated enum OfflineDocsLogic {
    /// Gewünschte Dokumente: alle Anhänge laufender/kommender, nicht archivierter Reisen.
    static func wanted(trips: [TripSummary], details: [String: TripDetail], today: String) -> [(tripId: String, attachment: Attachment)] {
        trips.filter { TripArchive.isActive($0, today: today) }.flatMap { t in
            (details[t.id]?.attachments ?? []).map { (tripId: t.id, attachment: $0) }
        }
    }

    /// Was zu laden und was zu löschen ist. Neu laden bei neuer ID oder anderer Größe.
    static func plan(wanted: [(tripId: String, attachment: Attachment)], have: [OfflineDoc]) -> (load: [(tripId: String, attachment: Attachment)], remove: [String]) {
        let byId = Dictionary(have.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let load = wanted.filter { w in
            guard let h = byId[w.attachment.id] else { return true }
            return w.attachment.size != nil && h.size != w.attachment.size
        }
        let wantedIds = Set(wanted.map(\.attachment.id))
        return (load, have.map(\.id).filter { !wantedIds.contains($0) })
    }

    /// Liegt das Dokument in der passenden Fassung offline?
    static func isOffline(_ a: Attachment, have: [OfflineDoc]) -> Bool {
        guard let h = have.first(where: { $0.id == a.id }) else { return false }
        return a.size == nil || h.size == a.size
    }

    /// Anzahl Dokumente einer Reise, die noch nicht offline liegen (für den Bereit-Check).
    static func missing(_ attachments: [Attachment], have: [OfflineDoc]) -> Int {
        attachments.filter { !isOffline($0, have: have) }.count
    }

    static func sizeText(_ bytes: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }
}

/// Ablage in Application Support/docs (Dateischutz bis zur ersten Entsperrung, ohne Sicherung).
nonisolated enum OfflineDocStore {
    static var directory: URL {
        let base = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        var dir = base.appendingPathComponent("docs", isDirectory: true)
        if !FileManager.default.fileExists(atPath: dir.path) {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true,
                                                     attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? dir.setResourceValues(values)
        }
        return dir
    }

    private static var indexURL: URL { directory.appendingPathComponent("docs.json") }

    static func safe(_ id: String) -> String {
        String(id.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" ? $0 : "_" })
    }

    static func fileURL(_ id: String) -> URL { directory.appendingPathComponent(safe(id)) }

    static func index() -> [OfflineDoc] {
        guard let data = try? Data(contentsOf: indexURL) else { return [] }
        return (try? JSONDecoder().decode([OfflineDoc].self, from: data)) ?? []
    }

    static func saveIndex(_ list: [OfflineDoc]) {
        guard let data = try? JSONEncoder().encode(list) else { return }
        try? data.write(to: indexURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    static func store(_ data: Data, for doc: OfflineDoc) throws {
        try data.write(to: fileURL(doc.id), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        var list = index().filter { $0.id != doc.id }
        list.append(doc)
        saveIndex(list)
    }

    /// Lokale Datei, wenn vorhanden.
    static func localURL(_ id: String) -> URL? {
        let url = fileURL(id)
        return index().contains(where: { $0.id == id }) && FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    static func remove(_ ids: [String]) {
        guard !ids.isEmpty else { return }
        for id in ids { try? FileManager.default.removeItem(at: fileURL(id)) }
        let drop = Set(ids)
        saveIndex(index().filter { !drop.contains($0.id) })
    }

    static func removeTrip(_ tripId: String) {
        remove(index().filter { $0.tripId == tripId }.map(\.id))
    }

    static func clear() {
        let dir = directory
        for f in (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [] {
            try? FileManager.default.removeItem(at: dir.appendingPathComponent(f))
        }
    }

    static func totalSize() -> Int64 {
        index().reduce(Int64(0)) { sum, d in
            sum + ((try? FileManager.default.attributesOfItem(atPath: fileURL(d.id).path)[.size] as? Int64) ?? 0)
        }
    }
}

/// Netz prüfen: WLAN bzw. keine teure Verbindung.
nonisolated enum NetworkCheck {
    private final class Once: @unchecked Sendable {
        private let lock = NSLock()
        private var done = false
        func take() -> Bool { lock.withLock { if done { return false }; done = true; return true } }
    }

    static func isUnmetered() async -> Bool {
        await withCheckedContinuation { c in
            let monitor = NWPathMonitor()
            let once = Once()
            monitor.pathUpdateHandler = { path in
                guard once.take() else { return }
                monitor.cancel()
                c.resume(returning: path.status == .satisfied && !path.isExpensive)
            }
            monitor.start(queue: DispatchQueue.global(qos: .utility))
        }
    }
}

@Observable
final class OfflineDocsController {
    static let cellularKey = "docsCellular"

    /// Gerade geladene Dokumente (für „wird geladen“).
    private(set) var loading: Set<String> = []
    /// Zählt hoch, wenn sich die Ablage geändert hat.
    private(set) var version = 0
    private(set) var running = false

    var allowCellular: Bool {
        get { UserDefaults.standard.bool(forKey: Self.cellularKey) }
        set { UserDefaults.standard.set(newValue, forKey: Self.cellularKey); version += 1 }
    }

    func isOffline(_ a: Attachment) -> Bool {
        _ = version
        return OfflineDocsLogic.isOffline(a, have: OfflineDocStore.index())
    }

    func missing(_ attachments: [Attachment]) -> Int {
        _ = version
        return OfflineDocsLogic.missing(attachments, have: OfflineDocStore.index())
    }

    var totalSize: Int64 {
        _ = version
        return OfflineDocStore.totalSize()
    }

    /// Abgleich mit dem Zwischenspeicher: nicht mehr gebrauchte löschen, fehlende laden. `force` = „Jetzt alle laden“ (auch Mobilfunk).
    func sync(session: AppSession, force: Bool = false) async {
        guard session.isLoggedIn, !running, let trips = session.cachedTrips()?.value else { return }
        running = true
        defer { running = false; version += 1 }
        let today = Fmt.todayISO()
        var details: [String: TripDetail] = [:]
        for t in trips { if let d = session.cachedTripDetail(tripId: t.id) { details[t.id] = d } }
        let wanted = OfflineDocsLogic.wanted(trips: trips, details: details, today: today)
        let plan = OfflineDocsLogic.plan(wanted: wanted, have: OfflineDocStore.index())
        OfflineDocStore.remove(plan.remove)
        guard !plan.load.isEmpty else { return }
        if !force && !allowCellular {
            guard await NetworkCheck.isUnmetered() else { return }
        }
        for w in plan.load {
            if Task.isCancelled { break }
            let a = w.attachment
            loading.insert(a.id)
            if let data = try? await session.call({ try await $0.downloadAttachment(id: a.id) }) {
                try? OfflineDocStore.store(data, for: OfflineDoc(id: a.id, tripId: w.tripId, filename: a.filename, size: a.size ?? data.count, mime: a.mime))
                version += 1
            }
            loading.remove(a.id)
        }
    }

    func removeTrip(_ tripId: String) {
        OfflineDocStore.removeTrip(tripId)
        version += 1
    }

    func clear() {
        OfflineDocStore.clear()
        version += 1
    }
}

// ENDE OfflineDocs.swift
