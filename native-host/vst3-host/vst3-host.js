#!/usr/bin/env node

const fs = require("fs/promises");
const crypto = require("crypto");
const http = require("http");
const os = require("os");
const path = require("path");
const { execFile, spawn } = require("child_process");
const { startRealtimeVst3Server } = require("./realtime-server");

const PORT = Number(process.env.CHATDAW_VST3_HOST_PORT || 8802);
const REALTIME_PORT = Number(process.env.CHATDAW_VST3_REALTIME_PORT || 8806);
const HOST_VERSION = "0.7.0";
const VST3_PROBE_BINARY = process.env.CHATDAW_VST3_PROBE_BINARY || path.join(__dirname, "build", "chatdaw-vst3-probe");
const VST3_RENDER_BINARY = process.env.CHATDAW_VST3_RENDER_BINARY || path.join(__dirname, "build", "chatdaw-vst3-host");
const VST3_GUI_BINARY = process.env.CHATDAW_VST3_GUI_BINARY || path.join(__dirname, "build", "chatdaw-vst3-gui");
const VST3_REALTIME_BINARY = process.env.CHATDAW_VST3_REALTIME_BINARY || VST3_RENDER_BINARY;
const VST3_PERSISTENT_SESSIONS = process.env.CHATDAW_VST3_PERSISTENT_SESSIONS === "1";
const VST3_PERSISTENT_SESSION_IDLE_MS = Math.max(
  1000,
  Number(process.env.CHATDAW_VST3_PERSISTENT_SESSION_IDLE_MS) || 5 * 60 * 1000,
);
const VST3_DIRS = [
  "/Library/Audio/Plug-Ins/VST3",
  path.join(os.homedir(), "Library/Audio/Plug-Ins/VST3"),
];

const KNOWN_AUDIO_INCOMPATIBILITIES = new Map([
  ["Ozone 11", "VST3 主插件可被识别，但当前宿主无法让它进入音频处理状态；请使用 iZotope: Ozone 11（AU）。"],
]);

