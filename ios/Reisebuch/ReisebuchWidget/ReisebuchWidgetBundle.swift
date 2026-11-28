//
//  ReisebuchWidgetBundle.swift
//  ReisebuchWidget
//
//  Einstieg der Widget-Erweiterung: Widget „Nächster Termin“ und seit 0.10.0 die Live-Aktivität (Sperrbildschirm am Reisetag).
//

import WidgetKit
import SwiftUI

@main
struct ReisebuchWidgetBundle: WidgetBundle {
    var body: some Widget {
        ReisebuchWidget()
        ReisebuchLiveActivity()
    }
}
