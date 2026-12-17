//
//  Mail.swift
//  Reisebuch
//
//  Buchungsmails (Auftrag 1.1.0; Server 1.1.0, docs/API.md „Buchungsmails (seit 1.1.0)“): Posteingang in der Reiseliste wie MailInbox.tsx,
//  eigene Adressen unter Konto wie `MailAddresses` in Profile.tsx, Postfach (Admin) wie Mail.tsx. Reine Logik in `MailLogic`, getestet in MailTests.
//  Das Postfach-Passwort steht nur im Formular dieser Ansicht und wird nie gespeichert.
//

import SwiftUI
import UIKit

// MARK: - Modelle (neue Felder optional)

nonisolated struct MailCandidate: Codable, Hashable {
    let id: String
    let title: String
}

nonisolated struct InboxMail: Codable, Hashable, Identifiable {
    let id: String
    /// mail oder share (seit Server 1.2.0); fehlend = mail.
    var source: String? = nil
    var subject: String? = nil
    var receivedAt: String? = nil
    /// analyzed, stored, failed, pending
    var status: String? = nil
    var error: String? = nil
    var files: [String]? = nil
    var summary: String? = nil
    var proposals: Int? = nil
    var suggestedTripTitle: String? = nil
    var cruise: Bool? = nil
    var candidates: [MailCandidate]? = nil
}

nonisolated struct MailAssignResult: Codable, Equatable {
    let tripId: String
    var documentId: String? = nil
}

nonisolated struct MailInfo: Codable, Equatable {
    var enabled: Bool? = nil
    var address: String? = nil
}

nonisolated struct MailConfig: Codable, Equatable {
    struct LastResult: Codable, Equatable {
        var read: Int? = nil
        var unknownSender: Int? = nil
        var assigned: Int? = nil
        var inbox: Int? = nil
    }
    struct State: Codable, Equatable {
        var lastPoll: String? = nil
        var lastError: String? = nil
        var lastResult: LastResult? = nil
    }
    var enabled: Bool? = nil
    var fromEnv: Bool? = nil
    var address: String? = nil
    var host: String? = nil
    var port: Int? = nil
    var secure: Bool? = nil
    var user: String? = nil
    var folder: String? = nil
    var hasPassword: Bool? = nil
    var status: State? = nil
}

// MARK: - Logik

