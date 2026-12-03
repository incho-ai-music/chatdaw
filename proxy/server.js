/**
 * ChatDaw — 本地极薄代理
 * - 静态托管 ../web
 * - OpenAI-compatible text chat + tools
 * - Suno generate + 轮询
 */
const path = require("path");
const fs = require("fs/promises");
const os = require("os");
const { randomUUID, createHash } = require("crypto");
const { spawn } = require("child_process");
const fsSync = require("fs");
const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
const { registerChatRoute } = require("./modules/text/routes.js");
const { registerMusicGeneration } = require("./modules/music/generation.js");
const { ACCOMPANIMENT_TOOLS, ACCOMPANIMENT_PROMPT } = require("./modules/text/accompaniment-contract.js");
const { CHORD_COPY_TOOLS, CHORD_COPY_PROMPT } = require("./modules/text/chord-copy-contract.js");
const { CHORD_EDIT_TOOLS, CHORD_EDIT_PROMPT } = require("./modules/text/chord-edit-contract.js");
const { SONG_SECTION_TOOLS, SONG_SECTION_PROMPT } = require("./modules/text/song-section-contract.js");
const { shouldAutoBlacklistRenderFailure } = require("./modules/native/render-policy.js");
const { createDiagnostics, registerDiagnostics } = require("./modules/diagnostics/index.js");

dotenv.config({ path: path.join(__dirname, ".env") });

const PORT = Number(process.env.PORT || 8787);
const TEXT_API_BASE_URL = explicitModelBaseUrl(
  process.env.TEXT_API_BASE_URL ||
    process.env.MODEL_API_BASE_URL ||
    ""
);
const TEXT_API_KEY = process.env.TEXT_API_KEY || process.env.MODEL_API_KEY || "";
const TEXT_MODEL =
  process.env.TEXT_MODEL || process.env.MODEL_NAME || "";
const TEXT_PROVIDER_NAME = process.env.TEXT_PROVIDER_NAME || "文本助手";
const IMAGE_API_BASE_URL = explicitModelBaseUrl(process.env.IMAGE_API_BASE_URL || "");
const IMAGE_API_KEY = process.env.IMAGE_API_KEY || "";
const IMAGE_MODEL = process.env.IMAGE_MODEL || "";
const VOLCENGINE_ATA_APP_ID =
  process.env.VOLCENGINE_ATA_APP_ID || process.env.VOLCENGINE_APP_ID || "";
const VOLCENGINE_ATA_ACCESS_TOKEN =
  process.env.VOLCENGINE_ATA_ACCESS_TOKEN ||
  process.env.VOLCENGINE_ACCESS_TOKEN ||
  process.env.VOLCENGINE_ATA_API_KEY ||
  process.env.VOLCENGINE_API_KEY ||
  "";
const VOLCENGINE_ATA_BASE_URL = normalizeBaseUrl(
  process.env.VOLCENGINE_ATA_BASE_URL || "https://openspeech.bytedance.com"
);
const VOLCENGINE_ATA_TIMEOUT_MS = Math.max(
  10000,
  Math.min(180000, Number(process.env.VOLCENGINE_ATA_TIMEOUT_MS) || 90000)
);
const { createTextSettings } = require("./modules/text/settings.js");
const textSettings = createTextSettings({
  directory: path.join(__dirname, ".runtime"),
  normalizeBase: explicitModelBaseUrl,
  initial: { baseUrl: TEXT_API_BASE_URL, model: TEXT_MODEL, apiKey: TEXT_API_KEY },
  timeoutMs: Math.max(1000, Math.min(180000, Number(process.env.TEXT_API_TIMEOUT_MS) || 90000)),
});
const textClient = textSettings.client;
const SUNO_API_KEY = process.env.SUNO_API_KEY || "";
const SUNO_CALLBACK_URL =
  process.env.SUNO_CALLBACK_URL || "https://example.com/suno-callback";
const SUNO_MODEL = process.env.SUNO_MODEL || "V4_5ALL";
const YINCHAO_API_KEY = process.env.YINCHAO_API_KEY || "";
const { createMusicSettings } = require("./modules/music/settings.js");
const musicSettings = createMusicSettings({
  directory: path.join(__dirname, ".runtime"),
  legacy: { sunoKey: SUNO_API_KEY, sunoModel: SUNO_MODEL, callbackUrl: SUNO_CALLBACK_URL, yinchaoKey: YINCHAO_API_KEY },
});
const NATIVE_HOST_URL = normalizeBaseUrl(
  process.env.NATIVE_HOST_URL || "http://127.0.0.1:8799"
);
const CLAP_HOST_URL = "";
const VST3_HOST_URL = normalizeBaseUrl(
  process.env.VST3_HOST_URL || "http://127.0.0.1:8802"
);
const VST3_REALTIME_PORT = Math.max(
  1,
  Math.min(65535, Number(process.env.CHATDAW_VST3_REALTIME_PORT) || 8806)
);
const GUI_HOST_URL = normalizeBaseUrl(
  process.env.GUI_HOST_URL || "http://127.0.0.1:8803"
);
const AUDIO_RETURN_HOST_URL = normalizeBaseUrl(
  process.env.AUDIO_RETURN_HOST_URL || "http://127.0.0.1:8804"
);
const AUTO_BLACKLIST_NATIVE_RENDER_FAILURES =
  process.env.AUTO_BLACKLIST_NATIVE_RENDER_FAILURES !== "0";
const AUTO_START_NATIVE_SERVICES = process.env.AUTO_START_NATIVE_SERVICES === "1";
let nativePluginCache = { ts: 0, plugins: [] };
let clapPluginCache = { ts: 0, plugins: [] };
let vst3PluginCache = { ts: 0, plugins: [] };
let activeNativeGuiProvider = "native:au";
const PLUGIN_BLACKLIST_PATH = path.join(__dirname, "../native-host/plugin-blacklist.json");

const PLUGIN_SCAN_DIRS = [
  { provider: "native:vst3", format: "VST3", dir: "/Library/Audio/Plug-Ins/VST3", ext: ".vst3" },
  { provider: "native:vst3", format: "VST3", dir: path.join(os.homedir(), "Library/Audio/Plug-Ins/VST3"), ext: ".vst3" },
  { provider: "native:au", format: "AU", dir: "/Library/Audio/Plug-Ins/Components", ext: ".component" },
  { provider: "native:au", format: "AU", dir: path.join(os.homedir(), "Library/Audio/Plug-Ins/Components"), ext: ".component" },
];

const PROJECT_ROOT = path.join(__dirname, "..");
const INSTANCE_ID = createHash("sha256").update(PROJECT_ROOT).digest("hex");
const diagnostics = createDiagnostics({
  directory: path.join(os.homedir(), "Library", "Logs", "ChatDaw", INSTANCE_ID.slice(0, 12), String(PORT)),
  version: require("./package.json").version + "-RC2",
});
let shuttingDown = false;
const managedNativeProcesses = new Map();
let nativeServiceStartPromise = null;

function hostPort(url, fallback) {
  try {
    return Number(new URL(url).port) || fallback;
  } catch {
    return fallback;
  }
}

const NATIVE_SERVICE_DEFINITIONS = [
  {
    id: "native",
    name: "AU 音频宿主",
    url: NATIVE_HOST_URL,
    command: path.join(PROJECT_ROOT, "native-host/au-host/.build/debug/chatdaw-au-host"),
    args: [],
    cwd: path.join(PROJECT_ROOT, "native-host/au-host"),
    env: { CHATDAW_AU_HOST_PORT: String(hostPort(NATIVE_HOST_URL, 8799)) },
  },
  {
    id: "gui",
    name: "AU 原生界面宿主",
    url: GUI_HOST_URL,
    command: path.join(PROJECT_ROOT, "native-host/au-host/.build/debug/chatdaw-au-gui"),
    args: [],
    cwd: path.join(PROJECT_ROOT, "native-host/au-host"),
    env: { CHATDAW_AU_GUI_PORT: String(hostPort(GUI_HOST_URL, 8803)) },
  },
  {
    id: "vst3",
    name: "VST3 宿主",
    url: VST3_HOST_URL,
    command: process.execPath,
    args: [path.join(PROJECT_ROOT, "native-host/vst3-host/vst3-host.js")],
    cwd: path.join(PROJECT_ROOT, "native-host/vst3-host"),
    env: {
      CHATDAW_VST3_HOST_PORT: String(hostPort(VST3_HOST_URL, 8802)),
      CHATDAW_VST3_REALTIME_PORT: String(VST3_REALTIME_PORT),
    },
  },
  {
    id: "audioReturn",
    name: "音频回传宿主",
    url: AUDIO_RETURN_HOST_URL,
    command: path.join(PROJECT_ROOT, "native-host/audio-return-host/.build/debug/chatdaw-audio-return-host"),
    args: [],
    cwd: path.join(PROJECT_ROOT, "native-host/audio-return-host"),
    env: {
      CHATDAW_AUDIO_RETURN_HOST_PORT: String(hostPort(AUDIO_RETURN_HOST_URL, 8804)),
      CHATDAW_AUDIO_BRIDGE_PORT: String(Number(process.env.CHATDAW_AUDIO_BRIDGE_PORT) || 8805),
    },
  },
];

function isLocalServiceUrl(value) {
  try {
    return ["127.0.0.1", "localhost", "::1"].includes(new URL(value).hostname);
  } catch {
    return false;
  }
}

async function waitForService(url, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const health = await requestHost(url, "/health", { timeoutMs: 700 });
    if (health.ok) return true;
    await new Promise((resolve) => setTimeout(resolve, 220));
  }
  return false;
}

async function startNativeService(definition) {
  const current = await requestHost(definition.url, "/health", { timeoutMs: 700 });
  if (current.ok) return { id: definition.id, name: definition.name, connected: true, started: false };
  if (!isLocalServiceUrl(definition.url)) {
    return { id: definition.id, name: definition.name, connected: false, started: false, error: "仅支持自动启动本机服务" };
  }
  const existing = managedNativeProcesses.get(definition.id);
  if (!existing || existing.exitCode !== null) {
    if (definition.command !== process.execPath && !fsSync.existsSync(definition.command)) {
      return { id: definition.id, name: definition.name, connected: false, started: false, error: "宿主尚未构建" };
    }
    const child = spawn(definition.command, definition.args, {
      cwd: definition.cwd,
      env: { ...process.env, ...definition.env },
      stdio: "ignore",
    });
    child.unref();
    child.on("error", (error) => {
      child.lastError = error.message;
      if (!shuttingDown) void diagnostics.host(definition.id, true, true);
    });
    child.on("exit", (code, signal) => {
      if (managedNativeProcesses.get(definition.id) === child) managedNativeProcesses.delete(definition.id);
      if (!shuttingDown) void diagnostics.host(definition.id, code !== 0 || Boolean(signal));
    });
    managedNativeProcesses.set(definition.id, child);
  }
  const connected = await waitForService(definition.url);
  const child = managedNativeProcesses.get(definition.id);
  return {
    id: definition.id,
    name: definition.name,
    connected,
    started: connected,
    error: connected ? undefined : child?.lastError || "启动超时",
  };
}

