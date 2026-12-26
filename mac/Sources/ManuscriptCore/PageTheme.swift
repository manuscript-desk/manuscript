/// The page's Light/Dark choice, which the app's window, loading view and panels follow.
/// `system` is a page with no saved choice, which follows macOS.
public enum PageTheme: String, Sendable {
    case light
    case dark
    case system

    /// A message from the page's theme script; anything but one of the three names is refused.
    public init?(message body: Any) {
        guard let name = body as? String, let theme = PageTheme(rawValue: name) else { return nil }
        self = theme
    }
}