nonisolated enum MailLogic {
    static let inboxNote = "Weitergeleitete Buchungsmails und vom iPhone geteilte Dokumente, die keiner Reise eindeutig zugeordnet werden konnten."

    /// Zeichen vor dem Betreff: 📎 geteilt, 📧 Mail (auch ohne Angabe).
    static func sourceIcon(_ m: InboxMail) -> String {
        m.source == "share" ? "📎" : "📧"
    }

    static func title(_ m: InboxMail) -> String {
        "\(sourceIcon(m)) \(m.subject ?? "(ohne Betreff)")"
    }
    static let maxAddresses = 5

    static func statusText(_ m: InboxMail) -> String {
        switch m.status {
        case "analyzed":
            let n = m.proposals ?? 0
            return "\(m.summary ?? "") · \(n) \(n == 1 ? "Vorschlag" : "Vorschläge")"
        case "stored": return "Nicht von der KI gelesen (KI aus)."
        case "failed": return "Nicht gelesen: \(m.error ?? "")"
        case "pending": return "Wird gerade gelesen…"
        default: return ""
        }
    }

    static func isError(_ m: InboxMail) -> Bool { m.status == "failed" }

    /// Während die KI liest, keine Knöpfe.
    static func hasActions(_ m: InboxMail) -> Bool { m.status != "pending" }

    /// „passt zu n Reisen“ (bei mehr als einem Kandidaten) und die Dateinamen.
    static func detailLine(_ m: InboxMail) -> String {
        var parts: [String] = []
        let c = m.candidates?.count ?? 0
        if c > 1 { parts.append("passt zu \(c) Reisen") }
        let files = (m.files ?? []).joined(separator: ", ")
        if !files.isEmpty { parts.append(files) }
        return parts.joined(separator: " · ")
    }

    /// Reiseauswahl: zuerst die Kandidaten, dann die übrigen eigenen Reisen mit Rolle owner/editor, nicht archiviert.
    static func options(_ m: InboxMail, trips: [TripSummary]) -> [MailCandidate] {
        let candidates = m.candidates ?? []
        let ids = Set(candidates.map(\.id))
        let editable = trips.filter { ($0.role == "owner" || $0.role == "editor") && !TripArchive.isArchived($0) && !ids.contains($0.id) }
        return candidates + editable.map { MailCandidate(id: $0.id, title: $0.title) }
    }

    /// Vorgewählt: der erste Kandidat, sonst nichts.
    static func preselected(_ m: InboxMail) -> String { m.candidates?.first?.id ?? "" }

    static func newTripLabel(_ m: InboxMail) -> String {
        guard let t = m.suggestedTripTitle, !t.isEmpty else { return "+ Neue Reise" }
        return "+ Neue Reise „\(t)“"
    }

    static func assignBody(tripId: String) -> [String: JSONValue] { ["tripId": .string(tripId)] }
    static let newTripBody: [String: JSONValue] = [:]

    /// Nach Zuordnen/Neue Reise den Prüfdialog nur zeigen, wenn die KI die Mail gelesen hat.
    static func reviewDocument(_ m: InboxMail, _ r: MailAssignResult) -> String? {
        m.status == "analyzed" ? r.documentId : nil
    }

    static func when(_ iso: String?) -> String {
        guard let iso, !iso.isEmpty else { return "" }
        let p = ISO8601DateFormatter()
        p.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let d = p.date(from: iso) ?? ISO8601DateFormatter().date(from: iso) else { return iso }
        let f = DateFormatter()
        f.locale = Locale(identifier: "de_CH")
        f.dateFormat = "dd.MM., HH:mm"
        return f.string(from: d)
    }

    // Eigene Adressen

    /// Eingabe (auch mehrere, getrennt durch Leerzeichen, Komma, Semikolon) an die Liste hängen; ohne Doppelte, höchstens 5.
    static func add(_ text: String, to list: [String]) -> [String] {
        let new = text.components(separatedBy: CharacterSet(charactersIn: " ,;\n\t")).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        var seen = Set(list.map { $0.lowercased() })
        var result = list
        for a in new where result.count < maxAddresses && seen.insert(a.lowercased()).inserted { result.append(a) }
        return result
    }

    /// `PATCH /me/settings` nur mit `mailAddresses`.
    static func addressesBody(_ list: [String]) -> [String: JSONValue] {
        ["mailAddresses": .array(list.map { .string($0) })]
    }

    static func forwardNote(_ address: String?) -> String {
        "Leite Buchungsbestätigungen an \(address ?? "das Reisebuch-Postfach") weiter. Die KI liest sie und legt sie in die passende Reise; sonst landen sie im Posteingang der Reiseliste. Gelesen werden nur Mails von deinen eigenen Adressen (höchstens 5):"
    }

    // Postfach (Admin)

    struct Form: Equatable {
        var host = ""
        var port = "993"
        var secure = true
        var user = ""
        var password = ""
        var folder = "INBOX"
        var address = ""

        init() {}
        init(_ c: MailConfig) {
            host = c.host ?? ""
            port = String(c.port ?? 993)
            secure = c.secure ?? true
            user = c.user ?? ""
            folder = c.folder ?? "INBOX"
            address = c.address ?? ""
        }
    }

    static func canSave(_ f: Form, hasPassword: Bool) -> Bool {
        !f.host.trimmingCharacters(in: .whitespaces).isEmpty && !f.user.trimmingCharacters(in: .whitespaces).isEmpty
            && (!f.password.isEmpty || hasPassword)
    }

    /// `PUT /mail/config`; leeres Passwort wird nicht gesendet (= bisheriges).
    static func configBody(_ f: Form) -> [String: JSONValue] {
        let t = { (s: String) in s.trimmingCharacters(in: .whitespaces) }
        var b: [String: JSONValue] = ["host": .string(t(f.host)), "port": .number(Double(Int(t(f.port)) ?? 993)), "secure": .bool(f.secure),
                                      "user": .string(t(f.user)), "folder": .string(t(f.folder).isEmpty ? "INBOX" : t(f.folder)),
                                      "address": t(f.address).isEmpty ? .null : .string(t(f.address))]
        if !f.password.isEmpty { b["password"] = .string(f.password) }
        return b
    }

    static func stateLine(_ c: MailConfig) -> String {
        var s = c.enabled == true ? "Eingerichtet\(c.fromEnv == true ? " (aus der .env)" : ""): \(c.address ?? c.user ?? "")." : "Nicht eingerichtet."
        if let p = c.status?.lastPoll { s += " Zuletzt abgerufen \(StatusLogic.when(p))" }
        if let r = c.status?.lastResult {
            s += ": \(r.read ?? 0) gelesen, \(r.assigned ?? 0) zugeordnet, \(r.inbox ?? 0) im Posteingang, \(r.unknownSender ?? 0) von fremden Absendern ignoriert."
        } else if c.status?.lastPoll != nil {
            s += "."
        }
        return s
    }

    static let explanation = "Ein eigenes Mail-Postfach (z. B. reisen@…), an das ihr Buchungsbestätigungen weiterleitet. Der Server schaut alle 3 Minuten nach, liest neue Mails mit der KI und legt sie in die Reise, deren Daten passen. Ist das nicht eindeutig, landen sie im Posteingang der Reiseliste. Gelesen werden nur Mails von Adressen, die jemand unter Konto als eigene eingetragen hat. Erledigte Mails verschiebt der Server in den Ordner „Reisebuch“."
    static let tip = "Tipp: ein eigenes Postfach nur dafür anlegen. Bei GMX/Web.de muss IMAP in den Einstellungen des Postfachs eingeschaltet sein; bei Gmail braucht es ein App-Passwort. Die Mails gehen zur Analyse an den eingestellten KI-Anbieter."
}

