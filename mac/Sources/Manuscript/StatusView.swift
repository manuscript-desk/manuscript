import AppKit
import ManuscriptCore

extension NSColor {
    /// `--background` in src/app/globals.css, so the loading view meets the page without a flash.
    static let manuscriptBackground = NSColor(name: "manuscriptBackground") { appearance in
        appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
            ? NSColor(srgbRed: 0x0a / 255, green: 0x0a / 255, blue: 0x0a / 255, alpha: 1)
            : NSColor(srgbRed: 0xfc / 255, green: 0xfc / 255, blue: 0xfc / 255, alpha: 1)
    }
}

/// The native view the window shows while the server starts or after it fails.
@MainActor
final class StatusView: NSView {
    enum Content: Equatable {
        case loading(String)
        case failure(Failure, canRetry: Bool)
    }

    private let port: Int?
    var onRetry: () -> Void
    private let onShowLog: () -> Void
    private var content: Content?

    init(port: Int?, onRetry: @escaping () -> Void, onShowLog: @escaping () -> Void) {
        self.port = port
        self.onRetry = onRetry
        self.onShowLog = onShowLog
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError("StatusView is made in code") }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.manuscriptBackground.setFill()
        dirtyRect.fill()
    }

    func show(_ next: Content) {
        guard next != content else { return }
        content = next
        subviews.forEach { $0.removeFromSuperview() }
        let stack: NSStackView
        switch next {
        case .loading(let text):
            let spinner = NSProgressIndicator()
            spinner.style = .spinning
            spinner.controlSize = .regular
            spinner.startAnimation(nil)
            let label = NSTextField(labelWithString: text)
            label.font = .systemFont(ofSize: 15)
            label.textColor = .secondaryLabelColor
            let showLog = NSButton(title: "Show Log", target: self, action: #selector(showLog))
            showLog.isBordered = false
            showLog.controlSize = .small
            showLog.contentTintColor = .secondaryLabelColor
            var views: [NSView] = [spinner, label]
            if text.contains("Building") || text.contains("Updating") {
                let hint = NSTextField(labelWithString: "This may take a few minutes.")
                hint.textColor = .secondaryLabelColor
                views.append(hint)
            }
            views.append(showLog)
            stack = NSStackView(views: views)
            stack.spacing = 14
        case .failure(let failure, let canRetry):
            let title = NSTextField(labelWithString: failure.heading(port: port))
            title.font = .systemFont(ofSize: 20, weight: .semibold)
            let message = NSTextField(wrappingLabelWithString: failure.message)
            message.font = .systemFont(ofSize: 14)
            message.preferredMaxLayoutWidth = 560
            var views: [NSView] = [title, message]
            var logText: NSTextView?
            if !failure.log.isEmpty {
                let (scroll, text) = Self.logView(failure.log)
                views.append(scroll)
                logText = text
            }
            if !canRetry {
                let stopping = NSTextField(labelWithString: "Stopping server…")
                stopping.textColor = .secondaryLabelColor
                views.append(stopping)
            }
            let retry = NSButton(title: "Try Again", target: self, action: #selector(retry))
            retry.keyEquivalent = "\r"
            retry.isEnabled = canRetry
            let showLog = NSButton(title: "Show Log", target: self, action: #selector(showLog))
            var buttons = [showLog]
            if logText != nil { buttons.append(NSButton(title: "Copy Log", target: self, action: #selector(copyLog))) }
            buttons.append(retry)
            views.append(NSStackView(views: buttons))
            stack = NSStackView(views: views)
            stack.spacing = 16
            if let scroll = logText?.enclosingScrollView { scroll.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true }
            if let logText {
                DispatchQueue.main.async { [weak self, weak logText] in
                    self?.layoutSubtreeIfNeeded()
                    logText?.scrollToEndOfDocument(nil)
                }
            }
        }
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        // Stay below windowSizeStayPut (500) so Auto Layout never clamps or fights window resizing.
        let preferredWidth = stack.widthAnchor.constraint(equalToConstant: 640)
        preferredWidth.priority = .dragThatCannotResizeWindow
        NSLayoutConstraint.activate([
            preferredWidth,
            stack.widthAnchor.constraint(lessThanOrEqualToConstant: 640),
            stack.centerXAnchor.constraint(equalTo: centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor, constant: -64),
        ])
    }

    private static func logView(_ log: String) -> (NSView, NSTextView) {
        let scroll = NSTextView.scrollableTextView()
        let text = scroll.documentView as! NSTextView
        text.string = log
        text.isEditable = false
        text.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        text.textColor = .secondaryLabelColor
        text.drawsBackground = false
        text.textContainerInset = NSSize(width: 10, height: 8)
        scroll.drawsBackground = false
        scroll.borderType = .noBorder
        scroll.wantsLayer = true
        scroll.layer?.cornerRadius = 8
        scroll.layer?.borderWidth = 1
        scroll.layer?.borderColor = NSColor.separatorColor.cgColor
        scroll.layer?.masksToBounds = true
        scroll.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            scroll.widthAnchor.constraint(greaterThanOrEqualToConstant: 200),
            scroll.heightAnchor.constraint(equalToConstant: 220),
        ])
        return (scroll, text)
    }

    @objc private func retry() { onRetry() }
    @objc private func showLog() { onShowLog() }
    @objc private func copyLog() {
        guard case .failure(let failure, _) = content else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(failure.log, forType: .string)
    }
}
