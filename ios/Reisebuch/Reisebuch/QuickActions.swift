//
//  QuickActions.swift
//  Reisebuch
//
//  Kurzbefehl „Notfall“ auf dem App-Symbol (Auftrag 0.13.0, Teil F): dynamischer `UIApplicationShortcutItem` für die laufende Reise.
//  Antippen öffnet die Reise und darin die Notfall-Seite (auch offline aus dem Zwischenspeicher). Keine Capability nötig.
//

import UIKit

enum QuickActions {
    static let emergencyType = "de.theoldphilip.Reisebuch.emergency"

    /// Kurzbefehl setzen bzw. entfernen (nach jedem Laden der Liste, beim Abmelden leer).
    static func update(trips: [TripSummary]) {
        let items: [UIApplicationShortcutItem] = EmergencyLogic.quickActionTrip(trips, today: Fmt.todayISO()).map { trip in
            [UIApplicationShortcutItem(type: emergencyType, localizedTitle: "Notfall", localizedSubtitle: trip.title,
                                       icon: UIApplicationShortcutIcon(systemImageName: "sos"),
                                       userInfo: ["tripId": trip.id as NSString])]
        } ?? []
        if UIApplication.shared.shortcutItems != items { UIApplication.shared.shortcutItems = items }
    }

    @discardableResult
    static func handle(_ item: UIApplicationShortcutItem, session: AppSession) -> Bool {
        guard item.type == emergencyType, let id = item.userInfo?["tripId"] as? String else { return false }
        session.pendingEmergencyTripId = id
        session.pendingTripId = id
        return true
    }
}

/// Nimmt den Kurzbefehl entgegen (Kaltstart und laufende App); das Fenster legt weiter SwiftUI an.
final class SceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        if let item = connectionOptions.shortcutItem, let app = AppDelegate.shared {
            QuickActions.handle(item, session: app.session)
        }
    }

    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        guard let app = AppDelegate.shared else { completionHandler(false); return }
        completionHandler(QuickActions.handle(shortcutItem, session: app.session))
    }
}

// ENDE QuickActions.swift
