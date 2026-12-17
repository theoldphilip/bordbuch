//
//  AppSession.swift
//  Reisebuch
//
//  Anmeldezustand der App. Token im Schlüsselbund, Server-Adresse und Anzeigename in UserDefaults.
//  Antwortet der Server irgendwo mit 401, ist das Token ungültig: lokal abmelden, Anmeldung zeigen.
//  Dazu der Zwischenspeicher für offline lesen (ResponseCache): erst Gespeichertes zeigen, dann vom Server laden.
//

import Foundation
import Observation

@Observable
final class AppSession {
    static let defaultServer = "http://172.16.10.1:8080"

    private enum Keys {
        static let server = "serverAddress"
        static let displayName = "displayName"
        static let placeLookup = "placeLookupAvailable"
        static let isAdmin = "isAdmin"
        static let userId = "userId"
        static let aiStatus = "aiStatus"
    }

    private(set) var serverAddress: String
    private(set) var displayName: String
    private(set) var token: String?
    /// Hinweis auf der Anmeldeseite, z. B. nach einem ungültigen Token.
    var loginNotice: String?
    /// Die letzte Anfrage an den Server scheiterte, weil er nicht erreichbar war (kein VPN, kein Netz).
    private(set) var isOffline = false
    /// Server bietet die Reisetag-Abfrage an (GET /api/ai/status); offline gilt der letzte bekannte Wert.
    private(set) var placeLookupAvailable: Bool
    /// Letzter bekannter Stand von GET /api/ai/status (offline gilt der gespeicherte).
    private(set) var aiStatus: AIStatus?
    /// Admin (aus Anmeldung bzw. GET /me); steuert die Admin-Bereiche der Einstellungen.
    private(set) var isAdmin: Bool
    /// Eigene Benutzer-ID (aus Anmeldung bzw. GET /me), z. B. für „du“ und „Reise verlassen“.
    private(set) var userId: String?
    /// Reisen, deren Ansichtsmodus aufgehoben ist; nur im Speicher, gilt bis zum Beenden der App.
    var unlockedTrips: Set<String> = []
    /// Zählt hoch, wenn die Reiseliste im Zwischenspeicher neu ist (die Liste zeigt sie dann).
    private(set) var tripsVersion = 0
    /// Reise, die geöffnet werden soll (Antippen des Widgets, reisebuch://trip/<id>); die Reiseliste setzt sie zurück.
    var pendingTripId: String?
    /// Reise, deren Notfall-Seite gleich offen sein soll (Kurzbefehl auf dem App-Symbol, 0.13.0).
    var pendingEmergencyTripId: String?
    /// Suchtreffer, den die geöffnete Reise zeigen soll (Eintrag oder Dokument).
    var pendingHit: SearchHit?
    /// Wird beim lokalen Abmelden gerufen (auch nach 401), z. B. um den Schalter für Mitteilungen zurückzusetzen.
    @ObservationIgnored var onLocalLogout: (() -> Void)?
    /// Wird gerufen, wenn neue Daten im Zwischenspeicher liegen (Erinnerungen am Ort neu planen).
    @ObservationIgnored var onCacheChanged: (() -> Void)?
    /// Dokumente offline (0.13.0).
    let offlineDocs = OfflineDocsController()

    var isLoggedIn: Bool { token != nil }

    init() {
        let defaults = UserDefaults.standard
        serverAddress = defaults.string(forKey: Keys.server) ?? Self.defaultServer
        displayName = defaults.string(forKey: Keys.displayName) ?? ""
        // 0.7.0: Token einmal in die Schlüsselbund-Gruppe der App Group umziehen (für die Teilen-Erweiterung).
        keychainMigration = Keychain.migrate()
        token = Keychain.readToken()
        placeLookupAvailable = defaults.bool(forKey: Keys.placeLookup)
        isAdmin = defaults.bool(forKey: Keys.isAdmin)
        userId = defaults.string(forKey: Keys.userId)
        aiStatus = defaults.data(forKey: Keys.aiStatus).flatMap { try? JSONDecoder().decode(AIStatus.self, from: $0) }
        if token != nil { SharedStore.save(server: serverAddress, displayName: displayName) }
    }

