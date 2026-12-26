import AppKit
import ManuscriptCore
import WebKit

final class AppWebView: WKWebView {
    private static let zoomSteps: [CGFloat] = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]
    private static let zoomKey = "pageZoom"
    var editorFocused = false
    var findBar: FindBar?

    func restoreZoom() {
        let saved = UserDefaults.standard.double(forKey: Self.zoomKey)
        if Self.zoomSteps.contains(saved) { pageZoom = saved }
    }
    private func setZoom(_ value: CGFloat) { pageZoom = value; UserDefaults.standard.set(Double(value), forKey: Self.zoomKey) }
    @objc func actualSize(_ sender: Any?) { setZoom(1) }
    @objc func zoomIn(_ sender: Any?) { setZoom(Self.zoomSteps.first { $0 > pageZoom + 0.001 } ?? pageZoom) }
    @objc func zoomOut(_ sender: Any?) { setZoom(Self.zoomSteps.last { $0 < pageZoom - 0.001 } ?? pageZoom) }
    @objc func forceReload(_ sender: Any?) { reloadFromOrigin() }
    @objc func printPage(_ sender: Any?) {
        let operation = printOperation(with: .shared)
        if let window {
            operation.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
        } else {
            operation.run()
        }
    }
    @objc func showFind(_ sender: Any?) { findBar?.show() }
    @objc func findNext(_ sender: Any?) { findBar?.search() }
    @objc func findPrevious(_ sender: Any?) { findBar?.search(backwards: true) }
    @objc func useSelectionForFind(_ sender: Any?) { findBar?.useSelection() }

    override func validateUserInterfaceItem(_ item: any NSValidatedUserInterfaceItem) -> Bool {
        switch item.action {
        case #selector(showFind(_:)): return !editorFocused
        case #selector(zoomIn(_:)): return pageZoom < 3
        case #selector(zoomOut(_:)): return pageZoom > 0.5
        case #selector(actualSize(_:)): return abs(pageZoom - 1) > 0.001
        case #selector(forceReload(_:)), #selector(printPage(_:)), #selector(findNext(_:)), #selector(findPrevious(_:)), #selector(useSelectionForFind(_:)): return true
        default: return super.validateUserInterfaceItem(item)
        }
    }
}

/// The main window, the windows that the page opens, and every rule for what a web view may load.
@MainActor
final class MainWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler {
    let window: NSWindow
    private let webView: AppWebView
    private let statusView: StatusView
    private let log: AppLog
    private var warmer: WKWebView?
    private var state = ServerState.stopped
    private var origin: URL?
    private var pageNavigation: WKNavigation?
    private var pageShown = false
    private var needsLoad = true
    private var popups: [NSWindow] = []
    private var themeBridge: ThemeBridge?
    private var retryTask: Task<Void, Never>?
    private var retryCount = 0
    private var lastURL: URL?
    private var observations: [ObjectIdentifier: [NSKeyValueObservation]] = [:]
    private var cascadePoint: NSPoint?
    private let onRetry: () -> Void

    init(log: AppLog, port: Int?, frameAutosaveName: NSWindow.FrameAutosaveName? = "Main", onRetry: @escaping () -> Void, onShowLog: @escaping () -> Void) {
        self.log = log
        self.onRetry = onRetry
        let configuration = WKWebViewConfiguration()
        configuration.preferences.isElementFullscreenEnabled = true
        webView = AppWebView(frame: .zero, configuration: configuration)
        statusView = StatusView(port: port, onRetry: onRetry, onShowLog: onShowLog)
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false)
        super.init()

