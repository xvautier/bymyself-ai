// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "BYMYSELF",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "BYMYSELF", targets: ["BYMYSELFApp"])
    ],
    targets: [
        .target(name: "BYMYSELFCore", resources: [.process("Resources")]),
        .executableTarget(name: "BYMYSELFApp", dependencies: ["BYMYSELFCore"]),
        .testTarget(name: "BYMYSELFCoreTests", dependencies: ["BYMYSELFCore"])
    ]
)
