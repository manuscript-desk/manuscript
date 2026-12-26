import Darwin
import Foundation

private struct Request {
    let op: String
    let rid: UInt64
    let profile: String?
    let proxyPort: Int?
    let pid: Int32?
    let lstart: String?
    let contractDigest: String?
    let kind: String?, parent: String?, folder: String?, grantId: String?
    let nodeCallId: Int?

    init(_ object: JSONValue) throws {
        op = try object.id("op")
        rid = UInt64(try object.integer("rid", in: 1...9_007_199_254_740_991))
        let shape: (strings: [String], integers: [String], optional: [String]) = switch op {
        case "hello": ([], [], ["contractDigest"])
        case "prepare": (["profile"], ["proxyPort"], [])
        case "registerWatch": (["lstart"], ["pid"], [])
        case "acquire": (["kind"], [], ["parent", "folder"])
        case "revoke": (["grantId"], [], [])
        case "abandon": ([], ["nodeCallId"], [])
        default: ([], [], [])
        }
        guard object.keys(["op", "rid"] + shape.strings + shape.integers, shape.optional),
              shape.strings.allSatisfy({ object[$0]?.string != nil }),
              shape.optional.allSatisfy({ object[$0] == nil || object[$0]?.string != nil }),
              shape.integers.allSatisfy({ object[$0]?.int != nil }) else { throw Refusal.protocolError }
        profile = object["profile"]?.string
        proxyPort = object["proxyPort"]?.int
        pid = object["pid"]?.int.flatMap(Int32.init(exactly:))
        lstart = object["lstart"]?.string
        contractDigest = object["contractDigest"]?.string
        kind = object["kind"]?.string
        parent = object["parent"]?.string
        folder = object["folder"]?.string
        grantId = object["grantId"]?.string
        nodeCallId = object["nodeCallId"]?.int
    }
}

private struct LeaseChild: Decodable { let pid: Int32; let started: String; let profile: String }

private enum Phase { case connected, idle, reserved, prepared, watched, active, ending, finished }

private final class Broker {
    let app: Descriptor, node: Descriptor
    let policy: ChromePolicy
    var phase = Phase.connected
    var gen: UInt64 = 0, rid: UInt64 = 0
    var endingRequests: [UInt64] = []
    var hello: UInt64?
    var config: SignerConfiguration?
    var custody: Custody?
    var child: SuspendedChild?
    var endingDeadline: ContinuousClock.Instant?
    var watcher: Identity?
    var messages = Frames(), incoming = MessageArena(), outgoing = MessageArena()
    var guardState: CdpGuard?
    var projected = ProjectedMessages()
    var appBytes = Data(), toApp = Outbox(), toNode = Outbox(), toChrome = Outbox()
    var outputEnded = false, faulted = false

