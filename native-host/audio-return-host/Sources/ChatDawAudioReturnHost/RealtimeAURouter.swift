import AVFoundation
import AudioToolbox
import CoreAudio
import Foundation

final class RealtimeAURouter {
    private let lock = NSLock()
    private var engine: AVAudioEngine?
    private var effects: [AVAudioUnit] = []
    private var effectIds: [String] = []
    private var inputDeviceID: AudioDeviceID?
    private var outputDeviceID: AudioDeviceID?
    private var channelCount = 0
    private var sampleRate = 0.0
    private var lastError = ""
    private var framesProcessed: Int64 = 0
    private var processedPeak = 0.0
    private var lastProcessedAt = ""

    func status() -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        let latencySeconds = effects.reduce(0.0) { $0 + $1.auAudioUnit.latency }
        let inputBufferFrames = inputDeviceID.map(realtimeBufferFrameSize) ?? 0
        let outputBufferFrames = outputDeviceID.map(realtimeBufferFrameSize) ?? 0
        let estimatedLatencyMs = max(0, latencySeconds * 1000)
            + (sampleRate > 0 ? Double(inputBufferFrames + outputBufferFrames) / sampleRate * 1000 : 0)
        return [
            "running": engine != nil,
            "inputDeviceId": inputDeviceID.map(String.init) ?? "",
            "inputDeviceName": inputDeviceID.flatMap(realtimeDeviceName) ?? "",
            "outputDeviceId": outputDeviceID.map(String.init) ?? "",
            "outputDeviceName": outputDeviceID.flatMap(realtimeDeviceName) ?? "",
            "channelCount": channelCount,
            "sampleRate": sampleRate,
            "bufferFrames": outputBufferFrames,
            "inputBufferFrames": inputBufferFrames,
            "outputBufferFrames": outputBufferFrames,
            "estimatedLatencyMs": estimatedLatencyMs,
            "framesProcessed": framesProcessed,
            "processedPeak": processedPeak,
            "lastProcessedAt": lastProcessedAt,
            "effects": zip(effectIds, effects).map { pair in
                let (id, effect) = pair
                return [
                    "effectId": id,
                    "latencySamples": max(0, Int((effect.auAudioUnit.latency * sampleRate).rounded())),
                    "latencyKnown": true,
                ] as [String: Any]
            },
            "lastError": lastError,
        ]
    }

    func start(request: [String: Any]) throws -> [String: Any] {
        let chain = (request["chain"] as? [[String: Any]] ?? []).filter {
            !($0["bypass"] as? Bool ?? false)
        }
        guard !chain.isEmpty && chain.count <= 8 else {
            throw AudioReturnError.message("实时 AU 路由需要 1-8 个未旁路的 AU 插件")
        }
        guard chain.allSatisfy(realtimeEffectIsAU) else {
            throw AudioReturnError.message("实时路由当前只支持 AU 插件")
        }
        guard let inputID = realtimeAudioDeviceID(request["inputDeviceId"]) else {
            throw AudioReturnError.message("请选择实时输入设备")
        }
        guard let outputID = realtimeAudioDeviceID(request["outputDeviceId"]) else {
            throw AudioReturnError.message("请选择实时输出设备")
        }

        let requestedChannels = max(1, min(2, (request["channelCount"] as? NSNumber)?.intValue ?? 2))
        guard realtimeInputChannelCount(inputID) >= requestedChannels else {
            throw AudioReturnError.message("实时输入设备的可用通道不足")
        }
        guard realtimeOutputChannelCount(outputID) >= requestedChannels else {
            throw AudioReturnError.message("实时输出设备的可用通道不足")
        }
        if request["requireLoopback"] as? Bool == true {
            guard inputID != outputID else {
                throw AudioReturnError.message("回环验收需要输入与输出使用不同的设备")
            }
            guard realtimeLoopbackEligible(
                inputID,
                inputChannels: realtimeInputChannelCount(inputID),
                outputChannels: realtimeOutputChannelCount(inputID)
            ) else {
                throw AudioReturnError.message("当前输入设备不是通过资格校验的虚拟回环设备")
            }
        }

        stop()
        let newEngine = AVAudioEngine()
        let inputNode = newEngine.inputNode
        let outputNode = newEngine.outputNode
        guard let inputUnit = inputNode.audioUnit, let outputUnit = outputNode.audioUnit else {
            throw AudioReturnError.message("无法取得 CoreAudio 输入或输出 AudioUnit")
        }
        try realtimeSelectDevice(inputID, for: inputUnit, role: "输入")
        try realtimeSelectDevice(outputID, for: outputUnit, role: "输出")

        let units = try chain.map { effect in
            let unit = try realtimeInstantiateAudioUnit(realtimeComponentDescription(from: effect))
            realtimeApplyParams(unit, params: effect["params"] as? [String: Any] ?? [:])
            newEngine.attach(unit)
            return unit
        }

        let inputFormat = inputNode.inputFormat(forBus: 0)
        guard inputFormat.channelCount >= requestedChannels else {
            throw AudioReturnError.message("所选实时输入设备没有足够的可用通道")
        }
        newEngine.connect(inputNode, to: units[0], format: inputFormat)
        if units.count > 1 {
            for index in 0..<(units.count - 1) {
                newEngine.connect(units[index], to: units[index + 1], format: inputFormat)
            }
        }
        newEngine.connect(units[units.count - 1], to: newEngine.mainMixerNode, format: inputFormat)
        newEngine.mainMixerNode.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { [weak self] buffer, _ in
            self?.recordProcessed(buffer: buffer)
        }
        newEngine.prepare()
        do {
            try newEngine.start()
        } catch {
            newEngine.mainMixerNode.removeTap(onBus: 0)
            newEngine.stop()
            throw AudioReturnError.message("启动 AU 实时路由失败：\(error.localizedDescription)")
        }

        lock.lock()
        engine = newEngine
        effects = units
        effectIds = chain.enumerated().map { index, effect in
            (effect["effectId"] as? String)
                ?? (effect["pluginId"] as? String)
                ?? "au-\(index + 1)"
        }
        inputDeviceID = inputID
        outputDeviceID = outputID
        channelCount = requestedChannels
        sampleRate = inputFormat.sampleRate
        lastError = ""
        framesProcessed = 0
        processedPeak = 0
        lastProcessedAt = ""
        lock.unlock()
        return status()
    }

    func updateParameters(request: [String: Any]) throws -> [String: Any] {
        guard let effectId = request["effectId"] as? String, !effectId.isEmpty else {
            throw AudioReturnError.message("缺少实时插件实例 ID")
        }
        guard let params = request["params"] as? [String: Any] else {
            throw AudioReturnError.message("缺少实时插件参数")
        }

        lock.lock()
        guard let index = effectIds.firstIndex(of: effectId), effects.indices.contains(index) else {
            lock.unlock()
            throw AudioReturnError.message("实时插件会话未运行或实例不匹配")
        }
        let unit = effects[index]
        lock.unlock()
        realtimeApplyParams(unit, params: params)
        return status()
    }

    func selfTest(request: [String: Any]) throws -> [String: Any] {
        let chain = (request["chain"] as? [[String: Any]] ?? []).filter {
            !($0["bypass"] as? Bool ?? false)
        }
        guard !chain.isEmpty && chain.count <= 8 else {
            throw AudioReturnError.message("实时 AU 自检需要 1-8 个未旁路的 AU 插件")
        }
        guard chain.allSatisfy(realtimeEffectIsAU) else {
            throw AudioReturnError.message("实时 AU 自检当前只支持 AU 插件")
        }

        lock.lock()
        let hasLiveRoute = engine != nil
        lock.unlock()
        guard !hasLiveRoute else {
            throw AudioReturnError.message("实时 AU 路由运行中，不能并发执行无设备自检")
        }

        let sampleRate = max(8_000, min(96_000, (request["sampleRate"] as? NSNumber)?.doubleValue ?? 48_000))
        let requestedBlocks = max(8, min(256, (request["blockCount"] as? NSNumber)?.intValue ?? 32))
        let blockFrames = AVAudioFrameCount(max(32, min(1024, (request["blockFrames"] as? NSNumber)?.intValue ?? 128)))
        let totalFrames = requestedBlocks * Int(blockFrames)
        let eventFrame = (request["parameterEventFrame"] as? NSNumber)?.intValue ?? totalFrames / 2
        let format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 2)!
        let renderEngine = AVAudioEngine()
        let frequency = (request["toneHz"] as? NSNumber)?.doubleValue ?? 625
        var sourceFrame = 0
        let source = AVAudioSourceNode(format: format) { _, _, frameCount, audioBufferList in
            let buffers = UnsafeMutableAudioBufferListPointer(audioBufferList)
            for buffer in buffers {
                guard let data = buffer.mData else { continue }
                let samples = data.assumingMemoryBound(to: Float.self)
                for frame in 0..<Int(frameCount) {
                    let phase = Double(sourceFrame + frame) / sampleRate * Double.pi * 2 * frequency
                    samples[frame] = Float(sin(phase) * 0.5)
                }
            }
            sourceFrame += Int(frameCount)
            return noErr
        }

        renderEngine.attach(source)
        let units = try chain.map { effect in
            let unit = try realtimeInstantiateAudioUnit(realtimeComponentDescription(from: effect))
            realtimeApplyParams(unit, params: effect["params"] as? [String: Any] ?? [:])
            renderEngine.attach(unit)
            return unit
        }
        renderEngine.connect(source, to: units[0], format: format)
        if units.count > 1 {
            for index in 0..<(units.count - 1) {
                renderEngine.connect(units[index], to: units[index + 1], format: format)
            }
        }
        renderEngine.connect(units[units.count - 1], to: renderEngine.mainMixerNode, format: format)
        try renderEngine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: blockFrames)
        renderEngine.prepare()
        do {
            try renderEngine.start()
        } catch {
            throw AudioReturnError.message("启动 AU 无设备自检失败：\(error.localizedDescription)")
        }
        defer {
            renderEngine.stop()
            renderEngine.reset()
            renderEngine.disableManualRenderingMode()
        }

        let eventParams = request["parameterEvent"] as? [String: Any] ?? [:]
        let effectIds = chain.enumerated().map { index, effect in
            (effect["effectId"] as? String)
                ?? (effect["pluginId"] as? String)
                ?? "au-\(index + 1)"
        }
        let eventEffectId = request["parameterEventEffectId"] as? String
        var eventEffectIndex: Int?
        if !eventParams.isEmpty {
            if let eventEffectId {
                guard let index = effectIds.firstIndex(of: eventEffectId) else {
                    throw AudioReturnError.message("AU 自检未找到参数事件目标插件：\(eventEffectId)")
                }
                eventEffectIndex = index
            } else if units.count == 1 {
                eventEffectIndex = 0
            } else {
                throw AudioReturnError.message("多 AU 自检的参数事件需要 parameterEventEffectId")
            }
        }
        var parameterEventApplied = false
        var renderedFrames = 0
        var firstEnergy = 0.0
        var secondEnergy = 0.0
        var firstSamples = 0
        var secondSamples = 0
        while renderedFrames < totalFrames {
            if !parameterEventApplied && renderedFrames >= eventFrame {
                if let eventEffectIndex {
                    realtimeApplyParams(units[eventEffectIndex], params: eventParams)
                }
                parameterEventApplied = !eventParams.isEmpty
            }
            let frames = AVAudioFrameCount(min(Int(blockFrames), totalFrames - renderedFrames))
            guard let buffer = AVAudioPCMBuffer(pcmFormat: renderEngine.manualRenderingFormat, frameCapacity: frames) else {
                throw AudioReturnError.message("无法创建 AU 自检输出缓冲")
            }
            let status = try renderEngine.renderOffline(frames, to: buffer)
            guard status == .success else {
                throw AudioReturnError.message("AU 自检逐块渲染失败：\(status.rawValue)")
            }
            guard let samples = buffer.floatChannelData?[0] else {
                throw AudioReturnError.message("AU 自检输出不是 Float32 缓冲")
            }
            let sampleCount = Int(buffer.frameLength)
            for frame in 0..<sampleCount {
                let energy = Double(samples[frame] * samples[frame])
                if renderedFrames + frame < eventFrame {
                    firstEnergy += energy
                    firstSamples += 1
                } else {
                    secondEnergy += energy
                    secondSamples += 1
                }
            }
            renderedFrames += sampleCount
        }
        if !parameterEventApplied, let eventEffectIndex, !eventParams.isEmpty {
            realtimeApplyParams(units[eventEffectIndex], params: eventParams)
            parameterEventApplied = true
        }
        let firstRms = firstSamples > 0 ? sqrt(firstEnergy / Double(firstSamples)) : 0
        let secondRms = secondSamples > 0 ? sqrt(secondEnergy / Double(secondSamples)) : 0
        return [
            "ok": true,
            "mode": "manual-offline-au-self-test",
            "sampleRate": sampleRate,
            "blockFrames": Int(blockFrames),
            "framesRendered": renderedFrames,
            "pluginCount": units.count,
            "effectIds": effectIds,
            "parameterEventFrame": eventFrame,
            "parameterEventEffectId": eventEffectId ?? (units.count == 1 ? effectIds[0] : ""),
            "parameterEventApplied": parameterEventApplied,
            "firstRms": firstRms,
            "secondRms": secondRms,
            "rmsDifference": abs(secondRms - firstRms),
        ]
    }

    func stop() {
        lock.lock()
        let current = engine
        engine = nil
        effects = []
        effectIds = []
        inputDeviceID = nil
        outputDeviceID = nil
        channelCount = 0
        sampleRate = 0
        framesProcessed = 0
        processedPeak = 0
        lastProcessedAt = ""
        lock.unlock()
        current?.mainMixerNode.removeTap(onBus: 0)
        current?.stop()
        current?.reset()
    }

    func recordFailure(_ message: String) {
        lock.lock()
        lastError = message
        lock.unlock()
    }

    private func recordProcessed(buffer: AVAudioPCMBuffer) {
        guard let channelData = buffer.floatChannelData else { return }
        let frames = Int(buffer.frameLength)
        let channels = Int(buffer.format.channelCount)
        var peak = 0.0
        for channel in 0..<channels {
            for frame in 0..<frames {
                peak = max(peak, abs(Double(channelData[channel][frame])))
            }
        }
        lock.lock()
        framesProcessed += Int64(frames)
        processedPeak = max(processedPeak, peak)
        lastProcessedAt = ISO8601DateFormatter().string(from: Date())
        lock.unlock()
    }
}

