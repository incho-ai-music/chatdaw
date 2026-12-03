import AudioToolbox
import AVFoundation
import Foundation

private let chatDawRealtimeAuxDescription = AudioComponentDescription(
    componentType: kAudioUnitType_Effect,
    componentSubType: chatDawRealtimeFourCC("caux"),
    componentManufacturer: chatDawRealtimeFourCC("cdwt"),
    componentFlags: 0,
    componentFlagsMask: 0
)

private final class ChatDawRealtimeSyntheticAuxAudioUnit: AUAudioUnit {
    private var inputs: AUAudioUnitBusArray!
    private var outputs: AUAudioUnitBusArray!

    override init(
        componentDescription: AudioComponentDescription,
        options: AudioComponentInstantiationOptions = []
    ) throws {
        try super.init(componentDescription: componentDescription, options: options)
        guard let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 2) else {
            throw AudioReturnError.message("无法创建实时 Aux 自检音频格式")
        }
        let main = try AUAudioUnitBus(format: format)
        main.name = "Main Input"
        let sidechain = try AUAudioUnitBus(format: format)
        sidechain.name = "Sidechain Input"
        sidechain.isEnabled = true
        let output = try AUAudioUnitBus(format: format)
        output.name = "Output"
        inputs = AUAudioUnitBusArray(audioUnit: self, busType: .input, busses: [main, sidechain])
        outputs = AUAudioUnitBusArray(audioUnit: self, busType: .output, busses: [output])
    }

    override var inputBusses: AUAudioUnitBusArray { inputs }
    override var outputBusses: AUAudioUnitBusArray { outputs }

    override var internalRenderBlock: AUInternalRenderBlock {
        return { _, timestamp, frameCount, _, outputData, _, pullInputBlock in
            guard let pullInputBlock else { return noErr }
            let main = OwnedRealtimeAuxBufferList(frameCount: frameCount, channels: 2)
            let sidechain = OwnedRealtimeAuxBufferList(frameCount: frameCount, channels: 2)
            defer {
                main.release()
                sidechain.release()
            }
            var flags = AudioUnitRenderActionFlags(rawValue: 0)
            let mainStatus = pullInputBlock(&flags, timestamp, frameCount, 0, main.pointer)
            let sidechainStatus = pullInputBlock(&flags, timestamp, frameCount, 1, sidechain.pointer)
            if mainStatus != noErr { return mainStatus }
            if sidechainStatus != noErr { return sidechainStatus }

            let output = UnsafeMutableAudioBufferListPointer(outputData)
            let mainBuffers = UnsafeMutableAudioBufferListPointer(main.pointer)
            let sidechainBuffers = UnsafeMutableAudioBufferListPointer(sidechain.pointer)
            guard !output.isEmpty, !mainBuffers.isEmpty, !sidechainBuffers.isEmpty else { return noErr }
            for index in 0..<output.count {
                guard let outputData = output[index].mData,
                      let mainData = mainBuffers[min(index, mainBuffers.count - 1)].mData,
                      let sidechainData = sidechainBuffers[min(index, sidechainBuffers.count - 1)].mData
                else { continue }
                let outputSamples = outputData.assumingMemoryBound(to: Float.self)
                let mainSamples = mainData.assumingMemoryBound(to: Float.self)
                let sidechainSamples = sidechainData.assumingMemoryBound(to: Float.self)
                for frame in 0..<Int(frameCount) {
                    let reduction = min(1, abs(sidechainSamples[frame]))
                    outputSamples[frame] = mainSamples[frame] * (1 - reduction)
                }
            }
            return noErr
        }
    }
}

func registerChatDawRealtimeSyntheticAux() {
    AUAudioUnit.registerSubclass(
        ChatDawRealtimeSyntheticAuxAudioUnit.self,
        as: chatDawRealtimeAuxDescription,
        name: "ChatDaw Realtime Synthetic Aux",
        version: 1
    )
}

