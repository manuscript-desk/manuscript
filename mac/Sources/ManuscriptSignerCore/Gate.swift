import Darwin
import Foundation

func cStrings<T>(_ strings: [String], _ body: (UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>) throws -> T) rethrows -> T {
    var pointers = strings.map { strdup($0) } + [nil]
    defer { for p in pointers { free(p) } }
    return try pointers.withUnsafeMutableBufferPointer { try body($0.baseAddress!) }
}

final class SuspendedChild {
    let pid: Int32
    let identity: Identity
    var input: Descriptor?
    let output: Descriptor
    private var suspended = true
    private(set) var reaped: Int32?

    init(policy: ChromePolicy, profile: String, port: Int, temp: String) throws {
        let binary = try policy.executable()
        let arguments = try policy.arguments(profile: profile, port: port)
        let environment = try cleanEnvironment(temp)
        let (toChrome, writer) = try pair(socket: true)
        let (reader, fromChrome) = try pair(socket: true)
        try writer.nonblocking()
        try reader.nonblocking()
        var actions: posix_spawn_file_actions_t?, attr: posix_spawnattr_t?
        guard posix_spawn_file_actions_init(&actions) == 0 else { throw Refusal.process }
        defer { posix_spawn_file_actions_destroy(&actions) }
        guard posix_spawnattr_init(&attr) == 0 else { throw Refusal.process }
        defer { posix_spawnattr_destroy(&attr) }
        let flags = POSIX_SPAWN_SETSID | POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_START_SUSPENDED | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK
        var defaults = sigset_t(), mask = sigset_t()
        sigemptyset(&mask)
        sigemptyset(&defaults)
        sigaddset(&defaults, SIGPIPE)
        guard posix_spawnattr_setflags(&attr, Int16(bitPattern: UInt16(flags))) == 0,
              posix_spawnattr_setsigdefault(&attr, &defaults) == 0, posix_spawnattr_setsigmask(&attr, &mask) == 0,
              posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDWR, 0) == 0,
              posix_spawn_file_actions_adddup2(&actions, 0, 1) == 0, posix_spawn_file_actions_adddup2(&actions, 0, 2) == 0,
              posix_spawn_file_actions_adddup2(&actions, toChrome.fd, 3) == 0, posix_spawn_file_actions_adddup2(&actions, fromChrome.fd, 4) == 0 else { throw Refusal.process }
        var child: Int32 = 0
        let status = withExtendedLifetime([toChrome, fromChrome]) {
            cStrings([binary] + arguments) { argv in
                cStrings(environment) { envp in posix_spawn(&child, binary, &actions, &attr, argv, envp) }
            }
        }
        guard status == 0 else { throw Refusal.process }
        do {
            do { try policy.verifyRunning(child) } catch { throw Refusal.policy }
            guard let start = processStart(child) else { throw Refusal.process }
            identity = Identity(pid: child, lstart: start)
        } catch {
            kill(child, SIGKILL)
            _ = waitChild(child, nil, 0)
            throw error
        }
        pid = child
        input = writer
        output = reader
    }

    func activate() throws {
        guard suspended, reaped == nil, kill(pid, SIGCONT) == 0 else { throw Refusal.process }
        suspended = false
        guard try identity.stillPresent() else { throw Refusal.process }
    }

    func endPipe() {
        input = nil
        if suspended { killAndWait() }
    }

    func killAndWait() {
        guard reaped == nil else { return }
        kill(pid, SIGKILL)
        var status: Int32 = 0
        if waitChild(pid, &status, 0) == pid { reaped = status }
    }

    @discardableResult
    func reap() -> Int32? {
        var status: Int32 = 0
        if reaped == nil, waitChild(pid, &status, WNOHANG) == pid { reaped = status }
        return reaped
    }

    func stop(grace: Int = 10) {
        endPipe()
        for seconds in [grace, 2] {
            let deadline = ContinuousClock.now + .seconds(seconds)
            while reap() == nil, ContinuousClock.now < deadline { usleep(20_000) }
            if reaped != nil { return }
            if seconds == grace { kill(pid, SIGTERM) }
        }
        killAndWait()
    }
}
