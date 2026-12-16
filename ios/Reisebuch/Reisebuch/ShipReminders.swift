//
//  ShipReminders.swift
//  Reisebuch
//
//  „Zurück zum Schiff“ (Auftrag 0.11.0): An Hafentagen rechtzeitig warnen, wenn Entfernung und Fahrzeit zum Schiff knapp werden.
//  „⚓ Zurück zum Schiff: in 15 min los.“ / „35 min Fahrt (Auto), Alle an Bord 17:30.“ Rechnung wie die Losgeh-Erinnerung (0.10.0), dazu
//  zwischen Ankunft und Alle an Bord der Dienst für wesentliche Ortswechsel (nur mit Standort „Immer“). Der Standort verlässt das iPhone nie.
//  `SchiffAuswahl` und `SchiffRechnung` sind reine Funktionen, getestet in ShipPackingTests.
//

import CoreLocation
import Foundation
import MapKit
import Observation
import UserNotifications

// MARK: - Auswahl (rein)

struct SchiffZiel: Equatable, Identifiable {
    /// `schiff-<tag-id>`
    let id: String
    let dayId: String
    let tripId: String
    let port: String
    let suche: [OrtSuchtext]
    let allAboard: Date
    let tender: Bool
    /// Ab hier ist man an Land (Ankunft, sonst Tagesbeginn).
    let ab: Date
    let tz: String
    /// Bordzeit minus Ortszeit (0.13.0); nur für die Texte, gerechnet wird in Ortszeit.
    var shipOffset: Int? = nil
}

enum SchiffAuswahl {
    static let prefix = "schiff-"

    /// Hafentage (und Einschiffung) von heute in der Zone des Hafens, bis Alle an Bord. Ohne Alle an Bord: Abfahrt minus 30 min.
    static func ziele(_ trips: [(trip: TripSummary, timeline: Timeline, detail: TripDetail?)], now: Date) -> [SchiffZiel] {
        var result: [SchiffZiel] = []
        for (trip, timeline, _) in trips {
            let defaultTz = timeline.defaultTimezone ?? "Europe/Zurich"
            for phase in timeline.phases {
                for day in phase.days {
                    guard let cd = day.cruiseDay, cd.kind == "port" || cd.kind == "embarkation",
                          let z = ziel(cd, trip: trip, defaultTz: defaultTz), z.allAboard > now,
                          NowLogic.today(in: z.tz, now: now) == cd.date, !result.contains(where: { $0.id == z.id }) else { continue }
                    result.append(z)
                }
            }
        }
        return result.sorted { $0.allAboard < $1.allAboard }
    }

    static func ziel(_ cd: CruiseDay, trip: TripSummary, defaultTz: String) -> SchiffZiel? {
        let tz = cd.timezone ?? defaultTz
        let aa: Date
        if let t = clean(cd.allAboard), let d = NowLogic.instant("\(cd.date)T\(t)", tz: tz) {
            aa = d
        } else if let t = clean(cd.departure), let d = NowLogic.instant("\(cd.date)T\(t)", tz: tz) {
            aa = d.addingTimeInterval(-30 * 60)
        } else {
            return nil
        }
        guard let port = clean(cd.portName) else { return nil }
        let land = clean(cd.country).map { ", \($0)" } ?? ""
        let start = clean(cd.arrival).flatMap { NowLogic.instant("\(cd.date)T\($0)", tz: tz) }
            ?? NowLogic.instant(cd.date, tz: tz, dateOnlyAsEnd: false) ?? aa
        return SchiffZiel(id: "\(prefix)\(cd.id)", dayId: cd.id, tripId: trip.id, port: port,
                          suche: [OrtSuchtext(art: .ort, text: "Cruise Terminal \(port)\(land)"), OrtSuchtext(art: .ort, text: "Hafen \(port)\(land)")],
                          allAboard: aa, tender: cd.tender == true, ab: start, tz: tz, shipOffset: cd.shipOffset)
    }