let pluginCache = null;
let guiSession = emptyGuiSession();

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/health") {
      return sendJson(res, 200, {
        ok: true,
        connected: true,
        audioReady: await fileExists(VST3_RENDER_BINARY),
        moduleProbeReady: await fileExists(VST3_PROBE_BINARY),
        realtimeReady: await fileExists(VST3_REALTIME_BINARY),
        realtimePort: REALTIME_PORT,
        persistentSessions: VST3_PERSISTENT_SESSIONS,
        persistentSessionIdleMs: VST3_PERSISTENT_SESSION_IDLE_MS,
        kind: "vst3-host",
        name: "ChatDaw VST3 Host",
        version: HOST_VERSION,
        supportedFormats: ["VST3"],
        note: "当前版本支持 VST3 factory 探测、原生 NSView GUI、mono/stereo 时间线实时处理，以及 kAux Sidechain 离线注入。",
      });
    }
    if (req.method === "GET" && req.url === "/plugins") {
      if (!pluginCache) pluginCache = await enumerateVst3Plugins();
      return sendJson(res, 200, { plugins: pluginCache, format: "VST3" });
    }
    if (req.method === "POST" && req.url === "/refresh") {
      pluginCache = await enumerateVst3Plugins();
      return sendJson(res, 200, { ok: true, plugins: pluginCache.length });
    }
    if (req.method === "POST" && req.url === "/probe") {
      const body = await readJsonBody(req);
      if (!pluginCache) pluginCache = await enumerateVst3Plugins();
      const plugin = resolveProbePlugin(body || {});
      if (!plugin) {
        return sendJson(res, 400, { ok: false, errorCode: "VST3_PLUGIN_NOT_FOUND", error: "找不到可探测的 VST3 插件" });
      }
      if (!(await fileExists(VST3_PROBE_BINARY))) {
        return sendJson(res, 501, {
          ok: false,
          errorCode: "VST3_PROBE_BINARY_MISSING",
          error: "VST3 module probe 未构建",
          next: "构建 native-host/vst3-host/src/main.cpp 后重试。",
        });
      }
      const result = await runProbe(plugin.executablePath);
      return sendJson(res, result.ok ? 200 : 502, {
        ...result,
        pluginId: plugin.id,
        name: plugin.name,
        executablePath: plugin.executablePath,
      });
    }
    if (req.method === "POST" && req.url === "/inspect") {
      const body = await readJsonBody(req);
      if (!pluginCache) pluginCache = await enumerateVst3Plugins();
      const plugin = resolveProbePlugin(body || {});
      if (!plugin) {
        return sendJson(res, 400, { ok: false, errorCode: "VST3_PLUGIN_NOT_FOUND", error: "找不到可检查的 VST3 插件" });
      }
      if (!(await fileExists(VST3_PROBE_BINARY))) {
        return sendJson(res, 501, { ok: false, errorCode: "VST3_PROBE_BINARY_MISSING", error: "VST3 inspect 未构建" });
      }
      const result = await runInspect(plugin.path || plugin.executablePath);
      return sendJson(res, result.ok ? 200 : 502, {
        ...result,
        pluginId: plugin.id,
        name: plugin.name,
        executablePath: plugin.executablePath,
      });
    }
    if (req.method === "GET" && req.url === "/gui/state") {
      return sendJson(res, 200, {
        ok: true,
        open: Boolean(guiSession.open && guiSession.process),
        effectId: guiSession.effectId,
        pluginId: guiSession.pluginId,
        name: guiSession.name,
        parameters: guiSession.parameters,
        error: guiSession.error || "",
        nativeSessionId: guiSession.sessionId,
        processId: Number(guiSession.process?.pid) || guiSession.processId || 0,
      });
    }
    if (req.method === "POST" && req.url === "/gui/open") {
      const body = await readJsonBody(req);
      if (!pluginCache) pluginCache = await enumerateVst3Plugins();
      const plugin = (pluginCache || []).find((item) => item.id === String(body.pluginId || ""));
      if (!plugin) return sendJson(res, 404, { ok: false, errorCode: "VST3_GUI_PLUGIN_NOT_FOUND", error: "找不到 VST3 插件" });
      if (!(await fileExists(VST3_GUI_BINARY))) return sendJson(res, 501, { ok: false, errorCode: "VST3_GUI_BINARY_MISSING", error: "VST3 GUI 宿主未构建" });
      await closeGuiSession();
      const effectId = String(body.effectId || body.pluginId || "");
      const child = spawn(VST3_GUI_BINARY, ["--gui", plugin.path, effectId, plugin.name], { stdio: ["pipe", "pipe", "pipe"] });
      guiSession = {
        process: child,
        processId: Number(child.pid) || 0,
        sessionId: crypto.randomUUID(),
        open: false,
        effectId,
        pluginId: plugin.id,
        name: plugin.name,
        parameters: { ...(body.parameters || {}) },
        error: "",
      };
      let stdoutBuffer = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        stdoutBuffer += chunk;
        let index;
        while ((index = stdoutBuffer.indexOf("\n")) >= 0) {
          const line = stdoutBuffer.slice(0, index).trim();
          stdoutBuffer = stdoutBuffer.slice(index + 1);
          handleGuiLine(child, line);
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => { if (guiSession.process === child) guiSession.error = String(chunk).trim(); });
      child.on("exit", () => { if (guiSession.process === child) guiSession = { ...guiSession, process: null, open: false }; });
      const ready = await waitForGuiReady(child, 12000);
      if (!ready.ok) { await closeGuiSession(); return sendJson(res, 422, ready); }
      for (const [paramId, value] of Object.entries(body.parameters || {})) writeGuiCommand(`SET\t${paramId}\t${Number(value)}`);
      return sendJson(res, 200, {
        ok: true,
        opened: true,
        effectId,
        pluginId: plugin.id,
        name: plugin.name,
        nativeSessionId: guiSession.sessionId,
        processId: guiSession.processId,
      });
    }
    if (req.method === "POST" && req.url === "/gui/parameters") {
      const body = await readJsonBody(req);
      if (!guiSession.process || !guiSession.open) return sendJson(res, 409, { ok: false, error: "VST3 原生界面未打开" });
      const parameters = body.parameters || body || {};
      for (const [paramId, value] of Object.entries(parameters)) {
        const numeric = Number(value);
        if (!Number.isFinite(numeric)) continue;
        guiSession.parameters[String(paramId)] = numeric;
        writeGuiCommand(`SET\t${paramId}\t${numeric}`);
      }
      return sendJson(res, 200, { ok: true, updated: true });
    }
    if (req.method === "POST" && req.url === "/gui/close") {
      await closeGuiSession();
      return sendJson(res, 200, { ok: true, closed: true });
    }
    if (req.method === "POST" && req.url === "/render") {
      const body = await readJsonBody(req);
      if (!(await fileExists(VST3_RENDER_BINARY))) {
        return sendJson(res, 501, {
          errorCode: "VST3_AUDIO_PROCESS_NOT_READY",
          error: "VST3 音频处理宿主未构建",
          next: "构建 native-host/vst3-host/build/chatdaw-vst3-host 后重试。",
        });
      }
      const result = await renderVst3Chain(body || {});
      return sendJson(res, result.ok ? 200 : result.status || 500, result);
    }
    sendJson(res, 404, { error: "接口不存在" });
  } catch (err) {
    sendJson(res, 500, { error: err.message || String(err) });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`ChatDaw VST3 host -> http://127.0.0.1:${PORT}`);
});

