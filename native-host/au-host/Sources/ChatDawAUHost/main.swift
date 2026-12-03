import AudioToolbox
import AVFoundation
import ChatDawSyntheticAux
import Foundation
import Network

let hostVersion = "0.1.0"
let port = UInt16(ProcessInfo.processInfo.environment["CHATDAW_AU_HOST_PORT"] ?? "8799") ?? 8799
let auFlagHasCFNameString: UInt32 = 1 << 27
let pluginCacheQueue = DispatchQueue(label: "chatdaw.au-host.plugin-cache")
var pluginCache: [[String: Any]]?

enum HostError: Error, LocalizedError {
    case message(String)

    var errorDescription: String? {
        switch self {
        case .message(let value): return value
        }
    }
}

enum AUParamUnit {
    static let indexed: UInt32 = 1
    static let boolean: UInt32 = 2
    static let percent: UInt32 = 3
    static let seconds: UInt32 = 4
    static let hertz: UInt32 = 8
    static let decibels: UInt32 = 13
    static let bpm: UInt32 = 22
    static let milliseconds: UInt32 = 24
}

if CommandLine.arguments.contains("--scan-au") {
    writeJsonAndExit(["plugins": enumerateAudioUnitEffects(), "format": "AU"])
}

if CommandLine.arguments.count >= 4 && CommandLine.arguments[1] == "--render-au" {
    do {
        let requestData = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))
        let request = try parseJsonObject(requestData)
        let result = try renderAudioUnitOffline(request)
        try writeJsonFile(result, to: CommandLine.arguments[3])
        exit(0)
    } catch {
        try? writeJsonFile([
            "error": "AU 渲染子进程失败",
            "detail": error.localizedDescription
        ], to: CommandLine.arguments[3])
        exit(1)
    }
}

if CommandLine.arguments.count >= 4 && CommandLine.arguments[1] == "--render-instrument-au" {
    do {
        let requestData = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))
        let request = try parseJsonObject(requestData)
        let result = try renderAudioUnitInstrument(request)
        try writeJsonFile(result, to: CommandLine.arguments[3])
        exit(0)
    } catch {
        try? writeJsonFile([
            "error": "AU 音源渲染子进程失败",
            "detail": error.localizedDescription
        ], to: CommandLine.arguments[3])
        exit(1)
    }
}

if CommandLine.arguments.count >= 4 && CommandLine.arguments[1] == "--probe-au" {
    do {
        let requestData = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))
        let request = try parseJsonObject(requestData)
        try writeJsonFile(probeAudioUnit(request), to: CommandLine.arguments[3])
        exit(0)
    } catch {
        try? writeJsonFile([
            "error": "AU 探测子进程失败",
            "detail": error.localizedDescription
        ], to: CommandLine.arguments[3])
        exit(1)
    }
}

if CommandLine.arguments.count >= 4 && CommandLine.arguments[1] == "--sidechain-selftest-au" {
    do {
        let requestData = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))
        let request = try parseJsonObject(requestData)
        let result = try runAUSidechainSelfTest(request)
        try writeJsonFile(result, to: CommandLine.arguments[3])
        exit(0)
    } catch {
        try? writeJsonFile([
            "error": "AU Sidechain 自检子进程失败",
            "detail": error.localizedDescription
        ], to: CommandLine.arguments[3])
        exit(1)
    }
}

if CommandLine.arguments.contains("--synthetic-aux-render-selftest") {
    do {
        registerChatDawSyntheticAuxAudioUnit()
        let result = try runSyntheticAuxRenderSelfTest()
        let data = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
        print(String(decoding: data, as: UTF8.self))
        exit((result["ok"] as? Bool) == true ? 0 : 1)
    } catch {
        let output: [String: Any] = ["ok": false, "error": error.localizedDescription]
        let data = try? JSONSerialization.data(withJSONObject: output, options: [.sortedKeys])
        print(String(decoding: data ?? Data("{\"ok\":false}".utf8), as: UTF8.self))
        exit(1)
    }
}

let listener = try NWListener(using: .tcp, on: NWEndpoint.Port(rawValue: port)!)
listener.newConnectionHandler = { connection in
    connection.start(queue: .global())
    receiveRequest(on: connection)
}

listener.start(queue: .global())
print("ChatDaw AU host -> http://127.0.0.1:\(port)")
RunLoop.main.run()

func receiveRequest(on connection: NWConnection) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 1_048_576) { data, _, _, error in
        if let error {
            sendJson(connection, status: 500, body: ["error": "读取请求失败", "detail": error.localizedDescription])
            return
        }

        guard let data, let request = String(data: data, encoding: .utf8) else {
            sendJson(connection, status: 400, body: ["error": "请求为空或编码无效"])
            return
        }

        let firstLine = request.split(separator: "\r\n", maxSplits: 1).first ?? ""
        let parts = firstLine.split(separator: " ")
        let method = parts.count > 0 ? String(parts[0]) : ""
        let path = parts.count > 1 ? String(parts[1]) : ""

        let body = httpBody(from: data)
        route(method: method, path: path, body: body, connection: connection)
    }
}

func route(method: String, path: String, body: Data, connection: NWConnection) {
    if method == "GET" && path == "/health" {
        sendJson(connection, status: 200, body: [
            "ok": true,
            "connected": true,
            "audioReady": true,
            "kind": "au-host",
            "name": "ChatDaw AU Host",
            "version": hostVersion,
            "supportedFormats": ["AU"],
            "renderIsolation": "child-process",
            "renderTimeoutSec": 90,
            "offlineParameterAutomation": true,
            "guiReady": false,
            "sidechainSelfTest": "av-audio-engine-multi-input-manual-offline",
            "note": "当前版本支持 AU 效果器与音源枚举、参数枚举、MIDI 音源离线渲染、多 AU 插件链离线渲染和子进程渲染隔离；GUI 由独立 AU GUI Host 提供。"
        ])
        return
    }

    if method == "GET" && path == "/plugins" {
        sendJson(connection, status: 200, body: [
            "plugins": cachedAudioUnitEffects(),
            "format": "AU"
        ])
        return
    }

    if method == "POST" && path == "/render" {
        do {
            let request = try parseJsonObject(body)
            let result = try renderAudioUnitOfflineInChild(request)
            sendJson(connection, status: 200, body: result)
        } catch {
            sendJson(connection, status: 500, body: [
                "error": "AU 离线渲染失败",
                "detail": error.localizedDescription
            ])
        }
        return
    }

    if method == "POST" && path == "/render-instrument" {
        do {
            let request = try parseJsonObject(body)
            let result = try renderAudioUnitInstrumentInChild(request)
            sendJson(connection, status: 200, body: result)
        } catch {
            sendJson(connection, status: 500, body: [
                "error": "AU 音源离线渲染失败",
                "detail": error.localizedDescription
            ])
        }
        return
    }

    if method == "POST" && path == "/probe" {
        do {
            let request = try parseJsonObject(body)
            sendJson(connection, status: 200, body: try probeAudioUnitInChild(request))
        } catch {
            sendJson(connection, status: 500, body: [
                "error": "AU 探测失败",
                "detail": error.localizedDescription
            ])
        }
        return
    }

    if method == "POST" && path == "/sidechain/self-test" {
        do {
            let request = try parseJsonObject(body)
            sendJson(connection, status: 200, body: try runAUSidechainSelfTestInChild(request))
        } catch {
            sendJson(connection, status: 500, body: [
                "error": "AU Sidechain 自检失败",
                "detail": error.localizedDescription
            ])
        }
        return
    }

    sendJson(connection, status: 404, body: ["error": "接口不存在"])
}

