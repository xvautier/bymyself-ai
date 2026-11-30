// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "BYMYSELF",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "BYMYSELF", targets: ["BYMYSELFApp"])
    ],
    targets: [
        .target(name: "CVaultArgon2", exclude: ["README.md", "Monocypher/LICENCE.md"]),
        .target(name: "BYMYSELFCore", dependencies: ["CVaultArgon2"], resources: [.process("Resources")]),
        .executableTarget(name: "BYMYSELFApp", dependencies: ["BYMYSELFCore"]),
        .testTarget(name: "BYMYSELFCoreTests", dependencies: ["BYMYSELFCore"])
    ]
)