func realtimeAudioDevices() throws -> [[String: Any]] {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDevices,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var size = UInt32(0)
    guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size) == noErr else {
        throw AudioReturnError.message("无法读取实时音频设备列表大小")
    }
    var deviceIds = Array(repeating: AudioDeviceID(0), count: Int(size) / MemoryLayout<AudioDeviceID>.size)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &deviceIds) == noErr else {
        throw AudioReturnError.message("无法读取实时音频设备列表")
    }
    let defaultInput = realtimeDefaultDeviceID(scope: kAudioHardwarePropertyDefaultInputDevice)
    let defaultOutput = realtimeDefaultDeviceID(scope: kAudioHardwarePropertyDefaultOutputDevice)
    return deviceIds.compactMap { deviceId in
        let inputChannels = realtimeInputChannelCount(deviceId)
        let outputChannels = realtimeOutputChannelCount(deviceId)
        guard inputChannels > 0 || outputChannels > 0 else { return nil }
        return [
            "id": String(deviceId),
            "name": realtimeDeviceName(deviceId) ?? "音频设备 \(deviceId)",
            "inputChannels": inputChannels,
            "outputChannels": outputChannels,
            "sampleRate": realtimeSampleRate(deviceId),
            "bufferFrames": realtimeBufferFrameSize(deviceId),
            "defaultInput": deviceId == defaultInput,
            "defaultOutput": deviceId == defaultOutput,
            "virtual": realtimeIsVirtualDevice(deviceId),
            "aggregate": realtimeIsAggregateDevice(deviceId),
            "transportType": realtimeTransportType(deviceId),
            "loopbackEligible": realtimeLoopbackEligible(deviceId, inputChannels: inputChannels, outputChannels: outputChannels),
        ] as [String: Any]
    }
}

