import Foundation
import Testing
@testable import ManuscriptCore

private let url = URL(string: "http://127.0.0.1:3000")!
private let portInUse = Failure(.portInUse, "Port 3000 on 127.0.0.1 is in use.")

private func run(_ inputs: [ServerInput], from state: ServerState = .stopped) -> (ServerState, [ServerEffect]) {
    var state = state
    var effects: [ServerEffect] = []
    for input in inputs {
        let (next, effect) = reduce(state, input)
        state = next
        if let effect { effects.append(effect) }
    }
    return (state, effects)
}

@Test func aLaunchThatBuildsBecomesReady() {
    #expect(run([.start]) == (.starting, [.spawn]))
    #expect(run([.start, .event(.building(.inputsChanged))]).0 == .building(.inputsChanged))
    #expect(run([.start, .event(.building(.noBuild)), .event(.ready(url))]) == (.ready(url), [.spawn]))
    #expect(run([.start, .event(.ready(url))]).0 == .ready(url))
}

@Test func anExitWhileReadyIsACrash() {
    let (state, _) = run([.start, .event(.ready(url)), .exited(.signal(9))])
    #expect(state == .failed(Failure(.serverCrashed, "Manuscript's server stopped (signal 9).")))
}

@Test func anExitBeforeReadyIsACrash() {
    let (state, _) = run([.start, .event(.building(.noBuild)), .exited(.exit(1))])
    guard case .failed(let failure) = state else { Issue.record("not failed: \(state)"); return }
    #expect(failure.kind == .serverCrashed)
}

@Test func aReportedFailureWaitsForTheExitBeforeTryAgain() {
    let (failing, _) = run([.start, .event(.failed(portInUse))])
    #expect(failing == .failing(portInUse))
    #expect(reduce(failing, .start) == (.failing(portInUse), nil))
    let (failed, _) = run([.exited(.exit(0))], from: failing)
    #expect(failed == .failed(portInUse))
    #expect(reduce(failed, .start) == (.starting, .spawn))
}

@Test func aSpawnThatFailsIsABadConfig() {
    let (state, _) = run([.start, .spawnFailed("no node")])
    #expect(state == .failed(Failure(.badConfig, "no node")))
}

@Test func quitStopsTheServerAndFinishesOnlyWhenItIsGone() {
    for running in [ServerState.starting, .building(.noBuild), .ready(url), .failing(portInUse)] {
        #expect(reduce(running, .quit) == (.stopping, .terminate))
    }
    #expect(reduce(.stopping, .event(.ready(url))) == (.stopping, nil))
    #expect(reduce(.stopping, .quit) == (.stopping, nil))
    #expect(reduce(.stopping, .exited(.signal(15))) == (.stopped, .finishQuit))
}

@Test func quitWithNoServerFinishesAtOnce() {
    #expect(reduce(.failed(portInUse), .quit) == (.stopped, .finishQuit))
    #expect(reduce(.stopped, .quit) == (.stopped, .finishQuit))
}

@Test func abandoningALauncherThatStartsEndsItAndThenAllowsTryAgain() {
    let tooSlow = Failure(.tooSlow, "too slow", log: "the end of the log")
    for running in [ServerState.starting, .building(.noBuild), .building(.inputsChanged)] {
        #expect(reduce(running, .abandon(tooSlow)) == (.failing(tooSlow), .terminate))
    }
    let (state, effects) = run([.start, .abandon(tooSlow), .exited(.signal(15))])
    #expect(state == .failed(tooSlow))
    #expect(effects == [.spawn, .terminate])
    #expect(reduce(state, .start) == (.starting, .spawn))
}

@Test func abandonIsIgnoredOnceTheServerIsReadyOrGone() {
    let tooSlow = Failure(.tooSlow, "too slow")
    for settled in [ServerState.stopped, .ready(url), .failing(portInUse), .failed(portInUse), .stopping] {
        #expect(reduce(settled, .abandon(tooSlow)) == (settled, nil))
    }
}

