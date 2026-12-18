//
//  DetailViews.swift
//  Reisebuch
//
//  Detailansichten für Eintrag und Kreuzfahrt-Tag, dazu die Zusatzinfos mit Anruf-Links. Seit 0.6.0 mit „Bearbeiten“ und
//  „Löschen“ für Bearbeiter (nicht im Ansichtsmodus).
//

import SwiftUI

// MARK: - Eintrag

struct ItemDetailView: View {
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    /// Lokal veränderbar: Nach „Übernehmen“ der Reisetag-Abfrage oder dem Bearbeiten zeigt die Ansicht gleich den neuen Stand.
    @State private var item: Item
    let warnings: [TimelineWarning]
    let tripRole: String?
    let onChanged: () async -> Void
    let edit: EditContext?
    let live: FlightLive?
    @State private var showForm = false
    @State private var confirmDelete = false
    @State private var deleteError: String?
    @State private var deleting = false
    @State private var passItem: PassItem?
    @State private var passError: String?

    init(item: Item, warnings: [TimelineWarning], tripRole: String? = nil, onChanged: @escaping () async -> Void = {},
         edit: EditContext? = nil, live: FlightLive? = nil) {
        self.live = live
        _item = State(initialValue: item)
        self.warnings = warnings
        self.tripRole = tripRole
        self.onChanged = onChanged
        self.edit = edit
    }

    private var canEdit: Bool { edit?.canEdit == true }

    /// Bordkarten (.pkpass) an diesem Eintrag (0.13.0).
    private var walletPasses: [Attachment] {
        let tripId = item.tripId ?? edit?.tripId ?? ""
        return (session.cachedTripDetail(tripId: tripId)?.attachments ?? [])
            .filter { $0.allItemIds.contains(item.id) && WalletPass.isPass(filename: $0.filename, mime: $0.mime) }
    }

    /// Reisetag-Abfrage nur für Flug, Zug, Mietwagen, wenn der Server sie anbietet und man in der Reise bearbeiten darf.
    private var showsPlaceLookup: Bool {
        ["flight", "train", "car_rental"].contains(item.type)
            && session.placeLookupAvailable
            && (tripRole == "owner" || tripRole == "editor")
    }

    var body: some View {
        let type = Labels.itemType(item.type)
        let place = Labels.placeLine(item)
        Form {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(type.icon) \(type.label)").font(.subheadline).foregroundStyle(.secondary)
                    Text(item.title).font(.title3.bold())
                    if !place.isEmpty {
                        Text(place).font(.headline)
                    }
                }
                .padding(.vertical, 2)
            }
            let passes = walletPasses
            if !passes.isEmpty {
                Section {
                    ForEach(passes) { a in
                        Button("Zu Wallet hinzufügen", systemImage: "wallet.pass") {
                            Task {
                                do { passItem = PassItem(pass: try await WalletLoader.pass(a, session: session)) }
                                catch { passError = "Wallet: \(SaveError.text(error))" }
                            }
                        }
                    }
                    if let passError { Text(passError).foregroundStyle(.red) }
                }
            }

            if item.type == "flight", let live { LiveFlightSection(live: live) }

            if showsPlaceLookup {
                PlaceLookupSection(item: $item, onChanged: onChanged)
            }

            if !warnings.isEmpty {
                Section("Hinweise") {
                    ForEach(Array(warnings.enumerated()), id: \.offset) { _, w in
                        WarningRow(warning: w)
                    }
                }
            }

            Section("Zeit") {
                TimeRow(label: Labels.startLabel(item.type) ?? "Beginn", local: item.startLocal, tz: item.startTz)
                if let end = item.endLocal, !end.isEmpty {
                    TimeRow(label: Labels.endLabel(item.type) ?? "Ende", local: end, tz: item.endTz ?? item.startTz)
                }
            }

            MapSection(places: MapLinks.places(item))

            let booking = bookingRows
            if !booking.isEmpty {
                Section("Buchung") {
                    ForEach(booking, id: \.0) { label, value in
                        LabeledContent(label) { Text(value).textSelection(.enabled).multilineTextAlignment(.trailing) }
                    }
                }
            }

            let details = sortedDetails
            if !details.isEmpty {
                Section("Details") {
                    ForEach(details, id: \.0) { key, value in
                        if Labels.isPhoneDetail(key), let url = Fmt.telURL(value) {
                            LabeledContent(Labels.detailKey(key)) {
                                PhoneLink(number: value, url: url) { Text(value) }
                            }
                        } else {
                            LabeledContent(Labels.detailKey(key)) {
                                Text(Labels.detailValue(key: key, value: value))
                                    .textSelection(.enabled)
                                    .multilineTextAlignment(.trailing)
                            }
                        }
                    }
                }
            }

            InfoSection(infos: item.infos ?? [])

            if let notes = item.notes, !notes.isEmpty {
                Section("Notizen") {
                    Text(notes).textSelection(.enabled)
                }
            }

