import Foundation

public enum Termination: Equatable, Sendable {
    case exit(Int32)
    case signal(Int32)
}

public enum ServerState: Equatable, Sendable {
    case stopped
    case starting
    case building(BuildReason)
    case ready(URL)
    /// The launcher reported a failure and is ending; Try Again waits for it to go.
    case failing(Failure)
    case failed(Failure)
    case stopping
    case restarting
}

public enum ServerInput: Equatable, Sendable {
    /// The app launched, or the person chose Try Again.
    case start
    case event(LauncherEvent)
    case spawnFailed(String, cleanupPending: Bool = false)
    /// The app gives up on a launcher that still runs: it took too long to start, or it reported another origin.
    case abandon(Failure)
    /// The launcher and every process in its group are gone.
    case exited(Termination, log: String = "")
    case restart
    case quit
}

public enum ServerEffect: Equatable, Sendable {
    case spawn
    case terminate
    case finishQuit
}

public func reduce(_ state: ServerState, _ input: ServerInput) -> (ServerState, ServerEffect?) {
    switch (state, input) {
    case (.stopped, .start), (.failed, .start):
        return (.starting, .spawn)

    case (.starting, .event(.building(let reason))):
        return (.building(reason), nil)
    case (.starting, .event(.ready(let url))), (.building, .event(.ready(let url))):
        return (.ready(url), nil)
    case (.starting, .event(.failed(let failure))), (.building, .event(.failed(let failure))), (.ready, .event(.failed(let failure))):
        return (.failing(failure), nil)

    case (.starting, .spawnFailed(let message, let cleanupPending)):
        let failure = Failure(.badConfig, message)
        return (cleanupPending ? .failing(failure) : .failed(failure), nil)
    case (.starting, .abandon(let failure)), (.building, .abandon(let failure)):
        return (.failing(failure), .terminate)

    case (.starting, .exited(let how, let log)), (.building, .exited(let how, let log)):
        return (.failed(Failure(.serverCrashed, "Manuscript's server stopped before it was ready (\(describe(how))).", log: log)), nil)
    case (.ready, .exited(let how, let log)):
        return (.failed(Failure(.serverCrashed, "Manuscript's server stopped (\(describe(how))).", log: log)), nil)
    case (.failing(let failure), .exited):
        return (.failed(failure), nil)
    case (.starting, .restart), (.building, .restart), (.ready, .restart), (.failing, .restart):
        return (.restarting, .terminate)
    case (.failed, .restart), (.stopped, .restart):
        return (.starting, .spawn)
    case (.restarting, .exited):
        return (.starting, .spawn)
    case (.restarting, .quit):
        return (.stopping, nil)
    case (.stopping, .exited):
        return (.stopped, .finishQuit)

    case (.starting, .quit), (.building, .quit), (.ready, .quit), (.failing, .quit):
        return (.stopping, .terminate)
    case (.stopped, .quit), (.failed, .quit):
        return (.stopped, .finishQuit)

    default:
        return (state, nil)
    }
}

/// The input for an event from the launcher.
/// A `ready` for any URL but the app's own origin gives up on that launcher, so the window trusts only the configured origin.
public func launcherInput(_ event: LauncherEvent, origin: URL) -> ServerInput {
    guard case .ready(let url) = event, url != origin else { return .event(event) }
    return .abandon(Failure(.badConfig, "Manuscript's server said it serves \(url.absoluteString), but this app serves \(origin.absoluteString). Run npm run mac again."))
}

public struct StartupLimit: Equatable, Sendable {
    public let duration: Duration
    public let message: String
}

public enum StartupLimitAction: Equatable, Sendable {
    case keep
    case cancel
    case arm(StartupLimit)
}

public func startupLimitAction(from previous: ServerState, to next: ServerState) -> StartupLimitAction {
    guard next != previous else { return .keep }
    return next.startupLimit.map(StartupLimitAction.arm) ?? .cancel
}

extension ServerState {
    public var isServing: Bool {
        if case .ready = self { true } else { false }
    }

    /// How long the app waits in this state before it gives up on the launcher.
    public var startupLimit: StartupLimit? {
        switch self {
        case .starting: StartupLimit(duration: .seconds(120), message: "Manuscript's server did not start within 2 minutes.")
        case .building: StartupLimit(duration: .seconds(600), message: "Manuscript's build did not finish within 10 minutes.")
        default: nil
        }
    }
}

private func describe(_ how: Termination) -> String {
    switch how {
    case .exit(let status): "exit status \(status)"
    case .signal(let signal): "signal \(signal)"
    }
}
