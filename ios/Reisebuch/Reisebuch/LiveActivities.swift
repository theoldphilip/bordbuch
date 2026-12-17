//
//  LiveActivities.swift
//  Reisebuch
//
//  Sperrbildschirm am Reisetag (Auftrag 0.10.0): meldet das Push-to-start-Token des Geräts und die Update-Tokens laufender Aktivitäten
//  an den Server (POST /live-activity/tokens), startet bzw. beendet eine Aktivität lokal mit dem Inhalt aus GET /trips/:id/live-activity,
//  meldet beim Abmelden alle Tokens ab. Höchstens eine Reisebuch-Aktivität gleichzeitig. Den Inhalt berechnet immer der Server.
//

import ActivityKit
import Foundation
import Observation

enum LiveTokenBody {
    /// {token, kind, tripId?, replaces?}; Token als Hex-Text (klein).
    static func make(token: String, kind: String, tripId: String? = nil, replaces: String? = nil) -> [String: JSONValue] {
        var body: [String: JSONValue] = ["token": .string(token), "kind": .string(kind)]
        if let tripId { body["tripId"] = .string(tripId) }
        if let replaces, replaces != token { body["replaces"] = .string(replaces) }
        return body
    }
}

@Observable
final class LiveActivityController {
    private enum Keys {
        static let startToken = "liveActivityStartToken"
        static let tokens = "liveActivityTokens"
    }

    static var activitiesEnabled: Bool { ActivityAuthorizationInfo().areActivitiesEnabled }

    let session: AppSession
    /// Läuft gerade eine Aktivität dieser Reisen (für den Knopf in der Reise).
    private(set) var runningTrips: Set<String> = []

    @ObservationIgnored private var observingStart = false
    @ObservationIgnored private var observed: Set<String> = []

    init(session: AppSession) {
        self.session = session
        refreshRunning()
    }

    private var knownTokens: [String] {
        get { UserDefaults.standard.stringArray(forKey: Keys.tokens) ?? [] }
        set { UserDefaults.standard.set(newValue, forKey: Keys.tokens) }
    }

    private func remember(_ token: String) {
        if !knownTokens.contains(token) { knownTokens.append(token) }
    }

    private func refreshRunning() {
        runningTrips = Set(Activity<ReisebuchActivityAttributes>.activities.map(\.attributes.tripId))
    }

    /// Beim Start (angemeldet, Push an): Tokens beobachten und melden.
    func startObserving(pushOn: Bool) {
        guard session.isLoggedIn, pushOn else { return }
        for activity in Activity<ReisebuchActivityAttributes>.activities { observe(activity) }
        // Ohne erlaubte Live-Aktivitäten (z. B. iPad mit ausgeschalteter Erlaubnis) kein Push-to-start-Token melden.
        guard !observingStart, Self.activitiesEnabled else { return }
        observingStart = true
        Task {
            for await data in Activity<ReisebuchActivityAttributes>.pushToStartTokenUpdates {
                let token = PushLogic.hexToken(data)
                let previous = UserDefaults.standard.string(forKey: Keys.startToken)
                guard session.isLoggedIn else { continue }
                if (try? await session.call({ try await $0.postLiveToken(LiveTokenBody.make(token: token, kind: "start", replaces: previous)) })) != nil {
                    UserDefaults.standard.set(token, forKey: Keys.startToken)
                    remember(token)
                }
            }
        }
        Task {
            for await activity in Activity<ReisebuchActivityAttributes>.activityUpdates {
                observe(activity)
                refreshRunning()
            }
        }
    }

    /// Update-Token einer Aktivität melden (auch vom Server gestartete).
    private func observe(_ activity: Activity<ReisebuchActivityAttributes>) {
        guard observed.insert(activity.id).inserted else { return }
        let tripId = activity.attributes.tripId
        Task {
            var previous: String?
            for await data in activity.pushTokenUpdates {
                let token = PushLogic.hexToken(data)
                guard session.isLoggedIn else { continue }
                if (try? await session.call({ try await $0.postLiveToken(LiveTokenBody.make(token: token, kind: "update", tripId: tripId, replaces: previous)) })) != nil {
                    previous = token
                    remember(token)
                }
            }
        }
        Task {
            for await state in activity.activityStateUpdates where state == .ended || state == .dismissed {
                refreshRunning()
            }
        }
    }

    /// Inhalt, den der Server gerade senden würde (nil = nichts in den nächsten 12 h).
    func serverState(tripId: String) async -> ReisebuchActivityAttributes.ContentState? {
        (try? await session.call { try await $0.liveActivityState(tripId: tripId) })?.state
    }

    /// „Auf den Sperrbildschirm“: vorhandene Reisebuch-Aktivitäten beenden, diese starten.
    func startLocal(tripId: String, tripTitle: String, state: ReisebuchActivityAttributes.ContentState) async throws {
        for a in Activity<ReisebuchActivityAttributes>.activities { await a.end(nil, dismissalPolicy: .immediate) }
        let content = ActivityContent(state: state, staleDate: state.targetDate.addingTimeInterval(2 * 3600))
        let activity = try Activity.request(attributes: ReisebuchActivityAttributes(tripId: tripId, tripTitle: tripTitle),
                                            content: content, pushType: .token)
        observe(activity)
        refreshRunning()
    }

    /// „Vom Sperrbildschirm nehmen“.
    func stopLocal(tripId: String) async {
        for a in Activity<ReisebuchActivityAttributes>.activities where a.attributes.tripId == tripId {
            if let data = a.pushToken {
                let token = PushLogic.hexToken(data)
                _ = try? await session.call { try await $0.deleteLiveToken(token) }
                knownTokens.removeAll { $0 == token }
            }
            await a.end(nil, dismissalPolicy: .immediate)
        }
        refreshRunning()
    }

    /// Abmelden: alle eigenen Tokens am Server abmelden, laufende Aktivitäten beenden.
    func logout() async {
        for token in knownTokens { _ = try? await session.call { try await $0.deleteLiveToken(token) } }
        reset()
    }

    /// Lokal aufräumen (auch nach 401).
    func reset() {
        knownTokens = []
        UserDefaults.standard.removeObject(forKey: Keys.startToken)
        Task {
            for a in Activity<ReisebuchActivityAttributes>.activities { await a.end(nil, dismissalPolicy: .immediate) }
            refreshRunning()
        }
    }
}

// MARK: - Aufrufe (nur App)

extension APIClient {
    func postLiveToken(_ body: JSONBody) async throws {
        let _: EmptyResponse = try await send("POST", "/api/live-activity/tokens", body: body)
    }

    func deleteLiveToken(_ token: String) async throws {
        struct Body: Encodable { let token: String }
        let _: EmptyResponse = try await send("DELETE", "/api/live-activity/tokens", body: Body(token: token))
    }

    func liveActivityState(tripId: String) async throws -> LiveActivityStateResponse {
        try await send("GET", "/api/trips/\(Self.pathID(tripId))/live-activity")
    }
}

// ENDE LiveActivities.swift