async function ensureNativeServices() {
  if (nativeServiceStartPromise) return nativeServiceStartPromise;
  nativeServiceStartPromise = Promise.all(NATIVE_SERVICE_DEFINITIONS.map(startNativeService))
    .finally(() => { nativeServiceStartPromise = null; });
  return nativeServiceStartPromise;
}

function isLoopbackRequest(req) {
  const address = String(req.socket?.remoteAddress || "");
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function stopManagedNativeServices() {
  for (const child of managedNativeProcesses.values()) {
    if (child.exitCode === null) child.kill("SIGTERM");
  }
  managedNativeProcesses.clear();
}

const app = express();
app.use((req, res, next) => {
  const host = req.headers.host?.toLowerCase();
  const port = req.socket.localPort;
  const allowed = [`localhost:${port}`, `127.0.0.1:${port}`];
  const site = req.headers["sec-fetch-site"];
  if (!isLoopbackRequest(req) || !allowed.includes(host)
      || (req.headers.origin && req.headers.origin !== `http://${host}`)
      || (site && site !== "same-origin" && site !== "none")) {
    return res.status(403).json({ error: "只允许本机同源访问", code: "LOCAL_ORIGIN_REQUIRED" });
  }
  res.set("X-Frame-Options", "DENY");
  next();
});
app.use("/api/diagnostics", express.json({ limit: "1kb" }));
registerDiagnostics(app, diagnostics);
app.use(express.json({ limit: "100mb" }));
app.use(express.static(path.join(__dirname, "../web")));

app.get("/api/model-settings", (_req, res) => res.set("Cache-Control", "no-store").json({
  text: textSettings.status(), music: musicSettings.status(),
}));
app.put("/api/model-settings/text", async (req, res) => {
  if (!req.is("application/json")) return res.status(415).json({ error: "需要 JSON 配置" });
  res.set("Cache-Control", "no-store");
  try { res.json(await textSettings.save(req.body)); }
  catch (error) { res.status(error.status || 500).json({ error: error.status ? error.message : "未能保存本机配置，请检查文件权限。" }); }
});
app.put("/api/model-settings/music", async (req, res) => {
  if (!req.is("application/json")) return res.status(415).json({ error: "需要 JSON 配置" });
  res.set("Cache-Control", "no-store");
  try { res.json(await musicSettings.save(req.body)); }
  catch (error) { res.status(error.status || 500).json({ error: error.status ? error.message : "未能保存本机配置，请检查文件权限。" }); }
});

app.get("/api/health", async (_req, res) => {
  const [native, gui, clap, vst3, audioReturn] = await Promise.all([
    getNativeHostHealth(),
    getGuiHostHealth(),
    getClapHostHealth(),
    getVst3HostHealth(),
    getAudioReturnHostHealth(),
  ]);
  res.json({
    ok: true,
    app: "chatdaw",
    instance: INSTANCE_ID,
    coreReady: true,
    nativeAutoStart: AUTO_START_NATIVE_SERVICES,
    textAssistant: textClient.configured,
    textProvider: TEXT_PROVIDER_NAME,
    textApiBaseUrl: textSettings.status().baseUrl,
    textModel: textSettings.status().model,
    imageGeneration: Boolean(IMAGE_API_BASE_URL && IMAGE_API_KEY && IMAGE_MODEL),
    imageModel: IMAGE_MODEL,
    lrcAlignment: Boolean(VOLCENGINE_ATA_APP_ID && VOLCENGINE_ATA_ACCESS_TOKEN),
    // 保留旧字段，避免旧版前端读取健康状态时报错。
    deepseek: textClient.configured,
    musicModel: musicSettings.status().configured,
    yinchao: { configured: musicSettings.current()?.provider === "yinchao", reference: false, extend: false },
    model: textSettings.status().model,
    nativeHostUrl: NATIVE_HOST_URL,
    clapHostUrl: CLAP_HOST_URL,
    vst3HostUrl: VST3_HOST_URL,
    guiHostUrl: GUI_HOST_URL,
    audioReturnHostUrl: AUDIO_RETURN_HOST_URL,
    services: {
      native,
      gui,
      clap,
      vst3,
      audioReturn,
      requiredReady: Boolean(native.connected && vst3.connected),
      guiReady: Boolean(gui.connected && gui.guiReady),
    },
  });
});

app.post("/api/services/start", async (req, res) => {
  if (!isLoopbackRequest(req)) return res.status(403).json({ error: "仅允许从本机启动音频服务" });
  const results = await ensureNativeServices();
  const ready = results.every((service) => service.connected);
  res.status(ready ? 200 : 503).json({ ok: ready, results });
});

app.get("/api/native-host/health", async (_req, res) => {
  const health = await getNativeHostHealth();
  res.status(health.connected ? 200 : 503).json(health);
});

app.get("/api/audio-return-host/health", async (_req, res) => {
  const health = await getAudioReturnHostHealth();
  res.status(health.connected ? 200 : 503).json(health);
});

app.get("/api/audio-return-host/devices", async (_req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/devices", { timeoutMs: 5000 });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.get("/api/audio-return-host/state", async (_req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/state", { timeoutMs: 5000 });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.get("/api/audio-return-host/realtime/devices", async (_req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/realtime/devices", { timeoutMs: 5000 });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.get("/api/audio-return-host/realtime/readiness", async (_req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/realtime/devices", { timeoutMs: 5000 });
  if (!upstream.ok) return res.status(upstream.status).json(upstream.body);
  res.status(200).json(buildRealtimeLoopbackReadiness(upstream.body?.devices));
});

app.get("/api/audio-return-host/realtime/state", async (_req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/realtime/state", { timeoutMs: 5000 });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.get("/api/audio-return-host/realtime/bridge/state", async (_req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/realtime/bridge/state", { timeoutMs: 5000 });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.post("/api/audio-return-host/realtime/bridge/stop", async (_req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/realtime/bridge/stop", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    timeoutMs: 5000,
  });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.post("/api/audio-return-host/realtime/start", async (req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/realtime/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req.body || {}),
    timeoutMs: 20000,
  });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.post("/api/audio-return-host/realtime/parameters", async (req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/realtime/parameters", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req.body || {}),
    timeoutMs: 5000,
  });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.post("/api/audio-return-host/realtime/self-test", async (req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/realtime/self-test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req.body || {}),
    timeoutMs: 20000,
  });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.post("/api/audio-return-host/realtime/aux-self-test", async (req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/realtime/aux-self-test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req.body || {}),
    timeoutMs: 20000,
  });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.post("/api/audio-return-host/realtime/aux-probe", async (req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/realtime/aux-probe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req.body || {}),
    timeoutMs: 30000,
  });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.post("/api/audio-return-host/realtime/stop", async (_req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/realtime/stop", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    timeoutMs: 5000,
  });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.get("/api/audio-return-host/buffer", async (_req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/buffer", { timeoutMs: 5000 });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.post("/api/audio-return-host/start", async (req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req.body || {}),
    timeoutMs: 10000,
  });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.post("/api/audio-return-host/stop", async (_req, res) => {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/stop", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    timeoutMs: 5000,
  });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.post("/api/native-host/sidechain/prepare", async (req, res) => {
  const contract = buildNativeSidechainContractResponse(req.body || {});
  res.status(200).json(contract);
});

app.get("/api/native-host/gui/health", async (_req, res) => {
  const health = await getGuiHostHealth();
  res.status(health.connected ? 200 : 503).json(health);
});

app.get("/api/native-host/plugins", async (_req, res) => {
  const upstream = await requestNativeHost("/plugins", { timeoutMs: 60000 });
  if (!upstream.ok) return res.status(upstream.status).json(upstream.body);
  res.json(upstream.body);
});

