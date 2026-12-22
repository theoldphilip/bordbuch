//
//  TripTimelineView.swift
//  Reisebuch
//
//  Ablauf einer Reise: Hinweise des Puffer-Checks oben (mit Quittieren), dann Abschnitte → Tage → Einträge.
//  Aufbau wie GET /api/trips/:id/timeline (docs/API.md „Timeline“). Seit 0.6.0 mit Bearbeiten für owner/editor und
//  Ansichtsmodus wie in der Web-App (ab dem ersten begonnenen Punkt gesperrt, bis zum Beenden der App entsperrbar).
//  Bei großer Breite (iPad, 1.3.0): Eintragsdetail als Formblatt, Inhalt höchstens etwa 700 pt breit.
//

import SwiftUI

struct TripTimelineView: View {
    @Environment(AppSession.self) private var session
    @Environment(LiveActivityController.self) private var live
    @Environment(ShipReminderController.self) private var ship
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var sizeClass
    let trip: TripSummary

    /// Eintrag im Formblatt (iPad).
    private struct EntrySheet: Identifiable {
        let entry: TimelineEntry
        var id: String { entry.itemId }
    }
    @State private var entrySheet: EntrySheet?
    @State private var itemToEdit: Item?
    @State private var itemToDelete: Item?

    @State private var timeline: Timeline?
    @State private var detail: TripDetail?
    /// „Bereit für die Reise?“ (vor Beginn, nicht im Archiv); hier geladen, nicht im Abschnitt.
    @State private var readiness: Readiness?
    @State private var showTripForm = false
    @State private var showNewItem = false
    @State private var confirmDeleteTrip = false
    @State private var confirmUnlock = false
    @State private var cruiseToEdit: CruiseSummary?
    @State private var cruiseForNewDay: CruiseSummary?
    @State private var actionError: String?
    /// Nach „Archivieren“/„Aus dem Archiv“ in dieser Ansicht.
    @State private var archivedNow: Bool?
    @State private var showInterview = false
    @State private var showCopy = false
    @State private var showEmergency = false
    @State private var reportFile: SharedFile?
    @State private var reportBusy = false
    /// Aus der Suche: Eintrag bzw. Dokument öffnen.
    @State private var hitItem: Item?
    @State private var docToOpen: String?
    @State private var reviewDoc: DocumentsView.ReviewTarget?
    @State private var showTripReview = false
    @State private var showEntry = false
    @State private var tab: TripTab = .timeline
    @State private var flightLive: [String: FlightLive] = [:]
    @State private var trainLive: [String: TrainLive] = [:]
    @State private var transfers: [String: TrainTransfer] = [:]
    @State private var buffers: [String: LiveBuffer] = [:]
    @State private var weather: [String: DayWeather] = [:]
    /// Inhalt für den Sperrbildschirm laut Server (nil = nichts in den nächsten 12 h).
    @State private var lockState: ReisebuchActivityAttributes.ContentState?
    @State private var errorText: String?
    /// Gesetzt, solange der gespeicherte Ablauf gezeigt wird, weil der Server nicht erreichbar ist.
    @State private var offlineSince: Date?
    @State private var now = Date()
    @State private var didScrollToNow = false
    @State private var startedUp = false

