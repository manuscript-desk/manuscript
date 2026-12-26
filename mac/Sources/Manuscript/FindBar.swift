import AppKit
import WebKit

struct FindBarStatus {
    private(set) var generation = 0
    private(set) var text = ""

    mutating func clear() -> Int {
        generation += 1
        text = ""
        return generation
    }

    mutating func complete(query: String, matchFound: Bool, generation: Int) -> Bool {
        guard generation == self.generation else { return false }
        text = query.isEmpty || matchFound ? "" : "Not found"
        return true
    }
}

@MainActor
final class FindBar: NSObject, NSSearchFieldDelegate {
    private weak var webView: AppWebView?
    private let bar = NSVisualEffectView()
    private let field = NSSearchField()
    private let statusLabel = NSTextField(labelWithString: "")
    private var status = FindBarStatus()

    init(webView: AppWebView, in content: NSView) {
        self.webView = webView
        super.init()
        bar.material = .popover
        bar.blendingMode = .withinWindow
        bar.state = .active
        bar.wantsLayer = true
        bar.layer?.cornerRadius = 8
        bar.translatesAutoresizingMaskIntoConstraints = false
        field.placeholderString = "Find in page"
        field.delegate = self
        field.widthAnchor.constraint(equalToConstant: 220).isActive = true
        statusLabel.textColor = .secondaryLabelColor
        statusLabel.font = .monospacedDigitSystemFont(ofSize: NSFont.smallSystemFontSize, weight: .regular)
        statusLabel.isHidden = true
        let previous = NSButton(title: "↑", target: self, action: #selector(previous))
        let next = NSButton(title: "↓", target: self, action: #selector(next))
        let close = NSButton(title: "Done", target: self, action: #selector(hide))
        let stack = NSStackView(views: [field, statusLabel, previous, next, close])
        stack.spacing = 6
        stack.translatesAutoresizingMaskIntoConstraints = false
        bar.addSubview(stack)
        content.addSubview(bar)
        NSLayoutConstraint.activate([
            bar.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -16),
            bar.topAnchor.constraint(equalTo: content.topAnchor, constant: 12),
            stack.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 8),
            stack.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -8),
            stack.topAnchor.constraint(equalTo: bar.topAnchor, constant: 8),
            stack.bottomAnchor.constraint(equalTo: bar.bottomAnchor, constant: -8),
        ])
        bar.isHidden = true
    }

    func show() {
        bar.isHidden = false
        field.window?.makeFirstResponder(field)
        field.selectText(nil)
    }

    func search(backwards: Bool = false, explicit: Bool = true) {
        let generation = clearStatus()
        let query = field.stringValue
        guard !query.isEmpty, let webView else { return }
        let configuration = WKFindConfiguration()
        configuration.wraps = true
        configuration.backwards = backwards
        webView.find(query, configuration: configuration) { [weak self] result in
            guard let self, self.status.complete(query: query, matchFound: result.matchFound, generation: generation) else { return }
            self.updateStatusLabel()
            if !self.status.text.isEmpty {
                NSAccessibility.post(element: self.statusLabel, notification: .announcementRequested, userInfo: [
                    .announcement: self.status.text,
                    .priority: NSAccessibilityPriorityLevel.low.rawValue,
                ])
                if explicit { NSSound.beep() }
            }
        }
    }

    func useSelection() {
        webView?.evaluateJavaScript("window.getSelection().toString()") { [weak self] value, _ in
            guard let self, let text = value as? String, !text.isEmpty else { return }
            self.field.stringValue = text
            self.clearStatus()
            NSPasteboard(name: .find).clearContents()
            NSPasteboard(name: .find).setString(text, forType: .string)
        }
    }

    @discardableResult
    private func clearStatus() -> Int {
        let generation = status.clear()
        updateStatusLabel()
        return generation
    }

    private func updateStatusLabel() {
        statusLabel.stringValue = status.text
        statusLabel.isHidden = status.text.isEmpty
    }

    func controlTextDidChange(_ notification: Notification) { search(explicit: false) }
    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        if commandSelector == #selector(NSResponder.cancelOperation(_:)) { hide(); return true }
        if commandSelector == #selector(NSResponder.insertNewline(_:)) { search(); return true }
        return false
    }
    @objc private func previous() { search(backwards: true) }
    @objc private func next() { search() }
    @objc private func hide() {
        clearStatus()
        bar.isHidden = true
        webView?.window?.makeFirstResponder(webView)
    }
}

@MainActor
final class FindContainer: NSView {
    private weak var webView: AppWebView?

    init(webView: AppWebView) {
        self.webView = webView
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError("FindContainer is made in code") }

    @objc func showFind(_ sender: Any?) { webView?.showFind(sender) }
    @objc func findNext(_ sender: Any?) { webView?.findNext(sender) }
    @objc func findPrevious(_ sender: Any?) { webView?.findPrevious(sender) }
    @objc func useSelectionForFind(_ sender: Any?) { webView?.useSelectionForFind(sender) }
}
