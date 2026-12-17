//
//  TripExtrasViews.swift
//  Reisebuch
//
//  Ansichten zu Auftrag 0.13.0 (wie TripExtras.tsx/Overview.tsx): Bereit-Kasten, Kosten-Interview, Als Vorlage, Rückblick als PDF,
//  Statistik, Notfall (offline aus dem Zwischenspeicher), Suche und „Zu Wallet hinzufügen“. Logik in TripExtras.swift.
//

import PassKit
import SwiftUI
import WebKit

// MARK: - Bereit für die Reise?

struct ReadinessSection: View {
    @Environment(AppSession.self) private var session
    let tripId: String
    /// Ändert sich mit der Reise; dann neu laden.
    let version: String
    let attachments: [Attachment]
    let onGo: (String?) -> Void

    @State private var readiness: Readiness?
    @State private var open = false

    var body: some View {
        Group {
            if let r = readiness, ReadinessLogic.shows(r), let days = r.daysLeft {
                let points = ReadinessLogic.points(r, docsMissing: session.offlineDocs.missing(attachments))
                Section {
                    DisclosureGroup(isExpanded: $open) {
                        ForEach(points, id: \.code) { p in
                            Button {
                                onGo(p.target)
                            } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(ReadinessLogic.title(p)).bold()
                                        .foregroundStyle(p.level == "error" ? Color.red : p.level == "warning" ? Color.orange : Color.primary)
                                    if let t = p.text, !t.isEmpty { Text(t).font(.caption).foregroundStyle(.secondary) }
                                }
                            }
                        }
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(ReadinessLogic.icon(points)) Bereit für die Reise?").font(.headline)
                            Text("Abreise \(ReadinessLogic.when(days)) · \(ReadinessLogic.summary(points))")
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .task(id: version) {
            readiness = try? await session.call { try await $0.readiness(tripId: tripId) }
        }
    }
}

// MARK: - Kosten-Interview

struct CostInterviewView: View {
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    let tripId: String
    /// Einträge mit allen `details` (für „In anderem Preis enthalten“ und „Keine Kosten“).
    let items: [String: Item]
    let onSaved: () async -> Void

    @State private var questions: [CostQuestion]?
    @State private var n = 0
    @State private var cost = ""
    @State private var currency = ""
    @State private var status = ""
    @State private var paid = ""
    @State private var due: String?
    @State private var error: String?
    @State private var busy = false
    @State private var saved = 0

    private var question: CostQuestion? {
        guard let questions, n < questions.count else { return nil }
        return questions[n]
    }

    var body: some View {
        NavigationStack {
            Form {
                FormErrorSection(error: error)
                if let questions {
                    if let q = question {
                        questionView(q, total: questions.count)
                    } else {
                        Section { Text(InterviewLogic.done(saved: saved, total: questions.count)) }
                    }
                } else if error == nil {
                    Section { ProgressView() }
                }
            }
            .navigationTitle("Kosten-Interview")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(question == nil && questions != nil ? "Fertig" : "Schließen") { close() } }
            }
            .task {
                do {
                    questions = try await session.call { try await $0.costInterview(tripId: tripId) }.questions
                    reset()
                } catch {
                    self.error = SaveError.text(error)
                }
            }
            .interactiveDismissDisabled(busy)
        }
    }

    @ViewBuilder
    private func questionView(_ q: CostQuestion, total: Int) -> some View {
        let f = InterviewLogic.fields(q, status: status)
        Section {
            Text("Frage \(n + 1) von \(total)").font(.caption).foregroundStyle(.secondary)
            Text("\(InterviewLogic.kindLabels[q.type] ?? q.type): \(q.title)").font(.headline)
            let sub = InterviewLogic.subtitle(q)
            if !sub.isEmpty { Text(sub).font(.subheadline).foregroundStyle(.secondary) }
        }
        if f.cost {
            Section("Was hat das gekostet?") {
                TextField("z. B. 189,50", text: $cost).keyboardType(.decimalPad)
            }
        }
        if f.currency {
            Section("Währung") {
                HStack {
                    ForEach(InterviewLogic.currencies(questions ?? []), id: \.self) { c in
                        Button(c) { currency = c }
                            .buttonStyle(.bordered).tint(currency == c ? .accentColor : .secondary)
                    }
                    TextField("andere", text: $currency).textInputAutocapitalization(.characters).frame(maxWidth: 80)
                }
            }
        }
        if f.status {
            Section("Schon bezahlt?") {
                Picker("Status", selection: $status) {
                    ForEach(InterviewLogic.statuses, id: \.id) { s in Text(s.label).tag(s.id) }
                }
                .pickerStyle(.segmented)
                if f.paid { TextField("Bereits gezahlt", text: $paid).keyboardType(.decimalPad) }
                if f.due { OptionalDateField(label: "Fällig am (optional)", date: $due) }
            }
        }
        Section {
            Button(busy ? "Speichert …" : "Speichern und weiter") { Task { await answer(q) } }.bold().disabled(busy)
            if f.included { Button("In anderem Preis enthalten") { Task { await included(q) } }.disabled(busy) }
            if InterviewLogic.showsNone(q) { Button("Keine Kosten / nicht stattgefunden") { Task { await none(q) } }.disabled(busy) }
            Button("Überspringen") { next() }.disabled(busy)
        }
    }