app.post("/api/native-host/gui/open", async (req, res) => {
  const provider = String(req.body?.provider || "native:au");
  const isVst3 = provider === "native:vst3";
  const upstream = await requestHost(isVst3 ? VST3_HOST_URL : GUI_HOST_URL, isVst3 ? "/gui/open" : "/open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req.body || {}),
    timeoutMs: 15000,
  });
  if (upstream.ok) activeNativeGuiProvider = isVst3 ? "native:vst3" : "native:au";
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.post("/api/native-host/gui/close", async (_req, res) => {
  const isVst3 = activeNativeGuiProvider === "native:vst3";
  const upstream = await requestHost(isVst3 ? VST3_HOST_URL : GUI_HOST_URL, isVst3 ? "/gui/close" : "/close", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    timeoutMs: 5000,
  });
  if (upstream.ok) activeNativeGuiProvider = "native:au";
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.get("/api/native-host/gui/state", async (_req, res) => {
  const isVst3 = activeNativeGuiProvider === "native:vst3";
  const upstream = await requestHost(isVst3 ? VST3_HOST_URL : GUI_HOST_URL, isVst3 ? "/gui/state" : "/state", { timeoutMs: 5000 });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.post("/api/native-host/gui/parameters", async (req, res) => {
  const isVst3 = (req.body?.provider || activeNativeGuiProvider) === "native:vst3";
  const upstream = await requestHost(isVst3 ? VST3_HOST_URL : GUI_HOST_URL, isVst3 ? "/gui/parameters" : "/parameters", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req.body || {}),
    timeoutMs: 5000,
  });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.post("/api/native-host/sidechain/self-test", async (req, res) => {
  const upstream = await requestHost(NATIVE_HOST_URL, "/sidechain/self-test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req.body || {}),
    timeoutMs: 30000,
  });
  res.status(upstream.ok ? 200 : upstream.status).json(upstream.body);
});

app.post("/api/native-host/render", async (req, res) => {
  const prepared = await prepareNativeRenderBody(req.body || {});
  const upstream = await renderNativeChain(prepared.body);
  if (!upstream.ok) {
    await maybeBlacklistFailedNativePlugins(prepared.body, upstream);
    await cleanupFiles(prepared.cleanup);
    return res.status(upstream.status).json(upstream.body);
  }
  const responseBody = await attachRenderedAudio(upstream.body);
  const signalVerification = await verifyRenderedSignal(prepared.body.input?.path, responseBody);
  if (signalVerification) responseBody.signalVerification = signalVerification;
  await cleanupFiles(prepared.cleanup);
  res.json(responseBody);
});

app.post("/api/native-host/render-instrument", async (req, res) => {
  const prepared = await prepareNativeInstrumentRenderBody(req.body || {});
  const upstream = await requestNativeHost("/render-instrument", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(prepared.body),
    timeoutMs: 90000,
  });
  if (!upstream.ok) {
    await cleanupFiles(prepared.cleanup);
    return res.status(upstream.status).json(upstream.body);
  }
  const responseBody = await attachRenderedAudio(upstream.body);
  await cleanupFiles(prepared.cleanup);
  res.json(responseBody);
});

app.get("/api/plugins/scan", async (req, res) => {
  const refresh = req.query.refresh === "1" || req.query.refresh === "true";
  if (refresh) nativePluginCache = { ts: 0, plugins: [] };
  if (refresh) clapPluginCache = { ts: 0, plugins: [] };
  if (refresh) vst3PluginCache = { ts: 0, plugins: [] };
  const results = [];
  const scanned = [];
  const nativeHost = await getNativeHostHealth();
  const clapHost = await getClapHostHealth();
  const vst3Host = await getVst3HostHealth();
  const blacklist = await readPluginBlacklist();
  const blocked = new Set(blacklist.plugins.map((item) => item.id));

  for (const spec of PLUGIN_SCAN_DIRS) {
    try {
      const entries = await fs.readdir(spec.dir, { withFileTypes: true });
      scanned.push({ dir: spec.dir, ok: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.endsWith(spec.ext)) continue;
        const fullPath = path.join(spec.dir, entry.name);
        const baseName = entry.name.slice(0, -spec.ext.length);
        const plugin = {
          id: `${spec.provider}:${encodePluginId(fullPath)}`,
          name: baseName,
          shortName: baseName,
          provider: spec.provider,
          format: spec.format,
          path: fullPath,
          loadState: "scanned",
          audioReady: false,
          params: [],
        };
        plugin.sidechainCapability = inferSidechainCapability(plugin);
        if (!blocked.has(plugin.id)) results.push(plugin);
      }
    } catch (err) {
      scanned.push({
        dir: spec.dir,
        ok: false,
        error: err.code || String(err.message || err),
      });
    }
  }

  if (nativeHost.connected) {
    const hosted = await getNativeHostPlugins();
    const hostedPlugins = hosted.ok && Array.isArray(hosted.body?.plugins) ? hosted.body.plugins : [];
    mergeHostedPlugins(results, hostedPlugins, blocked);
  }

  if (clapHost.connected) {
    const hosted = await getClapHostPlugins();
    const hostedPlugins = hosted.ok && Array.isArray(hosted.body?.plugins) ? hosted.body.plugins : [];
    mergeHostedPlugins(results, hostedPlugins, blocked);
  }

  if (vst3Host.connected) {
    const hosted = await getVst3HostPlugins();
    const hostedPlugins = hosted.ok && Array.isArray(hosted.body?.plugins) ? hosted.body.plugins : [];
    mergeHostedPlugins(results, hostedPlugins, blocked);
  }

  results.sort((a, b) => a.name.localeCompare(b.name));
  res.json({
    plugins: results,
    scanned,
    nativeHost,
    clapHost,
    vst3Host,
    blacklist: { count: blacklist.plugins.length },
    refreshed: refresh,
  });
});

app.get("/api/plugins/blacklist", async (_req, res) => {
  res.json(await readPluginBlacklist());
});

app.post("/api/plugins/probe", async (req, res) => {
  const { pluginId = "", id = "", timeoutMs } = req.body || {};
  const targetId = String(pluginId || id || "");
  if (!targetId) return res.status(400).json({ error: "插件 id 必填" });

  const plugin = await findKnownPlugin(targetId);
  if (!plugin) return res.status(404).json({ error: "插件不存在，请先刷新插件列表" });
  const isClap = plugin.format === "CLAP" && plugin.provider === "native:clap";
  const isVst3 = plugin.format === "VST3" && plugin.provider === "native:vst3";
  const isAu = plugin.format === "AU" && plugin.provider === "native:au";
  if (!isClap && !isVst3 && !isAu) {
    return res.status(400).json({ error: "当前只支持 AU、CLAP 或 VST3 插件 probe" });
  }

  const upstream = await requestHost(isClap ? CLAP_HOST_URL : isVst3 ? VST3_HOST_URL : NATIVE_HOST_URL, isClap || isAu ? "/probe" : "/inspect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      pluginId: targetId,
      id: targetId,
      ...(isClap ? { executablePath: plugin.executablePath } : {}),
      ...(isAu ? {
        componentType: plugin.componentType,
        componentSubType: plugin.componentSubType,
        componentManufacturer: plugin.componentManufacturer,
      } : {}),
      timeoutMs,
    }),
    timeoutMs: Math.max(2000, Math.min(35000, Number(timeoutMs) || (isVst3 ? 30000 : 10000))) + 1000,
  });
  if (!upstream.ok) return res.status(upstream.status).json(upstream.body);

  if (isClap && upstream.body?.plugin) {
    const audioPorts = normalizeAudioPorts(upstream.body.plugin.audioPorts) || { inputs: [], outputs: [] };
    const auxiliaryPorts = audioPorts.inputs.filter((port) => port.isAuxiliary);
    const clapPluginName = String(upstream.body.plugin.name || plugin.name || "");
    // Pro-C 2 has now been verified with a real main-input/aux-input DSP A/B render.
    // Keep generic CLAP plugins conservative until each vendor's response is verified.
    const clapSidechainReady = /Pro-C 2/i.test(clapPluginName) && auxiliaryPorts.length > 0;
    const next = {
      ...upstream.body.plugin,
      audioPorts,
      sidechainCapability: auxiliaryPorts.length ? {
        state: clapSidechainReady ? "ready" : "detected",
        detected: true,
        renderReady: clapSidechainReady,
        realtimeReady: false,
        inputPorts: auxiliaryPorts,
        reason: clapSidechainReady
          ? "CLAP Pro-C 2 的辅助输入端口、配置选择、参数事件和有效/静音主输入 DSP 差异均已验收；当前支持离线 Sidechain 渲染，实时路由仍待接入。"
          : "CLAP 辅助输入端口和离线缓冲注入已验证；尚未完成厂商插件 DSP 响应验收，暂不承诺 Sidechain 渲染可用。",
      } : {
        state: "unsupported",
        detected: false,
        renderReady: false,
        realtimeReady: false,
        inputPorts: [],
        reason: "CLAP probe 未发现可映射的辅助音频输入。",
      },
      note: auxiliaryPorts.length
        ? clapSidechainReady
          ? "CLAP Pro-C 2 已完成辅助输入 DSP 验收，可参与离线 Sidechain 渲染；实时路由仍未接入。"
          : "CLAP 参数与音频端口已探测；辅助输入缓冲可注入，DSP 响应仍待验收。"
        : "CLAP 参数与音频端口已探测，但没有可映射的辅助输入。",
    };
    clapPluginCache = {
      ts: Date.now(),
      plugins: upsertPlugin(clapPluginCache.plugins, next),
    };
    upstream.body.plugin = next;
  }
  if ((isVst3 || isAu) && upstream.body?.inputBuses) {
    const inputPorts = upstream.body.inputBuses.map((bus) => ({
      id: isAu ? `au:input:${bus.index}` : `vst3:input:${bus.index}`,
      name: bus.name || `输入 Bus ${Number(bus.index) + 1}`,
      channels: Number(bus.channelCount) || 0,
      isAuxiliary: bus.busType === "aux",
      type: bus.busType === "aux" ? "sidechain" : "main",
    }));
    const auxiliaryPorts = inputPorts.filter((port) => port.isAuxiliary);
    let sidechainCapability = auxiliaryPorts.length ? {
      state: "detected",
      detected: true,
      renderReady: isVst3,
      realtimeReady: false,
      inputPorts: auxiliaryPorts,
      reason: isVst3
        ? "VST3 kAux 输入 Bus 已探测并支持离线 Sidechain buffer 注入；实时注入仍待接入。"
        : "AU 已探测到辅助输入 Bus，正在执行真实双输入 Aux A/B 验证。",
    } : {
      state: "unsupported",
      detected: false,
      renderReady: false,
      realtimeReady: false,
      inputPorts: [],
      reason: isVst3 ? "VST3 插件没有 kAux 辅助输入 Bus。" : "AU 插件没有额外辅助输入 Bus。",
    };
    let auxProbe = null;
    if (isAu && auxiliaryPorts.length) {
      auxProbe = await requestHost(AUDIO_RETURN_HOST_URL, "/realtime/aux-probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          plugin: {
            effectId: targetId,
            pluginId: targetId,
            provider: plugin.provider,
            format: plugin.format,
            componentType: plugin.componentType,
            componentSubType: plugin.componentSubType,
            componentManufacturer: plugin.componentManufacturer,
            params: {},
          },
        }),
        timeoutMs: 30000,
      });
      if (auxProbe.ok && auxProbe.body?.ok === true) {
        sidechainCapability = {
          ...sidechainCapability,
          state: "ready",
          renderReady: true,
          realtimeReady: true,
          probe: auxProbe.body,
          reason: "AU 辅助输入已通过真实双输入逐块 A/B 验证，可用于离线与时间线实时 Sidechain。",
        };
      } else {
        sidechainCapability = {
          ...sidechainCapability,
          probe: auxProbe?.body || null,
          reason: `AU 已发现辅助输入，但真实双输入 A/B 未通过${auxProbe?.body?.error ? `：${auxProbe.body.error}` : ""}。`,
        };
      }
    }
    const next = {
      ...plugin,
      audioPorts: { inputs: inputPorts, outputs: (upstream.body.outputBuses || []).map((bus) => ({
        id: isAu ? `au:output:${bus.index}` : `vst3:output:${bus.index}`,
        name: bus.name || `输出 Bus ${Number(bus.index) + 1}`,
        channels: Number(bus.channelCount) || 0,
        isAuxiliary: bus.busType === "aux",
        type: bus.busType === "aux" ? "auxiliary" : "main",
      })) },
      params: Array.isArray(upstream.body.parameters) ? upstream.body.parameters : plugin.params,
      sidechainCapability,
      note: auxiliaryPorts.length
        ? isVst3
          ? "VST3 已探测到 kAux Sidechain Bus；支持离线辅助输入注入。"
          : sidechainCapability.renderReady
            ? "AU 已通过真实双输入 Aux A/B；支持离线与时间线实时 Sidechain。"
            : "AU 已探测到辅助输入 Bus，但真实 Aux A/B 尚未通过。"
        : isVst3 ? "VST3 已完成 Bus 探测，但没有 kAux Sidechain Bus。" : "AU 已完成 Bus 探测，但没有辅助输入。",
    };
    if (isVst3) vst3PluginCache = { ts: Date.now(), plugins: upsertPlugin(vst3PluginCache.plugins, next) };
    else nativePluginCache = { ts: Date.now(), plugins: upsertPlugin(nativePluginCache.plugins, next) };
    upstream.body.plugin = next;
  }
  res.json(upstream.body);
});

