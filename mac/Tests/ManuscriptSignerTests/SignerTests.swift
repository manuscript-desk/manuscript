import Darwin
import Foundation
import Testing
@testable import ManuscriptSignerCore

@Test func fragmentedFramesAndInclusiveMessageLimit() throws {
    let chunk = Data(repeating: 70, count: 65536)
    let frame = Frame(kind: 2, generation: 0x102030405060708, body: chunk)
    let wire = Frame.preamble + frame.encoded()
    var frames = Frames(), count = 0
    for i in stride(from: 0, to: wire.count, by: 7) {
        for received in try frames.feed(wire.subdata(in: i..<min(i + 7, wire.count))) {
            #expect(received.generation == frame.generation && received.body == chunk)
            count += 1
        }
    }
    #expect(count == 1)
    var arena = MessageArena(), sizes: [Int] = []
    let limit = chunk.count * 2
    for _ in 0..<2 { try arena.feed(chunk, limit: limit) { sizes.append($0.count) } }
    var excess = arena
    try arena.feed(Data([0, 1, 2, 0]), limit: limit) { sizes.append($0.count) }
    #expect(sizes == [limit, 2])
    #expect(throws: (any Error).self) { try excess.feed(Data([1, 0]), limit: limit) { _ in } }
}

@Test func rejectsUnknownFramingBeforeAllocatingItsBody() {
    var wire = Frame.preamble + Frame(kind: 1, generation: 0, body: Data([1])).encoded()
    wire[17] = 255
    var decoder = Frames()
    #expect(throws: (any Error).self) { try decoder.feed(wire) }
}

@Test func productionFlagsEnvironmentAndSignature() throws {
    let policy = ProductionChromePolicy()
    let args = try policy.arguments(profile: "/private/tmp/example", port: 3555)
    #expect(args.last == "about:blank")
    #expect(!args.contains("--headless=new"))
    #expect(args.contains("--no-experiments"))
    #expect(args.contains("--disable-breakpad"))
    for name in ["ignore-certificate-errors-spki-list=x", "allow-insecure-localhost", "remote-debugging-port=0",
                 "remote-debugging-address=x", "remote-allow-origins=*", "load-extension=x", "disable-extensions-except=x",
                 "disable-web-security", "unsafely-treat-insecure-origin-as-secure=x", "ssl-key-log-file=x", "log-net-log=x"] {
        #expect(throws: (any Error).self) { try ForbiddenFlags.check(args + ["--" + name]) }
    }
    let env = try cleanEnvironment("/scratch")
    #expect(env.count == 6 && Set(env.map { $0.split(separator: "=")[0] }) == ["HOME", "USER", "LOGNAME", "PATH", "TMPDIR", "MAC_CHROMIUM_TMPDIR"])
    #expect(env.contains("TMPDIR=/scratch") && env.contains("MAC_CHROMIUM_TMPDIR=/scratch"))
    #expect(try policy.executable().hasSuffix("/MacOS/Google Chrome"))
    #expect(throws: (any Error).self) { try verifySignature("/bin/sh", requirement: #"identifier "com.google.Chrome""#) }
}

@Test func custodySeparatesLockMarkerQuarantineAndTemporaryChildren() throws {
    let profile = "/private/tmp/signer-test-" + UUID().uuidString
    let folder = URL(fileURLWithPath: SignerConfiguration.base(profile))
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = try Custody(profile: profile)
    #expect((store.path + "/com.google.Chrome.XXXXXX/SingletonSocket").utf8.count <= 103)
    #expect(throws: (any Error).self) { try Custody(profile: profile) }
    let kept = folder.appending(path: "q/keep")
    try Data([123]).write(to: kept)
    let nested = folder.appending(path: "t/nested")
    try FileManager.default.createDirectory(at: nested, withIntermediateDirectories: false)
    try FileManager.default.createSymbolicLink(at: nested.appending(path: "link"), withDestinationURL: folder.appending(path: "q"))
    try store.empty()
    #expect(try Data(contentsOf: kept) == Data([123]))
    #expect(try FileManager.default.contentsOfDirectory(atPath: store.path).isEmpty)
}

@Test func custodyRefusesCollisionAndWaitsForRecordedChild() throws {
    let profile = "/private/tmp/signer-test-" + UUID().uuidString
    let folder = URL(fileURLWithPath: SignerConfiguration.base(profile))
    defer { try? FileManager.default.removeItem(at: folder) }
    let task = Process()
    task.executableURL = URL(fileURLWithPath: "/bin/sleep")
    task.arguments = ["0.5"]
    try task.run()
    defer { task.waitUntilExit() }
    var first: Custody? = try Custody(profile: profile)
    try #require(first).record(.init(child: Identity(pid: task.processIdentifier, lstart: try #require(processStart(task.processIdentifier))), watcher: nil))
    try Data([1]).write(to: folder.appending(path: "t/stale"))
    first = nil
    var second: Custody? = try Custody(profile: profile)
    try #require(second).reconcile(policy: ProductionChromePolicy())
    #expect(!task.isRunning)
    #expect(try FileManager.default.contentsOfDirectory(atPath: #require(second).path).isEmpty)
    second = nil
    try Data("different".utf8).write(to: folder.appending(path: ".profile"))
    #expect(throws: (any Error).self) { try Custody(profile: profile) }
}