startRealtimeVst3Server({
  port: REALTIME_PORT,
  binary: VST3_REALTIME_BINARY,
  getPlugin: async (pluginId) => {
    if (!pluginCache) pluginCache = await enumerateVst3Plugins();
    return (pluginCache || []).find((plugin) => plugin.id === pluginId) || null;
  },
  isPluginAllowed: (plugin) => KNOWN_AUDIO_INCOMPATIBILITIES.get(plugin?.name) || true,
  persistentSessions: VST3_PERSISTENT_SESSIONS,
  persistentSessionIdleMs: VST3_PERSISTENT_SESSION_IDLE_MS,
});

async function enumerateVst3Plugins() {
  const plugins = [];
  for (const dir of VST3_DIRS) {
    let entries = [];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.endsWith(".vst3")) continue;
      const bundlePath = path.join(dir, entry.name);
      const info = await readBundleInfo(bundlePath);
      const executableName = info.CFBundleExecutable || path.basename(entry.name, ".vst3");
      const executablePath = path.join(bundlePath, "Contents", "MacOS", executableName);
      const executableOk = await fileExists(executablePath);
      const baseName = path.basename(entry.name, ".vst3");
      const name = info.CFBundleName || info.CFBundleDisplayName || baseName;
      const audioIncompatibility = KNOWN_AUDIO_INCOMPATIBILITIES.get(name) || "";
      plugins.push({
        id: `native:vst3:${Buffer.from(bundlePath).toString("base64url")}`,
        name,
        shortName: name.length > 18 ? name.slice(0, 18) : name,
        provider: "native:vst3",
        format: "VST3",
        path: bundlePath,
        executablePath: executableOk ? executablePath : "",
        bundleIdentifier: info.CFBundleIdentifier || "",
        loadState: audioIncompatibility ? "audio-incompatible" : executableOk ? "ready" : "missing-executable",
        audioReady: executableOk && await fileExists(VST3_RENDER_BINARY) && !audioIncompatibility,
        moduleProbeReady: executableOk && await fileExists(VST3_PROBE_BINARY),
        guiAvailable: executableOk && await fileExists(VST3_GUI_BINARY),
        realtimeReady: executableOk && await fileExists(VST3_REALTIME_BINARY) && !audioIncompatibility,
        realtimePort: REALTIME_PORT,
        hostManaged: true,
        params: [],
        note: audioIncompatibility || (executableOk ? "VST3 module 已识别；支持 factory probe、原生 GUI、mono/stereo 时间线实时处理和离线渲染。" : "未找到 VST3 可执行文件。"),
      });
    }
  }
  return plugins.sort((a, b) => a.name.localeCompare(b.name));
}


function resolveGuiPlugin(body) {
  const pluginId = String(body.pluginId || "");
  const requestedPath = String(body.path || body.bundlePath || "");
  if (pluginId) {
    const found = (pluginCache || []).find((plugin) => plugin.id === pluginId);
    if (found?.path) return found;
  }
  if (requestedPath && requestedPath.endsWith(".vst3")) {
    return {
      id: pluginId,
      name: body.name || path.basename(requestedPath, ".vst3"),
      path: requestedPath,
    };
  }
  return null;
}

async function readBundleInfo(bundlePath) {
  const plistPath = path.join(bundlePath, "Contents", "Info.plist");
  try {
    const stdout = await execFileText("/usr/bin/plutil", ["-convert", "json", "-o", "-", plistPath]);
    return JSON.parse(stdout);
  } catch {
    return {};
  }
}

