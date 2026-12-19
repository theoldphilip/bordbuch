//
//  CostsExtras.swift
//  Reisebuch
//
//  1.6.0 (Server 1.6.0): im Reiter Kosten „Ausgabe per Foto“ (Kassenbeleg, die KI schlägt eine Ausgabe vor) und „Alles zusammen“
//  (ungefähre Summe in der eigenen Währung mit EZB-Kursen, wie CostsTab.tsx). Reine Logik in ReceiptLogic und ConvertLogic.
//

import PhotosUI
import SwiftUI
import VisionKit

// MARK: - Logik

enum ReceiptLogic {
    /// Nur für Bearbeiter (nicht im Ansichtsmodus) und mit eingerichteter KI.
    static func shows(canEdit: Bool, aiEnabled: Bool?) -> Bool { canEdit && (aiEnabled ?? false) }

    static let note = "Kassenbeleg fotografieren oder scannen: Die KI liest Betrag, Währung, Datum und Geschäft. Du bekommst eine Mitteilung und prüfst den Vorschlag unter Dokumente, bevor er gespeichert wird."
    static let sent = "Beleg wird gelesen. Du bekommst eine Mitteilung, wenn der Vorschlag bereit ist."

    /// Dateiname des Belegs, z. B. „Beleg 19.12. 14-05.jpg“.
    static func filename(_ date: Date, ext: String) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "de_CH")
        f.dateFormat = "dd.MM. HH-mm"
        return "Beleg \(f.string(from: date)).\(ext)"
    }
}

enum ConvertLogic {
    /// Wie CostsTab.tsx: Währungen der Reise zuerst, dann die üblichen.
    static let common = ["CHF", "EUR", "USD", "GBP", "SEK", "NOK", "DKK", "PLN", "CZK", "HUF", "JPY", "CAD", "AUD"]

    static func options(_ costs: TripCosts) -> [String] {
        var seen = Set<String>()
        return (costs.currencies.map(\.currency) + common).filter { seen.insert($0).inserted }
    }

    /// Abschnitt nur bei mehreren Währungen oder wenn schon eine eigene Währung gewählt ist; nie bei älteren Servern.
    static func shows(_ costs: TripCosts, home: String?, serverKnows: Bool) -> Bool {
        serverKnows && (costs.currencies.count > 1 || home != nil)
    }

    static func total(_ c: ConvertedCosts) -> String { "ca. \(Fmt.money(c.total, c.currency))" }

    static func note(_ c: ConvertedCosts) -> String {
        var t = "Umgerechnet mit den Referenzkursen der EZB vom \(Fmt.local(c.rateDate)). Der Kurs der Bank oder Karte weicht ab."
        if !c.missing.isEmpty { t += " Ohne Kurs und nicht enthalten: \(c.missing.joined(separator: ", "))." }
        return t
    }

    /// Text ohne Umrechnung: Fehler des Servers, schon alles in der Währung, oder Aufforderung zu wählen.
    static func emptyText(_ costs: TripCosts, home: String?) -> String {
        if let home { return costs.convertError ?? "Alle Beträge sind schon in \(home)." }
        return "Mehrere Währungen: Wähle eine Währung, dann zeigt die App die ungefähre Summe."
    }

    static func body(_ currency: String?) -> APIClient.JSONBody {
        ["homeCurrency": currency.map { .string($0) } ?? .null]
    }
}

// MARK: - Ansichten

/// „🧾 Ausgabe per Foto“: Foto oder Scan, Upload mit ?receipt=1 im Hintergrund.
struct ReceiptSection: View {
    @Environment(AppSession.self) private var session
    let tripId: String

    @State private var showPhotos = false
    @State private var photo: PhotosPickerItem?
    @State private var showScanner = false
    @State private var busy = false
    @State private var message: String?
    @State private var errorText: String?

