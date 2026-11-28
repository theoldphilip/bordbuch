//
//  LosgehReminders.swift
//  Reisebuch
//
//  Losgeh-Erinnerung (Auftrag 0.10.0): „🚶 In 10 min los: Flughafen Zürich, 32 min mit dem Auto.“ Ziele der nächsten 12 h aus dem
//  Offline-Cache, Fahrzeit mit MKDirections vom aktuellen Standort, lokale Mitteilung mit Zeit-Trigger (`los-*`). Der Standort verlässt
//  das iPhone nie. Auswahl (`LosgehAuswahl`) und Rechnung (`LosgehRechnung`) sind reine Funktionen, getestet in LiveTests.
//

import CoreLocation
import Foundation
import MapKit
import Observation
import UserNotifications

// MARK: - Einstellungen

nonisolated struct LosgehEinstellung: Equatable {
    /// auto, transit, walk
    var mode = "auto"
    /// Minuten zwischen Mitteilung und Losgehen.
    var lead = 10
    /// „Am Flughafen sein“ vor Abflug, in Stunden.
    var airportHours = 2.0

    static let modes: [(id: String, label: String)] = [("auto", "Auto"), ("transit", "ÖV"), ("walk", "zu Fuß")]
    static let leads = [5, 10, 15, 20]
    static let airportChoices: [Double] = [1, 1.5, 2, 3]

    static func modeText(_ mode: String) -> String {
        switch mode {
        case "transit": return "mit ÖV"
        case "walk": return "zu Fuß"
        default: return "mit dem Auto"
        }
    }

    static func hoursText(_ h: Double) -> String {
        (h == h.rounded() ? String(Int(h)) : String(h).replacingOccurrences(of: ".", with: ",")) + " h"
    }
}

// MARK: - Auswahl (rein)

struct LosgehZiel: Equatable, Identifiable {
    /// `los-<eintrag-id>` bzw. `los-day-<tag-id>`; zugleich Kennung der Mitteilung.
    let id: String
    let tripId: String
    /// Kurz für die Mitteilung, z. B. „LX 1726“ oder der Titel.
    let titel: String
    let symbol: String
    let suche: [OrtSuchtext]
    /// „am Flughafen sein“, „am Bahnhof sein“ …
    let dortLabel: String
    /// Zeitpunkt des Anlasses (Abflug, Abfahrt, Beginn …).
    let beginn: Date
    /// Bis wann man dort sein soll.
    let dortSein: Date
    let tz: String
}

enum LosgehAuswahl {
    static let horizont: TimeInterval = 12 * 3600
    static let prefix = "los-"

    /// Ziele mit Beginn in den nächsten 12 h, nach „dort sein“ sortiert.
    static func ziele(_ trips: [(trip: TripSummary, timeline: Timeline, detail: TripDetail?)], now: Date, pace: UserPace?,
                      einstellung: LosgehEinstellung) -> [LosgehZiel] {
        var result: [LosgehZiel] = []
        var seen = Set<String>()
        let grenze = now.addingTimeInterval(horizont)
        let p = pace ?? UserPace(enabled: false, factor: 1, extraMinutes: 0)
        for (trip, timeline, _) in trips {
            let defaultTz = timeline.defaultTimezone ?? "Europe/Zurich"
            for phase in timeline.phases {
                for day in phase.days {
                    if let cd = day.cruiseDay, cd.kind == "embarkation", let z = einschiffung(cd, trip: trip, defaultTz: defaultTz, pace: p),
                       seen.insert(z.id).inserted {
                        result.append(z)
                    }
                    for e in day.entries where e.role != "end" {
                        guard let z = eintrag(e, trip: trip, defaultTz: defaultTz, pace: p, einstellung: einstellung),
                              seen.insert(z.id).inserted else { continue }
                        result.append(z)
                    }
                }
            }
        }
        return result.filter { $0.beginn > now && $0.beginn <= grenze }
            .sorted { $0.dortSein != $1.dortSein ? $0.dortSein < $1.dortSein : $0.id < $1.id }
    }

    /// Vorlauf mit persönlichem Zeitbedarf (wie personalLead der Web-App).
    static func vorlauf(_ minutes: Int, _ pace: UserPace) -> TimeInterval {
        TimeInterval(PaceLogic.personal(minutes, pace) * 60)
    }

