//
//  V16Tests.swift
//  ReisebuchTests
//
//  1.6.0: Ausgabe per Foto, Umrechnung, Einreise-Checkliste, Suche im Inhalt, automatische Prüfung, Systemstatus, Einladung.
//

import Foundation
import Testing
@testable import Reisebuch

@MainActor
struct V16Tests {

    private func costs(_ json: String) throws -> TripCosts {
        try APIClient.decode(TripCosts.self, from: Data(json.utf8))
    }

    private let twoCurrencies = """
    {"currencies":[{"currency":"EUR","total":500,"paid":500,"open":0,"unstated":0,"groups":[]},
                   {"currency":"USD","total":21,"paid":21,"open":0,"unstated":0,"groups":[]}],
     "withoutCurrency":[],"missingPrice":[],"due":[],"entries":[],
     "converted":{"currency":"CHF","total":488.8,"paid":488.8,"open":0,"rateDate":"2026-12-18","missing":["AED"]}}
    """

    // MARK: Kosten

    @Test func receiptOnlyForEditorsWithAI() {
        #expect(ReceiptLogic.shows(canEdit: true, aiEnabled: true))
        #expect(!ReceiptLogic.shows(canEdit: false, aiEnabled: true))
        #expect(!ReceiptLogic.shows(canEdit: true, aiEnabled: nil))
        #expect(ReceiptLogic.filename(Date(timeIntervalSince1970: 0), ext: "jpg").hasPrefix("Beleg "))
        #expect(EditLogicKinds.hasExpense)
        #expect(Labels.itemType("expense") == ("🧾", "Ausgabe"))
    }