private func realtimeEffectIsAU(_ effect: [String: Any]) -> Bool {
    (effect["format"] as? String) == "AU" || (effect["provider"] as? String) == "native:au"
}

private func realtimeComponentDescription(from effect: [String: Any]) throws -> AudioComponentDescription {
    let pluginId = effect["pluginId"] as? String ?? ""
    return AudioComponentDescription(
        componentType: try realtimeFourCC((effect["componentType"] as? String) ?? "aufx"),
        componentSubType: try realtimeFourCC((effect["componentSubType"] as? String) ?? realtimePluginCode(pluginId, index: 3)),
        componentManufacturer: try realtimeFourCC((effect["componentManufacturer"] as? String) ?? realtimePluginCode(pluginId, index: 2)),
        componentFlags: 0,
        componentFlagsMask: 0
    )
}

private func realtimePluginCode(_ pluginId: String, index: Int) -> String {
    let parts = pluginId.split(separator: ":").map(String.init)
    return parts.indices.contains(index) ? parts[index] : "----"
}

private func realtimeFourCC(_ value: String) throws -> OSType {
    let bytes = Array(value.utf8)
    guard bytes.count == 4 else { throw AudioReturnError.message("无效 AU FourCC：\(value)") }
    return OSType(bytes[0]) << 24 | OSType(bytes[1]) << 16 | OSType(bytes[2]) << 8 | OSType(bytes[3])
}

