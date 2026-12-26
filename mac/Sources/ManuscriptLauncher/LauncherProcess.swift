import Darwin
import Foundation
import ManuscriptCore

public struct SpawnError: Error {
    public let message: String
    public let cleanupPending: Bool

    init(message: String, cleanupPending: Bool = false) {
        self.message = message
        self.cleanupPending = cleanupPending
    }
}

/// `node mac/serve.ts` as the leader of its own process group.
/// It reports gone only when every process in the group has ended.
@MainActor
public final class LauncherProcess {
    public let pid: pid_t
    private var stdinWrite: Int32?
    private var eventsRead: Int32?
    private var stream = EventStream()
    private var readSource: DispatchSourceRead?
    private var exitSource: DispatchSourceProcess?
    private var drainTimer: DispatchSourceTimer?
    private var termination: Termination?
    private let killAfter: Duration
    private let reapChild: (pid_t) -> Termination?
    private var killAt: ContinuousClock.Instant?
    private var killed = false
    private let onLine: (EventStream.Line) -> Void
    private let onGone: (Termination) -> Void

    public init(config: ManuscriptConfig, logFD: Int32, signerFD: Int32? = nil, approvedProfile: String? = nil, killAfter: Duration = .seconds(3), reapChild: @escaping (pid_t) -> Termination? = LauncherProcess.waitpidReap, onLine: @escaping (EventStream.Line) -> Void, onGone: @escaping (Termination) -> Void) throws(SpawnError) {
        var input: [Int32] = [0, 0]
        var events: [Int32] = [0, 0]
        guard pipe(&input) == 0 else { throw SpawnError(message: "Manuscript could not make a pipe: \(String(cString: strerror(errno))).") }
        guard pipe(&events) == 0 else {
            let reason = String(cString: strerror(errno))
            input.forEach { close($0) }
            throw SpawnError(message: "Manuscript could not make a pipe: \(reason).")
        }
        var raised: [Int32] = []
        let originals = input + events
        for (index, fd) in originals.enumerated() {
            do { raised.append(try Self.raise(fd)) }
            catch {
                raised.forEach { close($0) }
                originals.dropFirst(index + 1).forEach { close($0) }
                throw error
            }
        }
        let childStdin = raised[0], parentStdin = raised[1]
        let parentEvents = raised[2], childEvents = raised[3]
        _ = fcntl(parentEvents, F_SETFL, O_NONBLOCK)

        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_adddup2(&actions, childStdin, 0)
        posix_spawn_file_actions_adddup2(&actions, logFD, 1)
        posix_spawn_file_actions_adddup2(&actions, logFD, 2)
        posix_spawn_file_actions_adddup2(&actions, childEvents, 3)

        if let signerFD { posix_spawn_file_actions_adddup2(&actions, signerFD, 4) }

        var attributes: posix_spawnattr_t?
        posix_spawnattr_init(&attributes)
        defer { posix_spawnattr_destroy(&attributes) }
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK))
        posix_spawnattr_setpgroup(&attributes, 0)
        var defaults = sigset_t()
        sigemptyset(&defaults)
        for signal in [SIGPIPE, SIGTERM, SIGINT, SIGHUP, SIGQUIT] { sigaddset(&defaults, signal) }
        posix_spawnattr_setsigdefault(&attributes, &defaults)
        var unblocked = sigset_t()
        sigemptyset(&unblocked)
        posix_spawnattr_setsigmask(&attributes, &unblocked)

        let arguments = [config.node.path, config.launcher.path, "--app-dir", config.appDir.path, "--port", String(config.port)]
        var environment = ProcessInfo.processInfo.environment
        if signerFD != nil {
            environment["MANUSCRIPT_DESKTOP_SIGNER"] = "1"
            environment["MANUSCRIPT_SIGNER_FD"] = "4"
            environment["MANUSCRIPT_RESEARCH_PROFILE"] = approvedProfile
        }
        environment["PATH"] = config.path
        var child: pid_t = 0
        let status = Self.withCStrings(arguments) { argv in
            Self.withCStrings(environment.map { "\($0.key)=\($0.value)" }) { envp in
                posix_spawn(&child, config.node.path, &actions, &attributes, argv, envp)
            }
        }
        close(childStdin)
        close(childEvents)
        guard status == 0 else {
            close(parentStdin)
            close(parentEvents)
            throw SpawnError(message: "Manuscript could not start node at \(config.node.path): \(String(cString: strerror(status))). Run npm run mac again.")
        }

        pid = child
        self.killAfter = killAfter
        self.reapChild = reapChild
        stdinWrite = parentStdin
        eventsRead = parentEvents
        self.onLine = onLine
        self.onGone = onGone

        let read = DispatchSource.makeReadSource(fileDescriptor: parentEvents, queue: .main)
        read.setEventHandler { [weak self] in MainActor.assumeIsolated { self?.readEvents() } }
        read.setCancelHandler { close(parentEvents) }
        read.resume()
        readSource = read

        // The exit event can come before waitpid can reap the launcher, so it starts the drain loop, which reaps on every tick.
        let exit = DispatchSource.makeProcessSource(identifier: child, eventMask: .exit, queue: .main)
        exit.setEventHandler { [weak self] in MainActor.assumeIsolated { self?.terminate() } }
        exit.resume()
        exitSource = exit
        reap()
    }

    /// SIGTERM to the whole group, then SIGKILL to whatever is left after `killAfter`.
    public func terminate() {
        if !killed { killpg(pid, SIGTERM) }
        if killAt == nil { killAt = .now + killAfter }
        guard drainTimer == nil else { return }
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now(), repeating: .milliseconds(20))
        timer.setEventHandler { [weak self] in MainActor.assumeIsolated { self?.drain() } }
        timer.resume()
        drainTimer = timer
    }

    public func closeInput() {
        if let stdinWrite { close(stdinWrite); self.stdinWrite = nil }
    }

    private func reap() {
        guard termination == nil, let how = reapChild(pid) else { return }
        termination = how
        terminate()
    }

    public nonisolated static func waitpidReap(_ pid: pid_t) -> Termination? {
        var status: Int32 = 0
        guard waitpid(pid, &status, WNOHANG) == pid else { return nil }
        let signal = status & 0x7f
        return signal == 0 ? .exit((status >> 8) & 0xff) : .signal(signal)
    }

    private func drain() {
        guard let killAt else { return }
        // An unreaped launcher is a zombie that still counts as a member of its group, so reap here too
        // instead of waiting only for the exit event.
        reap()
        let now = ContinuousClock.now
        if !killed, now >= killAt {
            killpg(pid, SIGKILL)
            killed = true
        }
        let groupGone = killpg(pid, 0) == -1 && errno == ESRCH
        guard (termination != nil && groupGone) || now >= killAt + .seconds(2) else { return }
        drainTimer?.cancel()
        drainTimer = nil
        exitSource?.cancel()
        exitSource = nil
        readEvents()
        stopReading()
        closeInput()
        onGone(termination ?? .signal(SIGKILL))
    }

    private func readEvents() {
        guard let fd = eventsRead else { return }
        var buffer = [UInt8](repeating: 0, count: 65_536)
        while true {
            let count = read(fd, &buffer, buffer.count)
            if count > 0 {
                for line in stream.feed(Data(buffer[0..<count])) { onLine(line) }
                continue
            }
            if count == 0 { stopReading() }
            return
        }
    }

    private func stopReading() {
        eventsRead = nil
        readSource?.cancel()
        readSource = nil
    }

    private static func raise(_ fd: Int32) throws(SpawnError) -> Int32 {
        let raised = fcntl(fd, F_DUPFD_CLOEXEC, 10)
        let reason = errno
        close(fd)
        guard raised >= 0 else { throw SpawnError(message: "Manuscript could not duplicate a pipe: \(String(cString: strerror(reason))).") }
        return raised
    }

    private static func withCStrings<Result>(_ strings: [String], _ body: ([UnsafeMutablePointer<CChar>?]) -> Result) -> Result {
        let pointers = strings.map { strdup($0) } + [nil]
        defer { pointers.forEach { free($0) } }
        return body(pointers)
    }
}
