// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ChatDawAudioReturnHost",
    platforms: [.macOS(.v13)],
    products: [
        .executable(name: "chatdaw-audio-return-host", targets: ["ChatDawAudioReturnHost"])
    ],
    targets: [
        .executableTarget(
            name: "ChatDawAudioReturnHost",
            linkerSettings: [
                .linkedFramework("AVFoundation"),
                .linkedFramework("AudioToolbox"),
                .linkedFramework("CoreAudio")
            ]
        )
    ]
)