private func realtimeInstantiateAudioUnit(_ description: AudioComponentDescription) throws -> AVAudioUnit {
    let semaphore = DispatchSemaphore(value: 0)
    var unit: AVAudioUnit?
    var loadError: Error?
    AVAudioUnit.instantiate(with: description, options: []) { loadedUnit, error in
        unit = loadedUnit
        loadError = error
        semaphore.signal()
    }
    if semaphore.wait(timeout: .now() + 15) == .timedOut {
        throw AudioReturnError.message("实时 AU 实例化超时")
    }
    if let loadError { throw loadError }
    guard let unit else { throw AudioReturnError.message("无法实例化实时 AU") }
    return unit
}

private func realtimeApplyParams(_ unit: AVAudioUnit, params: [String: Any]) {
    guard let tree = unit.auAudioUnit.parameterTree else { return }
    for (key, rawValue) in params {
        guard
            let address = UInt64(key),
            let value = realtimeNumericValue(rawValue),
            let parameter = tree.parameter(withAddress: AUParameterAddress(address))
        else {
            continue
        }
        parameter.value = AUValue(value)
    }
}

private func realtimeNumericValue(_ value: Any) -> Double? {
    if let value = value as? Double { return value }
    if let value = value as? Int { return Double(value) }
    if let value = value as? NSNumber { return value.doubleValue }
    if let value = value as? String { return Double(value) }
    return nil
}

private func realtimeSelectDevice(_ deviceId: AudioDeviceID, for audioUnit: AudioUnit, role: String) throws {
    var selected = deviceId
    let status = AudioUnitSetProperty(
        audioUnit,
        kAudioOutputUnitProperty_CurrentDevice,
        kAudioUnitScope_Global,
        0,
        &selected,
        UInt32(MemoryLayout<AudioDeviceID>.size)
    )
    guard status == noErr else {
        throw AudioReturnError.message("无法选择实时\(role)设备（错误码 \(status)）")
    }
}

private func realtimeAudioDeviceID(_ value: Any?) -> AudioDeviceID? {
    if let number = value as? NSNumber { return AudioDeviceID(number.uint32Value) }
    if let text = value as? String, let number = UInt32(text) { return AudioDeviceID(number) }
    return nil
}

private func realtimeDefaultDeviceID(scope: AudioObjectPropertySelector) -> AudioDeviceID {
    var address = AudioObjectPropertyAddress(
        mSelector: scope,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var deviceId = AudioDeviceID(0)
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    _ = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &deviceId)
    return deviceId
}

private func realtimeDeviceName(_ deviceId: AudioDeviceID) -> String? {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioObjectPropertyName,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var name: Unmanaged<CFString>?
    var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    guard AudioObjectGetPropertyData(deviceId, &address, 0, nil, &size, &name) == noErr else { return nil }
    return name?.takeUnretainedValue() as String?
}

private func realtimeInputChannelCount(_ deviceId: AudioDeviceID) -> Int {
    realtimeChannelCount(deviceId, scope: kAudioDevicePropertyScopeInput)
}

private func realtimeOutputChannelCount(_ deviceId: AudioDeviceID) -> Int {
    realtimeChannelCount(deviceId, scope: kAudioDevicePropertyScopeOutput)
}

private func realtimeChannelCount(_ deviceId: AudioDeviceID, scope: AudioObjectPropertyScope) -> Int {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyStreamConfiguration,
        mScope: scope,
        mElement: kAudioObjectPropertyElementMain
    )
    var size = UInt32(0)
    guard AudioObjectGetPropertyDataSize(deviceId, &address, 0, nil, &size) == noErr else { return 0 }
    let raw = UnsafeMutableRawPointer.allocate(byteCount: Int(size), alignment: MemoryLayout<AudioBufferList>.alignment)
    defer { raw.deallocate() }
    guard AudioObjectGetPropertyData(deviceId, &address, 0, nil, &size, raw) == noErr else { return 0 }
    return UnsafeMutableAudioBufferListPointer(raw.assumingMemoryBound(to: AudioBufferList.self))
        .reduce(0) { $0 + Int($1.mNumberChannels) }
}

