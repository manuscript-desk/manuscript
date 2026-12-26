import Foundation

extension CdpGuard {
    func chrome(_ data: Data) throws -> [GuardAction] {
        guard data.count <= MessageLimit.maximum else { throw Refusal.protocolError }
        let o = try StrictJSON.parse(data, pdf: pending.values.contains { $0.method == "Page.printToPDF" })
        guard o["id"] != nil else { return try event(o) }
        let id = try o.integer("id")
        if id >= Self.reserved {
            guard let action = privateCalls[id] else { return [] }
            guard o["sessionId"] == nil else { return [.abort] }
            privateCalls[id] = nil
            if action == .close {
                if let error = o["error"], o["result"] == nil {
                    _ = try error.integer("code", in: Int(Int32.min)...Int(Int32.max))
                } else {
                    guard o["error"] == nil, o["result"]?["success"]?.boolean != nil else { throw Refusal.protocolError }
                }
                return []
            }
            guard o["error"] == nil, case .object = o["result"] else { return [.abort] }
            if action == .barrier {
                guard let target = barrierTarget, sessions.values.contains(where: { $0.target == target }) else { return [.abort] }
                barrierTarget = nil
                endCapture("")
                let requests = barrier
                barrier = []; barrierDeadline = nil
                return requests.map(GuardAction.revoked)
            }
            return []
        }
        guard let call = pending[id] else { return [] }
        let rootError = o["error"] != nil && o["result"] == nil && o["sessionId"] == nil
        guard try rootError || o["sessionId"]?.identifier() == call.session else { return [] }
        pending[id] = nil
        let m = call.method, p = call.params, s = call.session
        if let e = o["error"] {
            guard o["result"] == nil else { throw Refusal.protocolError }
            let failure = try response(id, s, nil, code: e.integer("code", in: Int(Int32.min)...Int(Int32.max)))
            if ["Target.disposeBrowserContext","Browser.setDownloadBehavior"].contains(m) {
                return [failure, .abort]
            }
            return call.abandoned ? [] : [failure]
        }
        guard let r = o["result"], case .object = r else { throw Refusal.protocolError }
        if let s, (sessions[s] == nil || call.owner.map(active) == false ||
                   (["Page.createIsolatedWorld","Runtime.evaluate","Page.printToPDF"].contains(m) && sessions[s]?.revision != call.revision)) {
            return [try response(id, s, nil)]
        }
        var out: [String: JSONValue] = [:]
        switch m {
        case "Target.createBrowserContext", "Target.createTarget", "Target.attachToTarget":
            let key = m == "Target.createBrowserContext" ? "browserContextId" : m == "Target.createTarget" ? "targetId" : "sessionId"
            let value = try r.id(key)
            let resource = m == "Target.attachToTarget" ? try p.id("targetId") : value
            guard completed.count < 4096 else { throw Refusal.protocolError }
            let retired = m == "Target.attachToTarget" && targets[resource] == nil
            if retired || call.abandoned || call.owner.map(active) == false {
                var actions: [GuardAction] = []
                let disposed: Bool = if case .context(let ctx) = call.owner { !contexts.contains(ctx) } else { false }
                if !retired && !disposed { actions.append(try cleanup(m, resource)) }
                if !call.abandoned { actions.append(try response(id, s, nil)) }
                return actions
            }
            if m == "Target.createBrowserContext" {
                guard contexts.insert(value).inserted else { throw Refusal.protocolError }
            } else if m == "Target.createTarget" {
                guard let owner = call.owner, targets[value] == nil else { throw Refusal.protocolError }
                targets[value] = Target(owner: owner)
                if case .library(let g) = owner { grants[g]?.target = value }
            } else {
                guard sessions[value] == nil else { throw Refusal.protocolError }
                sessions[value] = Session(target: resource)
            }
            completed[id] = (m, resource)
            out[key] = .string(value)
        case "Target.closeTarget":
            guard let b = r["success"]?.boolean else { throw Refusal.protocolError }
            out["success"] = .bool(b)
        case "Target.getTargets":
            guard let infos = r["targetInfos"]?.items, infos.count <= 2048 else { throw Refusal.protocolError }
            out["targetInfos"] = .array(try infos.map { info in
                let target = try info.id("targetId"), type = try info.id("type")
                var fields = ["targetId": JSONValue.string(target), "type": .string(type),
                              "url": .string(info["url"]?.string == "about:blank" ? "about:blank" : "")]
                for k in ["openerId","browserContextId"] { fields[k] = try info[k]?.identifier().mapString }
                if type == "page", call.revision == 1 || info["openerId"]?.string.flatMap({ targets[$0] }) != nil {
                    guard closable.count < 4096 else { throw Refusal.protocolError }
                    closable.insert(target)
                }
                return .obj(fields)
            })
        case "Browser.getWindowForTarget":
            let n = try r.integer("windowId")
            guard let g = call.grant, grants[g] != nil, attachedLibrary() else { return [try response(id, s, nil)] }
            out["windowId"] = .integer(n)
            if let bounds = r["bounds"] {
                guard case .object = bounds else { throw Refusal.protocolError }
                var b: [String: JSONValue] = [:]
                if let state = bounds["windowState"] {
                    guard ["normal","minimized","maximized","fullscreen"].contains(state.string) else { throw Refusal.protocolError }
                    b["windowState"] = state
                }
                out["bounds"] = .obj(b)
            }
            grants[g]?.window = n
        case "Page.navigate":
            out["loaderId"] = try r["loaderId"]?.identifier().mapString
            if let download = r["isDownload"] {
                guard download.boolean != nil else { throw Refusal.protocolError }; out["isDownload"] = download
            }
            if let error = r["errorText"] {
                let raw = error.string ?? ""
                out["errorText"] = .string(raw.utf8.count <= 128 && SignerContract.matches(raw, pattern: "^net::ERR_[A-Z0-9_]+$") ? raw : "net::ERR_FAILED")
            }
        case "Page.createIsolatedWorld":
            let n = try r.integer("executionContextId"), frame = try p.id("frameId")
            guard let s, let revision = call.frameRevision, sessions[s]?.frames[frame] == revision, (sessions[s]?.worlds.count ?? 0) < 4096 else { return [try response(id,s,nil)] }
            sessions[s]?.worlds[n] = (try p.id("worldName"), frame)
            out["executionContextId"] = .integer(n)
        case "Runtime.evaluate":
            if r["exceptionDetails"] != nil {
                out["exceptionDetails"] = .obj(["text": .string("Evaluation failed.")])
            } else if let v = r["result"]?["value"], let op = call.evaluation, EvaluationResult.valid(v, op: op) {
                out["result"] = .obj(["value": v])
            } else { return [try response(id,s,nil)] }
        case "Page.printToPDF":
            guard let s, case .base64(let range) = r["data"] else { throw Refusal.protocolError }
            return [.node(try PdfFastPath.reply(id: id, session: s, arena: data, range: range))]
        case "Browser.setDownloadBehavior":
            if p["behavior"]?.string == "deny" { drainCapture(p["browserContextId"]?.string ?? "") }
        case "Target.disposeBrowserContext": drainCapture(try p.id("browserContextId"))
        case "Page.enable","Page.setLifecycleEventsEnabled","Page.bringToFront","Browser.cancelDownload","Browser.setWindowBounds": break
        default: throw Refusal.protocolError
        }
        return [try response(id, s, .obj(out))]
    }