            if canEdit {
                Section {
                    if let deleteError {
                        Label(deleteError, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                    }
                    Button(role: .destructive) { confirmDelete = true } label: {
                        if deleting { ProgressView() } else { Text("Eintrag löschen") }
                    }
                    .disabled(deleting)
                }
            }
        }
        .navigationTitle(type.label)
        .sheet(item: $passItem) { p in AddPassSheet(pass: p.pass) }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if canEdit {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Bearbeiten") { showForm = true }
                }
            }
        }
        .sheet(isPresented: $showForm) {
            if let edit {
                ItemFormView(ctx: edit, item: item) { saved in item = saved }
            }
        }
        .confirmationDialog("„\(item.title)“ wirklich löschen?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Löschen", role: .destructive) { Task { await deleteItem() } }
        } message: {
            Text("Angehängte Dokumente werden mit gelöscht.")
        }
    }

    private func deleteItem() async {
        deleteError = nil
        deleting = true
        defer { deleting = false }
        do {
            try await session.call { try await $0.deleteItem(itemId: item.id) }
            await onChanged()
            dismiss()
        } catch {
            deleteError = SaveError.text(error)
        }
    }

    private var bookingRows: [(String, String)] {
        var rows: [(String, String)] = []
        if let v = item.location, !v.isEmpty { rows.append(("Ort", v)) }
        if let v = item.provider, !v.isEmpty { rows.append(("Anbieter", v)) }
        if let v = item.confirmation, !v.isEmpty { rows.append(("Buchungsnummer", v)) }
        if let cost = item.cost {
            rows.append(("Preis", Fmt.money(cost, item.currency)))
            rows.append(("Zahlung", Labels.payment(item.paymentStatus)))
            if item.paymentStatus == "deposit", let paid = item.paidAmount {
                rows.append(("Angezahlt", Fmt.money(paid, item.currency)))
            }
        } else if let marker = CostMarker.text(item.details?.raw) {
            rows.append(("Preis", marker))
        }
        if let due = item.dueDate, !due.isEmpty { rows.append(("Fällig", Fmt.local(due))) }
        return rows
    }

    /// Ortsfelder stehen schon oben; die übrigen Details in fester Reihenfolge, Unbekanntes alphabetisch dahinter.
    private var sortedDetails: [(String, String)] {
        let order = ["airline", "flightNumber", "trainNumber", "from", "to", "terminal", "checkinDesk", "gate", "baggageBelt",
                     "platform", "desk", "seat", "cabin", "mode", "carClass", "returnLocation", "room", "breakfast", "lot",
                     "plate", "shuttle", "meetingPoint", "bookedVia", "guests", "country", "address", "phone"]
        let money: Set<String> = Set(["paymentStatus", "paidAmount", "dueDate"]).union(CostMarker.keys)
        let entries = item.detailMap.filter { !$0.value.trimmingCharacters(in: .whitespaces).isEmpty && !money.contains($0.key) }
        return entries.sorted { a, b in
            let ia = order.firstIndex(of: a.key) ?? Int.max
            let ib = order.firstIndex(of: b.key) ?? Int.max
            return ia == ib ? a.key < b.key : ia < ib
        }.map { ($0.key, $0.value) }
    }
}

private struct TimeRow: View {
    let label: String
    let local: String
    let tz: String?

