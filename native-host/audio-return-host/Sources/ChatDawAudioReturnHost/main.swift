import AVFoundation
import AudioToolbox
import CoreAudio
import Foundation
import Network

let hostVersion = "0.2.0"
let port = UInt16(ProcessInfo.processInfo.environment["CHATDAW_AUDIO_RETURN_HOST_PORT"] ?? "8804") ?? 8804
let bridgePort = UInt16(ProcessInfo.processInfo.environment["CHATDAW_AUDIO_BRIDGE_PORT"] ?? "8805") ?? 8805

enum AudioReturnError: Error, LocalizedError {
    case message(String)

    var errorDescription: String? {
        switch self {
        case .message(let value): return value
        }
    }
}

registerChatDawRealtimeSyntheticAux()

final class AudioReturnCapture {
    private let lock = NSLock()
    private var engine: AVAudioEngine?
    private var ring: [Float] = []
    private let maxFrames = 48_000 * 2
    private var channels = 0
    private var sampleRate = 0.0
    private var framesCaptured: Int64 = 0
    private var lastCaptureAt = ""
    private var selectedDeviceID: AudioDeviceID?
    private var lastError = ""

    func status() -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        return [
            "running": engine != nil,
            "deviceId": selectedDeviceID.map(String.init) ?? "",
            "channelCount": channels,
            "sampleRate": sampleRate,
            "framesCaptured": framesCaptured,
            "bufferFrames": channels > 0 ? ring.count / channels : 0,
            "lastCaptureAt": lastCaptureAt,
            "lastError": lastError,
            "format": "float32-interleaved-le"
        ]
    }

    func start(deviceID: AudioDeviceID?, requestedChannels: Int) throws -> [String: Any] {
        stop()
        let newEngine = AVAudioEngine()
        let newInput = newEngine.inputNode
        guard let audioUnit = newInput.audioUnit else {
            throw AudioReturnError.message("无法取得系统音频输入 AudioUnit")
        }
        if let deviceID {
            var selected = deviceID
            let status = AudioUnitSetProperty(
                audioUnit,
                kAudioOutputUnitProperty_CurrentDevice,
                kAudioUnitScope_Global,
                0,
                &selected,
                UInt32(MemoryLayout<AudioDeviceID>.size)
            )
            guard status == noErr else {
                throw AudioReturnError.message("无法选择音频输入设备（错误码 \(status)）")
            }
        }

        let inputFormat = newInput.inputFormat(forBus: 0)
        let inputChannels = Int(inputFormat.channelCount)
        guard inputChannels > 0 else {
            throw AudioReturnError.message("所选音频输入设备没有可用输入通道")
        }
        guard inputChannels >= requestedChannels else {
            throw AudioReturnError.message("输入设备只有 \(inputChannels) 个通道，低于请求的 \(requestedChannels) 个通道")
        }

        lock.lock()
        ring.removeAll(keepingCapacity: true)
        channels = inputChannels
        sampleRate = inputFormat.sampleRate
        framesCaptured = 0
        lastCaptureAt = ""
        selectedDeviceID = deviceID
        lastError = ""
        lock.unlock()

        newInput.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { [weak self] buffer, _ in
            self?.append(buffer: buffer)
        }
        do {
            try newEngine.start()
        } catch {
            newInput.removeTap(onBus: 0)
            throw AudioReturnError.message("启动原生音频输入失败：\(error.localizedDescription)")
        }
        lock.lock()
        engine = newEngine
        lock.unlock()
        return status()
    }

    func stop() {
        lock.lock()
        let current = engine
        engine = nil
        lock.unlock()
        current?.inputNode.removeTap(onBus: 0)
        current?.stop()
    }

    func buffer(maxFrames requestedFrames: Int) -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        let frameLimit = max(1, min(maxFrames, maxFramesForBuffer()))
        let values = Array(ring.suffix(frameLimit * max(1, channels)))
        let data = values.withUnsafeBytes { Data($0) }
        return [
            "ok": true,
            "format": "float32-interleaved-le",
            "sampleRate": sampleRate,
            "channelCount": channels,
            "frames": channels > 0 ? values.count / channels : 0,
            "audioBase64": data.base64EncodedString(),
            "capture": [
                "running": engine != nil,
                "framesCaptured": framesCaptured,
                "lastCaptureAt": lastCaptureAt
            ]
        ]
    }

    private func append(buffer: AVAudioPCMBuffer) {
        guard let channelData = buffer.floatChannelData else {
            lock.lock()
            lastError = "输入缓冲区不是 Float32 格式"
            lock.unlock()
            return
        }
        let frameCount = Int(buffer.frameLength)
        let channelCount = Int(buffer.format.channelCount)
        var interleaved = [Float](repeating: 0, count: frameCount * channelCount)
        for frame in 0..<frameCount {
            for channel in 0..<channelCount {
                interleaved[frame * channelCount + channel] = channelData[channel][frame]
            }
        }
        lock.lock()
        ring.append(contentsOf: interleaved)
        let keepSamples = maxFrames * max(1, channelCount)
        if ring.count > keepSamples { ring = Array(ring.suffix(keepSamples)) }
        framesCaptured += Int64(frameCount)
        lastCaptureAt = ISO8601DateFormatter().string(from: Date())
        lock.unlock()
    }

    private func maxFramesForBuffer() -> Int {
        maxFrames
    }
}

