import Foundation

/// The `ManuscriptConfig` dictionary that `npm run mac` writes into Info.plist.
public struct ManuscriptConfig: Equatable, Sendable {
    public let appDir: URL
    public let node: URL
    public let path: String
    public let port: Int

    public var origin: URL { URL(string: "http://127.0.0.1:\(port)")! }
    public var launcher: URL { appDir.appending(path: "mac/serve.ts") }

    public static func parse(_ value: Any?) -> Result<ManuscriptConfig, ConfigError> {
        guard let values = value as? [String: Any] else {
            return .failure(ConfigError("Info.plist has no ManuscriptConfig. Run npm run mac in the manuscript folder again."))
        }
        guard let appDir = values["appDir"] as? String, appDir.hasPrefix("/") else {
            return .failure(ConfigError("ManuscriptConfig.appDir must be the absolute path of the manuscript folder."))
        }
        guard let node = values["node"] as? String, node.hasPrefix("/") else {
            return .failure(ConfigError("ManuscriptConfig.node must be the absolute path of node."))
        }
        guard let path = values["path"] as? String, !path.isEmpty else {
            return .failure(ConfigError("ManuscriptConfig.path must be the PATH for the server."))
        }
        guard let port = values["port"] as? Int, (1...65535).contains(port) else {
            return .failure(ConfigError("ManuscriptConfig.port must be a port number."))
        }
        return .success(ManuscriptConfig(
            appDir: URL(filePath: appDir, directoryHint: .isDirectory),
            node: URL(filePath: node),
            path: path,
            port: port))
    }
}

public struct ConfigError: Error, Equatable, Sendable {
    public let message: String
    public init(_ message: String) { self.message = message }
}
