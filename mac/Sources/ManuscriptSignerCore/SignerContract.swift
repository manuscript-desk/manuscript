import CryptoKit
import Foundation

enum SignerContract {
    static let digest = SHA256.hash(data: PackageResources.contract_json).map { String(format: "%02x", $0) }.joined()
    static let spec = try! StrictJSON.parse(Data(PackageResources.contract_json))
    static let methods = Set(spec["allowedMethods"]!.items!.map { $0.string! })
    static let worlds = spec["worlds"]!
    static let scripts = spec["scripts"]!
    static let browse = spec["browseRequest"]!
    static let prefix = "(" + scripts["browse"]!.string! + ")("
    static func matches(_ s: String, pattern: String) -> Bool {
        guard let r = s.range(of: pattern, options: .regularExpression) else { return false }
        return r == s.startIndex..<s.endIndex
    }
    static func ref(_ s: String) -> Bool {
        s.utf8.allSatisfy { $0 < 128 } && matches(s, pattern: browse["ref"]!.string!)
    }
    static func expression(_ s: String, world: String, awaitPromise: Bool) throws -> String {
        if world == worlds["printCheck"]!.string || world == worlds["pdfLink"]!.string {
            let key = world == worlds["printCheck"]!.string ? "printCheck" : "pdfLink"
            guard !awaitPromise, s.utf8.elementsEqual(scripts[key]!.string!.utf8) else { throw Refusal.policy }
            return key
        }
        guard world == worlds["browse"]!.string, s.utf16.count <= 65536,
              s.utf8.starts(with: prefix.utf8), s.utf8.last == 41 else { throw Refusal.policy }
        let inner = Data(s.utf8.dropFirst(prefix.utf8.count).dropLast())
        let request = try StrictJSON.parse(inner)
        guard let op = request["op"]?.string, let order = browse["operations"]?[op]?.items?.compactMap(\.string),
              request.keys(order) else { throw Refusal.policy }
        for key in order {
            let v = request[key]!
            switch key {
            case "op": break
            case "epoch", "text":
                let limits = browse[key]!.items!
                let n = key == "text" ? v.length : v.int
                guard let n, (limits[0].int!...limits[1].int!).contains(n) else { throw Refusal.policy }
                if key == "epoch", case .number(let raw) = v, raw != String(n) { throw Refusal.policy }
            case "signInHosts":
                let hosts = browse[key]!, lengths = hosts["length"]!.items!
                guard let a = v.items, a.count <= hosts["maxItems"]!.int!, a.allSatisfy({
                    guard let h = $0.string else { return false }
                    return (lengths[0].int!...lengths[1].int!).contains(h.utf8.count) && matches(h, pattern: hosts["pattern"]!.string!)
                }) else { throw Refusal.policy }
            case "ref": guard let r = v.string, ref(r) else { throw Refusal.policy }
            case "href":
                if case .null = v { break }
                guard let n = v.length, n <= browse["href"]!["maxLength"]!.int! else { throw Refusal.policy }
            case "submit": guard v.boolean != nil else { throw Refusal.policy }
            default: throw Refusal.policy
            }
        }
        guard try request.encoded(order: order).utf8.elementsEqual(inner) else { throw Refusal.policy }
        return op
    }
}

extension JSONValue {
    func boundedString(_ max: Int, min: Int = 0) throws -> String {
        guard let s = string, (min...max).contains(s.utf16.count) else { throw Refusal.policy }
        return s
    }
    func identifier() throws -> String {
        let s = try boundedString(512, min: 1)
        guard s.utf8.allSatisfy({ (33...126).contains($0) }) else { throw Refusal.policy }
        return s
    }
    func field(_ name: String) throws -> Self {
        guard let v = self[name] else { throw Refusal.policy }
        return v
    }
    func id(_ name: String) throws -> String { try field(name).identifier() }
    func integer(_ name: String, in range: ClosedRange<Int> = 1...Int(Int32.max)) throws -> Int {
        guard let n = self[name]?.int, range.contains(n) else { throw Refusal.policy }
        return n
    }
    func projected(schema: Self) throws -> Self {
        if case .object(let fields) = schema {
            guard case .object = self else { throw Refusal.policy }
            var out: [String: Self] = [:]
            for (key, type) in fields {
                let name = String(decoding: key, as: UTF8.self), optional = name.hasSuffix("?")
                let k = optional ? String(name.dropLast()) : name
                if let v = self[k] { out[k] = try v.projected(schema: type) }
                else if !optional { throw Refusal.policy }
            }
            return .obj(out)
        }
        switch schema.string {
        case "id": _ = try identifier()
        case "id256": _ = try identifier(); _ = try boundedString(256)
        case "url": _ = try boundedString(16384)
        case "string1024": _ = try boundedString(1024)
        case "string4096": _ = try boundedString(4096)
        case "load": guard string == "load" else { throw Refusal.policy }
        case "downloadState": guard ["inProgress","completed","canceled"].contains(string) else { throw Refusal.policy }
        case "uuid": guard let s = string, s.utf8.count == 36, UUID(uuidString: s) != nil else { throw Refusal.policy }
        case "nonnegative": guard case .number(let s) = self, let n = Double(s), n.isFinite, n >= 0 else { throw Refusal.policy }
        default: throw Refusal.policy
        }
        return self
    }
}
