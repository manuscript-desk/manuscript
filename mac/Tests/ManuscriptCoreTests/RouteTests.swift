import Foundation
import Testing
@testable import ManuscriptCore

private let origin = URL(string: "http://127.0.0.1:3000")!

@Test(arguments: [
    ("http://127.0.0.1:3000/", NavigationKind.mainFrame, Route.inApp),
    ("http://127.0.0.1:3000/experiments?view=board#x", .mainFrame, .inApp),
    ("HTTP://127.0.0.1:3000/", .mainFrame, .inApp),
    ("about:blank", .mainFrame, .inApp),
    ("blob:http://127.0.0.1:3000/6f1c", .mainFrame, .inApp),
    ("http://127.0.0.1:3000/figures/fig.png", .newWindow, .newAppWindow),
    ("about:blank", .newWindow, .newAppWindow),
    ("blob:http://127.0.0.1:3000/6f1c", .newWindow, .newAppWindow),
    ("http://127.0.0.1:3000/", .subframe, .inApp),
    ("blob:http://127.0.0.1:3000/pdf-viewer", .subframe, .inApp),
    ("data:application/pdf;base64,JVBERi0=", .subframe, .inApp),
    ("about:blank", .subframe, .inApp),
    ("about:srcdoc", .subframe, .inApp),
    ("https://example.org/embed", .subframe, .inApp),
])
func ourPagesStayInTheApp(_ address: String, _ kind: NavigationKind, _ expected: Route) {
    #expect(route(URL(string: address)!, origin: origin, kind: kind) == expected)
}

@Test(arguments: [
    ("https://doi.org/10.1000/182", NavigationKind.mainFrame),
    ("http://127.0.0.1:3001/", .mainFrame),
    ("http://localhost:3000/", .mainFrame),
    ("https://127.0.0.1:3000/", .mainFrame),
    ("vscode://file/workspace/thesis/main.tex:12", .mainFrame),
    ("mailto:someone@example.org", .mainFrame),
    ("https://doi.org/10.1000/182", .newWindow),
    ("vscode://file/workspace/notes/papers/key.md", .newWindow),
    ("MAILTO:someone@example.org", .newWindow),
])
func webMailAndEditorLinksOpenInTheirOwnApp(_ address: String, _ kind: NavigationKind) {
    #expect(route(URL(string: address)!, origin: origin, kind: kind) == .external)
}

@Test(arguments: [
    ("file:///workspace/thesis/main.pdf", NavigationKind.mainFrame),
    ("file:///Applications/Calculator.app", .newWindow),
    ("smb://server/share", .mainFrame),
    ("x-apple.systempreferences:com.apple.preference.security", .mainFrame),
    ("ssh://host", .newWindow),
    ("about:preferences", .mainFrame),
    ("about:srcdoc", .mainFrame),
    ("data:text/html,<script>1</script>", .mainFrame),
    ("data:text/html,<script>1</script>", .newWindow),
    ("blob:https://evil.example/6f1c", .mainFrame),
    ("blob:http://127.0.0.1:3001/6f1c", .newWindow),
    ("blob:null/6f1c", .subframe),
    ("blob:https://evil.example/6f1c", .subframe),
    ("file:///etc/passwd", .subframe),
    ("vscode://file/workspace/thesis/main.tex:12", .subframe),
    ("mailto:someone@example.org", .subframe),
])
func everythingElseIsRefused(_ address: String, _ kind: NavigationKind) {
    #expect(route(URL(string: address)!, origin: origin, kind: kind) == .refused)
}

@Test func recoveryRestoresOnlyTheSameOriginRoute() {
    let origin = URL(string: "http://127.0.0.1:3000")!
    let section = URL(string: "http://127.0.0.1:3000/chapters/one?section=two#draft")!
    #expect(restoredURL(section, origin: origin) == section)
    #expect(restoredURL(URL(string: "http://127.0.0.1:3001/chapters/one"), origin: origin) == origin)
    #expect(restoredURL(URL(string: "https://127.0.0.1:3000/chapters/one"), origin: origin) == origin)
    #expect(restoredURL(nil, origin: origin) == origin)
}
