import AudioToolbox
import AVFoundation

public let chatDawSyntheticAuxComponentDescription = AudioComponentDescription(
    componentType: kAudioUnitType_Effect,
    componentSubType: chatDawFourCC("caux"),
    componentManufacturer: chatDawFourCC("cdwt"),
    componentFlags: 0,
    componentFlagsMask: 0
)

public final class ChatDawSyntheticAuxAudioUnit: AUAudioUnit {
    private var inputArray: AUAudioUnitBusArray!
    private var outputArray: AUAudioUnitBusArray!

    public override init(
        componentDescription: AudioComponentDescription,
        options: AudioComponentInstantiationOptions = []
    ) throws {
        try super.init(componentDescription: componentDescription, options: options)
        guard let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 2) else {
            throw ChatDawSyntheticAuxError.message("无法创建合成 Aux AU 音频格式")
        }
        let main = try AUAudioUnitBus(format: format)
        main.name = "Main Input"
        let auxiliary = try AUAudioUnitBus(format: format)
        auxiliary.name = "Sidechain Input"
        auxiliary.isEnabled = true
        let output = try AUAudioUnitBus(format: format)
        output.name = "Output"
        inputArray = AUAudioUnitBusArray(audioUnit: self, busType: .input, busses: [main, auxiliary])
        outputArray = AUAudioUnitBusArray(audioUnit: self, busType: .output, busses: [output])
    }

    public override var inputBusses: AUAudioUnitBusArray { inputArray }
    public override var outputBusses: AUAudioUnitBusArray { outputArray }

    public override var internalRenderBlock: AUInternalRenderBlock {
        return { _, timestamp, frameCount, _, outputData, _, pullInputBlock in
            guard let pullInputBlock else { return noErr }
            let main = ChatDawOwnedAudioBufferList(frameCount: frameCount, channels: 2)
            let auxiliary = ChatDawOwnedAudioBufferList(frameCount: frameCount, channels: 2)
            defer {
                main.release()
                auxiliary.release()
            }
            var flags = AudioUnitRenderActionFlags(rawValue: 0)
            let mainStatus = pullInputBlock(&flags, timestamp, frameCount, 0, main.pointer)
            let auxiliaryStatus = pullInputBlock(&flags, timestamp, frameCount, 1, auxiliary.pointer)
            if mainStatus != noErr { return mainStatus }
            if auxiliaryStatus != noErr { return auxiliaryStatus }

            let output = UnsafeMutableAudioBufferListPointer(outputData)
            let mainBuffers = UnsafeMutableAudioBufferListPointer(main.pointer)
            let auxiliaryBuffers = UnsafeMutableAudioBufferListPointer(auxiliary.pointer)
            guard !output.isEmpty, !mainBuffers.isEmpty, !auxiliaryBuffers.isEmpty else { return noErr }
            for index in 0..<output.count {
                guard let destinationData = output[index].mData,
                      let mainData = mainBuffers[min(index, mainBuffers.count - 1)].mData,
                      let auxiliaryData = auxiliaryBuffers[min(index, auxiliaryBuffers.count - 1)].mData
                else { continue }
                let destination = destinationData.assumingMemoryBound(to: Float.self)
                let mainSource = mainData.assumingMemoryBound(to: Float.self)
                let auxiliarySource = auxiliaryData.assumingMemoryBound(to: Float.self)
                for frame in 0..<Int(frameCount) {
                    let reduction = min(1, abs(auxiliarySource[frame]))
                    destination[frame] = mainSource[frame] * (1 - reduction)
                }
            }
            return noErr
        }
    }
}

public func registerChatDawSyntheticAuxAudioUnit() {
    AUAudioUnit.registerSubclass(
        ChatDawSyntheticAuxAudioUnit.self,
        as: chatDawSyntheticAuxComponentDescription,
        name: "ChatDaw Synthetic Aux",
        version: 1
    )
}

public enum ChatDawSyntheticAuxError: Error, LocalizedError {
    case message(String)

    public var errorDescription: String? {
        switch self {
        case .message(let message): return message
        }
    }
}

private struct ChatDawOwnedAudioBufferList {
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

private func chatDawFourCC(_ value: String) -> OSType {
    let bytes = Array(value.utf8)
    return bytes.reduce(0) { ($0 << 8) | OSType($1) }
}