let capture = AudioReturnCapture()
let realtime = RealtimeAURouter()
let frameBridge = RealtimeFrameBridge()
final class RealtimeBridgeSession {
    let bridge = RealtimeFrameBridge()
}
let listener = try NWListener(using: .tcp, on: NWEndpoint.Port(rawValue: port)!)
listener.newConnectionHandler = { connection in
    connection.start(queue: .global())
    receiveRequest(on: connection)
}
listener.start(queue: .global())
let bridgeParameters = NWParameters.tcp
let bridgeWebSocketOptions = NWProtocolWebSocket.Options()
bridgeWebSocketOptions.autoReplyPing = true
bridgeWebSocketOptions.maximumMessageSize = 8 * 1024 * 1024
bridgeParameters.defaultProtocolStack.applicationProtocols.insert(bridgeWebSocketOptions, at: 0)
let bridgeListener = try NWListener(using: bridgeParameters, on: NWEndpoint.Port(rawValue: bridgePort)!)
bridgeListener.newConnectionHandler = { connection in
    let session = RealtimeBridgeSession()
    connection.start(queue: .global(qos: .userInitiated))
    receiveBridgeMessage(on: connection, bridge: session.bridge)
}
bridgeListener.start(queue: .global(qos: .userInitiated))
print("ChatDaw native audio return host -> http://127.0.0.1:\(port)")
print("ChatDaw native frame bridge -> ws://127.0.0.1:\(bridgePort)")
RunLoop.main.run()

func receiveRequest(on connection: NWConnection) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 1_048_576) { data, _, _, error in
        if let error {
            sendJson(connection, status: 500, body: ["ok": false, "error": "读取音频回传请求失败", "detail": error.localizedDescription])
            return
        }
        guard let data, let request = String(data: data, encoding: .utf8) else {
            sendJson(connection, status: 400, body: ["ok": false, "error": "请求为空或编码无效"])
            return
        }
        let firstLine = request.split(separator: "\r\n", maxSplits: 1).first ?? ""
        let parts = firstLine.split(separator: " ")
        let method = parts.count > 0 ? String(parts[0]) : ""
        let path = parts.count > 1 ? String(parts[1]).split(separator: "?").first.map(String.init) ?? "" : ""
        route(method: method, path: path, body: httpBody(from: data), connection: connection)
    }
}

func receiveBridgeMessage(on connection: NWConnection, bridge: RealtimeFrameBridge) {
    connection.receiveMessage { data, context, _, error in
        if let error {
            bridge.stop()
            connection.cancel()
            print("浏览器 AU 帧桥连接结束：\(error.localizedDescription)")
            return
        }
        if let data {
            let metadata = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata
            do {
                switch metadata?.opcode {
                case .text:
                    try handleBridgeText(data, on: connection, bridge: bridge)
                case .binary:
                    try handleBridgeBinary(data, on: connection, bridge: bridge)
                case .close:
                    bridge.stop()
                    connection.cancel()
                    return
                default:
                    break
                }
            } catch {
                bridge.recordFailure(error.localizedDescription)
                sendBridgeJson(connection, body: ["type": "error", "error": error.localizedDescription])
            }
        }
        receiveBridgeMessage(on: connection, bridge: bridge)
    }
}

