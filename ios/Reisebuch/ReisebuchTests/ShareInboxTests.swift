//
//  ShareInboxTests.swift
//  ReisebuchTests
//
//  Auftrag 1.2.0: Teilen „Automatisch zuordnen“ (Mehrteil-Body mit mehreren Dateien und Feld `text`, Grenze 10 Dateien, Sichtbarkeit nach
//  /ai/status, gemerkte Wahl) und `source` im Posteingang.
//

import Foundation
import Testing
@testable import Reisebuch

@MainActor
struct ShareInboxTests {

    private func temp(_ name: String, _ content: String) throws -> URL {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appendingPathComponent(name)
        try Data(content.utf8).write(to: url)
        return url
    }

    @Test func bodyWithSeveralFilesAndText() throws {
        let a = try temp("a.pdf", "PDFDATA")
        let b = try temp("b.jpg", "JPGDATA")
        let out = try InboxUpload.writeBody(files: [(a, "Buchung.pdf"), (b, "Screenshot 1.jpg")], text: "Hallo https://example.org",
                                            boundary: "B1")
        defer { try? FileManager.default.removeItem(at: out) }
        let body = try #require(String(data: try Data(contentsOf: out), encoding: .utf8))
        let expected = "--B1\r\nContent-Disposition: form-data; name=\"file\"; filename=\"Buchung.pdf\"\r\nContent-Type: application/pdf\r\n\r\n"
            + "PDFDATA\r\n"
            + "--B1\r\nContent-Disposition: form-data; name=\"file\"; filename=\"Screenshot 1.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n"
            + "JPGDATA\r\n"
            + "--B1\r\nContent-Disposition: form-data; name=\"text\"\r\n\r\n"
            + "Hallo https://example.org"
            + "\r\n--B1--\r\n"
        #expect(body == expected)
    }

    @Test func bodyWithoutTextOrOnlyText() throws {
        let a = try temp("a.txt", "X")
        let out = try InboxUpload.writeBody(files: [(a, "Mail.eml")], text: "  ", boundary: "B2")
        defer { try? FileManager.default.removeItem(at: out) }
        let body = try #require(String(data: try Data(contentsOf: out), encoding: .utf8))
        #expect(body == "--B2\r\nContent-Disposition: form-data; name=\"file\"; filename=\"Mail.eml\"\r\nContent-Type: message/rfc822\r\n\r\nX\r\n--B2--\r\n")
        #expect(!body.contains("name=\"text\""))
        let onlyText = try InboxUpload.writeBody(files: [], text: "Link", boundary: "B3")
        defer { try? FileManager.default.removeItem(at: onlyText) }
        let t = try #require(String(data: try Data(contentsOf: onlyText), encoding: .utf8))
        #expect(t == "--B3\r\nContent-Disposition: form-data; name=\"text\"\r\n\r\nLink\r\n--B3--\r\n")
    }

    @Test func limitOfTenFiles() {
        #expect(InboxUpload.limitError(fileCount: 10) == nil)
        #expect(InboxUpload.limitError(fileCount: 0) == nil)
        #expect(InboxUpload.limitError(fileCount: 11) == "Höchstens 10 Dateien auf einmal.")
    }

    @Test func autoOnlyWithAI() {
        #expect(InboxUpload.showsAuto(AIStatus(enabled: true)))
        #expect(!InboxUpload.showsAuto(AIStatus(enabled: false)))
        #expect(!InboxUpload.showsAuto(AIStatus()))
        #expect(!InboxUpload.showsAuto(nil))
    }

    @Test func remembersLastChoice() throws {
        let defaults = try #require(UserDefaults(suiteName: "ShareInboxTests-\(UUID().uuidString)"))
        #expect(ShareChoice.load(defaults) == nil)
        ShareChoice.save(.auto, defaults)
        #expect(ShareChoice.load(defaults) == "auto")
        #expect(ShareChoice.preselect(stored: "auto", autoAvailable: true, tripIds: ["t1"], fallback: "t1") == .auto)
        #expect(ShareChoice.preselect(stored: "auto", autoAvailable: false, tripIds: ["t1"], fallback: "t1") == .trip("t1"))
        ShareChoice.save(.trip("t2"), defaults)
        #expect(ShareChoice.load(defaults) == "t2")
        #expect(ShareChoice.preselect(stored: "t2", autoAvailable: true, tripIds: ["t1", "t2"], fallback: "t1") == .trip("t2"))
        #expect(ShareChoice.preselect(stored: "t9", autoAvailable: true, tripIds: ["t1"], fallback: "t1") == .trip("t1"))
        #expect(ShareChoice.preselect(stored: nil, autoAvailable: true, tripIds: [], fallback: nil) == nil)
    }

    @Test func decodeSource() throws {
        let mails = try APIClient.decode([InboxMail].self, from: Data("""
        [{"id":"a","source":"share","subject":"Geteilt","status":"analyzed"},{"id":"b","source":"mail","subject":"Mail"},
         {"id":"c","subject":"Alt"},{"id":"d","source":"share","status":"pending"}]
        """.utf8))
        #expect(mails.map(\.source) == ["share", "mail", nil, "share"])
        #expect(MailLogic.title(mails[0]) == "📎 Geteilt")
        #expect(MailLogic.title(mails[1]) == "📧 Mail")
        #expect(MailLogic.title(mails[2]) == "📧 Alt")
        #expect(!MailLogic.hasActions(mails[3]))
        #expect(MailLogic.inboxNote.hasPrefix("Weitergeleitete Buchungsmails und vom iPhone geteilte Dokumente"))
    }
}

// ENDE ShareInboxTests.swift
