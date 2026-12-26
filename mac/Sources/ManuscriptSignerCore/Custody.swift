import Darwin
import Foundation

func privateNode(_ fd: Descriptor, kind: mode_t, mode: mode_t) throws {
    var s = stat()
    guard fstat(fd.fd, &s) == 0, s.st_uid == getuid(), s.st_mode & S_IFMT == kind,
          s.st_mode & 0o7777 == mode, kind != S_IFREG || s.st_nlink == 1 else { throw Refusal.custody }
}

final class Custody {
    struct Record: Codable {
        let child: Identity
        var watcher: Identity?
    }
    let base: Descriptor
    let temp: Descriptor
    let lock: Descriptor
    let path: String
    private let profile: String

    private static func openBase(_ profile: String) throws -> Descriptor {
        let root = try Descriptor(open("/private/tmp", O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC))
        let user = try Self.directory(root, "ms-\(getuid())")
        let name = URL(fileURLWithPath: SignerConfiguration.base(profile)).lastPathComponent
        return try Self.directory(user, name)
    }

    static func prepareQuarantine(_ profile: String) throws {
        _ = try directory(openBase(profile), "q")
    }

    func checkDownload(_ folder: String, server: Int32) throws {
        let root = SignerConfiguration.base(profile) + "/q/"
        guard folder.utf8.starts(with: root.utf8), folder.utf8.count <= 1024,
              !folder.utf8.contains(where: { $0 < 32 }), canonical(folder)?.utf8.elementsEqual(folder.utf8) == true else { throw Refusal.policy }
        let parts = folder.utf8.dropFirst(root.utf8.count).split(separator: 47, omittingEmptySubsequences: false)
        guard parts.count == 2 else { throw Refusal.policy }
        let names = try parts.map { part in
            guard !part.isEmpty, !part.contains(0), !part.contains(47),
                  let name = String(bytes: part, encoding: .utf8), name != ".", name != ".." else { throw Refusal.policy }
            return name
        }
        func openDirectory(_ parent: Descriptor, _ name: String) throws -> Descriptor {
            let d = try Descriptor(openat(parent.fd, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC))
            try privateNode(d, kind: S_IFDIR, mode: 0o700)
            return d
        }
        let q = try openDirectory(base, "q"), attempt = try openDirectory(q, names[0])
        let downloads = try openDirectory(attempt, names[1])
        var opened = stat(), named = stat()
        guard try Self.read(attempt, ".manuscript-owner") == Data((String(server) + "\n").utf8),
              fstat(downloads.fd, &opened) == 0, lstat(folder, &named) == 0,
              opened.st_dev == named.st_dev, opened.st_ino == named.st_ino else { throw Refusal.policy }
    }

    init(profile: String) throws {
        self.profile = profile
        base = try Self.openBase(profile)
        lock = try Descriptor(openat(base.fd, ".lock", O_CREAT | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC | O_RDWR, 0o600))
        try privateNode(lock, kind: S_IFREG, mode: 0o600)
        guard flock(lock.fd, LOCK_EX | LOCK_NB) == 0 else { throw Refusal.custody }
        let marker = Data(profile.utf8)
        if let old = try Self.read(base, ".profile") {
            guard old == marker else { throw Refusal.custody }
        } else { try Self.replace(base, ".profile", marker) }
        temp = try Self.directory(base, "t")
        _ = try Self.directory(base, "q")
        path = SignerConfiguration.base(profile) + "/t"
        guard (path + "/com.google.Chrome.XXXXXX/SingletonSocket").utf8.count <= 103 else { throw Refusal.custody }
    }

    func reconcile(policy: ChromePolicy) throws {
        if let data = try Self.read(base, ".custody.json") {
            let record = try JSONDecoder().decode(Record.self, from: data)
            try stopOrphanedBrowser(record.child, policy: policy)
            if let watcher = record.watcher, try !waitGone(watcher) { throw Refusal.custody }
        }
        try empty()
        try forgetRecord()
    }

