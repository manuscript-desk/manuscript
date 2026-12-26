import Darwin
import Foundation

enum Refusal: Error { case old, protocolError, custody, policy, process, state, io }

struct Frame {
    let kind: UInt8
    let generation: UInt64
    let body: Data

    static let preamble = Data([77, 83, 66, 82, 2])
    func encoded() -> Data {
        var data = Data([kind, 2, 0, 0])
        withUnsafeBytes(of: generation.bigEndian) { data.append(contentsOf: $0) }
        withUnsafeBytes(of: UInt32(body.count).bigEndian) { data.append(contentsOf: $0) }
        data.append(body)
        return data
    }
}

struct Frames {
    private var bytes = Data()
    private var opened = false

    mutating func feed(_ chunk: Data) throws -> [Frame] {
        var frames: [Frame] = []
        bytes.append(chunk)
        if !opened {
            guard bytes.count >= 5 else { return [] }
            guard bytes.prefix(4) == Frame.preamble.prefix(4) else { throw Refusal.protocolError }
            guard bytes.prefix(5) == Frame.preamble else { throw Refusal.old }
            bytes.removeFirst(5)
            opened = true
        }
        while bytes.count >= 16 {
            let (kind, gen, size) = try bytes.withUnsafeBytes { b -> (UInt8, UInt64, Int) in
                let size = Int(UInt32(bigEndian: b.loadUnaligned(fromByteOffset: 12, as: UInt32.self)))
                guard b[1] == 2 else { throw Refusal.old }
                guard b[2] == 0, b[3] == 0,
                      (1...(b[0] == 1 ? 8192 : 65536)).contains(size), [1, 2].contains(b[0]) else { throw Refusal.protocolError }
                return (b[0], UInt64(bigEndian: b.loadUnaligned(fromByteOffset: 4, as: UInt64.self)), size)
            }
            guard bytes.count >= 16 + size else { break }
            let body = Data(bytes.dropFirst(16).prefix(size))
            bytes.removeFirst(16 + size)
            frames.append(Frame(kind: kind, generation: gen, body: body))
        }
        return frames
    }
}

enum MessageLimit { static let maximum = 145 * 1_048_576 }

func waitChild(_ pid: Int32, _ status: UnsafeMutablePointer<Int32>?, _ options: Int32) -> Int32 {
    var result: Int32
    repeat { result = waitpid(pid, status, options) } while result < 0 && errno == EINTR
    return result
}

final class Descriptor {
    let fd: Int32
    init(_ fd: Int32) throws {
        guard fd >= 0 else { throw Refusal.io }
        self.fd = fd
    }
    deinit { Darwin.close(fd) }

    func nonblocking() throws {
        let flags = fcntl(fd, F_GETFL)
        guard flags >= 0, fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0 else { throw Refusal.io }
    }
    func readChunk(_ limit: Int = 65536) throws -> Data? {
        var data = Data(count: limit)
        var n: Int
        repeat { n = data.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) } } while n < 0 && errno == EINTR
        if n < 0 && [EAGAIN, EWOULDBLOCK].contains(errno) { return nil }
        guard n >= 0 else { throw Refusal.io }
        data.count = n
        return data
    }
    func writeAll(_ data: Data) throws {
        let deadline = ContinuousClock.now + .seconds(2)
        try data.withUnsafeBytes { b in
            var offset = 0
            while offset < b.count {
                let n = Darwin.write(fd, b.baseAddress! + offset, b.count - offset)
                if n < 0 && errno == EINTR { continue }
                if n < 0 && [EAGAIN, EWOULDBLOCK].contains(errno) {
                    guard ContinuousClock.now < deadline else { throw Refusal.io }
                    var item = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
                    let ready = poll(&item, 1, 50)
                    guard ready >= 0 || errno == EINTR else { throw Refusal.io }
                    continue
                }
                guard n > 0 else { throw Refusal.io }
                offset += n
            }
        }
    }
}

func pair(socket: Bool = false) throws -> (Descriptor, Descriptor) {
    var fds: [Int32] = [-1, -1]
    guard (socket ? socketpair(AF_UNIX, SOCK_STREAM, 0, &fds) : pipe(&fds)) == 0 else { throw Refusal.io }
    func raised(_ fd: Int32) throws -> Descriptor {
        defer { close(fd) }
        return try Descriptor(fcntl(fd, F_DUPFD_CLOEXEC, 10))
    }
    let first: Descriptor
    do { first = try raised(fds[0]) } catch { close(fds[1]); throw error }
    return try (first, raised(fds[1]))
}

struct Outbox {
    private var bytes = Data()
    private var start = 0
    private(set) var paused = false
    private var pending: Int { bytes.count - start }
    var empty: Bool { pending == 0 }
    mutating func append(_ data: Data) throws {
        guard pending + data.count <= 1_048_576 else { throw Refusal.io }
        if start >= 65536 {
            bytes = bytes.subdata(in: start..<bytes.count)
            start = 0
        }
        bytes.append(data)
        if pending >= 262144 { paused = true }
    }
    mutating func drain(_ fd: Int32) throws {
        guard !empty else { return }
        let n = bytes.withUnsafeBytes { write(fd, $0.baseAddress! + start, $0.count - start) }
        if n < 0 && [EAGAIN, EINTR].contains(errno) { return }
        guard n > 0 else { throw Refusal.io }
        start += n
        if pending <= 65536 { paused = false }
        if empty { bytes.removeAll(keepingCapacity: true); start = 0 }
    }
}