        let themeBridge = ThemeBridge(log: log) { [weak self] frame in
            guard let origin = self?.origin else { return false }
            return frame.protocol == origin.scheme && frame.host == origin.host && frame.port == origin.port
        }
        themeBridge.install(in: configuration.userContentController)
        self.themeBridge = themeBridge
        configuration.userContentController.add(self, name: "manuscriptFocus")
        configuration.userContentController.addUserScript(WKUserScript(source: """
            (() => {
              const report = () => window.webkit.messageHandlers.manuscriptFocus.postMessage(!!document.activeElement?.closest('.cm-editor'));
              document.addEventListener('focusin', report, true);
              document.addEventListener('focusout', () => setTimeout(report, 0), true);
            })();
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))

        window.title = "Manuscript"
        window.minSize = NSSize(width: 900, height: 600)
        window.collectionBehavior.insert(.fullScreenPrimary)
        window.backgroundColor = .manuscriptBackground
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.center()
        if let frameAutosaveName { window.setFrameAutosaveName(frameAutosaveName) }

        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.isInspectable = true
        webView.underPageBackgroundColor = .manuscriptBackground
        webView.isHidden = true

        let content = FindContainer(webView: webView)
        for view in [webView as NSView, statusView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(view)
            NSLayoutConstraint.activate([
                view.leadingAnchor.constraint(equalTo: content.leadingAnchor),
                view.trailingAnchor.constraint(equalTo: content.trailingAnchor),
                view.topAnchor.constraint(equalTo: content.topAnchor),
                view.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            ])
        }
        window.contentView = content
        webView.findBar = FindBar(webView: webView, in: content)
        webView.restoreZoom()
        observe(webView, in: window)
        statusView.onRetry = { [weak self] in self?.retry() }

        // A throwaway page starts WebKit's processes while the server starts, without a blank entry in the page's history.
        let warmer = WKWebView(frame: .zero, configuration: configuration)
        warmer.loadHTMLString("", baseURL: nil)
        self.warmer = warmer
    }

    func show() {
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        if !webView.isHidden { window.makeFirstResponder(webView) }
    }

    func render(_ state: ServerState) {
        self.state = state
        switch state {
        case .stopped, .starting:
            showStatus(.loading("Starting Manuscript"))
        case .building(.noBuild):
            showStatus(.loading("Building Manuscript"))
        case .building(.inputsChanged):
            showStatus(.loading("Updating Manuscript to the new code"))
        case .ready(let url):
            origin = url
            if needsLoad {
                needsLoad = false
                pageShown = false
                retryCount = 0
                pageNavigation = webView.load(URLRequest(url: destination(for: url)))
            }
            if pageShown { showPage() } else { showStatus(.loading("Starting Manuscript")) }
        case .failing(let failure):
            stopPageLoad()
            showStatus(.failure(failure, canRetry: false))
        case .failed(let failure):
            stopPageLoad()
            showStatus(.failure(failure, canRetry: true))
        case .stopping, .restarting:
            stopPageLoad()
            showStatus(.loading("Stopping server…"))
        }
    }

    /// The port is the app's only while its own launcher serves it, so once the launcher fails or stops, no load of the page may go on or start again.
    private func stopPageLoad() {
        retryTask?.cancel()
        retryTask = nil
        warmer = nil
        needsLoad = true
        pageNavigation = nil
        webView.stopLoading()
    }

    private func showStatus(_ content: StatusView.Content) {
        statusView.show(content)
        statusView.isHidden = false
        if !webView.isHidden {
            webView.isHidden = true
            window.makeFirstResponder(nil)
        }
    }

    private func showPage() {
        webView.isHidden = false
        statusView.isHidden = true
        window.makeFirstResponder(webView)
    }

    // MARK: Window

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard sender === window else { return true }
        sender.orderOut(nil)
        return false
    }

    func windowWillClose(_ notification: Notification) {
        if let closed = notification.object as? NSWindow { observations.removeValue(forKey: ObjectIdentifier(closed)) }
        popups.removeAll { $0 === notification.object as? NSWindow }
    }

    // MARK: Navigation

    private func routeFor(_ url: URL, _ kind: NavigationKind) -> Route {
        route(url, origin: origin ?? URL(string: "about:blank")!, kind: kind)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload { return decisionHandler(.download) }
        guard let url = action.request.url else { return decisionHandler(.allow) }
        let kind: NavigationKind = action.targetFrame.map { $0.isMainFrame ? .mainFrame : .subframe } ?? .newWindow
        switch routeFor(url, kind) {
        case .inApp, .newAppWindow:
            decisionHandler(.allow)
        case .external:
            decisionHandler(.cancel)
            openExternal(url)
        case .refused:
            log.mark("refused \(kind) navigation to \(url.absoluteString.prefix(200))")
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(response.isForMainFrame && !response.canShowMIMEType ? .download : .allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if webView === self.webView, state.isServing {
            retryTask?.cancel()
            retryTask = nil
            retryCount = 0
            pageNavigation = nil
            pageShown = true
            warmer = nil
            log.mark("page finished \(webView.url?.absoluteString ?? "")")
            showPage()
        }
        updateTitle(webView)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        pageFailed(webView, navigation, error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        pageFailed(webView, navigation, error)
    }

    private func pageFailed(_ webView: WKWebView, _ navigation: WKNavigation!, _ error: Error) {
        guard webView === self.webView, state.isServing, let origin,
              !isIgnoredNavigationError(error) else { return }
        warmer = nil
        log.mark("page failed: \(error.localizedDescription)")
        retryTask?.cancel()
        pageNavigation = nil
        if retryCount >= 5 {
            showStatus(.failure(Failure(.badConfig, "The page could not be loaded: \(error.localizedDescription)", log: log.tail()), canRetry: true))
            return
        }
        retryCount += 1
        showStatus(.loading("Loading Manuscript"))
        let delay = min(1 << (retryCount - 1), 8)
        retryTask = Task { [weak self] in
            guard (try? await Task.sleep(for: .seconds(delay))) != nil, let self, self.state.isServing else { return }
            self.pageNavigation = self.webView.load(URLRequest(url: self.destination(for: origin)))
        }
    }

    private func retry() {
        if state.isServing, let origin {
            retryTask?.cancel()
            retryCount = 0
            needsLoad = false
            pageShown = false
            showStatus(.loading("Loading Manuscript"))
            pageNavigation = webView.load(URLRequest(url: destination(for: origin)))
        } else { onRetry() }
    }

    private func destination(for origin: URL) -> URL {
        restoredURL(lastURL, origin: origin)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "manuscriptFocus", message.frameInfo.isMainFrame,
              let webView = message.webView as? AppWebView, let focused = message.body as? Bool else { return }
        webView.editorFocused = focused
    }

    private func observe(_ view: AppWebView, in host: NSWindow) {
        let title = view.observe(\.title, options: [.new]) { [weak self, weak view] _, _ in
            MainActor.assumeIsolated { if let view { self?.updateTitle(view) } }
        }
        let url = view.observe(\.url, options: [.new]) { [weak self, weak view] _, _ in
            MainActor.assumeIsolated {
                guard let self, let view else { return }
                if view === self.webView, let current = view.url, let origin = self.origin,
                   current.scheme == origin.scheme, current.host == origin.host, current.port == origin.port { self.lastURL = current }
                self.updateTitle(view)
            }
        }
        observations[ObjectIdentifier(host)] = [title, url]
    }

    private func updateTitle(_ view: WKWebView) {
        guard let host = view.window else { return }
        let title = view.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        host.title = title.isEmpty ? popupTitle(for: view.url) : title
    }

    private func openExternal(_ url: URL) {
        guard !NSWorkspace.shared.open(url) else { return }
        let alert = NSAlert()
        alert.messageText = "Could not open link"
        alert.informativeText = "No application could open \(url.absoluteString)."
        alert.runModal()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        log.mark("web content process ended")
        guard webView === self.webView else {
            if state.isServing { webView.reload() }
            return
        }
        guard state.isServing, let origin else { return }
        if webView.url == nil { pageNavigation = webView.load(URLRequest(url: origin)) } else { webView.reload() }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
        closeBlankPopup(webView)
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
        closeBlankPopup(webView)
    }

    private func closeBlankPopup(_ view: WKWebView) {
        guard view !== webView, let popup = view.window, view.url == nil || view.url?.absoluteString == "about:blank" else { return }
        popup.close()
    }

    // MARK: Windows the page opens

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // WebKit gives `window.open()` and `window.open("")` an empty URL, not a nil one.
        let url = action.request.url.flatMap { $0.absoluteString.isEmpty ? nil : $0 } ?? URL(string: "about:blank")!
        switch routeFor(url, .newWindow) {
        case .newAppWindow, .inApp:
            break
        case .external:
            openExternal(url)
            return nil
        case .refused:
            log.mark("refused new window for \(url.absoluteString.prefix(200))")
            return nil
        }
        let popupView = AppWebView(frame: .zero, configuration: configuration)
        popupView.navigationDelegate = self
        popupView.uiDelegate = self
        popupView.allowsBackForwardNavigationGestures = true
        popupView.isInspectable = true
        popupView.underPageBackgroundColor = .manuscriptBackground
        popupView.restoreZoom()
        let popup = Self.makePopupWindow(for: url)
        let content = FindContainer(webView: popupView)
        popupView.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(popupView)
        NSLayoutConstraint.activate([
            popupView.leadingAnchor.constraint(equalTo: content.leadingAnchor), popupView.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            popupView.topAnchor.constraint(equalTo: content.topAnchor), popupView.bottomAnchor.constraint(equalTo: content.bottomAnchor),
        ])
        popup.contentView = content
        popupView.findBar = FindBar(webView: popupView, in: content)
        observe(popupView, in: popup)
        popup.delegate = self
        cascadePoint = popup.cascadeTopLeft(from: cascadePoint ?? NSPoint(x: window.frame.minX + 24, y: window.frame.maxY - 24))
        popup.makeKeyAndOrderFront(nil)
        popups.append(popup)
        return popupView
    }

    static func makePopupWindow(for url: URL) -> NSWindow {
        let popup = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1100, height: 800),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false)
        popup.title = popupTitle(for: url)
        popup.backgroundColor = .manuscriptBackground
        popup.minSize = NSSize(width: 480, height: 360)
        popup.collectionBehavior.insert(.fullScreenPrimary)
        popup.isReleasedWhenClosed = false
        return popup
    }

    func webViewDidClose(_ webView: WKWebView) {
        if let popup = webView.window, popup !== window { popup.close() }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        guard let host = webView.window else { return completionHandler(panel.runModal() == .OK ? panel.urls : nil) }
        panel.beginSheetModal(for: host) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    // MARK: Downloads

    // A save panel, not a file written straight into ~/Downloads: macOS asks the person before an app writes
    // there, and that prompt blocks WebKit's main thread, while a file the person picks in a panel needs no prompt.
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping @MainActor (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        panel.beginSheetModal(for: download.webView?.window ?? window) { completionHandler($0 == .OK ? panel.url : nil) }
    }

    func downloadDidFinish(_ download: WKDownload) {
        log.mark("download finished")
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        log.mark("download failed: \(error.localizedDescription)")
        guard !isIgnoredNavigationError(error) else { return }
        let alert = NSAlert()
        alert.messageText = "Download failed"
        alert.informativeText = error.localizedDescription
        alert.runModal()
    }
}

func popupTitle(for url: URL?) -> String {
    guard let url else { return "Manuscript" }
    if url.path == "/api/bibliography/paper",
       let key = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "key" })?.value,
       !key.isEmpty { return key }
    if url.path.hasPrefix("/figures/"), !url.lastPathComponent.isEmpty { return url.lastPathComponent.removingPercentEncoding ?? url.lastPathComponent }
    return "Manuscript"
}

func isIgnoredNavigationError(_ error: Error) -> Bool {
    let error = error as NSError
    if error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled { return true }
    if error.domain == "WebKitErrorDomain" && error.code == 102 { return true }
    return false
}