    /// Ortsdienst nur zwischen Ankunft und Alle an Bord.
    static func aktiv(_ ziele: [SchiffZiel], now: Date) -> Bool {
        ziele.contains { now >= $0.ab && now < $0.allAboard }
    }

    private static func clean(_ s: String?) -> String? {
        guard let t = s?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return nil }
        return t
    }
}

// MARK: - Rechnung (rein)

enum SchiffRechnung {
    enum Ergebnis: Equatable {
        case planen(losgehen: Date, mitteilung: Date)
        /// Losgehen ist vorbei, Alle an Bord noch nicht: sofort warnen.
        case sofort(losgehen: Date)
        /// Näher als 500 m am Hafen.
        case zuNah
        /// Alle an Bord ist vorbei.
        case vorbei
    }

    static let naheGrenze: Double = 500
    static let tenderZuschlag = 30
    static let sofortAbstand: TimeInterval = 20 * 60

    /// Losgehen = Alle an Bord − (Puffer + Tender) mit Zeitbedarf − Fahrzeit; Mitteilung = Losgehen − Vorlauf.
    static func rechne(allAboard: Date, puffer: Int, tender: Bool, fahrzeit: TimeInterval, pace: UserPace?, lead: Int,
                       distanz: Double, now: Date) -> Ergebnis {
        if distanz < naheGrenze { return .zuNah }
        if allAboard <= now { return .vorbei }
        let p = pace ?? UserPace(enabled: false, factor: 1, extraMinutes: 0)
        let vorlauf = PaceLogic.personal(puffer + (tender ? tenderZuschlag : 0), p)
        let losgehen = allAboard.addingTimeInterval(-TimeInterval(vorlauf * 60) - fahrzeit)
        if losgehen <= now { return .sofort(losgehen: losgehen) }
        let mitteilung = max(losgehen.addingTimeInterval(-TimeInterval(lead * 60)), now.addingTimeInterval(5))
        return .planen(losgehen: losgehen, mitteilung: mitteilung)
    }

    /// Die Sofort-Warnung höchstens einmal je 20 min.
    static func darfSofort(zuletzt: Date?, now: Date) -> Bool {
        guard let zuletzt else { return true }
        return now.timeIntervalSince(zuletzt) >= sofortAbstand
    }

    static func modusKurz(_ mode: String, fallback: Bool) -> String {
        if fallback { return "Auto, ÖV ohne Ergebnis" }
        switch mode {
        case "transit": return "ÖV"
        case "walk": return "zu Fuß"
        default: return "Auto"
        }
    }

    static func texte(ziel: SchiffZiel, fahrzeit: TimeInterval, mode: String, fallback: Bool, lead: Int, sofort: Bool)
        -> (title: String, body: String) {
        let min = LosgehRechnung.minuten(fahrzeit)
        let aa = ShipClock.both(NowLogic.clock(ziel.allAboard, tz: ziel.tz), offset: ziel.shipOffset)
        let tender = ziel.tender ? " Tender: 30 min mehr eingerechnet." : ""
        if sofort {
            return ("⚠️ Jetzt los zum Schiff", "\(min) min Fahrt (\(modusKurz(mode, fallback: fallback))), Alle an Bord \(aa).\(tender)")
        }
        return ("⚓ Zurück zum Schiff: in \(lead) min los.", "\(min) min Fahrt (\(modusKurz(mode, fallback: fallback))), Alle an Bord \(aa).\(tender)")
    }

    /// Zeile im Ablauf: „Zurück zum Schiff: los um 16:40 (35 min Fahrt)“
    static func zeile(losgehen: Date, fahrzeit: TimeInterval, tz: String) -> String {
        "Zurück zum Schiff: los um \(NowLogic.clock(losgehen, tz: tz)) (\(LosgehRechnung.minuten(fahrzeit)) min Fahrt)"
    }
}

