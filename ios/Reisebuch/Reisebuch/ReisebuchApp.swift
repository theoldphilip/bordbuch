//
//  ReisebuchApp.swift
//  Reisebuch
//
//  Created by Philip Pleißner on 27.11.26.
//

import SwiftUI

@main
struct ReisebuchApp: App {
    /// Session, PushController und PlaceReminderController gehören dem App-Delegate (Token und Antippen von Mitteilungen kommen dort an).
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environment(delegate.session)
                .environment(delegate.push)
                .environment(delegate.places)
                .environment(delegate.live)
                .environment(delegate.losgeh)
                .environment(delegate.ship)
                .onOpenURL { delegate.session.handle(url: $0) }
        }
        .commands { ReisebuchCommands(session: delegate.session) }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { delegate.didEnterBackground() }
            if phase == .active { delegate.didBecomeActive() }
        }
    }
}

/// Tastaturkürzel (1.3.0), sichtbar beim Halten von ⌘ und in der Menüleiste des iPad.
struct ReisebuchCommands: Commands {
    let session: AppSession

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("Neue Reise") { session.newTripRequest += 1 }
                .keyboardShortcut("n")
                .disabled(!session.isLoggedIn)
        }
        CommandGroup(replacing: .appSettings) {
            Button("Einstellungen") { session.openSettingsRequest += 1 }
                .keyboardShortcut(",")
                .disabled(!session.isLoggedIn)
        }
        CommandMenu("Reise") {
            Button("Suchen") { session.searchRequest += 1 }
                .keyboardShortcut("f")
            Button("Neu laden") { session.reloadRequest += 1 }
                .keyboardShortcut("r")
            Divider()
            ForEach(1...5, id: \.self) { n in
                Button("Reiter \(n)") {
                    session.tabShortcut = n
                    session.tabShortcutRequest += 1
                }
                .keyboardShortcut(KeyEquivalent(Character("\(n)")))
            }
        }
    }
}
