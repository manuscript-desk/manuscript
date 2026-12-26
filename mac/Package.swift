// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Manuscript",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "ManuscriptCore"),
        .target(name: "PdfScan"),
        .target(name: "ManuscriptSignerCore", dependencies: ["PdfScan"], resources: [.embedInCode("contract.json")]),
        .executableTarget(name: "ManuscriptSigner", dependencies: ["ManuscriptSignerCore"]),
        .executableTarget(name: "ManuscriptSignerTestHost", dependencies: ["ManuscriptSignerCore"]),
        .testTarget(name: "ManuscriptSignerTests", dependencies: ["ManuscriptSignerCore"], resources: [.copy("browse-vectors.json"), .copy("replay.json")]),
        .target(name: "ManuscriptLauncher", dependencies: ["ManuscriptCore", "ManuscriptSignerCore"]),
        .executableTarget(name: "Manuscript", dependencies: ["ManuscriptCore", "ManuscriptLauncher"]),
        .executableTarget(name: "pdfthumb"),
        .testTarget(name: "ManuscriptCoreTests", dependencies: ["ManuscriptCore"]),
        .testTarget(name: "ManuscriptLauncherTests", dependencies: ["ManuscriptCore", "ManuscriptLauncher"]),
        .testTarget(name: "ManuscriptTests", dependencies: ["Manuscript"]),
    ]
)