app.post("/api/plugins/blacklist", async (req, res) => {
  const { id, name = "", reason = "user-hidden" } = req.body || {};
  if (!id || typeof id !== "string") {
    return res.status(400).json({ error: "插件 id 必填" });
  }
  const blacklist = await readPluginBlacklist();
  const existing = blacklist.plugins.find((item) => item.id === id);
  if (existing) {
    existing.name = name || existing.name;
    existing.reason = reason || existing.reason;
    existing.updatedAt = new Date().toISOString();
  } else {
    blacklist.plugins.push({
      id,
      name,
      reason,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  await writePluginBlacklist(blacklist);
  nativePluginCache = { ts: 0, plugins: [] };
  res.json({ ok: true, blacklist });
});

app.delete("/api/plugins/blacklist/:id", async (req, res) => {
  const id = req.params.id;
  const blacklist = await readPluginBlacklist();
  const before = blacklist.plugins.length;
  blacklist.plugins = blacklist.plugins.filter((item) => item.id !== id);
  await writePluginBlacklist(blacklist);
  nativePluginCache = { ts: 0, plugins: [] };
  res.json({ ok: true, removed: before - blacklist.plugins.length });
});

function encodePluginId(value) {
  return Buffer.from(value).toString("base64url");
}

function normalizeBaseUrl(value) {
  return String(value || "").replace(/\/+$/, "");
}

function explicitModelBaseUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) {
      return normalizeBaseUrl(url.href);
    }
  } catch {}
  return "";
}

function nativeRenderTarget(chain = []) {
  const active = (Array.isArray(chain) ? chain : []).filter((fx) => !fx?.bypass);
  if (!active.length) return { ok: true, baseUrl: NATIVE_HOST_URL, format: "none" };
  const formats = new Set(active.map((fx) => String(fx.format || "").toUpperCase()));
  const providers = new Set(active.map((fx) => String(fx.provider || "")));
  if (formats.size === 1 && formats.has("AU")) return { ok: true, baseUrl: NATIVE_HOST_URL, format: "AU" };
  if (formats.size === 1 && formats.has("CLAP")) return { ok: true, baseUrl: CLAP_HOST_URL, format: "CLAP" };
  if (formats.size === 1 && formats.has("VST3")) return { ok: true, baseUrl: VST3_HOST_URL, format: "VST3" };
  if ([...providers].every((provider) => provider === "native:au")) return { ok: true, baseUrl: NATIVE_HOST_URL, format: "AU" };
  if ([...providers].every((provider) => provider === "native:clap")) return { ok: true, baseUrl: CLAP_HOST_URL, format: "CLAP" };
  if ([...providers].every((provider) => provider === "native:vst3")) return { ok: true, baseUrl: VST3_HOST_URL, format: "VST3" };
  return { ok: false, error: "当前 native render 暂不支持混合 AU/CLAP/VST3 插件链，请先分段渲染。" };
}

async function renderNativeChain(body = {}) {
  const segments = nativeRenderSegments(body.chain || []);
  if (!segments.ok) return { ok: false, status: 400, body: { error: segments.error } };
  if (!segments.items.length) return { ok: true, status: 200, body };
  const sidechainTarget = resolveNativeSidechainTarget(body);
  if (body.sidechainInput && !sidechainTarget.ok) {
    return { ok: false, status: 400, body: { error: sidechainTarget.error } };
  }
  const cleanup = [];
  const renderedSegments = [];
  let currentInput = body.input?.path;
  const finalOutput = body.output?.path;
  if (!currentInput || !finalOutput) {
    return { ok: false, status: 400, body: { error: "native render 缺少 input.path 或 output.path" } };
  }

  try {
    for (let index = 0; index < segments.items.length; index++) {
      const segment = segments.items[index];
      const isLast = index === segments.items.length - 1;
      const currentOutput = isLast
        ? finalOutput
        : path.join(os.tmpdir(), "chatdaw-native-host", `${randomUUID()}-segment-${index}.wav`);
      if (!isLast) cleanup.push(currentOutput);
      let requestBody = buildSegmentRenderBody({
        ...body,
        input: { kind: "file", path: currentInput },
        output: { kind: "file", path: currentOutput },
      }, segment, sidechainTarget);
      if (segment.format === "CLAP") {
        requestBody = await prepareClapSegmentRenderBody(requestBody, cleanup);
      }

      const upstream = await requestHost(segment.baseUrl, "/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
        timeoutMs: 60000,
      });
      if (!upstream.ok) {
        return {
          ...upstream,
          body: {
            ...(upstream.body || {}),
            failedSegment: { index, format: segment.format },
            failedPluginIds: segment.chain.map((fx) => fx.pluginId).filter(Boolean),
          },
        };
      }
      if (segments.items.length === 1) return upstream;
      renderedSegments.push({
        format: segment.format,
        count: segment.chain.length,
        renderedPlugins: upstream.body?.renderedPlugins,
        appliedParamEvents: upstream.body?.appliedParamEvents || 0,
        appliedAutomationEvents: Number.isFinite(upstream.body?.appliedAutomationEvents) ? upstream.body.appliedAutomationEvents : null,
        latencySamples: Number(upstream.body?.latencySamples || 0),
        latencyKnown: upstream.body?.latencyKnown === true,
        sidechainInjected: upstream.body?.sidechainInjected === true,
      });
      currentInput = currentOutput;
    }
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        output: { kind: "file", path: finalOutput },
        durationSec: body.durationSec || 0,
        sampleRate: body.sampleRate || 44100,
        channels: body.channels || 2,
        renderedSegments,
        renderedPlugins: renderedSegments.flatMap((item) => item.renderedPlugins || []),
        appliedParamEvents: renderedSegments.reduce((sum, item) => sum + item.appliedParamEvents, 0),
        appliedAUAutomationEvents: renderedSegments.some(item => item.format === "AU" && item.appliedAutomationEvents === null)
          ? null
          : renderedSegments.filter(item => item.format === "AU").reduce((sum, item) => sum + item.appliedAutomationEvents, 0),
        latencySamples: renderedSegments.reduce((sum, item) => sum + item.latencySamples, 0),
        latencyKnown: renderedSegments.every((item) => item.latencyKnown === true),
        sidechainInjected: renderedSegments.some((item) => item.sidechainInjected),
      },
    };
  } finally {
    await cleanupFiles(cleanup);
  }
}

async function prepareClapSegmentRenderBody(body = {}, cleanup = []) {
  const inputPath = body.input?.path;
  if (!inputPath) throw new Error("CLAP render 缺少 input.path");
  const directory = path.join(os.tmpdir(), "chatdaw-native-host");
  await fs.mkdir(directory, { recursive: true });
  const normalizedInput = path.join(directory, `${randomUUID()}-clap-input.wav`);
  await normalizeWavForClap(inputPath, normalizedInput);
  cleanup.push(normalizedInput);
  const next = {
    ...body,
    input: { ...(body.input || {}), kind: "file", path: normalizedInput },
  };
  if (body.sidechainInput?.path) {
    const normalizedSidechain = path.join(directory, `${randomUUID()}-clap-sidechain.wav`);
    await normalizeWavForClap(body.sidechainInput.path, normalizedSidechain);
    cleanup.push(normalizedSidechain);
    next.sidechainInput = { ...body.sidechainInput, kind: "file", path: normalizedSidechain };
  }
  return next;
}

function resolveNativeSidechainTarget(body = {}) {
  if (!body.sidechainInput) return { ok: true, effectId: "", pluginId: "" };
  const chain = (Array.isArray(body.chain) ? body.chain : []).filter((fx) => !fx?.bypass);
  const requestedEffectId = String(body.sidechainTargetEffectId || "");
  const requestedPluginId = String(body.sidechainTargetPluginId || "");
  const target = chain.find((fx) => {
    if (requestedEffectId) return String(fx.effectId || fx.id || "") === requestedEffectId;
    if (requestedPluginId) return String(fx.pluginId || "") === requestedPluginId;
    return true;
  });
  if (!target) {
    return {
      ok: false,
      error: requestedEffectId || requestedPluginId
        ? "侧链目标效果器不在当前原生效果器链中"
        : "Sidechain 输入需要指定至少一个原生效果器",
    };
  }
  return {
    ok: true,
    effectId: String(target.effectId || target.id || ""),
    pluginId: String(target.pluginId || ""),
  };
}

function buildSegmentRenderBody(body = {}, segment = {}, sidechainTarget = { ok: true }) {
  const next = {
    ...body,
    chain: segment.chain || [],
  };
  const containsTarget = sidechainTarget.effectId
    ? next.chain.some((fx) => String(fx.effectId || fx.id || "") === sidechainTarget.effectId)
    : sidechainTarget.pluginId
      ? next.chain.some((fx) => String(fx.pluginId || "") === sidechainTarget.pluginId)
      : false;
  if (!containsTarget) {
    delete next.sidechainInput;
    delete next.sidechainTargetEffectId;
    delete next.sidechainTargetPluginId;
    return next;
  }
  next.sidechainTargetEffectId = sidechainTarget.effectId;
  next.sidechainTargetPluginId = sidechainTarget.pluginId;
  return next;
}

function nativeRenderSegments(chain = []) {
  const active = (Array.isArray(chain) ? chain : []).filter((fx) => !fx?.bypass);
  const items = [];
  for (const fx of active) {
    const target = nativeRenderTarget([fx]);
    if (!target.ok) return { ok: false, error: target.error };
    if (target.format === "none") continue;
    const last = items[items.length - 1];
    if (last && last.format === target.format) {
      last.chain.push(fx);
    } else {
      items.push({ format: target.format, baseUrl: target.baseUrl, chain: [fx] });
    }
  }
  return { ok: true, items };
}

async function normalizeWavForClap(inputPath, outputPath = inputPath) {
  const source = await fs.readFile(inputPath);
  const parsed = parseWavForClap(source);
  const normalized = writeWav16BitPcm(parsed);
  const tempPath = `${outputPath}.normalized-${randomUUID()}`;
  await fs.writeFile(tempPath, normalized);
  await fs.rename(tempPath, outputPath);
}

function parseWavForClap(buffer) {
  if (buffer.length < 12 || buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("跨格式渲染只支持 RIFF/WAVE 输入");
  }

  let format = null;
  let dataStart = -1;
  let dataSize = 0;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    if (chunkStart + size > buffer.length) break;
    if (id === "fmt " && size >= 16) {
      format = {
        audioFormat: buffer.readUInt16LE(chunkStart),
        channels: buffer.readUInt16LE(chunkStart + 2),
        sampleRate: buffer.readUInt32LE(chunkStart + 4),
        bitsPerSample: buffer.readUInt16LE(chunkStart + 14),
      };
    } else if (id === "data" && dataStart < 0) {
      dataStart = chunkStart;
      dataSize = size;
    }
    offset = chunkStart + size + (size % 2);
  }

  if (!format || dataStart < 0 || !dataSize) throw new Error("WAV 缺少有效的 fmt/data chunk");
  if (format.channels < 1 || format.channels > 2) throw new Error("跨格式渲染只支持 mono/stereo WAV");
  if (![1, 3].includes(format.audioFormat) || ![8, 16, 24, 32, 64].includes(format.bitsPerSample)) {
    throw new Error(`无法转换 WAV 格式: format=${format.audioFormat}, bits=${format.bitsPerSample}`);
  }

  const bytesPerSample = format.bitsPerSample / 8;
  const sampleCount = Math.floor(dataSize / bytesPerSample);
  const samples = new Float32Array(sampleCount);
  for (let index = 0; index < sampleCount; index++) {
    const position = dataStart + index * bytesPerSample;
    let value;
    if (format.audioFormat === 3 && format.bitsPerSample === 32) {
      value = buffer.readFloatLE(position);
    } else if (format.audioFormat === 3 && format.bitsPerSample === 64) {
      value = buffer.readDoubleLE(position);
    } else if (format.bitsPerSample === 8) {
      value = (buffer.readUInt8(position) - 128) / 128;
    } else if (format.bitsPerSample === 16) {
      value = buffer.readInt16LE(position) / 32768;
    } else if (format.bitsPerSample === 24) {
      const raw = buffer.readUIntLE(position, 3);
      value = (raw & 0x800000 ? raw - 0x1000000 : raw) / 8388608;
    } else {
      value = buffer.readInt32LE(position) / 2147483648;
    }
    samples[index] = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
  }

  return { channels: format.channels, sampleRate: format.sampleRate, samples };
}

