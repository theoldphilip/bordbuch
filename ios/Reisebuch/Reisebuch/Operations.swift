//
//  Operations.swift
//  Reisebuch
//
//  Betrieb und Export (Auftrag 1.0.0, Teile B und C; Server 1.0.0, docs/API.md „Betrieb und Export“):
//  Systemstatus für Admins (`GET /admin/status`, Ablaufdaten, Backup prüfen) wie Status.tsx und „Meine Reisen exportieren“
//  (`GET /export` als ZIP, Teilen-Menü) wie Profile.tsx. Reine Logik in `StatusLogic`/`ExportLogic`, getestet in OperationsTests.
//

import SwiftUI

// MARK: - Modelle (alle Felder optional: ein fehlendes Feld macht die Seite nicht unlesbar)

nonisolated struct AdminStatus: Codable, Equatable {
    struct Counts: Codable, Equatable {
        var users: Int? = nil
        var trips: Int? = nil
        var documents: Int? = nil
    }
    struct BackupCheck: Codable, Equatable {
        var at: String? = nil
        var file: String? = nil
        var ok: Bool? = nil
        var message: String? = nil
        var trips: Int? = nil
        var size: Double? = nil
    }
    struct Backup: Codable, Equatable {
        var latest: String? = nil
        var check: BackupCheck? = nil
        /// Zweite Sicherung (Server 1.6.0), null ohne BACKUP_COPY_DIR.
        var copy: BackupCopy? = nil
    }
    struct Train: Codable, Equatable {
        var db: Bool? = nil
    }

    struct HomeAssistant: Codable, Equatable {
        var lastAt: String? = nil
        var ok: Bool? = nil
        var error: String? = nil
    }

    struct BackupCopy: Codable, Equatable {
        var dir: String? = nil
        var ok: Bool? = nil
        var at: String? = nil
        var file: String? = nil
        var uploads: Int? = nil
        var message: String? = nil
    }
    /// Suche im Inhalt (Server 1.6.0).
    struct DocIndex: Codable, Equatable {
        var documents: Int? = nil
        var indexed: Int? = nil
        var withMeaning: Int? = nil
    }
    struct FilesSize: Codable, Equatable {
        var files: Int? = nil
        var bytes: Double? = nil
    }
    struct Storage: Codable, Equatable {
        var database: Double? = nil
        var uploads: FilesSize? = nil
        var backups: FilesSize? = nil
        var diskFree: Double? = nil
        var diskTotal: Double? = nil
    }
    struct Expiry: Codable, Equatable {
        var kind: String? = nil
        var label: String? = nil
        var date: String? = nil
        var daysLeft: Int? = nil
        var action: String? = nil
    }
    struct AI: Codable, Equatable {
        var active: [String]? = nil
        var costThisMonth: Double? = nil
        var costComplete: Bool? = nil
        /// Nur wenn Ollama eingerichtet ist (Server 1.5.0).
        var ollama: Ollama? = nil
    }
    struct Ollama: Codable, Equatable {
        var url: String? = nil
        var model: String? = nil
        var reachable: Bool? = nil
        var version: String? = nil
        var installed: Bool? = nil
        var loaded: [String]? = nil
        var error: String? = nil
    }
    struct Flight: Codable, Equatable {
        var configured: Bool? = nil
        var used: Int? = nil
        var limit: Int? = nil
    }
    struct PushInfo: Codable, Equatable {
        var apns: Bool? = nil
        var webDevices: Int? = nil
        var appDevices: Int? = nil
    }
    struct MailState: Codable, Equatable {
        var configured: Bool? = nil
        var lastPoll: String? = nil
        var lastError: String? = nil
    }
    struct Problem: Codable, Equatable {
        var at: String? = nil
        var level: String? = nil
        var message: String? = nil
    }

    var version: String? = nil
    var builtAt: String? = nil
    var startedAt: String? = nil
    var schema: Int? = nil
    var counts: Counts? = nil
    var backup: Backup? = nil
    var storage: Storage? = nil
    var docIndex: DocIndex? = nil
    var expiries: [Expiry]? = nil
    var ai: AI? = nil
    var flight: Flight? = nil
    /// Server 1.7.0: Zugstatus und Home Assistant.
    var train: Train? = nil
    var homeAssistant: HomeAssistant? = nil
    var push: PushInfo? = nil
    var problems: [Problem]? = nil
    /// Seit Server 1.1.0.
    var mail: MailState? = nil
}

// MARK: - Logik