    var body: some View {
        ScrollViewReader { proxy in
            dialogs(sheets(list))
                .refreshable { await load() }
                .task {
                    if !startedUp {
                        startedUp = true
                        if let cached = session.cachedTimeline(tripId: trip.id) {
                            timeline = cached.value
                            await scrollToNowOnce(proxy)
                        }
                    }
                    await load()
                    await scrollToNowOnce(proxy)
                }
                .task {
                    // „Jetzt“ jede Minute neu berechnen.
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(60))
                        now = Date()
                    }
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { now = Date() }
                }
                .onChange(of: session.reloadRequest) { _, _ in Task { await load() } }
                .onChange(of: session.tabShortcutRequest) { _, _ in
                    if let t = LayoutLogic.tab(shortcut: session.tabShortcut, tabs: tabs) { tab = t }
                }
                .acceptsDrops(.trip(trip.id))
                .task(id: timeline.map { "\($0.updatedAt ?? "")|\(started($0))|\(isArchived)" }) {
                    guard let timeline, !started(timeline), !isArchived else { return }
                    readiness = try? await session.call { try await $0.readiness(tripId: trip.id) }
                }
                .task(id: timeline.map(TimelineFlights.has) ?? false) {
                    // Live-Flugstatus: zuerst aus dem Zwischenspeicher, dann alle 2 min neu, solange die Reise offen ist.
                    guard let timeline, TimelineFlights.has(timeline) else { return }
                    if flightLive.isEmpty { flightLive = session.cachedFlightStatus(tripId: trip.id)?.flights ?? [:] }
                    while !Task.isCancelled {
                        if let fresh = try? await session.fetchFlightStatus(tripId: trip.id) { flightLive = fresh.flights ?? [:] }
                        try? await Task.sleep(for: .seconds(120))
                    }
                }
                .task(id: timeline.map(LiveBufferLogic.has) ?? false) {
                    // Live-Puffer bis Flug oder Schiff (1.9.0): alle 2 min; ältere Server kennen ihn nicht (404), dann leer.
                    guard let timeline, LiveBufferLogic.has(timeline) else { return }
                    while !Task.isCancelled {
                        if let fresh = try? await session.call({ try await $0.liveBuffers(tripId: trip.id) }) { buffers = fresh.buffers ?? [:] }
                        try? await Task.sleep(for: .seconds(120))
                    }
                }
                .task(id: timeline.map(TrainLiveLogic.has) ?? false) {
                    // Live-Zugstatus (1.7.0): alle 2 min, solange die Reise offen ist; nur im Speicher.
                    guard let timeline, TrainLiveLogic.has(timeline) else { return }
                    while !Task.isCancelled {
                        if let fresh = try? await session.call({ try await $0.trainStatus(tripId: trip.id) }) { trainLive = fresh.trains ?? [:]; transfers = fresh.connections ?? [:] }
                        try? await Task.sleep(for: .seconds(120))
                    }
                }
        }
    }

    /// Reiter wie Trip.tsx; „Kreuzfahrt“ nur bei Kreuzfahrt.
    private var tabs: [TripTab] {
        TripTab.visible(kind: detail?.trip?.kind ?? trip.kind, hasCruises: !(detail?.cruises ?? []).isEmpty)
    }

    private func tabLabel(_ t: TripTab) -> String {
        guard t == .docs else { return t.label }
        let docs = DocumentStatus.visible(detail?.attachments ?? [])
        let inbox = docs.contains { $0.analysisStatus == "done" } ? " 📥" : ""
        return docs.isEmpty ? t.label : "\(t.label) (\(docs.count))\(inbox)"
    }

    /// Fußleiste mit Symbolen (1.4.3): Ablauf, Kreuzfahrt, Kosten, Packliste. Dokumente und Teilen im Menü „…“.
    private var tabBar: some View {
        HStack(spacing: 0) {
            ForEach(TripTab.bar(tabs)) { t in
                Button { tab = t } label: {
                    VStack(spacing: 3) {
                        Image(systemName: t.systemImage)
                            .font(.title3)
                            .symbolVariant(tab == t ? .fill : .none)
                            .frame(height: 24)
                        Text(t.label)
                            .font(.caption2.weight(tab == t ? .semibold : .regular))
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(tab == t ? Color.accentColor : Color.secondary)
                .accessibilityAddTraits(tab == t ? .isSelected : [])
            }
        }
        .padding(.top, 6)
        .padding(.bottom, 2)
        .background(.bar)
        .overlay(alignment: .top) { Divider() }
    }

    private var list: some View {
        tabContent
            .readableWidth()
            // Reiter in der Fußzeile (1.4.2): oben verschwand die Leiste unter iOS 26 hinter der Titelleiste.
            .safeAreaInset(edge: .bottom, spacing: 0) { tabBar }
            .navigationTitle(detail?.trip?.title ?? trip.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbar }
            .onChange(of: tabs) { _, visible in if !visible.contains(tab) { tab = .timeline } }
    }

    @ViewBuilder
    private var tabContent: some View {
        if tab != .timeline, let timeline {
            let edit = editContext(timeline)
            switch tab {
            case .cruise:
                CruiseTabView(detail: detail, edit: edit, itemsPerDay: itemsPerDay(timeline))
            case .costs:
                CostsTabView(edit: edit, items: itemMap(timeline), onOpenCruise: { tab = .cruise },
                             version: timeline.updatedAt ?? "", onInterview: ViewMode.showsInterview(role: role) ? { showInterview = true } : nil)
            case .packing:
                PackingTabView(tripId: trip.id, members: detail?.members ?? [], canEdit: edit.canEdit)
            case .docs:
                DocumentsView(edit: edit, itemTitles: itemTitles(timeline), itemOrder: itemOrder(timeline), initial: detail?.attachments ?? [], openId: docToOpen)
                    .id(detail?.attachments?.map(\.id).joined() ?? "")
            case .share:
                ShareTabView(tripId: trip.id, members: detail?.members ?? [], myRole: role, onChanged: { await load() },
                             onLeft: { dismiss() })
            case .timeline:
                EmptyView()
            }
        } else {
            timelineList
        }
    }

    private func itemMap(_ t: Timeline) -> [String: Item] {
        Dictionary(t.phases.flatMap(\.days).flatMap(\.entries).map { ($0.itemId, $0.item) }, uniquingKeysWith: { a, _ in a })
    }

    private func itemsPerDay(_ t: Timeline) -> [String: Int] {
        var result: [String: Int] = [:]
        for item in itemMap(t).values { if let d = item.cruiseDayId { result[d, default: 0] += 1 } }
        return result
    }

    private var timelineList: some View {
        List {
            if let offlineSince {
                OfflineBanner(savedAt: offlineSince)
            }
            if let errorText {
                Section {
                    Label(errorText, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                }
            }
            if let actionError {
                Section {
                    Label(actionError, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                }
            }
            if let timeline {
                timelineContent(timeline)
            }
        }
        .listStyle(.insetGrouped)
        .overlay {
            if timeline == nil && errorText == nil { ProgressView() }
        }
    }

    @ViewBuilder
    private func timelineContent(_ timeline: Timeline) -> some View {
        let context = TimelineContext(timeline: timeline, now: now, tripRole: role,
                                      warningsByItem: openWarningsByItem(timeline.warnings),
                                      reload: { await load() }, edit: editContext(timeline), live: flightLive, trainLive: trainLive, transfers: transfers, buffers: buffers,
                                      weather: weather, shipLines: ship.lines,
                                      openEntry: LayoutLogic.split(sizeClass) ? { entrySheet = EntrySheet(entry: $0) } : nil,
                                      editEntry: { itemToEdit = $0 }, deleteEntry: { itemToDelete = $0 })
        if isEditor && started(timeline) {
            ViewModeRow(locked: locked(timeline), finished: isFinished, onUnlock: { confirmUnlock = true },
                        onLock: { session.unlockedTrips.remove(trip.id) })
        }
        if !started(timeline) && !isArchived {
            ReadinessSection(readiness: readiness, attachments: detail?.attachments ?? [], onGo: { go($0) })
        }
        WarningsSection(warnings: timeline.warnings, canAck: isEditor, onAck: { key, ack in await self.ack(key, ack) })
        ForEach(Array(timeline.phases.enumerated()), id: \.offset) { _, phase in
            PhaseSection(phase: phase, context: context)
        }
    }

    private func sheets(_ content: some View) -> some View {
        content
            .sheet(isPresented: $showTripForm) {
                TripFormView(trip: tripInfo) { _ in Task { await load() } }
                    .presentationSizing(.form)
            }
            .sheet(isPresented: $showNewItem) {
                if let timeline { ItemFormView(ctx: editContext(timeline)) { _ in }.presentationSizing(.form) }
            }
            .sheet(item: $cruiseToEdit) { cruise in
                if let timeline { CruiseFormView(cruise: cruise, ctx: editContext(timeline)).presentationSizing(.form) }
            }
            .sheet(item: $cruiseForNewDay) { cruise in
                if let timeline { CruiseDayFormView(cruise: cruise, ctx: editContext(timeline)).presentationSizing(.form) }
            }
            .sheet(isPresented: $showTripReview) {
                if let timeline {
                    TripReviewView(edit: editContext(timeline),
                                   items: Dictionary(timeline.phases.flatMap(\.days).flatMap(\.entries).map { ($0.itemId, $0.item) },
                                                     uniquingKeysWith: { a, _ in a }))
                    .presentationSizing(.form)
                }
            }
            .sheet(item: $reviewDoc) { target in
                if let timeline { DocReviewView(attachmentId: target.id, edit: editContext(timeline)) { Task { await load() } }.presentationSizing(.form) }
            }
            .sheet(isPresented: $showInterview) {
                CostInterviewView(tripId: trip.id, items: timeline.map(itemMap) ?? [:]) { await load() }
                    .presentationSizing(.form)
            }
            .sheet(isPresented: $showCopy) {
                CopyTripView(tripId: trip.id, title: detail?.trip?.title ?? trip.title) { newId in
                    session.pendingTripId = newId
                }
            }
            .sheet(isPresented: $showEmergency) { EmergencyView(tripId: trip.id).presentationSizing(.form) }
            .sheet(isPresented: $showEntry, onDismiss: {
                Task { if let timeline, !started(timeline), !isArchived { readiness = try? await session.call { try await $0.readiness(tripId: trip.id) } } }
            }) { EntryCheckView(tripId: trip.id).presentationSizing(.form) }
            .sheet(item: $entrySheet) { s in
                NavigationStack {
                    ItemDetailView(item: s.entry.item, warnings: timeline.map { openWarningsByItem($0.warnings)[s.entry.itemId] ?? [] } ?? [],
                                   tripRole: role, onChanged: { await load() }, edit: timeline.map(editContext),
                                   live: flightLive[s.entry.itemId])
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) { Button("Fertig") { entrySheet = nil } }
                        }
                }
                .presentationSizing(.form)
            }
            .sheet(item: $itemToEdit) { item in
                if let timeline { ItemFormView(ctx: editContext(timeline), item: item) { _ in }.presentationSizing(.form) }
            }
            .sheet(item: $reportFile) { f in ActivitySheet(items: [f.url]) }
            .onChange(of: session.pendingDocumentId) { _, _ in openPendingDocument() }
            .onChange(of: session.pendingEmergencyTripId) { _, _ in openPendingEmergency() }
            .onAppear { openPendingEmergency() }
            .onChange(of: timeline?.updatedAt) { _, _ in openPendingHit() }
            .navigationDestination(item: $hitItem) { item in
                ItemDetailView(item: item, warnings: [], tripRole: role, onChanged: { await load() },
                               edit: timeline.map(editContext), live: flightLive[item.id])
            }
    }

    private func dialogs(_ content: some View) -> some View {
        content
            .confirmationDialog("„\(detail?.trip?.title ?? trip.title)“ löschen?", isPresented: $confirmDeleteTrip,
                                titleVisibility: .visible) {
                Button("Reise löschen", role: .destructive) { Task { await deleteTrip() } }
            } message: {
                Text("Alle Einträge, Kreuzfahrten und Dokumente dieser Reise werden mit gelöscht. Das lässt sich nicht rückgängig machen.")
            }
            .confirmationDialog("„\(itemToDelete?.title ?? "")“ wirklich löschen?",
                                isPresented: Binding(get: { itemToDelete != nil }, set: { if !$0 { itemToDelete = nil } }),
                                titleVisibility: .visible) {
                Button("Löschen", role: .destructive) {
                    if let item = itemToDelete { Task { await deleteItem(item) } }
                }
            } message: {
                Text("Angehängte Dokumente werden mit gelöscht.")
            }
            .confirmationDialog("Ansichtsmodus verlassen?", isPresented: $confirmUnlock, titleVisibility: .visible) {
                Button("Bearbeiten entsperren") { session.unlockedTrips.insert(trip.id) }
            } message: {
                Text(ViewMode.unlockMessage(finished: isFinished))
            }
    }

    /// Beim Öffnen einer laufenden Reise einmal zur Markierung scrollen, nicht bei jeder Aktualisierung.
    private func scrollToNowOnce(_ proxy: ScrollViewProxy) async {
        guard !didScrollToNow, let timeline, NowLogic.nowElement(timeline, now: now) != nil else { return }
        didScrollToNow = true
        try? await Task.sleep(for: .milliseconds(300))
        withAnimation { proxy.scrollTo(NowMarkerRow.rowID, anchor: .center) }
    }

    private func openWarningsByItem(_ warnings: [TimelineWarning]) -> [String: [TimelineWarning]] {
        var result: [String: [TimelineWarning]] = [:]
        for w in warnings where w.ack == nil {
            if let id = w.itemId { result[id, default: []].append(w) }
        }
        return result
    }

    // MARK: Rechte und Bearbeiten

    private var role: String? { detail?.role ?? trip.role }
    private var isEditor: Bool { ViewMode.isEditor(role) }
    private var isOwner: Bool { role == "owner" }
    private func started(_ t: Timeline) -> Bool { ViewMode.started(t, now: now) }
    private func locked(_ t: Timeline) -> Bool {
        ViewMode.locked(isEditor: isEditor, started: started(t), unlocked: session.unlockedTrips.contains(trip.id))
    }

    private var tripInfo: TripInfo {
        detail?.trip ?? TripInfo(id: trip.id, title: trip.title, kind: trip.kind, startDate: trip.startDate,
                                 endDate: trip.endDate, notes: nil)
    }

    private func editContext(_ t: Timeline) -> EditContext {
        let defaultTz = t.defaultTimezone ?? "Europe/Zurich"
        let lastTz = t.phases.flatMap(\.days).flatMap(\.entries).last?.timezone
        return EditContext(tripId: trip.id, tripTitle: detail?.trip?.title ?? trip.title, tripKind: detail?.trip?.kind ?? trip.kind, cruises: detail?.cruises ?? [],
                           defaultTz: defaultTz, suggestedTz: lastTz ?? defaultTz, isEditor: isEditor, isOwner: isOwner,
                           canEdit: isEditor && !locked(t), reload: { await load() })
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        if live.runningTrips.contains(trip.id)
            || (lockState != nil && !isArchived
                && DeviceInfo.offersLiveActivity(enabled: LiveActivityController.activitiesEnabled, isPad: DeviceInfo.isPad)) {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if live.runningTrips.contains(trip.id) {
                        Button("Vom Sperrbildschirm nehmen", systemImage: "xmark.rectangle") { Task { await live.stopLocal(tripId: trip.id) } }
                    } else if let state = lockState {
                        Button("Auf den Sperrbildschirm", systemImage: "lock.rectangle") {
                            Task {
                                do {
                                    try await live.startLocal(tripId: trip.id, tripTitle: detail?.trip?.title ?? trip.title, state: state)
                                } catch {
                                    actionError = LiveActivityController.activitiesEnabled
                                        ? "Sperrbildschirm: \(error.localizedDescription)"
                                        : "Live-Aktivitäten sind für Reisebuch in den iOS-Einstellungen ausgeschaltet."
                                }
                            }
                        }
                    }
                } label: {
                    Image(systemName: live.runningTrips.contains(trip.id) ? "lock.rectangle.fill" : "lock.rectangle")
                }
                .accessibilityLabel("Sperrbildschirm")
            }
        }
        // KI-Prüfung: auch im Ansichtsmodus und für Betrachter (gespeichertes Ergebnis).
        if AIFeatures(status: session.aiStatus, role: role).showReview, timeline != nil {
            ToolbarItem(placement: .topBarTrailing) {
                Button("🔍 Prüfen") { showTripReview = true }
            }
        }
        if isEditor, let timeline, locked(timeline) {
            ToolbarItem(placement: .topBarTrailing) {
                Button { confirmUnlock = true } label: { Image(systemName: "lock.fill") }
                    .accessibilityLabel("Bearbeiten entsperren")
            }
        }
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                ForEach(TripTab.menu(tabs)) { t in
                    Button(tabLabel(t), systemImage: t.systemImage) { tab = t }
                }
                Divider()
                Button("🆘 Notfall") { showEmergency = true }
                Button("🛂 Einreise") { showEntry = true }
                if ViewMode.showsInterview(role: role) { Button("💶 Kosten-Interview") { showInterview = true } }
                Button(reportBusy ? "Rückblick wird erstellt …" : "🖨️ Rückblick (PDF)") { Task { await makeReport() } }
                    .disabled(reportBusy)
                Button("📋 Als Vorlage") { showCopy = true }
                if canEditNow {
                    Divider()
                    Button("Reise bearbeiten", systemImage: "pencil") { showTripForm = true }
                    ForEach(detail?.cruises ?? []) { c in
                        Button("Kreuzfahrt \(c.shipName ?? "") bearbeiten", systemImage: "ferry") { cruiseToEdit = c }
                        Button("Reisetag hinzufügen (\(c.shipName ?? "Kreuzfahrt"))", systemImage: "calendar.badge.plus") {
                            cruiseForNewDay = c
                        }
                    }
                }
                if showsArchive {
                    Divider()
                    if isArchived {
                        Button("Aus dem Archiv", systemImage: "tray.and.arrow.up") { Task { await setArchived(false) } }
                    } else {
                        Button("Archivieren", systemImage: "archivebox") { Task { await setArchived(true) } }
                    }
                }
                if canEditNow && isOwner {
                    Divider()
                    Button("Reise löschen", systemImage: "trash", role: .destructive) { confirmDeleteTrip = true }
                }
            } label: {
                Image(systemName: "ellipsis.circle")
            }
            .accessibilityLabel("Weitere Aktionen")
        }
        if canEditNow && tab == .timeline {
            ToolbarItem(placement: .topBarTrailing) {
                Button { showNewItem = true } label: { Image(systemName: "plus") }
                    .accessibilityLabel("Eintrag hinzufügen")
            }
        }
    }

    /// Bearbeiter, Ablauf geladen und nicht im Ansichtsmodus gesperrt.
    private var canEditNow: Bool {
        guard isEditor, let timeline else { return false }
        return !locked(timeline)
    }

    /// Für mich archiviert (Detail vom Server, sonst Liste).
    private var isArchived: Bool { archivedNow ?? detail?.archived ?? trip.archived ?? false }

    /// „Archivieren“ bei vergangenen, „Aus dem Archiv“ bei archivierten Reisen (wie Trip.tsx).
    /// Letzter Tag der Reise (Ablauf, sonst Liste).
    private var lastDate: String? {
        timeline?.phases.flatMap(\.days).map(\.date).max() ?? trip.effectiveEndDate ?? trip.effectiveStartDate
    }

    /// Reise abgeschlossen (0.13.1): Band und Rückfrage beim Entsperren sagen das.
    private var isFinished: Bool { ViewMode.finished(lastDate: lastDate, today: Fmt.todayISO()) }

    private var showsArchive: Bool {
        let last = timeline?.phases.flatMap(\.days).last?.date ?? trip.effectiveEndDate ?? trip.effectiveStartDate
        return TripArchive.showsMenu(archived: isArchived, lastDate: last, today: Fmt.todayISO())
    }

    /// Sprung aus dem Bereit-Check (wie onGo in Trip.tsx).
    private func go(_ target: String?) {
        switch ReadinessLogic.jump(target, tabs: tabs) {
        case .interview: showInterview = true
        case .review: showTripReview = true
        case .entry: showEntry = true
        case .tab(let t): tab = t
        }
    }

    /// Suchtreffer dieser Reise zeigen, sobald der Ablauf da ist.
    private func openPendingHit() {
        guard let h = session.pendingHit, h.tripId == trip.id, let timeline else { return }
        session.pendingHit = nil
        if h.kind == "document" {
            docToOpen = h.id
            tab = .docs
        } else if let item = itemMap(timeline)[h.id] {
            hitItem = item
        }
    }

    /// Kurzbefehl „Notfall“ auf dem App-Symbol.
    private func openPendingEmergency() {
        guard session.pendingEmergencyTripId == trip.id else { return }
        session.pendingEmergencyTripId = nil
        showEmergency = true
    }

    /// Rückblick vom Server als PDF, danach das Teilen-Menü.
    private func makeReport() async {
        actionError = nil
        reportBusy = true
        defer { reportBusy = false }
        do {
            let html = try await session.call { try await $0.reportHTML(tripId: trip.id) }
            let url = try await ReportPDF().make(html: html, baseURL: session.client?.baseURL, title: detail?.trip?.title ?? trip.title)
            reportFile = SharedFile(url: url)
        } catch {
            actionError = "Rückblick: \(SaveError.text(error))"
        }
    }

    private func setArchived(_ value: Bool) async {
        actionError = nil
        do {
            try await session.archive([trip.id], value)
            archivedNow = value
        } catch {
            actionError = SaveError.text(error)
        }
    }

    /// Hinweis quittieren oder zurücknehmen; 404 heißt: nicht mehr aktuell, Ablauf neu laden.
    private func ack(_ key: String, _ ack: Bool) async {
        actionError = nil
        do {
            try await session.call { try await $0.ackWarning(tripId: trip.id, key: key, ack: ack) }
        } catch APIError.server(404, _) {
            // nicht mehr aktuell
        } catch {
            actionError = SaveError.text(error)
        }
        await load()
    }

    /// Eintrag aus dem Kontextmenü löschen (1.3.0).
    private func deleteItem(_ item: Item) async {
        actionError = nil
        do {
            try await session.call { try await $0.deleteItem(itemId: item.id) }
        } catch {
            actionError = SaveError.text(error)
        }
        await load()
    }

    private func deleteTrip() async {
        actionError = nil
        do {
            try await session.call { try await $0.deleteTrip(tripId: trip.id) }
            _ = try? await session.fetchTrips()
            dismiss()
        } catch {
            actionError = SaveError.text(error)
        }
    }

    /// Einträge in der Reihenfolge des Ablaufs, jeder einmal (für „Einträgen zuordnen“).
    private func itemOrder(_ t: Timeline) -> [String] {
        var seen = Set<String>()
        return t.phases.flatMap(\.days).flatMap(\.entries).map(\.itemId).filter { seen.insert($0).inserted }
    }

    private func itemTitles(_ t: Timeline) -> [String: String] {
        var result: [String: String] = [:]
        for e in t.phases.flatMap(\.days).flatMap(\.entries) { result[e.itemId] = e.item.title }
        return result
    }

    /// Mitteilung „Dokument gelesen“ angetippt: Vorschläge dieses Dokuments zeigen, sobald es in der Reise steht.
    private func openPendingDocument() {
        guard let id = session.pendingDocumentId, timeline != nil,
              detail?.attachments?.contains(where: { $0.id == id }) == true else { return }
        session.pendingDocumentId = nil
        reviewDoc = DocumentsView.ReviewTarget(id: id)
    }

    private func load() async {
        Task { lockState = await live.serverState(tripId: trip.id) }
        Task {
            if weather.isEmpty { weather = WeatherLogic.byDate(session.cachedWeather(tripId: trip.id)) }
            if let w = try? await session.fetchWeather(tripId: trip.id) { weather = WeatherLogic.byDate(w) }
        }
        if detail == nil { detail = session.cachedTripDetail(tripId: trip.id) }
        if let fresh = try? await session.fetchTripDetail(tripId: trip.id) { detail = fresh }
        defer { openPendingDocument() }
        do {
            timeline = try await session.fetchTimeline(tripId: trip.id)
            errorText = nil
            offlineSince = nil
        } catch is CancellationError {
            return
        } catch {
            if let cached = session.cachedTimeline(tripId: trip.id) {
                timeline = cached.value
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
        }
        now = Date()
    }
}

