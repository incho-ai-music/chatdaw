import { notifyInfo } from "../ui/notify.js";

const api = "/api/diagnostics";
const recipient = "developer@ycyx.tech";
const labels = {
  audio_import: "导入音频", midi_import: "导入 MIDI", midi_export: "导出 MIDI", project_import: "打开工程",
  project_export: "导出工程", project_save: "保存工程", wav_export: "导出 WAV", browser_error: "浏览器脚本错误",
  started: "本地服务已启动", stopped: "本地服务已关闭", abnormal_exit: "上次本地服务未正常退出",
  host_exit: "插件宿主异常退出", service_exit: "插件宿主已退出", service_start: "插件宿主启动失败",
};
const services = { app: "ChatDaw", native: "AU", gui: "AU 界面", vst3: "VST3", audioReturn: "音频回传" };
const results = { ok: "成功", error: "失败", cancelled: "取消" };

export function logDiagnostic(event, result) {
  if (typeof window === "undefined") return;
  void fetch(api + "/events", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event, result }), keepalive: true,
  }).catch(() => {});
}

export async function withDiagnostic(event, run) {
  try {
    const result = await run();
    logDiagnostic(event, "ok");
    return result;
  } catch (error) {
    logDiagnostic(event, error?.name === "AbortError" ? "cancelled" : "error");
    throw error;
  }
}

function formatEvent(item) {
  const stamp = new Date(item.time).toLocaleString();
  return `${stamp}  ${labels[item.event] || item.event}${item.service ? " · " + services[item.service] : ""}  ${results[item.result] || ""}`;
}

function download(name, contents, { compact = false } = {}) {
  const link = document.createElement("a");
  const text = compact ? JSON.stringify(contents) : JSON.stringify(contents, null, 2) + "\n";
  link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 3000);
}

export function initDiagnostics() {
  const button = document.getElementById("btn-diagnostics");
  const dialog = document.getElementById("diagnostics");
  const summary = dialog.querySelector("[data-diag-status]");
  const events = dialog.querySelector("[data-diag-events]");
  const reportView = dialog.querySelector("[data-diag-report]");
  const reportText = dialog.querySelector("[data-diag-report-text]");
  const exportReport = dialog.querySelector("[data-diag-export-report]");
  const exportLog = dialog.querySelector("[data-diag-export]");
  const clearLog = dialog.querySelector("[data-diag-clear]");
  const mail = dialog.querySelector("[data-diag-email]");
  let snapshot = null;
  let lastBrowserError = 0;

  function captureBrowserError() {
    if (Date.now() - lastBrowserError < 60000) return;
    lastBrowserError = Date.now();
    logDiagnostic("browser_error", "error");
  }
  window.addEventListener("error", captureBrowserError);
  window.addEventListener("unhandledrejection", captureBrowserError);

  async function request(suffix = "", options = {}) {
    const response = await fetch(api + suffix, { ...options, cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("diagnostics unavailable");
    return response;
  }
  async function refresh(announce = false) {
    try { snapshot = await (await request()).json(); }
    catch { snapshot = null; }
    const available = snapshot?.available === true;
    const report = available ? snapshot.report : null;
    summary.textContent = available
      ? `本机占用 ${Math.ceil(snapshot.bytes / 1000)} KB / ${snapshot.maxBytes / 1000000} MB · 最近 ${snapshot.events.length} 条`
      : "暂时无法读取本机诊断记录";
    events.textContent = available ? snapshot.events.map(formatEvent).join("\n") || "暂无操作记录" : "";
    reportView.hidden = !report;
    exportLog.disabled = clearLog.disabled = !available;
    button.textContent = report ? "诊断 · 有报告" : "诊断";
    if (report) {
      const head = `ChatDaw ${report.version} · ${report.platform} ${report.release} · ${report.architecture}\n${formatEvent(report.cause)}`;
      reportText.textContent = head + "\n\n" + report.events.map(formatEvent).join("\n");
      mail.href = `mailto:${recipient}?subject=${encodeURIComponent("ChatDaw 崩溃报告 " + report.version)}&body=${encodeURIComponent(head + "\r\n\r\n请在确认报告内容后，手动附上导出的诊断文件。")}`;
      if (announce) {
        const key = "chatdaw-diagnostics-report-seen";
        try {
          if (sessionStorage.getItem(key) !== report.cause.reportId) {
            sessionStorage.setItem(key, report.cause.reportId);
            notifyInfo("检测到异常退出，可在「诊断」查看报告。", 6500);
          }
        } catch { /* The diagnostic entry remains visible. */ }
      }
    } else {
      reportText.textContent = "";
      mail.removeAttribute("href");
    }
  }

  button.addEventListener("click", () => { dialog.showModal(); void refresh(); });
  dialog.querySelector("[data-diag-refresh]").addEventListener("click", () => void refresh());
  exportLog.addEventListener("click", async () => {
    exportLog.disabled = true;
    try {
      const full = await (await request("?all=1")).json();
      if (!full.available) throw new Error();
      download("chatdaw-local-events.json", full.events);
    } catch { summary.textContent = "导出诊断日志失败"; }
    finally { exportLog.disabled = false; }
  });
  exportReport.addEventListener("click", () => {
    if (snapshot?.report) download("chatdaw-crash-report.json", snapshot.report, { compact: true });
  });
  clearLog.addEventListener("click", async () => {
    if (!window.confirm("清除本机诊断记录和崩溃报告预览？")) return;
    try {
      await request("", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirm: true }) });
      await refresh();
    } catch { summary.textContent = "清除诊断记录失败"; }
  });
  void refresh(true);
}