func httpBody(from data: Data) -> Data {
    let separator = Data("\r\n\r\n".utf8)
    guard let range = data.range(of: separator) else { return Data() }
    return data.subdata(in: range.upperBound..<data.endIndex)
}

func parseJsonObject(_ data: Data) throws -> [String: Any] {
    guard !data.isEmpty else { throw HostError.message("请求体为空") }
    guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
        throw HostError.message("请求体不是 JSON object")
    }
    return object
}

func writeJsonFile(_ body: [String: Any], to filePath: String) throws {
    let payload = try JSONSerialization.data(withJSONObject: body, options: [])
    try payload.write(to: URL(fileURLWithPath: filePath))
}

func renderAudioUnitOfflineInChild(_ request: [String: Any]) throws -> [String: Any] {
    let dir = URL(fileURLWithPath: NSTemporaryDirectory())
        .appendingPathComponent("chatdaw-au-render-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let requestURL = dir.appendingPathComponent("request.json")
    let responseURL = dir.appendingPathComponent("response.json")
    defer {
        try? FileManager.default.removeItem(at: dir)
    }

    try writeJsonFile(request, to: requestURL.path)

    let process = Process()
    process.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
    process.arguments = ["--render-au", requestURL.path, responseURL.path]
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice

    try process.run()
    let semaphore = DispatchSemaphore(value: 0)
    DispatchQueue.global().async {
        process.waitUntilExit()
        semaphore.signal()
    }
    if semaphore.wait(timeout: .now() + 90) == .timedOut {
        process.terminate()
        throw HostError.message("AU 渲染子进程超时")
    }

    let responseData = (try? Data(contentsOf: responseURL)) ?? Data()
    let response = (try? parseJsonObject(responseData)) ?? [:]
    guard process.terminationStatus == 0 else {
        let detail = response["detail"] as? String ?? response["error"] as? String ?? "子进程退出码 \(process.terminationStatus)"
        throw HostError.message(detail)
    }
    return response
}

func renderAudioUnitInstrumentInChild(_ request: [String: Any]) throws -> [String: Any] {
    let dir = URL(fileURLWithPath: NSTemporaryDirectory())
        .appendingPathComponent("chatdaw-au-instrument-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let requestURL = dir.appendingPathComponent("request.json")
    let responseURL = dir.appendingPathComponent("response.json")
    defer { try? FileManager.default.removeItem(at: dir) }

    try writeJsonFile(request, to: requestURL.path)
    let process = Process()
    process.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
    process.arguments = ["--render-instrument-au", requestURL.path, responseURL.path]
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
    let semaphore = DispatchSemaphore(value: 0)
    process.terminationHandler = { _ in semaphore.signal() }
    guard semaphore.wait(timeout: .now() + 90) != .timedOut else {
        process.terminate()
        throw HostError.message("AU 音源渲染子进程超时")
    }
    let responseData = (try? Data(contentsOf: responseURL)) ?? Data()
    let response = (try? parseJsonObject(responseData)) ?? [:]
    guard process.terminationStatus == 0 else {
        let detail = response["detail"] as? String ?? response["error"] as? String ?? "子进程退出码 \(process.terminationStatus)"
        throw HostError.message(detail)
    }
    return response
}

func probeAudioUnitInChild(_ request: [String: Any]) throws -> [String: Any] {
    let dir = URL(fileURLWithPath: NSTemporaryDirectory())
        .appendingPathComponent("chatdaw-au-probe-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let requestURL = dir.appendingPathComponent("request.json")
    let responseURL = dir.appendingPathComponent("response.json")
    defer { try? FileManager.default.removeItem(at: dir) }

    try writeJsonFile(request, to: requestURL.path)
    let process = Process()
    process.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
    process.arguments = ["--probe-au", requestURL.path, responseURL.path]
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
    let semaphore = DispatchSemaphore(value: 0)
    process.terminationHandler = { _ in semaphore.signal() }
    guard semaphore.wait(timeout: .now() + 20) != .timedOut else {
        process.terminate()
        throw HostError.message("AU 探测超时")
    }
    guard let data = try? Data(contentsOf: responseURL),
          let response = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
        throw HostError.message("AU 探测没有返回结果")
    }
    if let detail = response["detail"] as? String {
        throw HostError.message(detail)
    }
    return response
}

func runAUSidechainSelfTestInChild(_ request: [String: Any]) throws -> [String: Any] {
    let dir = URL(fileURLWithPath: NSTemporaryDirectory())
        .appendingPathComponent("chatdaw-au-sidechain-selftest-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let requestURL = dir.appendingPathComponent("request.json")
    let responseURL = dir.appendingPathComponent("response.json")
    defer { try? FileManager.default.removeItem(at: dir) }

    try writeJsonFile(request, to: requestURL.path)
    let process = Process()
    process.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
    process.arguments = ["--sidechain-selftest-au", requestURL.path, responseURL.path]
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
    let semaphore = DispatchSemaphore(value: 0)
    process.terminationHandler = { _ in semaphore.signal() }
    guard semaphore.wait(timeout: .now() + 20) != .timedOut else {
        process.terminate()
        throw HostError.message("AU Sidechain 自检超时")
    }
    guard let data = try? Data(contentsOf: responseURL),
          let response = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
        throw HostError.message("AU Sidechain 自检没有返回结果")
    }
    if let detail = response["detail"] as? String {
        throw HostError.message(detail)
    }
    return response
}

func probeAudioUnit(_ request: [String: Any]) throws -> [String: Any] {
    let description = try audioComponentDescription(from: request)
    if description.componentType == kAudioUnitType_MusicEffect {
        return try probeRawAudioUnit(description)
    }
    let unit = try instantiateAudioUnit(description)
    return [
        "ok": true,
        "inputBuses": audioUnitBusInfo(unit.auAudioUnit.inputBusses, direction: "input"),
        "outputBuses": audioUnitBusInfo(unit.auAudioUnit.outputBusses, direction: "output"),
        "parameters": audioUnitParametersForInstance(unit.audioUnit)
    ]
}

func probeRawAudioUnit(_ description: AudioComponentDescription) throws -> [String: Any] {
    var mutableDescription = description
    guard let component = AudioComponentFindNext(nil, &mutableDescription) else {
        throw HostError.message("找不到指定 Music Effect AudioComponent")
    }
    var instance: AudioComponentInstance?
    let createStatus = AudioComponentInstanceNew(component, &instance)
    guard createStatus == noErr, let instance else {
        throw HostError.message("Music Effect AudioComponent 实例化失败：\(createStatus)")
    }
    defer { AudioComponentInstanceDispose(instance) }

    return [
        "ok": true,
        "probeMode": "raw-audio-unit",
        "inputBuses": rawAudioUnitBusInfo(instance, scope: kAudioUnitScope_Input, direction: "input"),
        "outputBuses": rawAudioUnitBusInfo(instance, scope: kAudioUnitScope_Output, direction: "output"),
        "parameters": audioUnitParametersForInstance(instance)
    ]
}

func rawAudioUnitBusInfo(_ instance: AudioComponentInstance, scope: AudioUnitScope, direction: String) -> [[String: Any]] {
    var count: UInt32 = 0
    var countSize = UInt32(MemoryLayout<UInt32>.size)
    guard AudioUnitGetProperty(
        instance,
        kAudioUnitProperty_ElementCount,
        scope,
        0,
        &count,
        &countSize
    ) == noErr else {
        return []
    }

    return (0..<Int(count)).map { index in
        var format = AudioStreamBasicDescription()
        var formatSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        let formatStatus = AudioUnitGetProperty(
            instance,
            kAudioUnitProperty_StreamFormat,
            scope,
            AudioUnitElement(index),
            &format,
            &formatSize
        )
        let channels = formatStatus == noErr ? Int(format.mChannelsPerFrame) : 0
        return [
            "index": index,
            "id": "au:\(direction):\(index)",
            "name": index == 0 ? "主输入/输出 Bus" : "辅助输入/输出 Bus \(index + 1)",
            "channelCount": channels,
            "busType": index == 0 ? "main" : "aux"
        ]
    }
}

func audioUnitBusInfo(_ buses: AUAudioUnitBusArray, direction: String) -> [[String: Any]] {
    var result: [[String: Any]] = []
    for index in 0..<buses.count {
        let bus = buses[index]
        let defaultName = direction == "input" ? "输入 Bus \(index + 1)" : "输出 Bus \(index + 1)"
        let busName = (bus.name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let info: [String: Any] = [
            "index": index,
            "id": "au:\(direction):\(index)",
            "name": busName.isEmpty ? defaultName : busName,
            "channelCount": Int(bus.format.channelCount),
            "busType": index == 0 ? "main" : "aux"
        ]
        result.append(info)
    }
    return result
}

private struct AUMultiInputMeter {
    let rms: Double
    let peak: Double
    let framesRendered: Int
    let auxBusEnabled: Bool
}

func runAUSidechainSelfTest(_ request: [String: Any]) throws -> [String: Any] {
    let sampleRate = max(8_000, request["sampleRate"].flatMap { numericValue($0) } ?? 44_100)
    let requestedFrames = request["frames"].flatMap { numericValue($0) }.map(Int.init) ?? 4_096
    let frames = min(16_384, max(1_024, requestedFrames))
    let silent = try renderAUMultiInputPass(sampleRate: sampleRate, frames: frames, auxLevel: 0)
    let active = try renderAUMultiInputPass(sampleRate: sampleRate, frames: frames, auxLevel: 0.55)
    let difference = max(0, active.rms - silent.rms)

    return [
        "ok": true,
        "mode": "av-audio-engine-multi-input-manual-offline",
        "sampleRate": sampleRate,
        "framesRequested": frames,
        "silentAuxRms": silent.rms,
        "activeAuxRms": active.rms,
        "activeAuxPeak": active.peak,
        "rmsDifference": difference,
        "silentFramesRendered": silent.framesRendered,
        "activeFramesRendered": active.framesRendered,
        "auxBusEnabled": silent.auxBusEnabled && active.auxBusEnabled,
        "auxAudible": active.peak >= 0.05 && difference >= 0.05
    ]
}

private func renderAUMultiInputPass(sampleRate: Double, frames: Int, auxLevel: Float) throws -> AUMultiInputMeter {
    guard let format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 2) else {
        throw HostError.message("无法创建 AU Sidechain 自检音频格式")
    }

    let engine = AVAudioEngine()
    let mainPlayer = AVAudioPlayerNode()
    let auxPlayer = AVAudioPlayerNode()
    let mixer = AVAudioMixerNode()
    engine.attach(mainPlayer)
    engine.attach(auxPlayer)
    engine.attach(mixer)
    engine.connect(mainPlayer, to: mixer, fromBus: 0, toBus: 0, format: format)
    engine.connect(auxPlayer, to: mixer, fromBus: 0, toBus: 1, format: format)
    guard mixer.numberOfInputs > 1 else {
        throw HostError.message("AU Sidechain 自检无法分配辅助输入 Bus")
    }
    engine.connect(mixer, to: engine.mainMixerNode, format: format)

    try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: 512)
    defer {
        mainPlayer.stop()
        auxPlayer.stop()
        engine.stop()
        engine.disableManualRenderingMode()
    }

    let mainBuffer = try makeAUSelfTestBuffer(format: format, frames: frames, level: 0)
    let auxBuffer = try makeAUSelfTestBuffer(format: format, frames: frames, level: auxLevel)
    guard let output = AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat, frameCapacity: 512) else {
        throw HostError.message("无法创建 AU Sidechain 自检输出缓冲区")
    }

    try engine.start()
    mainPlayer.scheduleBuffer(mainBuffer, at: nil, options: [])
    auxPlayer.scheduleBuffer(auxBuffer, at: nil, options: [])
    mainPlayer.play()
    auxPlayer.play()

    var sum: Double = 0
    var peak: Double = 0
    var renderedFrames = 0
    while renderedFrames < frames {
        let count = AVAudioFrameCount(min(512, frames - renderedFrames))
        let status = try engine.renderOffline(count, to: output)
        switch status {
        case .success:
            guard let samples = output.floatChannelData else {
                throw HostError.message("AU Sidechain 自检输出不是 Float32")
            }
            let channelCount = Int(output.format.channelCount)
            let frameLength = Int(output.frameLength)
            for channel in 0..<channelCount {
                for frame in 0..<frameLength {
                    let value = Double(samples[channel][frame])
                    sum += value * value
                    peak = max(peak, abs(value))
                }
            }
            renderedFrames += frameLength
        case .cannotDoInCurrentContext:
            continue
        case .insufficientDataFromInputNode:
            throw HostError.message("AU Sidechain 自检辅助输入提前耗尽")
        case .error:
            throw HostError.message("AU Sidechain 自检离线渲染返回错误")
        @unknown default:
            throw HostError.message("AU Sidechain 自检出现未知离线渲染状态")
        }
    }

    let sampleCount = max(1, renderedFrames * Int(output.format.channelCount))
    return AUMultiInputMeter(
        rms: sqrt(sum / Double(sampleCount)),
        peak: peak,
        framesRendered: renderedFrames,
        auxBusEnabled: mixer.numberOfInputs > 1
    )
}

