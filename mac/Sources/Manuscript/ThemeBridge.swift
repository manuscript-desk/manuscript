import AppKit
import ManuscriptCore
import WebKit

/// Makes the app's appearance follow the page's Light/Dark switch, and keeps the choice for the next launch,
/// so that the window and the loading view already have the page's colours before the page loads.
@MainActor
final class ThemeBridge: NSObject, WKScriptMessageHandler {
    private static let handler = "manuscriptTheme"
    private static let savedKey = "pageTheme"
    // next-themes keeps the switch's choice in localStorage under "theme" and sets the class of <html> from it.
    // A page with no saved choice follows prefers-color-scheme, which WebKit takes from the app's appearance,
    // so that page reports "system" and the app follows macOS again instead of pinning the page.
    private static let script = """
        (() => {
          if (location.protocol !== "http:") return;
          let sent = null;
          const report = () => {
            let saved;
            try { saved = localStorage.getItem("theme"); } catch { return; }
            const theme = saved === "light" || saved === "dark" ? saved : "system";
            if (theme === sent) return;
            sent = theme;
            window.webkit.messageHandlers.\(handler).postMessage(theme);
          };
          report();
          window.addEventListener("storage", report);
          const observe = () => {
            if (document.documentElement) new MutationObserver(report).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
          };
          if (document.documentElement) observe();
          else document.addEventListener("DOMContentLoaded", () => { observe(); report(); }, { once: true });
        })();
        """

    private let log: AppLog
    private let isAppOrigin: (WKSecurityOrigin) -> Bool

    static func applySaved() {
        apply(UserDefaults.standard.string(forKey: savedKey).flatMap(PageTheme.init(rawValue:)) ?? .system)
    }

    private static func apply(_ theme: PageTheme) {
        NSApp.appearance = switch theme {
        case .light: NSAppearance(named: .aqua)
        case .dark: NSAppearance(named: .darkAqua)
        case .system: nil
        }
    }

    init(log: AppLog, isAppOrigin: @escaping (WKSecurityOrigin) -> Bool) {
        self.log = log
        self.isAppOrigin = isAppOrigin
    }

    /// The script runs in its own content world, so the page's scripts cannot see or call the handler.
    func install(in controller: WKUserContentController) {
        controller.addUserScript(WKUserScript(source: Self.script, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
        controller.add(self, contentWorld: .defaultClient, name: Self.handler)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, isAppOrigin(message.frameInfo.securityOrigin), let theme = PageTheme(message: message.body) else {
            log.mark("refused a theme message from \(message.frameInfo.securityOrigin.host)")
            return
        }
        log.mark("page theme \(theme.rawValue)")
        Self.apply(theme)
        UserDefaults.standard.set(theme.rawValue, forKey: Self.savedKey)
    }
}
