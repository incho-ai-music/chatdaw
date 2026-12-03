import AppKit
import Foundation
import Network
import AUGuiBridge

let hostVersion = "0.1.0"
let port = UInt16(ProcessInfo.processInfo.environment["CHATDAW_AU_GUI_PORT"] ?? "8803") ?? 8803

let listener = try NWListener(using: .tcp, on: NWEndpoint.Port(rawValue: port)!)
listener.newConnectionHandler = { connection in
    connection.start(queue: .global())
    receiveRequest(on: connection)
}

listener.start(queue: .global())
print("ChatDaw AU GUI Host -> http://127.0.0.1:\(port)")
NSApplication.shared.setActivationPolicy(.regular)
NSApplication.shared.run()

func receiveRequest(on connection: NWConnection) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 1_048_576) { data, _, _, error in
        if let error {
            sendJson(connection, status: 500, body: ["ok": false, "error": "读取 GUI 请求失败", "detail": error.localizedDescription])
            return
        }
        guard let data, let request = String(data: data, encoding: .utf8) else {
            sendJson(connection, status: 400, body: ["ok": false, "error": "GUI 请求为空或编码无效"])
            return
        }
        let firstLine = request.split(separator: "\r\n", maxSplits: 1).first ?? ""
        let parts = firstLine.split(separator: " ")
        let method = parts.count > 0 ? String(parts[0]) : ""
        let path = parts.count > 1 ? String(parts[1]) : ""
        route(method: method, path: path, body: httpBody(from: data), connection: connection)
    }
}

func route(method: String, path: String, body: Data, connection: NWConnection) {
    if method == "GET" && path == "/health" {
        sendJson(connection, status: 200, body: [
            "ok": true,
            "connected": true,
            "guiReady": true,
            "kind": "au-gui-host",
            "name": "ChatDaw AU GUI Host",
            "version": hostVersion,
            "supportedFormats": ["AU"],
            "note": "AU 原生插件界面独立进程；支持参数读取与写入同步。"
        ])
        return
    }

    if method == "GET" && path == "/state" {
        var buffer = [CChar](repeating: 0, count: 65536)
        let status = buffer.withUnsafeMutableBufferPointer { pointer in
            chatdaw_au_gui_state(pointer.baseAddress, pointer.count)
        }
        if status == 0 {
            sendJson(connection, status: 500, body: ["ok": false, "error": "无法读取 AU GUI 状态"])
        } else {
            let json = String(cString: buffer)
            let value = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? ["open": false]
            sendJson(connection, status: 200, body: value)
        }
        return
    }

    if method == "POST" && path == "/parameters" {
        do {
            let request = try parseJsonObject(body)
            let parameters = request["parameters"] as? [String: Any] ?? request
            let data = try JSONSerialization.data(withJSONObject: parameters)
            let json = String(data: data, encoding: .utf8) ?? "{}"
            var errorBuffer = [CChar](repeating: 0, count: 1024)
            let updated = json.withCString { pointer in
                errorBuffer.withUnsafeMutableBufferPointer { buffer in
                    chatdaw_au_gui_set_parameters_json(pointer, buffer.baseAddress, buffer.count)
                }
            }
            if updated == 0 {
                sendJson(connection, status: 409, body: ["ok": false, "errorCode": "AU_GUI_PARAMETER_WRITE_FAILED", "error": String(cString: errorBuffer)])
            } else {
                sendJson(connection, status: 200, body: ["ok": true, "updated": true])
            }
        } catch {
            sendJson(connection, status: 400, body: ["ok": false, "errorCode": "AU_GUI_PARAMETERS_INVALID", "error": error.localizedDescription])
        }
        return
    }

    if method == "POST" && path == "/open" {
        do {
            let request = try parseJsonObject(body)
            let type = try fourCCToOSType((request["componentType"] as? String) ?? "aufx")
            let subtype = try fourCCToOSType((request["componentSubType"] as? String) ?? "----")
            let manufacturer = try fourCCToOSType((request["componentManufacturer"] as? String) ?? "----")
            let name = (request["name"] as? String) ?? "AU 插件"
            let effectId = (request["effectId"] as? String) ?? ""
            let parameters = request["parameters"] as? [String: Any] ?? [:]
            let parametersData = try JSONSerialization.data(withJSONObject: parameters)
            let parametersJson = String(data: parametersData, encoding: .utf8) ?? "{}"
            var errorBuffer = [CChar](repeating: 0, count: 1024)
            let opened = name.withCString { namePointer in
                effectId.withCString { effectIdPointer in
                    parametersJson.withCString { parametersPointer in
                        errorBuffer.withUnsafeMutableBufferPointer { pointer in
                            chatdaw_au_gui_open(type, subtype, manufacturer, namePointer, effectIdPointer, parametersPointer, pointer.baseAddress, pointer.count)
                        }
                    }
                }
            }
            if opened == 0 {
                let message = String(cString: errorBuffer)
                sendJson(connection, status: 422, body: ["ok": false, "errorCode": "AU_GUI_OPEN_FAILED", "error": message.isEmpty ? "AU 原生界面打开失败" : message])
            } else {
                sendJson(connection, status: 200, body: ["ok": true, "opened": true, "name": name, "effectId": effectId])
            }
        } catch {
            sendJson(connection, status: 400, body: ["ok": false, "errorCode": "AU_GUI_ARGUMENTS_INVALID", "error": error.localizedDescription])
        }
        return
    }

    if method == "POST" && path == "/close" {
        var errorBuffer = [CChar](repeating: 0, count: 1024)
        let closed = errorBuffer.withUnsafeMutableBufferPointer { pointer in
            chatdaw_au_gui_close(pointer.baseAddress, pointer.count)
        }
        if closed == 0 {
            sendJson(connection, status: 500, body: ["ok": false, "errorCode": "AU_GUI_CLOSE_FAILED", "error": String(cString: errorBuffer)])
        } else {
            sendJson(connection, status: 200, body: ["ok": true, "closed": true])
        }
        return
    }

    sendJson(connection, status: 404, body: ["ok": false, "error": "GUI 接口不存在"])
}

