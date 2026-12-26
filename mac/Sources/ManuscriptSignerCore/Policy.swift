import Darwin
import Foundation
import Security
import CryptoKit

public struct SignerConfiguration: Codable {
    let op: String
    let approvedProfile: String
    let repoRoot: String
    let quarantineBase: String
    let serverPid: Int32
    let serverStarted: String

    public init(profile: String, repo: String, server: Int32, started: String) {
        op = "configure"
        approvedProfile = profile
        repoRoot = repo
        quarantineBase = Self.base(profile) + "/q"
        serverPid = server
        serverStarted = started
    }

    static func base(_ profile: String) -> String {
        let digest = SHA256.hash(data: Data(profile.utf8)).prefix(6).map { String(format: "%02x", $0) }.joined()
        return "/private/tmp/ms-\(getuid())/\(digest)"
    }

    func validate(profile: String) throws {
        guard profile == approvedProfile, !profile.contains("\0"), !repoRoot.contains("\0"),
              canonical(profile) == profile, let repo = canonical(repoRoot),
              quarantineBase == Self.base(profile) + "/q", let home = canonical(account().home) else { throw Refusal.policy }
        func fold(_ text: String) -> String { text.precomposedStringWithCanonicalMapping.uppercased().lowercased() }
        func within(_ a: String, _ b: String) -> Bool { a == b || a.hasPrefix(b == "/" ? "/" : b + "/") }
        let p = fold(profile)
        guard !within(p, fold(repo)), !within(fold(repo), p), !within(fold(home), p) else { throw Refusal.policy }
        for name in ["Google/Chrome", "Chromium", "BraveSoftware", "Microsoft Edge", "Vivaldi", "Arc"] {
            let browser = fold(home + "/Library/Application Support/" + name)
            guard !p.hasPrefix(browser), !within(browser, p) else { throw Refusal.policy }
            let url = URL(fileURLWithPath: home + "/Library/Application Support/" + name)
            let parent = url.deletingLastPathComponent()
            let siblings = (try? FileManager.default.contentsOfDirectory(atPath: parent.path)) ?? []
            for sibling in siblings where fold(sibling).hasPrefix(fold(url.lastPathComponent)) {
                if let real = canonical(parent.appending(path: sibling).path), within(p, fold(real)) || within(fold(real), p) {
                    throw Refusal.policy
                }
            }
        }
        let dir = try Descriptor(open(profile, O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC))
        try privateNode(dir, kind: S_IFDIR, mode: 0o700)
        let marker = try Descriptor(openat(dir.fd, ".manuscript-research-profile", O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC))
        var info = stat()
        guard fstat(marker.fd, &info) == 0, info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFREG else { throw Refusal.policy }
    }
}

func canonical(_ path: String) -> String? {
    guard let p = realpath(path, nil) else { return nil }
    defer { free(p) }
    return String(cString: p)
}

public func canonicalPath(_ path: String) -> String? {
    guard path.hasPrefix("/"), !path.contains("\0") else { return nil }
    if let existing = canonical(path) { return existing }
    guard errno == ENOENT, path != "/" else { return nil }
    let name = path as NSString
    guard let parent = canonicalPath(name.deletingLastPathComponent) else { return nil }
    return (parent as NSString).appendingPathComponent(name.lastPathComponent)
}

func account() -> (home: String, user: String) {
    guard let entry = getpwuid(getuid())?.pointee else { return ("", "") }
    return (String(cString: entry.pw_dir), String(cString: entry.pw_name))
}

public protocol ChromePolicy {
    func executable() throws -> String
    func verifyRunning(_ pid: Int32) throws
    func watcherPath(repo: String) -> String?
    func arguments(profile: String, port: Int) throws -> [String]
}

extension ChromePolicy {
    public func watcherPath(repo: String) -> String? { canonical(repo + "/manuscript/src/lib/browser/watch-parent.mjs") }
}

public func verifySignature(_ path: String, requirement: String) throws {
    var code: SecStaticCode?
    var req: SecRequirement?
    let flags = SecCSFlags(rawValue: 0)
    guard SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, flags, &code) == errSecSuccess,
          let code, SecRequirementCreateWithString(requirement as CFString, flags, &req) == errSecSuccess, let req,
          SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), req) == errSecSuccess else { throw Refusal.policy }
}

public struct ProductionChromePolicy: ChromePolicy {
    public init() {}
    private let requirement = #"identifier "com.google.Chrome" and anchor apple generic and certificate leaf[subject.OU] = "EQHXZ8M8AV""#
    public func executable() throws -> String {
        let path = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        try verifySignature(path, requirement: requirement)
        return path
    }