func handleBridgeText(_ data: Data, on connection: NWConnection, bridge: RealtimeFrameBridge) throws {
    let object = try JSONSerialization.jsonObject(with: data)
    guard let request = object as? [String: Any], let type = request["type"] as? String else {
        throw AudioReturnError.message("浏览器 AU 帧桥文本消息无效")
    }
    switch type {
    case "start":
        let state = try bridge.start(request: request)
        sendBridgeJson(connection, body: ["type": "ready", "bridge": state])
    case "params":
        let state = try bridge.updateParameters(request: request)
        sendBridgeJson(connection, body: ["type": "state", "bridge": state])
    case "stop":
        bridge.stop()
        sendBridgeJson(connection, body: ["type": "stopped", "bridge": bridge.status()])
    case "state":
        sendBridgeJson(connection, body: ["type": "state", "bridge": bridge.status()])
    default:
        throw AudioReturnError.message("浏览器 AU 帧桥不支持消息类型：\(type)")
    }
}

func handleBridgeBinary(_ data: Data, on connection: NWConnection, bridge: RealtimeFrameBridge) throws {
    guard data.count >= 8 else { throw AudioReturnError.message("浏览器 AU 帧桥二进制消息过短") }
    let frameCount = Int(readLittleEndianUInt32(data, offset: 0))
    let channelCount = Int(readLittleEndianUInt16(data, offset: 4))
    let inputCount = Int(readLittleEndianUInt16(data, offset: 6))
    guard frameCount > 0, channelCount > 0 else { throw AudioReturnError.message("浏览器 AU 帧桥帧头无效") }
    let payload = data.subdata(in: 8..<data.count)
    let output = try bridge.process(input: payload, frameCount: frameCount, inputChannels: channelCount, inputCount: inputCount)
    var message = Data()
    appendLittleEndianUInt32(UInt32(frameCount), to: &message)
    appendLittleEndianUInt16(UInt16(channelCount), to: &message)
    appendLittleEndianUInt16(0, to: &message)
    message.append(output)
    sendBridgeBinary(connection, data: message)
}

func sendBridgeJson(_ connection: NWConnection, body: [String: Any]) {
    guard JSONSerialization.isValidJSONObject(body), let data = try? JSONSerialization.data(withJSONObject: body) else { return }
    let metadata = NWProtocolWebSocket.Metadata(opcode: .text)
    let context = NWConnection.ContentContext(identifier: "chatdaw-bridge-json", metadata: [metadata])
    connection.send(content: data, contentContext: context, isComplete: true, completion: .contentProcessed { error in
        if let error { print("发送浏览器 AU 帧桥文本失败：\(error.localizedDescription)") }
    })
}

func sendBridgeBinary(_ connection: NWConnection, data: Data) {
    let metadata = NWProtocolWebSocket.Metadata(opcode: .binary)
    let context = NWConnection.ContentContext(identifier: "chatdaw-bridge-audio", metadata: [metadata])
    connection.send(content: data, contentContext: context, isComplete: true, completion: .contentProcessed { error in
        if let error { print("发送浏览器 AU 帧桥音频失败：\(error.localizedDescription)") }
    })
}

func readLittleEndianUInt16(_ data: Data, offset: Int) -> UInt16 {
    UInt16(data[offset]) | (UInt16(data[offset + 1]) << 8)
}

func readLittleEndianUInt32(_ data: Data, offset: Int) -> UInt32 {
    UInt32(data[offset])
        | (UInt32(data[offset + 1]) << 8)
        | (UInt32(data[offset + 2]) << 16)
        | (UInt32(data[offset + 3]) << 24)
}

func appendLittleEndianUInt16(_ value: UInt16, to data: inout Data) {
    data.append(UInt8(value & 0xff))
    data.append(UInt8((value >> 8) & 0xff))
}

func appendLittleEndianUInt32(_ value: UInt32, to data: inout Data) {
    data.append(UInt8(value & 0xff))
    data.append(UInt8((value >> 8) & 0xff))
    data.append(UInt8((value >> 16) & 0xff))
    data.append(UInt8((value >> 24) & 0xff))
}