private func realtimeSampleRate(_ deviceId: AudioDeviceID) -> Double {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyNominalSampleRate,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var value = 0.0
    var size = UInt32(MemoryLayout<Double>.size)
    guard AudioObjectGetPropertyData(deviceId, &address, 0, nil, &size, &value) == noErr else { return 0 }
    return value
}

private func realtimeBufferFrameSize(_ deviceId: AudioDeviceID) -> Int {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyBufferFrameSize,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var value = UInt32(0)
    var size = UInt32(MemoryLayout<UInt32>.size)
    guard AudioObjectGetPropertyData(deviceId, &address, 0, nil, &size, &value) == noErr else { return 0 }
    return Int(value)
}

private func realtimeIsVirtualDevice(_ deviceId: AudioDeviceID) -> Bool {
    let name = (realtimeDeviceName(deviceId) ?? "").lowercased()
    return name.contains("blackhole") || name.contains("loopback") || name.contains("soundflower") || name.contains("virtual")
}

private func realtimeTransportType(_ deviceId: AudioDeviceID) -> String {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyTransportType,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var value = UInt32(0)
    var size = UInt32(MemoryLayout<UInt32>.size)
    guard AudioObjectGetPropertyData(deviceId, &address, 0, nil, &size, &value) == noErr else { return "unknown" }
    switch value {
    case kAudioDeviceTransportTypeBuiltIn: return "built-in"
    case kAudioDeviceTransportTypeUSB: return "usb"
    case kAudioDeviceTransportTypeHDMI: return "hdmi"
    case kAudioDeviceTransportTypeAggregate: return "aggregate"
    case kAudioDeviceTransportTypeVirtual: return "virtual"
    default: return "unknown"
    }
}

private func realtimeIsAggregateDevice(_ deviceId: AudioDeviceID) -> Bool {
    realtimeTransportType(deviceId) == "aggregate"
}

private func realtimeLoopbackEligible(_ deviceId: AudioDeviceID, inputChannels: Int, outputChannels: Int) -> Bool {
    inputChannels > 0 && outputChannels > 0 && (
        realtimeIsVirtualDevice(deviceId) || realtimeTransportType(deviceId) == "virtual"
    )
}

/// 浏览器帧桥的原生处理会话：不绑定物理设备，使用手动渲染图逐块处理 Float32 数据。
final class RealtimeFrameBridge {
    private let stateLock = NSLock()
    private let renderLock = NSLock()
    private var engine: AVAudioEngine?
    private var instrument: AVAudioUnit?
    private var instrumentId = ""
    private var effects: [AVAudioUnit] = []
    private var effectIds: [String] = []
    private var sampleRate = 0.0
    private var channels = 0
    private var blockFrames = 0
    private var inputCount = 1
    private var sidechainTargetEffectId = ""
    private var pendingInput: [Float] = []
    private var pendingAuxInput: [Float] = []
    private var sourceReadFrames: [Int] = [0]
    private var underrunFrames: Int64 = 0
    private var framesProcessed: Int64 = 0
    private var processedPeak = 0.0
    private var lastProcessedAt = ""
    private var lastError = ""

    func status() -> [String: Any] {
        stateLock.lock()
        defer { stateLock.unlock() }
        return [
            "running": engine != nil,
            "mode": "websocket-block-au",
            "effectId": effectIds.first ?? "",
            "effectIds": effectIds,
            "instrumentId": instrumentId,
            "instrumentMode": instrument != nil,
            "pluginCount": effectIds.count + (instrument == nil ? 0 : 1),
            "sampleRate": sampleRate,
            "channelCount": channels,
            "blockFrames": blockFrames,
            "inputCount": inputCount,
            "sidechainInput": inputCount > 1,
            "sidechainTargetEffectId": sidechainTargetEffectId,
            "framesProcessed": framesProcessed,
            "underrunFrames": underrunFrames,
            "processedPeak": processedPeak,
            "lastProcessedAt": lastProcessedAt,
            "lastError": lastError,
        ]
    }