    private func reset() {
        let c = question?.current
        cost = MoneyInput.text(c?.cost)
        currency = c?.currency ?? ""
        status = c?.paymentStatus ?? ""
        paid = MoneyInput.text(c?.paidAmount)
        due = c?.dueDate
        error = nil
    }

    private func next() {
        n += 1
        reset()
    }

    private func save(_ q: CostQuestion, _ body: [String: JSONValue]) async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            if q.target == "cruise" {
                try await session.call { try await $0.patchCruise(cruiseId: q.id, body) }
            } else {
                _ = try await session.call { try await $0.patchItem(itemId: q.id, body) }
            }
            saved += 1
            next()
        } catch {
            self.error = SaveError.text(error)
        }
    }

    private func answer(_ q: CostQuestion) async {
        let r = InterviewLogic.body(cost: cost, currency: currency, status: status, paid: paid, due: due)
        guard let body = r.body else { error = r.error; return }
        await save(q, body)
    }

    private func included(_ q: CostQuestion) async {
        await save(q, InterviewLogic.includedBody(details: items[q.id]?.details?.raw ?? [:]))
    }

    private func none(_ q: CostQuestion) async {
        await save(q, InterviewLogic.noneBody(q, details: items[q.id]?.details?.raw ?? [:],
                                              lastCurrency: InterviewLogic.lastCurrency(questions ?? [])))
    }

    private func close() {
        Task {
            if saved > 0 { await onSaved() }
            dismiss()
        }
    }
}

// MARK: - Als Vorlage

struct CopyTripView: View {
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    let tripId: String
    let onCreated: (String) -> Void

    @State private var title: String
    @State private var start: String?
    @State private var packing = true
    @State private var error: String?
    @State private var busy = false

    init(tripId: String, title: String, onCreated: @escaping (String) -> Void) {
        self.tripId = tripId
        self.onCreated = onCreated
        _title = State(initialValue: CopyLogic.defaultTitle(title))
    }

    var body: some View {
        NavigationStack {
            Form {
                FormErrorSection(error: error)
                Section {
                    TextField("Name", text: $title)
                    OptionalDateField(label: "Erster Tag der neuen Reise", date: $start)
                    Toggle("Packliste übernehmen (ohne Haken)", isOn: $packing)
                } footer: {
                    Text(CopyLogic.note)
                }
            }
            .navigationTitle("Als Vorlage")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Abbrechen") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else { Button("Anlegen") { Task { await copy() } } }
                }
            }
            .interactiveDismissDisabled(busy)
        }
    }

    private func copy() async {
        guard let start else { error = "Bitte das neue Startdatum wählen."; return }
        guard !title.trimmingCharacters(in: .whitespaces).isEmpty else { error = "Bitte einen Namen eingeben."; return }
        busy = true
        defer { busy = false }
        do {
            let r = try await session.call { try await $0.copyTrip(tripId: tripId, CopyLogic.body(title: title, startDate: start, packing: packing)) }
            _ = try? await session.fetchTrips()
            dismiss()
            onCreated(r.tripId)
        } catch {
            self.error = SaveError.text(error)
        }
    }
}

// MARK: - Rückblick als PDF

/// Lädt die HTML-Seite des Servers in eine unsichtbare WKWebView und erzeugt daraus ein PDF.
@MainActor
final class ReportPDF: NSObject, WKNavigationDelegate {
    private var webView: WKWebView?
    private var continuation: CheckedContinuation<Void, Error>?

    static func fileName(_ title: String) -> String {
        "Reisebuch-\(Upload.safeFilename(title)).pdf"
    }

