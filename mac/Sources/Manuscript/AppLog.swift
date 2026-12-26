import Darwin
import Foundation

/// `~/Library/Logs/Manuscript/server.log`, mode 0600, shared by the app and the launcher's output.
struct AppLog: Sendable {
    let url: URL
    let fd: Int32
    private let processStart: Date

    static func open() -> AppLog {
        let folder = logFolder(for: Bundle.main.bundleIdentifier)
        return open(in: FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/Logs/" + folder, directoryHint: .isDirectory))
    }

    static func logFolder(for identifier: String?) -> String {
        guard let identifier, identifier == "org.manuscript.app" else {
            let safe = (identifier ?? "unknown").unicodeScalars.map { CharacterSet.alphanumerics.contains($0) || $0 == "." || $0 == "-" ? String($0) : "_" }.joined()
            return "Manuscript-" + safe
        }
        return "Manuscript"
    }

    static func open(in folder: URL) -> AppLog {
        let url = folder.appending(path: "server.log")
        let previous = folder.appending(path: "server.previous.log")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        _ = url.withUnsafeFileSystemRepresentation { from in
            previous.withUnsafeFileSystemRepresentation { to in
                guard let from, let to else { return Int32(-1) }
                return rename(from, to)
            }
        }
        // A renamed file keeps its mode and open sets a mode only when it creates the file, so the logs of an older build would stay 0644.
        _ = chmod(previous.path, 0o600)
        var fd = Darwin.open(url.path, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0o600)
        if fd < 0 { fd = Darwin.open("/dev/null", O_WRONLY | O_CLOEXEC) } else { _ = fchmod(fd, 0o600) }
        return AppLog(url: url, fd: fd, processStart: Self.processStart())
    }

    func mark(_ what: String) {
        let now = Date()
        let elapsed = Int((now.timeIntervalSince(processStart) * 1000).rounded())
        let line = "[manuscript-app \(now.formatted(.iso8601.time(includingFractionalSeconds: true)))] +\(elapsed) ms \(what)\n"
        line.withCString { pointer in
            var remaining = strlen(pointer)
            var current = pointer
            while remaining > 0 {
                let count = write(fd, current, remaining)
                if count < 0 && errno == EINTR { continue }
                guard count > 0 else { break }
                remaining -= count
                current = current.advanced(by: count)
            }
        }
    }

    /// The last bytes of the log, from the start of a line.
    func tail(_ bytes: UInt64 = 6000) -> String {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return "" }
        defer { try? handle.close() }
        let end = (try? handle.seekToEnd()) ?? 0
        try? handle.seek(toOffset: end > bytes ? end - bytes : 0)
        let text = String(decoding: (try? handle.readToEnd()) ?? Data(), as: UTF8.self)
        return end > bytes ? String(text.drop { $0 != "\n" }.dropFirst()) : text
    }

    private static func processStart() -> Date {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        guard sysctl(&mib, 4, &info, &size, nil, 0) == 0 else { return Date() }
        let start = info.kp_proc.p_un.__p_starttime
        return Date(timeIntervalSince1970: Double(start.tv_sec) + Double(start.tv_usec) / 1_000_000)
    }
}
