import Foundation

enum JSONValue: Sendable {
    case object([Data: Self]), array([Self]), string(String), units([UInt16]), number(String), bool(Bool), null
    case base64(Range<Int>)

    static func obj(_ fields: [String: Self] = [:]) -> Self {
        .object(Dictionary(uniqueKeysWithValues: fields.map { (Data($0.key.utf8), $0.value) }))
    }
    static func integer(_ n: Int) -> Self { .number(String(n)) }
    subscript(_ key: String) -> Self? {
        guard case .object(let fields) = self else { return nil }
        return fields[Data(key.utf8)]
    }
    var string: String? { if case .string(let s) = self { s } else { nil } }
    var int: Int? { if case .number(let n) = self { Int(n) } else { nil } }
    var boolean: Bool? { if case .bool(let b) = self { b } else { nil } }
    var items: [Self]? { if case .array(let a) = self { a } else { nil } }
    var length: Int? {
        switch self { case .string(let s): s.utf16.count; case .units(let u): u.count; default: nil }
    }
    func keys(_ required: [String], _ optional: [String] = []) -> Bool {
        guard case .object(let o) = self else { return false }
        return required.allSatisfy { self[$0] != nil } && o.count == required.count + optional.filter { self[$0] != nil }.count
    }
    func encoded(order: [String]? = nil) throws -> String {
        switch self {
        case .null: return "null"
        case .bool(let b): return b ? "true" : "false"
        case .number(let n): return n
        case .string(let s): return Self.quote(s)
        case .units(let units):
            var s = "\"", i = 0
            while i < units.count {
                let start = i
                while i < units.count {
                    let u = units[i]
                    if (0xd800...0xdfff).contains(u) {
                        if u <= 0xdbff, i+1 < units.count, (0xdc00...0xdfff).contains(units[i+1]) { i += 2; continue }
                        break
                    }
                    i += 1
                }
                s += Self.quote(String(decoding: units[start..<i], as: UTF16.self)).dropFirst().dropLast()
                if i < units.count { s += String(format: "\\u%04x", units[i]); i += 1 }
            }
            return s + "\""
        case .array(let a): return "[" + (try a.map { try $0.encoded() }).joined(separator: ",") + "]"
        case .object(let o):
            let names = order ?? o.keys.map { String(decoding: $0, as: UTF8.self) }.sorted()
            guard keys(names) else { throw Refusal.policy }
            return "{" + (try names.map { Self.quote($0) + ":" + (try self[$0]!.encoded()) }).joined(separator: ",") + "}"
        case .base64: throw Refusal.policy
        }
    }
    static func quote(_ s: String) -> String {
        var out = "\""
        for scalar in s.unicodeScalars {
            switch scalar.value {
            case 34: out += "\\\""
            case 92: out += "\\\\"
            case 8: out += "\\b"
            case 9: out += "\\t"
            case 10: out += "\\n"
            case 12: out += "\\f"
            case 13: out += "\\r"
            case 0..<32: out += String(format: "\\u%04x", scalar.value)
            default: out.unicodeScalars.append(scalar)
            }
        }
        return out + "\""
    }
}

struct StrictJSON {
    private let bytes: UnsafeRawBufferPointer
    private var i = 0, nodes = 0
    private let pdf: Bool

