//
//  LinksMapsTests.swift
//  ReisebuchTests
//
//  1.5.0: Karten-Links (Regeln wie mapPlaces in web/src/format.ts), Dokument an mehreren Einträgen, automatisch übernehmen,
//  Ollama im Systemstatus.
//

import Foundation
import Testing
@testable import Reisebuch

@MainActor
struct LinksMapsTests {

    // MARK: Karten

    @Test func mapPlacesPerType() {
        // Nur ein Ortsname: zusammen mit dem Titel; mit Hausnummer: die Adresse allein.
        #expect(MapLinks.places(type: "hotel", title: "Hotel Rio", location: "Lissabon", details: [:])
                == [.init(label: "Adresse", query: "Hotel Rio, Lissabon")])
        #expect(MapLinks.places(type: "hotel", title: "Hotel Rio", location: "Rua Augusta 12, Lissabon", details: [:])
                == [.init(label: "Adresse", query: "Rua Augusta 12, Lissabon")])
        #expect(MapLinks.places(type: "hotel", title: "Hotel Rio", location: nil, details: [:]) == [.init(label: "Hotel", query: "Hotel Rio")])
        #expect(MapLinks.places(type: "flight", title: "ZRH → LIS", location: nil, details: ["from": "ZRH", "to": "LIS"])
                == [.init(label: "Abflug", query: "ZRH Airport")])
        #expect(MapLinks.places(type: "train", title: "EC 15", location: nil, details: ["from": "Zürich HB", "to": "Mailand"]).map(\.label) == ["Von", "Nach"])
        #expect(MapLinks.places(type: "car_rental", title: "Hertz", location: "Flughafen Faro", details: ["returnLocation": "Flughafen Faro"])
                == [.init(label: "Ort", query: "Hertz, Flughafen Faro"), .init(label: "Rückgabe", query: "Flughafen Faro")])
        #expect(MapLinks.places(type: "bus", title: "Bus", location: nil, details: ["from": "Lissabon", "to": "lissabon"]).count == 1,
                "gleiche Orte nur einmal")
        #expect(MapLinks.places(type: "note", title: "Merken", location: nil, details: [:]).isEmpty)
        // Ort enthält schon den Titel: nicht doppelt.
        #expect(MapLinks.places(type: "restaurant", title: "Ramiro", location: "Ramiro Lissabon", details: [:]).first?.query == "Ramiro Lissabon")
    }

    @Test func mapUrlsAreEncoded() {
        #expect(MapLinks.apple("Hotel Rio, Lissabon")?.absoluteString == "https://maps.apple.com/?q=Hotel%20Rio,%20Lissabon")
        #expect(MapLinks.google("A&B 1")?.absoluteString == "https://www.google.com/maps/search/?api=1&query=A%26B%201")
        #expect(MapLinks.apple("Zürich")?.absoluteString == "https://maps.apple.com/?q=Z%C3%BCrich")
    }

    // MARK: Dokumente

    @Test func attachmentItemIdsWithAndWithoutNewServer() throws {
        let new = try JSONDecoder().decode(Attachment.self, from: Data("""
        {"id":"a","itemId":"i1","itemIds":["i1","i2"],"filename":"x.pdf","analysisStatus":"applied","analysisError":null,
         "autoApplied":{"at":"2026-12-18T10:00:00Z","itemCount":2}}
        """.utf8))
        #expect(new.allItemIds == ["i1", "i2"])
        #expect(DocumentStatus.text(new) == "Automatisch übernommen")
        let old = try JSONDecoder().decode(Attachment.self, from: Data("""
        {"id":"b","itemId":"i1","filename":"y.pdf","analysisStatus":"applied","analysisError":null}
        """.utf8))
        #expect(old.allItemIds == ["i1"])
        #expect(old.autoApplied == nil)
        #expect(DocumentStatus.text(old) == "Übernommen")
        #expect(DocumentLinks.titles(new, itemTitles: ["i1": "Hinflug", "i2": "Rückflug"]) == "Hinflug, Rückflug")
        #expect(DocumentLinks.titles(old, itemTitles: [:]) == nil)
    }

    @Test func linkToggleKeepsOrder() {
        #expect(DocumentLinks.toggled(["a"], "b", on: true) == ["a", "b"])
        #expect(DocumentLinks.toggled(["a", "b"], "a", on: false) == ["b"])
        #expect(DocumentLinks.toggled(["a"], "a", on: true) == ["a"])
        #expect(DocumentLinks.undoMessage(UndoAutoResult(removed: 2, kept: 1))
                == "Rückgängig: 2 Einträge gelöscht, Vorschläge wieder zum Prüfen. 1 inzwischen geändert, bleibt stehen.")
    }

    @Test func autoApplySetting() throws {
        let base = #"{"pace":{"enabled":false,"factor":1.5,"extraMinutes":0},"notifications":{"enabled":true,"boarding":true,"boardingLead":60,"excursion":true,"excursionLead":30,"transport":true,"transportLead":60,"flightLead":120,"infoChange":true}"#
        let s = try APIClient.decode(UserSettings.self, from: Data((base + #","autoApply":true}"#).utf8))
        #expect(AutoApply.offered(s) && AutoApply.isOn(s))
        let old = try APIClient.decode(UserSettings.self, from: Data((base + "}").utf8))
        #expect(!AutoApply.offered(old), "älterer Server: kein Schalter")
        #expect(AutoApply.body(false) == ["autoApply": .bool(false)])
    }

    // MARK: Ollama im Systemstatus

    @Test func ollamaStatusLine() {
        #expect(StatusLogic.ollamaLine(nil) == nil)
        let ok = StatusLogic.ollamaLine(.init(url: "http://mac:11434", model: "qwen3:14b", reachable: true, version: "0.13.0", installed: true, loaded: ["qwen3:14b"]))
        #expect(ok?.text == "Ollama (http://mac:11434): erreichbar (Version 0.13.0), Modell qwen3:14b installiert, geladen: qwen3:14b")
        #expect(ok?.warn == false)
        let missing = StatusLogic.ollamaLine(.init(url: "http://mac:11434", model: "qwen3:14b", reachable: true, installed: false, loaded: []))
        #expect(missing?.warn == true)
        let down = StatusLogic.ollamaLine(.init(url: "http://mac:11434", reachable: false, error: "Nicht erreichbar (timeout)"))
        #expect(down?.text == "Ollama (http://mac:11434): ⚠️ Nicht erreichbar (timeout)")
    }
}

// ENDE LinksMapsTests.swift