function writeWav16BitPcm({ channels, sampleRate, samples }) {
  const dataSize = samples.length * 2;
  const output = Buffer.alloc(44 + dataSize);
  output.write("RIFF", 0);
  output.writeUInt32LE(36 + dataSize, 4);
  output.write("WAVE", 8);
  output.write("fmt ", 12);
  output.writeUInt32LE(16, 16);
  output.writeUInt16LE(1, 20);
  output.writeUInt16LE(channels, 22);
  output.writeUInt32LE(sampleRate, 24);
  output.writeUInt32LE(sampleRate * channels * 2, 28);
  output.writeUInt16LE(channels * 2, 32);
  output.writeUInt16LE(16, 34);
  output.write("data", 36);
  output.writeUInt32LE(dataSize, 40);
  for (let index = 0; index < samples.length; index++) {
    output.writeInt16LE(Math.round(samples[index] * 32767), 44 + index * 2);
  }
  return output;
}

async function getNativeHostHealth() {
  const upstream = await requestNativeHost("/health", { timeoutMs: 1000 });
  if (!upstream.ok) {
    return {
      connected: false,
      audioReady: false,
      url: NATIVE_HOST_URL,
      error: upstream.body?.error || "本地插件宿主未启动",
    };
  }
  return {
    connected: true,
    audioReady: Boolean(upstream.body?.audioReady),
    url: NATIVE_HOST_URL,
    ...upstream.body,
  };
}

async function getGuiHostHealth() {
  const upstream = await requestHost(GUI_HOST_URL, "/health", { timeoutMs: 1000 });
  if (!upstream.ok) {
    return {
      connected: false,
      guiReady: false,
      url: GUI_HOST_URL,
      error: upstream.body?.error || "AU 原生界面宿主未启动",
    };
  }
  return {
    connected: true,
    guiReady: Boolean(upstream.body?.guiReady),
    url: GUI_HOST_URL,
    ...upstream.body,
  };
}

async function getClapHostHealth() {
  const upstream = await requestHost(CLAP_HOST_URL, "/health", { timeoutMs: 1000 });
  if (!upstream.ok) {
    return {
      connected: false,
      audioReady: false,
      url: CLAP_HOST_URL,
      error: upstream.body?.error || "CLAP 宿主未启动",
    };
  }
  return {
    connected: true,
    audioReady: Boolean(upstream.body?.audioReady),
    url: CLAP_HOST_URL,
    ...upstream.body,
  };
}

async function getVst3HostHealth() {
  const upstream = await requestHost(VST3_HOST_URL, "/health", { timeoutMs: 1000 });
  if (!upstream.ok) {
    return {
      connected: false,
      audioReady: false,
      url: VST3_HOST_URL,
      error: upstream.body?.error || "VST3 宿主未启动",
    };
  }
  return {
    connected: true,
    audioReady: Boolean(upstream.body?.audioReady),
    url: VST3_HOST_URL,
    ...upstream.body,
  };
}

async function getAudioReturnHostHealth() {
  const upstream = await requestHost(AUDIO_RETURN_HOST_URL, "/health", { timeoutMs: 1000 });
  if (!upstream.ok) {
    return {
      connected: false,
      audioReady: false,
      url: AUDIO_RETURN_HOST_URL,
      error: upstream.body?.error || "音频回传宿主未启动",
    };
  }
  return {
    connected: true,
    audioReady: Boolean(upstream.body?.audioReady),
    url: AUDIO_RETURN_HOST_URL,
    ...upstream.body,
  };
}

function buildNativeSidechainContractResponse({ format = "AU", plugin = {}, mainBuffer = {}, auxiliaryBuffer = {} } = {}) {
  const inputPorts = (Array.isArray(plugin.audioPorts?.inputs) ? plugin.audioPorts.inputs : [])
    .map((port, index) => ({
      id: String(port?.id || `input-${index + 1}`),
      name: String(port?.name || `输入 ${index + 1}`),
      channels: Math.max(0, Math.min(32, Math.round(Number(port?.channels) || 0))),
      isAuxiliary: port?.isAuxiliary === true,
    }))
    .filter((port) => port.channels > 0);
  const auxiliaryPorts = inputPorts.filter((port) => port.isAuxiliary);
  const validateBuffer = (buffer) => {
    const sampleRate = Math.round(Number(buffer?.sampleRate) || 0);
    const channels = Math.round(Number(buffer?.channels ?? buffer?.channelCount) || 0);
    const frames = Math.round(Number(buffer?.frames) || 0);
    const bufferFormat = String(buffer?.format || "");
    const ok = sampleRate > 0 && channels >= 1 && channels <= 32 && frames >= 0 && bufferFormat === "float32-interleaved-le";
    return { ok, sampleRate, channels, frames, format: bufferFormat, errorCode: ok ? "" : "NATIVE_SIDECHAIN_BUFFER_INVALID" };
  };
  const main = validateBuffer(mainBuffer);
  const auxiliary = validateBuffer(auxiliaryBuffer);
  const buffersValid = main.ok && auxiliary.ok;
  const hasAuxiliaryPort = auxiliaryPorts.length > 0;
  const capability = plugin.sidechainCapability && typeof plugin.sidechainCapability === "object"
    ? plugin.sidechainCapability
    : {};
  const renderReady = hasAuxiliaryPort && buffersValid && capability.renderReady === true;
  const realtimeReady = renderReady && capability.realtimeReady === true;
  return {
    ok: true,
    contractVersion: "0.1.0",
    format: String(format || "AU"),
    pluginId: String(plugin.id || plugin.pluginId || ""),
    state: renderReady ? "ready" : hasAuxiliaryPort ? "contract-only" : "unsupported",
    prepared: renderReady,
    renderReady,
    realtimeReady,
    inputPorts,
    auxiliaryPorts,
    buffersValid,
    mainBuffer: main,
    auxiliaryBuffer: auxiliary,
    errorCode: !hasAuxiliaryPort
      ? "NATIVE_SIDECHAIN_AUX_PORT_NOT_FOUND"
      : !buffersValid
        ? "NATIVE_SIDECHAIN_BUFFER_INVALID"
        : "NATIVE_SIDECHAIN_PROBE_REQUIRED",
    reason: !hasAuxiliaryPort
      ? "插件没有已识别的辅助输入端口"
      : !buffersValid
        ? "主输入或辅助输入缓冲格式不符合 Float32 回传合约"
        : !renderReady
          ? "已发现辅助输入；请先完成真实插件 Aux A/B probe，不能仅凭端口声明开放渲染"
          : realtimeReady
            ? "插件已通过真实 Aux A/B，可用于离线和逐块实时 Sidechain"
            : "插件已通过离线 Aux 验证，可用于离线 Sidechain",
  };
}

function buildRealtimeLoopbackReadiness(devices = []) {
  const list = Array.isArray(devices) ? devices : [];
  const input = list.find((device) => device?.loopbackEligible === true && Number(device.inputChannels) >= 2);
  const outputCandidates = list
    .filter((device) => Number(device.outputChannels) >= 2 && device.id !== input?.id)
    .sort((left, right) => Number(right.defaultOutput === true) - Number(left.defaultOutput === true));
  const output = outputCandidates.find((device) => device.loopbackEligible !== true) || outputCandidates[0];
  const summarize = (device) => device ? {
    id: String(device.id || ""),
    name: String(device.name || "音频设备"),
    inputChannels: Number(device.inputChannels) || 0,
    outputChannels: Number(device.outputChannels) || 0,
    defaultOutput: device.defaultOutput === true,
    loopbackEligible: device.loopbackEligible === true,
  } : null;
  const inputDevices = list
    .filter((device) => Number(device.inputChannels) > 0)
    .map(summarize);
  const outputDevices = list
    .filter((device) => Number(device.outputChannels) > 0)
    .map(summarize);
  const inventory = { inputDevices, outputDevices };
  if (!input) {
    return {
      ok: true,
      state: "blocked",
      reason: "未检测到至少双通道且通过后端资格校验的虚拟回环输入设备",
      next: "安装 BlackHole/Loopback，或连接带硬件回送的音频接口后重试",
      inputDevice: null,
      outputDevice: summarize(output),
      ...inventory,
    };
  }
  if (!output) {
    return {
      ok: true,
      state: "blocked",
      reason: "已检测到虚拟回环输入，但没有可独立监听的双通道输出设备",
      next: "连接耳机、声卡或其它独立输出设备后重试",
      inputDevice: summarize(input),
      outputDevice: null,
      ...inventory,
    };
  }
  return {
    ok: true,
    state: "ready",
    reason: "已找到可执行真实回环验收的输入与输出设备",
    next: "可以启动浏览器音频 -> AU -> 输出测试",
    inputDevice: summarize(input),
    outputDevice: summarize(output),
    ...inventory,
  };
}

async function requestNativeHost(route, options = {}) {
  return requestHost(NATIVE_HOST_URL, route, options);
}

async function requestHost(baseUrl, route, options = {}) {
  if (!baseUrl) {
    return {
      ok: false,
      status: 503,
      body: { error: "未配置宿主 URL" },
    };
  }

  try {
    const timeoutMs = options.timeoutMs || 1500;
    const { timeoutMs: _timeoutMs, ...fetchOptions } = options;
    const resp = await fetch(`${baseUrl}${route}`, {
      signal: AbortSignal.timeout(timeoutMs),
      ...fetchOptions,
    });
    const text = await resp.text();
    const body = parseJsonBody(text);
    return {
      ok: resp.ok,
      status: resp.status,
      body: body || { error: text || resp.statusText },
    };
  } catch (err) {
    return {
      ok: false,
      status: 503,
      body: {
        error: "本地插件宿主未连接",
        detail: err.code || String(err.message || err),
        url: baseUrl,
      },
    };
  }
}