private func makeAUSelfTestBuffer(
    format: AVAudioFormat,
    frames: Int,
    level: Float
) throws -> AVAudioPCMBuffer {
    guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)),
          let samples = buffer.floatChannelData
    else {
        throw HostError.message("无法创建 AU Sidechain 自检输入缓冲区")
    }
    buffer.frameLength = AVAudioFrameCount(frames)
    let channelCount = Int(format.channelCount)
    for frame in 0..<frames {
        let value = Float(sin(Double(frame) * .pi * 2 * 220 / format.sampleRate)) * level
        for channel in 0..<channelCount {
            samples[channel][frame] = value
        }
    }
    return buffer
}

private struct SyntheticAuxAudioMeter {
    let rms: Double
    let peak: Double
    let frames: Int
}

func runSyntheticAuxRenderSelfTest() throws -> [String: Any] {
    let format = try makeSyntheticAuxFormat()
    let frames = 4_096
    let directory = URL(fileURLWithPath: NSTemporaryDirectory())
        .appendingPathComponent("chatdaw-au-host-aux-render-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }

    let mainURL = directory.appendingPathComponent("main.wav")
    let silentAuxURL = directory.appendingPathComponent("aux-silent.wav")
    let activeAuxURL = directory.appendingPathComponent("aux-active.wav")
    let silentOutputURL = directory.appendingPathComponent("output-silent.wav")
    let activeOutputURL = directory.appendingPathComponent("output-active.wav")
    try writeSyntheticAuxFile(to: mainURL, format: format, frames: frames, level: 0.4)
    try writeSyntheticAuxFile(to: silentAuxURL, format: format, frames: frames, level: 0)
    try writeSyntheticAuxFile(to: activeAuxURL, format: format, frames: frames, level: 0.55)

    let pluginId = "native:au:cdwt:caux"
    let effectId = "synthetic-aux-render"
    let chain: [[String: Any]] = [[
        "effectId": effectId,
        "pluginId": pluginId,
        "provider": "native:au",
        "format": "AU",
        "componentType": "aufx",
        "componentSubType": "caux",
        "componentManufacturer": "cdwt",
        "params": [:]
    ]]

    let silentResponse = try renderAudioUnitOffline([
        "input": ["path": mainURL.path],
        "output": ["path": silentOutputURL.path],
        "chain": chain,
        "sidechainInput": ["path": silentAuxURL.path],
        "sidechainTargetEffectId": effectId,
        "sampleRate": format.sampleRate,
        "durationSec": Double(frames) / format.sampleRate
    ])
    let activeResponse = try renderAudioUnitOffline([
        "input": ["path": mainURL.path],
        "output": ["path": activeOutputURL.path],
        "chain": chain,
        "sidechainInput": ["path": activeAuxURL.path],
        "sidechainTargetEffectId": effectId,
        "sampleRate": format.sampleRate,
        "durationSec": Double(frames) / format.sampleRate
    ])
    let silent = try measureSyntheticAuxFile(at: silentOutputURL, limitFrames: frames)
    let active = try measureSyntheticAuxFile(at: activeOutputURL, limitFrames: frames)
    let difference = max(0, silent.rms - active.rms)
    let injected = (silentResponse["sidechainInjected"] as? Bool ?? false)
        && (activeResponse["sidechainInjected"] as? Bool ?? false)
    return [
        "ok": injected && silent.frames == active.frames && difference > 0.05,
        "mode": "ChatDawAUHost.renderAudioUnitOffline -> 合成 AU 双输入 Sidechain",
        "pluginId": pluginId,
        "inputBuses": 2,
        "frames": active.frames,
        "silentAuxRms": silent.rms,
        "activeAuxRms": active.rms,
        "rmsDifference": difference,
        "sidechainInjected": injected,
        "silentTargetPluginId": silentResponse["sidechainTargetPluginId"] ?? "",
        "activeTargetPluginId": activeResponse["sidechainTargetPluginId"] ?? ""
    ]
}

private func makeSyntheticAuxFormat() throws -> AVAudioFormat {
    guard let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 2) else {
        throw HostError.message("无法创建合成 Aux 宿主验收音频格式")
    }
    return format
}

