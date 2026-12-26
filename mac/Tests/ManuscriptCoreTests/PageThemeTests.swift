import Testing
@testable import ManuscriptCore

@Test func theThreeChoicesParse() {
    #expect(PageTheme(message: "light") == .light)
    #expect(PageTheme(message: "dark") == .dark)
    #expect(PageTheme(message: "system") == .system)
}

@Test(arguments: ["Dark", "", "purple", "dark "])
func otherNamesAreRefused(_ name: String) {
    #expect(PageTheme(message: name) == nil)
}

@Test func otherMessagesAreRefused() {
    #expect(PageTheme(message: 1) == nil)
    #expect(PageTheme(message: ["theme": "dark"]) == nil)
    #expect(PageTheme(message: true) == nil)
}