nonisolated enum StatusLogic {
    /// Rot ab 60 Tagen vor dem Ablauf (wie Status.tsx).
    static func warns(_ e: AdminStatus.Expiry) -> Bool {
        guard let d = e.daysLeft else { return false }
        return d <= 60
    }

    static func expiryText(_ e: AdminStatus.Expiry) -> String {
        guard let date = e.date, !date.isEmpty else { return "unbekannt" }
        let shown = date.split(separator: "-").reversed().joined(separator: ".")
        return e.daysLeft.map { "\(shown) (noch \($0) Tage)" } ?? shown
    }

    /// Datum der App-Signatur aus den Ablaufdaten (für das Feld zum Ändern).
    static func appProfile(_ s: AdminStatus) -> String? {
        s.expiries?.first { $0.kind == "appProfile" }?.date
    }

    static func expiriesBody(_ date: String?) -> [String: JSONValue] {
        ["appProfile": date.flatMap { $0.isEmpty ? nil : JSONValue.string($0) } ?? .null]
    }

    /// Größe wie `mb` in Status.tsx: MB, GB oder TB mit einer Nachkommastelle und Komma.
    static func size(_ bytes: Double?) -> String {
        let b = bytes ?? 0
        let text = b >= 1e12 ? String(format: "%.1f TB", b / 1e12) : b >= 1e9 ? String(format: "%.1f GB", b / 1e9) : String(format: "%.1f MB", b / 1e6)
        return text.replacingOccurrences(of: ".", with: ",")
    }

    /// Unter 10 % frei.
    static func lowDisk(_ st: AdminStatus.Storage?) -> Bool {
        guard let free = st?.diskFree, let total = st?.diskTotal, total > 0 else { return false }
        return free / total < 0.1
    }

    /// Zeitpunkt aus ISO-Text als „16.12.2026, 09:30“ (Ortszeit des iPhones).
    static func when(_ iso: String?) -> String {
        guard let iso, !iso.isEmpty else { return "–" }
        let p = ISO8601DateFormatter()
        p.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let d = p.date(from: iso) ?? ISO8601DateFormatter().date(from: iso) else { return iso }
        let f = DateFormatter()
        f.locale = Locale(identifier: "de_CH")
        f.dateFormat = "dd.MM.yyyy, HH:mm"
        return f.string(from: d)
    }

    static func countsLine(_ c: AdminStatus.Counts?) -> String {
        "\(c?.users ?? 0) Konten, \(c?.trips ?? 0) Reisen, \(c?.documents ?? 0) Dokumente"
    }

    static func storageLine(_ st: AdminStatus.Storage?) -> String {
        "Datenbank \(size(st?.database)), Dokumente \(st?.uploads?.files ?? 0) (\(size(st?.uploads?.bytes))), Backups \(st?.backups?.files ?? 0) (\(size(st?.backups?.bytes)))"
    }

    static func checkLine(_ c: AdminStatus.BackupCheck) -> String {
        "\(c.ok == true ? "✓" : "⚠️") Prüfung \(when(c.at))\(c.file.map { " (\($0))" } ?? ""): \(c.message ?? "")"
    }

    static func aiLine(_ ai: AdminStatus.AI?) -> String {
        let active = ai?.active ?? []
        let cost = String(format: "%.2f", ai?.costThisMonth ?? 0).replacingOccurrences(of: ".", with: ",")
        return "KI: \(active.isEmpty ? "aus" : active.joined(separator: " → ")) · diesen Monat ca. \(cost) $\(ai?.costComplete == false ? " (ohne Anbieter ohne Preis)" : "")"
    }

    /// Zeile „Ollama“ wie Status.tsx; nil ohne Ollama. `warn`: nicht erreichbar oder Modell fehlt.
    static func ollamaLine(_ o: AdminStatus.Ollama?) -> (text: String, warn: Bool)? {
        guard let o else { return nil }
        let head = "Ollama (\(o.url ?? "?")): "
        guard o.reachable == true else { return (head + "⚠️ " + (o.error ?? "nicht erreichbar"), true) }
        let loaded = o.loaded ?? []
        let text = head + "erreichbar" + (o.version.map { " (Version \($0))" } ?? "")
            + ", Modell \(o.model ?? "?") " + (o.installed == true ? "installiert" : "⚠️ nicht installiert (ollama pull)")
            + ", " + (loaded.isEmpty ? "gerade nichts geladen (normal nach einigen Minuten Pause)" : "geladen: \(loaded.joined(separator: ", "))")
        return (text, o.installed != true)
    }

    /// „Zweite Sicherung …“ wie Status.tsx (1.6.0); nil ohne Angabe.
    static func copyLine(_ c: AdminStatus.BackupCopy?) -> (text: String, warn: Bool)? {
        guard let c else { return nil }
        let dir = c.dir ?? "?"
        guard c.ok == true else { return ("⚠️ Zweite Sicherung in \(dir): \(c.message ?? "Fehler")", true) }
        return ("✓ Zweite Sicherung in \(dir): \(c.file ?? "?"), \(c.uploads ?? 0) Dokumente", false)
    }

    static func docIndexLine(_ d: AdminStatus.DocIndex?) -> String? {
        guard let d, let n = d.documents else { return nil }
        let meaning = (d.withMeaning ?? 0) > 0 ? ", \(d.withMeaning!) auch nach Sinn (Ollama)" : ""
        return "Suche im Inhalt: \(d.indexed ?? 0) von \(n) Dokumenten durchsuchbar" + meaning
    }

    /// „Live-Zugstatus: …“ (1.7.0); nil bei älterem Server.
    static func trainLine(_ t: AdminStatus.Train?) -> String? {
        guard let t else { return nil }
        return "Live-Zugstatus: Schweiz an, Deutsche Bahn \(t.db == true ? "an" : "aus (kein Zugang)")"
    }

    /// „Home Assistant: …“ (1.7.0). Fehlt das Feld oder ist es null: aus bzw. nichts.
    static func haLine(_ h: AdminStatus.HomeAssistant?, present: Bool) -> (text: String, warn: Bool)? {
        guard present else { return nil }
        guard let h else { return ("Home Assistant: aus", false) }
        if h.ok == false { return ("⚠️ Home Assistant: \(h.error ?? "Fehler")", true) }
        return ("Home Assistant: \(h.lastAt.map { "zuletzt gesendet \(when($0))" } ?? "eingerichtet")", false)
    }

    static func flightLine(_ f: AdminStatus.Flight?) -> String {
        f?.configured == true ? "Live-Flugstatus: an, \(f?.used ?? 0) von \(f?.limit ?? 0) API-Einheiten" : "Live-Flugstatus: aus"
    }

    /// Zeile „Postfach für Buchungen“; nil bei älteren Servern ohne `mail`.
    static func mailLine(_ m: AdminStatus.MailState?) -> String? {
        guard let m else { return nil }
        guard m.configured == true else { return "Postfach für Buchungen: aus" }
        var s = "Postfach für Buchungen: an"
        if let p = m.lastPoll { s += ", zuletzt abgerufen \(when(p))" }
        if let e = m.lastError, !e.isEmpty { s += " ⚠️ \(e)" }
        return s
    }

    static func pushLine(_ p: AdminStatus.PushInfo?) -> String {
        "Push: Web \(p?.webDevices ?? 0) Geräte, iPhone-App \(p?.apns == true ? "\(p?.appDevices ?? 0) Geräte" : "aus (kein APNs-Schlüssel)")"
    }
}