/// Was die Abschnitte zum Zeichnen brauchen: Zeitpunkt, Markierung, Hinweise, Rolle.
struct TimelineContext {
    let timeline: Timeline
    let now: Date
    let tripRole: String?
    let warningsByItem: [String: [TimelineWarning]]
    let reload: () async -> Void
    let edit: EditContext
    /// Live-Flugstatus je Eintrag (aus GET /trips/:id/flight-status).
    var live: [String: FlightLive] = [:]
    /// Live-Zugstatus je Eintrag (GET /trips/:id/train-status, 1.7.0).
    var trainLive: [String: TrainLive] = [:]
    /// Umstieg in den nächsten Zug je Eintrag (1.8.0).
    var transfers: [String: TrainTransfer] = [:]
    /// Live-Puffer bis zum nächsten festen Termin je Eintrag (1.9.0).
    var buffers: [String: LiveBuffer] = [:]
    /// Wetter je Datum (GET /trips/:id/weather).
    var weather: [String: DayWeather] = [:]
    /// „Zurück zum Schiff: los um 16:40 (35 min Fahrt)“ je Kreuzfahrt-Tag.
    var shipLines: [String: String] = [:]
    /// Gesetzt bei großer Breite: Eintrag als Formblatt öffnen statt in den Stapel zu schieben.
    var openEntry: ((TimelineEntry) -> Void)? = nil
    /// Kontextmenü am Eintrag (nur mit Bearbeiten-Recht).
    var editEntry: ((Item) -> Void)? = nil
    var deleteEntry: ((Item) -> Void)? = nil

