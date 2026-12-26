import Foundation
import Testing
@testable import ManuscriptCore

private let good: [String: any Sendable] = ["appDir": "/workspace/thesis/manuscript", "node": "/opt/homebrew/bin/node", "path": "/opt/homebrew/bin:/usr/bin:/bin", "port": 3000]

@Test func aGoodConfigParses() throws {
    let config = try ManuscriptConfig.parse(good).get()
    #expect(config.origin == URL(string: "http://127.0.0.1:3000"))
    #expect(config.launcher.path == "/workspace/thesis/manuscript/mac/serve.ts")
    #expect(config.node.path == "/opt/homebrew/bin/node")
}

@Test(arguments: [
    ("appDir", "manuscript" as any Sendable),
    ("node", "node"),
    ("path", ""),
    ("port", 0),
    ("port", 70000),
    ("port", "3000"),
])
func aBadConfigIsRefused(_ key: String, _ value: any Sendable) {
    var values = good
    values[key] = value
    guard case .failure(let error) = ManuscriptConfig.parse(values) else { Issue.record("\(key) = \(value) parsed"); return }
    #expect(error.message.contains(key))
}

@Test func aMissingConfigIsRefused() {
    #expect((try? ManuscriptConfig.parse(nil).get()) == nil)
}

@Test func eventsDecodeAcrossChunks() {
    var stream = EventStream()
    #expect(stream.feed(Data(#"{"type":"building","reason":"inputs-ch"#.utf8)) == [])
    let lines = stream.feed(Data("anged\"}\n{\"type\":\"ready\",\"url\":\"http://127.0.0.1:3000\"}\n{\"type\":\"failed\",\"failure\":\"port-in-use\",\"message\":\"Port 3000 is in use.\",\"log\":\"\"}\nnot json\n".utf8))
    #expect(lines == [
        .event(.building(.inputsChanged)),
        .event(.ready(URL(string: "http://127.0.0.1:3000")!)),
        .event(.failed(Failure(.portInUse, "Port 3000 is in use."))),
        .unreadable("not json"),
    ])
}

@Test func anUnknownEventIsUnreadable() {
    var stream = EventStream()
    #expect(stream.feed(Data(#"{"type":"building","reason":"later"}"#.utf8 + [10])) == [.unreadable(#"{"type":"building","reason":"later"}"#)])
}
