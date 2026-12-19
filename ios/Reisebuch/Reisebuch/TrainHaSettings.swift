//
//  TrainHaSettings.swift
//  Reisebuch
//
//  Neu in 1.7.0: Einstellungen „Live-Zugstatus“ (Zugang Deutsche Bahn) und „Home Assistant“ (Webhook), nur Admin.
//  Wie TrainStatus.tsx und HomeAssistant.tsx der Web-App. Schlüssel und Adresse nur im Speicher dieser Ansicht.
//

import SwiftUI

struct TrainStatusSettingsView: View {
    @Environment(AppSession.self) private var session
    @State private var config: TrainStatusConfig?
    @State private var clientId = ""
    @State private var apiKey = ""
    @State private var busy = false
    @State private var notice: (ok: Bool, text: String)?
    @State private var confirmRemove = false

    var body: some View {
        Form {
            Section {
                Text("Für Züge mit Zugnummer und Abfahrtsbahnhof fragt der Server ab 3 h vor Abfahrt Verspätung, Gleis und Ausfall ab: alle 30 min, in der letzten Stunde alle 5 min. Ein neues Gleis landet im Eintrag, Verspätungen ab 5 min und Ausfälle kommen als Mitteilung. Gesendet werden nur Zugnummer, Bahnhof und Uhrzeit.")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            if let c = config {
                Section {
                    Text("Schweiz: immer an (transport.opendata.ch, ohne Schlüssel).")
                    Text(c.dbConfigured ? "Deutschland: an (Client-ID endet auf \(String((c.dbClientHint ?? "").drop { $0 == "…" })))." : "Deutschland: aus, braucht einen Zugang zu „OpenBoards“ und „StaDa - Station Data“ der Deutschen Bahn.")
                }
                if !c.dbConfigured {
                    Section("So bekommst du den Zugang") {
                        Text("1. Auf developers.deutschebahn.com ein Konto anlegen.\n2. Unter „Anwendungen“ eine Anwendung anlegen (z. B. „Reisebuch“).\n3. Im Katalog „OpenBoards“ (Abfahrten) und „StaDa - Station Data“ (Bahnhofssuche) mit der Anwendung abonnieren (kostenloser Tarif).\n4. Client-ID und API-Key hier eintragen.")
                            .font(.footnote)
                    }
                }
                Section {
                    TextField("DB Client-ID", text: $clientId).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("DB API-Key", text: $apiKey).textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button(busy ? "Prüft …" : "Prüfen und speichern") {
                        Task { await put(clientId.trimmingCharacters(in: .whitespaces), apiKey.trimmingCharacters(in: .whitespaces), "Zugang geprüft und gespeichert.") }
                    }
                    .disabled(busy || clientId.trimmingCharacters(in: .whitespaces).isEmpty || apiKey.trimmingCharacters(in: .whitespaces).isEmpty)
                    if c.dbConfigured {
                        Button("Zugang entfernen", role: .destructive) { confirmRemove = true }.disabled(busy)
                    }
                } footer: {
                    Text("Daten: Deutsche Bahn (OpenBoards, StaDa), SBB über transport.opendata.ch. Live-Daten gibt es nur für Abfahrten in Deutschland und der Schweiz.")
                }
            } else if notice == nil {
                Section { ProgressView() }
            }
            if let notice { Section { Text(notice.text).foregroundStyle(notice.ok ? Color.green : Color.red) } }
        }
        .navigationTitle("Live-Zugstatus")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            do { config = try await session.call { try await $0.trainStatusConfig() } } catch { notice = (false, SaveError.text(error)) }
        }
        .confirmationDialog("Zugang zur Deutschen Bahn entfernen?", isPresented: $confirmRemove, titleVisibility: .visible) {
            Button("Entfernen", role: .destructive) { Task { await put(nil, nil, "Zugang entfernt.") } }
        }
    }

    private func put(_ id: String?, _ key: String?, _ done: String) async {
        busy = true
        notice = nil
        defer { busy = false }
        do {
            config = try await session.call { try await $0.putTrainStatusConfig(clientId: id, apiKey: key) }
            clientId = ""
            apiKey = ""
            notice = (true, done)
        } catch {
            notice = (false, SaveError.text(error))
        }
    }
}

struct HomeAssistantSettingsView: View {
    @Environment(AppSession.self) private var session
    @State private var config: HaConfig?
    @State private var url = ""
    @State private var busy = false
    @State private var notice: (ok: Bool, text: String)?
    @State private var sent: HaTestResult.Sent?
    @State private var confirmRemove = false

    var body: some View {
        Form {
            Section {
                Text("Reisebuch meldet alle 5 Minuten an einen Webhook in Home Assistant, ob gerade eine Reise läuft, wann die nächste beginnt und endet, ob sie mit dem eigenen Auto beginnt und ob Ollama erreichbar ist. Bleibt die Meldung aus, kann Home Assistant warnen. Nicht gesendet: Buchungsnummern, Preise, Dokumente, Namen.")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            if let c = config {
                Section { Text(HaLogic.statusText(c)) }
                Section {
                    TextField("http://homeassistant.local:8123/api/webhook/…", text: $url)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("Speichern") { Task { await save(url.trimmingCharacters(in: .whitespaces)) } }
                        .disabled(busy || !HaLogic.valid(url))
                    if c.configured {
                        Button("Jetzt senden") { Task { await test() } }.disabled(busy)
                        Button("Entfernen", role: .destructive) { confirmRemove = true }.disabled(busy)
                    }
                } header: {
                    Text(c.configured ? "Neue Webhook-Adresse" : "Webhook-Adresse")
                }
                if let s = sent {
                    Section("Zuletzt gesendet") {
                        Text("Unterwegs: \(s.away == true ? "ja" : "nein")")
                        Text(s.trip.map { "Reise: \($0.title)\($0.byCar == true ? ", mit dem eigenen Auto" : "")" } ?? "Keine Reise in den nächsten 60 Tagen")
                        Text("Ollama: \(s.ollama ?? "nicht eingerichtet")")
                    }
                }
            } else if notice == nil {
                Section { ProgressView() }
            }
            if let notice { Section { Text(notice.text).foregroundStyle(notice.ok ? Color.green : Color.red) } }
        }
        .navigationTitle("Home Assistant")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            do { config = try await session.call { try await $0.haConfig() } } catch { notice = (false, SaveError.text(error)) }
        }
        .confirmationDialog("Verbindung zu Home Assistant entfernen?", isPresented: $confirmRemove, titleVisibility: .visible) {
            Button("Entfernen", role: .destructive) { Task { await save(nil) } }
        }
    }

    private func save(_ address: String?) async {
        busy = true
        notice = nil
        defer { busy = false }
        do {
            let c = try await session.call { try await $0.putHaConfig(url: address) }
            config = c
            url = ""
            if address == nil { notice = (true, "Entfernt.") }
            else if c.lastOk == true { notice = (true, "Gespeichert, Home Assistant hat die erste Meldung angenommen.") }
            else { notice = (false, "Gespeichert, aber: \(c.lastError ?? "keine Antwort")") }
        } catch {
            notice = (false, SaveError.text(error))
        }
    }

    private func test() async {
        busy = true
        notice = nil
        defer { busy = false }
        do {
            let r = try await session.call { try await $0.haTest() }
            sent = r.sent
            if let c = r.config { config = c }
            notice = r.ok ? (true, "Gesendet.") : (false, r.error ?? "Fehler")
        } catch {
            notice = (false, SaveError.text(error))
        }
    }
}

// ENDE TrainHaSettings.swift