    var body: some View {
        LabeledContent(label) {
            VStack(alignment: .trailing, spacing: 2) {
                Text(Fmt.local(local))
                if let zone = Fmt.zoneLabel(tz, on: local) {
                    Text(zone).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
    }
}

/// Abschnitt „Live-Flugstatus“ im Detail eines Flugs.
private struct LiveFlightSection: View {
    let live: FlightLive

    var body: some View {
        Section("Live-Flugstatus") {
            if live.checkedAt == nil, let e = live.error {
                Text(e).foregroundStyle(.secondary)
            } else {
                LabeledContent("Status") {
                    Text(FlightLiveLogic.state(live)).bold().foregroundStyle(FlightLiveLogic.isAlert(live) ? Color.red : Color.primary)
                }
                row("Abflug geplant", FlightLiveLogic.clock(live.depScheduled))
                row("Abflug neu", FlightLiveLogic.clock(live.depRevised).flatMap { $0 == FlightLiveLogic.clock(live.depScheduled) ? nil : $0 })
                row("Ankunft geplant", FlightLiveLogic.clock(live.arrScheduled))
                row("Ankunft neu", FlightLiveLogic.clock(live.arrRevised).flatMap { $0 == FlightLiveLogic.clock(live.arrScheduled) ? nil : $0 })
                row("Terminal", live.terminal)
                row("Schalter", live.checkinDesk)
                row("Gate", live.gate)
                row("Kofferband", live.baggageBelt)
                row("Ankunftsterminal", live.arrTerminal)
                if let e = live.error { Text(e).font(.caption).foregroundStyle(.secondary) }
                Text("Stand \(FlightLiveLogic.checkedClock(live.checkedAt)) · Flugdaten: AeroDataBox").font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder
    private func row(_ label: String, _ value: String?) -> some View {
        if let v = value, !v.isEmpty { LabeledContent(label, value: v) }
    }
}

// MARK: - Kreuzfahrt-Tag

struct CruiseDayDetailView: View {
    @Environment(\.dismiss) private var dismiss
    let day: CruiseDay
    var edit: EditContext? = nil
    var weather: DayWeather? = nil
    @State private var showForm = false

    /// Kreuzfahrt, zu der der Tag gehört (zum Bearbeiten nötig).
    private var cruise: CruiseSummary? {
        edit?.cruises.first { $0.id == day.cruiseId } ?? edit?.cruises.first { ($0.days ?? []).contains { $0.id == day.id } }
    }

    var body: some View {
        let kind = Labels.dayKind(day.kind)
        Form {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(kind.icon) \(kind.label)").font(.subheadline).foregroundStyle(.secondary)
                    Text(Fmt.local(day.date)).font(.title3.bold())
                    if let port = day.portName, !port.isEmpty {
                        Text([port, day.country].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", "))
                            .font(.headline)
                    }
                }
                .padding(.vertical, 2)
            }

            Section("Zeiten (Ortszeit)") {
                if let v = day.arrival, !v.isEmpty { LabeledContent("Ankunft", value: v) }
                if let v = day.departure, !v.isEmpty { LabeledContent("Abfahrt", value: v) }
                if let v = day.allAboard, !v.isEmpty {
                    LabeledContent("Alle an Bord") {
                        Text(v).bold().foregroundStyle(.orange)
                    }
                }
                if let ship = ShipClock.line(allAboard: day.allAboard, offset: day.shipOffset) {
                    Text(ship).bold().foregroundStyle(.orange)
                }
                if day.tender == true { LabeledContent("Hafen", value: "Tenderhafen") }
                if let zone = Fmt.zoneLabel(day.timezone, on: day.date) {
                    LabeledContent("Zeitzone", value: zone)
                }
            }

            MapSection(places: MapLinks.places(day))

            if let w = weather {
                Section("Wetter") {
                    Text(WeatherLogic.label(w))
                    if !WeatherLogic.detail(w).isEmpty { Text(WeatherLogic.detail(w)).foregroundStyle(.secondary) }
                    Text("Quelle: Open-Meteo").font(.caption2).foregroundStyle(.secondary)
                }
            }

            InfoSection(infos: day.infos ?? [])

            if let notes = day.notes, !notes.isEmpty {
                Section("Notizen") { Text(notes).textSelection(.enabled) }
            }
        }
        .navigationTitle(kind.label)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if edit?.canEdit == true, cruise != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Bearbeiten") { showForm = true }
                }
            }
        }
        .sheet(isPresented: $showForm, onDismiss: {}) {
            if let edit, let cruise {
                // Nach dem Speichern oder Löschen zurück zum Ablauf, der den neuen Stand zeigt.
                CruiseDayFormView(cruise: cruise, day: day, ctx: EditContext(
                    tripId: edit.tripId, tripTitle: edit.tripTitle, tripKind: edit.tripKind, cruises: edit.cruises, defaultTz: edit.defaultTz,
                    suggestedTz: edit.suggestedTz, isEditor: edit.isEditor, isOwner: edit.isOwner, canEdit: edit.canEdit,
                    reload: { await edit.reload(); dismiss() }))
            }
        }
    }
}

// MARK: - Zusatzinfos

struct InfoSection: View {
    let infos: [Info]

    var body: some View {
        if !infos.isEmpty {
            Section("Zusatzinfos") {
                ForEach(Array(infos.enumerated()), id: \.offset) { _, info in
                    InfoRow(info: info)
                }
            }
        }
    }
}

private struct InfoRow: View {
    let info: Info

    private var needsCheck: Bool { info.source == "ai" || info.source == "web" }

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                if info.kind == "emergency" {
                    Image(systemName: "staroflife.fill").foregroundStyle(.red)
                }
                Text(info.label).font(.subheadline).foregroundStyle(.secondary)
                if needsCheck {
                    Text("bitte prüfen")
                        .font(.caption2.bold())
                        .foregroundStyle(.orange)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1)
                        .background(Capsule().strokeBorder(Color.orange))
                }
            }
            value
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder private var value: some View {
        switch info.kind {
        case "phone", "emergency":
            if let url = Fmt.telURL(info.value) {
                PhoneLink(number: info.value, url: url) { Label(info.value, systemImage: "phone.fill") }
            } else {
                Text(info.value)
            }
        case "email":
            let address = info.value.trimmingCharacters(in: .whitespaces)
            if let url = URL(string: "mailto:\(address)") {
                Link(destination: url) { Label(address, systemImage: "envelope.fill") }
            } else {
                Text(info.value)
            }
        case "link":
            if let url = linkURL(info.value) {
                Link(destination: url) { Label(info.value, systemImage: "link") }
            } else {
                Text(info.value)
            }
        default:
            Text(info.value).textSelection(.enabled)
        }
    }

    private func linkURL(_ text: String) -> URL? {
        let t = text.trimmingCharacters(in: .whitespaces)
        let lower = t.lowercased()
        let full = lower.hasPrefix("http://") || lower.hasPrefix("https://") ? t : "https://" + t
        guard let url = URL(string: full), url.host() != nil else { return nil }
        return url
    }
}

// ENDE DetailViews.swift
