//
//  Access.swift
//  Reisebuch
//
//  Neu in 1.9.0: Einstellungen „Angemeldet und Zugänge“ wie Access.tsx (GET/POST/DELETE /me/tokens, Server 1.8.0).
//  Der Schlüssel eines neuen Zugangs bleibt nur im Speicher dieser Ansicht.
//

import SwiftUI

nonisolated struct SignIn: Decodable, Identifiable, Equatable {
    let id: String
    let deviceName: String?
    let createdAt: String
    let lastUsedAt: String
    let current: Bool
}

nonisolated struct NewAccess: Decodable, Equatable {
    let deviceName: String?
    let token: String
}

enum AccessLogic {
    static func title(_ s: SignIn) -> String {
        let name = (s.deviceName ?? "").isEmpty ? "Ohne Namen" : s.deviceName!
        return s.current ? "\(name) · dieses Gerät" : name
    }

    static func validName(_ name: String) -> Bool {
        (1...60).contains(name.trimmingCharacters(in: .whitespacesAndNewlines).count)
    }
}

struct AccessSettingsView: View {
    @Environment(AppSession.self) private var session
    @State private var list: [SignIn]?
    @State private var name = ""
    @State private var made: NewAccess?
    @State private var toRemove: SignIn?
    @State private var busy = false
    @State private var copied = false
    @State private var errorText: String?

    var body: some View {
        Form {
            Section {
                if let list {
                    ForEach(list) { s in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(AccessLogic.title(s))
                                Text("seit \(Fmt.local(String(s.createdAt.prefix(10)))), zuletzt \(Fmt.local(String(s.lastUsedAt.prefix(10))))")
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if !s.current {
                                Button("Abmelden", role: .destructive) { toRemove = s }.buttonStyle(.borderless)
                            }
                        }
                    }
                } else if errorText == nil {
                    ProgressView()
                }
            } header: {
                Text("Angemeldet")
            } footer: {
                Text("Alle Geräte und Programme, die mit deinem Konto angemeldet sind. Abmelden macht den Zugang sofort ungültig.")
            }
            Section {
                TextField("Name, z. B. Claude", text: $name).autocorrectionDisabled()
                Button("Zugang anlegen") { Task { await create() } }.disabled(busy || !AccessLogic.validName(name))
                if let made {
                    Text("Schlüssel für „\(made.deviceName ?? "")“ (wird nicht noch einmal gezeigt):").font(.footnote)
                    Text(made.token).font(.footnote.monospaced()).textSelection(.enabled).privacySensitive()
                    Button(copied ? "Kopiert" : "Kopieren") {
                        UIPasteboard.general.string = made.token
                        copied = true
                    }
                    Button("Fertig") { self.made = nil }
                }
            } header: {
                Text("Zugang für ein Programm")
            } footer: {
                Text("Für ein Programm oder einen Assistenten, das über die Schnittstelle Reisen für dich anlegt. Es darf alles, was du darfst, bis du es hier abmeldest. Den Schlüssel nur an das Programm geben.")
            }
            if let errorText { Section { Text(errorText).foregroundStyle(.red) } }
        }
        .navigationTitle("Angemeldet und Zugänge")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
        .confirmationDialog("„\(toRemove?.deviceName ?? "Ohne Namen")“ abmelden?", isPresented: Binding(get: { toRemove != nil }, set: { if !$0 { toRemove = nil } }),
                            titleVisibility: .visible, presenting: toRemove) { s in
            Button("Abmelden", role: .destructive) { Task { await remove(s) } }
        } message: { _ in
            Text("Der Zugang gilt danach nicht mehr.")
        }
    }

    private func load() async {
        do {
            list = try await session.call { try await $0.signIns() }
            errorText = nil
        } catch {
            errorText = SaveError.text(error)
        }
    }

    private func create() async {
        busy = true
        copied = false
        defer { busy = false }
        let wanted = name.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            made = try await session.call { try await $0.createAccess(name: wanted) }
            name = ""
            await load()
        } catch {
            errorText = SaveError.text(error)
        }
    }

    private func remove(_ s: SignIn) async {
        do {
            try await session.call { try await $0.removeSignIn(id: s.id) }
            await load()
        } catch {
            errorText = SaveError.text(error)
        }
    }
}

extension APIClient {
    func signIns() async throws -> [SignIn] {
        try await send("GET", "/api/me/tokens")
    }

    func createAccess(name: String) async throws -> NewAccess {
        let body: JSONBody = ["name": .string(name)]
        return try await send("POST", "/api/me/tokens", body: body)
    }

    func removeSignIn(id: String) async throws {
        let _: EmptyResponse = try await send("DELETE", "/api/me/tokens/\(Self.pathID(id))")
    }
}

// ENDE Access.swift
