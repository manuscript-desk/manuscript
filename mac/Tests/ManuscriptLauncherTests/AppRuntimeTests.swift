import Darwin
import Foundation
import Testing
import ManuscriptCore
@testable import ManuscriptLauncher
@testable import ManuscriptSignerCore

private final class RuntimeTestBundle: NSObject {}

@Test @MainActor func desktopOwnsTwoChildrenAndWaitsForBothAtQuit() async throws {
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appending(path: "signer-runtime-\(UUID().uuidString)").resolvingSymlinksInPath()
    let app = root.appending(path: "repo/manuscript")
    let alias = root.appending(path: "alias")
    let profile = alias.appending(path: "profile")
    let helper = root.appending(path: "ManuscriptSigner")
    try fm.createDirectory(at: app.appending(path: "mac"), withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: root) }
    try fm.createSymbolicLink(at: alias, withDestinationURL: root)
    let products = Bundle(for: RuntimeTestBundle.self).bundleURL.deletingLastPathComponent()
    try fm.copyItem(at: products.appending(path: "ManuscriptSigner"), to: helper)
    let sign = Process()
    sign.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
    sign.arguments = ["--force", "--sign", "-", "--options", "runtime", "--identifier", "org.manuscript.app.signer", helper.path]
    try sign.run()
    sign.waitUntilExit()
    #expect(sign.terminationStatus == 0)
    let launcher = #"""
    import fs from "node:fs";
    import net from "node:net";
    if (process.env.MANUSCRIPT_SIGNER_FD !== "4" || process.env.MANUSCRIPT_DESKTOP_SIGNER !== "1") process.exit(3);
    const sock = new net.Socket({fd:4, readable:true, writable:true});
    let data = Buffer.alloc(0);
    const profile = process.env.MANUSCRIPT_RESEARCH_PROFILE;
    if (profile !== fs.realpathSync(process.argv[3]+"/../..")+"/profile") process.exit(4);
    fs.mkdirSync(profile, {mode:0o700});
    fs.writeFileSync(profile+"/.manuscript-research-profile","");
    function send(gen, fields) {
      const body = Buffer.from(JSON.stringify(fields)), header = Buffer.alloc(16);
      header[0] = 1; header[1] = 2; header.writeBigUInt64BE(BigInt(gen),4); header.writeUInt32BE(body.length,12);
      sock.write(Buffer.concat([header,body]));
    }
    sock.write(Buffer.from([77,83,66,82,2]));
    send(0,{op:"hello",rid:1,contractDigest:"\#(SignerContract.digest)"});
    let opened = false;
    sock.on("data", chunk => {
      data = Buffer.concat([data,chunk]);
      if (!opened) { if (data.length < 5) return; data = data.subarray(5); opened = true; }
      while (data.length >= 16 && data.length >= 16 + data.readUInt32BE(12)) {
        const end = 16 + data.readUInt32BE(12), gen = Number(data.readBigUInt64BE(4));
        const reply = JSON.parse(data.subarray(16,end)); data = data.subarray(end);
        if (reply.op === "helloAck") send(0,{op:"reserve",rid:2});
        else if (reply.op === "reserved") send(gen,{op:"prepare",rid:3,profile,proxyPort:3556});
        else if (reply.op === "prepared") fs.writeSync(3,'{"type":"ready","url":"http://127.0.0.1:3555"}\n');
        else process.exit(5);
      }
    });
    process.stdin.resume().on("end",() => { fs.writeFileSync(process.argv[3]+"/quit","EOF"); process.exit(0); });
    """#
    try launcher.write(to: app.appending(path: "mac/serve.ts"), atomically: false, encoding: .utf8)
    let node = try #require(ProcessInfo.processInfo.environment["PATH"]?.split(separator: ":").map { String($0) + "/node" }.first(where: fm.isExecutableFile(atPath:)))
    let config = try ManuscriptConfig.parse(["node": node, "path": "/usr/bin:/bin", "appDir": app.path, "port": 3555]).get()
    let logFD = open("/dev/null", O_WRONLY | O_CLOEXEC)
    defer { close(logFD) }
    let custody = URL(fileURLWithPath: SignerConfiguration.base(try #require(canonicalPath(profile.path))))
    defer { try? fm.removeItem(at: custody) }
    var notices: [String] = [], ready = false, done = false
    let runtime = try AppRuntime(config: config, logFD: logFD, helper: helper, profile: profile,
                                 log: { notices.append($0) }, onLine: { if case .event(.ready) = $0 { ready = true } },
                                 onGone: { _ in done = true })
    let nodePID = runtime.pid, signerPID = runtime.signerPID
    let deadline = ContinuousClock.now + .seconds(10)
    while !(ready && notices.contains("browser signer: hello")) && !done && ContinuousClock.now < deadline {
        try await Task.sleep(for: .milliseconds(20))
    }
    #expect(ready && notices.contains("browser signer: hello"))
    runtime.terminate()
    let end = ContinuousClock.now + .seconds(22)
    while !done && ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(20)) }
    #expect(done)
    #expect(try String(contentsOf: app.appending(path: "quit"), encoding: .utf8) == "EOF")
    #expect(kill(nodePID, 0) == -1 && errno == ESRCH)
    #expect(kill(signerPID, 0) == -1 && errno == ESRCH)
}
