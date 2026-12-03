import Foundation

// Validate a real AU's second input through the same block bridge used by the timeline.
// A plugin is only considered Aux-ready when changing the sidechain changes its output.
func runRealtimeAuxPluginProbe(request: [String: Any]) throws -> [String: Any] {
    guard let plugin = request["plugin"] as? [String: Any] else {
        throw AudioReturnError.message("实时 AU Aux probe 缺少 plugin 描述")
    }
    guard (plugin["provider"] as? String) == "native:au" || (plugin["format"] as? String) == "AU" else {
        throw AudioReturnError.message("实时 AU Aux probe 只支持 AU 插件")
    }

    let sampleRate = max(8_000, min(96_000, probeNumber(request["sampleRate"], fallback: 44_100)))
    let blockFrames = max(32, min(2_048, probeInt(request["blockFrames"], fallback: 128)))
    let blockCount = max(8, min(128, probeInt(request["blockCount"], fallback: 32)))
    let effectId = (plugin["effectId"] as? String) ?? (plugin["pluginId"] as? String) ?? "au-aux-probe"
    var pluginSpec = plugin
    pluginSpec["effectId"] = effectId

    let bridge = RealtimeFrameBridge()
    defer { bridge.stop() }
    let started = try bridge.start(request: [
        "sampleRate": sampleRate,
        "channelCount": 2,
        "blockFrames": blockFrames,
        "inputCount": 2,
        "sidechainInput": true,
        "plugins": [pluginSpec],
    ])
    guard (started["inputCount"] as? Int) == 2,
          (started["sidechainInput"] as? Bool) == true else {
        throw AudioReturnError.message("AU Aux probe 未建立双输入帧桥")
    }

    let half = max(4, blockCount / 2)
    let silentRms = try renderProbeBlocks(
        bridge: bridge,
        blockCount: half,
        blockFrames: blockFrames,
        sampleRate: sampleRate,
        auxiliaryLevel: 0,
        startFrame: 0
    )
    let activeRms = try renderProbeBlocks(
        bridge: bridge,
        blockCount: half,
        blockFrames: blockFrames,
        sampleRate: sampleRate,
        auxiliaryLevel: 0.55,
        startFrame: half * blockFrames
    )
    let difference = abs(activeRms - silentRms)
    let state = bridge.status()
    let underrunFrames = state["underrunFrames"] as? Int64 ?? 0
    let pluginId = (plugin["pluginId"] as? String) ?? ""
    return [
        "ok": difference >= 0.005 && underrunFrames == 0,
        "mode": "RealtimeFrameBridge -> 真实 AU 双输入 Aux A/B",
        "pluginId": pluginId,
        "effectId": effectId,
        "sampleRate": sampleRate,
        "blockFrames": blockFrames,
        "blockCount": half * 2,
        "inputCount": state["inputCount"] ?? 0,
        "sidechainInput": state["sidechainInput"] ?? false,
        "silentAuxRms": silentRms,
        "activeAuxRms": activeRms,
        "rmsDifference": difference,
        "framesProcessed": state["framesProcessed"] ?? 0,
        "underrunFrames": underrunFrames,
        "processedPeak": state["processedPeak"] ?? 0,
    ]
}

private func renderProbeBlocks(
    bridge: RealtimeFrameBridge,
    blockCount: Int,
    blockFrames: Int,
    sampleRate: Double,
    auxiliaryLevel: Float,
    startFrame: Int
) throws -> Double {
    let channels = 2
    var sum: Double = 0
    var sampleCount = 0
    for block in 0..<blockCount {
        var samples = [Float](repeating: 0, count: blockFrames * channels * 2)
        for frame in 0..<blockFrames {
            let absoluteFrame = startFrame + block * blockFrames + frame
            let main = Float(sin(Double(absoluteFrame) / sampleRate * 440 * 2 * .pi)) * 0.4
            for channel in 0..<channels {
                let index = frame * channels + channel
                samples[index] = main
                samples[blockFrames * channels + index] = auxiliaryLevel
            }
        }
        let input = samples.withUnsafeBytes { Data($0) }
        let output = try bridge.process(input: input, frameCount: blockFrames, inputChannels: channels, inputCount: 2)
        let outputSamples = output.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
        for sample in outputSamples {
            let value = Double(sample)
            sum += value * value
            sampleCount += 1
        }
    }
    return sqrt(sum / Double(max(1, sampleCount)))
}

private func probeNumber(_ value: Any?, fallback: Double) -> Double {
    if let number = value as? NSNumber { return number.doubleValue }
    if let string = value as? String, let number = Double(string) { return number }
    return fallback
}

private func probeInt(_ value: Any?, fallback: Int) -> Int {
    Int(probeNumber(value, fallback: Double(fallback)).rounded())
}