private func writeSyntheticAuxFile(
    to url: URL,
    format: AVAudioFormat,
    frames: Int,
    level: Float
) throws {
    let file = try AVAudioFile(forWriting: url, settings: audioFileSettings(for: format))
    let buffer = try makeAUSelfTestBuffer(format: format, frames: frames, level: level)
    try file.write(from: buffer)
}

private func measureSyntheticAuxFile(at url: URL, limitFrames: Int) throws -> SyntheticAuxAudioMeter {
    let file = try AVAudioFile(forReading: url)
    guard let buffer = AVAudioPCMBuffer(
        pcmFormat: file.processingFormat,
        frameCapacity: AVAudioFrameCount(min(limitFrames, 4_096))
    ) else {
        throw HostError.message("无法创建合成 Aux 输出测量缓冲区")
    }
    var frames = 0
    var sum: Double = 0
    var peak: Double = 0
    while frames < limitFrames {
        let requested = AVAudioFrameCount(min(limitFrames - frames, Int(buffer.frameCapacity)))
        try file.read(into: buffer, frameCount: requested)
        guard buffer.frameLength > 0 else { break }
        guard let samples = buffer.floatChannelData else {
            throw HostError.message("合成 Aux 输出不是 Float32")
        }
        let frameLength = Int(buffer.frameLength)
        for channel in 0..<Int(buffer.format.channelCount) {
            for frame in 0..<frameLength {
                let value = Double(samples[channel][frame])
                sum += value * value
                peak = max(peak, abs(value))
            }
        }
        frames += frameLength
    }
    let sampleCount = max(1, frames * Int(file.processingFormat.channelCount))
    return SyntheticAuxAudioMeter(rms: sqrt(sum / Double(sampleCount)), peak: peak, frames: frames)
}

private func audioFileSettings(for format: AVAudioFormat) -> [String: Any] {
    var settings = format.settings
    settings[AVLinearPCMIsNonInterleaved] = false
    return settings
}

