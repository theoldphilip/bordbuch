//
//  Weather.swift
//  Reisebuch
//
//  Wetter je Reisetag (Auftrag 0.11.0, Server 0.17.0, Quelle Open-Meteo): Modelle von GET /trips/:id/weather, Zeile neben dem Tageskopf
//  wie `DayWeatherLabel` der Web-App. Getestet in ShipPackingTests.
//

import Foundation

nonisolated struct DayWeather: Codable, Equatable {
    let date: String
    let place: String?
    let icon: String?
    let text: String?
    let tMax: Double?
    let tMin: Double?
    /// höchste Regenwahrscheinlichkeit in %
    let rain: Int?
    /// km/h
    let wind: Double?
}

nonisolated struct TripWeather: Codable {
    let days: [DayWeather]
    let source: String?
}

enum WeatherLogic {
    static func temp(_ t: Double?) -> String {
        guard let t else { return "?" }
        return String(Int(t.rounded()))
    }

    /// „☀️ 24°/15° · ☔ 80 % · Neapel“; Regen erst ab 30 %.
    static func label(_ w: DayWeather) -> String {
        var s = "\(w.icon ?? "") \(temp(w.tMax))°/\(temp(w.tMin))°".trimmingCharacters(in: .whitespaces)
        if let r = w.rain, r >= 30 { s += " · ☔ \(r) %" }
        if let p = w.place, !p.isEmpty { s += " · \(p)" }
        return s
    }

    /// „Leichter Regen, Wind bis 30 km/h“
    static func detail(_ w: DayWeather) -> String {
        [w.text, w.wind.map { "Wind bis \(Int($0.rounded())) km/h" }].compactMap { $0 }.joined(separator: ", ")
    }

    static func byDate(_ w: TripWeather?) -> [String: DayWeather] {
        Dictionary((w?.days ?? []).map { ($0.date, $0) }, uniquingKeysWith: { a, _ in a })
    }
}

extension APIClient {
    func weatherRaw(tripId: String) async throws -> (data: Data, weather: TripWeather) {
        let data = try await perform("GET", "/api/trips/\(Self.pathID(tripId))/weather", body: nil)
        return (data, try Self.decode(TripWeather.self, from: data))
    }
}

// ENDE Weather.swift