    /// Ergebnis des Umzugs ins Schlüsselbund der App Group (Einstellungen zeigen einen Fehler an).
    private(set) var keychainMigration: Keychain.Migration = .nothing
    /// Einstellungen öffnen (Mitteilung mit `url` /settings…), optional gleich einen Bereich.
    var openSettingsRequest = 0
    /// Mitteilung mit `url` "/": zur Reiseliste zurück (Posteingang).
    var openListRequest = 0
    /// Tastaturkürzel (1.3.0): ⌘N neue Reise, ⌘F Suche, ⌘R neu laden, ⌘1 … ⌘5 Reiter (Nummer in `tabShortcut`).
    var newTripRequest = 0
    var searchRequest = 0
    var reloadRequest = 0
    var tabShortcut = 0
    var tabShortcutRequest = 0
    var pendingSettingsSection: SettingsSection?
    /// Dokument, dessen Vorschläge geöffnet werden sollen (Antippen der Mitteilung „Dokument gelesen“).
    var pendingDocumentId: String?

    var client: APIClient? {
        guard let url = APIClient.normalizedBaseURL(serverAddress) else { return nil }
        return APIClient(baseURL: url, token: token)
    }

    func login(server: String, username: String, password: String) async throws {
        guard let url = APIClient.normalizedBaseURL(server) else { throw APIError.invalidAddress }
        let response = try await APIClient(baseURL: url, token: nil).login(username: username, password: password)
        guard Keychain.saveToken(response.token) else {
            throw APIError.other("Das Token konnte nicht im Schlüsselbund gespeichert werden.")
        }
        let address = url.absoluteString
        UserDefaults.standard.set(address, forKey: Keys.server)
        UserDefaults.standard.set(response.user.displayName, forKey: Keys.displayName)
        serverAddress = address
        displayName = response.user.displayName
        token = response.token
        loginNotice = nil
        isAdmin = response.user.isAdmin == true
        UserDefaults.standard.set(isAdmin, forKey: Keys.isAdmin)
        userId = response.user.id
        UserDefaults.standard.set(response.user.id, forKey: Keys.userId)
        SharedStore.save(server: address, displayName: response.user.displayName)
    }

    /// Abmelden am Server; scheitert das (offline), wird trotzdem lokal abgemeldet.
    func logout() async {
        if let client { try? await client.logout() }
        clearLocal()
    }

    /// Führt eine Anfrage aus und meldet bei 401 lokal ab. Merkt sich, ob der Server erreichbar war.
    func call<T>(_ work: (APIClient) async throws -> T) async throws -> T {
        guard let client else { throw APIError.invalidAddress }
        do {
            let result = try await work(client)
            isOffline = false
            return result
        } catch APIError.unauthorized {
            clearLocal()
            loginNotice = "Die Anmeldung ist nicht mehr gültig. Bitte neu anmelden."
            throw APIError.other("Die Anmeldung ist nicht mehr gültig.")
        } catch APIError.unreachable {
            isOffline = true
            throw APIError.unreachable
        }
    }

    /// Abmelden löscht Token und den ganzen Zwischenspeicher: Daten der Familie gehören dann nicht mehr aufs Gerät.
    private func clearLocal() {
        Keychain.deleteToken()
        SharedStore.clear()
        ResponseCache.clear()
        offlineDocs.clear()
        WidgetFeed.clear()
        QuickActions.update(trips: [])
        token = nil
        isAdmin = false
        userId = nil
        UserDefaults.standard.removeObject(forKey: Keys.isAdmin)
        UserDefaults.standard.removeObject(forKey: Keys.userId)
        onLocalLogout?()
    }

    // MARK: - KI-Status

    /// Benutzerdaten aus GET /me bzw. PATCH /me übernehmen.
    func applyMe(_ me: User) {
        isAdmin = me.isAdmin == true
        UserDefaults.standard.set(isAdmin, forKey: Keys.isAdmin)
        userId = me.id
        UserDefaults.standard.set(me.id, forKey: Keys.userId)
        if me.displayName != displayName {
            displayName = me.displayName
            UserDefaults.standard.set(displayName, forKey: Keys.displayName)
            SharedStore.save(server: serverAddress, displayName: displayName)
        }
    }

    func refreshAIStatus() async {
        if let me = try? await call({ try await $0.me() }) {
            applyMe(me)
        }
        guard let status = try? await call({ try await $0.aiStatus() }) else { return }

        aiStatus = status
        UserDefaults.standard.set(try? JSONEncoder().encode(status), forKey: Keys.aiStatus)
        placeLookupAvailable = status.placeLookup == true
        UserDefaults.standard.set(placeLookupAvailable, forKey: Keys.placeLookup)
    }