nonisolated enum ExportLogic {
    static let note = "Alle deine Reisen (auch im Archiv) als ZIP: je Reise die Daten (JSON), der Rückblick zum Drucken und alle Dokumente. Als Sicherung unabhängig von der Synology."

    /// `Reisebuch-Export-<JJJJ-MM-TT>.zip` (Tag auf dem iPhone).
    static func filename(_ date: Date, timeZone: TimeZone = .current) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = timeZone
        f.dateFormat = "yyyy-MM-dd"
        return "Reisebuch-Export-\(f.string(from: date)).zip"
    }

    /// Fortschritt: mit bekannter Größe in Prozent, sonst nur die geladene Menge.
    static func progressText(received: Int64, expected: Int64) -> String {
        let got = ByteCountFormatter.string(fromByteCount: received, countStyle: .file)
        guard expected > 0 else { return "\(got) geladen" }
        let pct = min(100, Int(Double(received) / Double(expected) * 100))
        return "\(pct) % von \(ByteCountFormatter.string(fromByteCount: expected, countStyle: .file))"
    }
}

/// Merkt sich die laufende Download-Aufgabe, damit die Ansicht den Fortschritt abfragen kann.
nonisolated final class DownloadProgress: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var task: URLSessionTask?

    func urlSession(_ session: URLSession, didCreateTask task: URLSessionTask) {
        lock.withLock { self.task = task }
    }

    var bytes: (received: Int64, expected: Int64) {
        lock.withLock { (task?.countOfBytesReceived ?? 0, task?.countOfBytesExpectedToReceive ?? 0) }
    }
}