    private func event(_ o: JSONValue) throws -> [GuardAction] {
        guard let m = o["method"]?.string, let schema = SignerContract.spec["allowedEvents"]?[m] else { return [] }
        let p = o["params"] ?? .obj(), session = try o["sessionId"]?.identifier()
        if m.hasPrefix("Browser.") {
            guard session == nil, !captureOwners().isEmpty else { return [] }
            if m == "Browser.downloadProgress" {
                let guid = try p.field("guid").projected(schema: .string("uuid"))
                if seen[guid.string!] == nil { return [] }
            }
        } else if m == "Target.detachedFromTarget" {
            guard session == nil, let id = p["sessionId"]?.string, sessions[id] != nil else { return [] }
        } else {
            guard let session, let s = sessions[session], let t = targets[s.target] else { return [] }
            if barrierTarget == s.target, ["Inspector.detached","Inspector.targetCrashed"].contains(m) { return [.abort] }
            guard active(t.owner) else { return [] }
            if m == "Page.lifecycleEvent", p["name"]?.string != "load" { return [] }
        }
        let projected = try p.projected(schema: schema)
        switch m {
        case "Page.frameNavigated":
            let f = try projected.field("frame"), id = try f.id("id")
            if f["parentId"] == nil {
                sessions[session!]?.frames = [id: 0]; sessions[session!]?.worlds = [:]; sessions[session!]?.revision += 1
            } else {
                if sessions[session!]?.frames[id] == nil, sessions[session!]?.frames.count == 4096 { throw Refusal.protocolError }
                sessions[session!]?.frames[id, default: 0] += 1
                let remaining = sessions[session!]?.worlds.filter { $0.value.frame != id } ?? [:]
                sessions[session!]?.worlds = remaining
            }
        case "Target.detachedFromTarget": sessions.removeValue(forKey: try p.id("sessionId"))
        case "Inspector.detached","Inspector.targetCrashed": sessions.removeValue(forKey: session!)
        case "Browser.downloadWillBegin":
            guard seen.count < 2048 else { throw Refusal.protocolError }
            seen[try p.id("guid")] = captureOwners()
        default: break
        }
        var fields = ["method": JSONValue.string(m), "params": projected]
        fields["sessionId"] = session.map(JSONValue.string)
        return [.node([try packet(fields)])]
    }
}

private extension String { var mapString: JSONValue { .string(self) } }