    var defaultTz: String { timeline.defaultTimezone ?? "Europe/Zurich" }
    var nowElement: NowLogic.Element? { NowLogic.nowElement(timeline, now: now) }
    var today: String { NowLogic.today(in: defaultTz, now: now) }

    func isPast(_ e: TimelineEntry) -> Bool { NowLogic.entryEnd(e, defaultTz: defaultTz) < now }
    func isPast(_ d: CruiseDay) -> Bool { NowLogic.dayEnd(d, defaultTz: defaultTz) < now }
}

/// Dünne Linie mit Etikett „Jetzt · 14:32“, Uhrzeit in der Zone des folgenden Elements.
struct NowMarkerRow: View {
    static let rowID = "jetzt-markierung"
    static let color = Color(red: 0xd6 / 255, green: 0x33 / 255, blue: 0x6c / 255)
    let now: Date
    let timezone: String

    var body: some View {
        HStack(spacing: 8) {
            Text("Jetzt · \(NowLogic.clock(now, tz: timezone))")
                .font(.caption.bold())
                .foregroundStyle(.white)
                .padding(.horizontal, 8)
                .padding(.vertical, 2)
                .background(Capsule().fill(Self.color))
            Rectangle().fill(Self.color).frame(height: 2)
        }
        .listRowInsets(EdgeInsets(top: 2, leading: 12, bottom: 2, trailing: 12))
        .listRowBackground(Color.clear)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Jetzt, \(NowLogic.clock(now, tz: timezone))")
        .id(Self.rowID)
    }
}

