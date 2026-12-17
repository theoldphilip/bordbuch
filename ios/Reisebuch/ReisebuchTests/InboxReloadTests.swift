//
//  InboxReloadTests.swift
//  ReisebuchTests
//
//  Auftrag 1.3.1: wann der Posteingang neu geladen wird, Gerätename in den drei Texten der Einstellungen.
//

import Testing
@testable import Reisebuch

struct InboxReloadTests {

    @Test func reloadTriggers() {
        #expect(InboxReload.reloads(.firstAppear))
        #expect(InboxReload.reloads(.pullToRefresh))
        #expect(InboxReload.reloads(.notificationList))
        #expect(InboxReload.reloads(.foreground))
        #expect(InboxReload.reloads(.afterAction))
        #expect(InboxReload.reloads(.backToList))
        #expect(!InboxReload.reloads(.tripOpened))
    }

    @Test @MainActor func deviceTexts() {
        #expect(DeviceInfo.losgehHeader(isPad: false) == "Losgehen (auf diesem iPhone)")
        #expect(DeviceInfo.losgehHeader(isPad: true) == "Losgehen (auf diesem iPad)")
        #expect(DeviceInfo.amOrtHeader(isPad: false) == "Am Ort (auf diesem iPhone)")
        #expect(DeviceInfo.amOrtHeader(isPad: true) == "Am Ort (auf diesem iPad)")
        #expect(DeviceInfo.clearDocsQuestion(isPad: false) == "Alle Offline-Dokumente auf diesem iPhone löschen? Auf dem Server bleiben sie.")
        #expect(DeviceInfo.clearDocsQuestion(isPad: true) == "Alle Offline-Dokumente auf diesem iPad löschen? Auf dem Server bleiben sie.")
    }
}

// ENDE InboxReloadTests.swift