    public func verifyRunning(_ pid: Int32) throws {
        var guest: SecCode?, req: SecRequirement?
        let attributes = [kSecGuestAttributePid as String: pid] as CFDictionary
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &guest) == errSecSuccess, let guest,
              SecRequirementCreateWithString(requirement as CFString, [], &req) == errSecSuccess, let req,
              SecCodeCheckValidity(guest, [], req) == errSecSuccess else { throw Refusal.policy }
    }
    public func arguments(profile: String, port: Int) throws -> [String] {
        guard (1...65535).contains(port) else { throw Refusal.policy }
        let args = ["--remote-debugging-pipe", "--user-data-dir=" + profile, "--profile-directory=Default",
                    "--proxy-server=http://127.0.0.1:\(port)", "--proxy-bypass-list=<-loopback>",
                    "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                    "--disable-extensions", "--no-experiments", "--no-first-run", "--no-default-browser-check", "--window-size=1280,800",
                    "--disable-sync", "--use-mock-keychain", "--hide-crash-restore-bubble", "--disable-crash-reporter",
                    "--disable-breakpad", "--restore-last-session", "about:blank"]
        try ForbiddenFlags.check(args)
        return args
    }
}

enum ForbiddenFlags {
    static func check(_ args: [String]) throws {
        let forbidden = ["--ignore-certificate-errors", "--allow-insecure-localhost", "--remote-debugging-port",
                         "--remote-debugging-address", "--remote-allow-origins", "--load-extension", "--disable-extensions-except",
                         "--disable-web-security", "--unsafely-treat-insecure-origin-as-secure", "--ssl-key-log-file", "--log-net-log"]
        guard !args.contains(where: { arg in forbidden.contains(where: { arg.hasPrefix($0) }) }) else { throw Refusal.policy }
    }
}

func cleanEnvironment(_ temp: String) throws -> [String] {
    let user = account()
    guard !user.home.isEmpty, !user.user.isEmpty else { throw Refusal.policy }
    return ["HOME=" + user.home, "USER=" + user.user, "LOGNAME=" + user.user, "PATH=/usr/bin:/bin:/usr/sbin:/sbin",
            "TMPDIR=" + temp, "MAC_CHROMIUM_TMPDIR=" + temp]
}

func ps(_ pid: Int32, _ fields: String) -> String? {
    guard pid > 0 else { return nil }
    let task = Process(), out = Pipe()
    task.executableURL = URL(fileURLWithPath: "/bin/ps")
    task.arguments = ["-ww", "-o", fields, "-p", String(pid)]
    task.environment = ["LC_ALL": "C", "TZ": "UTC"]
    task.standardOutput = out
    task.standardError = FileHandle.nullDevice
    do { try task.run() } catch { return nil }
    let data = try? out.fileHandleForReading.readToEnd()
    task.waitUntilExit()
    guard task.terminationStatus == 0, let data else { return nil }
    return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
}

public func processStart(_ pid: Int32) -> String? {
    guard let fields = ps(pid, "lstart=")?.split(whereSeparator: { $0.isWhitespace }), fields.count == 5 else { return nil }
    return fields.joined(separator: " ")
}

struct Identity: Codable, Equatable {
    let pid: Int32
    let lstart: String
    func stillPresent() throws -> Bool {
        guard pid > 0, !lstart.isEmpty else { throw Refusal.custody }
        if let row = ps(pid, "stat=,lstart=") {
            let words = row.split(whereSeparator: { $0.isWhitespace })
            guard words.count == 6 else { throw Refusal.process }
            return !words[0].hasPrefix("Z") && words.dropFirst().joined(separator: " ") == lstart
        }
        if kill(pid, 0) == -1 && errno == ESRCH { return false }
        throw Refusal.process
    }
}

public func processPath(_ pid: Int32) -> String? {
    var bytes = [CChar](repeating: 0, count: 4096)
    guard proc_pidpath(pid, &bytes, UInt32(bytes.count)) > 0 else { return nil }
    return bytes.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
}


func processArguments(_ pid: Int32) -> [String]? {
    var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
    var size = 0
    guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > 4, size <= 2_097_152 else { return nil }
    var bytes = [UInt8](repeating: 0, count: size)
    guard sysctl(&mib, 3, &bytes, &size, nil, 0) == 0, size > 4 else { return nil }
    let count = bytes.withUnsafeBytes { Int($0.loadUnaligned(as: Int32.self)) }
    guard (1...65536).contains(count), var i = bytes[4..<size].firstIndex(of: 0) else { return nil }
    while i < size && bytes[i] == 0 { i += 1 }
    var args: [String] = []
    for _ in 0..<count {
        guard i < size, let end = bytes[i..<size].firstIndex(of: 0) else { return nil }
        args.append(String(decoding: bytes[i..<end], as: UTF8.self))
        i = end + 1
    }
    return args
}
