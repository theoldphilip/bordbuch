//
//  MapLinks.swift
//  Reisebuch
//
//  1.5.0: „In Karten öffnen“ für Einträge und Hafentage. Regeln wie `mapPlaces` in web/src/format.ts:
//  Ort des Eintrags (nur ein Ortsname ohne Hausnummer bei Hotel, Restaurant, Parkplatz, Ausflug, Mietwagen, Aktivität zusammen mit dem Titel),
//  ohne Ort bei Hotel und Restaurant der Titel; dazu Von/Nach bei Zug, Bus, Fähre, Transfer, Abflughafen beim Flug, Rückgabeort beim Mietwagen.
//  Geöffnet wird per Link (Apple Karten bzw. Google Maps, die App falls installiert, sonst die Webseite). Kein Standort, keine Berechtigung.
//

import SwiftUI

nonisolated enum MapLinks {
    struct Place: Hashable {
        let label: String
        let query: String
    }

    private static let placeTypes: Set<String> = ["hotel", "restaurant", "parking", "excursion", "car_rental", "activity"]

    static func places(type: String, title: String, location: String?, details: [String: String]) -> [Place] {
        var out: [Place] = []
        func add(_ label: String, _ query: String?) {
            let q = (query ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !q.isEmpty, !out.contains(where: { $0.query.lowercased() == q.lowercased() }) else { return }
            out.append(Place(label: label, query: q))
        }
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let loc = (location ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !loc.isEmpty {
            let cityOnly = !loc.contains(where: \.isNumber) && placeTypes.contains(type) && !t.isEmpty
                && !loc.lowercased().contains(t.lowercased())
            add(type == "hotel" ? "Adresse" : "Ort", cityOnly ? "\(t), \(loc)" : loc)
        } else if type == "hotel" || type == "restaurant" {
            add(type == "hotel" ? "Hotel" : "Restaurant", t)
        }
        if type == "flight", let from = details["from"], !from.trimmingCharacters(in: .whitespaces).isEmpty {
            add("Abflug", "\(from.trimmingCharacters(in: .whitespaces)) Airport")
        }
        if ["train", "bus", "ferry", "transfer"].contains(type) {
            add("Von", details["from"])
            add("Nach", details["to"])
        }
        if type == "car_rental" { add("Rückgabe", details["returnLocation"]) }
        return out
    }

    static func places(_ item: Item) -> [Place] {
        places(type: item.type, title: item.title, location: item.location, details: item.detailMap)
    }

    /// Hafen eines Kreuzfahrt-Tags („Neapel, Italien“); Seetage haben keinen.
    static func places(_ day: CruiseDay) -> [Place] {
        let port = (day.portName ?? "").trimmingCharacters(in: .whitespaces)
        guard !port.isEmpty else { return [] }
        let country = (day.country ?? "").trimmingCharacters(in: .whitespaces)
        return [Place(label: "Hafen", query: country.isEmpty ? port : "\(port), \(country)")]
    }

    private static func encoded(_ q: String) -> String {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "&+=?#")
        return q.addingPercentEncoding(withAllowedCharacters: allowed) ?? q
    }

    static func apple(_ query: String) -> URL? { URL(string: "https://maps.apple.com/?q=\(encoded(query))") }
    static func google(_ query: String) -> URL? { URL(string: "https://www.google.com/maps/search/?api=1&query=\(encoded(query))") }
}

/// Abschnitt „Karten“: je Ort ein Menü mit Apple Karten und Google Maps.
struct MapSection: View {
    let places: [MapLinks.Place]
    @Environment(\.openURL) private var openURL

    var body: some View {
        if !places.isEmpty {
            Section("Karten") {
                ForEach(places, id: \.self) { p in
                    Menu {
                        if let url = MapLinks.apple(p.query) { Button("Apple Karten", systemImage: "map") { openURL(url) } }
                        if let url = MapLinks.google(p.query) { Button("Google Maps", systemImage: "globe") { openURL(url) } }
                    } label: {
                        LabeledContent {
                            Image(systemName: "arrow.up.right.square").foregroundStyle(Color.accentColor)
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(p.label).font(.caption).foregroundStyle(.secondary)
                                Text(p.query).foregroundStyle(.primary).multilineTextAlignment(.leading)
                            }
                        }
                    }
                    .accessibilityLabel("\(p.label) \(p.query) in Karten öffnen")
                }
            }
        }
    }
}

// ENDE MapLinks.swift