// MARK: - Hinweise

struct WarningStyle {
    static func color(_ level: String) -> Color {
        switch level {
        case "error": return .red
        case "warning": return .orange
        default: return .blue
        }
    }

    static func icon(_ level: String) -> String {
        switch level {
        case "error": return "exclamationmark.octagon.fill"
        case "warning": return "exclamationmark.triangle.fill"
        default: return "info.circle.fill"
        }
    }

    static func rank(_ level: String) -> Int {
        switch level {
        case "error": return 0
        case "warning": return 1
        default: return 2
        }
    }
}

/// Band „Ansichtsmodus“ bzw. „Bearbeiten ist aktiv“ (wie in der Web-App).
private struct ViewModeRow: View {
    let locked: Bool
    var finished = false
    let onUnlock: () -> Void
    let onLock: () -> Void

    var body: some View {
        Section {
            if locked {
                VStack(alignment: .leading, spacing: 6) {
                    Label(ViewMode.bandText(finished: finished), systemImage: "lock.fill")
                        .font(.subheadline)
                    Button("Bearbeiten entsperren", action: onUnlock).font(.subheadline)
                }
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    Label("Bearbeiten ist aktiv. Bis du die App beendest.", systemImage: "lock.open.fill")
                        .font(.subheadline)
                    Button("Ansichtsmodus einschalten", action: onLock).font(.subheadline)
                }
            }
        }
        .listRowBackground(locked ? Color.secondary.opacity(0.12) : Color.green.opacity(0.12))
    }
}

