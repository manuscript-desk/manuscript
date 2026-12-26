import Darwin
import Foundation
import ManuscriptCore
import ManuscriptSignerCore

@MainActor
public final class AppRuntime {
    private let signer: SignerProcess
    private var launcher: LauncherProcess?
    private var notices: DispatchSourceRead?
    private var buffer = Data()
    private var stopping = false
    private var escalation: Task<Void, Never>?
    var signerPID: Int32 { signer.pid }
    public var pid: Int32 { launcher?.pid ?? -1 }

    public convenience init(config: ManuscriptConfig, logFD: Int32, log: @escaping (String) -> Void,
                            onLine: @escaping (EventStream.Line) -> Void, onGone: @escaping (Termination) -> Void) throws(SpawnError) {
        let profile = FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/Application Support/Manuscript/research-browser")
        try self.init(config: config, logFD: logFD, helper: Bundle.main.bundleURL.appending(path: "Contents/Helpers/ManuscriptSigner"),
                      profile: profile, log: log, onLine: onLine, onGone: onGone)
    }

    init(config: ManuscriptConfig, logFD: Int32, helper: URL, profile: URL, log: @escaping (String) -> Void,
         onLine: @escaping (EventStream.Line) -> Void, onGone: @escaping (Termination) -> Void) throws(SpawnError) {
        guard let approved = canonicalPath(profile.path) else { throw SpawnError(message: "Manuscript could not resolve the research profile.") }
        do { signer = try SignerProcess(helper: helper) }
        catch { throw SpawnError(message: "Manuscript could not verify or start its browser signer. Build the app again.") }
        do {
            launcher = try LauncherProcess(config: config, logFD: logFD, signerFD: signer.nodeFD, approvedProfile: approved, onLine: onLine) { how in
                self.escalation?.cancel()
                self.escalation = nil
                self.launcher = nil
                self.stopSigner { onGone(how) }
            }
        } catch {
            stopSigner {}
            throw error
        }
        do {
            try signer.configure(profile: approved,
                                 repo: config.appDir.deletingLastPathComponent().resolvingSymlinksInPath().path, server: pid)
        } catch {
            log("The browser signer could not be configured: \(error).")
            launcher?.terminate()
            throw SpawnError(message: "Manuscript could not configure its browser signer: \(error).", cleanupPending: true)
        }
        let read = signer.takeNoticeSource()
        let fd = Int32(read.handle)
        read.setEventHandler { MainActor.assumeIsolated { self.readNotices(fd, log) } }
        notices = read
        read.resume()
    }

    public func terminate() {
        guard !stopping, let launcher else { return }
        stopping = true
        launcher.closeInput()
        escalation = Task { [weak self, weak launcher] in
            guard (try? await Task.sleep(for: .seconds(3))) != nil, let self, let launcher else { return }
            if self.launcher === launcher { launcher.terminate() }
        }
    }

    private struct Notice: Decodable { let op: String }

    private func readNotices(_ fd: Int32, _ log: (String) -> Void) {
        var bytes = [UInt8](repeating: 0, count: 1024)
        let n = Darwin.read(fd, &bytes, bytes.count)
        if n < 0, [EINTR, EAGAIN].contains(errno) { return }
        guard n > 0, buffer.count + n <= 8192 else {
            let reason = n == 0 ? "channel closed" : (n < 0 ? String(cString: strerror(errno)) : "notice buffer exceeded 8192 bytes")
            log("browser signer notice error: \(reason)")
            notices?.cancel()
            terminate()
            return
        }
        buffer.append(contentsOf: bytes.prefix(n))
        while let i = buffer.firstIndex(of: 10) {
            let data = Data(buffer[..<i])
            buffer.removeSubrange(...i)
            let notice: Notice
            do { notice = try JSONDecoder().decode(Notice.self, from: data) }
            catch {
                log("browser signer notice could not be decoded: \(error)")
                notices?.cancel()
                terminate()
                return
            }
            guard ["hello", "chrome", "fault"].contains(notice.op) else {
                log("browser signer sent unknown notice: \(notice.op)")
                notices?.cancel()
                terminate()
                return
            }
            log("browser signer: \(notice.op)")
        }
    }

    private func stopSigner(_ done: @escaping () -> Void) {
        notices?.cancel()
        notices = nil
        signer.closeChannels()
        let pid = signer.pid
        Task {
            let start = ContinuousClock.now
            var sentTerm = false, sentKill = false
            while true {
                let reaped = waitpid(pid, nil, WNOHANG)
                if reaped < 0 && errno == EINTR { continue }
                if reaped == pid || (reaped < 0 && errno == ECHILD) { break }
                let elapsed = start.duration(to: .now)
                if !sentTerm, elapsed >= .seconds(16) { kill(pid, SIGTERM); sentTerm = true }
                if !sentKill, elapsed >= .seconds(18) { kill(pid, SIGKILL); sentKill = true }
                try? await Task.sleep(for: .milliseconds(40))
            }
            done()
        }
    }
}