    // MARK: - Reisen und Abläufe mit Zwischenspeicher

    func cachedTrips() -> Cached<[TripSummary]>? {
        guard let entry = ResponseCache.load(ResponseCache.tripsFile),
              let trips = try? APIClient.decode([TripSummary].self, from: entry.data) else { return nil }
        return Cached(value: trips, savedAt: entry.savedAt)
    }

    /// Lädt die Reiseliste vom Server, speichert sie und räumt Abläufe gelöschter Reisen weg.
    func fetchTrips() async throws -> [TripSummary] {
        let result = try await call { try await $0.tripsRaw() }
        let previous = cachedTrips()?.value ?? []
        ResponseCache.save(result.data, as: ResponseCache.tripsFile)
        // Vom Server automatisch archiviert (1.4.0): Dateien wie beim Archivieren von Hand löschen.
        for id in AutoArchive.newlyArchived(old: previous, new: result.trips) {
            ResponseCache.removeTrip(id)
            offlineDocs.removeTrip(id)
        }
        // Archivierte Reisen werden nicht offline gehalten (0.12.0).
        ResponseCache.pruneTimelines(keeping: result.trips.filter { !TripArchive.isArchived($0) }.map(\.id))
        tripsVersion += 1
        refreshWidget()
        return result.trips
    }

    func cachedTimeline(tripId: String) -> Cached<Timeline>? {
        guard let entry = ResponseCache.load(ResponseCache.timelineFile(tripId)),
              let timeline = try? APIClient.decode(Timeline.self, from: entry.data) else { return nil }
        return Cached(value: timeline, savedAt: entry.savedAt)
    }

    func fetchTimeline(tripId: String) async throws -> Timeline {
        let result = try await call { try await $0.timelineRaw(tripId: tripId) }
        if keepsOffline(tripId) { ResponseCache.save(result.data, as: ResponseCache.timelineFile(tripId)) }
        refreshWidget()
        return result.timeline
    }

    /// Termine für das Widget aus dem Zwischenspeicher (laufende und kommende Reisen) neu zusammenstellen.
    func refreshWidget(now: Date = Date()) {
        guard isLoggedIn, let trips = cachedTrips()?.value else { return }
        let today = Fmt.todayISO()
        let pairs = trips.filter { TripArchive.isActive($0, today: today) }.compactMap { trip in
            cachedTimeline(tripId: trip.id).map { (trip: trip, timeline: $0.value) }
        }
        var live: [String: FlightLive] = [:]
        for (trip, _) in pairs {
            for (id, l) in cachedFlightStatus(tripId: trip.id)?.flights ?? [:] { live[id] = l }
        }
        WidgetFeed.publish(WidgetFeed.termine(pairs, now: now, live: live), now: now)
        QuickActions.update(trips: trips)
        onCacheChanged?()
    }

    func cachedFlightStatus(tripId: String) -> FlightStatusResponse? {
        guard let entry = ResponseCache.load(ResponseCache.flightStatusFile(tripId)) else { return nil }
        return try? APIClient.decode(FlightStatusResponse.self, from: entry.data)
    }

    /// Live-Flugstatus laden und speichern; danach Widget aktualisieren.
    @discardableResult
    func fetchFlightStatus(tripId: String) async throws -> FlightStatusResponse {
        let result = try await call { try await $0.flightStatusRaw(tripId: tripId) }
        if keepsOffline(tripId) { ResponseCache.save(result.data, as: ResponseCache.flightStatusFile(tripId)) }
        refreshWidget()
        return result.status
    }

    func cachedWeather(tripId: String) -> TripWeather? {
        guard let entry = ResponseCache.load(ResponseCache.weatherFile(tripId)) else { return nil }
        return try? APIClient.decode(TripWeather.self, from: entry.data)
    }

    func fetchWeather(tripId: String) async throws -> TripWeather {
        let result = try await call { try await $0.weatherRaw(tripId: tripId) }
        if keepsOffline(tripId) { ResponseCache.save(result.data, as: ResponseCache.weatherFile(tripId)) }
        return result.weather
    }

    func cachedTripDetail(tripId: String) -> TripDetail? {
        guard let entry = ResponseCache.load(ResponseCache.tripFile(tripId)) else { return nil }
        return try? APIClient.decode(TripDetail.self, from: entry.data)
    }

