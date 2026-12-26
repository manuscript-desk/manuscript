import Foundation
import Testing
@testable import Manuscript

@Test func popupTitlesUsePaperKeysAndFigureNames() {
    #expect(popupTitle(for: URL(string: "http://127.0.0.1:3000/api/bibliography/paper?key=Smith%202024")) == "Smith 2024")
    #expect(popupTitle(for: URL(string: "http://127.0.0.1:3000/figures/Figure%20one.pdf")) == "Figure one.pdf")
    #expect(popupTitle(for: URL(string: "http://127.0.0.1:3000/other")) == "Manuscript")
    #expect(popupTitle(for: nil) == "Manuscript")
}

@Test func ignoredNavigationErrorsCoverCancellationsAndDownloads() {
    #expect(isIgnoredNavigationError(NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled)))
    #expect(isIgnoredNavigationError(NSError(domain: "WebKitErrorDomain", code: 102)))
    #expect(!isIgnoredNavigationError(NSError(domain: NSURLErrorDomain, code: NSURLErrorCannotConnectToHost)))
}