    init(app: Descriptor, node: Descriptor, policy: ChromePolicy) {
        self.app = app; self.node = node; self.policy = policy
    }
    func notice(_ op: String) throws {
        var object: [String: Any] = ["op": op]
        if op == "chrome", let child {
            object["pid"] = child.pid
            object["lstart"] = child.identity.lstart
            object["generation"] = gen
        }
        var data = try JSONSerialization.data(withJSONObject: object)
        data.append(10)
        try toApp.append(data)
    }
    func send(_ op: String, _ generation: UInt64, _ rid: UInt64? = nil, _ fields: [String: Any] = [:]) throws {
        var object = fields
        object["op"] = op
        object["rid"] = rid
        try toNode.append(Frame(kind: 1, generation: generation, body: JSONSerialization.data(withJSONObject: object)).encoded())
    }
    func run() throws {
        guard fcntl(app.fd, F_SETFD, FD_CLOEXEC) == 0, fcntl(node.fd, F_SETFD, FD_CLOEXEC) == 0 else { throw Refusal.io }
        try app.nonblocking()
        try node.nonblocking()
        try notice("hello")
        try toNode.append(Frame.preamble)
        while true {
            if (phase == .active || phase == .ending), guardState?.expired == true { try abortGeneration() }
            try projected.fill(&toNode, generation: gen)
            if phase == .active, let g = guardState, g.exhausted, g.pending.isEmpty, g.privateCalls.isEmpty, projected.empty {
                phase = .ending
                endingDeadline = .now + .milliseconds(250)
                if toChrome.empty { try closeInput() }
            }
            let relayOpen = phase == .active || phase == .ending
            if let child, child.reap() != nil, (outputEnded || !relayOpen), phase != .finished {
                try finished(child)
            }
            func entry(_ fd: Int32?, _ read: Bool, _ write: Bool) -> pollfd {
                pollfd(fd: fd ?? -1, events: Int16((read ? POLLIN : 0) | (write ? POLLOUT : 0)), revents: 0)
            }
            var fds = [entry(app.fd, true, !toApp.empty), entry(node.fd, !toNode.paused, !toNode.empty),
                       entry(!relayOpen || outputEnded || toNode.paused || !projected.empty ? nil : child?.output.fd, true, false),
                       entry(toChrome.empty ? nil : child?.input?.fd, false, true)]
            let n = poll(&fds, UInt32(fds.count), child == nil ? -1 : 50)
            if n < 0 && errno == EINTR { continue }
            guard n >= 0 else { throw Refusal.io }
            func event(_ i: Int, _ flags: Int32) -> Bool { fds[i].revents & Int16(flags) != 0 }
            if [0, 1].contains(where: { event($0, POLLERR) || (event($0, POLLHUP) && !event($0, POLLIN)) }) { return }
            if event(0, POLLOUT) { try toApp.drain(app.fd) }
            if event(1, POLLOUT) { try toNode.drain(node.fd) }
            if event(0, POLLIN), let data = try app.readChunk(8192) {
                if data.isEmpty { return }
                appBytes.append(data)
                guard config == nil, appBytes.count <= 8192 else { throw Refusal.protocolError }
                if appBytes.last == 10 {
                    let c = try JSONDecoder().decode(SignerConfiguration.self, from: appBytes)
                    guard c.op == "configure", c.serverStarted == processStart(c.serverPid),
                          c.approvedProfile.hasPrefix("/"), !c.approvedProfile.contains("\0"),
                          c.quarantineBase == SignerConfiguration.base(c.approvedProfile) + "/q" else { throw Refusal.policy }
                    config = c
                    try acknowledgeHello()
                    appBytes = Data()
                }
            }
            if event(3, POLLOUT | POLLHUP | POLLERR), !toChrome.empty, let input = child?.input {
                do { try toChrome.drain(input.fd) } catch { try abortGeneration() }
            }
            if event(2, POLLIN | POLLHUP | POLLERR), !outputEnded, !faulted, !toNode.paused, let child {
                do {
                    if let bytes = try child.output.readChunk() {
                        if bytes.isEmpty { outputEnded = true }
                        else {
                            guard let guardState else { throw Refusal.state }
                            let pdf = guardState.pending.values.contains { $0.method == "Page.printToPDF" }
                            try outgoing.feed(bytes, limit: pdf ? MessageLimit.maximum : 1_048_576) { data in
                                try apply(guardState.chrome(data))
                            }
                            try projected.fill(&toNode, generation: gen)
                        }
                    }
                } catch { try abortGeneration() }
            }
            if event(1, POLLIN), let bytes = try node.readChunk() {
                if bytes.isEmpty { return }
                do { for frame in try messages.feed(bytes) { try handle(frame) } }
                catch Refusal.old {
                    try send("refused", gen, rid + 1, ["code":"SIGNER_OLD","message":"The signer protocol differs."])
                    try toNode.drain(node.fd)
                    throw Refusal.old
                }
            }
            if phase == .ending {
                if let endingDeadline, ContinuousClock.now >= endingDeadline { toChrome = Outbox() }
                if toChrome.empty { try closeInput() }
            }
        }
    }

    func acknowledgeHello() throws {
        if let config, let hello {
            try Custody.prepareQuarantine(config.approvedProfile)
            phase = .idle
            try send("helloAck", 0, hello, ["contractDigest": SignerContract.digest, "quarantineBase": config.quarantineBase])
            self.hello = nil
        }
    }

    func teardown() throws {
        guard let child else { return }
        child.stop()
        try custody?.empty()
        if watcher == nil { try custody?.forgetRecord() }
    }

    func apply(_ actions: [GuardAction]) throws {
        guard !faulted else { return }
        for action in actions {
            switch action {
            case .chrome(let data): try toChrome.append(data)
            case .node(let parts): try projected.append(parts)
            case .revoked(let rid): try send("revoked", gen, rid)
            case .abort: try abortGeneration(); return
            }
        }
    }

