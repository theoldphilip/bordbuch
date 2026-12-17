//
//  iPad.swift
//  Reisebuch
//
//  Auftrag 1.3.0: eigene iPad-Version. Reine Logik (`LayoutLogic`: zweispaltig ja/nein, Vorwahl der Reise, lesbare Breite, Reiter per
//  Tastenkürzel, Anrufen oder Kopieren, Ziel von Drag & Drop) und kleine Bausteine (lesbare Breite, Telefon-Link, Dateien aus Drag & Drop
//  laden und hochladen). Getestet in iPadTests.
//

import SwiftUI
import UIKit
import UniformTypeIdentifiers

// MARK: - Logik

enum LayoutLogic {
    /// Höchstbreite von Ablauf und Formularen in der rechten Spalte.
    static let readableWidth: CGFloat = 700
    /// Rand bei schmaler rechter Spalte (wie die Liste ohne Begrenzung).
    static let minimumMargin: CGFloat = 20

    /// Zweispaltig (NavigationSplitView) nur bei großer Breite; iPhone und schmales Split-View-Fenster wie bisher.
    static func split(_ sizeClass: UserInterfaceSizeClass?) -> Bool {
        sizeClass == .regular
    }

    /// Vorwahl beim Start: laufende Reise, sonst die nächste kommende, sonst keine. Archivierte zählen nicht.
    static func preselect(_ trips: [TripSummary], today: String) -> String? {
        let active = trips.filter { !TripArchive.isArchived($0) }
        func start(_ t: TripSummary) -> String? { (t.effectiveStartDate ?? t.startDate).map { String($0.prefix(10)) } }
        func end(_ t: TripSummary) -> String? { (t.effectiveEndDate ?? t.endDate ?? t.effectiveStartDate ?? t.startDate).map { String($0.prefix(10)) } }
        let running = active.filter { t in
            guard let s = start(t), let e = end(t) else { return false }
            return s <= today && today <= e
        }.sorted { (start($0) ?? "") < (start($1) ?? "") }
        if let r = running.first { return r.id }
        let coming = active.filter { t in start(t).map { $0 > today } ?? false }.sorted { (start($0) ?? "") < (start($1) ?? "") }
        return coming.first?.id
    }

    /// Seitenrand, damit der Inhalt höchstens `readableWidth` breit ist und mittig steht.
    static func margin(width: CGFloat) -> CGFloat {
        max(minimumMargin, (width - readableWidth) / 2)
    }

    /// ⌘1 … ⌘5: Reiter an dieser Stelle der sichtbaren Reiter, sonst nichts.
    static func tab(shortcut n: Int, tabs: [TripTab]) -> TripTab? {
        guard n >= 1, n <= tabs.count else { return nil }
        return tabs[n - 1]
    }
}

/// Anrufen geht nur mit Telefon; auf dem iPad ohne Telefon wird die Nummer kopiert.
enum CallLogic {
    enum Mode: Equatable { case call, copy }

    static func mode(canOpen: Bool) -> Mode { canOpen ? .call : .copy }

    static func copiedText(_ number: String) -> String { "\(number) kopiert" }
}

/// Wohin Dateien gehen, die auf die App gezogen werden.
enum DropTarget: Equatable {
    /// Reiseliste: wie „Automatisch zuordnen“ (POST /mail/inbox?background=1).
    case inbox
    /// Geöffnete Reise: Upload in diese Reise (?background=1).
    case trip(String)

    static func of(openTripId: String?) -> DropTarget {
        openTripId.map { .trip($0) } ?? .inbox
    }
}

enum DeviceInfo {
    static var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    /// Sperrbildschirm anbieten: auf dem iPad nur, wenn Live-Aktivitäten erlaubt sind; auf dem iPhone wie bisher (mit Hinweis).
    static func offersLiveActivity(enabled: Bool, isPad: Bool) -> Bool {
        enabled || !isPad
    }

    /// „iPad“ oder „iPhone“ für Texte wie „auf diesem iPhone“.
    static func deviceName(isPad: Bool) -> String { isPad ? "iPad" : "iPhone" }

    static func losgehHeader(isPad: Bool) -> String { "Losgehen (auf diesem \(deviceName(isPad: isPad)))" }
    static func amOrtHeader(isPad: Bool) -> String { "Am Ort (auf diesem \(deviceName(isPad: isPad)))" }
    static func clearDocsQuestion(isPad: Bool) -> String {
        "Alle Offline-Dokumente auf diesem \(deviceName(isPad: isPad)) löschen? Auf dem Server bleiben sie."
    }

    /// Zusatz in den Einstellungen zu Ort-Erinnerungen auf dem iPad.
    static let padLocationNote = "Auf dem iPad ohne Mobilfunk ungenauer."
}

// MARK: - Lesbare Breite

private struct ReadableWidth: ViewModifier {
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var width: CGFloat = 0

    func body(content: Content) -> some View {
        if LayoutLogic.split(sizeClass) {
            content
                .contentMargins(.horizontal, LayoutLogic.margin(width: width), for: .scrollContent)
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        } else {
            content
        }
    }
}

extension View {
    /// Bei großer Breite höchstens etwa 700 pt breit, mittig.
    func readableWidth() -> some View { modifier(ReadableWidth()) }
}

// MARK: - Telefon