function execFileText(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 5000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function resolveProbePlugin(body) {
  const requestedPath = String(body.executablePath || body.path || "");
  if (requestedPath && requestedPath.endsWith(".vst3")) {
    return null;
  }
  if (requestedPath) {
    return {
      id: body.pluginId || "",
      name: body.name || path.basename(requestedPath),
      executablePath: requestedPath,
    };
  }
  const pluginId = String(body.pluginId || "");
  return (pluginCache || []).find((plugin) => plugin.id === pluginId && plugin.executablePath) || null;
}

function runProbe(executablePath) {
  return new Promise((resolve) => {
    execFile(VST3_PROBE_BINARY, [executablePath], { timeout: 15000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && !stdout) {
        resolve({ ok: false, errorCode: "VST3_PROBE_PROCESS_FAILED", error: stderr || error.message });
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        resolve({ ok: false, errorCode: "VST3_PROBE_RESPONSE_INVALID", error: stdout || stderr || "无法解析 probe 响应" });
      }
    });
  });
}

function runInspect(executablePath) {
  return new Promise((resolve) => {
    execFile(VST3_PROBE_BINARY, ["--inspect", executablePath], { timeout: 30000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && !stdout) {
        resolve({ ok: false, errorCode: "VST3_INSPECT_PROCESS_FAILED", error: stderr || error.message });
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        resolve({ ok: false, errorCode: "VST3_INSPECT_RESPONSE_INVALID", error: stdout || stderr || "无法解析 inspect 响应" });
      }
    });
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      text += chunk;
      if (text.length > 8 * 1024 * 1024) reject(new Error("请求体过大"));
    });
    req.on("end", () => {
      try {
        resolve(text ? JSON.parse(text) : {});
      } catch (error) {
        reject(new Error(`JSON 请求体无效：${error.message}`));
      }
    });
    req.on("error", reject);
  });
}

async function renderVst3Chain(body) {
  const chain = Array.isArray(body.chain) ? body.chain.filter((fx) => !fx?.bypass) : [];
  const inputPath = body.input?.path;
  const outputPath = body.output?.path;
  if (!chain.length) return { ok: false, status: 400, errorCode: "VST3_RENDER_CHAIN_EMPTY", error: "VST3 render 缺少插件链" };
  if (!inputPath || !outputPath) {
    return { ok: false, status: 400, errorCode: "VST3_RENDER_PATHS_MISSING", error: "VST3 render 缺少 input.path 或 output.path" };
  }
  if (!pluginCache) pluginCache = await enumerateVst3Plugins();

  let currentInput = inputPath;
  const cleanup = [];
  const renderedPlugins = [];
  let appliedParamEvents = 0;
  let latencySamples = 0;
  const requestedSidechainEffectId = String(body.sidechainTargetEffectId || "");
  const requestedSidechainPluginId = String(body.sidechainTargetPluginId || "");
  try {
    for (let index = 0; index < chain.length; index++) {
      const fx = chain[index];
      const plugin = pluginCache.find((item) => item.id === fx.pluginId && item.executablePath);
      if (!plugin) {
        return {
          ok: false,
          status: 404,
          errorCode: "VST3_PLUGIN_NOT_FOUND",
          error: `VST3 插件不存在或缺少可执行文件：${fx.name || fx.pluginId}`,
          failedPluginIds: [fx.pluginId].filter(Boolean),
        };
      }
      const audioIncompatibility = KNOWN_AUDIO_INCOMPATIBILITIES.get(plugin.name) || "";
      if (audioIncompatibility) {
        return {
          ok: false,
          status: 422,
          errorCode: "VST3_PLUGIN_AUDIO_INCOMPATIBLE",
          error: audioIncompatibility,
          failedPluginIds: [fx.pluginId].filter(Boolean),
        };
      }
      const isLast = index === chain.length - 1;
      const currentOutput = isLast
        ? outputPath
        : path.join(os.tmpdir(), `chatdaw-vst3-chain-${process.pid}-${Date.now()}-${index}.wav`);
      if (!isLast) cleanup.push(currentOutput);
      const requestPath = path.join(os.tmpdir(), `chatdaw-vst3-render-${process.pid}-${Date.now()}-${index}.json`);
      const responsePath = requestPath.replace(/\.json$/, "-response.json");
      try {
        const shouldInjectSidechain = Boolean(body.sidechainInput) && (
          requestedSidechainEffectId
            ? String(fx.effectId || fx.id || "") === requestedSidechainEffectId
            : requestedSidechainPluginId
              ? String(fx.pluginId || "") === requestedSidechainPluginId
              : index === 0
        );
        const renderBody = {
          ...body,
          input: { kind: "file", path: currentInput },
          output: { kind: "file", path: currentOutput },
          chain: [{ ...fx, bundlePath: plugin.path, executablePath: plugin.executablePath }],
        };
        if (!shouldInjectSidechain) delete renderBody.sidechainInput;
        await fs.writeFile(requestPath, JSON.stringify(renderBody));
        const result = await runRenderBinary(requestPath, responsePath);
        if (!result.ok) {
          return { ...result, failedPluginIds: [fx.pluginId].filter(Boolean) };
        }
        renderedPlugins.push({
          pluginId: fx.pluginId,
          name: fx.name || plugin.name,
          appliedParamEvents: Number(result.appliedParamEvents || 0),
          parameterCount: Number(result.parameterCount || 0),
          latencySamples: Number(result.latencySamples || 0),
          latencyKnown: result.latencyKnown === true,
          sidechainInjected: result.sidechainInjected === true,
        });
        appliedParamEvents += Number(result.appliedParamEvents || 0);
        latencySamples += Number(result.latencySamples || 0);
        currentInput = currentOutput;
      } finally {
        await fs.unlink(requestPath).catch(() => {});
        await fs.unlink(responsePath).catch(() => {});
      }
    }
    return {
      ok: true,
      output: { kind: "file", path: outputPath },
      durationSec: body.durationSec || 0,
      sampleRate: body.sampleRate || 44100,
      channels: body.channels || 2,
      renderedPlugins,
      appliedParamEvents,
      latencySamples,
      latencyKnown: renderedPlugins.every((item) => item.latencyKnown === true),
      sidechainInjected: renderedPlugins.some((item) => item.sidechainInjected === true),
    };
  } finally {
    await Promise.all(cleanup.map((filePath) => fs.unlink(filePath).catch(() => {})));
  }
}

