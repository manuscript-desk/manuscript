import Foundation

public enum BuildReason: String, Decodable, Sendable {
    case noBuild = "no-build"
    case inputsChanged = "inputs-changed"
}

public enum FailureKind: String, Decodable, Sendable {
    case portInUse = "port-in-use"
    case buildFailed = "build-failed"
    case serverCrashed = "server-crashed"
    case badConfig = "bad-config"
    /// The app's own limit on start-up passed; the launcher never sends it.
    case tooSlow = "too-slow"
}

public struct Failure: Equatable, Sendable {
    public let kind: FailureKind
    public let message: String
    public let log: String

    public func heading(port: Int?) -> String {
        switch kind {
        case .serverCrashed: "Manuscript's server stopped"
        case .portInUse: port.map { "Port \($0) is already in use" } ?? "Port is already in use"
        case .buildFailed: "Manuscript could not build"
        case .badConfig, .tooSlow: "Manuscript could not start"
        }
    }

    public init(_ kind: FailureKind, _ message: String, log: String = "") {
        self.kind = kind
        self.message = message
        self.log = log
    }
}

/// One line on the launcher's file descriptor 3, as `mac/serve.ts` writes it.
public enum LauncherEvent: Equatable, Sendable, Decodable {
    case building(BuildReason)
    case ready(URL)
    case failed(Failure)

    private enum Key: String, CodingKey { case type, reason, url, failure, message, log }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Key.self)
        switch try values.decode(String.self, forKey: .type) {
        case "building":
            self = .building(try values.decode(BuildReason.self, forKey: .reason))
        case "ready":
            self = .ready(try values.decode(URL.self, forKey: .url))
        case "failed":
            self = .failed(Failure(
                try values.decode(FailureKind.self, forKey: .failure),
                try values.decode(String.self, forKey: .message),
                log: try values.decode(String.self, forKey: .log)))
        case let other:
            throw DecodingError.dataCorruptedError(forKey: .type, in: values, debugDescription: "unknown event type \(other)")
        }
    }
}

/// Splits the bytes from the launcher into lines and decodes each one.
public struct EventStream: Sendable {
    public enum Line: Equatable, Sendable {
        case event(LauncherEvent)
        case unreadable(String)
    }

    private var pending = Data()

    public init() {}

    public mutating func feed(_ data: Data) -> [Line] {
        pending.append(data)
        var lines: [Line] = []
        while let end = pending.firstIndex(of: UInt8(ascii: "\n")) {
            let line = pending[pending.startIndex..<end]
            pending = Data(pending[pending.index(after: end)...])
            if line.isEmpty { continue }
            if let event = try? JSONDecoder().decode(LauncherEvent.self, from: line) {
                lines.append(.event(event))
            } else {
                lines.append(.unreadable(String(decoding: line, as: UTF8.self)))
            }
        }
        return lines
    }
}
