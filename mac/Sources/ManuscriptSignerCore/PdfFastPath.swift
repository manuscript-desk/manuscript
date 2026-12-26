import Foundation
import PdfScan

enum PdfFastPath {
    static func scan(_ bytes: UnsafeRawBufferPointer, _ offset: inout Int) throws -> Range<Int> {
        let start = offset
        let length = ms_pdf_string(bytes.bindMemory(to: UInt8.self).baseAddress! + offset, bytes.count - offset)
        guard length > 0 else { throw Refusal.protocolError }
        offset += length
        return start..<(offset - 1)
    }
    static func reply(id: Int, session: String, arena: Data, range: Range<Int>) throws -> [Data] {
        let prefix = Data("{\"id\":\(id),\"sessionId\":\(JSONValue.quote(session)),\"result\":{\"data\":\"".utf8)
        let suffix = Data("\"}}\0".utf8)
        guard prefix.count + range.count + suffix.count - 1 <= MessageLimit.maximum else { throw Refusal.protocolError }
        return [prefix, arena[(arena.startIndex + range.lowerBound)..<(arena.startIndex + range.upperBound)], suffix]
    }
}

struct MessageArena {
    private var body = Data()
    mutating func feed(_ chunk: Data, limit: Int, consume: (Data) throws -> Void) throws {
        try chunk.withUnsafeBytes { bytes in
            var i = 0
            while i < bytes.count {
                let p = bytes.baseAddress! + i
                let end = memchr(p, 0, bytes.count - i)
                let n = end.map { p.distance(to: UnsafeRawPointer($0)) } ?? (bytes.count - i)
                guard body.count + n <= limit else { throw Refusal.protocolError }
                body.append(p.assumingMemoryBound(to: UInt8.self), count: n)
                if end != nil {
                    let frame = body
                    body = Data()
                    try consume(frame)
                }
                i += n + 1
            }
        }
    }
}

struct ProjectedMessages {
    private var parts: [Data] = []
    private var offset = 0
    var empty: Bool { parts.isEmpty }
    mutating func append(_ parts: [Data]) throws {
        guard self.parts.count + parts.count <= 4096 else { throw Refusal.io }
        self.parts += parts
    }
    mutating func fill(_ out: inout Outbox, generation: UInt64) throws {
        while !out.paused, let part = parts.first {
            let n = min(65536, part.count - offset)
            let start = part.startIndex + offset
            try out.append(Frame(kind: 2, generation: generation, body: part[start..<start + n]).encoded())
            offset += n
            if offset == part.count { parts.removeFirst(); offset = 0 }
        }
    }
}
