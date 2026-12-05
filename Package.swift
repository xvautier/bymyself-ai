// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "BYMYSELF",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "BYMYSELF", targets: ["BYMYSELFApp"]),
        .executable(name: "BYMYSELFDeviceLink", targets: ["BYMYSELFDeviceLink"])
    ],
    targets: [
        .target(name: "BYMYSELFCore", resources: [.process("Resources")]),
        .executableTarget(name: "BYMYSELFApp", dependencies: ["BYMYSELFCore"]),
        .executableTarget(name: "BYMYSELFDeviceLink"),
        .testTarget(name: "BYMYSELFCoreTests", dependencies: ["BYMYSELFCore"]),
        .testTarget(name: "BYMYSELFDeviceLinkTests", dependencies: ["BYMYSELFDeviceLink"])
    ]
)