func httpBody(from data: Data) -> Data {
    let separator = Data("\r\n\r\n".utf8)
    guard let range = data.range(of: separator) else { return Data() }
    return data.subdata(in: range.upperBound..<data.endIndex)
}

func parseJsonObject(_ data: Data) throws -> [String: Any] {
    guard !data.isEmpty else { throw NSError(domain: "ChatDawAUGui", code: 1, userInfo: [NSLocalizedDescriptionKey: "请求体为空"]) }
    guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
        throw NSError(domain: "ChatDawAUGui", code: 2, userInfo: [NSLocalizedDescriptionKey: "请求体不是 JSON object"])
    }
    return object
}

func fourCCToOSType(_ value: String) throws -> UInt32 {
    let bytes = Array(value.utf8)
    guard bytes.count == 4 else { throw NSError(domain: "ChatDawAUGui", code: 3, userInfo: [NSLocalizedDescriptionKey: "无效 FourCC: \(value)"]) }
    return UInt32(bytes[0]) << 24 | UInt32(bytes[1]) << 16 | UInt32(bytes[2]) << 8 | UInt32(bytes[3])
}

func sendJson(_ connection: NWConnection, status: Int, body: [String: Any]) {
    let payload = (try? JSONSerialization.data(withJSONObject: body)) ?? Data("{}".utf8)
    let header = "HTTP/1.1 \(status) \(status == 200 ? "OK" : "Error")\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: \(payload.count)\r\nConnection: close\r\n\r\n"
    connection.send(content: Data(header.utf8) + payload, completion: .contentProcessed { _ in connection.cancel() })
}