/// Telefonnummer: auf Geräten mit Telefon ein Anruf-Link, sonst Knopf zum Kopieren mit kurzer Bestätigung.
struct PhoneLink<Label: View>: View {
    let number: String
    let url: URL
    @ViewBuilder let label: () -> Label
    @State private var copied = false

    var body: some View {
        switch CallLogic.mode(canOpen: UIApplication.shared.canOpenURL(url)) {
        case .call:
            Link(destination: url) { label() }
        case .copy:
            Button {
                UIPasteboard.general.string = number
                copied = true
                Task {
                    try? await Task.sleep(for: .seconds(1.5))
                    copied = false
                }
            } label: {
                if copied {
                    SwiftUI.Label(CallLogic.copiedText(number), systemImage: "doc.on.doc")
                } else {
                    label()
                }
            }
            .accessibilityHint("Kopiert die Nummer")
        }
    }
}

// MARK: - Drag & Drop

/// Lädt gezogene PDFs, Bilder und Dateien als temporäre Dateien und lädt sie hoch (wie die Teilen-Erweiterung).
enum DropUpload {
    static let types: [UTType] = [.pdf, .image, .fileURL]

    /// Ergebnistext oder Fehlermeldung für die kurze Meldung.
    static func run(_ providers: [NSItemProvider], target: DropTarget, session: AppSession) async -> String {
        if let error = InboxUpload.limitError(fileCount: providers.count) { return error }
        var files: [(url: URL, filename: String)] = []
        for p in providers {
            if let f = await load(p) { files.append(f) }
        }
        defer { for f in files { try? FileManager.default.removeItem(at: f.url) } }
        guard !files.isEmpty else { return "Nichts Passendes zum Hochladen gefunden." }
        if let big = files.first(where: { Upload.fileSize($0.url) > Upload.maxBytes }) {
            return "„\(big.filename)“ ist größer als 25 MB."
        }
        do {
            switch target {
            case .inbox:
                _ = try await session.call { try await $0.uploadInbox(files: files, text: nil) }
            case let .trip(tripId):
                for f in files {
                    _ = try await session.call { try await $0.uploadDocument(tripId: tripId, file: f.url, filename: f.filename) }
                }
            }
            return InboxUpload.doneText
        } catch {
            return SaveError.text(error)
        }
    }

    nonisolated private static func tempURL(_ name: String) -> URL {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent(Upload.safeFilename(name))
    }

    private static func load(_ provider: NSItemProvider) async -> (url: URL, filename: String)? {
        if provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) {
            return await copy(provider, type: .pdf)
        }
        if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
            guard let f = await copy(provider, type: .image) else { return nil }
            if ["jpg", "jpeg", "png"].contains(f.url.pathExtension.lowercased()) { return f }
            // HEIC und andere Formate als JPEG (der Server liest nur JPEG/PNG).
            defer { try? FileManager.default.removeItem(at: f.url) }
            guard let image = UIImage(contentsOfFile: f.url.path), let jpeg = image.jpegData(compressionQuality: 0.85) else { return nil }
            let name = ((f.filename as NSString).deletingPathExtension) + ".jpg"
            let target = tempURL(name)
            guard (try? jpeg.write(to: target)) != nil else { return nil }
            return (target, target.lastPathComponent)
        }
        return await copy(provider, type: .data)
    }

    /// Datei kopieren (die übergebene URL gilt nur im Rückruf).
    private static func copy(_ provider: NSItemProvider, type: UTType) async -> (url: URL, filename: String)? {
        let suggested = provider.suggestedName
        return await withCheckedContinuation { (c: CheckedContinuation<(url: URL, filename: String)?, Never>) in
            _ = provider.loadFileRepresentation(for: type, openInPlace: false) { url, _, _ in
                guard let url else { c.resume(returning: nil); return }
                var name = url.lastPathComponent
                if let suggested, !suggested.isEmpty {
                    name = (suggested as NSString).pathExtension.isEmpty && !url.pathExtension.isEmpty
                        ? "\(suggested).\(url.pathExtension)" : suggested
                }
                let target = tempURL(name)
                do {
                    try FileManager.default.copyItem(at: url, to: target)
                    c.resume(returning: (target, target.lastPathComponent))
                } catch {
                    c.resume(returning: nil)
                }
            }
        }
    }
}

/// Nimmt gezogene Dateien an und zeigt das Ergebnis kurz als Meldung.
private struct DropReceiver: ViewModifier {
    @Environment(AppSession.self) private var session
    let target: DropTarget
    @State private var message: String?
    @State private var targeted = false

    func body(content: Content) -> some View {
        content
            .onDrop(of: DropUpload.types, isTargeted: $targeted) { providers in
                Task { message = await DropUpload.run(providers, target: target, session: session) }
                return true
            }
            .overlay {
                if targeted {
                    RoundedRectangle(cornerRadius: 12).stroke(Color.accentColor, lineWidth: 3).padding(4).allowsHitTesting(false)
                }
            }
            .alert(message ?? "", isPresented: Binding(get: { message != nil }, set: { if !$0 { message = nil } })) {
                Button("OK", role: .cancel) {}
            }
    }
}

extension View {
    /// PDFs und Bilder aus Dateien oder Mail hierher ziehen.
    func acceptsDrops(_ target: DropTarget) -> some View { modifier(DropReceiver(target: target)) }
}

// ENDE iPad.swift