async function getNativeHostPlugins() {
  const now = Date.now();
  if (nativePluginCache.plugins.length && now - nativePluginCache.ts < 30000) {
    return { ok: true, status: 200, body: { plugins: nativePluginCache.plugins, cached: true } };
  }

  const upstream = await requestNativeHost("/plugins", { timeoutMs: 60000 });
  if (upstream.ok && Array.isArray(upstream.body?.plugins)) {
    nativePluginCache = { ts: now, plugins: upstream.body.plugins };
  }
  return upstream;
}

async function getClapHostPlugins() {
  const now = Date.now();
  if (clapPluginCache.plugins.length && now - clapPluginCache.ts < 30000) {
    return { ok: true, status: 200, body: { plugins: clapPluginCache.plugins, cached: true } };
  }

  const upstream = await requestHost(CLAP_HOST_URL, "/plugins", { timeoutMs: 30000 });
  if (upstream.ok && Array.isArray(upstream.body?.plugins)) {
    clapPluginCache = { ts: now, plugins: upstream.body.plugins };
  }
  return upstream;
}

async function getVst3HostPlugins() {
  const now = Date.now();
  if (vst3PluginCache.plugins.length && now - vst3PluginCache.ts < 30000) {
    return { ok: true, status: 200, body: { plugins: vst3PluginCache.plugins, cached: true } };
  }

  const upstream = await requestHost(VST3_HOST_URL, "/plugins", { timeoutMs: 30000 });
  if (upstream.ok && Array.isArray(upstream.body?.plugins)) {
    vst3PluginCache = { ts: now, plugins: upstream.body.plugins };
  }
  return upstream;
}

async function findKnownPlugin(pluginId) {
  const hostedSources = [
    await getNativeHostPlugins(),
    await getClapHostPlugins(),
    await getVst3HostPlugins(),
  ];
  for (const source of hostedSources) {
    const found = source.body?.plugins?.find((plugin) => plugin.id === pluginId);
    if (found) return found;
  }
  return null;
}

function upsertPlugin(plugins = [], next) {
  if (!next?.id) return plugins;
  const index = plugins.findIndex((plugin) => plugin.id === next.id);
  if (index === -1) return [...plugins, next];
  const copy = plugins.slice();
  copy[index] = next;
  return copy;
}

function mergeHostedPlugins(results, hostedPlugins, blocked) {
  const indexById = new Map(results.map((plugin, index) => [plugin.id, index]));
  for (const plugin of hostedPlugins) {
    if (!plugin?.id || blocked.has(plugin.id)) continue;
    const audioPorts = normalizeAudioPorts(plugin.audioPorts);
    const normalized = {
      id: plugin.id,
      name: plugin.name || plugin.id,
      shortName: plugin.shortName || plugin.name || "FX",
      provider: plugin.provider || "native",
      format: plugin.format || "Native",
      path: plugin.path || "",
      executablePath: plugin.executablePath,
      bundleIdentifier: plugin.bundleIdentifier,
      loadState: plugin.loadState || "ready",
      audioReady: Boolean(plugin.audioReady),
      kind: plugin.kind === "instrument" || plugin.isInstrument === true ? "instrument" : "effect",
      isInstrument: plugin.kind === "instrument" || plugin.isInstrument === true,
      moduleProbeReady: Boolean(plugin.moduleProbeReady),
      realtimeReady: Boolean(plugin.realtimeReady),
      realtimePort: Number.isFinite(Number(plugin.realtimePort))
        ? Math.max(1, Math.min(65535, Math.round(Number(plugin.realtimePort))))
        : null,
      params: Array.isArray(plugin.params) ? plugin.params : [],
      audioPorts,
      sidechainCapability: plugin.sidechainCapability || inferSidechainCapability(plugin, audioPorts),
      hostManaged: true,
      componentType: plugin.componentType,
      componentSubType: plugin.componentSubType,
      componentManufacturer: plugin.componentManufacturer,
      guiAvailable: Boolean(plugin.guiAvailable),
      latencySamples: Number.isFinite(Number(plugin.latencySamples))
        ? Math.max(0, Math.round(Number(plugin.latencySamples)))
        : 0,
      latencyKnown: plugin.latencyKnown === true,
      note: plugin.note,
    };
    if (indexById.has(plugin.id)) {
      results[indexById.get(plugin.id)] = normalized;
    } else {
      indexById.set(plugin.id, results.length);
      results.push(normalized);
    }
  }
}

function normalizeAudioPorts(audioPorts) {
  if (!audioPorts || typeof audioPorts !== "object") return undefined;
  const normalize = (ports) =>
    (Array.isArray(ports) ? ports : []).map((port) => ({
      id: String(port.id || ""),
      name: String(port.name || ""),
      channels: Number(port.channels) || 0,
      type: String(port.type || ""),
      flags: Number(port.flags) || 0,
      isAuxiliary: port.isAuxiliary === true || /sidechain|auxiliary|\baux\b|key(?:\s*input)?|detector|external/i.test(
        `${port.id || ""} ${port.name || ""} ${port.type || ""}`,
      ),
    }));
  return {
    inputs: normalize(audioPorts.inputs),
    outputs: normalize(audioPorts.outputs),
  };
}

function inferSidechainCapability(plugin, audioPorts) {
  const inputPorts = (audioPorts?.inputs || []).filter((port) => port.isAuxiliary);
  if (inputPorts.length) {
    return {
      state: "detected",
      detected: true,
      renderReady: false,
      realtimeReady: false,
      inputPorts,
      reason: "已发现辅助音频输入；尚未完成真实 Aux A/B probe。",
    };
  }
  const format = String(plugin.format || "Native").toUpperCase();
  const reason = format === "VST3"
    ? "VST3 宿主已完成主 audio bus 探测，但未发现可映射的 aux bus。"
    : format === "AU"
      ? "AU 宿主已完成主输入探测，但未发现可映射的辅助输入 Bus。"
      : format === "CLAP"
        ? "CLAP probe 未发现可映射的辅助音频输入。"
        : "当前宿主未暴露可映射的辅助音频输入。";
  return {
    state: format === "VST3" || format === "AU" ? "unknown" : "unsupported",
    detected: false,
    renderReady: false,
    realtimeReady: false,
    inputPorts: [],
    reason,
  };
}