// MARK: - Planen

@Observable
final class ShipReminderController: NSObject, CLLocationManagerDelegate {
    private enum Keys {
        static let on = "shipOn"
        static let buffer = "shipBuffer"
        static let lastNow = "shipLastSofort"
    }

    static let buffers = [15, 30, 45, 60]

    let session: AppSession
    let losgeh: LosgehController
    /// Standard an (sobald die Losgeh-Erinnerung an ist).
    private(set) var isOn: Bool
    var puffer: Int { didSet { UserDefaults.standard.set(puffer, forKey: Keys.buffer); schedulePlan() } }
    /// Zeilen für den Ablauf je Kreuzfahrt-Tag.
    private(set) var lines: [String: String] = [:]
    private(set) var always: Bool = false
    private(set) var monitoring = false

    @ObservationIgnored private let manager = CLLocationManager()
    @ObservationIgnored private var debounce: Task<Void, Never>?
    @ObservationIgnored private var planning = false
    @ObservationIgnored private var replan = false

    init(session: AppSession, losgeh: LosgehController) {
        self.session = session
        self.losgeh = losgeh
        let d = UserDefaults.standard
        isOn = d.object(forKey: Keys.on) == nil ? true : d.bool(forKey: Keys.on)
        puffer = d.object(forKey: Keys.buffer) == nil ? 30 : d.integer(forKey: Keys.buffer)
        super.init()
        manager.delegate = self
        always = manager.authorizationStatus == .authorizedAlways
    }

    var active: Bool { isOn && losgeh.isOn }

    func setOn(_ on: Bool) {
        isOn = on
        UserDefaults.standard.set(on, forKey: Keys.on)
        if on { schedulePlan() } else { Task { await removeAll() }; stopMonitoring(); lines = [:] }
    }

    /// „Auch bei geschlossener App“: Standort „Immer“ anfragen (iOS fragt nur, wenn „Beim Verwenden“ schon erteilt ist).
    func requestAlways() {
        manager.requestAlwaysAuthorization()
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        always = manager.authorizationStatus == .authorizedAlways
        schedulePlan()
    }

