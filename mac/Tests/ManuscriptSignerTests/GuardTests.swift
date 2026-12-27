import Foundation
import Testing
@testable import ManuscriptSignerCore

private typealias J = JSONValue
private struct Replay {
    let g = CdpGuard { guard $0 == "/q/attempt/downloads" else { throw Refusal.policy } }
    var id = 0
    mutating func command(_ method: String, _ params: [String: J] = [:], _ session: String? = nil, allowed: Bool = true) throws {
        id += 1
        var fields: [String: J] = ["id": .integer(id), "method": .string(method), "params": .obj(params)]
        fields["sessionId"] = session.map(J.string)
        let actions = try g.command(Data(J.obj(fields).encoded().utf8))
        try #require(actions.count == 1)
        if allowed {
            guard case .chrome = actions[0] else { Issue.record("Refused \(method)"); throw Refusal.policy }
        } else {
            guard case .node(let parts) = actions[0] else { Issue.record("Forwarded \(method)"); throw Refusal.policy }
            let v = try StrictJSON.parse(Data(parts[0].dropLast()))
            #expect(v["id"]?.int == id && v["error"]?["message"]?.string == "Research browser command failed.")
        }
    }
    @discardableResult func reply(_ result: [String: J] = [:], _ s: String? = nil) throws -> J {
        var fields: [String: J] = ["id": .integer(id), "result": .obj(result)]
        fields["sessionId"] = s.map(J.string)
        let actions = try g.chrome(Data(J.obj(fields).encoded().utf8))
        guard case .node(let parts) = actions.first else { throw Refusal.policy }
        return try StrictJSON.parse(Data(parts.reduce(Data(), +).dropLast()))
    }
    mutating func tab(library: Bool) throws -> String? {
        var p = ["url": J.string("about:blank")]
        var parent: String?
        if library { parent = try g.acquire("libraryTab", parent: nil, folder: nil) }
        else {
            try command("Target.createBrowserContext", ["disposeOnDetach": .bool(false)])
            try reply(["browserContextId": .string("ctx")])
            p["browserContextId"] = .string("ctx")
        }
        try command("Target.createTarget",p)
        try reply(["targetId": .string("t")])
        try command("Target.attachToTarget",["targetId": .string("t"),"flatten": .bool(true)])
        try reply(["sessionId": .string("s")])
        try command("Page.enable",[:],"s"); try reply([:],"s")
        try command("Page.setLifecycleEventsEnabled",["enabled":.bool(true)],"s"); try reply([:],"s")
        try command("Page.navigate",["url":.string("https://fixture.test/paper")],"s")
        try reply(["frameId":.string("f"),"loaderId":.string("load")],"s")
        _ = try chrome(#"{"method":"Page.frameNavigated","sessionId":"s","params":{"frame":{"id":"f","url":"https://fixture.test/paper","loaderId":"load"}}}"#)
        return parent
    }
    func chrome(_ json: String) throws -> [GuardAction] { try g.chrome(Data(json.utf8)) }
    mutating func world(_ name: String, allowed: Bool = true) throws {
        try command("Page.createIsolatedWorld", ["frameId": .string("f"),"worldName": SignerContract.worlds[name]!],"s",allowed: allowed)
        if allowed { try reply(["executionContextId": .integer(7)], "s") }
    }
    mutating func evaluate(_ expression: String, allowed: Bool = true) throws {
        try command("Runtime.evaluate", ["contextId": .integer(7), "returnByValue": .bool(true), "expression": .string(expression)], "s", allowed: allowed)
    }
}

@Test func parsesScalarKeysAndRejectsAmbiguousJSON() throws {
    for input in [#"{"a":1,"\u0061":2}"#, "true!", "01","1e999","1.", "false null", "[1,]", String(repeating:"[",count:33) + "1" + String(repeating:"]",count:33)] {
        #expect(throws: (any Error).self) { try StrictJSON.parse(Data(input.utf8)) }
    }
    #expect(throws: (any Error).self) { try StrictJSON.parse(Data([34,0xc0,0xaf,34])) }
    let o = try StrictJSON.parse(Data(#"{"é":true,"e\u0301":0,"b":1}"#.utf8))
    #expect(o["é"]?.boolean == true && o["é"]?.int == nil)
    #expect(o["e\u{301}"]?.int == 0 && o["b"]?.boolean == nil)
}

@Test func matchesNodeBrowseVectorsAndBaselineFlags() throws {
    let file = try #require(Bundle.module.url(forResource: "browse-vectors", withExtension: "json"))
    let vectors = try #require(try StrictJSON.parse(Data(contentsOf: file)).items)
    for v in vectors {
        let request = try v.field("request"), op = try request.id("op")
        let names = SignerContract.browse["operations"]?[op]?.items?.compactMap(\.string)
        let order = try #require(names)
        let canonical = try #require(v["canonical"]?.string)
        #expect(try request.encoded(order: order).utf8.elementsEqual(canonical.utf8))
        #expect(try SignerContract.expression(SignerContract.prefix + canonical + ")", world: "manuscript-browse", awaitPromise: false) == op)
        #expect(throws: (any Error).self) { try SignerContract.expression(SignerContract.prefix + " " + canonical + ")", world: "manuscript-browse", awaitPromise: false) }
    }
    let flags = SignerContract.spec["baselineChromeFlags"]!.items!.map {
        $0.string!.replacingOccurrences(of: "{profile}", with: "/fixture").replacingOccurrences(of: "{port}", with: "3555")
    }
    #expect(try ProductionChromePolicy().arguments(profile: "/fixture", port: 3555) == flags)
}

@Test func rejectsUnlistedMethodsStaleGrantsAndCrossWorldCommands() throws {
    var h = Replay()
    for m in ["Network.getAllCookies","Network.enable","Runtime.callFunctionOn","Page.captureScreenshot","Input.dispatchKeyEvent","Storage.getCookies","Target.getBrowserContexts","Target.setAutoAttach"] {
        try h.command(m, allowed: false)
    }
    try h.command("Target.createTarget",["url":.string("about:blank")],allowed:false)
    let handle = try h.tab(library:true)
    let grant = try #require(handle)
    try h.command("Target.attachToTarget",["targetId":.string("t"),"flatten":.bool(true)],allowed:false)
    try h.command("Page.printToPDF",["printBackground":.bool(true),"preferCSSPageSize":.bool(true)],"s",allowed:false)
    for k in ["browse","printCheck"] { try h.world(k, allowed:false) }
    try h.world("pdfLink")
    try h.evaluate(SignerContract.scripts["printCheck"]!.string!, allowed:false)
    try h.evaluate("1+1", allowed:false)
    let g = try h.g.acquire("libraryWindow",parent:grant,folder:nil)
    try h.command("Browser.getWindowForTarget", ["targetId": .string("t")])
    #expect(throws: (any Error).self) { try h.reply(["windowId": .integer(4), "bounds": .string("invalid")]) }
    #expect(h.g.grants[g]?.window == nil)
    try h.command("Browser.getWindowForTarget",["targetId":.string("t")]); try h.reply(["windowId":.integer(9)])
    let bounds = ["left":J.integer(0),"top":.integer(0),"width":.integer(600),"height":.integer(500)]
    try h.command("Browser.setWindowBounds",["windowId":.integer(9),"bounds":.obj(bounds.merging(["windowState":.string("normal")]) { $1 })],allowed:false)
    _ = try h.g.revoke(g, rid:8)
    _ = try h.g.revoke(grant, rid:9)
    try h.evaluate(SignerContract.scripts["pdfLink"]!.string!, allowed:false)
    let fresh = try h.g.acquire("libraryTab",parent:nil,folder:nil)
    _ = try h.g.revoke(grant,rid:10)
    #expect(h.g.grant("libraryTab")?.id == fresh)
    #expect(throws: (any Error).self) { try h.g.acquire("libraryWindow",parent:grant,folder:nil) }
}

@Test(arguments: ["browse","printCheck","pdfLink"]) func replaysIsolatedRoutes(world: String) throws {
    var h = Replay()
    _ = try h.tab(library:false)
    if world == "pdfLink" {
        for (path, accepted) in [("/outside",false),("/q/attempt/downloads",true)] {
            try h.command("Browser.setDownloadBehavior",["browserContextId":.string("ctx"),"behavior":.string("allowAndName"),
                "downloadPath":.string(path),"eventsEnabled":.bool(true)],allowed:accepted)
            if accepted { try h.reply() }
        }
    }
    try h.world(world)
    let expression = world == "browse" ? SignerContract.prefix + #"{"op":"settle"})"# : SignerContract.scripts[world]!.string!
    if world == "browse" { try h.evaluate(SignerContract.scripts["pdfLink"]!.string!, allowed:false) }
    try h.evaluate(expression)
    let v: J = switch world {
    case "browse": .obj(["settled":.bool(true)])
    case "pdfLink": .obj(["pdf":.null,"title":.string("Paper")])
    default: .obj(["signedIn":.bool(false),"credentialField":.bool(false),"signInForm":.bool(false),"formHosts":.array([])])
    }
    let projection = try h.reply(["result":.obj(["value":v,"description":.string("private")])],"s")
    #expect(projection["result"]?["result"]?.keys(["value"]) == true)
    if world == "printCheck" {
        try h.command("Page.printToPDF",["printBackground":.bool(true),"preferCSSPageSize":.bool(true)],"s")
        #expect(try h.reply(["data":.string("QUJD")],"s")["result"]?["data"]?.string == "QUJD")
    }
    _ = try h.chrome(#"{"method":"Page.frameNavigated","sessionId":"s","params":{"frame":{"id":"f","url":"about:blank"}}}"#)
    try h.evaluate(expression, allowed:false)
}

@Test(arguments: ["confirmed","failed","missing"]) func waitsForPhysicalDenyOrRequiresChromeDeath(outcome: String) throws {
    var h = Replay()
    let handle = try h.tab(library:true)
    let parent = try #require(handle)
    try h.world("pdfLink")
    try h.evaluate(SignerContract.scripts["pdfLink"]!.string!)
    try h.reply(["result":.obj(["value":.obj(["pdf":.null,"title":.string("Paper")])])],"s")
    let folder = "/q/attempt/downloads"
    let g = try h.g.acquire("libraryDownloads",parent:parent,folder:folder)
    for path in ["/outside",folder] {
        try h.command("Browser.setDownloadBehavior",["behavior":.string("allowAndName"),"downloadPath":.string(path),"eventsEnabled":.bool(true)],allowed:path == folder)
    }
    try h.reply()
    if outcome == "missing" { _ = try h.chrome(#"{"method":"Target.detachedFromTarget","params":{"sessionId":"s"}}"#) }
    let actions = try h.g.revoke(g,rid:18)
    try #require(actions.count == 1)
    if outcome == "missing" { guard case .abort = actions[0] else { throw Refusal.state }; return }
    guard case .chrome(let packet) = actions[0] else { throw Refusal.state }
    let deny = try StrictJSON.parse(Data(packet.dropLast()))
    let id = try deny.integer("id")
    #expect(id >= CdpGuard.reserved && deny["method"]?.string == "Browser.setDownloadBehavior" && deny["params"]?["behavior"]?.string == "deny")
    #expect(try h.g.revoke(g,rid:19).isEmpty)
    let result = try h.chrome(outcome == "confirmed" ? #"{"id":\#(id),"result":{}}"# : #"{"id":\#(id),"error":{"code":-1}}"#)
    if outcome == "failed" { guard case .abort = result.first else { throw Refusal.state }; return }
    #expect(result.compactMap { if case .revoked(let id) = $0 { Int(id) } else { nil } } == [18,19])
    #expect(!h.g.defaultEnabled)
}

@Test func stripsChromeProseAndCleansAbandonedResources() throws {
    var h = Replay()
    try h.command("Target.getTargets")
    let info = try h.reply(["targetInfos":.array(["about:blank","https://private.test"].map {
        .obj(["targetId":.string($0 == "about:blank" ? "blank" : "restored"),"type":.string("page"),"url":.string($0),"title":.string("private")])
    })])["result"]?["targetInfos"]?.items
    #expect(info?.compactMap { $0["url"]?.string } == ["about:blank",""])
    #expect(info?.allSatisfy { $0["title"] == nil } == true)
    try h.command("Target.closeTarget",["targetId":.string("restored")])
    let a = try h.chrome(#"{"id":2,"error":{"code":-7,"message":"private prose","data":"private"}}"#)
    guard case .node(let parts) = a.first else { throw Refusal.state }
    #expect(!String(decoding:parts[0],as:UTF8.self).contains("private"))
    try #require(a.count == 1)
    #expect(try h.chrome(#"{"method":"Runtime.consoleAPICalled","params":{"text":"private"}}"#).isEmpty)
    try h.command("Target.createBrowserContext",["disposeOnDetach":.bool(false)])
    #expect(try h.g.abandon(h.id).isEmpty)
    let late = try h.chrome(#"{"id":3,"result":{"browserContextId":"late"}}"#)
    guard case .chrome(let cleanup) = late.first else { throw Refusal.state }
    #expect(try StrictJSON.parse(Data(cleanup.dropLast()))["method"]?.string == "Target.disposeBrowserContext")
    #expect(!h.g.contexts.contains("late"))
    _ = try h.tab(library:false)
    let detached = try h.chrome(#"{"method":"Inspector.detached","sessionId":"s","params":{"reason":"private"}}"#)
    guard case .node(let notice) = detached.first else { throw Refusal.state }
    #expect(try StrictJSON.parse(Data(notice[0].dropLast()))["params"]?.keys([]) == true)
}

@Test func validatesFullPDFEnvelopeInEitherOrder() throws {
    for (body, valid) in [(#"{"result":{"data":"QUJD"},"id":1,"sessionId":"s"}"#,true),
                          (#"{"sessionId":"s","result":{"data":"\/\u002f8="},"id":1}"#,true),
                          (#"{"id":1,"result":{"data":"AAA="}}"#,true),
                          (#"{"result":{"data":"A=AA"},"id":1}"#,false),
                          (#"{"id":1,"result":{"data":"A==="}}"#,false),
                          (#"{"result":{"data":"Q\u0040JD"},"id":1}"#,false),
                          (#"{"result":{"data":"QUJD"},"id":1,"id":2}"#,false),
                          (#"{"result":{"data":"QUJD"},"id":1}x"#,false)] {
        let parsed = try? StrictJSON.parse(Data(body.utf8), pdf:true)
        if case .base64 = parsed?["result"]?["data"] { #expect(valid) }
        else { #expect(!valid) }
    }
}

@Test func acceptsOrdinaryReplyDataWhilePrintIsPending() throws {
    var h = Replay()
    _ = try h.tab(library: false)
    try h.command("Page.printToPDF", ["printBackground": .bool(true), "preferCSSPageSize": .bool(false)], "s")
    let printID = h.id
    try h.command("Page.enable", [:], "s")
    #expect(try h.reply(["data": .string("ordinary data")], "s")["result"]?.keys([]) == true)
    #expect(throws: (any Error).self) { try h.chrome(#"{"id":\#(printID),"sessionId":"s","result":{"data":"ordinary data"}}"#) }
}

@Test func projectsPDFDataFromANonzeroArenaIndex() throws {
    let arena = Data("discardQUJD".utf8).dropFirst(7)
    let parts = try PdfFastPath.reply(id: 1, session: "s", arena: arena, range: 0..<4)
    #expect(parts[1] == Data("QUJD".utf8))
}

@Test func routesMissingSessionErrorsToThePendingPrint() throws {
    var h = Replay()
    _ = try h.tab(library: false)
    try h.command("Page.printToPDF", ["printBackground": .bool(true), "preferCSSPageSize": .bool(true)], "s")
    for reply in [#"{"result":{}}"#, #"{"sessionId":"wrong","error":{"code":-32001}}"#] {
        let tail = reply.dropFirst()
        #expect(try h.chrome(#"{"id":\#(h.id),\#(tail)"#).isEmpty)
        #expect(h.g.pending[h.id] != nil)
    }
    let actions = try h.chrome(#"{"id":\#(h.id),"error":{"code":-32001,"message":"Session with given id not found"}}"#)
    try #require(actions.count == 1)
    guard case .node(let parts) = actions[0] else { throw Refusal.state }
    let reply = try StrictJSON.parse(parts[0].dropLast())
    #expect(reply["sessionId"]?.string == "s" && reply["id"]?.int == h.id)
    #expect(reply["error"]?["code"]?.int == -32001 && reply["error"]?["message"]?.string == "Research browser command failed.")
    #expect(h.g.pending.isEmpty)
}

@Test func invalidatesOnlyWorldsInTheNavigatedSubframe() throws {
    var h = Replay()
    _ = try h.tab(library: false)
    try h.world("pdfLink")
    let event = #"{"method":"Page.frameNavigated","sessionId":"s","params":{"frame":{"id":"sub","parentId":"f","url":"https://fixture.test/frame"}}}"#
    _ = try h.chrome(event)
    try h.command("Page.createIsolatedWorld", ["frameId": .string("sub"), "worldName": SignerContract.worlds["pdfLink"]!], "s")
    _ = try h.chrome(event)
    #expect(try h.reply(["executionContextId": .integer(8)], "s")["error"] != nil)
    let expression = SignerContract.scripts["pdfLink"]!
    try h.command("Runtime.evaluate", ["contextId": .integer(8), "returnByValue": .bool(true), "expression": expression], "s", allowed: false)
    try h.evaluate(expression.string!)
}

@Test func acceptsAcademicQueriesAndValidatesOnlyTheHTTPSAuthority() throws {
    var h = Replay()
    _ = try h.tab(library: false)
    let maxURL = "https://fixture.test/" + String(repeating: "a", count: 16384 - "https://fixture.test/".count)
    for url in ["https://pubmed.ncbi.nlm.nih.gov/?term=perovskite[MeSH]",
                "https://api.openalex.org/works?filter=type:article|preprint",
                "https://proxy.library.example/login?url=https://pubmed.ncbi.nlm.nih.gov/?term=a[tiab]",
                "https://[::1]:65535/p?q=^{}`", "https://bücher.de:443/a", "https://127.0.0.1:3556/a", maxURL] {
        try h.command("Page.navigate", ["url": .string(url)], "s")
        try h.reply([:], "s")
    }
    let longNav = #"{"method":"Page.frameNavigated","sessionId":"s","params":{"frame":{"id":"f","url":"\#(maxURL)"}}}"#
    #expect(try h.chrome(longNav).count == 1)
    for url in ["http://example.org", "https://", "https://?q=one", "https://host with space/",
                "https://host/a\n", "https://host/\u{7f}", "https://host:", "https://host:0", "https://host:65536",
                "https://host:abc", "https://host|bad", "https://host%2Fbad/", "https://[bad]:2", "https://127.0.0.999/",
                maxURL + "a"] {
        try h.command("Page.navigate", ["url": .string(url)], "s", allowed: false)
    }
}

@Test func doesNotCloseARetiredTargetOnLateAttach() throws {
    var h = Replay()
    try h.command("Target.createBrowserContext", ["disposeOnDetach": .bool(false)])
    try h.reply(["browserContextId": .string("ctx")])
    try h.command("Target.createTarget", ["url": .string("about:blank"), "browserContextId": .string("ctx")])
    try h.reply(["targetId": .string("t")])
    try h.command("Target.attachToTarget", ["targetId": .string("t"), "flatten": .bool(true)])
    let attach = h.id
    _ = try h.g.abandon(attach)
    try h.command("Target.closeTarget", ["targetId": .string("t")])
    let close = try h.chrome(#"{"id":\#(h.id),"result":{"success":false}}"#)
    try #require(close.count == 1)
    guard case .node(let parts) = close[0] else { throw Refusal.state }
    #expect(try StrictJSON.parse(parts[0].dropLast())["result"]?["success"]?.boolean == false)
    #expect(try h.chrome(#"{"id":\#(attach),"result":{"sessionId":"late"}}"#).isEmpty)
    try h.command("Target.attachToTarget", ["targetId": .string("t"), "flatten": .bool(true)], allowed: false)

    try h.command("Target.createTarget", ["url": .string("about:blank"), "browserContextId": .string("ctx")])
    let create = h.id
    _ = try h.g.abandon(create)
    try h.command("Target.disposeBrowserContext", ["browserContextId": .string("ctx")])
    try h.reply()
    #expect(try h.chrome(#"{"id":\#(create),"result":{"targetId":"late"}}"#).isEmpty)
}

@Test func discardsUnmatchedRepliesAndBoundsNodeIDsAndPendingCalls() throws {
    var h = Replay()
    _ = try h.tab(library:false)
    try h.command("Page.bringToFront",[:],"s")
    #expect(try h.chrome(#"{"id":\#(h.id),"sessionId":"other","result":{}}"#).isEmpty)
    #expect(try h.chrome(#"{"id":1073741824,"result":{}}"#).isEmpty)
    try h.reply([:],"s")
    #expect(try h.chrome(#"{"id":\#(h.id),"sessionId":"s","result":{}}"#).isEmpty)
    for id in [0,h.id, CdpGuard.reserved] {
        let input = Data(#"{"id":\#(id),"method":"Target.getTargets","params":{}}"#.utf8)
        #expect(throws: (any Error).self) { try h.g.command(input) }
    }
    for _ in 0..<128 { try h.command("Target.getTargets") }
    let overflow = Data(#"{"id":\#(h.id + 1),"method":"Target.getTargets","params":{}}"#.utf8)
    #expect(throws: (any Error).self) { try h.g.command(overflow) }
}

@Test func preservesAReportedDownloadPathAndRejectsMalformedCaptureEvents() throws {
    var h = Replay()
    let begin = #"{"method":"Browser.downloadWillBegin","params":{"frameId":"f","guid":"438196f7-9381-4299-8813-6b789a768931","url":"https://fixture.test/file","suggestedFilename":"x.pdf","private":"x"}}"#
    #expect(try h.chrome(begin).isEmpty)
    _ = try h.tab(library:false)
    try h.command("Browser.setDownloadBehavior",["behavior":.string("allowAndName"),"browserContextId":.string("ctx"),
        "eventsEnabled":.bool(true),"downloadPath":.string("/q/attempt/downloads")])
    try h.reply()
    let guid = "438196f7-9381-4299-8813-6b789a768931"
    #expect(throws: (any Error).self) { try h.chrome(begin.replacingOccurrences(of:guid,with:"invalid")) }
    guard case .node(let first) = try h.chrome(begin).first else { throw Refusal.state }
    #expect(!String(decoding:first[0],as:UTF8.self).contains("private"))
    let progress = #"{"method":"Browser.downloadProgress","params":{"guid":"\#(guid)","totalBytes":12,"receivedBytes":12,"state":"completed","filePath":"/outside"}}"#
    guard case .node(let last) = try h.chrome(progress).first else { throw Refusal.state }
    #expect(try StrictJSON.parse(Data(last[0].dropLast()))["params"]?["filePath"]?.string == "/outside")
    #expect(throws: (any Error).self) { try h.chrome(progress.replacingOccurrences(of:"12",with:"-1")) }
    try h.command("Browser.setDownloadBehavior", ["behavior": .string("deny"), "browserContextId": .string("ctx")])
    let before = ContinuousClock.now
    try h.reply()
    #expect(try #require(h.g.draining["ctx"]) >= before + .seconds(5))
    try h.command("Browser.cancelDownload", ["guid": .string(guid)])
    try h.reply()
    h.g.draining["ctx"] = .now
    try h.command("Browser.cancelDownload", ["guid": .string(guid)], allowed: false)
}

@Test func checksDirectoryOwnershipMarkerAndLinksOnDisk() throws {
    let profile = "/private/tmp/guard-folder-" + UUID().uuidString
    let base = URL(fileURLWithPath: SignerConfiguration.base(profile)), fm = FileManager.default
    defer { try? fm.removeItem(at:base) }
    let custody = try Custody(profile:profile)
    let attempt = base.appending(path:"q/attempt"), folder = attempt.appending(path:"downloads"), marker = attempt.appending(path:".manuscript-owner")
    try fm.createDirectory(at:attempt,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
    try fm.createDirectory(at:folder,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
    try #require(fm.createFile(atPath:marker.path,contents:Data("1\n".utf8),attributes:[.posixPermissions:0o600]))
    #expect(throws: (any Error).self) { try custody.checkDownload(folder.path,server:getpid()) }
    try Data("\(getpid())\n".utf8).write(to:marker)
    try custody.checkDownload(folder.path,server:getpid())
    let root = base.path + "/q/"
    for name in ["\u{0301}attempt/downloads", "a/\u{0301}b/c"] {
        try fm.createDirectory(atPath: root + name, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        #expect(throws: (any Error).self) { try custody.checkDownload(root + name, server: getpid()) }
    }
    try fm.setAttributes([.posixPermissions:0o755],ofItemAtPath:folder.path)
    #expect(throws: (any Error).self) { try custody.checkDownload(folder.path,server:getpid()) }
    try fm.setAttributes([.posixPermissions:0o700],ofItemAtPath:folder.path)
    let link = attempt.appending(path:"alias")
    try fm.createSymbolicLink(at:link,withDestinationURL:folder)
    #expect(throws: (any Error).self) { try custody.checkDownload(link.path,server:getpid()) }
    try fm.moveItem(at:marker,to:attempt.appending(path:"old"))
    try fm.createSymbolicLink(at:marker,withDestinationURL:attempt.appending(path:"old"))
    #expect(throws: (any Error).self) { try custody.checkDownload(folder.path,server:getpid()) }
}

@Test func projectsInclusivePDFWithoutCopyingItsPayloadIntoJSON() throws {
    var h = Replay()
    _ = try h.tab(library:false)
    let limit = MessageLimit.maximum
    for first in [true,false] {
        try h.command("Page.printToPDF",["printBackground":.bool(true),"preferCSSPageSize":.bool(false)],"s")
        let prefix = first ? #"{"id":\#(h.id),"sessionId":"s","result":{"data":""# : #"{"result":{"data":""#
        let suffix = first ? #""}}"# : #""},"id":\#(h.id),"sessionId":"s"}"#
        let available = limit - prefix.utf8.count - suffix.utf8.count, n = available - available % 4
        var arena = Data(capacity:limit + 1)
        arena.append(contentsOf:prefix.utf8); arena.append(Data(repeating:65,count:n))
        arena.append(contentsOf:suffix.utf8); arena.append(contentsOf:repeatElement(32,count:available - n))
        guard case .node(let slices) = try h.g.chrome(arena).first else { throw Refusal.state }
        #expect(slices.count == 3 && slices[1].count == n && slices[1].first == 65 && slices[1].last == 65)
        #expect(slices.last?.last == 0)
        arena.append(32)
        #expect(throws: (any Error).self) { try h.g.chrome(arena) }
    }
}


@Test func acceptsEveryStepInTheFourRouteCorpus() throws {
    let url = try #require(Bundle.module.url(forResource: "replay", withExtension: "json"))
    let routes = try #require(try StrictJSON.parse(Data(contentsOf:url)).items)
    #expect(routes.compactMap { $0["route"]?.string } == ["browse","print","open-copy","library"])
    func fields(_ v: J?) throws -> [String: J] {
        guard case .object(let o) = v else { throw Refusal.policy }
        return Dictionary(uniqueKeysWithValues:o.map { (String(decoding:$0.key,as:UTF8.self), $0.value) })
    }
    for route in routes {
        var h = Replay()
        let parent = try h.tab(library:route["library"]!.boolean!)
        for step in try #require(route["steps"]?.items) {
            if let name = step["world"]?.string {
                try h.world(name)
            } else if let kind = step["grant"]?.string {
                _ = try h.g.acquire(kind,parent:parent,folder: kind == "libraryDownloads" ? "/q/attempt/downloads" : nil)
            } else if let event = step["event"]?.string {
                let message = J.obj(["method":.string(event),"params":step["params"]!])
                let actions = try h.chrome(message.encoded())
                guard case .node = actions.first else { throw Refusal.policy }
            } else if let key = step["script"]?.string {
                let expression = SignerContract.scripts[key]?.string ?? SignerContract.prefix +
                    (key == "view" ? #"{"op":"view","epoch":1,"signInHosts":[]})"# : #"{"op":"settle"})"#)
                try h.evaluate(expression)
                let v = step["value"]!
                let reply = try h.reply(["result":.obj(["value":v])],"s")
                #expect(try reply["result"]?["result"]?["value"]?.encoded() == v.encoded())
            } else {
                let session = step["session"]?.string
                try h.command(try step.id("method"),try fields(step["params"]),session)
                let result = try h.reply(fields(step["result"]),session)
                #expect(result["result"] != nil)
            }
        }
    }
}

@Test(arguments: ["Target.createTarget","Target.attachToTarget"]) func closesALateTargetEvenIfAbandonCrossesTheReply(method: String) throws {
    for after in [false,true] {
        var h = Replay()
        _ = try h.g.acquire("libraryTab",parent:nil,folder:nil)
        try h.command("Target.createTarget",["url":.string("about:blank")])
        if method == "Target.attachToTarget" {
            try h.reply(["targetId":.string("t")])
            try h.command(method,["targetId":.string("t"),"flatten":.bool(true)])
        }
        let result = method == "Target.createTarget" ? #"{"targetId":"t"}"# : #"{"sessionId":"s"}"#
        if !after { #expect(try h.g.abandon(h.id).isEmpty) }
        let delivered = try h.chrome(#"{"id":\#(h.id),"result":\#(result)}"#)
        let cleaned = after ? try h.g.abandon(h.id) : delivered
        guard case .chrome(let packet) = cleaned.first else { throw Refusal.policy }
        let command = try StrictJSON.parse(Data(packet.dropLast()))
        #expect(command["method"]?.string == "Target.closeTarget" && command["params"]?["targetId"]?.string == "t")
        #expect(h.g.targets["t"] == nil && h.g.sessions.isEmpty)
        let closeReply = after ? #""error":{"code":-32602}"# : #""result":{"success":false}"#
        #expect(try h.chrome(#"{"id":\#(try command.integer("id")),\#(closeReply)}"#).isEmpty)
        #expect(h.g.privateCalls.isEmpty)
    }
}

@Test(arguments: [false,true]) func incompatiblePeersReceiveSignerOldAndCannotReserve(v1: Bool) throws {
    let (app,a) = try pair(socket:true), (node,b) = try pair(socket:true)
    let afd = fcntl(a.fd, F_DUPFD_CLOEXEC, 10), bfd = fcntl(b.fd, F_DUPFD_CLOEXEC, 10)
    try #require(afd >= 3 && bfd >= 3)
    let done = DispatchGroup()
    done.enter()
    // Run the blocking poll loop on an OS thread so it cannot starve behind Swift Testing's cooperative pool on small runners.
    Thread.detachNewThread {
        _ = Signer.run(arguments:["--app-fd",String(afd),"--node-fd",String(bfd)],policy:ProductionChromePolicy())
        done.leave()
    }
    defer { shutdown(app.fd,SHUT_RDWR); shutdown(node.fd,SHUT_RDWR); #expect(done.wait(timeout:.now()+10) == .success) }
    try node.nonblocking()
    if v1 { try node.writeAll(Data([77,83,66,82,1])) }
    else {
        try node.writeAll(Frame.preamble + Frame(kind:1,generation:0,
            body:Data(#"{"op":"hello","rid":1,"contractDigest":"other"}"#.utf8)).encoded())
    }
    var frames = Frames()
    let deadline = ContinuousClock.now + .seconds(10)
    while ContinuousClock.now < deadline {
        if let data = try node.readChunk(), let frame = try frames.feed(data).first {
            let reply = try StrictJSON.parse(frame.body)
            #expect(reply["op"]?.string == "refused" && reply["code"]?.string == "SIGNER_OLD" && frame.generation == 0)
            return
        }
        usleep(1000)
    }
    Issue.record("No incompatibility refusal was received.")
}