    static func eintrag(_ e: TimelineEntry, trip: TripSummary, defaultTz: String, pace: UserPace,
                        einstellung: LosgehEinstellung) -> LosgehZiel? {
        let item = e.item
        let tz = e.timezone ?? item.startTz ?? defaultTz
        guard OrtAuswahl.uhrzeit(item.startLocal) != nil,
              let start = NowLogic.instant(item.startLocal, tz: tz, dateOnlyAsEnd: false) else { return nil }
        let d = item.detailMap
        let location = clean(item.location)
        var suche: [OrtSuchtext] = []
        let minuten: Int
        let label: String
        var titel = item.title
        switch item.type {
        case "flight":
            if let from = clean(d["from"]) {
                let iata = from.count == 3 && from.allSatisfy { $0.isLetter && $0.isASCII }
                suche.append(OrtSuchtext(art: .flughafen, text: iata ? "\(from.uppercased()) Airport" : from))
            }
            if let location { suche.append(OrtSuchtext(art: .ort, text: location)) }
            minuten = Int(einstellung.airportHours * 60)
            label = "am Flughafen sein"
            if let nr = clean(d["flightNumber"]) { titel = nr }
        case "train":
            if let from = clean(d["from"]) { suche.append(OrtSuchtext(art: .bahnhof, text: from)) }
            if let location { suche.append(OrtSuchtext(art: .ort, text: location)) }
            minuten = 10
            label = "am Bahnhof sein"
            if let nr = clean(d["trainNumber"]) { titel = nr }
        case "excursion", "activity":
            if let mp = clean(d["meetingPoint"]) { suche.append(OrtSuchtext(art: .ort, text: mp)) }
            if let location { suche.append(OrtSuchtext(art: .ort, text: location)) }
            minuten = 15
            label = "am Treffpunkt sein"
        case "car_rental":
            if let location {
                suche.append(OrtSuchtext(art: .adresse, text: location))
                suche.append(OrtSuchtext(art: .ort, text: location))
            }
            minuten = 0
            label = "bei der Abholung sein"
        default:
            return nil
        }
        return LosgehZiel(id: "\(prefix)\(item.id)", tripId: trip.id, titel: titel, symbol: Labels.itemType(item.type).icon,
                          suche: suche, dortLabel: label, beginn: start, dortSein: start.addingTimeInterval(-vorlauf(minuten, pace)),
                          tz: tz)
    }

    /// Einschiffung: dort sein zur Ankunft (Beginn Check-in), sonst „Alle an Bord“ minus 60 min (mit Zeitbedarf).
    static func einschiffung(_ cd: CruiseDay, trip: TripSummary, defaultTz: String, pace: UserPace) -> LosgehZiel? {
        let tz = cd.timezone ?? defaultTz
        var suche: [OrtSuchtext] = []
        if let port = clean(cd.portName) {
            let land = clean(cd.country).map { ", \($0)" } ?? ""
            suche.append(OrtSuchtext(art: .ort, text: "Cruise Terminal \(port)\(land)"))
            suche.append(OrtSuchtext(art: .ort, text: "Hafen \(port)\(land)"))
        }
        let titel = "Einschiffung" + (clean(cd.portName).map { " \($0)" } ?? "")
        if let arrival = clean(cd.arrival), let at = NowLogic.instant("\(cd.date)T\(arrival)", tz: tz) {
            return LosgehZiel(id: "\(prefix)day-\(cd.id)", tripId: trip.id, titel: titel, symbol: "🚢", suche: suche,
                              dortLabel: "am Hafen sein", beginn: at, dortSein: at, tz: tz)
        }
        guard let aa = clean(cd.allAboard), let at = NowLogic.instant("\(cd.date)T\(aa)", tz: tz) else { return nil }
        return LosgehZiel(id: "\(prefix)day-\(cd.id)", tripId: trip.id, titel: titel, symbol: "🚢", suche: suche,
                          dortLabel: "am Hafen sein", beginn: at, dortSein: at.addingTimeInterval(-vorlauf(60, pace)), tz: tz)
    }

    private static func clean(_ s: String?) -> String? {
        guard let t = s?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return nil }
        return t
    }
}

// MARK: - Rechnung (rein)

enum LosgehRechnung {
    enum Ergebnis: Equatable {
        case planen(losgehen: Date, mitteilung: Date)
        /// Standort näher als 1 km am Ziel.
        case zuNah
        /// Die Mitteilungszeit ist vorbei.
        case vorbei
    }

    static let naheGrenze: Double = 1000

    static func rechne(dortSein: Date, fahrzeit: TimeInterval, lead: Int, distanz: Double, now: Date) -> Ergebnis {
        if distanz < naheGrenze { return .zuNah }
        let losgehen = dortSein.addingTimeInterval(-fahrzeit)
        let mitteilung = losgehen.addingTimeInterval(-TimeInterval(lead * 60))
        return mitteilung > now ? .planen(losgehen: losgehen, mitteilung: mitteilung) : .vorbei
    }

    /// Fahrzeit in Minuten, aufgerundet.
    static func minuten(_ t: TimeInterval) -> Int { Int((t / 60).rounded(.up)) }

