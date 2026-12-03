import { ProjectStore } from "../project/store.js";
import { AudioEngine } from "../engine/audio-engine.js";
import { initDaw, chooseAssistantAccompaniment } from "../ui/daw.js";
import { loadNativeEffectPlugins } from "../plugins/catalog.js";
import { initFilePanel } from "../ui/file-panel.js";
import { initAgent } from "../assistant/agent.js";
import { initShortcuts } from "../interaction/shortcuts.js";
import { initProjectIo } from "../ui/project-io.js";
import { renderClipWithNativeHost, renderMidiInstrumentWithNativeHost, renderMixNodeWithNativeHost } from "../editing/commands.js";
import { notifyError, notifyInfo, notifySuccess } from "../ui/notify.js";
import { describeServices } from "./service-status.js";
import { initModelSettings } from "./model-settings.js";
import { initDiagnostics, logDiagnostic } from "./diagnostics.js";

const store = new ProjectStore();
const engine = new AudioEngine(store);
const statusEl = document.getElementById("api-status");
let pluginScan = { plugins: [], error: "", pending: true };
let statusRequest = null;
engine.setNativeRenderClip(({ track, clip }) =>
  renderClipWithNativeHost(engine, { track, clip })
);
engine.setNativeRenderMix(({ track, source, startBeat }) =>
  renderMixNodeWithNativeHost(engine, { track, source, startBeat })
);
engine.setNativeRenderMidiInstrument(({ track, signal }) =>
  renderMidiInstrumentWithNativeHost(engine, { track }, { signal })
);

// 健康检查不应被完整插件扫描阻塞，否则首屏会长时间误显示“连接中”。
void updateStatus().catch(() => {
  statusEl.textContent = "代理未连接";
  statusEl.className = "api-status bad";
});
await store.acquirePersistenceLease();
await store.load();

initDiagnostics();
initFilePanel(store, engine);
initDaw(store, engine);
const modelSettings = initModelSettings({ onSaved: () => void updateStatus().catch(() => {}) });
initAgent(store, engine, { openTextSettings: () => modelSettings.open("text"), chooseAccompaniment: (args, options) => chooseAssistantAccompaniment(store, engine, args, options) });
initShortcuts(store, engine);
initProjectIo(store, engine);
let lastSaveError = "";
store.subscribeSaveStatus(({ state, error }) => {
  if (state === "error" && error && error !== lastSaveError) notifyError(error, 8000);
  if (state === "error" && error && error !== lastSaveError) logDiagnostic("project_save", "error");
  lastSaveError = state === "error" ? error : "";
});
const warnings = store.getLoadWarnings();
if (warnings.length) notifyInfo(warnings.join("；"), 10000);
window.addEventListener("pagehide", () => store.flushAutoSave());
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") store.flushAutoSave(); });
window.addEventListener("beforeunload", event => {
  store.flushAutoSave();
  if (store.saveState === "error" || store.saveState === "pending") { event.preventDefault(); event.returnValue = ""; }
});
window.addEventListener("storage", event => {
  if (event.key !== "music-cursor-project-v2" && event.key !== null) return;
  try { store.assertPersistenceCurrent(); }
  catch (error) { store.saveError = error.message; store.setSaveState("error"); }
});

// Optional native discovery must never hold the editor's first usable frame.
void loadNativeEffectPlugins().then(async scan => {
  pluginScan = scan;
  store.emit({ history: false, persist: false });
  await updateStatus();
}).catch(() => {});

const refreshPluginsBtn = document.getElementById("btn-refresh-plugins");
refreshPluginsBtn.onclick = async () => {
  try {
    notifyInfo("正在重新扫描本机插件…", 1600);
    pluginScan = await loadNativeEffectPlugins({ refresh: true });
    store.emit({ history: false, persist: false });
    await updateStatus();
    if (pluginScan.error) throw new Error(pluginScan.error);
    notifySuccess(`已刷新插件列表：${pluginScan.plugins?.length || 0} 个可用`);
  } catch (err) {
    notifyError(`插件刷新失败：${err.message}`);
  }
};

async function updateStatus() {
  if (statusRequest) return statusRequest;
  statusRequest = refreshStatus().catch(error => {
    statusEl.textContent = "代理未连接";
    statusEl.title = `基础服务无法响应：${error.message}。请重新运行启动文件后点击重试`;
    statusEl.className = "api-status bad";
    statusEl.dataset.ready = "false";
    statusEl.dataset.nativeReady = "false";
    throw error;
  }).finally(() => { statusRequest = null; });
  return statusRequest;
}

async function refreshStatus() {
  const h = await fetch("/api/health", { signal: AbortSignal.timeout(5000) }).then(async (resp) => {
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || "代理健康检查失败");
    return data;
  });
  const status = describeServices(h, pluginScan);
  statusEl.textContent = status.label;
  statusEl.title = status.details.join(" · ");
  statusEl.className = "api-status " + (status.ready ? status.nativeReady ? "ok" : "pending" : "bad");
  statusEl.dataset.ready = status.ready ? "true" : "false";
  statusEl.dataset.nativeReady = status.nativeReady ? "true" : "false";
  return { ...status, health: h };
}

async function startLocalServices() {
  if (statusEl.disabled) return;
  statusEl.disabled = true;
  statusEl.textContent = "正在启动服务…";
  statusEl.className = "api-status pending";
  try {
    const response = await fetch("/api/services/start", { method: "POST", signal: AbortSignal.timeout(16000) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok && !data.results) throw new Error(data.error || "本机服务启动失败");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const status = await updateStatus();
      if (status.nativeReady) {
        pluginScan = await loadNativeEffectPlugins({ refresh: true });
        store.emit({ history: false, persist: false });
        notifySuccess("本机音频与插件界面服务已连接");
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
    const failed = (data.results || []).filter((service) => !service.connected).map((service) => `${service.name}：${service.error || "未就绪"}`).join("；");
    const status = await updateStatus();
    if (!status.ready) throw new Error("基础服务未就绪，请重新运行启动文件");
    notifyInfo(`基础编辑不受影响。可选服务尚未就绪：${failed || status.missing.join("、")}。缺少构建产物时请先按启动说明构建，再点击重试。`, 10000);
  } catch (error) {
    notifyError(error.message);
    await updateStatus().catch(() => {});
  } finally {
    statusEl.disabled = false;
  }
}

statusEl.addEventListener("click", async () => {
  if (statusEl.dataset.nativeReady === "true") {
    await updateStatus().catch(() => {});
    notifyInfo("已刷新本机服务状态", 1200);
    return;
  }
  await startLocalServices();
});

try {
  await updateStatus();
} catch {
  statusEl.textContent = "代理未连接";
  statusEl.className = "api-status bad";
}

setInterval(() => updateStatus().catch(() => {}), 15000);
