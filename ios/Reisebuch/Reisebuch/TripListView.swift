//
//  TripListView.swift
//  Reisebuch
//
//  Reiseliste: laufende und kommende Reisen oben, vergangene unter „Vergangen“, archivierte unten im Bereich „Archiv“ (0.12.0).
//  Zeigt sofort die gespeicherte Liste, lädt dann vom Server; offline bleibt die gespeicherte Liste mit Band stehen.
//

import SwiftUI

struct TripListView: View {
    @Environment(AppSession.self) private var session

    @State private var trips: [TripSummary] = []
    @State private var loaded = false
    @State private var errorText: String?
    @State private var showSettings = false
    /// Gesetzt, solange gespeicherte Daten gezeigt werden, weil der Server nicht erreichbar ist.
    @State private var offlineSince: Date?
    @State private var startedUp = false
    /// Geöffnete Reisen; das Widget kann über reisebuch://trip/<id> eine Reise öffnen.
    @State private var path: [TripSummary] = []
    @State private var showNewTrip = false

    @State private var archiveOpen = false
    @State private var busy = false
    @State private var query = ""
    /// Zählt hoch, wenn der Posteingang neu laden soll.
    @State private var inboxReload = 0

    private var today: String { Fmt.todayISO() }

    private var sections: TripArchive.Sections { TripArchive.sections(trips, today: today) }

    @ViewBuilder
    private var tripSections: some View {
        let sec = sections
        if !sec.upcoming.isEmpty {
            Section {
                ForEach(sec.upcoming) { trip in
                    NavigationLink(value: trip) { TripRow(trip: trip, finished: ViewMode.finished(lastDate: trip.effectiveEndDate ?? trip.effectiveStartDate, today: today)) }
                }
            }
        }
        if !sec.past.isEmpty {
            Section {
                if !sec.old.isEmpty {
                    HStack {
                        Text(TripArchive.oldHint(sec.old.count)).font(.subheadline).foregroundStyle(.secondary)
                        Spacer()
                        Button("Ins Archiv") { Task { await archive(sec.old.map(\.id), true) } }
                            .buttonStyle(.bordered).disabled(busy)
                    }
                }
                ForEach(sec.past) { trip in
                    NavigationLink(value: trip) { TripRow(trip: trip, finished: ViewMode.finished(lastDate: trip.effectiveEndDate ?? trip.effectiveStartDate, today: today)) }
                        .swipeActions(edge: .trailing) {
                            Button("Archivieren", systemImage: "archivebox") { Task { await archive([trip.id], true) } }
                                .tint(.indigo)
                        }
                }
            } header: {
                Text("Vergangen")
            }
        }
        if !sec.archived.isEmpty {
            Section {
                DisclosureGroup("Archiv (\(sec.archived.count))", isExpanded: $archiveOpen) {
                    Text(TripArchive.archiveNote).font(.footnote).foregroundStyle(.secondary)
                    ForEach(sec.archived) { trip in
                        NavigationLink(value: trip) { TripRow(trip: trip, finished: ViewMode.finished(lastDate: trip.effectiveEndDate ?? trip.effectiveStartDate, today: today)) }
                        .swipeActions(edge: .trailing) {
                            Button("Zurückholen", systemImage: "tray.and.arrow.up") { Task { await archive([trip.id], false) } }
                                .tint(.green)
                        }
                        .contextMenu {
                            Button("Zurückholen", systemImage: "tray.and.arrow.up") { Task { await archive([trip.id], false) } }
                        }
                    }
                }
            }
        }
        if !trips.isEmpty { StatsSection() }
    }