// MARK: - Aufrufe (nur App)

extension APIClient {
    func mailInbox() async throws -> [InboxMail] {
        try await send("GET", "/api/mail/inbox")
    }

    func assignMail(id: String, tripId: String) async throws -> MailAssignResult {
        try await send("POST", "/api/mail/inbox/\(Self.pathID(id))/assign", body: MailLogic.assignBody(tripId: tripId))
    }

    func newTripFromMail(id: String) async throws -> MailAssignResult {
        try await send("POST", "/api/mail/inbox/\(Self.pathID(id))/new-trip", body: MailLogic.newTripBody)
    }

    func deleteMail(id: String) async throws {
        let _: EmptyResponse = try await send("DELETE", "/api/mail/inbox/\(Self.pathID(id))")
    }

    func mailInfo() async throws -> MailInfo {
        try await send("GET", "/api/mail/info")
    }

    func mailConfig() async throws -> MailConfig {
        try await send("GET", "/api/mail/config")
    }

    func putMailConfig(_ body: JSONValue) async throws -> MailConfig {
        try await send("PUT", "/api/mail/config", body: body)
    }

    func pollMail() async throws -> MailConfig {
        try await send("POST", "/api/mail/poll", body: EmptyBody())
    }
}

// MARK: - Posteingang (Reiseliste)

/// Wann der Posteingang neu geladen wird (Auftrag 1.3.1). Geladen wird in `TripListView`, nie an einem Abschnitt, der leer sein kann:
/// Ein leerer Abschnitt in einer `List` wird nicht aufgebaut, sein `.task` liefe dann nie.
nonisolated enum InboxReload {
    enum Trigger: Equatable {
        /// Liste erscheint zum ersten Mal (mit den Reisen).
        case firstAppear
        /// Herunterziehen oder ⌘R.
        case pullToRefresh
        /// Mitteilung mit `url` "/" (`openListRequest`).
        case notificationList
        /// App kommt wieder in den Vordergrund.
        case foreground
        /// Zuordnen, Neue Reise oder Löschen.
        case afterAction
        /// Zurück aus einer Reise in die Liste.
        case backToList
        /// Reise geöffnet, ohne Aktion im Posteingang.
        case tripOpened
    }

    static func reloads(_ t: Trigger) -> Bool {
        switch t {
        case .firstAppear, .pullToRefresh, .notificationList, .foreground, .afterAction, .backToList: true
        case .tripOpened: false
        }
    }
}

/// Zeigt den Posteingang nur an; laden tut `TripListView` (siehe `InboxReload`). Leer: nichts.
struct MailInboxSection: View {
    @Environment(AppSession.self) private var session
    let mails: [InboxMail]
    let trips: [TripSummary]
    /// Nach Zuordnen/Neue Reise/Löschen: Posteingang neu laden.
    let onChanged: () async -> Void
    /// Zugeordnet oder neue Reise: Reise öffnen (mit Dokument für den Prüfdialog).
    let onOpen: (_ tripId: String, _ reviewDocumentId: String?) async -> Void

    @State private var choice: [String: String] = [:]
    @State private var busy: String?
    @State private var errorText: String?
    @State private var toDelete: InboxMail?