func route(method: String, path: String, body: Data, connection: NWConnection) {
    if method == "GET" && path == "/health" {
        let captureState = capture.status()
        let realtimeState = realtime.status()
        let bridgeState = frameBridge.status()
        sendJson(connection, status: 200, body: [
            "ok": true,
            "connected": true,
            "audioReady": ((captureState["running"] as? Bool) ?? false) || ((realtimeState["running"] as? Bool) ?? false),
            "nativeCaptureAvailable": true,
            "nativeRealtimeAUAvailable": true,
            "kind": "native-audio-return-host",
            "name": "ChatDaw Native Audio Return Host",
            "version": hostVersion,
            "supportedFormats": ["pcm-float32-interleaved-le"],
            "capabilities": ["coreaudio-device-enumeration", "device-selection", "avaudioengine-tap", "float32-ring-buffer", "single-au-realtime-route", "multi-au-realtime-route", "realtime-parameter-update", "manual-au-block-self-test", "manual-au-aux-block-self-test", "manual-au-aux-plugin-probe", "websocket-float32-block-bridge", "multi-session-au-frame-bridge"],
            "capture": captureState,
            "realtime": realtimeState,
            "frameBridge": bridgeState,
            "frameBridgePort": bridgePort,
            "note": "原生设备采集与 1-8 个 AU 物理设备实时路由宿主已就绪；浏览器帧桥按 WebSocket 会话隔离，可并行承载多个目标节点的 AU 链。"
        ])
        return
    }

    if method == "GET" && path == "/devices" {
        do {
            sendJson(connection, status: 200, body: ["ok": true, "devices": try audioInputDevices()])
        } catch {
            sendJson(connection, status: 500, body: ["ok": false, "errorCode": "AUDIO_DEVICE_ENUMERATION_FAILED", "error": error.localizedDescription])
        }
        return
    }

    if method == "GET" && path == "/state" {
        sendJson(connection, status: 200, body: ["ok": true, "capture": capture.status(), "realtime": realtime.status()])
        return
    }

    if method == "GET" && path == "/realtime/devices" {
        do {
            sendJson(connection, status: 200, body: ["ok": true, "devices": try realtimeAudioDevices()])
        } catch {
            sendJson(connection, status: 500, body: ["ok": false, "errorCode": "REALTIME_DEVICE_ENUMERATION_FAILED", "error": error.localizedDescription])
        }
        return
    }

    if method == "GET" && path == "/realtime/state" {
        sendJson(connection, status: 200, body: ["ok": true, "realtime": realtime.status()])
        return
    }

    if method == "GET" && path == "/realtime/bridge/state" {
        sendJson(connection, status: 200, body: ["ok": true, "bridge": frameBridge.status(), "port": bridgePort])
        return
    }

    if method == "POST" && path == "/realtime/bridge/stop" {
        frameBridge.stop()
        sendJson(connection, status: 200, body: ["ok": true, "bridge": frameBridge.status()])
        return
    }

    if method == "POST" && path == "/realtime/start" {
        do {
            let request = try parseJsonObject(body)
            sendJson(connection, status: 200, body: ["ok": true, "realtime": try realtime.start(request: request)])
        } catch {
            realtime.recordFailure(error.localizedDescription)
            sendJson(connection, status: 422, body: ["ok": false, "errorCode": "REALTIME_AU_START_FAILED", "error": error.localizedDescription])
        }
        return
    }

    if method == "POST" && path == "/realtime/parameters" {
        do {
            let request = try parseJsonObject(body)
            sendJson(connection, status: 200, body: ["ok": true, "realtime": try realtime.updateParameters(request: request)])
        } catch {
            realtime.recordFailure(error.localizedDescription)
            sendJson(connection, status: 422, body: ["ok": false, "errorCode": "REALTIME_AU_PARAMETER_FAILED", "error": error.localizedDescription])
        }
        return
    }

    if method == "POST" && path == "/realtime/self-test" {
        do {
            let request = try parseJsonObject(body)
            sendJson(connection, status: 200, body: try realtime.selfTest(request: request))
        } catch {
            realtime.recordFailure(error.localizedDescription)
            sendJson(connection, status: 422, body: ["ok": false, "errorCode": "REALTIME_AU_SELF_TEST_FAILED", "error": error.localizedDescription])
        }
        return
    }

    if method == "POST" && path == "/realtime/aux-self-test" {
        do {
            sendJson(connection, status: 200, body: try runRealtimeAuxFrameSelfTest())
        } catch {
            sendJson(connection, status: 422, body: ["ok": false, "errorCode": "REALTIME_AU_AUX_SELF_TEST_FAILED", "error": error.localizedDescription])
        }
        return
    }

    if method == "POST" && path == "/realtime/aux-probe" {
        do {
            let request = try parseJsonObject(body)
            let result = try runRealtimeAuxPluginProbe(request: request)
            sendJson(connection, status: (result["ok"] as? Bool) == true ? 200 : 422, body: result)
        } catch {
            sendJson(connection, status: 422, body: ["ok": false, "errorCode": "REALTIME_AU_AUX_PROBE_FAILED", "error": error.localizedDescription])
        }
        return
    }

    if method == "POST" && path == "/realtime/stop" {
        realtime.stop()
        sendJson(connection, status: 200, body: ["ok": true, "realtime": realtime.status()])
        return
    }

    if method == "POST" && path == "/start" {
        do {
            let request = try parseJsonObject(body)
            let deviceID = audioDeviceID(request["deviceId"])
            let requestedChannels = max(1, min(2, (request["channelCount"] as? NSNumber)?.intValue ?? 2))
            let state = try capture.start(deviceID: deviceID, requestedChannels: requestedChannels)
            sendJson(connection, status: 200, body: ["ok": true, "capture": state])
        } catch {
            sendJson(connection, status: 422, body: ["ok": false, "errorCode": "AUDIO_CAPTURE_START_FAILED", "error": error.localizedDescription])
        }
        return
    }

    if method == "POST" && path == "/stop" {
        capture.stop()
        sendJson(connection, status: 200, body: ["ok": true, "capture": capture.status()])
        return
    }

    if method == "GET" && path == "/buffer" {
        sendJson(connection, status: 200, body: capture.buffer(maxFrames: 4096))
        return
    }

    sendJson(connection, status: 404, body: ["ok": false, "error": "音频回传宿主接口不存在"])
}

