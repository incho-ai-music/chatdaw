// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ChatDawAUHost",
    platforms: [.macOS(.v13)],
    products: [
        .executable(name: "chatdaw-au-host", targets: ["ChatDawAUHost"]),
        .executable(name: "chatdaw-au-gui", targets: ["ChatDawAUGui"]),
        .executable(name: "chatdaw-au-aux-selftest", targets: ["ChatDawAUAuxSelfTest"])
    ],
    targets: [
        .target(
            name: "AUGuiBridge",
            path: "Sources/AUGuiBridge",
            publicHeadersPath: "include",
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("AudioToolbox")
            ]
        ),
        .executableTarget(
            name: "ChatDawAUHost",
            dependencies: ["ChatDawSyntheticAux"],
            linkerSettings: [
                .linkedFramework("AudioToolbox")
            ]
        ),
        .executableTarget(
            name: "ChatDawAUGui",
            dependencies: ["AUGuiBridge"],
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("AudioToolbox")
            ]
        ),
        .executableTarget(
            name: "ChatDawAUAuxSelfTest",
            dependencies: ["ChatDawSyntheticAux"],
            linkerSettings: [
                .linkedFramework("AudioToolbox"),
                .linkedFramework("AVFAudio")
            ]
        ),
        .target(
            name: "ChatDawSyntheticAux",
            linkerSettings: [
                .linkedFramework("AudioToolbox"),
                .linkedFramework("AVFAudio")
            ]
        )
    ]
)