    var body: some View {
        Group {
            if !mails.isEmpty {
                Section {
                    Text(MailLogic.inboxNote).font(.footnote).foregroundStyle(.secondary)
                    ForEach(mails) { m in row(m) }
                    if let errorText { Text(errorText).foregroundStyle(.red) }
                } header: {
                    Text("📥 Posteingang (\(mails.count))")
                }
            }
        }
        .confirmationDialog("„\(toDelete?.subject ?? "")“ löschen?", isPresented: Binding(get: { toDelete != nil }, set: { if !$0 { toDelete = nil } }),
                            titleVisibility: .visible) {
            Button("Löschen", role: .destructive) {
                if let m = toDelete { Task { await act(m) { try await $0.deleteMail(id: m.id); return nil } } }
            }
        }
    }

    @ViewBuilder
    private func row(_ m: InboxMail) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(MailLogic.title(m)).bold()
                Spacer()
                Text(MailLogic.when(m.receivedAt)).font(.caption).foregroundStyle(.secondary)
            }
            Text(MailLogic.statusText(m)).font(.footnote).foregroundStyle(MailLogic.isError(m) ? Color.red : Color.secondary)
            let detail = MailLogic.detailLine(m)
            if !detail.isEmpty { Text(detail).font(.caption).foregroundStyle(.secondary) }
            if MailLogic.hasActions(m) {
                let options = MailLogic.options(m, trips: trips)
                let selected = Binding(get: { choice[m.id] ?? MailLogic.preselected(m) }, set: { choice[m.id] = $0 })
                if !options.isEmpty {
                    HStack {
                        Picker("Reise", selection: selected) {
                            Text("Reise wählen …").tag("")
                            ForEach(options, id: \.id) { t in Text(t.title).tag(t.id) }
                        }
                        .labelsHidden()
                        .pickerStyle(.menu)
                        Spacer()
                        Button("Zuordnen") {
                            let tripId = selected.wrappedValue
                            Task { await act(m) { try await $0.assignMail(id: m.id, tripId: tripId) } }
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(selected.wrappedValue.isEmpty || busy == m.id)
                    }
                }
                HStack {
                    Button(MailLogic.newTripLabel(m)) { Task { await act(m) { try await $0.newTripFromMail(id: m.id) } } }
                        .buttonStyle(.bordered)
                    Spacer()
                    Button("Löschen", role: .destructive) { toDelete = m }
                        .buttonStyle(.bordered)
                }
                .disabled(busy == m.id)
            }
        }
        .padding(.vertical, 2)
    }

    private func act(_ m: InboxMail, _ work: @escaping (APIClient) async throws -> MailAssignResult?) async {
        busy = m.id
        errorText = nil
        defer { busy = nil }
        do {
            let r = try await session.call { try await work($0) }
            await onChanged()
            if let r { await onOpen(r.tripId, MailLogic.reviewDocument(m, r)) }
        } catch {
            errorText = SaveError.text(error)
        }
    }
}

// MARK: - Eigene Adressen (Einstellungen → Konto)

/// Zeigt nur an; geladen wird in `AccountSettingsView` über `load` (1.3.1: ein anfangs leerer Abschnitt in einer `Form` wird nicht
/// aufgebaut, sein `.task` liefe nie).
struct MailAddressesSection: View {
    @Environment(AppSession.self) private var session
    let info: MailInfo?
    @Binding var addresses: [String]
    @State private var input = ""
    @State private var notice: (ok: Bool, text: String)?
    @State private var busy = false
    @State private var copied = false

    var body: some View {
        Group {
            if info?.enabled == true {
                Section {
                    Text(MailLogic.forwardNote(info?.address)).font(.footnote).foregroundStyle(.secondary)
                    if let a = info?.address, !a.isEmpty {
                        Button {
                            UIPasteboard.general.string = a
                            copied = true
                        } label: {
                            LabeledContent("Weiterleiten an", value: copied ? "kopiert" : a)
                        }
                    }
                    ForEach(addresses, id: \.self) { a in Text(a) }
                        .onDelete { addresses.remove(atOffsets: $0) }
                    if addresses.count < MailLogic.maxAddresses {
                        HStack {
                            TextField("name@example.com", text: $input)
                                .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                            Button("Hinzufügen") {
                                addresses = MailLogic.add(input, to: addresses)
                                input = ""
                            }
                            .disabled(input.trimmingCharacters(in: .whitespaces).isEmpty)
                        }
                    }
                    Button(busy ? "Speichert …" : "Adressen speichern") { Task { await save() } }.disabled(busy)
                    if let notice { Text(notice.text).foregroundStyle(notice.ok ? Color.green : Color.red) }
                } header: {
                    Text("Buchungsmails weiterleiten")
                } footer: {
                    Text("Zum Entfernen nach links wischen.")
                }
            }
        }
    }