    /// Überschrift und Text der Mitteilung.
    static func texte(ziel: LosgehZiel, ortName: String, fahrzeit: TimeInterval, mode: String, fallbackAuto: Bool,
                      lead: Int) -> (title: String, body: String) {
        let modus = fallbackAuto ? "mit dem Auto (ÖV ohne Ergebnis)" : LosgehEinstellung.modeText(mode)
        let title = "🚶 In \(lead) min los: \(ortName), \(minuten(fahrzeit)) min \(modus)."
        let body = "\(ziel.titel) um \(NowLogic.clock(ziel.beginn, tz: ziel.tz)), \(ziel.dortLabel) bis \(NowLogic.clock(ziel.dortSein, tz: ziel.tz))."
        return (title, body)
    }
}

// MARK: - Planen

@Observable
final class LosgehController {
    private enum Keys {
        static let on = "losgehOn"
        static let mode = "losgehMode"
        static let lead = "losgehLead"
        static let airport = "losgehAirportHours"
        static let pace = "lastPace"
    }

    struct Geplant: Identifiable, Equatable {
        let ziel: LosgehZiel
        let ortName: String?
        let fahrzeitMin: Int?
        let losgehen: Date?
        let mitteilung: Date?
        /// „Standort unbekannt“, „Ort nicht gefunden“, „näher als 1 km“, „schon vorbei“ …
        let hinweis: String?
        var id: String { ziel.id }
    }

    let session: AppSession
    private(set) var isOn: Bool
    var einstellung: LosgehEinstellung {
        didSet { saveSettings(); schedulePlan() }
    }
    private(set) var geplant: [Geplant] = []
    private(set) var busy = false
    var message: String?

    @ObservationIgnored private let standort = StandortErlaubnis()
    @ObservationIgnored private var debounce: Task<Void, Never>?
    @ObservationIgnored private var planning = false
    @ObservationIgnored private var replan = false

    init(session: AppSession) {
        self.session = session
        let d = UserDefaults.standard
        isOn = d.bool(forKey: Keys.on)
        var e = LosgehEinstellung()
        if let m = d.string(forKey: Keys.mode) { e.mode = m }
        if d.object(forKey: Keys.lead) != nil { e.lead = d.integer(forKey: Keys.lead) }
        if d.object(forKey: Keys.airport) != nil { e.airportHours = d.double(forKey: Keys.airport) }
        einstellung = e
    }

    private func saveSettings() {
        let d = UserDefaults.standard
        d.set(einstellung.mode, forKey: Keys.mode)
        d.set(einstellung.lead, forKey: Keys.lead)
        d.set(einstellung.airportHours, forKey: Keys.airport)
    }

    private func setOn(_ on: Bool) {
        isOn = on
        UserDefaults.standard.set(on, forKey: Keys.on)
    }

    /// Zeitbedarf merken (für die Hintergrund-Aktualisierung ohne Netz).
    static func rememberPace(_ pace: UserPace) {
        UserDefaults.standard.set(try? JSONEncoder().encode(pace), forKey: Keys.pace)
    }

    private var cachedPace: UserPace? {
        UserDefaults.standard.data(forKey: Keys.pace).flatMap { try? JSONDecoder().decode(UserPace.self, from: $0) }
    }

    func turnOn() async {
        busy = true
        message = nil
        defer { busy = false }
        let center = UNUserNotificationCenter.current()
        if await center.notificationSettings().authorizationStatus != .authorized {
            let granted = (try? await center.requestAuthorization(options: [.alert, .sound])) ?? false
            guard granted else {
                message = "Mitteilungen sind nicht erlaubt. Einschalten in den iOS-Einstellungen unter Reisebuch → Mitteilungen."
                return
            }
        }
        let status = await standort.anfragen()
        guard status == .authorizedWhenInUse || status == .authorizedAlways else {
            message = "Standort ist nicht erlaubt. Einschalten in den iOS-Einstellungen unter Reisebuch → Standort (Beim Verwenden der App)."
            return
        }
        setOn(true)
        await plan(fresh: true)
    }

    func turnOff() async {
        setOn(false)
        message = nil
        geplant = []
        await removeAll()
    }

    func reset() {
        setOn(false)
        geplant = []
        message = nil
        Task { await removeAll() }
    }

    func schedulePlan() {
        guard isOn else { return }
        debounce?.cancel()
        debounce = Task {
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            await plan(fresh: true)
        }
    }

    /// fresh = Standort jetzt bestimmen (Vordergrund); sonst der letzte bekannte (Hintergrund).
    func plan(fresh: Bool) async {
        if planning { replan = true; return }
        planning = true
        defer { planning = false }
        repeat {
            replan = false
            await planOnce(fresh: fresh, now: Date())
        } while replan
    }