func audioInputDevices() throws -> [[String: Any]] {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDevices,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var size = UInt32(0)
    guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size) == noErr else {
        throw AudioReturnError.message("无法读取音频设备列表大小")
    }
    var devices = Array(repeating: AudioDeviceID(0), count: Int(size) / MemoryLayout<AudioDeviceID>.size)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &devices) == noErr else {
        throw AudioReturnError.message("无法读取音频设备列表")
    }
    return devices.compactMap { deviceID in
        let channels = audioInputChannelCount(deviceID)
        guard channels > 0 else { return nil }
        return [
            "id": String(deviceID),
            "name": audioDeviceName(deviceID) ?? "音频输入 \(deviceID)",
            "channelCount": channels,
            "default": deviceID == defaultInputDeviceID()
        ]
    }
}

func defaultInputDeviceID() -> AudioDeviceID {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultInputDevice,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var deviceID = AudioDeviceID(0)
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    _ = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &deviceID)
    return deviceID
}

func audioDeviceName(_ deviceID: AudioDeviceID) -> String? {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioObjectPropertyName,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var name: Unmanaged<CFString>?
    var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    guard AudioObjectGetPropertyData(deviceID, &address, 0, nil, &size, &name) == noErr else { return nil }
    return name?.takeUnretainedValue() as String?
}

func audioInputChannelCount(_ deviceID: AudioDeviceID) -> Int {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyStreamConfiguration,
        mScope: kAudioObjectPropertyScopeInput,
        mElement: kAudioObjectPropertyElementMain
    )
    var size = UInt32(0)
    guard AudioObjectGetPropertyDataSize(deviceID, &address, 0, nil, &size) == noErr else { return 0 }
    let raw = UnsafeMutableRawPointer.allocate(byteCount: Int(size), alignment: MemoryLayout<AudioBufferList>.alignment)
    defer { raw.deallocate() }
    guard AudioObjectGetPropertyData(deviceID, &address, 0, nil, &size, raw) == noErr else { return 0 }
    let list = raw.assumingMemoryBound(to: AudioBufferList.self)
    return UnsafeMutableAudioBufferListPointer(list).reduce(0) { $0 + Int($1.mNumberChannels) }
}

func audioDeviceID(_ value: Any?) -> AudioDeviceID? {
    if let number = value as? NSNumber { return AudioDeviceID(number.uint32Value) }
    if let text = value as? String, let number = UInt32(text) { return AudioDeviceID(number) }
    return nil
}

func httpBody(from data: Data) -> Data {
    let separator = Data("\r\n\r\n".utf8)
    guard let range = data.range(of: separator) else { return Data() }
    return data.subdata(in: range.upperBound..<data.endIndex)
}

func parseJsonObject(_ data: Data) throws -> [String: Any] {
    guard !data.isEmpty else { return [:] }
    guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
        throw AudioReturnError.message("请求体不是 JSON object")
    }
    return object
}

func sendJson(_ connection: NWConnection, status: Int, body: [String: Any]) {
    let payload = (try? JSONSerialization.data(withJSONObject: body)) ?? Data("{}".utf8)
    let reason = status == 200 ? "OK" : status == 422 ? "Unprocessable Entity" : "Error"
    let header = "HTTP/1.1 \(status) \(reason)\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: \(payload.count)\r\nConnection: close\r\n\r\n"
    connection.send(content: Data(header.utf8) + payload, completion: .contentProcessed { _ in connection.cancel() })
}
