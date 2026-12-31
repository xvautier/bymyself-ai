// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "BYMYSELF",
    platforms: [.macOS(.v14)],
    products: [.executable(name: "BYMYSELF", targets: ["BYMYSELFApp"])],
    targets: [
        .target(name: "CNarrativeKernel", cSettings: [.unsafeFlags(["-O3"], .when(configuration: .debug))]),
        .target(name: "BYMYSELFCore", dependencies: ["CNarrativeKernel"], resources: [.process("Resources")]),
        .executableTarget(name: "BYMYSELFApp", dependencies: ["BYMYSELFCore"]),
        .testTarget(name: "BYMYSELFCoreTests", dependencies: ["BYMYSELFCore"])
    ]
)
