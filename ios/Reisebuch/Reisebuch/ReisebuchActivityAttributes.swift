//
//  ReisebuchActivityAttributes.swift
//  Reisebuch (App und ReisebuchWidgetExtension)
//
//  Sperrbildschirm am Reisetag (Auftrag 0.10.0, Server 0.16.0, docs/API.md „Sperrbildschirm“). Der Typname ist fest: Der Server startet
//  die Aktivität per Push-to-start und nennt ihn. Den Inhalt (`LockState`) berechnet der Server; die Felder heißen genau so.
//

import ActivityKit
import Foundation

nonisolated struct ReisebuchActivityAttributes: ActivityAttributes {
    /// `LockState` des Servers; alle Schlüssel immer vorhanden, `null` = unbekannt.
    struct ContentState: Codable, Hashable {
        var icon: String
        var title: String
        var time: String
        var targetLabel: String
        /// Countdown-Ziel in Unix-Sekunden.
        var target: Int
        var place: String?
        var live: String?
        var alert: Bool
        var next: String?

        var targetDate: Date { Date(timeIntervalSince1970: TimeInterval(target)) }
    }

    var tripId: String
    var tripTitle: String
}

/// Antwort von GET /trips/:id/live-activity.
nonisolated struct LiveActivityStateResponse: Codable {
    let state: ReisebuchActivityAttributes.ContentState?
}

// ENDE ReisebuchActivityAttributes.swift