    static func parse(_ data: Data, pdf: Bool = false) throws -> JSONValue {
        try data.withUnsafeBytes {
            var reader = Self(bytes: $0, pdf: pdf)
            let result = try reader.value(0, .root)
            reader.spaces()
            guard reader.i == $0.count else { throw Refusal.protocolError }
            return result
        }
    }
    private enum Position { case root, result, pdf, other }
    private var byte: UInt8 { i < bytes.count ? bytes[i] : 0 }
    private mutating func take(_ b: UInt8) -> Bool {
        guard i < bytes.count, bytes[i] == b else { return false }
        i += 1; return true
    }
    private mutating func spaces() { while byte == 32 || byte == 9 || byte == 10 || byte == 13 { i += 1 } }
    private mutating func value(_ depth: Int, _ position: Position) throws -> JSONValue {
        spaces(); nodes += 1
        guard depth <= 32, nodes <= 65536 else { throw Refusal.protocolError }
        if byte == 123 || byte == 91 { guard depth < 32 else { throw Refusal.protocolError } }
        if take(123) {
            var o: [Data: JSONValue] = [:]
            spaces()
            if !take(125) {
                repeat {
                    spaces()
                    guard take(34), case .string(let key) = try string() else { throw Refusal.protocolError }
                    let k = Data(key.utf8)
                    spaces()
                    guard k.count <= 1024, o[k] == nil, take(58) else { throw Refusal.protocolError }
                    let next: Position = position == .root && key == "result" ? .result : position == .result && key == "data" ? .pdf : .other
                    o[k] = try value(depth + 1, next)
                    spaces()
                } while take(44)
                guard take(125) else { throw Refusal.protocolError }
            }
            return .object(o)
        }
        if take(91) {
            var a: [JSONValue] = []
            spaces()
            if !take(93) {
                repeat { a.append(try value(depth + 1, .other)); spaces() } while take(44)
                guard take(93) else { throw Refusal.protocolError }
            }
            return .array(a)
        }
        if take(34) {
            if pdf, position == .pdf {
                let saved = i
                do { return .base64(try PdfFastPath.scan(bytes, &i)) }
                catch where bytes.count <= 1_048_576 { i = saved }
            }
            return try string()
        }
        for (literal, v): (String, JSONValue) in [("true", .bool(true)), ("false", .bool(false)), ("null", .null)] where byte == literal.utf8.first {
            for b in literal.utf8 { guard take(b) else { throw Refusal.protocolError } }
            return v
        }
        let start = i
        _ = take(45)
        if !take(48) {
            guard (49...57).contains(byte) else { throw Refusal.protocolError }
            while (48...57).contains(byte) { i += 1 }
        }
        if take(46) { try digits() }
        if take(101) || take(69) { if !take(43) { _ = take(45) }; try digits() }
        guard i - start <= 128 else { throw Refusal.protocolError }
        let n = String(decoding: bytes[start..<i], as: UTF8.self)
        guard Double(n)?.isFinite == true else { throw Refusal.protocolError }
        return .number(n)
    }
    private mutating func digits() throws {
        guard (48...57).contains(byte) else { throw Refusal.protocolError }
        while (48...57).contains(byte) { i += 1 }
    }
    static func hex(_ b: UInt8) throws -> UInt16 {
        switch b {
        case 48...57: UInt16(b - 48)
        case 65...70: UInt16(b - 55)
        case 97...102: UInt16(b - 87)
        default: throw Refusal.protocolError
        }
    }
    private mutating func string() throws -> JSONValue {
        let first = i
        var units: [UInt16] = []
        while true {
            let start = i
            while byte >= 32 && byte != 34 && byte != 92 { i += 1 }
            guard i - first <= 1_048_576, let part = String(bytes: bytes[start..<i], encoding: .utf8) else { throw Refusal.protocolError }
            if take(34) {
                if units.isEmpty { return .string(part) }
                units.append(contentsOf: part.utf16)
                let s = String(decoding: units, as: UTF16.self)
                return s.utf16.elementsEqual(units) ? .string(s) : .units(units)
            }
            guard take(92) else { throw Refusal.protocolError }
            units.append(contentsOf: part.utf16)
            let escape = byte; i += 1
            switch escape {
            case 34, 47, 92: units.append(UInt16(escape))
            case 98: units.append(8)
            case 102: units.append(12)
            case 110: units.append(10)
            case 114: units.append(13)
            case 116: units.append(9)
            case 117:
                var u: UInt16 = 0
                for _ in 0..<4 { u = try u << 4 | Self.hex(byte); i += 1 }
                units.append(u)
            default: throw Refusal.protocolError
            }
        }
    }
}