@Test func onlyStartingAndBuildingHaveAStartupLimit() {
    #expect(ServerState.starting.startupLimit?.duration == .seconds(120))
    #expect(ServerState.building(.noBuild).startupLimit?.duration == .seconds(600))
    #expect(ServerState.building(.inputsChanged).startupLimit?.duration == .seconds(600))
    for other in [ServerState.stopped, .ready(url), .failing(portInUse), .failed(portInUse), .stopping] {
        #expect(other.startupLimit == nil)
    }
}

@Test func aReadyEventCountsOnlyForTheAppsOwnOrigin() {
    #expect(launcherInput(.ready(url), origin: url) == .event(.ready(url)))
    #expect(launcherInput(.building(.noBuild), origin: url) == .event(.building(.noBuild)))
    for other in ["http://127.0.0.1:3001", "http://localhost:3000", "http://127.0.0.1:3000/elsewhere", "https://127.0.0.1:3000"] {
        guard case .abandon(let failure) = launcherInput(.ready(URL(string: other)!), origin: url) else { Issue.record("\(other) was accepted"); continue }
        #expect(failure.kind == .badConfig)
        #expect(failure.message.contains(other))
    }
}

@Test func startIsIgnoredWhileAServerRuns() {
    for running in [ServerState.starting, .building(.noBuild), .ready(url), .stopping] {
        #expect(reduce(running, .start) == (running, nil))
    }
}

@Test func onlyReadyIsServing() {
    #expect(ServerState.ready(url).isServing == true)
    for other in [ServerState.stopped, .starting, .building(.noBuild), .building(.inputsChanged), .failing(portInUse), .failed(portInUse), .stopping] {
        #expect(other.isServing == false)
    }
}

@Test func startupLimitActionArmsCancelsAndKeepsOnTransitions() {
    #expect(startupLimitAction(from: .stopped, to: .starting) == .arm(ServerState.starting.startupLimit!))
    #expect(startupLimitAction(from: .starting, to: .starting) == .keep)
    #expect(startupLimitAction(from: .starting, to: .building(.noBuild)) == .arm(ServerState.building(.noBuild).startupLimit!))
    #expect(startupLimitAction(from: .building(.noBuild), to: .building(.noBuild)) == .keep)
    for settled in [ServerState.ready(url), .failing(portInUse), .failed(portInUse), .stopping, .stopped] {
        #expect(startupLimitAction(from: .starting, to: settled) == .cancel)
    }
}

@Test func crashesRetainLogAndUseAccurateHeadings() {
    for running in [ServerState.starting, .building(.noBuild), .ready(url)] {
        let (state, effect) = reduce(running, .exited(.signal(9), log: "server output"))
        guard case .failed(let failure) = state else { Issue.record("expected failure"); continue }
        #expect(effect == nil)
        #expect(failure.log == "server output")
        #expect(failure.heading(port: 3000) == "Manuscript's server stopped")
    }
    #expect(Failure(.portInUse, "busy").heading(port: 3000) == "Port 3000 is already in use")
    #expect(Failure(.buildFailed, "failed").heading(port: 3000) == "Manuscript could not build")
    #expect(Failure(.badConfig, "failed").heading(port: 3000) == "Manuscript could not start")
}

@Test func restartWaitsForTheOldLauncherAndCanBeCancelledByQuit() {
    for running in [ServerState.starting, .building(.noBuild), .ready(url), .failing(portInUse)] {
        #expect(reduce(running, .restart) == (.restarting, .terminate))
    }
    #expect(reduce(.restarting, .exited(.exit(0), log: "old")) == (.starting, .spawn))
    #expect(reduce(.restarting, .quit) == (.stopping, nil))
    #expect(reduce(.failed(portInUse), .restart) == (.starting, .spawn))
}

@Test func failedSetupWaitsForCleanupBeforeRetrying() {
    let failure = Failure(.badConfig, "signer configuration failed")
    let (waiting, effect) = reduce(.starting, .spawnFailed(failure.message, cleanupPending: true))
    #expect(waiting == .failing(failure))
    #expect(effect == nil)
    #expect(reduce(waiting, .start) == (waiting, nil))
    #expect(reduce(waiting, .exited(.signal(15))) == (.failed(failure), nil))
}
