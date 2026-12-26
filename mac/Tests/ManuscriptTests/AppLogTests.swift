import Darwin
import Foundation
import Testing
@testable import Manuscript

private func inScratchFolder(_ body: (URL) throws -> Void) throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: "manuscript-app-log-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: folder) }
    try body(folder)
}

private func mode(_ url: URL) -> String? {
    var info = stat()
    guard lstat(url.path, &info) == 0 else { return nil }
    return String(info.st_mode & 0o777, radix: 8)
}

private func write(_ text: String, to url: URL, mode: mode_t) throws {
    try Data(text.utf8).write(to: url)
    #expect(chmod(url.path, mode) == 0)
}

@Test func aNewLogIsPrivate() throws {
    try inScratchFolder { folder in
        let log = AppLog.open(in: folder)
        defer { close(log.fd) }
        log.mark("launch")
        #expect(log.url == folder.appending(path: "server.log"))
        #expect(mode(log.url) == "600")
        #expect(log.tail().contains("launch"))
    }
}

@Test func theLogOfTheLastStartBecomesPrivate() throws {
    try inScratchFolder { folder in
        try write("last start\n", to: folder.appending(path: "server.log"), mode: 0o644)
        let log = AppLog.open(in: folder)
        defer { close(log.fd) }
        let previous = folder.appending(path: "server.previous.log")
        #expect(try String(contentsOf: previous, encoding: .utf8) == "last start\n")
        #expect(mode(previous) == "600")
        #expect(mode(log.url) == "600")
        #expect(log.tail() == "")
    }
}

@Test func aPreviousLogFromAnOlderBuildBecomesPrivate() throws {
    try inScratchFolder { folder in
        let previous = folder.appending(path: "server.previous.log")
        try write("older build\n", to: previous, mode: 0o644)
        let log = AppLog.open(in: folder)
        defer { close(log.fd) }
        #expect(try String(contentsOf: previous, encoding: .utf8) == "older build\n")
        #expect(mode(previous) == "600")
    }
}

@Test func aLogThatCannotBeRenamedBecomesPrivate() throws {
    try inScratchFolder { folder in
        try write("kept\n", to: folder.appending(path: "server.log"), mode: 0o644)
        try FileManager.default.createDirectory(at: folder.appending(path: "server.previous.log"), withIntermediateDirectories: false)
        let log = AppLog.open(in: folder)
        defer { close(log.fd) }
        log.mark("launch")
        #expect(mode(log.url) == "600")
        #expect(log.tail().hasPrefix("kept\n"))
    }
}

@Test func bundleIdentifiersUseSeparateLogFolders() {
    #expect(AppLog.logFolder(for: "org.manuscript.app") == "Manuscript")
    #expect(AppLog.logFolder(for: "org.manuscript.app.verify") == "Manuscript-org.manuscript.app.verify")
    #expect(AppLog.logFolder(for: nil) == "Manuscript-unknown")
    #expect(!AppLog.logFolder(for: "../other").contains("/"))
}
