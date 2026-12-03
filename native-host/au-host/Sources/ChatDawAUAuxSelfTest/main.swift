import AudioToolbox
import AVFoundation
import ChatDawSyntheticAux
import Foundation

private struct Meter {
    let rms: Double
    let peak: Double
    let frames: Int
}

registerChatDawSyntheticAuxAudioUnit()

do {
    let semaphore = DispatchSemaphore(value: 0)
    var loadedUnit: AVAudioUnit?
    var loadError: Error?
    AVAudioUnit.instantiate(with: chatDawSyntheticAuxComponentDescription, options: []) { unit, error in
        loadedUnit = unit
        loadError = error
        semaphore.signal()
    }
    guard semaphore.wait(timeout: .now() + 5) == .success else {
        throw ChatDawSyntheticAuxError.message("合成 Aux AU 实例化超时")
    }
    if let loadError { throw loadError }
    guard let loadedUnit else { throw ChatDawSyntheticAuxError.message("合成 Aux AU 未返回实例") }
    let inputBusCount = loadedUnit.auAudioUnit.inputBusses.count
    guard inputBusCount == 2 else {
        throw ChatDawSyntheticAuxError.message("合成 Aux AU 输入 Bus 数量异常：\(inputBusCount)")
    }
    let silent = try render(unit: loadedUnit, auxiliaryLevel: 0)
    let active = try render(unit: loadedUnit, auxiliaryLevel: 0.55)
    let difference = max(0, silent.rms - active.rms)
    let output: [String: Any] = [
        "ok": active.frames == silent.frames && difference > 0.05,
        "mode": "合成 AU 双输入 Bus -> AVAudioEngine -> Aux A/B",
        "inputBuses": inputBusCount,
        "silentAuxRms": silent.rms,
        "activeAuxRms": active.rms,
        "rmsDifference": difference,
        "activePeak": active.peak,
        "frames": active.frames,
    ]
    let data = try JSONSerialization.data(withJSONObject: output, options: [.sortedKeys])
    print(String(decoding: data, as: UTF8.self))
    if output["ok"] as? Bool != true { exit(1) }
} catch {
    let output: [String: Any] = ["ok": false, "error": error.localizedDescription]
    let data = try? JSONSerialization.data(withJSONObject: output, options: [.sortedKeys])
    print(String(decoding: data ?? Data("{\"ok\":false}".utf8), as: UTF8.self))
    exit(1)
}

private func render(unit: AVAudioUnit, auxiliaryLevel: Float) throws -> Meter {
    guard let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 2) else {
        throw ChatDawSyntheticAuxError.message("无法创建合成 Aux 渲染格式")
    }
    let engine = AVAudioEngine()
    let mainPlayer = AVAudioPlayerNode()
    let auxiliaryPlayer = AVAudioPlayerNode()
    engine.attach(mainPlayer)
    engine.attach(auxiliaryPlayer)
    engine.attach(unit)
    unit.auAudioUnit.inputBusses[1].isEnabled = true
    engine.connect(mainPlayer, to: unit, fromBus: 0, toBus: 0, format: format)
    engine.connect(auxiliaryPlayer, to: unit, fromBus: 0, toBus: 1, format: format)
    engine.connect(unit, to: engine.mainMixerNode, format: format)
    try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: 512)
    guard
        let mainBuffer = makeBuffer(format: format, frames: 4_096, level: 0.4, frequency: 440),
        let auxiliaryBuffer = makeBuffer(format: format, frames: 4_096, level: auxiliaryLevel, frequency: 0),
        let output = AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat, frameCapacity: 512)
    else {
        throw ChatDawSyntheticAuxError.message("无法创建合成 Aux 输入缓冲区")
    }
    try engine.start()
    mainPlayer.scheduleBuffer(mainBuffer, at: nil)
    auxiliaryPlayer.scheduleBuffer(auxiliaryBuffer, at: nil)
    mainPlayer.play()
    auxiliaryPlayer.play()
    var rendered = 0
    var sum: Double = 0
    var peak: Double = 0
    while rendered < 4_096 {
        let requested = AVAudioFrameCount(min(512, 4_096 - rendered))
        let status = try engine.renderOffline(requested, to: output)
        switch status {
        case .success:
            guard let samples = output.floatChannelData else {
                throw ChatDawSyntheticAuxError.message("合成 Aux 输出不是 Float32")
            }
            for channel in 0..<Int(output.format.channelCount) {
                for frame in 0..<Int(output.frameLength) {
                    let value = Double(samples[channel][frame])
                    sum += value * value
                    peak = max(peak, abs(value))
                }
            }
            rendered += Int(output.frameLength)
        case .cannotDoInCurrentContext:
            continue
        default:
            throw ChatDawSyntheticAuxError.message("合成 Aux 离线渲染失败：\(status.rawValue)")
        }
    }
    engine.stop()
    let sampleCount = max(1, rendered * Int(output.format.channelCount))
    return Meter(rms: sqrt(sum / Double(sampleCount)), peak: peak, frames: rendered)
}

private func makeBuffer(format: AVAudioFormat, frames: Int, level: Float, frequency: Double) -> AVAudioPCMBuffer? {
    guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)),
          let channels = buffer.floatChannelData
    else { return nil }
    buffer.frameLength = AVAudioFrameCount(frames)
    for frame in 0..<frames {
        let value = frequency > 0
            ? level * Float(sin(Double(frame) / format.sampleRate * frequency * 2 * .pi))
            : level
        for channel in 0..<Int(format.channelCount) { channels[channel][frame] = value }
    }
    return buffer
}