func renderAudioUnitInstrument(_ request: [String: Any]) throws -> [String: Any] {
    guard
        let instrument = request["instrument"] as? [String: Any],
        let output = request["output"] as? [String: Any],
        let outputPath = output["path"] as? String
    else {
        throw HostError.message("缺少 instrument 或 output.path")
    }
    let description = try audioComponentDescription(from: instrument)
    guard description.componentType == kAudioUnitType_MusicDevice else {
        throw HostError.message("当前接口只接受 aumu 类型的 AU 音源")
    }

    let sampleRate = max(8_000, min(192_000, numericValue(request["sampleRate"] ?? 44_100) ?? 44_100))
    let channels = max(1, min(2, Int(numericValue(request["channels"] ?? 2) ?? 2)))
    let durationSec = max(0.1, min(3_600, numericValue(request["durationSec"] ?? 4) ?? 4))
    guard let outputFormat = AVAudioFormat(
        standardFormatWithSampleRate: sampleRate,
        channels: AVAudioChannelCount(channels)
    ) else {
        throw HostError.message("无法创建 AU 音源输出格式")
    }

    let unit = try instantiateAudioUnit(description)
    applyAudioUnitParams(unit, params: instrument["params"] as? [String: Any] ?? [:])
    guard let scheduleMIDI = unit.auAudioUnit.scheduleMIDIEventBlock else {
        throw HostError.message("该 AU 音源没有提供 MIDI 事件输入")
    }

    let outputURL = URL(fileURLWithPath: outputPath)
    try? FileManager.default.removeItem(at: outputURL)
    let engine = AVAudioEngine()
    engine.attach(unit)
    engine.connect(unit, to: engine.mainMixerNode, format: nil)
    try engine.enableManualRenderingMode(.offline, format: outputFormat, maximumFrameCount: 4096)
    let outputFile = try AVAudioFile(forWriting: outputURL, settings: audioFileSettings(for: outputFormat))
    guard let buffer = AVAudioPCMBuffer(
        pcmFormat: engine.manualRenderingFormat,
        frameCapacity: engine.manualRenderingMaximumFrameCount
    ) else {
        throw HostError.message("无法创建 AU 音源离线渲染缓冲区")
    }

    try engine.start()
    let rawEvents = request["midiEvents"] as? [[String: Any]] ?? []
    let events = rawEvents.compactMap { event -> (Int64, [UInt8])? in
        let sampleTime = max(0, Int64(numericValue(event["sampleTime"] ?? 0) ?? 0))
        let values = (event["data"] as? [Any] ?? []).compactMap(numericValue).map {
            UInt8(max(0, min(255, Int($0))))
        }
        return values.isEmpty ? nil : (sampleTime, values)
    }.sorted { left, right in left.0 < right.0 }

    for (sampleTime, bytes) in events {
        bytes.withUnsafeBufferPointer { pointer in
            guard let baseAddress = pointer.baseAddress else { return }
            scheduleMIDI(AUEventSampleTime(sampleTime), 0, bytes.count, baseAddress)
        }
    }

    let targetFrames = AVAudioFramePosition(ceil(durationSec * sampleRate))
    while engine.manualRenderingSampleTime < targetFrames {
        let remaining = targetFrames - engine.manualRenderingSampleTime
        let framesToRender = AVAudioFrameCount(min(Int64(engine.manualRenderingMaximumFrameCount), remaining))
        let status = try engine.renderOffline(framesToRender, to: buffer)
        switch status {
        case .success:
            if buffer.frameLength > 0 { try outputFile.write(from: buffer) }
        case .insufficientDataFromInputNode, .cannotDoInCurrentContext:
            continue
        case .error:
            throw HostError.message("AU 音源离线渲染返回错误")
        @unknown default:
            throw HostError.message("未知 AU 音源离线渲染状态")
        }
    }
    engine.stop()
    return [
        "ok": true,
        "output": ["kind": "file", "path": outputPath],
        "durationSec": durationSec,
        "sampleRate": sampleRate,
        "channels": channels,
        "appliedMidiEvents": events.count,
        "renderedInstrument": [
            "pluginId": instrument["pluginId"] as? String ?? instrument["id"] as? String ?? "",
            "name": instrument["name"] as? String ?? "AU 音源"
        ]
    ]
}

func renderAudioUnitOffline(_ request: [String: Any]) throws -> [String: Any] {
    guard
        let input = request["input"] as? [String: Any],
        let output = request["output"] as? [String: Any],
        let inputPath = input["path"] as? String,
        let outputPath = output["path"] as? String
    else {
        throw HostError.message("缺少 input.path 或 output.path")
    }

    let chain = (request["chain"] as? [[String: Any]] ?? []).filter { item in
        !(item["bypass"] as? Bool ?? false)
    }
    guard !chain.isEmpty else {
        if request["sidechainInput"] != nil {
            throw HostError.message("AU_SIDECHAIN_CHAIN_EMPTY: Sidechain 输入需要至少一个 AU 效果器")
        }
        try copyFile(from: inputPath, to: outputPath)
        return renderResponse(outputPath: outputPath, request: request, bypassed: true, effects: [])
    }
    for fx in chain {
        guard (fx["format"] as? String) == "AU" || (fx["provider"] as? String) == "native:au" else {
            throw HostError.message("当前 AU host 只支持 AU 插件链")
        }
    }

    let effects = try chain.map { fx -> AVAudioUnit in
        let unit = try instantiateAudioUnit(audioComponentDescription(from: fx))
        applyAudioUnitParams(unit, params: fx["params"] as? [String: Any] ?? [:])
        return unit
    }

    let inputURL = URL(fileURLWithPath: inputPath)
    let outputURL = URL(fileURLWithPath: outputPath)
    try? FileManager.default.removeItem(at: outputURL)

    let inputFile = try AVAudioFile(forReading: inputURL)
    let engine = AVAudioEngine()
    let player = AVAudioPlayerNode()
    engine.attach(player)
    for effect in effects {
        engine.attach(effect)
    }
    var previous: AVAudioNode = player
    for effect in effects {
        engine.connect(previous, to: effect, format: inputFile.processingFormat)
        previous = effect
    }
    engine.connect(previous, to: engine.mainMixerNode, format: inputFile.processingFormat)

    let sidechainRoute = try attachOfflineSidechainIfRequested(
        request: request,
        inputFile: inputFile,
        effects: effects,
        chain: chain,
        engine: engine
    )

    let outputFormat = inputFile.processingFormat
    try engine.enableManualRenderingMode(.offline, format: outputFormat, maximumFrameCount: 4096)
    let outputFile = try AVAudioFile(forWriting: outputURL, settings: audioFileSettings(for: outputFormat))
    guard let buffer = AVAudioPCMBuffer(
        pcmFormat: engine.manualRenderingFormat,
        frameCapacity: engine.manualRenderingMaximumFrameCount
    ) else {
        throw HostError.message("无法创建离线渲染缓冲区")
    }

    let tailFrames = AVAudioFramePosition(outputFormat.sampleRate * 2.0)
    let targetFrames = inputFile.length + tailFrames
    var parameterAutomation = try OfflineParameterAutomation(chain: chain, effects: effects, frameLimit: targetFrames)
    try engine.start()
    player.scheduleFile(inputFile, at: nil)
    player.play()
    if let sidechainRoute {
        sidechainRoute.player.scheduleFile(sidechainRoute.file, at: nil)
        sidechainRoute.player.play()
    }

    var emptyPasses = 0

    while engine.manualRenderingSampleTime < targetFrames {
        let currentFrame = engine.manualRenderingSampleTime
        parameterAutomation.apply(upTo: currentFrame)
        let remaining = parameterAutomation.nextBoundary(or: targetFrames) - currentFrame
        let framesToRender = AVAudioFrameCount(min(Int64(engine.manualRenderingMaximumFrameCount), remaining))
        let status = try engine.renderOffline(framesToRender, to: buffer)
        switch status {
        case .success:
            if buffer.frameLength > 0 {
                try outputFile.write(from: buffer)
                emptyPasses = 0
            } else {
                emptyPasses += 1
            }
        case .insufficientDataFromInputNode:
            emptyPasses += 1
        case .cannotDoInCurrentContext:
            continue
        case .error:
            throw HostError.message("AVAudioEngine 离线渲染返回错误")
        @unknown default:
            throw HostError.message("未知离线渲染状态")
        }
        if emptyPasses > 64 { break }
    }

    player.stop()
    sidechainRoute?.player.stop()
    engine.stop()
    return renderResponse(
        outputPath: outputPath,
        request: request,
        bypassed: false,
        effects: effects,
        sidechainInjected: sidechainRoute != nil,
        sidechainTargetPluginId: sidechainRoute?.pluginId ?? "",
        appliedAutomationEvents: parameterAutomation.appliedCount
    )
}