    func make(html: Data, baseURL: URL?, title: String) async throws -> URL {
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 800, height: 1200))
        web.navigationDelegate = self
        webView = web
        defer { webView = nil }
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            continuation = c
            web.load(html, mimeType: "text/html", characterEncodingName: "utf-8", baseURL: baseURL ?? URL(string: "about:blank")!)
        }
        let config = WKPDFConfiguration()
        let data = try await web.pdf(configuration: config)
        let url = DocumentUploader.tempURL(Self.fileName(title))
        try data.write(to: url, options: .completeFileProtection)
        return url
    }

    nonisolated func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        Task { @MainActor in
            continuation?.resume()
            continuation = nil
        }
    }

    nonisolated func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        Task { @MainActor in
            continuation?.resume(throwing: error)
            continuation = nil
        }
    }

    nonisolated func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        Task { @MainActor in
            continuation?.resume(throwing: error)
            continuation = nil
        }
    }
}

/// iOS-Teilen-Menü (Sichern in Dateien, Drucken, Senden).
struct ActivitySheet: UIViewControllerRepresentable {
    let items: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }

    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}

struct SharedFile: Identifiable {
    let url: URL
    var id: String { url.path }
}

// MARK: - Notfall

struct EmergencyView: View {
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    let tripId: String

    @State private var emergency: Emergency?
    @State private var savedAt: Date?
    @State private var offline = false
    @State private var errorText: String?

    var body: some View {
        NavigationStack {
            List {
                if offline, let savedAt { OfflineBanner(savedAt: savedAt) }
                if let errorText { Section { Label(errorText, systemImage: "exclamationmark.triangle").foregroundStyle(.red) } }
                if let e = emergency {
                    content(e)
                } else if errorText == nil {
                    Section { ProgressView() }
                }
            }
            .navigationTitle("🆘 Notfall")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Fertig") { dismiss() } } }
            .refreshable { await load() }
            .task { await load() }
        }
    }

    @ViewBuilder
    private func content(_ e: Emergency) -> some View {
        if !e.ships.isEmpty {
            Section {
                ForEach(e.ships, id: \.self) { s in Text(EmergencyLogic.shipLine(s)).bold() }
            }
        }
        if e.sections.isEmpty {
            Section { Text(EmergencyLogic.empty).foregroundStyle(.secondary) }
        }
        ForEach(Array(e.sections.enumerated()), id: \.offset) { _, s in
            Section {
                ForEach(Array(s.infos.enumerated()), id: \.offset) { _, i in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(i.kind == "emergency" ? "🆘" : "☎️") \(i.label)")
                            Text(i.value).font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
                            if i.source == "ai" { Text("KI-Wissen, bitte prüfen").font(.caption).foregroundStyle(.orange) }
                        }
                        Spacer()
                        if let url = EmergencyLogic.tel(i.value) {
                            PhoneLink(number: i.value, url: url) { Label("Anrufen", systemImage: "phone.fill").labelStyle(.iconOnly) }
                                .buttonStyle(.borderedProminent)
                        }
                    }
                }
            } header: {
                Text(s.subtitle.map { "\(s.title) · \($0)" } ?? s.title)
            }
        }
        if !e.bookings.isEmpty {
            Section("Buchungsnummern") {
                ForEach(Array(e.bookings.enumerated()), id: \.offset) { _, b in
                    LabeledContent(b.title + (b.provider.map { " (\($0))" } ?? "")) {
                        Text(b.confirmation).bold().textSelection(.enabled)
                    }
                }
            }
        }
        Section {
            HStack {
                Text(EmergencyLogic.cardBlock)
                Spacer()
                if let url = EmergencyLogic.tel("116116") {
                    PhoneLink(number: "116 116", url: url) { Label("Anrufen", systemImage: "phone.fill").labelStyle(.iconOnly) }
                        .buttonStyle(.bordered)
                }
            }
        } footer: {
            Text("Auch offline lesbar: die App speichert diese Seite beim Vorladen.")
        }
    }

    private func load() async {
        if emergency == nil, let c = session.cachedEmergency(tripId: tripId) {
            emergency = c.value
            savedAt = c.savedAt
        }
        do {
            emergency = try await session.fetchEmergency(tripId: tripId)
            offline = false
            errorText = nil
        } catch {
            if let c = session.cachedEmergency(tripId: tripId) {
                emergency = c.value
                savedAt = c.savedAt
                offline = true
                errorText = nil
            } else {
                errorText = SaveError.text(error)
            }
        }
    }
}

// MARK: - Statistik

struct StatsSection: View {
    @Environment(AppSession.self) private var session
    @State private var open = false
    @State private var stats: TripStats?

