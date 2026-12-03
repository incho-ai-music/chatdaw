import { notifyError, notifyInfo, notifySuccess } from "./notify.js";
import { writeMidiFile } from "../midi/file.js";
import { buildMidiRenderPackage, validateMidiRenderPackage } from "../rendering/midi-package.js";
import { importMidiFile } from "../editing/midi-import.js";
import { getMidiEventsWithinRegions, getMidiNotesWithinRegions, getMidiRegionContent } from "../midi/regions.js";
import { logDiagnostic } from "../application/diagnostics.js";

export function initProjectIo(store, engine) {
  const exportBtn = document.getElementById("btn-export-project");
  const saveLocalBtn = document.getElementById("btn-save-project-local");
  const newProjectBtn = document.getElementById("btn-new-project");
  const localSaveStatus = document.getElementById("project-local-save-status");
  const importInput = document.getElementById("input-project-import");
  const exportMidiBtn = document.getElementById("btn-export-midi");
  const exportMidiScope = document.getElementById("midi-export-scope");
  const exportMidiFormat = document.getElementById("midi-export-format");
  const exportMidiRenderBtn = document.getElementById("btn-export-midi-render");
  const importMidiInput = document.getElementById("input-midi-import");
  const saveVersionBtn = document.getElementById("btn-save-version");
  const versionSelect = document.getElementById("project-version-select");
  const restoreVersionBtn = document.getElementById("btn-restore-version");
  const versionStatus = document.getElementById("project-version-status");

  void hydrateProjectRootHandle();

  function renderProjectVersions() {
    if (!versionSelect) return;
    const selected = versionSelect.value;
    const versions = store.listProjectVersions();
    versionSelect.innerHTML = versions.length
      ? versions.map((version) => `<option value="${escapeHtml(version.id)}">${escapeHtml(`${version.label} · ${new Date(version.createdAt).toLocaleString()}`)}</option>`).join("")
      : "<option value=\"\">暂无版本</option>";
    versionSelect.value = versions.some((version) => version.id === selected) ? selected : versions[0]?.id || "";
    if (restoreVersionBtn) restoreVersionBtn.disabled = !versionSelect.value;
    if (versionStatus) versionStatus.textContent = versions.length ? `已有 ${versions.length} 个本地版本` : "暂无本地版本";
  }

  renderProjectVersions();
  saveVersionBtn?.addEventListener("click", () => {
    try {
      const version = store.createProjectVersion("手动保存");
      renderProjectVersions();
      if (versionSelect) versionSelect.value = version.id;
      if (restoreVersionBtn) restoreVersionBtn.disabled = false;
      notifySuccess("工程版本已保存到本机");
    } catch (err) {
      notifyError(`版本保存失败：${err.message}`);
    }
  });
  versionSelect?.addEventListener("change", () => {
    if (restoreVersionBtn) restoreVersionBtn.disabled = !versionSelect.value;
  });
  restoreVersionBtn?.addEventListener("click", async () => {
    const versionId = versionSelect?.value;
    if (!versionId) return notifyInfo("请先选择工程版本");
    const version = store.listProjectVersions().find((item) => item.id === versionId);
    if (!version) return notifyInfo("工程版本不存在");
    try {
      await store.restoreProjectVersionWithMedia(versionId);
      engine.stop();
      engine.bufferCache.clear();
      renderProjectVersions();
      notifySuccess(`已恢复工程版本：${version.label}`);
    } catch (err) {
      notifyError(`版本恢复失败：${err.message}`);
    }
  });

  saveLocalBtn?.addEventListener("click", async () => {
    try {
      const projectName = ensureProjectName(store);
      if (!projectName) return;

      if (!("showDirectoryPicker" in window)) {
        const bundle = await store.exportProjectBundle();
        downloadJson(bundle, `${safeProjectName(bundle.project?.name || "ChatDaw工程")}.chatdaw.json`);
        notifyInfo("当前浏览器不支持直接写入文件夹，已改为下载工程文件");
        logDiagnostic("project_export", "ok");
        return;
      }

      const rootHandle = await getProjectRootHandle();
      if (!rootHandle) return;

      notifyInfo("正在保存工程到本地文件夹…", 1600);
      const folderName = safeProjectName(projectName);
      const projectDir = await rootHandle.getDirectoryHandle(folderName, { create: true });
      const bundle = await store.exportProjectBundle();
      const filename = `${folderName}.chatdaw.json`;
      const fileHandle = await projectDir.getFileHandle(filename, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" }));
      await writable.close();

      if (localSaveStatus) {
        localSaveStatus.textContent = `本地：${rootHandle.name}/${folderName}/${filename}`;
        localSaveStatus.title = localSaveStatus.textContent;
      }
      notifySuccess(`工程已保存：${folderName}/${filename}`);
      logDiagnostic("project_save", "ok");
    } catch (err) {
      if (err?.name === "AbortError") return;
      notifyError(`工程保存失败：${err.message}`);
    }
  });

  newProjectBtn?.addEventListener("click", async () => {
    const confirmed = window.confirm(
      "创建新工程会停止播放，并清空当前所有音轨、素材、工程版本和本次对话历史。\n\n建议先保存当前工程。是否继续？"
    );
    if (!confirmed) return;

    try {
      engine.stop();
      if (typeof engine.clearRealtimeAUBridge === "function") {
        await engine.clearRealtimeAUBridge().catch(() => {});
      }
      engine.bufferCache?.clear?.();
      await store.createNewProject({ name: "未命名工程", emptyTracks: true });
      window.dispatchEvent(new CustomEvent("chatdaw:clear-conversation", {
        detail: { reason: "new-project" },
      }));
      if (localSaveStatus) localSaveStatus.textContent = "尚未保存到本地工程文件夹";
      renderProjectVersions();
      notifySuccess("已创建新工程");
      const warnings = store.getLoadWarnings();
      if (warnings.length) notifyInfo(warnings.join("；"), 7000);
    } catch (err) {
      notifyError(`新建工程失败：${err.message}`);
    }
  });

  exportBtn.addEventListener("click", async () => {
    try {
      const bundle = await store.exportProjectBundle();
      downloadJson(bundle, `${safeProjectName(bundle.project?.name || "ChatDaw工程")}.chatdaw.json`);
      notifySuccess("工程文件已开始下载");
      logDiagnostic("project_export", "ok");
    } catch (err) {
      logDiagnostic("project_export", "error");
      notifyError(`工程导出失败：${err.message}`);
    }
  });

  importInput.addEventListener("change", async () => {
    const file = importInput.files?.[0];
    if (!file) return;
    try {
      notifyInfo("正在导入工程…", 1400);
      const bundle = JSON.parse(await file.text());
      const result = await store.importProjectBundle(bundle);
      engine.stop();
      engine.bufferCache.clear();
      renderProjectVersions();
      notifySuccess(`已导入工程：${store.project.name || file.name}`);
      logDiagnostic("project_import", "ok");
      if (result?.warnings?.length) notifyInfo(result.warnings.join("；"), 7000);
    } catch (err) {
      logDiagnostic("project_import", "error");
      notifyError(`工程导入失败：${err.message}`);
    } finally {
      importInput.value = "";
    }
  });

  exportMidiBtn.addEventListener("click", () => {
    try {
      const selected = selectedMidiTrack(store);
      const allTracks = store.project.tracks.filter((item) => item.kind === "midi");
      const scope = exportMidiScope?.value || "all";
      const tracks = scope === "selected" || scope === "region" ? (selected ? [selected] : []) : allTracks;
      if (!tracks.length) throw new Error("请先创建或导入 MIDI 音轨");
      const selectedRegionContent = scope === "region" ? getMidiRegionContent(selected) : null;
      if (scope === "region" && !selectedRegionContent?.region) throw new Error("请先选择 MIDI Region");
      const regionOffset = selectedRegionContent?.region?.startBeat || 0;
      const bytes = writeMidiFile({
        tracks: tracks.map((item) => ({
          name: scope === "region" ? selectedRegionContent.region.name : item.name,
          channel: item.midiChannel,
          program: item.midiProgram,
          bankMsb: item.midiBankMsb,
          bankLsb: item.midiBankLsb,
          notes: scope === "region"
            ? selectedRegionContent.notes.map((note) => ({ ...note, startBeat: Math.max(0, note.startBeat - regionOffset) }))
            : getMidiNotesWithinRegions(item),
          events: scope === "region"
            ? selectedRegionContent.events.map((event) => ({ ...event, beat: Math.max(0, event.beat - regionOffset) }))
            : getMidiEventsWithinRegions(item),
        })),
        bpm: store.project.bpm,
        tempoMap: scope === "region" ? [{ beat: 0, bpm: store.project.bpm }] : store.project.tempoMap,
        timeSignatureMap: scope === "region" ? [{ beat: 0, numerator: store.project.timeSignature?.[0] || 4, denominator: store.project.timeSignature?.[1] || 4 }] : store.project.timeSignatureMap,
        format: Number(exportMidiFormat?.value) === 0 ? 0 : 1,
        trackName: tracks[0].name,
      });
      const exportName = scope === "region" ? selectedRegionContent.region.name : store.project.name || "ChatDaw MIDI";
      downloadBlob(new Blob([bytes], { type: "audio/midi" }), `${safeProjectName(exportName)}.mid`);
      notifySuccess(`MIDI 文件已开始下载（${tracks.length} 条轨道，Format ${Number(exportMidiFormat?.value) === 0 ? 0 : 1}）`);
      logDiagnostic("midi_export", "ok");
    } catch (err) {
      logDiagnostic("midi_export", "error");
      notifyError(`MIDI 导出失败：${err.message}`);
    }
  });

  exportMidiRenderBtn.addEventListener("click", () => {
    try {
      const packageData = buildMidiRenderPackage(store.project);
      const validation = validateMidiRenderPackage(packageData);
      if (!validation.ok) throw new Error(validation.error);
      downloadJson(packageData, `${safeProjectName(store.project.name || "ChatDaw")}.chatdaw-midi-render.json`);
      notifySuccess(`外部音源渲染包已开始下载（${validation.trackCount} 条轨道，${validation.eventCount} 个事件）`);
    } catch (err) {
      notifyError(`外部音源渲染包导出失败：${err.message}`);
    }
  });

  importMidiInput.addEventListener("change", async () => {
    const file = importMidiInput.files?.[0];
    if (!file) return;
    try {
      notifyInfo("正在解析 MIDI 文件…", 1400);
      const result = await importMidiFile(store, file);
      notifySuccess(`已导入 MIDI：${result.importedTracks.length} 条轨道，${result.noteCount} 个音符`);
    } catch (err) {
      notifyError(`MIDI 导入失败：${err.message}`);
    } finally {
      importMidiInput.value = "";
    }
  });
}

const PROJECT_HANDLE_DB = "chatdaw-project-folder-access-v1";
const PROJECT_HANDLE_STORE = "handles";
const PROJECT_ROOT_HANDLE_KEY = "default-project-root";
let cachedProjectRootHandle = null;

function ensureProjectName(store) {
  const current = String(store.project?.name || "").trim();
  if (current && current !== "未命名工程") return current;
  const entered = window.prompt("请输入工程名称", "我的ChatDaw工程");
  if (entered === null) return "";
  const name = String(entered).trim();
  if (!name) {
    notifyInfo("工程名称不能为空");
    return "";
  }
  store.project.name = name;
  store.emit({ history: true, persist: "immediate" });
  return name;
}

function openProjectHandleDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(PROJECT_HANDLE_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PROJECT_HANDLE_STORE)) {
        db.createObjectStore(PROJECT_HANDLE_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readSavedProjectRootHandle() {
  try {
    const db = await openProjectHandleDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(PROJECT_HANDLE_STORE, "readonly");
      const request = tx.objectStore(PROJECT_HANDLE_STORE).get(PROJECT_ROOT_HANDLE_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  } catch {
    return null;
  }
}

async function persistProjectRootHandle(handle) {
  try {
    const db = await openProjectHandleDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(PROJECT_HANDLE_STORE, "readwrite");
      tx.objectStore(PROJECT_HANDLE_STORE).put(handle, PROJECT_ROOT_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // 某些浏览器不允许持久化 FileSystemHandle；当前会话仍可继续保存。
  }
}

async function hasReadWritePermission(handle) {
  if (!handle) return false;
  const options = { mode: "readwrite" };
  try {
    if ((await handle.queryPermission(options)) === "granted") return true;
    return (await handle.requestPermission(options)) === "granted";
  } catch {
    return false;
  }
}

async function hydrateProjectRootHandle() {
  const remembered = await readSavedProjectRootHandle();
  if (!remembered) return;
  try {
    const permission = await remembered.queryPermission({ mode: "readwrite" });
    if (permission === "granted") cachedProjectRootHandle = remembered;
  } catch {
    // 忽略无法恢复的目录句柄；用户下一次保存时重新选择。
  }
}

async function getProjectRootHandle() {
  if (cachedProjectRootHandle && await hasReadWritePermission(cachedProjectRootHandle)) {
    return cachedProjectRootHandle;
  }

  const handle = await window.showDirectoryPicker({
    id: "chatdaw-project-root",
    mode: "readwrite",
  });
  if (!handle) return null;
  cachedProjectRootHandle = handle;
  await persistProjectRootHandle(handle);
  return handle;
}

function downloadJson(data, filename) {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: "application/json",
  });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function downloadBlob(blob, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function selectedMidiTrack(store) {
  return store.project.tracks.find((track) => track.id === store.project.selectedTrackId && track.kind === "midi")
    || store.project.tracks.find((track) => track.kind === "midi")
    || null;
}

function safeProjectName(name) {
  return String(name || "ChatDaw工程")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .slice(0, 48);
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