    private func stopOrphanedBrowser(_ id: Identity, policy: ChromePolicy) throws {
        guard try !waitGone(id) else { return }
        guard let image = try canonical(policy.executable()), getsid(id.pid) == id.pid, processPath(id.pid) == image,
              let args = processArguments(id.pid), args.contains("--user-data-dir=" + profile),
              args.contains("--remote-debugging-pipe") else { throw Refusal.custody }
        try policy.verifyRunning(id.pid)
        for sig in [SIGTERM, SIGKILL] {
            guard try id.stillPresent() else { return }
            kill(id.pid, sig)
            if try waitGone(id, seconds: 2) { return }
        }
        throw Refusal.custody
    }

    private func waitGone(_ identity: Identity, seconds: Int = 10) throws -> Bool {
        let until = ContinuousClock.now + .seconds(seconds)
        while try identity.stillPresent() {
            if ContinuousClock.now >= until { return false }
            usleep(50_000)
        }
        return true
    }

    func record(_ value: Record) throws { try Self.replace(base, ".custody.json", JSONEncoder().encode(value)) }
    func forgetRecord() throws {
        guard unlinkat(base.fd, ".custody.json", 0) == 0 || errno == ENOENT else { throw Refusal.custody }
    }
    private static func directory(_ parent: Descriptor, _ name: String) throws -> Descriptor {
        guard mkdirat(parent.fd, name, 0o700) == 0 || errno == EEXIST else { throw Refusal.custody }
        let dir = try Descriptor(openat(parent.fd, name, O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC))
        try privateNode(dir, kind: S_IFDIR, mode: 0o700)
        return dir
    }
    private static func read(_ parent: Descriptor, _ name: String) throws -> Data? {
        let fd = openat(parent.fd, name, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
        if fd < 0 && errno == ENOENT { return nil }
        let file = try Descriptor(fd)
        try privateNode(file, kind: S_IFREG, mode: 0o600)
        var data = Data()
        while let part = try file.readChunk(8192), !part.isEmpty {
            data.append(part)
            guard data.count <= 8192 else { throw Refusal.custody }
        }
        return data
    }
    private static func replace(_ parent: Descriptor, _ name: String, _ data: Data) throws {
        let scratch = "." + UUID().uuidString
        let file = try Descriptor(openat(parent.fd, scratch, O_WRONLY | O_NOFOLLOW | O_EXCL | O_CREAT | O_CLOEXEC, 0o600))
        defer { unlinkat(parent.fd, scratch, 0) }
        try file.writeAll(data)
        guard fsync(file.fd) == 0, renameat(parent.fd, scratch, parent.fd, name) == 0 else { throw Refusal.custody }
    }
    func checkTemp() throws {
        guard canonical(path) == path else { throw Refusal.custody }
        let actual = try Descriptor(open(path, O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC))
        try privateNode(actual, kind: S_IFDIR, mode: 0o700)
        var original = stat(), current = stat()
        guard fstat(temp.fd, &original) == 0, fstat(actual.fd, &current) == 0,
              original.st_dev == current.st_dev, original.st_ino == current.st_ino else { throw Refusal.custody }
    }
    func empty() throws { try checkTemp(); try Self.sweep(temp) }
    private static func sweep(_ dir: Descriptor) throws {
        let dup = openat(dir.fd, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard dup >= 0 else { throw Refusal.custody }
        guard let entries = fdopendir(dup) else { close(dup); throw Refusal.custody }
        var names: [String] = []
        while true {
            errno = 0
            guard let item = readdir(entries) else {
                let error = errno
                closedir(entries)
                guard error == 0 else { throw Refusal.custody }
                break
            }
            let name = withUnsafeBytes(of: &item.pointee.d_name) { String(validatingCString: $0.bindMemory(to: CChar.self).baseAddress!) }
            guard let name else { closedir(entries); throw Refusal.custody }
            if name != "." && name != ".." { names.append(name) }
        }
        for name in names {
            let child = openat(dir.fd, name, O_NOFOLLOW | O_DIRECTORY | O_CLOEXEC)
            if child >= 0 {
                try sweep(try Descriptor(child))
                guard unlinkat(dir.fd, name, AT_REMOVEDIR) == 0 else { throw Refusal.custody }
            } else {
                guard errno == ENOTDIR || errno == ELOOP, unlinkat(dir.fd, name, 0) == 0 else { throw Refusal.custody }
            }
        }
    }
}
