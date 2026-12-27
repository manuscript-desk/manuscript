import Darwin
import Foundation
import ManuscriptCore
import ManuscriptLauncher
import os
import Testing

/// A stand-in launcher: `/bin/sh` runs `<folder>/mac/serve.ts`, a shell script, with the arguments the app passes, so `$2` is the folder.
@MainActor
private final class FakeLauncher {
    nonisolated let folder: URL
    private nonisolated let liveProcessGroup = OSAllocatedUnfairLock<pid_t?>(initialState: nil)
    private(set) var lines: [EventStream.Line] = []
    private(set) var gone: Termination?
    private(set) var goneAt: ContinuousClock.Instant?
    private(set) var aliveWhenGone: [pid_t] = []
    var launcher: LauncherProcess?

    init(_ script: String) throws {
        folder = FileManager.default.temporaryDirectory.appending(path: "launcher-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder.appending(path: "mac"), withIntermediateDirectories: true)
        try "cd \"$2\"\n\(script)".write(to: folder.appending(path: "mac/serve.ts"), atomically: true, encoding: .utf8)
    }

    func start(reapChild: @escaping (pid_t) -> Termination? = LauncherProcess.waitpidReap) throws {
        let config = try ManuscriptConfig.parse(["appDir": folder.path, "node": "/bin/sh", "path": "/usr/bin:/bin", "port": 1]).get()
        let logFD = open("/dev/null", O_WRONLY | O_CLOEXEC)
        let process = try LauncherProcess(
            config: config, logFD: logFD, killAfter: killAfter, reapChild: reapChild,
            onLine: { [unowned self] line in lines.append(line) },
            onGone: { [unowned self] how in
                aliveWhenGone = pids().filter(alive)
                if aliveWhenGone.isEmpty { liveProcessGroup.withLock { $0 = nil } }
                goneAt = .now
                gone = how
                close(logFD)
            })
        launcher = process
        let pid = process.pid
        liveProcessGroup.withLock { $0 = pid }
    }

    /// The pids that the script wrote to `pids`, one per line.
    func pids() -> [pid_t] {
        let text = (try? String(contentsOf: folder.appending(path: "pids"), encoding: .utf8)) ?? ""
        return text.split(separator: "\n").compactMap { pid_t($0) }
    }

    func waitUntil(_ seconds: Double = 10, _ done: () -> Bool) async {
        let deadline = ContinuousClock.now + .seconds(seconds)
        while !done(), ContinuousClock.now < deadline { try? await Task.sleep(for: .milliseconds(10)) }
    }

    /// A test that failed can leave the stand-in's group running, so that group is ended here.
    deinit {
        if let pid = liveProcessGroup.withLock({ let current = $0; $0 = nil; return current }) {
            killpg(pid, SIGKILL)
        }
        try? FileManager.default.removeItem(at: folder)
    }
}

private func alive(_ pid: pid_t) -> Bool { kill(pid, 0) == 0 || errno == EPERM }

private let killAfter = Duration.milliseconds(400)

@MainActor
@Test func itReportsTheEventsAndTheExitStatus() async throws {
    let fake = try FakeLauncher(#"""
        printf '{"type":"building","reason":"no-build"}\n{"type":"ready","url":"http://127.0.0.1:1"}\n' >&3
        exit 7
        """#)
    try fake.start()
    await fake.waitUntil { fake.gone != nil }
    #expect(fake.lines == [.event(.building(.noBuild)), .event(.ready(URL(string: "http://127.0.0.1:1")!))])
    #expect(fake.gone == .exit(7))
}

@MainActor
@Test func itReportsGoneOnlyWhenTheWholeGroupHasEnded() async throws {
    let fake = try FakeLauncher("""
        sleep 60 &
        echo $! > pids
        exit 0
        """)
    try fake.start()
    await fake.waitUntil { fake.gone != nil }
    #expect(fake.gone == .exit(0))
    #expect(fake.pids().count == 1)
    #expect(fake.aliveWhenGone == [])
}

@MainActor
@Test func itKillsAChildThatIgnoresSIGTERMAfterTheKillDelay() async throws {
    let fake = try FakeLauncher("""
        sh -c 'trap "" TERM; echo $$ > pids; while :; do sleep 0.1; done' &
        while [ ! -s pids ]; do sleep 0.01; done
        exit 0
        """)
    let start = ContinuousClock.now
    try fake.start()
    await fake.waitUntil { fake.gone != nil }
    #expect(fake.gone == .exit(0))
    #expect(fake.aliveWhenGone == [])
    let waited = try #require(fake.goneAt) - start
    #expect(waited >= killAfter && waited < killAfter + .seconds(5))
}

@MainActor
@Test func terminateEndsALauncherThatObeysSIGTERMAtOnce() async throws {
    let fake = try FakeLauncher("""
        sleep 60 &
        echo $! > pids
        printf '{"type":"ready","url":"http://127.0.0.1:1"}\\n' >&3
        wait
        """)
    try fake.start()
    await fake.waitUntil { !fake.lines.isEmpty }
    let start = ContinuousClock.now
    fake.launcher?.terminate()
    await fake.waitUntil { fake.gone != nil }
    #expect(fake.gone == .signal(SIGTERM))
    #expect(fake.aliveWhenGone == [])
    #expect(try #require(fake.goneAt) - start < killAfter)
}

@MainActor
@Test func terminateKillsALauncherThatIgnoresSIGTERMAfterTheKillDelay() async throws {
    let fake = try FakeLauncher("""
        trap '' TERM
        echo $$ > pids
        printf '{"type":"building","reason":"inputs-changed"}\\n' >&3
        while :; do sleep 0.1; done
        """)
    try fake.start()
    await fake.waitUntil { !fake.lines.isEmpty }
    let start = ContinuousClock.now
    fake.launcher?.terminate()
    await fake.waitUntil { fake.gone != nil }
    #expect(fake.gone == .signal(SIGKILL))
    #expect(fake.aliveWhenGone == [])
    let waited = try #require(fake.goneAt) - start
    #expect(waited >= killAfter && waited < killAfter + .seconds(5))
}

@MainActor
@Test func aLauncherThatClosesItsEventPipeIsStillReportedWhenItExits() async throws {
    let fake = try FakeLauncher(#"""
        printf '{"type":"ready","url":"http://127.0.0.1:1"}\n' >&3
        exec 3>&-
        sleep 0.3
        exit 2
        """#)
    try fake.start()
    await fake.waitUntil { fake.gone != nil }
    #expect(fake.lines == [.event(.ready(URL(string: "http://127.0.0.1:1")!))])
    #expect(fake.gone == .exit(2))
}

@MainActor
@Test func anExitEventBeforeWaitpidCanReapStillReportsGone() async throws {
    let fake = try FakeLauncher("""
        sleep 0.1
        exit 3
        """)
    var started = false
    var postExitAttempts = 0
    try fake.start { pid in
        if started {
            postExitAttempts += 1
            if postExitAttempts == 1 { return nil }
        }
        return LauncherProcess.waitpidReap(pid)
    }
    started = true
    await fake.waitUntil { fake.gone != nil }
    #expect(postExitAttempts >= 2)
    #expect(fake.gone == .exit(3))
}

@MainActor
@Test func aLauncherThatCannotStartIsASpawnError() throws {
    let config = try ManuscriptConfig.parse(["appDir": "/tmp", "node": "/nonexistent/node", "path": "/usr/bin:/bin", "port": 1]).get()
    #expect(throws: SpawnError.self) {
        _ = try LauncherProcess(config: config, logFD: 2, onLine: { _ in }, onGone: { _ in })
    }
}