    /// Treffer der Suche: Reise öffnen (bei Dokument den Reiter Dokumente).
    private func openHit(_ h: SearchHit) {
        guard let trip = trips.first(where: { $0.id == h.tripId }) else { return }
        query = ""
        session.pendingHit = h.kind == "item" || h.kind == "document" ? h : nil
        path = [trip]
    }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if let offlineSince {
                    OfflineBanner(savedAt: offlineSince)
                }
                if let errorText {
                    Section {
                        Label(errorText, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                    }
                }
                if loaded && trips.isEmpty && errorText == nil {
                    Section {
                        Text("Noch keine Reisen. Mit + legst du eine neue an.")
                            .foregroundStyle(.secondary)
                    }
                }
                if !query.isEmpty {
                    SearchResultsView(query: query) { openHit($0) }
                } else {
                    MailInboxSection(trips: trips, reload: inboxReload) { tripId, documentId in
                        await openFromMail(tripId: tripId, documentId: documentId)
                    }
                    tripSections
                }
            }
            .searchable(text: $query, prompt: "Buchungsnummer, Hotel, Hafen, Dokument …")
            .overlay {
                if !loaded && errorText == nil { ProgressView() }
            }
            .navigationTitle("Reisen")
            .navigationDestination(for: TripSummary.self) { trip in
                TripTimelineView(trip: trip)
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        showNewTrip = true
                    } label: {
                        Image(systemName: "plus")
                    }
                    .accessibilityLabel("Neue Reise")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showSettings = true
                    } label: {
                        Image(systemName: "gearshape")
                    }
                    .accessibilityLabel("Einstellungen")
                }
            }
            .sheet(isPresented: $showSettings) {
                SettingsView()
            }
            .sheet(isPresented: $showNewTrip) {
                TripFormView { info in
                    let summary = TripSummary(id: info.id, title: info.title, kind: info.kind, startDate: info.startDate,
                                              endDate: info.endDate, effectiveStartDate: info.startDate,
                                              effectiveEndDate: info.endDate, role: "owner", ships: [], memberCount: 1,
                                              updatedAt: nil)
                    path = [summary]
                }
            }
            .onChange(of: session.openSettingsRequest) { _, _ in
                path = []
                showSettings = true
            }
            .onChange(of: session.tripsVersion) { _, _ in
                if let cached = session.cachedTrips() { trips = cached.value }
                openPendingTrip()
            }
            .onChange(of: session.openListRequest) { _, _ in
                path = []
                showSettings = false
                inboxReload += 1
            }
            .onChange(of: path) { _, new in
                if new.isEmpty { inboxReload += 1 }
            }
            .refreshable {
                inboxReload += 1
                await load()
            }
            .task {
                if !startedUp {
                    startedUp = true
                    if let cached = session.cachedTrips() {
                        trips = cached.value
                        loaded = true
                    }
                    session.refreshWidget()
                    openPendingTrip()
                    Task { await session.refreshAIStatus() }
                }
                await load()
            }
            .onChange(of: session.pendingTripId) { _, _ in openPendingTrip() }
        }
    }

    /// Reise aus dem Widget öffnen, sobald sie in der Liste steht (Liste, dann Ablauf).
    private func openPendingTrip() {
        guard let id = session.pendingTripId, let trip = trips.first(where: { $0.id == id }) else { return }
        session.pendingTripId = nil
        showSettings = false
        path = [trip]
    }

    /// Mail zugeordnet oder neue Reise daraus: Liste neu laden, Reise öffnen und bei gelesener Mail die Vorschläge zeigen.
    private func openFromMail(tripId: String, documentId: String?) async {
        if let documentId { session.pendingDocumentId = documentId }
        session.pendingTripId = tripId
        _ = try? await session.fetchTrips()
        if let cached = session.cachedTrips() { trips = cached.value }
        openPendingTrip()
    }

    /// Archivieren bzw. zurückholen (je Person), danach steht die Liste neu im Zwischenspeicher.
    private func archive(_ ids: [String], _ value: Bool) async {
        busy = true
        defer { busy = false }
        do {
            try await session.archive(ids, value)
            if let cached = session.cachedTrips() { trips = cached.value }
            errorText = nil
        } catch {
            errorText = SaveError.text(error)
        }
    }

    private func load() async {
        do {
            let fresh = try await session.fetchTrips()
            trips = fresh
            errorText = nil
            offlineSince = nil
            loaded = true
            openPendingTrip()
            // Abläufe laufender und kommender Reisen für offline vorladen, ohne die Liste warten zu lassen.
            Task { await session.prefetchTimelines(for: fresh) }
        } catch is CancellationError {
            return
        } catch {
            if let cached = session.cachedTrips() {
                trips = cached.value
                if case APIError.unreachable = error {
                    offlineSince = cached.savedAt
                    errorText = nil
                } else {
                    offlineSince = nil
                    errorText = error.localizedDescription
                }
            } else {
                errorText = error.localizedDescription
            }
            loaded = true
            openPendingTrip()
        }
    }
}

extension TripSummary: Hashable {
    func hash(into hasher: inout Hasher) { hasher.combine(id) }
}

private struct TripRow: View {
    let trip: TripSummary
    /// Vergangene Reise: Marke „abgeschlossen“ (0.13.1, wie Countdown in Trips.tsx).
    var finished = false

    var body: some View {
        let kind = Labels.tripKind(trip.kind)
        HStack(alignment: .top, spacing: 12) {
            Text(kind.icon).font(.title2).accessibilityLabel(kind.label)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(trip.title).font(.headline)
                    if finished {
                        Text("abgeschlossen").font(.caption2.bold()).foregroundStyle(.secondary)
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(Capsule().fill(Color.secondary.opacity(0.15)))
                    }
                }
                Text(Fmt.range(trip.effectiveStartDate, trip.effectiveEndDate))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                if trip.kind == "cruise" || trip.kind == nil, let ships = trip.ships, !ships.isEmpty {
                    Text(ships.joined(separator: ", "))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .padding(.vertical, 2)
    }
}

/// Ruhiges Band über gespeicherten Daten: „Offline · Stand Fr., 27. Nov., 14:32“.
struct OfflineBanner: View {
    let savedAt: Date

    var body: some View {
        Section {
            Label("Offline · Stand \(Fmt.stamp(savedAt))", systemImage: "icloud.slash")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
    }
}

// ENDE TripListView.swift