async function readPluginBlacklist() {
  try {
    const raw = await fs.readFile(PLUGIN_BLACKLIST_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return {
      version: 1,
      plugins: Array.isArray(parsed.plugins) ? parsed.plugins.filter((item) => item?.id) : [],
    };
  } catch {
    return { version: 1, plugins: [] };
  }
}

async function writePluginBlacklist(blacklist) {
  await fs.mkdir(path.dirname(PLUGIN_BLACKLIST_PATH), { recursive: true });
  await fs.writeFile(
    PLUGIN_BLACKLIST_PATH,
    JSON.stringify({ version: 1, plugins: blacklist.plugins || [] }, null, 2)
  );
}

async function maybeBlacklistFailedNativePlugins(renderBody, upstream) {
  if (!AUTO_BLACKLIST_NATIVE_RENDER_FAILURES) return;
  if (!shouldAutoBlacklistRenderFailure(upstream)) return;

  const failedPluginIds = Array.isArray(upstream.body?.failedPluginIds)
    ? new Set(upstream.body.failedPluginIds.map((id) => String(id)))
    : null;
  const failedPlugins = (renderBody?.chain || [])
    .filter((fx) => fx?.pluginId && !fx.bypass)
    .filter((fx) => !failedPluginIds || failedPluginIds.has(String(fx.pluginId)))
    .filter((fx) => String(fx.provider || "").startsWith("native:") || String(fx.pluginId).startsWith("native:"));
  if (!failedPlugins.length) return;

  const blacklist = await readPluginBlacklist();
  const now = new Date().toISOString();
  const detail = String(upstream.body?.detail || upstream.body?.error || `HTTP ${upstream.status}`);

  for (const fx of failedPlugins) {
    const id = String(fx.pluginId);
    const existing = blacklist.plugins.find((item) => item.id === id);
    if (existing) {
      existing.name = fx.name || fx.shortName || existing.name || id;
      existing.reason = existing.reason === "user-hidden" ? existing.reason : "auto-render-failed";
      existing.lastError = detail;
      existing.failureCount = Number(existing.failureCount || 0) + 1;
      existing.updatedAt = now;
    } else {
      blacklist.plugins.push({
        id,
        name: fx.name || fx.shortName || id,
        reason: "auto-render-failed",
        lastError: detail,
        failureCount: 1,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  await writePluginBlacklist(blacklist);
  nativePluginCache = { ts: 0, plugins: [] };
  clapPluginCache = { ts: 0, plugins: [] };
  vst3PluginCache = { ts: 0, plugins: [] };
}

function parseJsonBody(text) {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function prepareNativeRenderBody(body) {
  if (!body.audioBase64 && !body.sidechainAudioBase64) return { body, cleanup: [] };

  const id = randomUUID();
  const dir = path.join(os.tmpdir(), "chatdaw-native-host");
  const inputPath = path.join(dir, `${id}-input.wav`);
  const sidechainPath = path.join(dir, `${id}-sidechain.wav`);
  const outputPath = path.join(dir, `${id}-output.wav`);
  await fs.mkdir(dir, { recursive: true });
  const cleanup = [];
  const { audioBase64, sidechainAudioBase64, ...rest } = body;
  const requestBody = { ...rest, output: { kind: "file", path: outputPath } };
  if (audioBase64) {
    await fs.writeFile(inputPath, Buffer.from(audioBase64, "base64"));
    requestBody.input = { kind: "file", path: inputPath };
    cleanup.push(inputPath);
  }
  if (sidechainAudioBase64) {
    await fs.writeFile(sidechainPath, Buffer.from(sidechainAudioBase64, "base64"));
    requestBody.sidechainInput = { kind: "file", path: sidechainPath };
    cleanup.push(sidechainPath);
  }

  return {
    body: requestBody,
    cleanup: [...cleanup, outputPath],
  };
}

async function prepareNativeInstrumentRenderBody(body) {
  const id = randomUUID();
  const dir = path.join(os.tmpdir(), "chatdaw-native-host");
  const outputPath = path.join(dir, `${id}-instrument.wav`);
  await fs.mkdir(dir, { recursive: true });
  return {
    body: {
      ...body,
      output: { kind: "file", path: outputPath },
    },
    cleanup: [outputPath],
  };
}

async function attachRenderedAudio(body = {}) {
  const outputPath = body.output?.kind === "file" ? body.output.path : "";
  if (!outputPath) return body;
  try {
    const data = await fs.readFile(outputPath);
    return {
      ...body,
      audioBase64: data.toString("base64"),
      mimeType: "audio/wav",
    };
  } catch {
    return body;
  }
}

async function verifyRenderedSignal(inputPath, responseBody = {}) {
  if (!inputPath || !responseBody.audioBase64) return null;
  try {
    const inputBuffer = await fs.readFile(inputPath);
    const outputBuffer = Buffer.from(responseBody.audioBase64, "base64");
    const input = parseWavForClap(inputBuffer);
    const output = parseWavForClap(outputBuffer);
    const comparedSamples = Math.min(input.samples.length, output.samples.length);
    if (!comparedSamples) return { verified: false, reason: "输入或输出没有可比较的采样" };

    const stride = Math.max(1, Math.ceil(comparedSamples / 200000));
    let differenceTotal = 0;
    let compared = 0;
    for (let index = 0; index < comparedSamples; index += stride) {
      differenceTotal += Math.abs(input.samples[index] - output.samples[index]);
      compared += 1;
    }
    const inputRms = signalRms(input.samples);
    const outputRms = signalRms(output.samples);
    const inputPeak = signalPeak(input.samples);
    const outputPeak = signalPeak(output.samples);
    const meanAbsDifference = compared ? differenceTotal / compared : 0;
    const rmsDelta = outputRms - inputRms;
    const peakDelta = outputPeak - inputPeak;
    const changed = input.samples.length !== output.samples.length
      || meanAbsDifference > 0.0001
      || Math.abs(rmsDelta) > 0.00001
      || Math.abs(peakDelta) > 0.00001;
    return {
      verified: true,
      changed,
      reason: changed ? "输出采样与输入存在可测差异" : "输出与输入基本一致，请检查插件旁路、参数或宿主处理状态",
      input: {
        channels: input.channels,
        sampleRate: input.sampleRate,
        frames: Math.floor(input.samples.length / input.channels),
        rms: inputRms,
        peak: inputPeak,
      },
      output: {
        channels: output.channels,
        sampleRate: output.sampleRate,
        frames: Math.floor(output.samples.length / output.channels),
        rms: outputRms,
        peak: outputPeak,
      },
      meanAbsDifference,
      rmsDelta,
      peakDelta,
    };
  } catch (error) {
    return { verified: false, reason: `无法完成输入输出采样比对：${error.message}` };
  }
}

function signalRms(samples) {
  if (!samples?.length) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

function signalPeak(samples) {
  let peak = 0;
  for (const sample of samples || []) peak = Math.max(peak, Math.abs(sample));
  return peak;
}

async function cleanupFiles(paths = []) {
  await Promise.all(
    paths.map((filePath) =>
      fs.unlink(filePath).catch(() => {
        /* 文件可能由宿主保留或尚未生成 */
      })
    )
  );
}


const requestAiCompletion = textClient.complete;

const LRC_TIME_TAG_RE = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;
const LRC_METADATA_RE = /^\[(ti|ar|al|by|re|ve|offset):([^\]]*)\]\s*$/i;

function parseLrcMetadata(text = "") {
  const metadata = {};
  for (const line of String(text).split(/\r?\n/)) {
    const match = line.trim().match(LRC_METADATA_RE);
    if (match && match[2].trim()) metadata[match[1].toLowerCase()] = match[2].trim();
  }
  return metadata;
}

function parseLrcTimedLines(text = "") {
  const lines = [];
  for (const [index, rawLine] of String(text).split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line) continue;
    const tags = [...line.matchAll(LRC_TIME_TAG_RE)];
    if (!tags.length) continue;
    const lyric = line.replace(LRC_TIME_TAG_RE, "").trim();
    if (!lyric) continue;
    for (const tag of tags) {
      const minutes = Number(tag[1]);
      const seconds = Number(tag[2]);
      const fraction = tag[3] ? Number(`0.${tag[3]}`) : 0;
      if (!Number.isFinite(minutes) || !Number.isFinite(seconds) || seconds > 59) continue;
      lines.push({ seconds: minutes * 60 + seconds + fraction, text: lyric, index });
    }
  }
  return lines;
}

function formatLrcTimestamp(seconds) {
  const safeSeconds = Math.max(0, Number(seconds) || 0);
  let minutes = Math.floor(safeSeconds / 60);
  let wholeSeconds = Math.floor(safeSeconds - minutes * 60);
  let centiseconds = Math.round((safeSeconds - Math.floor(safeSeconds)) * 100);
  if (centiseconds >= 100) {
    wholeSeconds += 1;
    centiseconds = 0;
  }
  if (wholeSeconds >= 60) {
    minutes += 1;
    wholeSeconds = 0;
  }
  return `[${String(minutes).padStart(2, "0")}:${String(wholeSeconds).padStart(2, "0")}.${String(centiseconds).padStart(2, "0")}]`;
}

function buildLrcText({ metadata = {}, timedLines = [], offsetMs = 0 } = {}) {
  const metadataOrder = ["ti", "ar", "al", "by", "re", "ve"];
  const metadataLines = metadataOrder
    .filter((key) => metadata[key])
    .map((key) => `[${key}:${metadata[key]}]`);
  const offset = Number(offsetMs) || 0;
  const lyricLines = timedLines
    .slice()
    .sort((left, right) => left.seconds - right.seconds || left.index - right.index)
    .map((line) => `${formatLrcTimestamp(line.seconds + offset / 1000)}${line.text}`);
  return [...metadataLines, ...lyricLines].join("\n");
}

function buildFallbackLrcLines(lyrics, durationSeconds) {
  const sourceLines = String(lyrics)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !LRC_METADATA_RE.test(line) && !/\[\d{1,3}:\d{2}(?:\.\d{1,3})?\]/.test(line));
  if (!sourceLines.length) return [];
  const duration = Number(durationSeconds);
  const spacing = Number.isFinite(duration) && duration > 0
    ? duration / sourceLines.length
    : 5;
  return sourceLines.map((text, index) => ({
    seconds: spacing * index,
    text,
    index,
  }));
}

function safeLrcFileName(title = "") {
  const base = String(title || "chatdaw-lyrics")
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
    .trim()
    .slice(0, 80) || "chatdaw-lyrics";
  return `${base}.lrc`;
}

function stripLrcForAlignment(lyrics = "") {
  return String(lyrics)
    .split(/\r?\n/)
    .map((line) => line
      .replace(LRC_TIME_TAG_RE, "")
      .replace(LRC_METADATA_RE, "")
      .trim())
    .filter(Boolean)
    .join("\n");
}

function volcengineAtaHeaders() {
  return {
    Accept: "*/*",
    Authorization: `Bearer; ${VOLCENGINE_ATA_ACCESS_TOKEN}`,
  };
}

function volcengineAtaUrl(pathname, params = {}) {
  const url = new URL(pathname, `${VOLCENGINE_ATA_BASE_URL}/`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && String(value) !== "") {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

async function fetchVolcengineAta(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VOLCENGINE_ATA_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readJsonResponse(response) {
  const raw = await response.text();
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return { message: raw || `HTTP ${response.status}` };
  }
}

function volcengineAtaFailure(data = {}, fallback = "火山引擎自动字幕打轴失败") {
  const code = data?.code === undefined ? "" : String(data.code);
  const message = String(data?.message || data?.msg || fallback);
  const error = new Error(`${message}${code ? `（错误码 ${code}）` : ""}`);
  error.code = code;
  return error;
}

async function submitVolcengineAta({ audioBuffer, fileName, lyrics, captionType = "singing", staPuncMode = 3 }) {
  const audioText = stripLrcForAlignment(lyrics);
  const url = volcengineAtaUrl("/api/v1/vc/ata/submit", {
    appid: VOLCENGINE_ATA_APP_ID,
    caption_type: captionType,
    audio_text: audioText,
    sta_punc_mode: staPuncMode,
    caption_category: 2,
    cluster: "ata_cluster",
  });
  const form = new FormData();
  form.append("data", new Blob([audioBuffer], { type: "audio/wav" }), fileName || "chatdaw-audio.wav");
  form.append("audio-text", audioText);
  const response = await fetchVolcengineAta(url, {
    method: "POST",
    headers: volcengineAtaHeaders(),
    body: form,
  });
  const data = await readJsonResponse(response);
  if (!response.ok || String(data?.code ?? "") !== "0" || !data?.id) {
    throw volcengineAtaFailure(data, `提交火山引擎打轴任务失败（HTTP ${response.status}）`);
  }
  return data;
}

async function queryVolcengineAta(taskId) {
  const url = volcengineAtaUrl("/api/v1/vc/ata/query", {
    appid: VOLCENGINE_ATA_APP_ID,
    id: taskId,
    blocking: 0,
  });
  const response = await fetchVolcengineAta(url, {
    method: "GET",
    headers: volcengineAtaHeaders(),
  });
  const data = await readJsonResponse(response);
  if (!response.ok) {
    throw volcengineAtaFailure(data, `查询火山引擎打轴任务失败（HTTP ${response.status}）`);
  }
  return data;
}

async function waitForVolcengineAta(taskId) {
  const intervalMs = 1500;
  const tries = Math.max(1, Math.ceil(VOLCENGINE_ATA_TIMEOUT_MS / intervalMs));
  for (let attempt = 0; attempt < tries; attempt += 1) {
    const data = await queryVolcengineAta(taskId);
    const code = String(data?.code ?? "");
    if (code === "0") return data;
    if (code !== "2000") throw volcengineAtaFailure(data);
    if (attempt < tries - 1) await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  const timeout = new Error("火山引擎打轴任务等待超时，请稍后重试或检查音频长度");
  timeout.code = "1020";
  throw timeout;
}

function buildAlignedLrc({ lyrics, title, artist, album, offsetMs = 0, result }) {
  const utterances = Array.isArray(result?.utterances) ? result.utterances : [];
  const timedLines = utterances
    .map((item, index) => ({
      seconds: Number(item?.start_time) / 1000,
      text: String(item?.text || "").trim(),
      index,
    }))
    .filter((item) => Number.isFinite(item.seconds) && item.seconds >= 0 && item.text);
  if (!timedLines.length) throw new Error("火山引擎未返回可用的逐句时间轴");

  const inputMetadata = parseLrcMetadata(lyrics);
  const metadata = {
    ...inputMetadata,
    ti: title || inputMetadata.ti || "",
    ar: artist || inputMetadata.ar || "",
    al: album || inputMetadata.al || "",
    re: "Volcengine ATA",
  };
  return {
    lrc: buildLrcText({ metadata, timedLines, offsetMs }),
    lineCount: timedLines.length,
    durationSeconds: Number(result?.duration) || null,
  };
}

registerChatRoute(app, { client: textClient, extraTools: [...ACCOMPANIMENT_TOOLS, ...CHORD_COPY_TOOLS, ...SONG_SECTION_TOOLS, ...CHORD_EDIT_TOOLS], extraSystemPrompt: `${ACCOMPANIMENT_PROMPT}\n${CHORD_COPY_PROMPT}\n${SONG_SECTION_PROMPT}\n${CHORD_EDIT_PROMPT}` });

app.post("/api/lrc/generate", async (req, res) => {
  if (!textClient.configured) {
    return res.status(503).json({
      error: "请先在模型设置中配置文本助手。",
    });
  }

  const lyrics = typeof req.body?.lyrics === "string" ? req.body.lyrics.trim() : "";
  const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
  const artist = typeof req.body?.artist === "string" ? req.body.artist.trim() : "";
  const album = typeof req.body?.album === "string" ? req.body.album.trim() : "";
  const timingMode = req.body?.timingMode === "preserve" ? "preserve" : "auto";
  const durationSeconds = req.body?.durationSeconds === undefined ? undefined : Number(req.body.durationSeconds);
  const offsetMs = req.body?.offsetMs === undefined ? 0 : Number(req.body.offsetMs);
  if (!lyrics) return res.status(400).json({ error: "lyrics 必填" });
  if (lyrics.length > 24000) return res.status(400).json({ error: "歌词内容不能超过 24000 个字符" });
  for (const [key, value] of [["title", title], ["artist", artist], ["album", album]]) {
    if (value.length > 200) return res.status(400).json({ error: `${key} 不能超过 200 个字符` });
  }
  if (durationSeconds !== undefined && (!Number.isFinite(durationSeconds) || durationSeconds < 1 || durationSeconds > 3600)) {
    return res.status(400).json({ error: "durationSeconds 必须在 1 到 3600 秒之间" });
  }
  if (!Number.isFinite(offsetMs) || offsetMs < -600000 || offsetMs > 600000) {
    return res.status(400).json({ error: "offsetMs 必须在 -600000 到 600000 毫秒之间" });
  }

  const inputMetadata = parseLrcMetadata(lyrics);
  const inputTimedLines = parseLrcTimedLines(lyrics);
  let timedLines = inputTimedLines;
  let generatedByModel = false;
  let modelMetadata = {};

  try {
    if (timingMode === "preserve" && !inputTimedLines.length) {
      return res.status(400).json({ error: "timingMode=preserve 要求歌词中包含 [mm:ss.xx] 时间戳" });
    }
    if (!inputTimedLines.length) {
      const prompt = [
        "请把下面的歌词整理成标准 LRC 歌词内容。",
        "只输出 LRC 文本，不要解释，不要 Markdown 代码围栏。",
        "每一句歌词都必须使用 [mm:ss.xx] 时间标签；没有音频可供对齐时，按歌曲结构生成合理的近似时间轴，不要声称精准同步。",
        durationSeconds ? `歌曲时长约 ${durationSeconds} 秒。` : "未提供歌曲时长，请按每句约 5 秒估算。",
        title ? `歌曲标题：${title}` : "",
        artist ? `歌手：${artist}` : "",
        album ? `专辑：${album}` : "",
        "歌词：",
        lyrics,
      ].filter(Boolean).join("\n");
      const upstream = await requestAiCompletion({
        messages: [
          {
            role: "system",
            content: "你是 LRC 歌词格式化器。输出必须是可保存的标准 LRC 文本，每行用 [mm:ss.xx] 开头，不要输出任何说明或代码围栏。",
          },
          { role: "user", content: prompt },
        ],
        stream: false,
      });
      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        return res.status(upstream.status).json({ error: data?.error?.message || JSON.stringify(data) });
      }
      const modelText = data?.choices?.[0]?.message?.content;
      if (typeof modelText !== "string" || !modelText.trim()) throw new Error("文本模型未返回 LRC 内容");
      timedLines = parseLrcTimedLines(modelText);
      modelMetadata = parseLrcMetadata(modelText);
      generatedByModel = true;
    }
    if (!timedLines.length) timedLines = buildFallbackLrcLines(lyrics, durationSeconds);
    if (!timedLines.length) return res.status(422).json({ error: "没有找到可生成 LRC 的歌词行" });

    const metadata = {
      ...modelMetadata,
      ...inputMetadata,
      ...(title ? { ti: title } : {}),
      ...(artist ? { ar: artist } : {}),
      ...(album ? { al: album } : {}),
    };
    const lrc = buildLrcText({ metadata, timedLines, offsetMs });
    return res.json({
      ok: true,
      model: generatedByModel ? textSettings.status().model : "local-format",
      source: generatedByModel ? "text-model" : "provided-timestamps",
      timingMode: generatedByModel ? "auto" : "preserve",
      title: metadata.ti || title,
      artist: metadata.ar || artist,
      album: metadata.al || album,
      durationSeconds: durationSeconds ?? null,
      offsetMs,
      lineCount: timedLines.length,
      fileName: safeLrcFileName(metadata.ti || title),
      lrc,
    });
  } catch (err) {
    return res.status(500).json({ error: String(err.message || err) });
  }
});

app.post("/api/lrc/align", async (req, res) => {
  if (!VOLCENGINE_ATA_APP_ID || !VOLCENGINE_ATA_ACCESS_TOKEN) {
    return res.status(503).json({
      error: "未配置火山引擎自动字幕打轴。请在 proxy/.env 中填写 VOLCENGINE_ATA_APP_ID 和 VOLCENGINE_ATA_ACCESS_TOKEN 后重启。",
    });
  }

  const lyrics = typeof req.body?.lyrics === "string" ? req.body.lyrics.trim() : "";
  const audioBase64 = typeof req.body?.audioBase64 === "string" ? req.body.audioBase64 : "";
  const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
  const artist = typeof req.body?.artist === "string" ? req.body.artist.trim() : "";
  const album = typeof req.body?.album === "string" ? req.body.album.trim() : "";
  const captionType = req.body?.captionType === "speech" ? "speech" : "singing";
  const staPuncMode = Number(req.body?.staPuncMode || 3);
  const offsetMs = req.body?.offsetMs === undefined ? 0 : Number(req.body.offsetMs);
  if (!lyrics) return res.status(400).json({ error: "lyrics 必填" });
  if (lyrics.length > 24000) return res.status(400).json({ error: "歌词内容不能超过 24000 个字符" });
  if (!audioBase64) return res.status(400).json({ error: "audioBase64 必填，请先选择一条音频素材" });
  if (audioBase64.length > 90 * 1024 * 1024) {
    return res.status(413).json({ error: "音频文件过大，当前打轴上传上限约为 65 MB" });
  }
  if (![1, 2, 3].includes(staPuncMode)) return res.status(400).json({ error: "staPuncMode 必须是 1、2 或 3" });
  if (!Number.isFinite(offsetMs) || offsetMs < -600000 || offsetMs > 600000) {
    return res.status(400).json({ error: "offsetMs 必须在 -600000 到 600000 毫秒之间" });
  }
  for (const [key, value] of [["title", title], ["artist", artist], ["album", album]]) {
    if (value.length > 200) return res.status(400).json({ error: `${key} 不能超过 200 个字符` });
  }

  try {
    const encoded = audioBase64.replace(/^data:[^,]+,/, "");
    const audioBuffer = Buffer.from(encoded, "base64");
    if (!audioBuffer.length) return res.status(400).json({ error: "audioBase64 不是有效音频数据" });
    const submitted = await submitVolcengineAta({
      audioBuffer,
      fileName: "chatdaw-audio.wav",
      lyrics,
      captionType,
      staPuncMode,
    });
    const completed = await waitForVolcengineAta(submitted.id);
    const aligned = buildAlignedLrc({ lyrics, title, artist, album, offsetMs, result: completed });
    res.json({
      ok: true,
      source: "volcengine-ata",
      provider: "火山引擎自动字幕打轴",
      taskId: submitted.id,
      captionType,
      title,
      artist,
      album,
      offsetMs,
      fileName: safeLrcFileName(title || "chatdaw-aligned-lyrics"),
      ...aligned,
    });
  } catch (err) {
    const status = err?.code === "1002" ? 502 : err?.code === "1020" ? 504 : 502;
    res.status(status).json({ error: String(err.message || err), code: err?.code || "" });
  }
});

app.post("/api/image/generate", async (req, res) => {
  if (!IMAGE_API_BASE_URL || !IMAGE_API_KEY || !IMAGE_MODEL) {
    return res.status(503).json({
      error: "图片服务尚未配置，请填写 IMAGE_API_BASE_URL、IMAGE_API_KEY 和 IMAGE_MODEL 后重启。",
    });
  }

  const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
  const size = typeof req.body?.size === "string" ? req.body.size : "1024x1024";
  if (!prompt) return res.status(400).json({ error: "prompt 必填" });
  if (prompt.length > 4000) return res.status(400).json({ error: "图片提示词不能超过 4000 个字符" });
  if (size !== "1024x1024") return res.status(400).json({ error: "当前生图仅支持 1024x1024" });

  try {
    const resp = await fetch(`${IMAGE_API_BASE_URL}/images/generations`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${IMAGE_API_KEY}`,
        "Content-Type": "application/json",
      },
      // gpt-image-2 按调用手册返回 b64_json，不发送 response_format。
      body: JSON.stringify({ model: IMAGE_MODEL, prompt, size, n: 1 }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return res.status(resp.status).json({
        error: data?.error?.message || JSON.stringify(data),
      });
    }
    const image = data?.data?.[0];
    if (!image?.b64_json) {
      return res.status(502).json({ error: "生图接口未返回 b64_json 图片数据" });
    }
    return res.json({
      ok: true,
      model: IMAGE_MODEL,
      prompt,
      size,
      mimeType: "image/png",
      imageBase64: image.b64_json,
      revisedPrompt: image.revised_prompt || "",
    });
  } catch (err) {
    return res.status(500).json({ error: String(err.message || err) });
  }
});

registerMusicGeneration(app, {
  settings: musicSettings, requestDirectory: path.join(__dirname, ".runtime", "music-jobs"),
});
app.get("/api/yinchao/capabilities", (_req, res) => res.set("Cache-Control", "no-store").json({ provider: "yinchao", configured: musicSettings.current()?.provider === "yinchao", reference: false, extend: false }));

/** 代理拉取远程音频，避免浏览器 CORS */
app.get("/api/fetch-audio", (_req, res) => res.status(503).json({ error: "此试装包未启用远程歌曲下载" }));

const server = app.listen(PORT, "127.0.0.1", () => {
  void diagnostics.start();
  console.log(`ChatDaw → http://localhost:${PORT}`);
  console.log(`文本助手：${textClient.configured ? "已配置（未验证）" : "未配置"} | 音乐模型：${musicSettings.status().configured ? "已配置（未验证）" : "未配置"}`);
  if (AUTO_START_NATIVE_SERVICES) {
    ensureNativeServices().then((results) => {
      const ready = results.filter((service) => service.connected).length;
      console.log(`本机音频服务：${ready}/${results.length} 已连接`);
    }).catch((error) => console.warn(`本机音频服务自动启动失败：${error.message}`));
  }
});

const nativeServiceMonitor = AUTO_START_NATIVE_SERVICES
  ? setInterval(() => ensureNativeServices().catch(() => {}), 15000)
  : null;
nativeServiceMonitor?.unref();

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (nativeServiceMonitor) clearInterval(nativeServiceMonitor);
  stopManagedNativeServices();
  const stopped = diagnostics.stop();
  server.close(() => void stopped.finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