func runRealtimeAuxFrameSelfTest() throws -> [String: Any] {
    registerChatDawRealtimeSyntheticAux()
    let bridge = RealtimeFrameBridge()
    let effectId = "realtime-synthetic-aux"
    let pluginId = "native:au:cdwt:caux"
    let startState = try bridge.start(request: [
        "sampleRate": 44_100,
        "channelCount": 2,
        "blockFrames": 128,
        "inputCount": 2,
        "sidechainInput": true,
        "plugins": [[
            "effectId": effectId,
            "pluginId": pluginId,
            "provider": "native:au",
            "format": "AU",
            "componentType": "aufx",
            "componentSubType": "caux",
            "componentManufacturer": "cdwt",
            "params": [:]
        ]]
    ])
    defer { bridge.stop() }
    guard (startState["inputCount"] as? Int) == 2,
          (startState["sidechainInput"] as? Bool) == true
    else {
        throw AudioReturnError.message("实时 Aux 帧桥未建立双输入状态")
    }

    let silent = try renderRealtimeAuxBlocks(bridge: bridge, blockCount: 32, auxiliaryLevel: 0)
    let active = try renderRealtimeAuxBlocks(bridge: bridge, blockCount: 32, auxiliaryLevel: 0.55, startFrame: 4_096)
    let difference = max(0, silent.rms - active.rms)
    let state = bridge.status()
    return [
        "ok": difference > 0.05
            && (state["inputCount"] as? Int) == 2
            && (state["sidechainInput"] as? Bool) == true
            && (state["underrunFrames"] as? Int64 ?? 0) == 0,
        "mode": "RealtimeFrameBridge -> 合成 AU 双输入逐块 Sidechain",
        "pluginId": pluginId,
        "effectId": effectId,
        "inputCount": state["inputCount"] ?? 0,
        "sidechainInput": state["sidechainInput"] ?? false,
        "blockFrames": 128,
        "framesRendered": 8_192,
        "silentAuxRms": silent.rms,
        "activeAuxRms": active.rms,
        "rmsDifference": difference,
        "framesProcessed": state["framesProcessed"] ?? 0,
        "underrunFrames": state["underrunFrames"] ?? 0,
        "processedPeak": state["processedPeak"] ?? 0,
    ]
}

private struct RealtimeAuxMeter {
    let rms: Double
}

private func renderRealtimeAuxBlocks(
    bridge: RealtimeFrameBridge,
    blockCount: Int,
    auxiliaryLevel: Float,
    startFrame: Int = 0
) throws -> RealtimeAuxMeter {
    let framesPerBlock = 128
    let channels = 2
    var sum: Double = 0
    var samples = 0
    for block in 0..<blockCount {
        var values = [Float](repeating: 0, count: framesPerBlock * channels * 2)
        for frame in 0..<framesPerBlock {
            let absoluteFrame = startFrame + block * framesPerBlock + frame
            let main = Float(sin(Double(absoluteFrame) / 44_100 * 440 * 2 * .pi)) * 0.4
            for channel in 0..<channels {
                let index = frame * channels + channel
                values[index] = main
                values[framesPerBlock * channels + index] = auxiliaryLevel
            }
        }
        let input = values.withUnsafeBytes { Data($0) }
        let output = try bridge.process(input: input, frameCount: framesPerBlock, inputChannels: channels, inputCount: 2)
        let outputSamples = output.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
        for value in outputSamples {
            let sample = Double(value)
            sum += sample * sample
            samples += 1
        }
    }
    return RealtimeAuxMeter(rms: sqrt(sum / Double(max(1, samples))))
}

private struct OwnedRealtimeAuxBufferList {
    let pointer: UnsafeMutablePointer<AudioBufferList>
    private let dataPointers: [UnsafeMutableRawPointer]

    init(frameCount: AUAudioFrameCount, channels: Int) {
        pointer = AudioBufferList.allocate(maximumBuffers: channels).unsafeMutablePointer
        let bytes = Int(frameCount) * MemoryLayout<Float>.size
        var allocated: [UnsafeMutableRawPointer] = []
        for index in 0..<channels {
            let data = UnsafeMutableRawPointer.allocate(byteCount: bytes, alignment: MemoryLayout<Float>.alignment)
            data.initializeMemory(as: UInt8.self, repeating: 0, count: bytes)
            allocated.append(data)
            UnsafeMutableAudioBufferListPointer(pointer)[index] = AudioBuffer(
                mNumberChannels: 1,
                mDataByteSize: UInt32(bytes),
                mData: data
            )
        }
        pointer.pointee.mNumberBuffers = UInt32(channels)
        dataPointers = allocated
    }

    func release() {
        dataPointers.forEach { $0.deallocate() }
        pointer.deallocate()
    }
}

private func chatDawRealtimeFourCC(_ value: String) -> OSType {
    let bytes = Array(value.utf8)
    return bytes.reduce(0) { ($0 << 8) | OSType($1) }
}