private struct OfflineAUSidechainRoute {
    let player: AVAudioPlayerNode
    let file: AVAudioFile
    let pluginId: String
}

private func attachOfflineSidechainIfRequested(
    request: [String: Any],
    inputFile: AVAudioFile,
    effects: [AVAudioUnit],
    chain: [[String: Any]],
    engine: AVAudioEngine
) throws -> OfflineAUSidechainRoute? {
    guard let sidechain = request["sidechainInput"] as? [String: Any] else { return nil }
    guard let sidechainPath = sidechain["path"] as? String, !sidechainPath.isEmpty else {
        throw HostError.message("AU_SIDECHAIN_INPUT_INVALID: 缺少 sidechainInput.path")
    }

    let sidechainFile = try AVAudioFile(forReading: URL(fileURLWithPath: sidechainPath))
    guard sidechainFile.length > 0 else {
        throw HostError.message("AU_SIDECHAIN_INPUT_INVALID: Sidechain 音频不包含有效帧")
    }
    let mainRate = inputFile.processingFormat.sampleRate
    let sidechainRate = sidechainFile.processingFormat.sampleRate
    guard abs(mainRate - sidechainRate) < 0.1 else {
        throw HostError.message("AU_SIDECHAIN_SAMPLE_RATE_MISMATCH: 主输入与 Sidechain 必须使用相同采样率")
    }
    guard sidechainFile.processingFormat.channelCount >= 1 && sidechainFile.processingFormat.channelCount <= 2 else {
        throw HostError.message("AU_SIDECHAIN_CHANNEL_LAYOUT_UNSUPPORTED: 第一版 AU Sidechain 只支持 mono/stereo 输入")
    }

    let requestedEffectId = request["sidechainTargetEffectId"] as? String
    let requestedPluginId = request["sidechainTargetPluginId"] as? String
    let target = try findOfflineSidechainTarget(
        effects: effects,
        chain: chain,
        requestedEffectId: requestedEffectId,
        requestedPluginId: requestedPluginId
    )
    let auxBus = target.effect.auAudioUnit.inputBusses[target.busIndex]
    auxBus.isEnabled = true

    let sidechainPlayer = AVAudioPlayerNode()
    engine.attach(sidechainPlayer)
    engine.connect(
        sidechainPlayer,
        to: target.effect,
        fromBus: 0,
        toBus: target.busIndex,
        format: sidechainFile.processingFormat
    )
    return OfflineAUSidechainRoute(player: sidechainPlayer, file: sidechainFile, pluginId: target.pluginId)
}