    @Test func convertedCosts() throws {
        let c = try costs(twoCurrencies)
        #expect(c.converted?.total == 488.8)
        #expect(ConvertLogic.shows(c, home: nil, serverKnows: true))
        #expect(!ConvertLogic.shows(c, home: nil, serverKnows: false), "älterer Server: kein Abschnitt")
        #expect(ConvertLogic.options(c).prefix(3) == ["EUR", "USD", "CHF"], "Währungen der Reise zuerst, ohne Doppelte")
        #expect(ConvertLogic.total(c.converted!).hasPrefix("ca. "))
        #expect(ConvertLogic.note(c.converted!).contains("Ohne Kurs und nicht enthalten: AED"))
        #expect(ConvertLogic.body(nil) == ["homeCurrency": .null])
        #expect(ConvertLogic.body("CHF") == ["homeCurrency": .string("CHF")])
        // Älterer Server ohne Feld: dekodiert trotzdem.
        let old = try costs(#"{"currencies":[],"withoutCurrency":[],"missingPrice":[],"due":[],"entries":[]}"#)
        #expect(old.converted == nil)
        #expect(ConvertLogic.emptyText(old, home: "CHF") == "Alle Beträge sind schon in CHF.")
    }

    // MARK: Einreise

    @Test func entryResponseAndLogic() throws {
        let json = """
        {"nationality":"Schweiz","stale":false,"available":true,
         "check":{"status":"done","nationality":"Schweiz","summary":"s","points":[
           {"country":"Tunesien","topic":"passport","title":"Pass 6 Monate","text":"t","source":{"title":"EDA","url":"https://www.eda.admin.ch/t"}},
           {"country":"Italien","topic":"other","title":"ID genügt","text":"t","source":{"title":"EDA","url":"https://www.eda.admin.ch/i"}},
           {"country":"Tunesien","topic":"visa","title":"Kein Visum","text":"t","source":{"title":"","url":"https://www.eda.admin.ch/t"}}]}}
        """
        let r = try APIClient.decode(EntryResponse.self, from: Data(json.utf8))
        let groups = EntryLogic.byCountry(r.check!.points)
        #expect(groups.map(\.country) == ["Tunesien", "Italien"], "Reihenfolge des Servers")
        #expect(groups[0].points.count == 2)
        #expect(EntryLogic.topic("visa") == "Visum / Genehmigung")
        #expect(EntryLogic.buttonTitle(r.check) == "Neu prüfen")
        #expect(EntryLogic.buttonTitle(nil) == "Einreise prüfen")
        #expect(EntryLogic.canStart(nationality: "Schweiz", response: r))
        #expect(!EntryLogic.canStart(nationality: "S", response: r))
        let pending = EntryResponse(nationality: "Schweiz", check: EntryCheckData(status: "pending", nationality: "Schweiz"), stale: false, available: true)
        #expect(!EntryLogic.canStart(nationality: "Schweiz", response: pending), "läuft schon")
        let noAI = EntryResponse(nationality: nil, check: nil, stale: false, available: false)
        #expect(!EntryLogic.canStart(nationality: "Schweiz", response: noAI))
    }

    @Test func readinessEntryJumpAndCount() {
        let entry = ReadinessPoint(code: "entry", level: "info", title: "Einreise-Checkliste", text: "Italien: ID genügt", count: 1, target: "entry")
        let open = ReadinessPoint(code: "warnings", level: "warning", title: "Knappe Zeiten", text: nil, count: 2, target: "timeline")
        #expect(ReadinessLogic.jump("entry", tabs: [.timeline]) == .entry)
        #expect(ReadinessLogic.summary([entry]) == "alles erledigt", "die fertige Checkliste ist nichts Offenes")
        #expect(ReadinessLogic.icon([entry]) == "✅")
        #expect(ReadinessLogic.summary([entry, open]) == "1 offen")
        #expect(ReadinessLogic.icon([entry, open]) == "🧳")
    }

    // MARK: Suche im Inhalt

    @Test func docSearch() throws {
        let json = """
        {"documents":3,"indexed":2,"meaning":true,"results":[
          {"attachmentId":"a1","filename":"faehre.txt","snippet":"Abfahrt 09:15","score":1.2,"how":"meaning"},
          {"attachmentId":"a2","filename":"hotel.txt","snippet":"…Frühstück…","score":1,"how":"words"}]}
        """
        let r = try APIClient.decode(DocSearchResponse.self, from: Data(json.utf8))
        #expect(DocSearchLogic.how(r.results[0]) == "ähnlicher Sinn")
        #expect(DocSearchLogic.how(r.results[1]) == nil)
        #expect(DocSearchLogic.footer(r) == "2 von 3 Dokumenten durchsuchbar, der Rest folgt in wenigen Minuten. Suche nach Wörtern und Sinn (Ollama).")
        #expect(!DocSearchLogic.ready(" a "))
        #expect(DocSearchLogic.ready("ab"))
        #expect(DocSearchLogic.path(tripId: "t1", query: " Frühstück & Bar ") == "/api/trips/t1/doc-search?q=Fr%C3%BChst%C3%BCck%20%26%20Bar")
    }

    // MARK: Einstellungen, Prüfung, Status, Einladung

    @Test func settingsAndReviewFields() throws {
        let s = try APIClient.decode(UserSettings.self, from: Data("""
        {"pace":{"enabled":false,"factor":1.5,"extraMinutes":0},
         "notifications":{"enabled":true,"boarding":true,"boardingLead":60,"excursion":true,"excursionLead":45,"transport":true,
                          "transportLead":90,"flightLead":180,"infoChange":true,"autoReview":false},
         "homeCurrency":"CHF","nationality":"Schweiz"}
        """.utf8))
        #expect(s.homeCurrency == "CHF")
        #expect(s.nationality == "Schweiz")
        #expect(s.notifications.autoReview == false)
        let review = try APIClient.decode(TripReview.self, from: Data(#"{"status":"done","summary":"ok","findings":[],"error":null,"finishedAt":null,"model":"x","auto":true}"#.utf8))
        #expect(review.auto == true)
    }

    @Test func statusLines() throws {
        let s = try APIClient.decode(AdminStatus.self, from: Data("""
        {"backup":{"latest":"bordbuch-2026-12-19.db","check":null,
                   "copy":{"dir":"/backup-extern","ok":false,"at":null,"file":null,"uploads":0,"message":"Ordner /backup-extern fehlt"}},
         "docIndex":{"documents":10,"indexed":8,"withMeaning":8}}
        """.utf8))
        let copy = StatusLogic.copyLine(s.backup?.copy)
        #expect(copy?.warn == true)
        #expect(copy?.text.contains("fehlt") == true)
        #expect(StatusLogic.copyLine(AdminStatus.BackupCopy(dir: "/x", ok: true, file: "b.db", uploads: 3))?.text == "✓ Zweite Sicherung in /x: b.db, 3 Dokumente")
        #expect(StatusLogic.docIndexLine(s.docIndex) == "Suche im Inhalt: 8 von 10 Dokumenten durchsuchbar, 8 auch nach Sinn (Ollama)")
        #expect(StatusLogic.copyLine(nil) == nil)
    }

    @Test func inviteMentionsApp() {
        let t = Invite.text(displayName: "Anna", username: "anna", password: nil, address: "x")
        #expect(t.contains("iPhone-App"))
        #expect(t.contains("UDID"))
    }
}

/// Kleine Hilfe: die Auswahl der Eintragsarten enthält „Ausgabe“.
enum EditLogicKinds {
    @MainActor static var hasExpense: Bool { ItemKinds.all.contains("expense") }
}

// ENDE V16Tests.swift
