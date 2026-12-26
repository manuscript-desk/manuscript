import Foundation
import ManuscriptSignerCore

struct TestChromePolicy: ChromePolicy {
    let binary: String
    let fixture: String?
    let spki: String?

    let watcher: String?

    func verifyRunning(_ pid: Int32) throws {
        guard let path = processPath(pid), path == canonicalPath(binary) else { throw CocoaError(.executableLoad) }
    }
    func watcherPath(repo: String) -> String? {
        watcher.flatMap(canonicalPath) ?? ProductionChromePolicy().watcherPath(repo: repo)
    }
    func executable() throws -> String { binary }
    func arguments(profile: String, port: Int) throws -> [String] {
        var args = try ProductionChromePolicy().arguments(profile: profile, port: port)
        args.insert("--headless=new", at: 0)
        if let spki { args.insert("--ignore-certificate-errors-spki-list=" + spki, at: 0) }
        if let fixture { args.insert(fixture, at: 0) }
        return args
    }
}

var args = Array(CommandLine.arguments.dropFirst())
var binary: String?, fixture: String?, spki: String?, watcher: String?
while args.count >= 2, ["--test-chrome", "--fixture", "--spki", "--watcher"].contains(args[0]) {
    switch args[0] {
    case "--test-chrome": binary = args[1]
    case "--fixture": fixture = args[1]
    case "--watcher": watcher = args[1]
    default: spki = args[1]
    }
    args.removeFirst(2)
}
guard let binary, binary.hasPrefix("/") else { exit(64) }
exit(Signer.run(arguments: args, policy: TestChromePolicy(binary: binary, fixture: fixture, spki: spki, watcher: watcher)))
