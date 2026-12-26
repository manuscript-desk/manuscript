import Testing
@testable import Manuscript

@Test func findStatusReflectsTheResult() {
    var status = FindBarStatus()
    let generation = status.clear()

    let noMatch = status.complete(query: "paper", matchFound: false, generation: generation)
    #expect(noMatch)
    #expect(status.text == "Not found")
    let match = status.complete(query: "paper", matchFound: true, generation: generation)
    #expect(match)
    #expect(status.text == "")
    let empty = status.complete(query: "", matchFound: false, generation: generation)
    #expect(empty)
    #expect(status.text == "")
}

@Test func findStatusIgnoresSupersededResults() {
    var status = FindBarStatus()
    let oldGeneration = status.clear()
    let currentGeneration = status.clear()

    let current = status.complete(query: "new", matchFound: false, generation: currentGeneration)
    #expect(current)
    #expect(status.text == "Not found")
    let old = status.complete(query: "old", matchFound: true, generation: oldGeneration)
    #expect(!old)
    #expect(status.text == "Not found")

    _ = status.clear()
    #expect(status.text == "")
    let cleared = status.complete(query: "new", matchFound: false, generation: currentGeneration)
    #expect(!cleared)
    #expect(status.text == "")
}
