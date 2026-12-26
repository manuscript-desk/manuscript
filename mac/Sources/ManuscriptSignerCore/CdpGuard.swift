import Foundation

enum GuardAction {
    case chrome(Data), node([Data]), revoked(UInt64), abort
}

final class CdpGuard {
    static let reserved = 1 << 30
    struct Grant {
        let id: String, kind: String, parent: String?, folder: String?
        let deadline = ContinuousClock.now + .seconds(45 * 60)
        var opened = false
        var target: String?
        var window: Int?
    }
    enum Owner: Equatable { case context(String), library(String) }
    struct Target { let owner: Owner; var attaching = false }
    struct Session {
        let target: String
        var frames: [String: Int] = [:], revision = 0, worlds: [Int: (name: String, frame: String)] = [:]
    }
    struct Call {
        let method: String, params: JSONValue, session: String?
        var owner: Owner?, revision: Int?, frameRevision: Int?, grant: String?, evaluation: String?
        var abandoned = false
    }
    enum Cleanup { case barrier, close, dispose }
    let checkFolder: (String) throws -> Void
    var pending: [Int: Call] = [:], privateCalls: [Int: Cleanup] = [:]
    var contexts = Set<String>(), targets: [String: Target] = [:], sessions: [String: Session] = [:]
    var grants: [String: Grant] = [:], closable = Set<String>(), startup = true
    var draining: [String: ContinuousClock.Instant] = [:]
    var captures = Set<String>(), seen: [String: Set<String>] = [:]
    var completed: [Int: (method: String, resource: String)] = [:]
    private var sequence = 0, internalID = reserved
    var barrierTarget: String?
    var barrier: [UInt64] = [], barrierDeadline: ContinuousClock.Instant?
    var defaultEnabled: Bool { captures.contains("") }
    var exhausted: Bool { sequence == Self.reserved - 1 || internalID > Int(Int32.max) }
    var expired: Bool {
        grants.values.contains { $0.deadline <= .now } || barrierDeadline.map { $0 <= .now } == true
    }
    init(checkFolder: @escaping (String) throws -> Void) { self.checkFolder = checkFolder }
    func grant(_ kind: String) -> Grant? { grants.values.first { $0.kind == kind } }
    func active(_ owner: Owner) -> Bool {
        switch owner { case .context(let id): contexts.contains(id); case .library(let id): grants[id] != nil }
    }
    func attachedLibrary() -> Bool {
        guard let target = grant("libraryTab")?.target else { return false }
        return sessions.values.contains { $0.target == target }
    }
    func acquire(_ kind: String, parent: String?, folder: String?) throws -> String {
        guard !expired, barrierDeadline == nil, grant(kind) == nil else { throw Refusal.policy }
        switch kind {
        case "libraryTab": guard parent == nil, folder == nil else { throw Refusal.policy }
        case "libraryDownloads", "libraryWindow":
            guard let parent, parent == grant("libraryTab")?.id, attachedLibrary() else { throw Refusal.policy }
            if kind == "libraryDownloads" { guard let folder else { throw Refusal.policy }; try checkFolder(folder) }
            else if folder != nil { throw Refusal.policy }
        default: throw Refusal.policy
        }
        let id = UUID().uuidString
        grants[id] = Grant(id: id, kind: kind, parent: parent, folder: folder)
        return id
    }
    func revoke(_ id: String, rid: UInt64) throws -> [GuardAction] {
        guard barrier.count < 32 else { throw Refusal.protocolError }
        let tab = grant("libraryTab")?.target
        let attached = attachedLibrary()
        let old = grants.removeValue(forKey: id)
        if old?.kind == "libraryTab" { grants = grants.filter { $0.value.parent != id } }
        if barrierDeadline != nil { barrier.append(rid); return [] }
        if !defaultEnabled, old?.kind == "libraryDownloads" || old?.kind == "libraryTab" { endCapture("") }
        guard defaultEnabled, old?.kind == "libraryDownloads" || old?.kind == "libraryTab" else { return [.revoked(rid)] }
        barrier.append(rid)
        barrierTarget = tab
        barrierDeadline = .now + .seconds(5)
        guard attached else { return [.abort] }
        return [try internalCommand("Browser.setDownloadBehavior", ["behavior": .string("deny")], .barrier)]
    }
    func internalCommand(_ method: String, _ params: [String: JSONValue], _ reason: Cleanup) throws -> GuardAction {
        guard internalID <= Int(Int32.max), privateCalls.count < 128 else { throw Refusal.protocolError }
        let id = internalID
        internalID += 1
        privateCalls[id] = reason
        return .chrome(try packet(["id": .integer(id), "method": .string(method), "params": .obj(params)]))
    }
    func packet(_ fields: [String: JSONValue]) throws -> Data { Data((try JSONValue.obj(fields).encoded() + "\0").utf8) }
    func response(_ id: Int, _ session: String?, _ result: JSONValue?, code: Int = -32602) throws -> GuardAction {
        var o = ["id": JSONValue.integer(id)]
        o["sessionId"] = session.map(JSONValue.string)
        if let result { o["result"] = result }
        else { o["error"] = .obj(["code": .integer(code), "message": .string("Research browser command failed.")]) }
        return .node([try packet(o)])
    }
    private static func navigationURL(_ url: String) -> Bool {
        let prefix = "https://".utf8
        guard url.utf8.starts(with: prefix), url.utf8.allSatisfy({ $0 > 32 && $0 != 127 }) else { return false }
        let authority = url.utf8.dropFirst(prefix.count).prefix { $0 != 47 && $0 != 63 && $0 != 35 }
        guard !authority.isEmpty, authority.last != 58, let parts = URLComponents(string: "https://" + String(decoding: authority, as: UTF8.self)),
              parts.user == nil, parts.password == nil, let host = parts.host, !host.isEmpty,
              host.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
              host.utf8.allSatisfy({ $0 > 32 && $0 != 127 }) else { return false }
        if authority.first == 91 {
            var address = in6_addr()
            guard host.hasPrefix("["), host.hasSuffix("]"), inet_pton(AF_INET6, String(host.dropFirst().dropLast()), &address) == 1 else { return false }
        } else {
            guard !host.utf8.contains(where: "#%/:<>?@[\\]^|".utf8.contains) else { return false }
            let domain = host.hasSuffix(".") ? host.dropLast() : host[...]
            if let last = domain.split(separator: ".", omittingEmptySubsequences: false).last, !last.isEmpty,
               last.utf8.allSatisfy({ (48...57).contains($0) }) ||
               (last.lowercased().hasPrefix("0x") && last.dropFirst(2).allSatisfy(\.isHexDigit)) {
                var address = in_addr()
                guard inet_aton(String(domain), &address) == 1 else { return false }
            }
        }
        if parts.rangeOfPort != nil { return parts.port.map { (1...65535).contains($0) } == true }
        return true
    }
    func command(_ data: Data) throws -> [GuardAction] {
        guard data.count <= 512 * 1024 else { throw Refusal.protocolError }
        let o = try StrictJSON.parse(data)
        let id = try o.integer("id", in: 1...(Self.reserved - 1))
        guard id > sequence, pending.count < 128, !expired else { throw Refusal.protocolError }
        sequence = id
        let session = try o["sessionId"]?.identifier()
        do {
            guard o.keys(["id","method","params"], ["sessionId"]), let m = o["method"]?.string,
                  SignerContract.methods.contains(m), let p = o["params"] else { throw Refusal.policy }
            var call = Call(method: m, params: p, session: session)
            if m.hasPrefix("Page.") || m == "Runtime.evaluate" {
                guard let session, let s = sessions[session], let t = targets[s.target], active(t.owner) else { throw Refusal.policy }
                call.owner = t.owner
                call.revision = s.revision
                switch m {
                case "Page.enable", "Page.bringToFront": guard p.keys([]) else { throw Refusal.policy }
                case "Page.setLifecycleEventsEnabled": guard p.keys(["enabled"]), p["enabled"]?.boolean == true else { throw Refusal.policy }
                case "Page.navigate":
                    guard p.keys(["url"]), let url = try? p.field("url").boundedString(16384), Self.navigationURL(url) else { throw Refusal.policy }
                case "Page.printToPDF":
                    guard case .context = t.owner, p.keys(["printBackground","preferCSSPageSize"]),
                          p["printBackground"]?.boolean != nil, p["preferCSSPageSize"]?.boolean != nil else { throw Refusal.policy }
                case "Page.createIsolatedWorld":
                    guard p.keys(["frameId","worldName"]), let revision = s.frames[try p.id("frameId")],
                          let name = p["worldName"]?.string, ["pdfLink","printCheck","browse"].contains(where: { SignerContract.worlds[$0]?.string == name }) else { throw Refusal.policy }
                    call.frameRevision = revision
                    if case .library = t.owner, name != SignerContract.worlds["pdfLink"]?.string { throw Refusal.policy }
                case "Runtime.evaluate":
                    guard p.keys(["expression","returnByValue","contextId"], ["awaitPromise"]), p["returnByValue"]?.boolean == true,
                          p["awaitPromise"] == nil || p["awaitPromise"]?.boolean == true,
                          let w = s.worlds[try p.integer("contextId")], let expression = p["expression"]?.string else { throw Refusal.policy }
                    call.evaluation = try SignerContract.expression(expression, world: w.name, awaitPromise: p["awaitPromise"] != nil)
                default: throw Refusal.policy
                }
            } else {
                guard session == nil else { throw Refusal.policy }
                switch m {
                case "Browser.setDownloadBehavior":
                    let context = try p["browserContextId"]?.identifier()
                    guard context.map(contexts.contains) != false, context != nil || barrierDeadline == nil,
                          !pending.values.contains(where: { $0.method == m && $0.params["browserContextId"]?.string == context }) else { throw Refusal.policy }
                    if p["behavior"]?.string == "deny" {
                        guard p.keys(["behavior"], ["browserContextId"]) else { throw Refusal.policy }
                    } else {
                        guard p.keys(["behavior","downloadPath","eventsEnabled"], ["browserContextId"]), p["behavior"]?.string == "allowAndName",
                              p["eventsEnabled"]?.boolean == true, let folder = p["downloadPath"]?.string else { throw Refusal.policy }
                        if context == nil {
                            guard attachedLibrary(), let g = grant("libraryDownloads"), g.folder?.utf8.elementsEqual(folder.utf8) == true else { throw Refusal.policy }
                        }
                        try checkFolder(folder)
                        endCapture(context ?? "")
                        captures.insert(context ?? "")
                    }
                case "Browser.cancelDownload":
                    _ = captureOwners()
                    guard p.keys(["guid"]), let guid = p["guid"]?.string, seen[guid] != nil else { throw Refusal.policy }
                case "Browser.getWindowForTarget":
                    guard p.keys(["targetId"]), attachedLibrary(), let g = grant("libraryWindow"),
                          grant("libraryTab")?.target == (try p.id("targetId")) else { throw Refusal.policy }
                    call.grant = g.id
                case "Browser.setWindowBounds":
                    guard p.keys(["windowId","bounds"]), attachedLibrary(), let g = grant("libraryWindow"),
                          g.window == (try p.integer("windowId")), let b = p["bounds"], b.keys(["left","top","width","height"]) else { throw Refusal.policy }
                    for k in ["left","top"] { _ = try b.integer(k, in: -65536...65536) }
                    for k in ["width","height"] { _ = try b.integer(k, in: 1...32768) }
                case "Target.createBrowserContext":
                    guard p.keys(["disposeOnDetach"]), p["disposeOnDetach"]?.boolean == false else { throw Refusal.policy }; startup = false
                case "Target.disposeBrowserContext":
                    guard p.keys(["browserContextId"]), contexts.contains(try p.id("browserContextId")) else { throw Refusal.policy }
                    retireContext(try p.id("browserContextId"))
                case "Target.createTarget":
                    guard p.keys(["url"], ["browserContextId"]), p["url"]?.string == "about:blank" else { throw Refusal.policy }
                    if let c = try p["browserContextId"]?.identifier() {
                        guard contexts.contains(c) else { throw Refusal.policy }
                        call.owner = .context(c)
                    } else {
                        guard let g = grant("libraryTab"), !g.opened else { throw Refusal.policy }
                        grants[g.id]?.opened = true
                        call.owner = .library(g.id)
                    }
                    startup = false
                case "Target.attachToTarget":
                    let id = try p.id("targetId")
                    guard p.keys(["targetId","flatten"]), p["flatten"]?.boolean == true,
                          let target = targets[id], active(target.owner), !target.attaching else { throw Refusal.policy }
                    call.owner = target.owner
                    targets[id]?.attaching = true
                case "Target.closeTarget":
                    let id = try p.id("targetId")
                    guard p.keys(["targetId"]), targets[id] != nil || closable.contains(id) else { throw Refusal.policy }
                    retireTarget(id)
                case "Target.getTargets":
                    guard p.keys([]) else { throw Refusal.policy }
                    call.revision = startup ? 1 : 0
                    startup = false
                default: throw Refusal.policy
                }
            }
            pending[id] = call
            return [.chrome(data + Data([0]))]
        } catch { return [try response(id, session, nil)] }
    }