function runRenderBinary(requestPath, responsePath) {
  return new Promise((resolve) => {
    execFile(VST3_RENDER_BINARY, ["--render", requestPath, responsePath], { timeout: 90000, maxBuffer: 1024 * 1024 }, async (error, stdout, stderr) => {
      try {
        const result = JSON.parse(await fs.readFile(responsePath, "utf8"));
        resolve(result);
      } catch {
        resolve({
          ok: false,
          status: error?.killed ? 504 : 500,
          errorCode: error?.killed ? "VST3_RENDER_TIMEOUT" : "VST3_RENDER_PROCESS_FAILED",
          error: stderr || stdout || error?.message || "VST3 render binary 无响应",
        });
      }
    });
  });
}

function handleGuiLine(child, line) {
  if (!line || guiSession.process !== child) return;
  const parts = line.split("\t");
  if (parts[0] === "READY") { guiSession.open = true; guiSession.error = ""; return; }
  if (parts[0] === "PARAM" && parts.length >= 3) {
    const value = Number(parts[2]);
    if (Number.isFinite(value)) guiSession.parameters[String(parts[1])] = value;
    return;
  }
  if (parts[0] === "CLOSED") { guiSession.open = false; return; }
  if (parts[0] === "ERROR") { guiSession.error = parts.slice(2).join("\t") || parts[1] || "VST3 GUI error"; }
}

function waitForGuiReady(child, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (guiSession.process !== child) { clearInterval(timer); resolve({ ok: false, errorCode: "VST3_GUI_PROCESS_EXITED", error: guiSession.error || "VST3 GUI 进程已退出" }); return; }
      if (guiSession.open) { clearInterval(timer); resolve({ ok: true }); return; }
      if (guiSession.error) { clearInterval(timer); resolve({ ok: false, errorCode: "VST3_GUI_OPEN_FAILED", error: guiSession.error }); return; }
      if (Date.now() - started >= timeoutMs) { clearInterval(timer); resolve({ ok: false, errorCode: "VST3_GUI_OPEN_TIMEOUT", error: "VST3 原生界面打开超时" }); }
    }, 50);
  });
}

function writeGuiCommand(line) {
  if (guiSession.process?.stdin?.writable) guiSession.process.stdin.write(`${line}\n`);
}

function emptyGuiSession() {
  return {
    process: null,
    processId: 0,
    sessionId: "",
    open: false,
    effectId: "",
    pluginId: "",
    name: "",
    parameters: {},
    error: "",
  };
}

async function closeGuiSession() {
  const child = guiSession.process;
  if (!child) { guiSession = emptyGuiSession(); return; }
  try { if (child.stdin?.writable) child.stdin.write("CLOSE\n"); } catch {}
  await new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    child.once("exit", finish);
    setTimeout(() => { try { child.kill("SIGTERM"); } catch {} finish(); }, 1000);
  });
  guiSession = emptyGuiSession();
}
