// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "BYMYSELF",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "BYMYSELF", targets: ["BYMYSELFApp"]),
        .executable(name: "BYMYSELFReleaseCheck", targets: ["BYMYSELFReleaseCheck"])
    ],
    targets: [
        .target(name: "BYMYSELFCore", resources: [.process("Resources")]),
        .target(name: "ReleaseUpdates"),
        .executableTarget(name: "BYMYSELFApp", dependencies: ["BYMYSELFCore", "ReleaseUpdates"]),
        .executableTarget(name: "BYMYSELFReleaseCheck", dependencies: ["ReleaseUpdates"]),
        .testTarget(name: "BYMYSELFCoreTests", dependencies: ["BYMYSELFCore", "ReleaseUpdates"])
    ]
)
