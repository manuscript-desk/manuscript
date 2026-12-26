import Foundation

public enum NavigationKind: Sendable {
    case mainFrame
    case subframe
    /// `window.open` or a link with `target="_blank"`.
    case newWindow
}

public enum Route: Equatable, Sendable {
    case inApp
    case newAppWindow
    /// Open with the default app for the URL, and cancel it in the web view.
    case external
    /// Cancel it in the web view.
    case refused
}

private let externalSchemes: Set<String> = ["http", "https", "mailto", "vscode"]

public func route(_ url: URL, origin: URL, kind: NavigationKind) -> Route {
    let scheme = url.scheme?.lowercased() ?? ""
    let ours = switch scheme {
    case "about": url.absoluteString == "about:blank" || (kind == .subframe && url.absoluteString == "about:srcdoc")
    case "blob": URL(string: String(url.absoluteString.dropFirst("blob:".count))).map { sameOrigin($0, origin) } ?? false
    case "data": kind == .subframe
    default: sameOrigin(url, origin)
    }
    if ours { return kind == .newWindow ? .newAppWindow : .inApp }
    if kind == .subframe { return scheme == "http" || scheme == "https" ? .inApp : .refused }
    return externalSchemes.contains(scheme) ? .external : .refused
}

private func sameOrigin(_ url: URL, _ origin: URL) -> Bool {
    url.scheme?.lowercased() == origin.scheme && url.host?.lowercased() == origin.host && url.port == origin.port
}

public func restoredURL(_ lastURL: URL?, origin: URL) -> URL {
    guard let lastURL, sameOrigin(lastURL, origin) else { return origin }
    return lastURL
}