@Test func suspendedChromeKeepsItsIdentityAndCannotWriteBeforeActivation() throws {
    let root = URL(fileURLWithPath: "/private/tmp/signer-gate-" + UUID().uuidString)
    let fm = FileManager.default
    let profile = root.appending(path: "profile"), repo = root.appending(path: "repo")
    try fm.createDirectory(at: profile, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    defer { try? fm.removeItem(at: root) }
    try fm.createDirectory(at: repo, withIntermediateDirectories: false)
    try Data().write(to: profile.appending(path: ".manuscript-research-profile"))
    defer { try? fm.removeItem(atPath: SignerConfiguration.base(profile.path)) }
    let store = try Custody(profile: profile.path)
    let policy = ProductionChromePolicy()
    let chrome = try policy.executable()
    do {
        let aborted = try SuspendedChild(policy: policy, profile: profile.path, port: 3556, temp: store.path)
        aborted.endPipe()
        #expect(aborted.reaped == SIGKILL)
        #expect(try fm.contentsOfDirectory(atPath: profile.path) == [".manuscript-research-profile"])
    }
    let child = try SuspendedChild(policy: policy, profile: profile.path, port: 3556, temp: store.path)
    defer { child.stop() }
    #expect(try fm.contentsOfDirectory(atPath: profile.path) == [".manuscript-research-profile"])
    try child.activate()
    #expect(child.identity.lstart == processStart(child.pid))
    #expect(processPath(child.pid) == chrome)
    let data = Data("{\"id\":1,\"method\":\"Target.getTargets\"}\0".utf8)
    try #require(child.input).writeAll(data)
    var reply = Data()
    let end = ContinuousClock.now + .seconds(30)
    while !reply.contains(0), ContinuousClock.now < end {
        if let bytes = try child.output.readChunk() { reply.append(bytes) }
        usleep(10_000)
    }
    let object = try JSONSerialization.jsonObject(with: Data(reply.prefix(while: { $0 != 0 }))) as? [String: Any]
    #expect(object?["id"] as? Int == 1)
    child.stop(grace: 30)
    #expect(child.reaped == 0)
    try store.empty()
    #expect(try fm.contentsOfDirectory(atPath: store.path).isEmpty)
}

private struct FixturePolicy: ChromePolicy {
    let binary: String
    let args: [String]
    func executable() -> String { binary }
    func arguments(profile: String, port: Int) -> [String] { args }
    func verifyRunning(_ pid: Int32) throws {
        guard let expected = canonical(binary), processPath(pid) == expected else { throw Refusal.policy }
    }
}

@Test func rejectsUnknownInvocationAndReapsAnUntrustedImageBeforeItRuns() throws {
    final class Untrusted: ChromePolicy {
        let marker: String
        var resolutions = 0
        var inspected: Int32?
        init(_ marker: String) { self.marker = marker }
        func executable() -> String { resolutions += 1; return "/usr/bin/touch" }
        func arguments(profile: String, port: Int) -> [String] { [marker] }
        func verifyRunning(_ pid: Int32) throws {
            inspected = pid
            try ProductionChromePolicy().verifyRunning(pid)
        }
    }
    let marker = "/private/tmp/signer-never-ran-" + UUID().uuidString
    defer { try? FileManager.default.removeItem(atPath: marker) }
    let policy = Untrusted(marker)
    #expect(Signer.run(arguments: ["--exec-gate"], policy: policy) == 64)
    #expect(policy.resolutions == 0)
    #expect(throws: Refusal.policy) { try SuspendedChild(policy: policy, profile: marker, port: 3556, temp: "/private/tmp") }
    let pid = try #require(policy.inspected)
    #expect(waitChild(pid, nil, WNOHANG) == -1 && errno == ECHILD)
    #expect(!FileManager.default.fileExists(atPath: marker))
}

@Test(arguments: [false, true]) func frozenBrowserCannotBlockControlOrTheNextGeneration(overflow: Bool) throws {
    let fm = FileManager.default
    let root = URL(fileURLWithPath: "/private/tmp/signer-relay-" + UUID().uuidString)
    let repo = root.appending(path: "repo"), profile = root.appending(path: "profile").path
    let script = repo.appending(path: "manuscript/src/lib/browser/watch-parent.mjs")
    try fm.createDirectory(at: script.deletingLastPathComponent(), withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: root); try? fm.removeItem(atPath: SignerConfiguration.base(profile)) }
    try Data().write(to: script)
    try fm.createDirectory(atPath: profile, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    try Data().write(to: URL(fileURLWithPath: profile + "/.manuscript-research-profile"))
    let (app, a) = try pair(socket: true), (node, n) = try pair(socket: true)
    let appFD = fcntl(a.fd, F_DUPFD_CLOEXEC, 10), nodeFD = fcntl(n.fd, F_DUPFD_CLOEXEC, 10)
    try #require(appFD >= 0 && nodeFD >= 0)
    let done = DispatchGroup()
    done.enter()
    // Run the blocking poll loop on an OS thread so it cannot starve behind Swift Testing's cooperative pool on small runners.
    Thread.detachNewThread {
        _ = Signer.run(arguments: ["--app-fd", String(appFD), "--node-fd", String(nodeFD)],
                       policy: FixturePolicy(binary: "/bin/sleep", args: ["60"]))
        done.leave()
    }
    defer { shutdown(app.fd, SHUT_RDWR); shutdown(node.fd, SHUT_RDWR); #expect(done.wait(timeout: .now() + 30) == .success) }
    let config = SignerConfiguration(profile: profile, repo: repo.path, server: getpid(), started: try #require(processStart(getpid())))
    try app.writeAll(JSONEncoder().encode(config) + Data([10]))
    try node.nonblocking()
    try node.writeAll(Frame.preamble)
    var rid = 0, decoder = Frames(), received: [Frame] = []
    func request(_ op: String, _ generation: UInt64, _ fields: [String: Any] = [:]) throws {
        rid += 1
        var object = fields
        object["op"] = op
        object["rid"] = rid
        try node.writeAll(Frame(kind: 1, generation: generation, body: JSONSerialization.data(withJSONObject: object)).encoded())
    }
    @discardableResult func response(_ op: String) throws -> [String: Any] {
        let deadline = ContinuousClock.now + .seconds(15)
        while received.isEmpty {
            guard ContinuousClock.now < deadline else { throw Refusal.io }
            if let data = try node.readChunk() {
                guard !data.isEmpty else { throw Refusal.io }
                received += try decoder.feed(data)
            } else { usleep(1000) }
        }
        let object = try #require(try JSONSerialization.jsonObject(with: received.removeFirst().body) as? [String: Any])
        try #require(object["op"] as? String == op)
        return object
    }
    try request("hello", 0, ["contractDigest": SignerContract.digest])
    try response("helloAck")
    try request("reserve", 0)
    try response("reserved")
    try request("prepare", 1, ["profile": profile, "proxyPort": 3556])
    let prepared = try response("prepared")
    let pid = try #require(prepared["pid"] as? Int32), start = try #require(prepared["lstart"] as? String)
    let record = try JSONSerialization.data(withJSONObject: ["pid": pid, "started": start, "profile": profile])
    let watch = FixturePolicy(binary: try #require(processPath(getpid())),
                              args: [script.path, String(decoding: record, as: UTF8.self), profile + "/.manuscript-browser.json", "100"])
    for (path, grace) in [(root.path + "/src/lib/browser/watch-parent.mjs", "100"), (script.path, "600001")] {
        let foreign = root.appending(path: "src/lib/browser/watch-parent.mjs")
        try fm.createDirectory(at: foreign.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data().write(to: foreign)
        let invalid = FixturePolicy(binary: watch.binary, args: [path, watch.args[1], watch.args[2], grace])
        let other = try SuspendedChild(policy: invalid, profile: profile, port: 3556, temp: root.path)
        defer { other.stop() }
        try request("registerWatch", 1, ["pid": other.pid, "lstart": other.identity.lstart])
        try response("refused")
    }
    let watcher = try SuspendedChild(policy: watch, profile: profile, port: 3556, temp: root.path)
    defer { watcher.stop() }
    try request("registerWatch", 1, ["pid": watcher.pid, "lstart": watcher.identity.lstart])
    try response("watchRegistered")
    try request("activate", 1)
    try response("started")
    let chunk = Frame(kind: 2, generation: 1, body: Data(repeating: 32, count: 65536)).encoded()
    for _ in 0..<(overflow ? 9 : 4) { try node.writeAll(chunk) }
    if overflow {
        #expect(try response("finished")["exitKind"] as? String == "fault")
    } else {
        try request("endPipe", 1)
        try response("pipeEnded")
        try #require(processStart(pid) == start)
        kill(pid, SIGKILL)
        try response("finished")
    }
    try node.writeAll(chunk)
    watcher.stop()
    for _ in 0..<2 {
        try request("release", 1)
        try response("released")
    }
    try request("reserve", 0)
    #expect(try response("reserved")["generation"] as? Int == 2)
    try request("release", 2)
    try response("released")
}