    var body: some View {
        Section {
            Menu {
                if VNDocumentCameraViewController.isSupported {
                    Button("Beleg scannen", systemImage: "doc.viewfinder") { showScanner = true }
                }
                Button("Aus Fotos", systemImage: "photo") { showPhotos = true }
            } label: {
                Label(busy ? "Beleg wird gesendet …" : "🧾 Ausgabe per Foto", systemImage: "camera")
            }
            .disabled(busy)
            if let message { Text(message).font(.footnote).foregroundStyle(.secondary) }
            if let errorText { Text(errorText).font(.footnote).foregroundStyle(.red) }
        } footer: {
            Text(ReceiptLogic.note)
        }
        .photosPicker(isPresented: $showPhotos, selection: $photo, matching: .images)
        .onChange(of: photo) { _, item in
            guard let item else { return }
            photo = nil
            Task { await sendPhoto(item) }
        }
        .fullScreenCover(isPresented: $showScanner) {
            DocumentScanner { url in
                showScanner = false
                if let url { Task { await send(url, filename: ReceiptLogic.filename(Date(), ext: "pdf")) } }
            }
            .ignoresSafeArea()
        }
    }

    /// Fotos als JPEG (HEIC kann der Server nicht lesen).
    private func sendPhoto(_ item: PhotosPickerItem) async {
        guard let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data),
              let jpeg = image.jpegData(compressionQuality: 0.85) else {
            errorText = "Das Foto ließ sich nicht lesen."
            return
        }
        let name = ReceiptLogic.filename(Date(), ext: "jpg")
        let url = DocumentUploader.tempURL(name)
        guard (try? jpeg.write(to: url)) != nil else { return }
        await send(url, filename: name)
    }

    private func send(_ url: URL, filename: String) async {
        busy = true
        errorText = nil
        message = nil
        defer {
            busy = false
            try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
        }
        do {
            let outcome = try await session.call { try await $0.uploadDocument(tripId: tripId, file: url, filename: filename, receipt: true) }
            message = outcome == .background ? ReceiptLogic.sent : Upload.message(outcome)
        } catch {
            errorText = SaveError.text(error)
        }
    }
}

/// „Alles zusammen“: eigene Währung wählen (persönliche Einstellung), ungefähre Summe vom Server.
struct HomeCurrencySection: View {
    @Environment(AppSession.self) private var session
    let costs: TripCosts
    let onChanged: () async -> Void

    @State private var home: String?
    @State private var loaded = false
    @State private var serverKnows = false

    var body: some View {
        Group {
            if loaded && ConvertLogic.shows(costs, home: home, serverKnows: serverKnows) {
                Section {
                    Picker("Umrechnen in", selection: Binding(get: { home ?? "" }, set: { v in Task { await choose(v.isEmpty ? nil : v) } })) {
                        Text("nicht umrechnen").tag("")
                        ForEach(ConvertLogic.options(costs), id: \.self) { Text($0).tag($0) }
                    }
                    if let c = costs.converted {
                        HStack {
                            Text("Alles zusammen").font(.headline)
                            Spacer()
                            Text(ConvertLogic.total(c)).font(.title3.bold()).monospacedDigit()
                        }
                        HStack {
                            Text("bezahlt \(Text("ca. " + Fmt.money(c.paid, c.currency)).bold())")
                            Spacer()
                            Text("offen \(Text("ca. " + Fmt.money(c.open, c.currency)).bold())")
                                .foregroundStyle(c.open > 0 ? Color.orange : Color.primary)
                        }
                        .font(.subheadline)
                    }
                } footer: {
                    Text(costs.converted.map { ConvertLogic.note($0) } ?? ConvertLogic.emptyText(costs, home: home))
                }
            }
        }
        .task {
            guard !loaded, let s = try? await session.call({ try await $0.settings() }) else { return }
            home = s.homeCurrency
            // Server ab 1.6.0: `/ai/status` meldet `entryCheck` (auch ohne KI), oder es gibt schon eine Umrechnung; älter: weglassen.
            serverKnows = session.aiStatus?.entryCheck != nil || costs.converted != nil || s.homeCurrency != nil
            loaded = true
        }
    }

    private func choose(_ currency: String?) async {
        home = currency
        _ = try? await session.call { try await $0.patchSettings(ConvertLogic.body(currency)) }
        await onChanged()
    }
}

// ENDE CostsExtras.swift
