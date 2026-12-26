import AppKit
import Darwin
import Foundation
import ManuscriptCore
import Testing
@testable import Manuscript

@MainActor
private func withMainWindow(
    savedFrame: String? = nil,
    _ body: (MainWindow) throws -> Void
) throws {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)

    let autosaveName = "MainWindowTest-\(UUID().uuidString)"
    let autosaveKey = "NSWindow Frame \(autosaveName)"
    if let savedFrame {
        UserDefaults.standard.set(savedFrame, forKey: autosaveKey)
    }
    defer { UserDefaults.standard.removeObject(forKey: autosaveKey) }

    let folder = FileManager.default.temporaryDirectory.appending(path: "manuscript-window-test-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: folder) }

    let log = AppLog.open(in: folder)
    defer { close(log.fd) }

    let mainWindow = MainWindow(log: log, port: 3000, frameAutosaveName: autosaveName, onRetry: {}, onShowLog: {})
    defer { mainWindow.window.orderOut(nil) }
    try body(mainWindow)
}

@MainActor
private func fullScreenMenuItem(in menu: NSMenu) -> NSMenuItem? {
    for item in menu.items {
        if item.action == #selector(NSWindow.toggleFullScreen(_:)) { return item }
        if let submenu = item.submenu, let match = fullScreenMenuItem(in: submenu) { return match }
    }
    return nil
}

@MainActor
@Test func mainWindowSupportsResizingAndNativeFullScreen() throws {
    try withMainWindow { mainWindow in
        let window = mainWindow.window
        #expect(window.styleMask.contains(.titled))
        #expect(window.styleMask.contains(.closable))
        #expect(window.styleMask.contains(.miniaturizable))
        #expect(window.styleMask.contains(.resizable))
        #expect(window.minSize == NSSize(width: 900, height: 600))
        #expect(window.collectionBehavior.contains(.fullScreenPrimary))
        #expect(window.standardWindowButton(.zoomButton)?.isEnabled == true)

        let menu = makeMainMenu()
        let item = try #require(fullScreenMenuItem(in: menu))
        #expect(item.keyEquivalent == "f")
        #expect(item.keyEquivalentModifierMask == [.command, .control])
        #expect(window.validateUserInterfaceItem(item))
    }
}

@MainActor
@Test func mainWindowCanResizeFreelyWhileShowingStatusViews() throws {
    try withMainWindow { mainWindow in
        let window = mainWindow.window

        mainWindow.render(.starting)
        window.layoutIfNeeded()
        #expect(window.frame.width >= 900)

        window.setFrame(NSRect(x: 0, y: 0, width: 1440, height: 900), display: false)
        window.layoutIfNeeded()
        #expect(window.frame.size == NSSize(width: 1440, height: 900))

        window.setFrame(NSRect(x: 0, y: 0, width: 1680, height: 1020), display: false)
        window.layoutIfNeeded()
        #expect(window.frame.size == NSSize(width: 1680, height: 1020))

        let failure = Failure(.badConfig, "Server failed to start for layout verification.", log: "line 1\nline 2\n")
        mainWindow.render(.failed(failure))
        window.layoutIfNeeded()
        #expect(window.frame.size == NSSize(width: 1680, height: 1020))

        window.setFrame(NSRect(x: 0, y: 0, width: 1200, height: 760), display: false)
        window.layoutIfNeeded()
        #expect(window.frame.size == NSSize(width: 1200, height: 760))

        window.setFrame(NSRect(x: 0, y: 0, width: 900, height: 600), display: false)
        window.layoutIfNeeded()
        #expect(window.frame.size == NSSize(width: 900, height: 600))
    }
}

@MainActor
@Test func mainWindowClampsUndersizedSavedFrameToMinimumSize() throws {
    try withMainWindow(savedFrame: "100 100 704 600 0 0 1920 1080 ") { mainWindow in
        mainWindow.render(.starting)
        mainWindow.window.layoutIfNeeded()
        #expect(mainWindow.window.frame.width >= 900)
        #expect(mainWindow.window.frame.height >= 600)
    }
}

@MainActor
@Test func popupWindowSupportsResizingAndNativeFullScreen() {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)

    let popup = MainWindow.makePopupWindow(for: URL(string: "http://127.0.0.1:3000/figures/diagram.pdf")!)
    defer { popup.orderOut(nil) }

    #expect(popup.styleMask.contains(.resizable))
    #expect(popup.minSize == NSSize(width: 480, height: 360))
    #expect(popup.collectionBehavior.contains(.fullScreenPrimary))
    let item = NSMenuItem(title: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
    #expect(popup.validateUserInterfaceItem(item))
}