private struct WarningsSection: View {
    let warnings: [TimelineWarning]
    let canAck: Bool
    let onAck: (String, Bool) async -> Void
    @State private var expanded: Bool?
    @State private var busyKey: String?
    @State private var ackExpanded = false

    private var open: [TimelineWarning] {
        warnings.filter { $0.ack == nil }.sorted { WarningStyle.rank($0.level) < WarningStyle.rank($1.level) }
    }
    private var acked: [TimelineWarning] { warnings.filter { $0.ack != nil } }

    private var worstLevel: String { open.first?.level ?? "info" }

    @ViewBuilder
    private func ackButton(_ w: TimelineWarning, ack: Bool) -> some View {
        if canAck, let key = w.key {
            if busyKey == key {
                ProgressView()
            } else {
                Button(ack ? "Quittieren" : "Quittierung zurücknehmen") {
                    Task {
                        busyKey = key
                        await onAck(key, ack)
                        busyKey = nil
                    }
                }
                .font(.caption)
                .buttonStyle(.borderless)
            }
        }
    }

    var body: some View {
        if !warnings.isEmpty {
            Section {
                DisclosureGroup(isExpanded: Binding(
                    get: { expanded ?? open.contains { $0.level == "error" } },
                    set: { expanded = $0 }
                )) {
                    if open.isEmpty {
                        Text("Keine offenen Hinweise.").foregroundStyle(.secondary)
                    }
                    ForEach(Array(open.enumerated()), id: \.offset) { _, w in
                        VStack(alignment: .leading, spacing: 4) {
                            WarningRow(warning: w)
                            ackButton(w, ack: true)
                        }
                    }
                    if !acked.isEmpty {
                        DisclosureGroup("Quittiert (\(acked.count))", isExpanded: $ackExpanded) {
                            ForEach(Array(acked.enumerated()), id: \.offset) { _, w in
                                VStack(alignment: .leading, spacing: 4) {
                                    WarningRow(warning: w).opacity(0.6)
                                    if let by = w.ack?.by {
                                        Text("quittiert von \(by)").font(.caption).foregroundStyle(.secondary)
                                    }
                                    ackButton(w, ack: false)
                                }
                            }
                        }
                    }
                } label: {
                    Label {
                        Text(open.count == 1 ? "1 Hinweis" : "\(open.count) Hinweise").bold()
                    } icon: {
                        Image(systemName: open.isEmpty ? "checkmark.circle.fill" : WarningStyle.icon(worstLevel))
                            .foregroundStyle(open.isEmpty ? Color.green : WarningStyle.color(worstLevel))
                    }
                }
            }
            .listRowBackground(open.isEmpty ? nil : WarningStyle.color(worstLevel).opacity(0.12))
        }
    }
}

