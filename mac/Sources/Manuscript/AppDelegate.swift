import AppKit
import ManuscriptCore
import ManuscriptLauncher

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private let config = ManuscriptConfig.parse(Bundle.main.object(forInfoDictionaryKey: "ManuscriptConfig"))
    private let log = AppLog.open()
    private var state = ServerState.stopped
    private var launcher: AppRuntime?
    private var cleanupPending = false
    private var window: MainWindow?
    private var replyPending = false
    private var startupLimit: Task<Void, Never>?

    func applicationDidFinishLaunching(_ notification: Notification) {
        log.mark("launch")
        NSWindow.allowsAutomaticWindowTabbing = false
        ThemeBridge.applySaved()
        NSApp.mainMenu = makeMainMenu()
        send(.start)
        let log = log
        let port = try? config.get().port
        let window = MainWindow(log: log, port: port, onRetry: { [weak self] in self?.send(.start) }, onShowLog: { NSWorkspace.shared.open(log.url) })
        window.render(state)
        window.show()
        self.window = window
    }

    private func send(_ input: ServerInput) {
        let previous = state
        let (next, effect) = reduce(state, input)
        state = next
        window?.render(next)
        updateStartupLimit(from: previous, to: next)
        if let effect { perform(effect) }
    }

    private func updateStartupLimit(from previous: ServerState, to next: ServerState) {
        switch startupLimitAction(from: previous, to: next) {
        case .keep:
            return
        case .cancel:
            startupLimit?.cancel()
            startupLimit = nil
        case .arm(let limit):
            startupLimit?.cancel()
            startupLimit = Task { [weak self] in
                // The suspending clock stops while the Mac sleeps, so a closed lid does not use up the limit.
                guard (try? await Task.sleep(for: limit.duration, clock: .suspending)) != nil else { return }
                guard let self else { return }
                self.log.mark("start-up limit passed in \(next)")
                self.send(.abandon(Failure(.tooSlow, limit.message, log: self.log.tail())))
            }
        }
    }

    private func perform(_ effect: ServerEffect) {
        switch effect {
        case .spawn:
            switch config {
            case .failure(let error):
                send(.spawnFailed(error.message))
            case .success(let config):
                do {
                    let launcher = try AppRuntime(
                        config: config, logFD: log.fd, log: log.mark,
                        onLine: { [weak self] line in self?.received(line, origin: config.origin) },
                        onGone: { [weak self] how in
                            guard let self else { return }
                            self.log.mark("launcher group gone: \(how)")
                            self.launcher = nil
                            self.cleanupPending = false
                            self.send(.exited(how, log: self.log.tail()))
                        })
                    self.launcher = launcher
                    log.mark("spawned launcher \(launcher.pid)")
                } catch {
                    cleanupPending = error.cleanupPending
                    send(.spawnFailed(error.message, cleanupPending: error.cleanupPending))
                }
            }
        case .terminate:
            if let launcher { launcher.terminate() } else if !cleanupPending { send(.exited(.exit(0))) }
        case .finishQuit:
            if replyPending {
                replyPending = false
                NSApp.reply(toApplicationShouldTerminate: true)
            }
        }
    }

    private func received(_ line: EventStream.Line, origin: URL) {
        switch line {
        case .event(let event):
            log.mark("event \(event)")
            send(launcherInput(event, origin: origin))
        case .unreadable(let text):
            log.mark("unreadable launcher line: \(text)")
        }
    }

    @objc func restartServer(_ sender: Any?) { send(.restart) }
    @objc func showMainWindow(_ sender: Any?) { window?.show() }
    @objc func showServerLog(_ sender: Any?) { NSWorkspace.shared.open(log.url) }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        send(.quit)
        if state == .stopped { return .terminateNow }
        replyPending = true
        return .terminateLater
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window?.show()
        return false
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }
}