// MARK: - Aufrufe (nur App)

extension APIClient {
    func adminStatus() async throws -> AdminStatus {
        try await send("GET", "/api/admin/status")
    }

    func checkBackup() async throws {
        let _: AdminStatus.BackupCheck = try await send("POST", "/api/admin/backup/check", body: EmptyBody())
    }

    func putExpiries(_ body: [String: JSONValue]) async throws {
        let _: EmptyResponse = try await send("PUT", "/api/admin/expiries", body: body)
    }

    private static let exportSession: URLSession = {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 300
        config.timeoutIntervalForResource = 3600
        config.waitsForConnectivity = false
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: config)
    }()

    /// `GET /export` als Datei; liegt danach unter dem Namen `filename` in einem eigenen temporären Ordner.
    func downloadExport(filename: String, progress: DownloadProgress) async throws -> URL {
        guard let url = URL(string: baseURL.absoluteString + "/api/export") else { throw APIError.invalidAddress }
        var request = URLRequest(url: url)
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        let (file, response) = try await Self.mapErrors { try await Self.exportSession.download(for: request, delegate: progress) }
        defer { try? FileManager.default.removeItem(at: file) }
        // Bei einem Fehler steht die Meldung des Servers in der Datei.
        let failed = (response as? HTTPURLResponse).map { !(200..<300).contains($0.statusCode) } ?? true
        _ = try Self.check(response, failed ? ((try? Data(contentsOf: file)) ?? Data()) : Data())
        let target = DocumentUploader.tempURL(filename)
        try FileManager.default.moveItem(at: file, to: target)
        return target
    }
}

// MARK: - Systemstatus (nur Admin)

struct SystemStatusView: View {
    @Environment(AppSession.self) private var session
    @State private var status: AdminStatus?
    @State private var profile: String?
    @State private var busy = false
    @State private var notice: (ok: Bool, text: String)?

