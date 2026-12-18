//
//  AISettingsView.swift
//  Reisebuch
//
//  Einstellungen „KI und Dokumente“ (Auftrag 0.8.0, wie settings/Ai.tsx): Stand aus /ai/status für alle; für Admins Hauptanbieter,
//  Ausweich, Schlüssel und Modell je Anbieter (Claude, ChatGPT, Gemini) und Verbindungstest. Ein API-Schlüssel steht nur im Feld,
//  bis er gesendet ist: nie in UserDefaults, Schlüsselbund, Cache oder Log. Ollama (1.4.1) hat statt Schlüssel eine Adresse im Heimnetz.
//

import SwiftUI

struct AISettingsView: View {
    @Environment(AppSession.self) private var session

    @State private var config: AIConfig?
    @State private var errorText: String?
    /// Nur im Speicher dieser Ansicht; nach Erfolg geleert.
    @State private var keys: [String: String] = [:]
    @State private var models: [String: String] = [:]
    @State private var busy: String?
    @State private var notice: (ok: Bool, text: String)?
    @State private var check: AICheck?
    @State private var removing: AIProviderState?

    var body: some View {
        Form {
            statusSection
            if session.isAdmin {
                if let errorText {
                    Section { Label(errorText, systemImage: "exclamationmark.triangle").foregroundStyle(.red) }
                }
                if let config { adminSections(config) } else if errorText == nil { Section { ProgressView() } }
                AIUsageSection()
            }
        }
        .navigationTitle("KI und Dokumente")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await session.refreshAIStatus()
            if session.isAdmin { await load() }
        }
        .confirmationDialog("\(AIConfigBody.what(removing?.id ?? "")) von \(removing?.label ?? "") aus den Einstellungen entfernen?",
                            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                            titleVisibility: .visible) {
            Button("Entfernen", role: .destructive) {
                if let p = removing {
                    Task { await put(AIConfigBody.key(p.id, nil), "key-\(p.id)", "\(p.label): \(AIConfigBody.what(p.id)) entfernt.") }
                }
            }
        }
    }

    // MARK: Für alle

    private var statusSection: some View {
        Section {
            let s = session.aiStatus
            LabeledContent("KI", value: s?.enabled == true ? "an" : "aus")
            if let p = s?.providers, !p.isEmpty { LabeledContent("Anbieter", value: p.joined(separator: " → ")) }
            if let m = s?.model, !m.isEmpty { LabeledContent("Zuletzt", value: m) }
            LabeledContent("Dokumente lesen", value: s?.enabled == true ? "ja" : "nein")
            LabeledContent("Recherche im Internet", value: s?.research == true ? "ja" : "nein")
            LabeledContent("Reise prüfen", value: s?.review == true ? "ja" : "nein")
            LabeledContent("Reisetag-Abfrage", value: s?.placeLookup == true ? "ja" : "nein")
        } header: {
            Text("Stand")
        } footer: {
            Text("Hochgeladene Dokumente und die Daten für Recherche und Prüfen gehen an den eingestellten KI-Anbieter.")
        }
    }

    // MARK: Admin

    @ViewBuilder
    private func adminSections(_ cfg: AIConfig) -> some View {
        let configurable = cfg.configurable != false
        Section {
            if let active = cfg.active, !active.isEmpty {
                Text("Aktiv: " + active.map { "\($0.label)\($0.model.map { " (\($0))" } ?? "")" }.joined(separator: " → ")
                     + (active.count > 1 ? ". Fällt der erste aus (Fehler, Limit, kein Guthaben), springt der nächste ein." : "."))
                    .font(.subheadline)
            } else {
                Text("Keine KI eingerichtet. Trage unten mindestens einen Schlüssel ein.").foregroundStyle(.secondary)
            }
            if !configurable { Text("In dieser Umgebung ist die KI fest eingestellt.").foregroundStyle(.secondary) }
            Picker("Hauptanbieter", selection: Binding(get: { cfg.primary ?? "" }, set: { id in
                Task { await put(AIConfigBody.primary(id), "primary", "Hauptanbieter geändert.") }
            })) {
                ForEach(cfg.providers) { p in Text(p.label + (p.configured ? "" : AIConfigBody.notConfiguredSuffix(p.id))).tag(p.id) }
            }
            .disabled(!configurable || busy != nil)
            Toggle("Ausweich: bei einem Fehler die anderen Anbieter mit Schlüssel versuchen", isOn: Binding(get: { cfg.fallback == true }, set: { on in
                Task { await put(AIConfigBody.fallback(on), "fallback", on ? "Ausweich ist an." : "Ausweich ist aus.") }
            }))
            .disabled(!configurable || busy != nil)
            Button(busy == "check" ? "Prüft …" : "Verbindung testen") { Task { await test() } }
                .disabled(busy != nil || !cfg.providers.contains { $0.configured })
            if let check {
                ForEach(check.results ?? []) { r in
                    Text("\(r.ok ? "✓" : "✗") \(r.label)\(r.model.map { " (\($0))" } ?? "")\(r.ok ? ": Verbindung steht." : ": \(r.error ?? "")")")
                        .foregroundStyle(r.ok ? Color.primary : Color.red)
                }
                if (check.results ?? []).isEmpty { Text("✓ Verbindung steht (\(check.model ?? "")).") }
            }
            if let notice { Text(notice.text).foregroundStyle(notice.ok ? Color.green : Color.red) }
        } header: {
            Text("KI für Dokumente, Recherche und Prüfen")
        }
        ForEach(cfg.providers) { p in
            Section(p.label) {
                if AIConfigBody.isLocal(p.id) {
                    localInfo(p)
                } else if p.configured {
                    Text(AIConfigBody.configuredText(p))
                        .font(.subheadline)
                } else {
                    let w = AIConfigBody.whereToGet[p.id]
                    Text("Kein Schlüssel. Einen API-Schlüssel bekommst du auf \(w?.site ?? "der Seite des Anbieters") unter „\(w?.hint ?? "API keys")“.")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
                if configurable {
                    keyField(p)
                    Button(busy == "key-\(p.id)" ? "Prüft …" : "Prüfen und speichern") { Task { await saveKey(p) } }
                        .disabled(busy != nil || (keys[p.id] ?? "").trimmingCharacters(in: .whitespaces).isEmpty)
                    if p.source == "settings" {
                        Button("\(AIConfigBody.what(p.id)) entfernen", role: .destructive) { removing = p }.disabled(busy != nil)
                    }
                    TextField("Modell (leer = \(p.defaultModel ?? "Standard"))",
                              text: Binding(get: { models[p.id] ?? (p.model == p.defaultModel ? "" : (p.model ?? "")) },
                                            set: { models[p.id] = $0 }))
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("Modell speichern") {
                        let m = models[p.id] ?? ""
                        Task { await put(AIConfigBody.model(p.id, m), "model-\(p.id)", "\(p.label): Modell \(m.isEmpty ? (p.defaultModel ?? "Standard") : m) eingestellt.") }
                    }
                    .disabled(busy != nil || models[p.id] == nil)
                }
            }
        }
        Section {
            Text("Schlüssel werden auf dem Server in der Datenbank gespeichert (auch in den täglichen Backups) und nie wieder angezeigt. Gib sie nur über die verschlüsselte Verbindung ein (VPN oder https://…:8444).")
                .font(.footnote).foregroundStyle(.secondary)
        }
    }

    /// Ollama (1.4.1): Stand mit voller Adresse, Erklärung und Einrichtung auf dem Mac wie Ai.tsx.
    @ViewBuilder
    private func localInfo(_ p: AIProviderState) -> some View {
        Text((p.configured ? AIConfigBody.configuredText(p) : "Nicht eingerichtet.")
             + " Ein Modell auf einem Rechner im Heimnetz (z. B. Mac mini): kostenlos, die Unterlagen verlassen das Haus nicht. Ollama liest"
             + " Buchungsmails, PDFs mit Text, prüft Reisen und schlägt Packlisten vor. Was es nicht kann, übernimmt mit eingeschaltetem Ausweich"
             + " der nächste Anbieter: Websuche (Recherche, Reisetag-Abfrage), gescannte PDFs, Fotos (außer mit Bild-Modell wie gemma3:12b) und"
             + " Antworten, die nicht passen. Ist der Rechner aus, springt der Ausweich ebenfalls ein.")
            .font(.subheadline).foregroundStyle(.secondary)
        Text("Auf dem Mac: Ollama installieren, im Terminal „ollama pull \(p.defaultModel ?? "qwen3:14b")“, in den Ollama-Einstellungen"
             + " „Expose Ollama to the network“ einschalten (ältere Versionen: „launchctl setenv OLLAMA_HOST 0.0.0.0“, Ollama neu starten)."
             + " Der Mac braucht eine feste IP-Adresse; Adresse hier: http://<IP>:11434.")
            .font(.footnote).foregroundStyle(.secondary)
    }

    /// Schlüssel verdeckt, Ollama-Adresse als normales Feld mit URL-Tastatur.
    @ViewBuilder
    private func keyField(_ p: AIProviderState) -> some View {
        let text = Binding(get: { keys[p.id] ?? "" }, set: { keys[p.id] = $0 })
        if AIConfigBody.isLocal(p.id) {
            LabeledContent(p.configured ? "Neue Adresse" : "Adresse") {
                TextField("http://192.168.1.20:11434", text: text)
                    .keyboardType(.URL).textContentType(.URL)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .multilineTextAlignment(.trailing)
            }
        } else {
            SecureField(p.configured ? "Neuer Schlüssel" : "API-Schlüssel", text: text)
                .textInputAutocapitalization(.never).autocorrectionDisabled().textContentType(.none)
        }
    }

    private func load() async {
        do {
            config = try await session.call { try await $0.aiConfig() }
            errorText = nil
        } catch {
            errorText = SaveError.text(error)
        }
    }

    @discardableResult
    private func put(_ body: [String: JSONValue], _ what: String, _ done: String) async -> Bool {
        busy = what
        notice = nil
        check = nil
        defer { busy = nil }
        do {
            config = try await session.call { try await $0.putAIConfig(body) }
            notice = (true, done)
            await session.refreshAIStatus()
            return true
        } catch {
            notice = (false, SaveError.text(error))
            return false
        }
    }

    private func saveKey(_ p: AIProviderState) async {
        let key = (keys[p.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !key.isEmpty else { return }
        // Bei Fehler bleibt das Feld gefüllt; nach Erfolg geleert.
        if await put(AIConfigBody.key(p.id, key), "key-\(p.id)", "\(p.label): \(AIConfigBody.what(p.id)) geprüft und gespeichert.") {
            keys[p.id] = ""
        }
    }

    private func test() async {
        busy = "check"
        notice = nil
        check = nil
        defer { busy = nil }
        do {
            check = try await session.call { try await $0.aiCheck() }
        } catch {
            notice = (false, SaveError.text(error))
        }
    }
}

/// Verbrauch und Kosten (Admin), wie AiUsage in Ai.tsx.
private struct AIUsageSection: View {
    @Environment(AppSession.self) private var session
    @State private var usage: UsageView?
    @State private var prices: [String: (input: String, output: String)] = [:]
    @State private var budget = ""
    @State private var notice: (ok: Bool, text: String)?

    var body: some View {
        if let u = usage {
            Section {
                month(u.current)
                if !u.previous.rows.isEmpty { month(u.previous) }
                Text("Schätzung aus den gezählten Tokens. Claude-Preise sind hinterlegt (Opus 5.5: 4 $ / 20 $ je Mio. Tokens, Websuche 10 $ je 1000). Maßgeblich ist die Abrechnung des Anbieters.")
                    .font(.caption).foregroundStyle(.secondary)
                if let missing = u.missingPrices, !missing.isEmpty {
                    Text("Für \(missing.joined(separator: " und ")) fehlen die Preise; deren Kosten zählen noch nicht mit.").foregroundStyle(.red)
                }
                ForEach(["openai", "gemini"], id: \.self) { id in
                    HStack {
                        Text(id == "openai" ? "ChatGPT" : "Gemini").frame(width: 70, alignment: .leading)
                        TextField("$ rein", text: Binding(get: { prices[id]?.input ?? "" }, set: { prices[id] = ($0, prices[id]?.output ?? "") }))
                            .keyboardType(.decimalPad)
                        TextField("$ raus", text: Binding(get: { prices[id]?.output ?? "" }, set: { prices[id] = (prices[id]?.input ?? "", $0) }))
                            .keyboardType(.decimalPad)
                    }
                }
                TextField("Monatsbudget in $ (leer = keins)", text: $budget).keyboardType(.decimalPad)
                Button("Speichern") { Task { await save() } }
                if let notice { Text(notice.text).foregroundStyle(notice.ok ? Color.green : Color.red) }
            } header: {
                Text("Verbrauch und Kosten")
            } footer: {
                Text("Preise in $ je Mio. Tokens (rein/raus). Mitteilung bei 80 % und 100 % des Budgets.")
            }
        } else {
            Color.clear.frame(height: 0).task { await load() }
        }
    }

    @ViewBuilder
    private func month(_ m: UsageMonth) -> some View {
        Text(UsageLogic.head(m)).bold()
        ForEach(m.rows, id: \.self) { r in Text(UsageLogic.row(r)).font(.footnote) }
    }

    private func apply(_ v: UsageView) {
        usage = v
        budget = v.monthlyBudget.map { String($0) } ?? ""
        for id in ["openai", "gemini"] {
            let p = v.prices?[id] ?? nil
            prices[id] = (p.map { String($0.input) } ?? "", p.map { String($0.output) } ?? "")
        }
    }

    private func load() async {
        if let v = try? await session.call({ try await $0.aiUsage() }) { apply(v) }
    }

    private func save() async {
        do {
            let v = try await session.call { try await $0.putAIUsageSettings(UsageLogic.settingsBody(prices: prices, budget: budget)) }
            apply(v)
            notice = (true, "Gespeichert.")
        } catch {
            notice = (false, SaveError.text(error))
        }
    }
}

// ENDE AISettingsView.swift