    func drainCapture(_ context: String) {
        if captures.remove(context) != nil { draining[context] = .now + .seconds(5) }
    }
    func captureOwners() -> Set<String> {
        for (id, deadline) in draining where deadline <= .now { endCapture(id) }
        return captures.union(draining.keys)
    }
    func endCapture(_ context: String) {
        draining.removeValue(forKey: context)
        captures.remove(context)
        for key in seen.keys { seen[key]?.remove(context); if seen[key]?.isEmpty == true { seen.removeValue(forKey: key) } }
    }
    func retireContext(_ id: String) {
        contexts.remove(id)
        completed = completed.filter { !($0.value.method == "Target.createBrowserContext" && $0.value.resource == id) }
        for (k,t) in targets where t.owner == .context(id) { retireTarget(k) }
    }
    func retireTarget(_ id: String) {
        targets.removeValue(forKey: id); closable.remove(id)
        for (k,s) in sessions where s.target == id { sessions.removeValue(forKey: k) }
        completed = completed.filter { $0.value.resource != id || $0.value.method == "Target.createBrowserContext" }
    }
    func cleanup(_ method: String, _ resource: String) throws -> GuardAction {
        if method == "Target.createBrowserContext" {
            retireContext(resource); endCapture(resource)
            return try internalCommand("Target.disposeBrowserContext", ["browserContextId": .string(resource)], .dispose)
        }
        retireTarget(resource)
        return try internalCommand("Target.closeTarget", ["targetId": .string(resource)], .close)
    }
    func abandon(_ id: Int) throws -> [GuardAction] {
        guard id >= 1, id <= sequence else { throw Refusal.policy }
        if let c = completed.removeValue(forKey: id) { return [try cleanup(c.method, c.resource)] }
        if let p = pending[id] {
            guard ["Target.createBrowserContext","Target.createTarget","Target.attachToTarget"].contains(p.method) else { throw Refusal.policy }
            pending[id]?.abandoned = true
        }
        return []
    }
}