    var body: some View {
        Form {
            if let s = status {
                Section("Server") {
                    Text("Version \(s.version ?? "?")\(s.builtAt.map { ", gebaut \(StatusLogic.when($0))" } ?? ""), Datenbank-Stand \(s.schema.map(String.init) ?? "?")")
                    Text("Läuft seit \(StatusLogic.when(s.startedAt))")
                    Text(StatusLogic.countsLine(s.counts))
                }
                Section {
                    ForEach(Array((s.expiries ?? []).enumerated()), id: \.offset) { _, e in
                        let warn = StatusLogic.warns(e)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(warn ? "⚠️" : "✓") \(e.label ?? e.kind ?? ""): \(StatusLogic.expiryText(e))")
                                .foregroundStyle(warn ? Color.red : Color.primary)
                            if warn, let a = e.action, !a.isEmpty { Text(a).font(.caption).foregroundStyle(.secondary) }
                        }
                    }
                    OptionalDateField(label: "Signatur der iPhone-App gültig bis", date: $profile)
                    Button("Speichern") { Task { await run("Gespeichert.") { try await $0.putExpiries(StatusLogic.expiriesBody(profile)) } } }
                        .disabled(busy)
                } header: {
                    Text("Ablaufdaten")
                } footer: {
                    Text("Erinnerung an die Admins 60, 14 und 1 Tag vorher. Das Datum der App-Signatur steht in ios/STAND.md nach jedem Neu-Signieren.")
                }
                Section("Daten und Backup") {
                    Text(StatusLogic.storageLine(s.storage))
                    if let free = s.storage?.diskFree {
                        let low = StatusLogic.lowDisk(s.storage)
                        Text("\(low ? "⚠️ " : "")Freier Speicher: \(StatusLogic.size(free)) von \(StatusLogic.size(s.storage?.diskTotal))")
                            .foregroundStyle(low ? Color.red : Color.primary)
                    }
                    Text("Letztes Backup: \(s.backup?.latest ?? "noch keins")")
                    if let c = s.backup?.check {
                        Text(StatusLogic.checkLine(c)).foregroundStyle(c.ok == true ? Color.primary : Color.red)
                    }
                    if let line = StatusLogic.copyLine(s.backup?.copy) {
                        Text(line.text).foregroundStyle(line.warn ? Color.red : Color.primary)
                    }
                    Button(busy ? "Prüft …" : "Backup jetzt prüfen") { Task { await run("Backup geprüft.") { try await $0.checkBackup() } } }
                        .disabled(busy || s.backup?.latest == nil)
                }
                Section("Dienste") {
                    Text(StatusLogic.aiLine(s.ai))
                    if let o = StatusLogic.ollamaLine(s.ai?.ollama) {
                        Text(o.text).foregroundStyle(o.warn ? Color.red : Color.primary)
                    }
                    if let line = StatusLogic.docIndexLine(s.docIndex) { Text(line) }
                    Text(StatusLogic.flightLine(s.flight))
                    if let line = StatusLogic.trainLine(s.train) { Text(line) }
                    if let h = StatusLogic.haLine(s.homeAssistant, present: s.train != nil) {
                        Text(h.text).foregroundStyle(h.warn ? Color.red : Color.primary)
                    }
                    Text(StatusLogic.pushLine(s.push))
                    if let line = StatusLogic.mailLine(s.mail) {
                        Text(line).foregroundStyle(s.mail?.lastError?.isEmpty == false ? Color.red : Color.primary)
                    }
                }
                Section {
                    let problems = s.problems ?? []
                    if problems.isEmpty {
                        Text("Keine seit dem letzten Start.").foregroundStyle(.secondary)
                    } else {
                        ForEach(Array(problems.enumerated()), id: \.offset) { _, p in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(StatusLogic.when(p.at)).font(.caption).foregroundStyle(.secondary)
                                Text(p.message ?? "").font(.footnote).foregroundStyle(p.level == "error" ? Color.red : Color.primary)
                            }
                        }
                    }
                } header: {
                    Text("Letzte Warnungen und Fehler")
                } footer: {
                    Text("Nur seit dem letzten Start des Servers. Das vollständige Protokoll: ssh … logs.")
                }
            } else if notice == nil {
                Section { ProgressView() }
            }
            if let notice { Section { Text(notice.text).foregroundStyle(notice.ok ? Color.green : Color.red) } }
        }
        .navigationTitle("Systemstatus")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        do {
            let s = try await session.call { try await $0.adminStatus() }
            status = s
            profile = StatusLogic.appProfile(s)
        } catch {
            notice = (false, SaveError.text(error))
        }
    }

    private func run(_ done: String, _ work: @escaping (APIClient) async throws -> Void) async {
        busy = true
        notice = nil
        defer { busy = false }
        do {
            try await session.call { try await work($0) }
            await load()
            if notice == nil { notice = (true, done) }
        } catch {
            notice = (false, SaveError.text(error))
        }
    }
}

// MARK: - Meine Reisen exportieren (Einstellungen → Konto)

struct ExportSection: View {
    @Environment(AppSession.self) private var session
    @State private var exporting = false
    @State private var progressText: String?
    @State private var errorText: String?
    @State private var file: SharedFile?
    @State private var tempDir: URL?

    var body: some View {
        Section {
            Button(exporting ? "Wird erstellt …" : "📦 Export herunterladen") { Task { await export() } }
                .disabled(exporting)
            if exporting, let progressText { Text(progressText).font(.footnote).foregroundStyle(.secondary) }
            if let errorText { Text(errorText).foregroundStyle(.red) }
        } header: {
            Text("Meine Reisen exportieren")
        } footer: {
            Text(ExportLogic.note)
        }
        .sheet(item: $file, onDismiss: cleanUp) { f in ActivitySheet(items: [f.url]) }
    }

    private func export() async {
        errorText = nil
        exporting = true
        progressText = nil
        defer { exporting = false }
        let progress = DownloadProgress()
        let watcher = Task {
            while !Task.isCancelled {
                let b = progress.bytes
                if b.received > 0 { progressText = ExportLogic.progressText(received: b.received, expected: b.expected) }
                try? await Task.sleep(for: .milliseconds(300))
            }
        }
        defer { watcher.cancel() }
        do {
            let name = ExportLogic.filename(Date())
            let url = try await session.call { try await $0.downloadExport(filename: name, progress: progress) }
            tempDir = url.deletingLastPathComponent()
            file = SharedFile(url: url)
        } catch {
            errorText = SaveError.text(error)
        }
    }

    /// Nach dem Teilen-Menü die temporäre Datei löschen.
    private func cleanUp() {
        if let tempDir { try? FileManager.default.removeItem(at: tempDir) }
        tempDir = nil
    }
}

// ENDE Operations.swift