    func abortGeneration() throws {
        guard let child else { throw Refusal.protocolError }
        child.killAndWait()
        child.endPipe()
        toChrome = Outbox()
        outputEnded = true
        faulted = true
        phase = .ending
        try notice("fault")
        try acknowledgeAfterReap()
    }

    func acknowledgeAfterReap() throws {
        for rid in guardState?.barrier ?? [] { try send("revoked", gen, rid) }
        guardState = nil
    }

    func closeInput() throws {
        endingDeadline = nil
        child?.endPipe()
        for id in endingRequests { try send("pipeEnded", gen, id) }
        endingRequests.removeAll()
    }

    func finished(_ child: SuspendedChild) throws {
        let status = child.reaped!
        try acknowledgeAfterReap()
        try closeInput()
        outputEnded = true
        toChrome = Outbox()
        try custody?.empty()
        let signal = status & 127
        let kind = faulted ? "fault" : status == 0 ? "closed" : [SIGKILL, SIGTERM, SIGINT, SIGHUP].contains(signal) ? "killed" : "crashed"
        projected = ProjectedMessages()
        try send("finished", gen, nil, ["exitKind": kind])
        phase = .finished
    }

    func handle(_ frame: Frame) throws {
        if frame.kind == 2 {
            guard frame.generation > 0 else { throw Refusal.protocolError }
            if frame.generation < gen || (frame.generation == gen && phase == .idle) { return }
            guard frame.generation == gen else { throw Refusal.protocolError }
            if phase == .ending || phase == .finished || faulted { return }
            guard phase == .active else { throw Refusal.protocolError }
            do {
                guard let guardState else { throw Refusal.state }
                try incoming.feed(frame.body, limit: 512 * 1024) { data in try apply(guardState.command(data)) }
                try projected.fill(&toNode, generation: gen)
            } catch { try abortGeneration() }
            return
        }
        guard frame.generation <= gen else { throw Refusal.protocolError }
        let object = try StrictJSON.parse(frame.body)
        let req = try Request(object)
        guard req.rid > rid else { throw Refusal.protocolError }
        rid = req.rid
        do {
            switch (phase, req.op) {
            case (.connected, "hello") where frame.generation == 0:
                guard hello == nil else { throw Refusal.state }
                guard req.contractDigest == SignerContract.digest else {
                    try send("refused", 0, rid, ["code":"SIGNER_OLD","message":"The signer contract differs."])
                    try toNode.drain(node.fd)
                    throw Refusal.protocolError
                }
                hello = rid
                try acknowledgeHello()
            case (_, "revoke") where frame.generation > 0 && (frame.generation < gen || phase == .finished || phase == .idle || faulted):
                try send("revoked", frame.generation, rid)
            case (.ending, "revoke") where frame.generation == gen:
                guard let g = guardState else { throw Refusal.state }
                if g.barrier.count < 32 { g.barrier.append(rid) }
                else { try abortGeneration(); try send("revoked", gen, rid) }
            case (.active, "acquire") where frame.generation == gen:
                guard let g = guardState, let kind = req.kind else { throw Refusal.policy }
                try send("acquired", gen, rid, ["grantId": try g.acquire(kind, parent: req.parent, folder: req.folder)])
            case (.active, "revoke") where frame.generation == gen:
                guard let g = guardState, let id = req.grantId else { throw Refusal.policy }
                do { try apply(g.revoke(id, rid: rid)) } catch {
                    let awaitingReap = g.barrier.contains(rid)
                    try abortGeneration()
                    if !awaitingReap { try send("revoked", gen, rid) }
                }
            case (.active, "abandon") where frame.generation == gen:
                guard let g = guardState, let id = req.nodeCallId else { throw Refusal.policy }
                do { try apply(g.abandon(id)) } catch { try abortGeneration(); throw error }
                try send("abandoned", gen, rid)
            case (.idle, "reserve") where frame.generation == 0:
                guard let config else { throw Refusal.state }
                let store = try Custody(profile: config.approvedProfile)
                try store.reconcile(policy: policy)
                custody = store
                guardState = CdpGuard { try store.checkDownload($0, server: config.serverPid) }
                gen += 1
                phase = .reserved
                try send("reserved", gen, rid, ["generation": gen])
            case (.idle, "release") where frame.generation == gen && gen > 0:
                try send("released", gen, rid)
            default:
                guard frame.generation == gen, let config, let custody else { throw Refusal.state }
                switch (phase, req.op) {
                case (.reserved, "prepare"):
                    guard let profile = req.profile, let port = req.proxyPort, (1...65535).contains(port) else { throw Refusal.policy }
                    try config.validate(profile: profile)
                    try custody.empty()
                    let proc = try SuspendedChild(policy: policy, profile: profile, port: port, temp: custody.path)
                    child = proc
                    try custody.record(.init(child: proc.identity, watcher: nil))
                    outputEnded = false; faulted = false
                    phase = .prepared
                    try send("prepared", gen, rid, ["pid": proc.pid, "lstart": proc.identity.lstart])
                case (.prepared, "registerWatch"):
                    guard let child, let pid = req.pid, let start = req.lstart, let nodePath = processPath(config.serverPid),
                          config.serverStarted == processStart(config.serverPid), ps(pid, "ppid=") == String(config.serverPid),
                          processPath(pid) == nodePath, processStart(pid) == start,
                          let args = processArguments(pid), args.count == 5,
                          let expected = policy.watcherPath(repo: config.repoRoot), canonical(args[1]) == expected,
                          let grace = UInt(args[4]), grace <= 600_000,
                          args[3] == config.approvedProfile + "/.manuscript-browser.json",
                          let record = try? JSONDecoder().decode(LeaseChild.self, from: Data(args[2].utf8)),
                          record.pid == child.pid, record.started == child.identity.lstart, record.profile == config.approvedProfile else { throw Refusal.policy }
                    let watcher = Identity(pid: pid, lstart: start)
                    try custody.record(.init(child: child.identity, watcher: watcher))
                    self.watcher = watcher
                    phase = .watched
                    try send("watchRegistered", gen, rid)
                case (.watched, "activate"):
                    guard let child, try watcher?.stillPresent() == true else { throw Refusal.process }
                    try custody.checkTemp()
                    try child.activate()
                    phase = .active
                    try notice("chrome")
                    try send("started", gen, rid, ["pid": child.pid, "lstart": child.identity.lstart])
                case (.prepared, "endPipe"), (.watched, "endPipe"), (.active, "endPipe"), (.ending, "endPipe"), (.finished, "endPipe"):
                    guard endingRequests.count < 32 else { throw Refusal.state }
                    endingRequests.append(rid)
                    if phase != .finished, phase != .ending {
                        endingDeadline = .now + .milliseconds(250)
                        phase = .ending
                    }
                    if toChrome.empty { try closeInput() }
                case (.reserved, "release"), (.finished, "release"):
                    guard try watcher?.stillPresent() != true else { throw Refusal.state }
                    try custody.forgetRecord()
                    self.custody = nil
                    child = nil; watcher = nil; faulted = false
                    guardState = nil; incoming = MessageArena(); outgoing = MessageArena(); projected = ProjectedMessages()
                    phase = .idle
                    try send("released", gen, rid)
                default: throw Refusal.state
                }
            }
        } catch {
            if req.op == "hello" { throw error }
            try send("refused", frame.generation, rid, ["code": "SIGNER_REFUSED", "message": "The signer refused the request."])
            if req.op == "activate", phase == .watched { try abortGeneration() }
            if child != nil && phase == .reserved { throw Refusal.custody }
        }
    }
}

public enum Signer {
    public static func run(arguments: [String], policy: ChromePolicy) -> Int32 {
        signal(SIGPIPE, SIG_IGN)
        guard arguments.count == 4, arguments[0] == "--app-fd", arguments[2] == "--node-fd",
              let a = Int32(arguments[1]), let b = Int32(arguments[3]), a >= 3, b >= 3, a != b else { return 64 }
        do {
            let broker = try Broker(app: Descriptor(a), node: Descriptor(b), policy: policy)
            do { try broker.run(); try broker.teardown() } catch {
                try? broker.teardown()
                try? broker.notice("fault")
                try? broker.toApp.drain(a)
                return 1
            }
            return 0
        } catch { return 1 }
    }
}