    var body: some View {
        Section {
            DisclosureGroup("📊 Statistik", isExpanded: $open) {
                if let s = stats {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 80), spacing: 8)], spacing: 8) {
                        ForEach(StatsLogic.tiles(s), id: \.label) { t in
                            VStack(spacing: 2) {
                                Text("\(t.value)").font(.title3.bold())
                                Text(t.label).font(.caption2).foregroundStyle(.secondary).multilineTextAlignment(.center)
                            }
                            .frame(maxWidth: .infinity).padding(6)
                            .background(RoundedRectangle(cornerRadius: 8).fill(Color.secondary.opacity(0.1)))
                        }
                    }
                    if !s.countries.isEmpty { Text("Länder: \(s.countries.joined(separator: ", "))").font(.subheadline).foregroundStyle(.secondary) }
                    if let top = StatsLogic.topPorts(s) { Text(top).font(.subheadline).foregroundStyle(.secondary) }
                    ForEach(s.byYear, id: \.self) { y in Text(StatsLogic.year(y)).font(.subheadline) }
                    Text("Über alle deine Reisen, auch im Archiv. Kosten je Währung, nicht umgerechnet.").font(.caption).foregroundStyle(.secondary)
                } else {
                    ProgressView()
                }
            }
        }
        .onChange(of: open) { _, isOpen in
            if isOpen && stats == nil { Task { stats = try? await session.call { try await $0.stats() } } }
        }
    }
}

// MARK: - Suche

struct SearchResultsView: View {
    @Environment(AppSession.self) private var session
    let query: String
    let onOpen: (SearchHit) -> Void

    @State private var hits: [SearchHit]?
    @State private var offline = false

    var body: some View {
        Group {
            if !SearchLogic.minLength(query) {
                Section { Text("Ab 2 Zeichen: Buchungsnummer, Hotel, Hafen, Dokument …").foregroundStyle(.secondary) }
            } else if let hits {
                Section {
                    if hits.isEmpty { Text("Nichts gefunden.").foregroundStyle(.secondary) }
                    ForEach(hits, id: \.uid) { h in
                        Button { onOpen(h) } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(SearchLogic.line(h)).font(.caption).foregroundStyle(.secondary)
                                Text(h.title).bold().foregroundStyle(.primary)
                                if let s = h.snippet, !s.isEmpty, s != h.title { Text(s).font(.footnote).foregroundStyle(.secondary) }
                            }
                        }
                    }
                } footer: {
                    if offline { Text("Offline: Suche nur in den gespeicherten Reisen.") }
                }
            } else {
                Section { ProgressView() }
            }
        }
        .task(id: query) {
            guard SearchLogic.minLength(query) else { hits = nil; return }
            try? await Task.sleep(for: .milliseconds(300))
            if Task.isCancelled { return }
            do {
                hits = try await session.call { try await $0.search(query) }.hits
                offline = false
            } catch is CancellationError {
                return
            } catch {
                hits = SearchLogic.offline(query, in: session.offlineSearchData())
                offline = true
            }
        }
    }
}

extension AppSession {
    /// Gespeicherte Reisen für die Suche ohne Netz.
    func offlineSearchData() -> [OfflineTripData] {
        (cachedTrips()?.value ?? []).map { t in
            let packing = ResponseCache.load(ResponseCache.packingFile(t.id)).flatMap { try? APIClient.decode(PackingList.self, from: $0.data) }
            return OfflineTripData(trip: t, detail: cachedTripDetail(tripId: t.id), timeline: cachedTimeline(tripId: t.id)?.value, packing: packing)
        }
    }
}

// MARK: - Wallet

struct AddPassSheet: UIViewControllerRepresentable {
    let pass: PKPass

    func makeUIViewController(context: Context) -> UIViewController {
        PKAddPassesViewController(pass: pass) ?? UIViewController()
    }

    func updateUIViewController(_ uiViewController: UIViewController, context: Context) {}
}

struct PassItem: Identifiable {
    let pass: PKPass
    var id: String { pass.serialNumber }
}

enum WalletLoader {
    /// Aus der Offline-Kopie, sonst vom Server.
    static func pass(_ a: Attachment, session: AppSession) async throws -> PKPass {
        let data: Data
        if let url = OfflineDocStore.localURL(a.id), let d = try? Data(contentsOf: url) {
            data = d
        } else {
            data = try await session.call { try await $0.downloadAttachment(id: a.id) }
        }
        return try PKPass(data: data)
    }
}

// ENDE TripExtrasViews.swift