    private func planOnce(fresh: Bool, now: Date) async {
        guard isOn, session.isLoggedIn else { return }
        guard standort.erteilt else {
            message = "Standort ist nicht mehr erlaubt (iOS-Einstellungen → Reisebuch → Standort)."
            await removeAll()
            return
        }
        var pace = cachedPace
        if let s = try? await session.call({ try await $0.settings() }) {
            pace = s.pace
            Self.rememberPace(s.pace)
        }
        let e = einstellung
        let ziele = LosgehAuswahl.ziele(session.cachedActiveTrips(now: now), now: now, pace: pace, einstellung: e)
        let here = fresh ? await Self.freshLocation() : CLLocationManager().location
        var cache = OrtSuche.loadCache()
        var result: [Geplant] = []
        var requests: [UNNotificationRequest] = []
        for z in ziele {
            guard let here else {
                result.append(Geplant(ziel: z, ortName: nil, fahrzeitMin: nil, losgehen: nil, mitteilung: nil, hinweis: "Standort unbekannt"))
                continue
            }
            guard let hit = await OrtSuche.finde(z.suche, cache: &cache, now: now), let coord = hit.coordinate else {
                result.append(Geplant(ziel: z, ortName: nil, fahrzeitMin: nil, losgehen: nil, mitteilung: nil,
                                      hinweis: z.suche.isEmpty ? "Kein Ort eingetragen" : "Ort nicht gefunden"))
                continue
            }
            let target = CLLocation(latitude: coord.latitude, longitude: coord.longitude)
            let distanz = here.distance(from: target)
            guard let eta = await Self.eta(from: here, to: target, mode: e.mode) else {
                result.append(Geplant(ziel: z, ortName: hit.name, fahrzeitMin: nil, losgehen: nil, mitteilung: nil,
                                      hinweis: "Fahrzeit unbekannt"))
                continue
            }
            switch LosgehRechnung.rechne(dortSein: z.dortSein, fahrzeit: eta.time, lead: e.lead, distanz: distanz, now: now) {
            case .zuNah:
                result.append(Geplant(ziel: z, ortName: hit.name, fahrzeitMin: nil, losgehen: nil, mitteilung: nil, hinweis: "näher als 1 km"))
            case .vorbei:
                result.append(Geplant(ziel: z, ortName: hit.name, fahrzeitMin: LosgehRechnung.minuten(eta.time), losgehen: nil,
                                      mitteilung: nil, hinweis: "Mitteilungszeit schon vorbei"))
            case let .planen(losgehen, mitteilung):
                let texte = LosgehRechnung.texte(ziel: z, ortName: hit.name ?? "Ziel", fahrzeit: eta.time, mode: e.mode,
                                                 fallbackAuto: eta.fallback, lead: e.lead)
                let content = UNMutableNotificationContent()
                content.title = texte.title
                content.body = texte.body
                content.sound = .default
                content.userInfo = ["url": "/trips/\(z.tripId)"]
                let comps = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: mitteilung)
                requests.append(UNNotificationRequest(identifier: z.id, content: content,
                                                      trigger: UNCalendarNotificationTrigger(dateMatching: comps, repeats: false)))
                result.append(Geplant(ziel: z, ortName: hit.name, fahrzeitMin: LosgehRechnung.minuten(eta.time), losgehen: losgehen,
                                      mitteilung: mitteilung, hinweis: eta.fallback ? "ÖV ohne Ergebnis, mit dem Auto gerechnet" : nil))
            }
        }
        OrtSuche.saveCache(cache)
        guard isOn else { return }
        await removeAll()
        let center = UNUserNotificationCenter.current()
        for r in requests { try? await center.add(r) }
        geplant = result
        if message?.hasPrefix("Standort ist nicht mehr") == true { message = nil }
    }

    private func removeAll() async {
        let center = UNUserNotificationCenter.current()
        let ids = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(LosgehAuswahl.prefix) }
        center.removePendingNotificationRequests(withIdentifiers: ids)
    }

    /// Standort jetzt (höchstens 10 s warten), sonst der letzte bekannte.
    private static func freshLocation() async -> CLLocation? {
        let task = Task { () -> CLLocation? in
            do {
                for try await update in CLLocationUpdate.liveUpdates() {
                    if let l = update.location { return l }
                    if Task.isCancelled { return nil }
                }
            } catch {}
            return nil
        }
        let timeout = Task {
            try? await Task.sleep(for: .seconds(10))
            task.cancel()
        }
        let location = await task.value
        timeout.cancel()
        return location ?? CLLocationManager().location
    }

    /// Fahrzeit; bei ÖV ohne Ergebnis mit dem Auto.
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

// ENDE LosgehReminders.swift