    /// Postfach-Info und eigene Adressen; offline oder Fehler: nil (Bereich ausgeblendet).
    static func load(_ session: AppSession) async -> (info: MailInfo?, addresses: [String]) {
        let info = try? await session.call { try await $0.mailInfo() }
        guard info?.enabled == true, let s = try? await session.call({ try await $0.settings() }) else { return (info, []) }
        return (info, s.mailAddresses ?? [])
    }

    private func save() async {
        // Noch nicht hinzugefügte Eingabe mitnehmen.
        if !input.trimmingCharacters(in: .whitespaces).isEmpty {
            addresses = MailLogic.add(input, to: addresses)
            input = ""
        }
        busy = true
        notice = nil
        defer { busy = false }
        do {
            let s = try await session.call { try await $0.patchSettings(MailLogic.addressesBody(addresses)) }
            addresses = s.mailAddresses ?? addresses
            notice = (true, "Gespeichert.")
        } catch {
            notice = (false, SaveError.text(error))
        }
    }
}

// MARK: - Postfach für Buchungen (nur Admin)

struct MailSettingsView: View {
    @Environment(AppSession.self) private var session
    @State private var config: MailConfig?
    @State private var form = MailLogic.Form()
    @State private var busy = false
    @State private var notice: (ok: Bool, text: String)?
    @State private var confirmRemove = false

    var body: some View {
        Form {
            Section {
                Text(MailLogic.explanation).font(.subheadline).foregroundStyle(.secondary)
            }
            if let c = config {
                Section {
                    Text(MailLogic.stateLine(c))
                    if let e = c.status?.lastError, !e.isEmpty {
                        Text("Letzter Abruf fehlgeschlagen: \(e)").foregroundStyle(.red)
                    }
                    if c.enabled == true {
                        Button(busy ? "Ruft ab …" : "Jetzt abrufen") { Task { await run("Abgerufen.") { try await $0.pollMail() } } }
                            .disabled(busy)
                    }
                }
                if c.fromEnv != true {
                    Section {
                        TextField("IMAP-Server, z. B. imap.gmx.net", text: $form.host)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                        TextField("Port", text: $form.port).keyboardType(.numberPad)
                        Toggle("Verschlüsselt (SSL/TLS)", isOn: $form.secure)
                        TextField("Benutzername", text: $form.user)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                        SecureField(c.hasPassword == true ? "Neues Passwort (leer = bisheriges)" : "Passwort", text: $form.password)
                            .textContentType(.oneTimeCode)
                        TextField("Ordner", text: $form.folder)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                        TextField("Adresse zum Weiterleiten (falls anders)", text: $form.address)
                            .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                        Button(busy ? "Prüft …" : "Prüfen und speichern") {
                            let body = JSONValue.object(MailLogic.configBody(form))
                            Task { await run("Verbindung geprüft und gespeichert.") { try await $0.putMailConfig(body) } }
                        }
                        .disabled(busy || !MailLogic.canSave(form, hasPassword: c.hasPassword == true))
                        if c.enabled == true {
                            Button("Entfernen", role: .destructive) { confirmRemove = true }.disabled(busy)
                        }
                    } footer: {
                        Text(MailLogic.tip)
                    }
                }
            } else if notice == nil {
                Section { ProgressView() }
            }
            if let notice { Section { Text(notice.text).foregroundStyle(notice.ok ? Color.green : Color.red) } }
        }
        .navigationTitle("Postfach für Buchungen")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            do {
                let c = try await session.call { try await $0.mailConfig() }
                config = c
                form = MailLogic.Form(c)
            } catch {
                notice = (false, SaveError.text(error))
            }
        }
        .confirmationDialog("Postfach-Einstellungen entfernen?", isPresented: $confirmRemove, titleVisibility: .visible) {
            Button("Entfernen", role: .destructive) { Task { await run("Entfernt.") { try await $0.putMailConfig(.null) } } }
        }
    }

    private func run(_ done: String, _ work: @escaping (APIClient) async throws -> MailConfig) async {
        busy = true
        notice = nil
        defer { busy = false }
        do {
            let c = try await session.call { try await work($0) }
            config = c
            form = MailLogic.Form(c)
            notice = (true, done)
        } catch {
            notice = (false, SaveError.text(error))
        }
    }
}

// ENDE Mail.swift
