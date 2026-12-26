import Darwin
import Foundation

public final class SignerProcess {
    public let pid: Int32
    private var app: Descriptor?
    private var node: Descriptor?
    public var nodeFD: Int32 { node!.fd }

    public init(helper: URL) throws {
        try verifySignature(helper.path, requirement: #"identifier "org.manuscript.app.signer""#)
        let (app, control) = try pair(socket: true)
        let (node, transport) = try pair(socket: true)
        var yes: Int32 = 1
        guard setsockopt(app.fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size)) == 0 else { throw Refusal.io }
        try app.nonblocking()
        var actions: posix_spawn_file_actions_t?, attr: posix_spawnattr_t?
        guard posix_spawn_file_actions_init(&actions) == 0, posix_spawnattr_init(&attr) == 0 else { throw Refusal.process }
        defer { posix_spawn_file_actions_destroy(&actions); posix_spawnattr_destroy(&attr) }
        guard posix_spawnattr_setflags(&attr, Int16(bitPattern: UInt16(POSIX_SPAWN_CLOEXEC_DEFAULT))) == 0,
              posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDWR, 0) == 0,
              posix_spawn_file_actions_adddup2(&actions, 0, 1) == 0, posix_spawn_file_actions_adddup2(&actions, 0, 2) == 0,
              posix_spawn_file_actions_adddup2(&actions, control.fd, 3) == 0,
              posix_spawn_file_actions_adddup2(&actions, transport.fd, 4) == 0 else { throw Refusal.process }
        var child: Int32 = 0
        let code = withExtendedLifetime([control, transport]) {
            cStrings([helper.path, "--app-fd", "3", "--node-fd", "4"]) { args in
                cStrings([]) { env in posix_spawn(&child, helper.path, &actions, &attr, args, env) }
            }
        }
        guard code == 0 else { throw Refusal.process }
        self.app = app
        self.node = node
        pid = child
    }

    public func configure(profile: String, repo: String, server: Int32) throws {
        node = nil
        guard let start = processStart(server), let app else { throw Refusal.process }
        var data = try JSONEncoder().encode(SignerConfiguration(profile: profile, repo: repo, server: server, started: start))
        data.append(10)
        guard data.count <= 8192 else { throw Refusal.policy }
        try app.writeAll(data)
    }

    public func takeNoticeSource() -> DispatchSourceRead {
        let channel = app!
        let source = DispatchSource.makeReadSource(fileDescriptor: channel.fd, queue: .main)
        source.setCancelHandler { withExtendedLifetime(channel) {} }
        app = nil
        return source
    }

    public func closeChannels() { node = nil; app = nil }
}
