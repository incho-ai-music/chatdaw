#!/usr/bin/env node

/**
 * ChatDaw 音频回传宿主协议适配器。
 *
 * D076 先固定独立宿主的健康检查与 Float32 WAV 回传协议；浏览器负责实际
 * 麦克风/线路输入采集。原生 AudioUnit/AVAudioEngine 采集将在后续版本接入。
 */
const http = require("node:http");

const PORT = Number(process.env.CHATDAW_AUDIO_RETURN_HOST_PORT || 8804);
const HOST = "127.0.0.1";

const capability = {
  ok: true,
  connected: true,
  audioReady: false,
  kind: "audio-return-host",
  version: "0.1.0",
  supportedFormats: ["pcm-float32-wav"],
  capabilities: ["device-enumeration-contract", "float32-wav-return-contract"],
  captureProvider: "browser-media-capture",
  note: "当前 MVP 由浏览器完成设备采集；原生低延迟采集待接入 macOS AudioUnit/AVAudioEngine。",
};

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url || "/", `http://${request.headers.host || `${HOST}:${PORT}`}`);
  if (request.method === "GET" && url.pathname === "/health") {
    return sendJson(response, 200, capability);
  }
  if (request.method === "GET" && url.pathname === "/devices") {
    return sendJson(response, 200, {
      ok: true,
      devices: [],
      audioReady: false,
      note: "设备由 Web Audio 输入层枚举；原生宿主设备枚举待接入。",
    });
  }
  if (request.method === "POST" && url.pathname === "/capture") {
    return sendJson(response, 501, {
      ok: false,
      errorCode: "AUDIO_RETURN_NATIVE_CAPTURE_NOT_READY",
      error: "原生音频输入采集尚未接入",
      next: "当前请使用 ChatDaw 顶部的音频输入设备选择和浏览器采集。",
    });
  }
  return sendJson(response, 404, { ok: false, error: "未找到音频回传宿主路由" });
});

server.listen(PORT, HOST, () => {
  console.log(`ChatDaw audio return host listening on http://${HOST}:${PORT}`);
});

function sendJson(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}
