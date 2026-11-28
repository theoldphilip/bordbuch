//
//  ReisebuchLiveActivity.swift
//  ReisebuchWidget
//
//  Sperrbildschirm und Dynamic Island am Reisetag (Auftrag 0.10.0). Zeigt nur an, was der Server berechnet (`LockState`); der Countdown
//  läuft mit Text(timerInterval:) von selbst, ohne Neuladen. Antippen öffnet die Reise wie Widget und Push.
//

import ActivityKit
import SwiftUI
import WidgetKit

struct ReisebuchLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: ReisebuchActivityAttributes.self) { context in
            LockScreenView(attributes: context.attributes, state: context.state, stale: context.isStale)
                .padding()
                .activityBackgroundTint(nil)
                .widgetURL(tripURL(context.attributes.tripId))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Text(context.state.icon).font(.title2)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Countdown(state: context.state, stale: context.isStale).font(.title3.monospacedDigit())
                }
                DynamicIslandExpandedRegion(.center) {
                    VStack(spacing: 2) {
                        Text(context.state.title).font(.headline).lineLimit(1)
                        if let place = context.state.place { Text(place).font(.subheadline.bold()).lineLimit(1) }
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    if let live = context.state.live {
                        Text(live).font(.caption.bold()).foregroundStyle(context.state.alert ? .red : .secondary)
                    } else {
                        Text("\(context.state.targetLabel) \(context.state.time)").font(.caption).foregroundStyle(.secondary)
                    }
                }
            } compactLeading: {
                Text(context.state.icon)
            } compactTrailing: {
                Countdown(state: context.state, stale: context.isStale)
                    .font(.caption.monospacedDigit())
                    .frame(maxWidth: 56)
            } minimal: {
                Text(context.state.icon)
            }
            .widgetURL(tripURL(context.attributes.tripId))
        }
    }

    private func tripURL(_ id: String) -> URL? {
        guard let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else { return nil }
        return URL(string: "reisebuch://trip/\(encoded)")
    }
}

/// Countdown bis `target`; veraltet grau mit „Stand unklar“.
private struct Countdown: View {
    let state: ReisebuchActivityAttributes.ContentState
    let stale: Bool

    var body: some View {
        let target = state.targetDate
        if target > Date() {
            Text(timerInterval: Date()...target, countsDown: true)
                .multilineTextAlignment(.trailing)
                .foregroundStyle(stale ? .secondary : .primary)
        } else {
            Text(state.time).foregroundStyle(stale ? .secondary : .primary)
        }
    }
}

private struct LockScreenView: View {
    let attributes: ReisebuchActivityAttributes
    let state: ReisebuchActivityAttributes.ContentState
    let stale: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(attributes.tripTitle).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(state.icon) \(state.title)").font(.headline).lineLimit(2)
                    if let place = state.place { Text(place).font(.subheadline.bold()).lineLimit(1) }
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text("\(state.targetLabel) \(state.time)").font(.caption).foregroundStyle(.secondary)
                    Countdown(state: state, stale: stale).font(.title2.monospacedDigit().bold())
                    if stale { Text("Stand unklar").font(.caption2).foregroundStyle(.secondary) }
                }
            }
            if let live = state.live {
                Text(live).font(.subheadline.bold()).foregroundStyle(state.alert ? .red : .primary)
            }
            if let next = state.next {
                Text("Danach: \(next)").font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
        }
    }
}

// ENDE ReisebuchLiveActivity.swift