    /// Reise im Detail laden und speichern (Schiff und Kabine für Erinnerungen am Ort).
    @discardableResult
    func fetchTripDetail(tripId: String) async throws -> TripDetail {
        let result = try await call { try await $0.tripDetailRaw(tripId: tripId) }
        if keepsOffline(tripId) { ResponseCache.save(result.data, as: ResponseCache.tripFile(tripId)) }
        onCacheChanged?()
        return result.detail
    }

    /// Dateien einer Reise nur speichern, wenn sie nicht archiviert ist (laut gespeicherter Liste).
    func keepsOffline(_ tripId: String) -> Bool {
        cachedTrips()?.value.first(where: { $0.id == tripId }).map { !TripArchive.isArchived($0) } ?? true
    }

    func cachedEmergency(tripId: String) -> Cached<Emergency>? {
        guard let entry = ResponseCache.load(ResponseCache.emergencyFile(tripId)),
              let e = try? APIClient.decode(Emergency.self, from: entry.data) else { return nil }
        return Cached(value: e, savedAt: entry.savedAt)
    }

    /// Notfall-Seite laden und für offline speichern (0.13.0).
    @discardableResult
    func fetchEmergency(tripId: String) async throws -> Emergency {
        let result = try await call { try await $0.emergencyRaw(tripId: tripId) }
        if keepsOffline(tripId) { ResponseCache.save(result.data, as: ResponseCache.emergencyFile(tripId)) }
        return result.emergency
    }

    /// Laufende und kommende Reisen mit gespeichertem Ablauf (und Detail, falls vorhanden).
    func cachedActiveTrips(now: Date = Date()) -> [(trip: TripSummary, timeline: Timeline, detail: TripDetail?)] {
        guard isLoggedIn, let trips = cachedTrips()?.value else { return [] }
        let today = Fmt.todayISO()
        return trips.filter { TripArchive.isActive($0, today: today) }.compactMap { trip in
            cachedTimeline(tripId: trip.id).map { (trip: trip, timeline: $0.value, detail: cachedTripDetail(tripId: trip.id)) }
        }
    }

    /// Hintergrund-Aktualisierung: Liste, Abläufe und Details laufender und kommender Reisen neu laden.
    func refreshAll() async {
        guard isLoggedIn, let trips = try? await fetchTrips() else { return }
        await prefetchTimelines(for: trips)
    }

    /// Öffnet eine Reise aus einer URL reisebuch://trip/<id>; andere URLs öffnen nur die App.
    func handle(url: URL) {
        guard url.scheme == "reisebuch", url.host == "trip" else { return }
        let id = url.pathComponents.filter { $0 != "/" }.first
        if let id, !id.isEmpty { pendingTripId = id }
    }

    /// Lädt Abläufe und Details laufender und kommender Reisen vor, höchstens 5 Reisen gleichzeitig. Fehler bleiben still.
    func prefetchTimelines(for trips: [TripSummary], today: String? = nil) async {
        let today = today ?? Fmt.todayISO()
        let ids = TripArchive.activeIds(trips, today: today)
        await withTaskGroup(of: Void.self) { group in
            var next = 0
            func addNext() {
                guard next < ids.count else { return }
                let id = ids[next]
                next += 1
                group.addTask { [self] in
                    let timeline = try? await self.fetchTimeline(tripId: id)
                    _ = try? await self.fetchTripDetail(tripId: id)
                    _ = try? await self.fetchEmergency(tripId: id)
                    if let timeline, TimelineFlights.has(timeline) { _ = try? await self.fetchFlightStatus(tripId: id) }
                }
            }
            for _ in 0..<min(5, ids.count) { addNext() }
            while await group.next() != nil { addNext() }
        }
        // Dokumente der Reisen offline holen (nur WLAN, außer erlaubt).
        await offlineDocs.sync(session: self)
    }
}

nonisolated enum TimelineFlights {
    /// Enthält der Ablauf einen Flug?
    static func has(_ t: Timeline) -> Bool {
        t.phases.contains { $0.days.contains { $0.entries.contains { $0.item.type == "flight" } } }
    }
}

nonisolated enum TripDates {
    /// Vergangen ist eine Reise, deren letzter Tag vor heute liegt. Reisen ohne Daten zählen als kommend.
    static func isPast(_ t: TripSummary, today: String) -> Bool {
        guard let end = t.effectiveEndDate ?? t.effectiveStartDate else { return false }
        return String(end.prefix(10)) < today
    }
}

// ENDE AppSession.swift