struct WarningRow: View {
    let warning: TimelineWarning
    var compact = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: WarningStyle.icon(warning.level))
                .foregroundStyle(WarningStyle.color(warning.level))
                .font(compact ? .caption : .body)
            VStack(alignment: .leading, spacing: 2) {
                Text(warning.message)
                    .font(compact ? .caption : .subheadline)
                    .foregroundStyle(compact ? WarningStyle.color(warning.level) : .primary)
                if warning.personal == true {
                    Text("nur persönlich")
                        .font(.caption2.bold())
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1)
                        .background(Capsule().fill(Color.secondary.opacity(0.2)))
                }
            }
        }
    }
}

// MARK: - Abschnitte und Tage

private struct PhaseSection: View {
    let phase: TimelinePhase
    let context: TimelineContext

    var body: some View {
        let nowElement = context.nowElement
        Section {
            if phase.days.isEmpty {
                Text("Keine Einträge").foregroundStyle(.secondary)
            }
            ForEach(Array(phase.days.enumerated()), id: \.offset) { _, day in
                let keys = (day.cruiseDay.map { [NowLogic.dayKey($0)] } ?? []) + day.entries.map { NowLogic.entryKey($0) }
                let dayFuture = day.date > context.today
                // Markierung vor der Tagesüberschrift: wenn das erste Element eines künftigen Tages folgt, oder der
                // Kreuzfahrt-Tag selbst (Überschrift und Hafenkarte sind hier eine Zeile).
                let markerBeforeHeader = nowElement.map { el in
                    el.key == keys.first && (dayFuture || day.cruiseDay != nil)
                } ?? false
                if markerBeforeHeader, let el = nowElement {
                    NowMarkerRow(now: context.now, timezone: el.timezone)
                }
                DayHeaderRow(day: day, context: context, allPast: allPast(day, keys: keys))
                ForEach(Array(day.entries.enumerated()), id: \.offset) { _, entry in
                    let key = NowLogic.entryKey(entry)
                    if let el = nowElement, el.key == key, !(markerBeforeHeader && key == keys.first) {
                        NowMarkerRow(now: context.now, timezone: el.timezone)
                    }
                    entryLink(entry)
                        .contextMenu {
                            if context.edit.canEdit {
                                Button("Bearbeiten", systemImage: "pencil") { context.editEntry?(entry.item) }
                                Button("Löschen", systemImage: "trash", role: .destructive) { context.deleteEntry?(entry.item) }
                            }
                        }
                }
            }
        } header: {
            Text(phase.title)
        }
    }