func findOfflineSidechainTarget(
    effects: [AVAudioUnit],
    chain: [[String: Any]],
    requestedEffectId: String?,
    requestedPluginId: String?
) throws -> (effect: AVAudioUnit, busIndex: Int, pluginId: String) {
    let wantedEffectId = (requestedEffectId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let wantedPluginId = (requestedPluginId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let hasExplicitTarget = !wantedEffectId.isEmpty || !wantedPluginId.isEmpty

    for index in effects.indices {
        let effectId = chain.indices.contains(index) ? (chain[index]["effectId"] as? String ?? "") : ""
        let pluginId = chain.indices.contains(index) ? (chain[index]["pluginId"] as? String ?? "") : ""
        if hasExplicitTarget && effectId != wantedEffectId && pluginId != wantedPluginId {
            continue
        }
        let inputBusses = effects[index].auAudioUnit.inputBusses
        guard inputBusses.count > 1 else { continue }
        for busIndex in 1..<inputBusses.count {
            if inputBusses[busIndex].format.channelCount > 0 {
                return (effects[index], busIndex, pluginId)
            }
        }
    }

    if hasExplicitTarget {
        throw HostError.message("AU_SIDECHAIN_BUS_MISSING: 目标 AU 效果器没有可用的辅助输入 Bus")
    }
    throw HostError.message("AU_SIDECHAIN_BUS_MISSING: 当前 AU 效果器链没有可用的辅助输入 Bus")
}

func renderResponse(
    outputPath: String,
    request: [String: Any],
    bypassed: Bool,
    effects: [AVAudioUnit],
    sidechainInjected: Bool = false,
    sidechainTargetPluginId: String = "",
    appliedAutomationEvents: Int = 0
) -> [String: Any] {
    let chain = (request["chain"] as? [[String: Any]] ?? []).filter { !($0["bypass"] as? Bool ?? false) }
    let appliedParamEvents = chain.reduce(0) { total, item in
        let paramsCount = (item["params"] as? [String: Any])?.count ?? 0
        return total + paramsCount
    }
    let sampleRate = request["sampleRate"].flatMap { numericValue($0) } ?? 44100
    let pluginLatencies = effects.map { effect in
        max(0, Int((effect.auAudioUnit.latency * sampleRate).rounded()))
    }
    let latencySamples = pluginLatencies.reduce(0, +)
    let renderedPlugins = pluginLatencies.enumerated().map { index, latency in
        [
            "pluginId": chain.indices.contains(index) ? (chain[index]["pluginId"] as? String ?? "") : "",
            "effectId": chain.indices.contains(index) ? (chain[index]["effectId"] as? String ?? "") : "",
            "latencySamples": latency,
            "latencyKnown": true,
        ] as [String: Any]
    }
    return [
        "ok": true,
        "output": ["kind": "file", "path": outputPath],
        "durationSec": request["durationSec"] ?? 0,
        "sampleRate": request["sampleRate"] ?? 44100,
        "bypassed": bypassed,
        "appliedParamEvents": appliedParamEvents + appliedAutomationEvents,
        "appliedAutomationEvents": appliedAutomationEvents,
        "latencySamples": max(0, latencySamples),
        "latencyKnown": true,
        "renderedPlugins": renderedPlugins,
        "sidechainInjected": sidechainInjected,
        "sidechainTargetPluginId": sidechainTargetPluginId
    ]
}

func copyFile(from inputPath: String, to outputPath: String) throws {
    let outputURL = URL(fileURLWithPath: outputPath)
    try? FileManager.default.removeItem(at: outputURL)
    try FileManager.default.copyItem(at: URL(fileURLWithPath: inputPath), to: outputURL)
}

func audioComponentDescription(from fx: [String: Any]) throws -> AudioComponentDescription {
    let type = try fourCCToOSType((fx["componentType"] as? String) ?? "aufx")
    let subtype = try fourCCToOSType((fx["componentSubType"] as? String) ?? componentCodeFromPluginId(fx["pluginId"] as? String, index: 3))
    let manufacturer = try fourCCToOSType((fx["componentManufacturer"] as? String) ?? componentCodeFromPluginId(fx["pluginId"] as? String, index: 2))
    return AudioComponentDescription(
        componentType: type,
        componentSubType: subtype,
        componentManufacturer: manufacturer,
        componentFlags: 0,
        componentFlagsMask: 0
    )
}

func componentCodeFromPluginId(_ pluginId: String?, index: Int) -> String {
    let parts = (pluginId ?? "").split(separator: ":").map(String.init)
    guard parts.count > index else { return "----" }
    return parts[index]
}

func fourCCToOSType(_ value: String) throws -> OSType {
    let bytes = Array(value.utf8)
    guard bytes.count == 4 else { throw HostError.message("无效 FourCC: \(value)") }
    return OSType(bytes[0]) << 24 | OSType(bytes[1]) << 16 | OSType(bytes[2]) << 8 | OSType(bytes[3])
}

func instantiateAudioUnit(_ description: AudioComponentDescription) throws -> AVAudioUnit {
    if description.componentType == kAudioUnitType_MusicEffect {
        return AVAudioUnitEffect(audioComponentDescription: description)
    }
    let semaphore = DispatchSemaphore(value: 0)
    var loadedUnit: AVAudioUnit?
    var loadedError: Error?
    AVAudioUnit.instantiate(with: description, options: []) { unit, error in
        loadedUnit = unit
        loadedError = error
        semaphore.signal()
    }
    if semaphore.wait(timeout: .now() + 15) == .timedOut {
        throw HostError.message("实例化 AU 超时")
    }
    if let loadedError { throw loadedError }
    guard let loadedUnit else { throw HostError.message("无法实例化 AU") }
    return loadedUnit
}

func applyAudioUnitParams(_ unit: AVAudioUnit, params: [String: Any]) {
    guard let tree = unit.auAudioUnit.parameterTree else { return }
    for (key, value) in params {
        guard
            let address = UInt64(key),
            let number = numericValue(value),
            number.isFinite,
            let param = tree.parameter(withAddress: AUParameterAddress(address)),
            param.flags.contains(.flag_IsWritable)
        else {
            continue
        }
        param.value = AUValue(number)
    }
}

func numericValue(_ value: Any) -> Double? {
    if let value = value as? Double { return value }
    if let value = value as? Int { return Double(value) }
    if let value = value as? String { return Double(value) }
    return nil
}

func cachedAudioUnitEffects() -> [[String: Any]] {
    pluginCacheQueue.sync {
        if let pluginCache { return pluginCache }
        let plugins = scanAudioUnitEffectsInChild()
        pluginCache = plugins
        return plugins
    }
}

func scanAudioUnitEffectsInChild() -> [[String: Any]] {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
    process.arguments = ["--scan-au"]

    let outputURL = URL(fileURLWithPath: NSTemporaryDirectory())
        .appendingPathComponent("chatdaw-au-scan-\(UUID().uuidString).json")
    FileManager.default.createFile(atPath: outputURL.path, contents: nil)
    guard let outputHandle = try? FileHandle(forWritingTo: outputURL) else {
        return []
    }
    defer {
        try? outputHandle.close()
        try? FileManager.default.removeItem(at: outputURL)
    }

    process.standardOutput = outputHandle
    process.standardError = FileHandle.nullDevice

    do {
        try process.run()
        process.waitUntilExit()
    } catch {
        fputs("AU scan child failed: \(error.localizedDescription)\n", stderr)
        return []
    }

    guard process.terminationStatus == 0 else {
        fputs("AU scan child exited with status \(process.terminationStatus)\n", stderr)
        return []
    }

    let data = (try? Data(contentsOf: outputURL)) ?? Data()
    guard
        let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let plugins = json["plugins"] as? [[String: Any]]
    else {
        return []
    }
    return plugins
}

func enumerateAudioUnitEffects() -> [[String: Any]] {
    var plugins: [[String: Any]] = []
    var seen = Set<String>()
    let componentTypes: [OSType] = [kAudioUnitType_Effect, kAudioUnitType_MusicEffect, kAudioUnitType_MusicDevice]
    for componentType in componentTypes {
        var description = AudioComponentDescription(
            componentType: componentType,
            componentSubType: 0,
            componentManufacturer: 0,
            componentFlags: 0,
            componentFlagsMask: 0
        )

        var previous: AudioComponent? = nil
        while true {
            guard let component = AudioComponentFindNext(previous, &description) else { break }
            previous = component

            var foundDescription = AudioComponentDescription()
            AudioComponentGetDescription(component, &foundDescription)

            let isInstrument = foundDescription.componentType == kAudioUnitType_MusicDevice
            let name = audioComponentName(component) ?? (isInstrument ? "未知 AU 音源" : "未知 AU 效果器")
            let manufacturer = fourCC(foundDescription.componentManufacturer)
            let subtype = fourCC(foundDescription.componentSubType)
            let stableId = "native:au:\(manufacturer):\(subtype):\(slug(name))"
            guard seen.insert(stableId).inserted else { continue }
            let shortName = name.count > 18 ? String(name.prefix(18)) : name

            let params = audioUnitParameters(component)
            plugins.append([
                "id": stableId,
                "name": name,
                "shortName": shortName,
                "provider": "native:au",
                "format": "AU",
                "path": "",
                "loadState": "ready",
                "audioReady": true,
                "kind": isInstrument ? "instrument" : "effect",
                "isInstrument": isInstrument,
                "guiAvailable": audioUnitHasCustomView(component),
                "note": isInstrument ? "AU 宿主支持 MIDI 驱动的离线音源渲染。" : "AU 宿主支持真实离线音频渲染。",
                "componentType": fourCC(foundDescription.componentType),
                "componentSubType": subtype,
                "componentManufacturer": manufacturer,
                "params": params,
                "paramCount": params.count
            ])
        }
    }

    return plugins.sorted {
        String(describing: $0["name"] ?? "") < String(describing: $1["name"] ?? "")
    }
}

func audioUnitHasCustomView(_ component: AudioComponent) -> Bool {
    var instance: AudioComponentInstance?
    guard AudioComponentInstanceNew(component, &instance) == noErr, let instance else {
        return false
    }
    defer {
        AudioComponentInstanceDispose(instance)
    }
    var size: UInt32 = 0
    return AudioUnitGetPropertyInfo(
        instance,
        kAudioUnitProperty_CocoaUI,
        kAudioUnitScope_Global,
        0,
        &size,
        nil
    ) == noErr && size >= UInt32(MemoryLayout<UnsafeRawPointer>.size * 2)
}

func audioUnitParameters(_ component: AudioComponent) -> [[String: Any]] {
    var instance: AudioComponentInstance?
    guard AudioComponentInstanceNew(component, &instance) == noErr, let instance else {
        return []
    }
    defer {
        AudioComponentInstanceDispose(instance)
    }
    return audioUnitParametersForInstance(instance)
}

func audioUnitParametersForInstance(_ instance: AudioUnit) -> [[String: Any]] {
    var size: UInt32 = 0
    let sizeStatus = AudioUnitGetPropertyInfo(
        instance,
        kAudioUnitProperty_ParameterList,
        kAudioUnitScope_Global,
        0,
        &size,
        nil
    )
    guard sizeStatus == noErr, size > 0 else {
        return []
    }

    let count = Int(size) / MemoryLayout<AudioUnitParameterID>.size
    var ids = Array(repeating: AudioUnitParameterID(0), count: count)
    let listStatus = AudioUnitGetProperty(
        instance,
        kAudioUnitProperty_ParameterList,
        kAudioUnitScope_Global,
        0,
        &ids,
        &size
    )
    guard listStatus == noErr else {
        return []
    }

    return ids.compactMap { parameterId in
        audioUnitParameterInfo(instance, parameterId: parameterId)
    }
}

func audioUnitParameterInfo(_ instance: AudioUnit, parameterId: AudioUnitParameterID) -> [String: Any]? {
    var info = AudioUnitParameterInfo()
    var infoSize = UInt32(MemoryLayout<AudioUnitParameterInfo>.size)
    let status = AudioUnitGetProperty(
        instance,
        kAudioUnitProperty_ParameterInfo,
        kAudioUnitScope_Global,
        parameterId,
        &info,
        &infoSize
    )
    guard status == noErr else {
        return nil
    }

    let minValue = finiteNumber(Double(info.minValue), fallback: 0)
    let maxValue = finiteNumber(Double(info.maxValue), fallback: 1)
    let defaultValue = finiteNumber(Double(info.defaultValue), fallback: minValue)
    let range = abs(maxValue - minValue)
    let step = parameterStep(for: info.unit, range: range)
    let label = parameterName(info, fallback: "参数 \(parameterId)")

    return [
        "id": String(parameterId),
        "label": label,
        "min": minValue,
        "max": maxValue,
        "step": step,
        "value": min(max(defaultValue, minValue), maxValue),
        "unit": parameterUnitLabel(info.unit),
        "writable": info.flags.contains(.flag_IsWritable),
        "readOnly": !info.flags.contains(.flag_IsWritable),
        "readable": info.flags.contains(.flag_IsReadable),
        "realtime": !info.flags.contains(.flag_NonRealTime),
        "automatable": info.flags.contains(.flag_IsWritable) && !info.flags.contains(.flag_NonRealTime)
    ]
}

func parameterName(_ info: AudioUnitParameterInfo, fallback: String) -> String {
    if info.flags.rawValue & auFlagHasCFNameString != 0,
       let cfName = info.cfNameString?.takeUnretainedValue() {
        let name = cfName as String
        if !name.isEmpty { return name }
    }

    let mirror = Mirror(reflecting: info.name)
    let bytes = mirror.children.compactMap { child -> UInt8? in
        guard let value = child.value as? Int8, value != 0 else { return nil }
        return UInt8(bitPattern: value)
    }
    if let name = String(bytes: bytes, encoding: .utf8), !name.isEmpty {
        return name
    }
    return fallback
}

func parameterStep(for unit: AudioUnitParameterUnit, range: Double) -> Double {
    switch UInt32(unit.rawValue) {
    case AUParamUnit.boolean, AUParamUnit.indexed:
        return 1
    case AUParamUnit.hertz:
        return range > 1000 ? 1 : 0.1
    case AUParamUnit.seconds, AUParamUnit.milliseconds:
        return 0.01
    case AUParamUnit.decibels:
        return 0.1
    case AUParamUnit.percent:
        return 1
    default:
        return range > 10 ? 0.1 : 0.01
    }
}

func parameterUnitLabel(_ unit: AudioUnitParameterUnit) -> String {
    switch UInt32(unit.rawValue) {
    case AUParamUnit.hertz: return "Hz"
    case AUParamUnit.seconds: return "s"
    case AUParamUnit.milliseconds: return "ms"
    case AUParamUnit.decibels: return "dB"
    case AUParamUnit.percent: return "%"
    case AUParamUnit.bpm: return "BPM"
    default: return ""
    }
}

func finiteNumber(_ value: Double, fallback: Double) -> Double {
    value.isFinite ? value : fallback
}

func audioComponentName(_ component: AudioComponent) -> String? {
    var unmanagedName: Unmanaged<CFString>?
    let status = AudioComponentCopyName(component, &unmanagedName)
    guard status == noErr, let unmanagedName else { return nil }
    return unmanagedName.takeRetainedValue() as String
}

func fourCC(_ value: OSType) -> String {
    let chars: [UInt8] = [
        UInt8((value >> 24) & 0xff),
        UInt8((value >> 16) & 0xff),
        UInt8((value >> 8) & 0xff),
        UInt8(value & 0xff)
    ]
    return String(bytes: chars.map { $0 >= 32 && $0 <= 126 ? $0 : 45 }, encoding: .ascii) ?? "----"
}

func slug(_ value: String) -> String {
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
    let lowered = value.lowercased()
    let scalars = lowered.unicodeScalars.map { allowed.contains($0) ? Character($0) : "-" }
    return String(scalars).replacingOccurrences(of: "-+", with: "-", options: .regularExpression)
}

func sendJson(_ connection: NWConnection, status: Int, body: [String: Any]) {
    let payload = (try? JSONSerialization.data(withJSONObject: body, options: [])) ?? Data("{}".utf8)
    let reason = httpReason(status)
    var response = Data()
    response.append("HTTP/1.1 \(status) \(reason)\r\n".data(using: .utf8)!)
    response.append("Content-Type: application/json; charset=utf-8\r\n".data(using: .utf8)!)
    response.append("Content-Length: \(payload.count)\r\n".data(using: .utf8)!)
    response.append("Connection: close\r\n\r\n".data(using: .utf8)!)
    response.append(payload)
    connection.send(content: response, completion: .contentProcessed { _ in
        connection.cancel()
    })
}

func writeJsonAndExit(_ body: [String: Any], status: Int32 = 0) -> Never {
    let payload = (try? JSONSerialization.data(withJSONObject: body, options: [])) ?? Data("{}".utf8)
    FileHandle.standardOutput.write(payload)
    FileHandle.standardOutput.write(Data("\n".utf8))
    exit(status)
}

func httpReason(_ status: Int) -> String {
    switch status {
    case 200: return "OK"
    case 400: return "Bad Request"
    case 404: return "Not Found"
    case 500: return "Internal Server Error"
    case 501: return "Not Implemented"
    default: return "OK"
    }
}