    func start(request: [String: Any]) throws -> [String: Any] {
        let instrumentSpec = request["instrument"] as? [String: Any]
        let pluginSpecs: [[String: Any]]
        if let plugins = request["plugins"] as? [[String: Any]], !plugins.isEmpty {
            pluginSpecs = plugins
        } else if let plugin = request["plugin"] as? [String: Any] {
            pluginSpecs = [plugin]
        } else if instrumentSpec != nil {
            pluginSpecs = []
        } else {
            throw AudioReturnError.message("浏览器帧桥缺少 AU 插件描述")
        }
        guard pluginSpecs.count <= 8 else {
            throw AudioReturnError.message("浏览器帧桥单次最多串联 8 个 AU")
        }
        guard pluginSpecs.allSatisfy(realtimeEffectIsAU) else {
            throw AudioReturnError.message("浏览器帧桥当前只支持 AU 插件")
        }
        let nextSampleRate = max(8_000, min(96_000, (request["sampleRate"] as? NSNumber)?.doubleValue ?? 48_000))
        let nextChannels = max(1, min(2, (request["channelCount"] as? NSNumber)?.intValue ?? 2))
        let nextBlockFrames = max(32, min(2048, (request["blockFrames"] as? NSNumber)?.intValue ?? 128))
        let nextInputCount = instrumentSpec == nil
            ? max(1, min(2, (request["inputCount"] as? NSNumber)?.intValue ?? ((request["sidechainInput"] as? Bool) == true ? 2 : 1)))
            : 0
        let requestedSidechainTargetId = (request["sidechainTargetEffectId"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let targetIndex = requestedSidechainTargetId.isEmpty
            ? 0
            : pluginSpecs.firstIndex { spec in
                let effectId = (spec["effectId"] as? String)
                    ?? (spec["pluginId"] as? String)
                    ?? (spec["id"] as? String)
                    ?? ""
                return effectId == requestedSidechainTargetId
            }
        if !requestedSidechainTargetId.isEmpty && targetIndex == nil {
            let available = pluginSpecs.map { spec in
                (spec["effectId"] as? String) ?? (spec["pluginId"] as? String) ?? (spec["id"] as? String) ?? ""
            }.joined(separator: ",")
            throw AudioReturnError.message("AU_SIDECHAIN_TARGET_MISSING: 未找到目标插件 \(requestedSidechainTargetId)，当前链：\(available)")
        }

        renderLock.lock()
        defer { renderLock.unlock() }
        stopLocked()

        if instrumentSpec != nil && nextInputCount > 0 {
            throw AudioReturnError.message("AU 音源帧桥不接受浏览器 PCM 输入")
        }
        if instrumentSpec != nil && !requestedSidechainTargetId.isEmpty {
            throw AudioReturnError.message("AU 音源实时链暂不支持辅助输入")
        }

        let format = AVAudioFormat(standardFormatWithSampleRate: nextSampleRate, channels: AVAudioChannelCount(nextChannels))!
        let nextEngine = AVAudioEngine()
        let source = instrumentSpec == nil
            ? AVAudioSourceNode(format: format) { [weak self] _, _, frameCount, audioBufferList in
                self?.fillSource(frameCount: Int(frameCount), audioBufferList: audioBufferList)
                return noErr
            }
            : nil
        let nextInstrument: AVAudioUnit? = try instrumentSpec.map { spec in
            let description = try realtimeComponentDescription(from: spec)
            guard description.componentType == kAudioUnitType_MusicDevice else {
                throw AudioReturnError.message("浏览器帧桥 instrument 只接受 aumu 类型")
            }
            let unit = try realtimeInstantiateAudioUnit(description)
            realtimeApplyParams(unit, params: spec["params"] as? [String: Any] ?? [:])
            guard unit.auAudioUnit.scheduleMIDIEventBlock != nil else {
                throw AudioReturnError.message("该 AU 音源没有提供 MIDI 事件输入")
            }
            return unit
        }
        let nextEffects = try pluginSpecs.map { plugin in
            let effect = try realtimeInstantiateAudioUnit(realtimeComponentDescription(from: plugin))
            realtimeApplyParams(effect, params: plugin["params"] as? [String: Any] ?? [:])
            return effect
        }
        if nextInputCount > 1 {
            let sidechainIndex = targetIndex ?? 0
            guard nextEffects.indices.contains(sidechainIndex),
                  nextEffects[sidechainIndex].auAudioUnit.inputBusses.count > 1 else {
                throw AudioReturnError.message("AU_SIDECHAIN_BUS_MISSING: 实时目标 AU 没有辅助输入 Bus")
            }
            let sidechainBus = nextEffects[sidechainIndex].auAudioUnit.inputBusses[1]
            sidechainBus.isEnabled = true
            guard sidechainBus.format.channelCount >= AVAudioChannelCount(nextChannels) else {
                throw AudioReturnError.message("AU_SIDECHAIN_CHANNEL_LAYOUT_UNSUPPORTED: 实时辅助输入通道不足")
            }
        }
        let auxiliarySource = nextInputCount > 1
            ? AVAudioSourceNode(format: format) { [weak self] _, _, frameCount, audioBufferList in
                self?.fillSource(frameCount: Int(frameCount), audioBufferList: audioBufferList, inputIndex: 1)
                return noErr
            }
            : nil
        if let source { nextEngine.attach(source) }
        if let nextInstrument { nextEngine.attach(nextInstrument) }
        if let auxiliarySource { nextEngine.attach(auxiliarySource) }
        for effect in nextEffects {
            nextEngine.attach(effect)
        }
        if let nextInstrument {
            if let firstEffect = nextEffects.first {
                nextEngine.connect(nextInstrument, to: firstEffect, format: nil)
            } else {
                nextEngine.connect(nextInstrument, to: nextEngine.mainMixerNode, format: nil)
            }
        } else if let source, let firstEffect = nextEffects.first {
            nextEngine.connect(source, to: firstEffect, format: format)
        }
        if let auxiliarySource {
            nextEngine.connect(auxiliarySource, to: nextEffects[targetIndex ?? 0], fromBus: 0, toBus: 1, format: format)
        }
        if nextEffects.count > 1 {
            for index in 0..<(nextEffects.count - 1) {
                nextEngine.connect(nextEffects[index], to: nextEffects[index + 1], format: format)
            }
        }
        if let lastEffect = nextEffects.last {
            nextEngine.connect(lastEffect, to: nextEngine.mainMixerNode, format: format)
        }
        try nextEngine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: AVAudioFrameCount(nextBlockFrames))
        nextEngine.prepare()
        do {
            try nextEngine.start()
        } catch {
            nextEngine.stop()
            nextEngine.reset()
            nextEngine.disableManualRenderingMode()
            throw AudioReturnError.message("启动浏览器 AU 帧桥失败：\(error.localizedDescription)")
        }

        let midiEvents = (request["midiEvents"] as? [[String: Any]] ?? []).compactMap { event -> (Int64, [UInt8])? in
            let sampleTime = max(0, Int64((event["sampleTime"] as? NSNumber)?.doubleValue ?? 0))
            let bytes = (event["data"] as? [Any] ?? []).compactMap { value -> UInt8? in
                guard let number = value as? NSNumber else { return nil }
                return UInt8(max(0, min(255, number.intValue)))
            }
            return bytes.isEmpty ? nil : (sampleTime, bytes)
        }.sorted { left, right in left.0 < right.0 }
        if let scheduleMIDI = nextInstrument?.auAudioUnit.scheduleMIDIEventBlock {
            for (sampleTime, bytes) in midiEvents {
                bytes.withUnsafeBufferPointer { pointer in
                    guard let baseAddress = pointer.baseAddress else { return }
                    scheduleMIDI(AUEventSampleTime(sampleTime), 0, bytes.count, baseAddress)
                }
            }
        }

        stateLock.lock()
        engine = nextEngine
        instrument = nextInstrument
        instrumentId = instrumentSpec.flatMap { spec in
            (spec["effectId"] as? String) ?? (spec["pluginId"] as? String) ?? (spec["id"] as? String)
        } ?? ""
        effects = nextEffects
        effectIds = pluginSpecs.enumerated().map { index, plugin in
            (plugin["effectId"] as? String)
                ?? (plugin["pluginId"] as? String)
                ?? (plugin["id"] as? String)
                ?? "browser-au-\(index + 1)"
        }
        sampleRate = nextSampleRate
        channels = nextChannels
        blockFrames = nextBlockFrames
        inputCount = nextInputCount
        sidechainTargetEffectId = requestedSidechainTargetId.isEmpty
            ? (pluginSpecs.indices.contains(targetIndex ?? 0) ? (pluginSpecs[targetIndex ?? 0]["effectId"] as? String ?? "") : "")
            : requestedSidechainTargetId
        pendingInput.removeAll(keepingCapacity: true)
        pendingAuxInput.removeAll(keepingCapacity: true)
        sourceReadFrames = Array(repeating: 0, count: nextInputCount)
        underrunFrames = 0
        framesProcessed = 0
        processedPeak = 0
        lastProcessedAt = ""
        lastError = ""
        stateLock.unlock()
        return status()
    }

    func updateParameters(request: [String: Any]) throws -> [String: Any] {
        guard let params = request["params"] as? [String: Any] else {
            throw AudioReturnError.message("浏览器 AU 帧桥参数请求缺少 params")
        }
        renderLock.lock()
        defer { renderLock.unlock() }
        stateLock.lock()
        let currentEffects = effects
        let currentEffectIds = effectIds
        let currentInstrument = instrument
        let currentInstrumentId = instrumentId
        let running = engine != nil
        stateLock.unlock()
        guard running, !currentEffects.isEmpty || currentInstrument != nil else {
            throw AudioReturnError.message("浏览器 AU 帧桥尚未启动")
        }
        if let effectId = request["effectId"] as? String {
            if effectId == currentInstrumentId, let currentInstrument {
                realtimeApplyParams(currentInstrument, params: params)
                return status()
            }
            guard let effectIndex = currentEffectIds.firstIndex(of: effectId) else {
                throw AudioReturnError.message("浏览器 AU 帧桥未找到目标插件：\(effectId)")
            }
            realtimeApplyParams(currentEffects[effectIndex], params: params)
        } else if currentEffects.count == 1 && currentInstrument == nil {
            realtimeApplyParams(currentEffects[0], params: params)
        } else if currentEffects.isEmpty, let currentInstrument {
            realtimeApplyParams(currentInstrument, params: params)
        } else {
            throw AudioReturnError.message("多 AU 帧桥参数更新需要 effectId")
        }
        return status()
    }

    func process(input: Data, frameCount: Int, inputChannels: Int, inputCount: Int) throws -> Data {
        guard frameCount > 0 else { throw AudioReturnError.message("浏览器 AU 帧桥收到空音频块") }
        renderLock.lock()
        defer { renderLock.unlock() }
        stateLock.lock()
        let currentEngine = engine
        let currentChannels = channels
        let currentRate = sampleRate
        let maxFrames = blockFrames
        let currentInputCount = self.inputCount
        stateLock.unlock()
        guard let currentEngine, currentChannels > 0 else {
            throw AudioReturnError.message("浏览器 AU 帧桥尚未启动")
        }
        guard inputChannels == currentChannels else {
            throw AudioReturnError.message("浏览器 AU 帧桥通道数不匹配：收到 \(inputChannels)，需要 \(currentChannels)")
        }
        guard inputCount == currentInputCount else {
            throw AudioReturnError.message("浏览器 AU 帧桥输入 Bus 数不匹配：收到 \(inputCount)，需要 \(currentInputCount)")
        }
        guard frameCount <= maxFrames else {
            throw AudioReturnError.message("浏览器 AU 帧桥音频块过大：收到 \(frameCount)，上限 \(maxFrames)")
        }
        let expectedBytes = frameCount * inputChannels * inputCount * MemoryLayout<Float>.size
        guard input.count == expectedBytes else {
            throw AudioReturnError.message("浏览器 AU 帧桥 Float32 数据长度不匹配")
        }
        let samples = input.withUnsafeBytes { rawBuffer in
            Array(rawBuffer.bindMemory(to: Float.self))
        }
        let samplesPerInput = frameCount * inputChannels
        stateLock.lock()
        pendingInput = Array(samples.prefix(samplesPerInput))
        pendingAuxInput = inputCount > 1
            ? Array(samples.dropFirst(samplesPerInput).prefix(samplesPerInput))
            : []
        sourceReadFrames = Array(repeating: 0, count: inputCount)
        stateLock.unlock()

        guard let output = AVAudioPCMBuffer(pcmFormat: currentEngine.manualRenderingFormat, frameCapacity: AVAudioFrameCount(frameCount)) else {
            throw AudioReturnError.message("无法创建浏览器 AU 帧桥输出缓冲")
        }
        do {
            let renderStatus = try currentEngine.renderOffline(AVAudioFrameCount(frameCount), to: output)
            guard renderStatus == .success else {
                throw AudioReturnError.message("浏览器 AU 帧桥逐块渲染失败：\(renderStatus.rawValue)")
            }
        } catch {
            recordFailure(error.localizedDescription)
            throw error
        }
        let outputData = interleavedFloatData(from: output, channels: currentChannels, frames: frameCount)
        let peak = peakOfInterleavedFloatData(outputData)
        stateLock.lock()
        framesProcessed += Int64(frameCount)
        processedPeak = max(processedPeak, peak)
        lastProcessedAt = ISO8601DateFormatter().string(from: Date())
        stateLock.unlock()
        _ = currentRate
        return outputData
    }

    func stop() {
        renderLock.lock()
        stopLocked()
        renderLock.unlock()
    }

    func recordFailure(_ message: String) {
        stateLock.lock()
        lastError = message
        stateLock.unlock()
    }

    private func stopLocked() {
        stateLock.lock()
        let currentEngine = engine
        engine = nil
        effects.removeAll()
        instrument = nil
        instrumentId = ""
        effectIds.removeAll()
        sampleRate = 0
        channels = 0
        blockFrames = 0
        inputCount = 1
        sidechainTargetEffectId = ""
        pendingInput.removeAll(keepingCapacity: true)
        pendingAuxInput.removeAll(keepingCapacity: true)
        sourceReadFrames = [0]
        framesProcessed = 0
        underrunFrames = 0
        processedPeak = 0
        lastProcessedAt = ""
        stateLock.unlock()
        currentEngine?.stop()
        currentEngine?.reset()
        currentEngine?.disableManualRenderingMode()
    }

    private func fillSource(frameCount: Int, audioBufferList: UnsafeMutablePointer<AudioBufferList>, inputIndex: Int = 0) {
        let buffers = UnsafeMutableAudioBufferListPointer(audioBufferList)
        stateLock.lock()
        let input = inputIndex == 1 ? pendingAuxInput : pendingInput
        let sourceIndex = sourceReadFrames.indices.contains(inputIndex) ? inputIndex : 0
        let startFrame = sourceReadFrames[sourceIndex]
        let channelCount = channels
        let availableFrames = channelCount > 0 ? input.count / channelCount : 0
        let available = max(0, min(frameCount, availableFrames - startFrame))
        sourceReadFrames[sourceIndex] += frameCount
        if available < frameCount { underrunFrames += Int64(frameCount - available) }
        stateLock.unlock()

        for bufferIndex in 0..<buffers.count {
            guard let data = buffers[bufferIndex].mData else { continue }
            let output = data.assumingMemoryBound(to: Float.self)
            if buffers.count == 1 && channelCount > 1 {
                for frame in 0..<frameCount {
                    for channel in 0..<channelCount {
                        let sampleIndex = frame * channelCount + channel
                        output[sampleIndex] = frame < available ? input[(startFrame + frame) * channelCount + channel] : 0
                    }
                }
            } else {
                let channel = min(bufferIndex, max(0, channelCount - 1))
                for frame in 0..<frameCount {
                    output[frame] = frame < available ? input[(startFrame + frame) * channelCount + channel] : 0
                }
            }
        }
    }

    private func interleavedFloatData(from buffer: AVAudioPCMBuffer, channels: Int, frames: Int) -> Data {
        var samples = [Float](repeating: 0, count: frames * channels)
        if let channelData = buffer.floatChannelData {
            for frame in 0..<frames {
                for channel in 0..<channels {
                    samples[frame * channels + channel] = channelData[channel][frame]
                }
            }
        } else {
            let buffers = UnsafeMutableAudioBufferListPointer(buffer.mutableAudioBufferList)
            if let data = buffers.first?.mData?.assumingMemoryBound(to: Float.self) {
                let copyCount = min(samples.count, frames * channels)
                samples.withUnsafeMutableBufferPointer { destination in
                    destination.baseAddress?.update(from: data, count: copyCount)
                }
            }
        }
        return samples.withUnsafeBytes { Data($0) }
    }

    private func peakOfInterleavedFloatData(_ data: Data) -> Double {
        let samples = data.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
        return samples.reduce(0) { max($0, abs(Double($1))) }
    }
}