    /// iPhone: in den Stapel; iPad: Formblatt über `openEntry`.
    @ViewBuilder
    private func entryLink(_ entry: TimelineEntry) -> some View {
        let row = EntryRow(entry: entry, warnings: context.warningsByItem[entry.itemId] ?? [],
                           live: entry.item.type == "flight" && entry.role != "end" && FlightLiveLogic.shows(context.live[entry.itemId], past: context.isPast(entry))
                              ? context.live[entry.itemId] : nil,
                           train: entry.item.type == "train" && entry.role != "end" && TrainLiveLogic.shows(context.trainLive[entry.itemId], past: context.isPast(entry))
                              ? context.trainLive[entry.itemId] : nil,
                           transfer: entry.item.type == "train" && entry.role != "end" && !context.isPast(entry) ? context.transfers[entry.itemId] : nil,
                           buffer: entry.role != "end" && !context.isPast(entry) ? context.buffers[entry.itemId] : nil)
            .opacity(context.isPast(entry) ? 0.45 : 1)
        if let open = context.openEntry {
            Button { open(entry) } label: {
                HStack {
                    row
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        } else {
            NavigationLink {
                ItemDetailView(item: entry.item, warnings: context.warningsByItem[entry.itemId] ?? [],
                               tripRole: context.tripRole, onChanged: context.reload, edit: context.edit,
                               live: context.live[entry.itemId])
            } label: {
                row
            }
        }
    }

    /// Alle Elemente des Tages vorbei (ohne Elemente: der Tag liegt vor heute).
    private func allPast(_ day: TimelineDay, keys: [String]) -> Bool {
        if keys.isEmpty { return day.date < context.today }
        let cdPast = day.cruiseDay.map(context.isPast) ?? true
        return cdPast && day.entries.allSatisfy(context.isPast)
    }
}

private struct DayHeaderRow: View {
    let day: TimelineDay
    let context: TimelineContext
    let allPast: Bool

    var body: some View {
        if let cd = day.cruiseDay {
            NavigationLink {
                CruiseDayDetailView(day: cd, edit: context.edit, weather: context.weather[day.date])
            } label: {
                VStack(alignment: .leading, spacing: 4) {
                    Text(Fmt.dayHeader(day.date)).font(.headline)
                        .opacity(allPast ? 0.45 : 1)
                    weatherLine
                    CruiseDaySummary(day: cd)
                        .opacity(context.isPast(cd) ? 0.45 : 1)
                    if let line = context.shipLines[cd.id] {
                        Text(line).font(.subheadline.bold()).foregroundStyle(.orange)
                    }
                }
                .padding(.vertical, 2)
            }
        } else {
            VStack(alignment: .leading, spacing: 2) {
                Text(Fmt.dayHeader(day.date))
                    .font(.headline)
                    .opacity(allPast ? 0.45 : 1)
                weatherLine
                if let w = context.weather[day.date], !WeatherLogic.detail(w).isEmpty {
                    Text("\(WeatherLogic.detail(w)) (Open-Meteo)").font(.caption2).foregroundStyle(.secondary)
                }
            }
            .padding(.top, 4)
        }
    }

    @ViewBuilder
    private var weatherLine: some View {
        if let w = context.weather[day.date] {
            Text(WeatherLogic.label(w)).font(.caption).foregroundStyle(.secondary)
        }
    }
}

struct CruiseDaySummary: View {
    let day: CruiseDay

    var body: some View {
        let kind = Labels.dayKind(day.kind)
        VStack(alignment: .leading, spacing: 4) {
            Text("\(kind.icon) \(kind.label)\(portText)")
                .font(.subheadline)
            let times = [day.arrival.map { "Ankunft \($0)" }, day.departure.map { "Abfahrt \($0)" }].compactMap { $0 }
            if !times.isEmpty {
                Text(times.joined(separator: " · "))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            HStack(spacing: 8) {
                if let allAboard = day.allAboard, !allAboard.isEmpty {
                    Text("Alle an Bord \(allAboard)")
                        .font(.subheadline.bold())
                        .foregroundStyle(.white)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(RoundedRectangle(cornerRadius: 6).fill(Color.orange))
                }
                if day.tender == true {
                    Text("Tenderhafen")
                        .font(.caption.bold())
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Capsule().strokeBorder(Color.secondary))
                }
            }
            if let ship = ShipClock.line(allAboard: day.allAboard, offset: day.shipOffset) {
                Text(ship).font(.subheadline.bold()).foregroundStyle(.orange)
            }
        }
    }

    private var portText: String {
        let parts = [day.portName, day.country].compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? "" : " · " + parts.joined(separator: ", ")
    }
}

// MARK: - Eintrag

private struct EntryRow: View {
    let entry: TimelineEntry
    let warnings: [TimelineWarning]
    var live: FlightLive? = nil
    var train: TrainLive? = nil
    var transfer: TrainTransfer? = nil
    var buffer: LiveBuffer? = nil

    private var item: Item { entry.item }

    var body: some View {
        let type = Labels.itemType(item.type)
        let place = Labels.placeLine(item)
        let subtitle = Labels.subtitle(item)
        HStack(alignment: .top, spacing: 10) {
            Text(entry.time ?? "")
                .font(.subheadline.monospacedDigit())
                .foregroundStyle(.secondary)
                .frame(width: 46, alignment: .leading)
            Text(type.icon).accessibilityLabel(type.label)
            VStack(alignment: .leading, spacing: 3) {
                Text(titleText).font(.body)
                if !place.isEmpty {
                    Text(place).font(.subheadline.bold())
                }
                if let live {
                    Text(FlightLiveLogic.line(live)).font(.caption.bold())
                        .foregroundStyle(FlightLiveLogic.isAlert(live) ? Color.red : Color.secondary)
                }
                if let train {
                    Text(TrainLiveLogic.line(train)).font(.caption.bold())
                        .foregroundStyle(TrainLiveLogic.isAlert(train) ? Color.red : Color.secondary)
                }
                if let transfer {
                    Text(TrainLiveLogic.transferLine(transfer)).font(.caption.bold())
                        .foregroundStyle(TrainLiveLogic.isTransferAlert(transfer) ? Color.red : Color.secondary)
                }
                if let buffer {
                    Text(LiveBufferLogic.line(buffer)).font(.caption.bold())
                        .foregroundStyle(LiveBufferLogic.isAlert(buffer) ? Color.red : Color.secondary)
                }
                if !subtitle.isEmpty {
                    Text(subtitle).font(.caption).foregroundStyle(.secondary)
                }
                ForEach(Array(roleWarnings.enumerated()), id: \.offset) { _, w in
                    WarningRow(warning: w, compact: true)
                }
            }
        }
        .padding(.vertical, 2)
    }

    /// Hinweise mit Rolle (start/end) nur beim passenden Auftritt des Eintrags zeigen.
    private var roleWarnings: [TimelineWarning] {
        warnings.filter { WarningPlacement.shows(warningRole: $0.role, entryRole: entry.role) }
    }

    private var titleText: String {
        if entry.role == "end" {
            let label = Labels.endLabel(item.type) ?? "Ende"
            return "\(label) · \(item.title)"
        }
        return item.title
    }
}

// ENDE TripTimelineView.swift