    /// Wesentlicher Ortswechsel (auch im Hintergrund): neu rechnen.
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let last = locations.last else { return }
        Task { await plan(location: last) }
    }

    func reset() {
        lines = [:]
        stopMonitoring()
        Task { await removeAll() }
    }

    func schedulePlan() {
        guard active else { return }
        debounce?.cancel()
        debounce = Task {
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            await plan(location: nil)
        }
    }

    /// location nil = letzter bekannter Standort.
    func plan(location: CLLocation?) async {
        if planning { replan = true; return }
        planning = true
        defer { planning = false }
        repeat {
            replan = false
            await planOnce(location: location ?? manager.location, now: Date())
        } while replan
    }

    private func planOnce(location: CLLocation?, now: Date) async {
        guard active, session.isLoggedIn else { stopMonitoring(); return }
        let ziele = SchiffAuswahl.ziele(session.cachedActiveTrips(now: now), now: now)
        // Ortsdienst nur zwischen Ankunft und Alle an Bord, nur mit „Immer“.
        if always && SchiffAuswahl.aktiv(ziele, now: now) { startMonitoring() } else { stopMonitoring() }
        guard let here = location else { lines = [:]; return }
        let pace = UserDefaults.standard.data(forKey: "lastPace").flatMap { try? JSONDecoder().decode(UserPace.self, from: $0) }
        let e = losgeh.einstellung
        var cache = OrtSuche.loadCache()
        var newLines: [String: String] = [:]
        var requests: [UNNotificationRequest] = []
        var lastSofort = (UserDefaults.standard.dictionary(forKey: Keys.lastNow) as? [String: Double]) ?? [:]
        for z in ziele {
            guard let hit = await OrtSuche.finde(z.suche, cache: &cache, now: now), let c = hit.coordinate else { continue }
            let target = CLLocation(latitude: c.latitude, longitude: c.longitude)
            guard let eta = await Self.eta(from: here, to: target, mode: e.mode) else { continue }
            let result = SchiffRechnung.rechne(allAboard: z.allAboard, puffer: puffer, tender: z.tender, fahrzeit: eta.time, pace: pace,
                                               lead: e.lead, distanz: here.distance(from: target), now: now)
            let content = UNMutableNotificationContent()
            content.sound = .default
            content.userInfo = ["url": "/trips/\(z.tripId)"]
            switch result {
            case let .planen(losgehen, mitteilung):
                newLines[z.dayId] = SchiffRechnung.zeile(losgehen: losgehen, fahrzeit: eta.time, tz: z.tz)
                let t = SchiffRechnung.texte(ziel: z, fahrzeit: eta.time, mode: e.mode, fallback: eta.fallback, lead: e.lead, sofort: false)
                content.title = t.title
                content.body = t.body
                let comps = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: mitteilung)
                requests.append(UNNotificationRequest(identifier: z.id, content: content,
                                                      trigger: UNCalendarNotificationTrigger(dateMatching: comps, repeats: false)))
            case let .sofort(losgehen):
                newLines[z.dayId] = SchiffRechnung.zeile(losgehen: losgehen, fahrzeit: eta.time, tz: z.tz)
                let zuletzt = lastSofort[z.id].map { Date(timeIntervalSince1970: $0) }
                if SchiffRechnung.darfSofort(zuletzt: zuletzt, now: now) {
                    let t = SchiffRechnung.texte(ziel: z, fahrzeit: eta.time, mode: e.mode, fallback: eta.fallback, lead: e.lead, sofort: true)
                    content.title = t.title
                    content.body = t.body
                    requests.append(UNNotificationRequest(identifier: "\(z.id)-jetzt", content: content,
                                                          trigger: UNTimeIntervalNotificationTrigger(timeInterval: 1, repeats: false)))
                    lastSofort[z.id] = now.timeIntervalSince1970
                }
            case .zuNah, .vorbei:
                break
            }
        }
        OrtSuche.saveCache(cache)
        UserDefaults.standard.set(lastSofort, forKey: Keys.lastNow)
        await removeAll(keepingNow: true)
        let center = UNUserNotificationCenter.current()
        for r in requests { try? await center.add(r) }
        lines = newLines
    }

    private func startMonitoring() {
        guard !monitoring, CLLocationManager.significantLocationChangeMonitoringAvailable() else { return }
        manager.startMonitoringSignificantLocationChanges()
        monitoring = true
    }

    private func stopMonitoring() {
        guard monitoring else { return }
        manager.stopMonitoringSignificantLocationChanges()
        monitoring = false
    }

    /// Geplante `schiff-*` entfernen (zugestellte Sofort-Warnungen bleiben sichtbar).
    private func removeAll(keepingNow: Bool = false) async {
        let center = UNUserNotificationCenter.current()
        let ids = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(SchiffAuswahl.prefix) }
        center.removePendingNotificationRequests(withIdentifiers: ids)
    }

    private static func eta(from: CLLocation, to: CLLocation, mode: String) async -> (time: TimeInterval, fallback: Bool)? {
        func request(_ type: MKDirectionsTransportType) async -> TimeInterval? {
            let r = MKDirections.Request()
            r.source = MKMapItem(location: from, address: nil)
            r.destination = MKMapItem(location: to, address: nil)
            r.transportType = type
            return try? await MKDirections(request: r).calculateETA().expectedTravelTime
        }
        switch mode {
        case "transit":
            if let t = await request(.transit) { return (t, false) }
            return await request(.automobile).map { ($0, true) }
        case "walk":
            return await request(.walking).map { ($0, false) }
        default:
            return await request(.automobile).map { ($0, false) }
        }
    }
}

// ENDE ShipReminders.swift
